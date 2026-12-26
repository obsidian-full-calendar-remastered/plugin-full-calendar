/**
 * @file renderAppearance.ts
 * @brief Renders the appearance-related settings section.
 * @license See LICENSE.md
 */

import { PluginState } from '../../../core/PluginState';
import { Setting, ToggleComponent, DropdownComponent } from 'obsidian';
import { showNotice } from '../../../utils/showNotice';
import FullCalendarPlugin from '../../../main';
import { t } from '../../../features/i18n/i18n';
import { createDescWithDocs, createDocsLinksFragment } from '../docsLinks';
import { renderWeatherSettings } from '../../../features/weather/WeatherSettings';
import { resolveAllDaySlotState } from '../../calendar/CalendarViewConfigResolver';
import {
  DEFAULT_SLOT_DURATION,
  DEFAULT_SLOT_DURATION_MINUTES,
  SLOT_DURATION_MINUTES_PRESETS,
  formatMinutesAsDuration,
  getCompatibleSlotLabelIntervals,
  getCompatibleSnapDurations
} from '../../calendar/calendarSlotConfig';
import {
  WEEKDAY_SHORT_KEYS,
  attachSearchKeywords,
  createFoldableSetting,
  createSettingsCard,
  formatSlotDurationLabel,
  populateSlotDependentDropdown,
  renderWeekdayPills
} from '../settingUiHelpers';

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function computeVisibleDays(
  weekends: boolean | undefined,
  hiddenDays: number[] | undefined
): Set<number> {
  const hidden = new Set<number>(hiddenDays ?? []);
  const visible = new Set<number>();
  for (let d = 0; d < 7; d++) {
    if (weekends === false && (d === 0 || d === 6)) {
      continue;
    }
    if (!hidden.has(d)) {
      visible.add(d);
    }
  }
  return visible;
}

function formatBusinessHoursSummary(): string {
  const bh = PluginState.getSettings().businessHours;
  if (!bh.enabled) {
    return t('settings.common.off');
  }
  const days = [...(bh.daysOfWeek || [])].sort((a, b) => a - b);
  let daysLabel: string;
  if (days.join(',') === '1,2,3,4,5') {
    daysLabel = t('settings.appearance.businessHours.options.mondayFriday');
  } else if (days.join(',') === '0,1,2,3,4,5,6') {
    daysLabel = t('settings.appearance.businessHours.options.everyDay');
  } else {
    daysLabel = days.map(d => t(WEEKDAY_SHORT_KEYS[d] || 'settings.weekdaysShort.mon')).join(', ');
  }
  return `${daysLabel} · ${bh.startTime} - ${bh.endTime}`;
}

export function renderAppearanceSettings(
  containerEl: HTMLElement,
  plugin: FullCalendarPlugin,
  rerender: () => void,
  expandedState: Map<string, boolean> = new Map()
): void {
  const settings = PluginState.getSettings();

  // Card 1: View time range & Business hours
  const timeRangeCard = createSettingsCard(containerEl, {
    heading: t('settings.appearance.viewTimeRange.title'),
    desc: createDocsLinksFragment([
      {
        text: t('global.docs.displayAndBehavior'),
        path: 'user/settings/fc_config/#view-constraints-limits'
      }
    ])
  });

  new Setting(timeRangeCard.itemsEl)
    .setName(t('settings.appearance.viewTimeRange.slotMinTime.label'))
    .setDesc(
      createDescWithDocs(t('settings.appearance.viewTimeRange.slotMinTime.description'), [
        {
          text: t('global.docs.displayAndBehavior'),
          path: 'user/settings/fc_config/#view-constraints-limits'
        }
      ])
    )
    .addText(text => {
      text.setValue(settings.slotMinTime || '00:00');
      text.onChange(async value => {
        if (!/^([01]?[0-9]|2[0-3]):[0-5][0-9]$/.test(value)) {
          return;
        }
        const currentMax = PluginState.getSettings().slotMaxTime || '24:00';
        if (toMinutes(value) >= toMinutes(currentMax)) {
          console.warn(
            `[FCR] slotMinTime (${value}) must be earlier than slotMaxTime (${currentMax}). Value not saved.`
          );
          showNotice(
            `Earliest time (${value}) must be before Latest time (${currentMax}). Value not saved.`,
            5000
          );
          return;
        }
        PluginState.getSettings().slotMinTime = value;
        await PluginState.saveSettings();
      });
    });

  new Setting(timeRangeCard.itemsEl)
    .setName(t('settings.appearance.viewTimeRange.slotMaxTime.label'))
    .setDesc(
      createDescWithDocs(t('settings.appearance.viewTimeRange.slotMaxTime.description'), [
        {
          text: t('global.docs.displayAndBehavior'),
          path: 'user/settings/fc_config/#view-constraints-limits'
        }
      ])
    )
    .addText(text => {
      text.setValue(settings.slotMaxTime || '24:00');
      text.onChange(async value => {
        if (!/^([01]?[0-9]|2[0-4]):[0-5][0-9]$/.test(value)) {
          return;
        }
        const currentMin = PluginState.getSettings().slotMinTime || '00:00';
        if (toMinutes(value) <= toMinutes(currentMin)) {
          console.warn(
            `[FCR] slotMaxTime (${value}) must be later than slotMinTime (${currentMin}). Value not saved.`
          );
          showNotice(
            `Latest time (${value}) must be after Earliest time (${currentMin}). Value not saved.`,
            5000
          );
          return;
        }
        PluginState.getSettings().slotMaxTime = value;
        await PluginState.saveSettings();
      });
    });

  let labelIntervalDropdownRef: DropdownComponent | null = null;
  let snapDurationDropdownRef: DropdownComponent | null = null;

  const rebuildLabelIntervalOptions = (slotDuration: string, preferredValue: string): string =>
    populateSlotDependentDropdown(labelIntervalDropdownRef, {
      compatibleDurations: getCompatibleSlotLabelIntervals(slotDuration),
      baseOptions: [['', t('settings.appearance.viewTimeRange.slotLabelInterval.auto')]],
      selectedValue: preferredValue,
      fallbackValue: ''
    });

  const rebuildSnapDurationOptions = (slotDuration: string, preferredValue: string): string =>
    populateSlotDependentDropdown(snapDurationDropdownRef, {
      compatibleDurations: getCompatibleSnapDurations(slotDuration),
      baseOptions: [['', t('settings.appearance.viewTimeRange.snapDuration.matchSlot')]],
      selectedValue: preferredValue,
      fallbackValue: ''
    });

  const slotDurationSetting = new Setting(timeRangeCard.itemsEl)
    .setName(t('settings.appearance.viewTimeRange.slotDuration.label'))
    .setDesc(
      createDescWithDocs(t('settings.appearance.viewTimeRange.slotDuration.description'), [
        {
          text: t('global.docs.displayAndBehavior'),
          path: 'user/settings/fc_config/#view-constraints-limits'
        }
      ])
    )
    .addDropdown(dropdown => {
      dropdown.addOption('', t('settings.appearance.viewTimeRange.slotDuration.defaultOption'));
      const presetValues = new Set<string>(['']);
      for (const mins of SLOT_DURATION_MINUTES_PRESETS) {
        if (mins === DEFAULT_SLOT_DURATION_MINUTES) continue;
        const value = formatMinutesAsDuration(mins);
        presetValues.add(value);
        dropdown.addOption(value, formatSlotDurationLabel(value));
      }
      const currentSlot =
        settings.slotDuration && settings.slotDuration !== DEFAULT_SLOT_DURATION
          ? settings.slotDuration
          : '';
      if (currentSlot && !presetValues.has(currentSlot)) {
        dropdown.addOption(currentSlot, formatSlotDurationLabel(currentSlot));
      }
      dropdown.setValue(currentSlot);
      dropdown.onChange(async value => {
        const pluginSettings = PluginState.getSettings();
        if (value === '') {
          delete pluginSettings.slotDuration;
        } else {
          pluginSettings.slotDuration = value;
        }
        const effectiveSlot = value || DEFAULT_SLOT_DURATION;
        const nextLabel = rebuildLabelIntervalOptions(
          effectiveSlot,
          pluginSettings.slotLabelInterval || ''
        );
        const nextSnap = rebuildSnapDurationOptions(
          effectiveSlot,
          pluginSettings.snapDuration || ''
        );
        if (nextLabel === '') {
          delete pluginSettings.slotLabelInterval;
        } else {
          pluginSettings.slotLabelInterval = nextLabel;
        }
        if (nextSnap === '') {
          delete pluginSettings.snapDuration;
        } else {
          pluginSettings.snapDuration = nextSnap;
        }
        await PluginState.saveSettings();
      });
    });
  attachSearchKeywords(slotDurationSetting, [
    'slot',
    'grid',
    'interval',
    'granularity',
    '15 min',
    'step',
    'density'
  ]);

  const slotLabelIntervalSetting = new Setting(timeRangeCard.itemsEl)
    .setName(t('settings.appearance.viewTimeRange.slotLabelInterval.label'))
    .setDesc(
      createDescWithDocs(t('settings.appearance.viewTimeRange.slotLabelInterval.description'), [
        {
          text: t('global.docs.displayAndBehavior'),
          path: 'user/settings/fc_config/#view-constraints-limits'
        }
      ])
    )
    .addDropdown(dropdown => {
      labelIntervalDropdownRef = dropdown;
      rebuildLabelIntervalOptions(
        settings.slotDuration || DEFAULT_SLOT_DURATION,
        settings.slotLabelInterval || ''
      );
      dropdown.onChange(async value => {
        const pluginSettings = PluginState.getSettings();
        if (value === '') {
          delete pluginSettings.slotLabelInterval;
        } else {
          pluginSettings.slotLabelInterval = value;
        }
        await PluginState.saveSettings();
      });
    });
  attachSearchKeywords(slotLabelIntervalSetting, ['label', 'axis', 'time label', 'interval']);

  const snapDurationSetting = new Setting(timeRangeCard.itemsEl)
    .setName(t('settings.appearance.viewTimeRange.snapDuration.label'))
    .setDesc(
      createDescWithDocs(t('settings.appearance.viewTimeRange.snapDuration.description'), [
        {
          text: t('global.docs.displayAndBehavior'),
          path: 'user/settings/fc_config/#view-constraints-limits'
        }
      ])
    )
    .addDropdown(dropdown => {
      snapDurationDropdownRef = dropdown;
      rebuildSnapDurationOptions(
        settings.slotDuration || DEFAULT_SLOT_DURATION,
        settings.snapDuration || ''
      );
      dropdown.onChange(async value => {
        const pluginSettings = PluginState.getSettings();
        if (value === '') {
          delete pluginSettings.snapDuration;
        } else {
          pluginSettings.snapDuration = value;
        }
        await PluginState.saveSettings();
      });
    });
  attachSearchKeywords(snapDurationSetting, ['snap', 'drag', 'resize', 'step', 'unit', 'minutes']);

  new Setting(timeRangeCard.itemsEl)
    .setName(t('settings.appearance.viewTimeRange.allDaySlot.label'))
    .setDesc(
      createDescWithDocs(t('settings.appearance.viewTimeRange.allDaySlot.description'), [
        {
          text: t('global.docs.displayAndBehavior'),
          path: 'user/settings/fc_config/#view-constraints-limits'
        }
      ])
    )
    .addDropdown(dropdown => {
      dropdown.addOption(
        'capped',
        t('settings.appearance.viewTimeRange.allDaySlot.options.capped')
      );
      dropdown.addOption('full', t('settings.appearance.viewTimeRange.allDaySlot.options.full'));
      dropdown.addOption(
        'hidden',
        t('settings.appearance.viewTimeRange.allDaySlot.options.hidden')
      );
      const { mode: currentMode } = resolveAllDaySlotState(
        settings.allDaySlot,
        settings.allDaySlotMode
      );
      dropdown.setValue(currentMode);
      dropdown.onChange(async value => {
        const mode = value === 'full' || value === 'hidden' ? value : 'capped';
        const pluginSettings = PluginState.getSettings();
        pluginSettings.allDaySlotMode = mode;
        pluginSettings.allDaySlot = mode !== 'hidden';
        await PluginState.saveSettings();
      });
    });

  createFoldableSetting(timeRangeCard.itemsEl, {
    id: 'businessHours',
    expandedState,
    name: t('settings.appearance.businessHours.enable.label'),
    desc: createDescWithDocs(t('settings.appearance.businessHours.enable.description'), [
      {
        text: t('global.docs.displayAndBehavior'),
        path: 'user/settings/fc_config/#global-overrides'
      }
    ]),
    isEnabled: () => PluginState.getSettings().businessHours.enabled,
    getSummary: formatBusinessHoursSummary,
    onToggle: async val => {
      PluginState.getSettings().businessHours.enabled = val;
      await PluginState.saveSettings();
    },
    searchKeywords: ['business hours', 'working hours', 'workweek', 'business days'],
    renderChildren: (drawerEl, refreshSummary) => {
      const daysSetting = new Setting(drawerEl)
        .setName(t('settings.appearance.businessHours.days.label'))
        .setDesc(t('settings.appearance.businessHours.days.description'));

      renderWeekdayPills(daysSetting.controlEl, {
        firstDay: PluginState.getSettings().firstDay,
        selectedDays: new Set(
          PluginState.getSettings().businessHours.daysOfWeek || [1, 2, 3, 4, 5]
        ),
        minSelected: 1,
        onChange: async nextDays => {
          PluginState.getSettings().businessHours.daysOfWeek = nextDays;
          refreshSummary();
          await PluginState.saveSettings();
        }
      });

      new Setting(drawerEl)
        .setName(t('settings.appearance.businessHours.startTime.label'))
        .setDesc(t('settings.appearance.businessHours.startTime.description'))
        .addText(text => {
          text.setValue(PluginState.getSettings().businessHours.startTime);
          text.onChange(async value => {
            if (/^([01]?[0-9]|2[0-3]):[0-5][0-9]$/.test(value)) {
              PluginState.getSettings().businessHours.startTime = value;
              refreshSummary();
              await PluginState.saveSettings();
            }
          });
        });

      new Setting(drawerEl)
        .setName(t('settings.appearance.businessHours.endTime.label'))
        .setDesc(t('settings.appearance.businessHours.endTime.description'))
        .addText(text => {
          text.setValue(PluginState.getSettings().businessHours.endTime);
          text.onChange(async value => {
            if (/^([01]?[0-9]|2[0-3]):[0-5][0-9]$/.test(value)) {
              PluginState.getSettings().businessHours.endTime = value;
              refreshSummary();
              await PluginState.saveSettings();
            }
          });
        });
    }
  });

  // Card 2: Day visibility & month density
  const dayVisibilityCard = createSettingsCard(containerEl, {
    heading: t('settings.appearance.dayVisibility.title'),
    desc: createDocsLinksFragment([
      {
        text: t('global.docs.displayAndBehavior'),
        path: 'user/settings/fc_config/#view-constraints-limits'
      }
    ])
  });

  let weekendsToggleRef: ToggleComponent | null = null;
  let visibleDaysPillsRef: { refresh: (nextSelected: Set<number>) => void } | null = null;

  new Setting(dayVisibilityCard.itemsEl)
    .setName(t('settings.appearance.dayVisibility.weekends.label'))
    .setDesc(
      createDescWithDocs(t('settings.appearance.dayVisibility.weekends.description'), [
        {
          text: t('global.docs.displayAndBehavior'),
          path: 'user/settings/fc_config/#view-constraints-limits'
        }
      ])
    )
    .addToggle(toggle => {
      weekendsToggleRef = toggle;
      const initialVisible = computeVisibleDays(settings.weekends, settings.hiddenDays);
      toggle.setValue(initialVisible.has(0) || initialVisible.has(6));
      toggle.onChange(async val => {
        const current = PluginState.getSettings();
        const cleanedHidden = (current.hiddenDays || []).filter(d => d !== 0 && d !== 6);
        if (!val) {
          current.weekends = false;
          // Ensure at least Monday remains visible if all weekdays were hidden
          const remainingWorkdays = [1, 2, 3, 4, 5].filter(d => !cleanedHidden.includes(d));
          current.hiddenDays =
            remainingWorkdays.length === 0 ? cleanedHidden.filter(d => d !== 1) : cleanedHidden;
        } else {
          current.weekends = true;
          current.hiddenDays = cleanedHidden;
        }
        visibleDaysPillsRef?.refresh(computeVisibleDays(current.weekends, current.hiddenDays));
        await PluginState.saveSettings();
      });
    });

  const visibleDaysSetting = new Setting(dayVisibilityCard.itemsEl)
    .setName(t('settings.appearance.dayVisibility.visibleDays.label'))
    .setDesc(
      createDescWithDocs(t('settings.appearance.dayVisibility.visibleDays.description'), [
        {
          text: t('global.docs.displayAndBehavior'),
          path: 'user/settings/fc_config/#view-constraints-limits'
        }
      ])
    );

  visibleDaysPillsRef = renderWeekdayPills(visibleDaysSetting.controlEl, {
    firstDay: settings.firstDay,
    selectedDays: computeVisibleDays(settings.weekends, settings.hiddenDays),
    minSelected: 1,
    onChange: async nextSelectedSorted => {
      const selectedSet = new Set(nextSelectedSorted);
      const hidden = [0, 1, 2, 3, 4, 5, 6].filter(d => !selectedSet.has(d));
      const current = PluginState.getSettings();
      if (hidden.includes(0) && hidden.includes(6)) {
        current.weekends = false;
        current.hiddenDays = hidden.filter(d => d !== 0 && d !== 6);
        weekendsToggleRef?.setValue(false);
      } else {
        current.weekends = true;
        current.hiddenDays = hidden;
        weekendsToggleRef?.setValue(true);
      }
      await PluginState.saveSettings();
    }
  });

  new Setting(dayVisibilityCard.itemsEl)
    .setName(t('settings.appearance.dayMaxEvents.label'))
    .setDesc(
      createDescWithDocs(t('settings.appearance.dayMaxEvents.description'), [
        {
          text: t('global.docs.displayAndBehavior'),
          path: 'user/settings/fc_config/#view-constraints-limits'
        }
      ])
    )
    .addDropdown(dropdown => {
      dropdown.addOption('false', t('settings.appearance.dayMaxEvents.options.default'));
      dropdown.addOption('true', t('settings.appearance.dayMaxEvents.options.unlimited'));
      dropdown.addOption('1', t('settings.appearance.dayMaxEvents.options.one'));
      dropdown.addOption('2', t('settings.appearance.dayMaxEvents.options.two'));
      dropdown.addOption('3', t('settings.appearance.dayMaxEvents.options.three'));
      dropdown.addOption('4', t('settings.appearance.dayMaxEvents.options.four'));
      dropdown.addOption('5', t('settings.appearance.dayMaxEvents.options.five'));
      dropdown.addOption('10', t('settings.appearance.dayMaxEvents.options.ten'));

      const currentValue = (settings.dayMaxEvents ?? false).toString();
      dropdown.setValue(currentValue);
      dropdown.onChange(async value => {
        if (value === 'true') {
          PluginState.getSettings().dayMaxEvents = true;
        } else if (value === 'false') {
          PluginState.getSettings().dayMaxEvents = false;
        } else {
          PluginState.getSettings().dayMaxEvents = parseInt(value, 10);
        }
        await PluginState.saveSettings();
      });
    });

  const weekNumbersSetting = new Setting(dayVisibilityCard.itemsEl)
    .setName(t('settings.appearance.weekNumbers.label'))
    .setDesc(
      createDescWithDocs(t('settings.appearance.weekNumbers.description'), [
        {
          text: t('global.docs.displayAndBehavior'),
          path: 'user/settings/fc_config/#view-constraints-limits'
        }
      ])
    )
    .addToggle(toggle => {
      toggle.setValue(settings.weekNumbers ?? true);
      toggle.onChange(async val => {
        PluginState.getSettings().weekNumbers = val;
        await PluginState.saveSettings();
      });
    });
  attachSearchKeywords(weekNumbersSetting, ['week number', 'week numbers', 'iso week', 'cw', 'kw']);

  // Card 3: Event and header overlays
  const overlaysCard = createSettingsCard(containerEl, {
    heading: t('settings.appearance.overlays.title')
  });

  new Setting(overlaysCard.itemsEl)
    .setName(t('settings.appearance.highlightCurrentOrNextEvent'))
    .setDesc(
      createDescWithDocs(t('settings.appearance.highlightCurrentOrNextEventDesc'), [
        {
          text: t('global.docs.displayAndBehavior'),
          path: 'user/settings/fc_config/#interaction-ui'
        }
      ])
    )
    .addToggle(toggle => {
      toggle.setValue(settings.highlightCurrentOrNextEvent ?? true);
      toggle.onChange(async val => {
        PluginState.getSettings().highlightCurrentOrNextEvent = val;
        await PluginState.saveSettings();
      });
    });

  const dimEndedEventsSetting = new Setting(overlaysCard.itemsEl)
    .setName(t('settings.appearance.dimEndedEvents.label'))
    .setDesc(
      createDescWithDocs(t('settings.appearance.dimEndedEvents.description'), [
        {
          text: t('global.docs.displayAndBehavior'),
          path: 'user/settings/fc_config/#interaction-ui'
        }
      ])
    )
    .addToggle(toggle => {
      toggle.setValue(settings.dimEndedEvents ?? true);
      toggle.onChange(async val => {
        PluginState.getSettings().dimEndedEvents = val;
        await PluginState.saveSettings();
      });
    });
  attachSearchKeywords(dimEndedEventsSetting, [
    'dim',
    'past',
    'ended',
    'fade',
    'grey',
    'gray',
    'expired'
  ]);

  new Setting(overlaysCard.itemsEl)
    .setName(t('settings.appearance.enableBackgroundEvents.label'))
    .setDesc(
      createDescWithDocs(t('settings.appearance.enableBackgroundEvents.description'), [
        {
          text: t('global.docs.displayAndBehavior'),
          path: 'user/settings/fc_config/#global-overrides'
        }
      ])
    )
    .addToggle(toggle => {
      toggle.setValue(settings.enableBackgroundEvents);
      toggle.onChange(async val => {
        PluginState.getSettings().enableBackgroundEvents = val;
        await PluginState.saveSettings();
      });
    });

  renderWeatherSettings(overlaysCard.itemsEl, plugin, rerender);

  // Card 4: Editor and status bar
  const editorChromeCard = createSettingsCard(containerEl, {
    heading: t('settings.appearance.editorAndChrome.title')
  });

  new Setting(editorChromeCard.itemsEl)
    .setName(t('settings.appearance.enableLivePreview.label'))
    .setDesc(
      createDescWithDocs(t('settings.appearance.enableLivePreview.description'), [
        { text: t('global.docs.livePreviewGuide'), path: 'user/features/live-preview/' }
      ])
    )
    .addToggle(toggle => {
      toggle.setValue(settings.enableLivePreview ?? true);
      toggle.onChange(async val => {
        PluginState.getSettings().enableLivePreview = val;
        await PluginState.saveSettings();
        plugin.app.workspace.updateOptions();
      });
    });

  new Setting(editorChromeCard.itemsEl)
    .setName(t('settings.appearance.showEventInStatusBar.label'))
    .setDesc(
      createDescWithDocs(t('settings.appearance.showEventInStatusBar.description'), [
        { text: t('global.docs.statusBarGuide'), path: 'user/features/statusbar/' }
      ])
    )
    .addToggle(toggle => {
      toggle.setValue(settings.showEventInStatusBar);
      toggle.onChange(async val => {
        PluginState.getSettings().showEventInStatusBar = val;
        await PluginState.saveSettings();
      });
    });
}
