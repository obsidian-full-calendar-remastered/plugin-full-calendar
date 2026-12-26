/**
 * @file CalendarSetting.tsx
 * @brief React component for displaying and managing a list of configured calendars.
 *
 * @description
 * This file defines the `CalendarSettings` component, which is embedded in the
 * plugin's settings tab. It is responsible for rendering the list of all
 * currently configured calendar sources, allowing the user to modify their
 * colors, names, or delete them. It auto-saves changes: structural mutations
 * (add/delete) persist immediately, while cosmetic edits (name/color) are
 * debounced to avoid excessive disk writes.
 *
 * @license See LICENSE.md
 */

import * as React from 'react';
import { PluginState } from '../../../../core/PluginState';
import { SettingsOps, resolveDefaultCalendarSourceName } from '../../../../core/settings';
import { CredentialStore } from '../../../../features/credentials/CredentialStore';
import { CalendarInfo } from '../../../../types/calendar_settings';
import FullCalendarPlugin from '../../../../main';
import { t } from '../../../../features/i18n/i18n';

// Define props for the new stable component
interface CalendarSettingRowProps {
  children: React.ReactNode;
  setting: Partial<CalendarInfo>;
  onColorChange: (s: string) => void;
  onNameChange: (s: string) => void;
  deleteCalendar: () => void;
}

// The new stable row component
const CalendarSettingRow = ({
  children,
  setting,
  onColorChange,
  onNameChange,
  deleteCalendar
}: CalendarSettingRowProps) => {
  const usesPerEventColors = Boolean((setting as { useEventColors?: boolean }).useEventColors);
  const colorLabel = usesPerEventColors
    ? t('google.settings.useEventColors.fallbackColorTooltip')
    : t('settings.calendars.colorPicker');

  return (
    <div className="setting-item">
      <button
        type="button"
        onClick={deleteCalendar}
        className="ofc-setting-delete-btn"
        title={t('settings.calendars.removeCalendar')}
        aria-label={t('settings.calendars.removeCalendar')}
      >
        ✕
      </button>
      <div className="setting-item-control u-flex-1">
        <input
          type="text"
          value={setting.name || ''}
          className="ofc-setting-input"
          onChange={e => onNameChange(e.target.value)}
        />
      </div>
      {children}
      <input
        type="color"
        value={setting.color}
        className="ofc-setting-color-input"
        title={colorLabel}
        aria-label={colorLabel}
        onChange={e => onColorChange(e.target.value)}
      />
    </div>
  );
};

interface CalendarSettingsProps {
  sources: CalendarInfo[];
  plugin: FullCalendarPlugin;
}

export interface CalendarSettingsRef {
  addSource: (source: CalendarInfo) => void;
  addSources: (sources: CalendarInfo[]) => void;
  getUsedDirectories: () => string[];
}

type CalendarSettingState = {
  sources: CalendarInfo[];
};

export class CalendarSettings
  extends React.Component<CalendarSettingsProps, CalendarSettingState>
  implements CalendarSettingsRef
{
  constructor(props: CalendarSettingsProps) {
    super(props);
    this.state = { sources: [...props.sources] };
  }

  private instancesListener = (): void => {
    const live = PluginState.getSettings().calendarSources;
    if (Array.isArray(live)) {
      this.setState({ sources: [...live] });
    }
  };

  private settingsUpdatedListener = (): void => {
    const live = PluginState.getSettings().calendarSources;
    if (Array.isArray(live)) {
      this.setState(prev => {
        const emptyDraftNames = new Map<string, string>();
        for (const s of prev.sources) {
          if (s.id && (!s.name || !s.name.trim())) {
            emptyDraftNames.set(s.id, s.name ?? '');
          }
        }
        return {
          sources: live.map(s =>
            emptyDraftNames.has(s.id) ? { ...s, name: emptyDraftNames.get(s.id) ?? '' } : s
          )
        };
      });
    }
  };

  componentDidMount() {
    const ws = this.props.plugin?.app?.workspace as unknown as {
      on?: (name: string, cb: () => void) => void;
    };
    ws?.on?.('full-calendar:instances-initialized', this.instancesListener);
    ws?.on?.('full-calendar:settings-updated', this.settingsUpdatedListener);
  }

  componentDidUpdate(prevProps: CalendarSettingsProps) {
    if (prevProps.sources !== this.props.sources) {
      this.setState({ sources: [...this.props.sources] });
    }
  }

  componentWillUnmount() {
    const ws = this.props.plugin?.app?.workspace as unknown as {
      off?: (name: string, cb: () => void) => void;
    };
    ws?.off?.('full-calendar:instances-initialized', this.instancesListener);
    ws?.off?.('full-calendar:settings-updated', this.settingsUpdatedListener);

    // Flush any empty-name drafts back to fallback name before flushing debounced edits on unmount
    const emptyFixes = this.state.sources
      .filter(s => s.id && (!s.name || !s.name.trim()))
      .map(s =>
        SettingsOps.patchById('calendarSources', s.id, {
          name: resolveDefaultCalendarSourceName(s)
        })
      );
    if (emptyFixes.length > 0) {
      void PluginState.patchSettings(emptyFixes, { immediate: false }).catch(err =>
        console.error('[CalendarSettings] Failed to normalize empty calendar names:', err)
      );
    }

    // Flush any debounced SettingsStore edits on unmount
    void PluginState.flushDebouncedSave();
  }

  addSource = (source: CalendarInfo) => {
    this.addSources([source]);
  };

  addSources = (sources: CalendarInfo[]) => {
    const existingIds = new Set(this.state.sources.map(s => s.id));
    const toAdd = sources.filter(s => !existingIds.has(s.id));
    if (toAdd.length === 0) return;
    const newSources = [...this.state.sources, ...toAdd];
    this.setState({ sources: newSources }, () => {
      void PluginState.patchSettings(
        toAdd.map(source => SettingsOps.upsertById('calendarSources', source)),
        { immediate: true }
      ).catch(err => console.error('[CalendarSettings] Failed to add sources:', err));
    });
  };

  getUsedDirectories = () => {
    return this.state.sources
      .map(s => s.type === 'local' && s.directory)
      .filter((s): s is string => !!s);
  };

  updateSourceName = (index: number, name: string) => {
    const target = this.state.sources[index];
    if (!target) return;
    const newSources = [...this.state.sources];
    newSources[index] = { ...target, name };
    // SettingsStore commits synchronously in memory and debounces disk I/O + broadcast by 500ms,
    // so live settings never lag behind active typing.
    this.setState({ sources: newSources });
    if (!name.trim()) {
      // Keep empty draft local while typing so invariants do not hijack the active input
      return;
    }
    void PluginState.patchSettings(
      [SettingsOps.patchById('calendarSources', target.id, { name })],
      {
        immediate: false
      }
    ).catch(err => console.error('[CalendarSettings] Failed to update source name:', err));
  };

  updateSourceColor = (index: number, color: string) => {
    const target = this.state.sources[index];
    if (!target) return;
    const newSources = [
      ...this.state.sources.slice(0, index),
      { ...target, color },
      ...this.state.sources.slice(index + 1)
    ];
    this.setState({ sources: newSources });
    void PluginState.patchSettings(
      [SettingsOps.patchById('calendarSources', target.id, { color })],
      { immediate: false }
    ).catch(err => console.error('[CalendarSettings] Failed to update source color:', err));
  };

  updateSourceConfig = (index: number, changes: Partial<CalendarInfo>) => {
    const target = this.state.sources[index];
    if (!target) return;
    const newSources = [...this.state.sources];
    newSources[index] = { ...target, ...changes } as CalendarInfo;
    const isHeadingOnly =
      Object.keys(changes).length === 1 && Object.prototype.hasOwnProperty.call(changes, 'heading');
    this.setState({ sources: newSources }, () => {
      void PluginState.patchSettings(
        [SettingsOps.patchById('calendarSources', target.id, changes)],
        {
          immediate: !isHeadingOnly
        }
      ).catch(err => console.error('[CalendarSettings] Failed to update source config:', err));
    });
  };

  removeSource = (index: number) => {
    const target = this.state.sources[index];
    if (!target) return;
    if (target.type === 'caldav' || target.type === 'caldavtasks') {
      CredentialStore.clearCalDAVPassword(target.id);
    }
    const newSources = [
      ...this.state.sources.slice(0, index),
      ...this.state.sources.slice(index + 1)
    ];
    this.setState({ sources: newSources }, () => {
      void PluginState.patchSettings([SettingsOps.removeById('calendarSources', target.id)], {
        immediate: true
      }).catch(err => console.error('[CalendarSettings] Failed to remove source:', err));
    });
  };

  render() {
    return (
      <div className="u-w-full">
        {this.state.sources.map((s, idx) => (
          <ProviderAwareCalendarSettingRow
            key={s.id || idx}
            setting={s}
            plugin={this.props.plugin}
            onSourceChange={(changes: Partial<CalendarInfo>) =>
              this.updateSourceConfig(idx, changes)
            }
            onNameChange={(name: string) => this.updateSourceName(idx, name)}
            onColorChange={(color: string) => this.updateSourceColor(idx, color)}
            deleteCalendar={() => this.removeSource(idx)}
          />
        ))}
      </div>
    );
  }
}

// Provider-Aware Calendar Setting Row - the main component
interface ProviderAwareCalendarSettingsRowProps {
  setting: Partial<CalendarInfo>;
  onColorChange: (s: string) => void;
  onNameChange: (s: string) => void;
  deleteCalendar: () => void;
  plugin: FullCalendarPlugin;
  onSourceChange: (changes: Partial<CalendarInfo>) => void;
}

export const ProviderAwareCalendarSettingRow = ({
  setting,
  onColorChange,
  onNameChange,
  deleteCalendar,
  plugin,
  onSourceChange
}: ProviderAwareCalendarSettingsRowProps) => {
  const registry = PluginState.getProviderRegistry();
  const provider = setting.id ? registry.getInstance(setting.id) : null;

  const rowProps = {
    setting,
    onColorChange,
    onNameChange,
    deleteCalendar
  };

  // All providers should implement the required method - get the provider-specific content
  if (provider) {
    // Defensive check: if provider doesn't have the new method, provide fallback
    if (typeof provider.getSettingsRowComponent !== 'function') {
      console.warn(
        'Full Calendar: Provider instance missing getSettingsRowComponent method. Using fallback display. Please reload the plugin.'
      );

      // Fallback rendering - display basic info about the calendar source
      const displayName = setting.name || setting.type || 'Unknown';
      return (
        <CalendarSettingRow {...rowProps}>
          <div className="setting-item-control">
            <span>{displayName} calendar</span>
          </div>
        </CalendarSettingRow>
      );
    }

    const ProviderContent = provider.getSettingsRowComponent();
    return (
      <CalendarSettingRow {...rowProps}>
        <ProviderContent source={setting} plugin={plugin} onSourceChange={onSourceChange} />
      </CalendarSettingRow>
    );
  }

  // Fallback for sources without an ID or provider not found (should not happen in normal operation)
  return (
    <CalendarSettingRow {...rowProps}>
      <div className="setting-item-control">
        <span>Provider not found</span>
      </div>
    </CalendarSettingRow>
  );
};
