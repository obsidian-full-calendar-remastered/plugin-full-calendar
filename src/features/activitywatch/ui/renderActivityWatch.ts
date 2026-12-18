import { showNotice } from '../../../utils/showNotice';
import { PluginState } from '../../../core/PluginState';
import { Setting } from 'obsidian';
import FullCalendarPlugin from '../../../main';
import { t } from '../../i18n/i18n';
import { ActivityWatchSettingsModal } from './ActivityWatchSettingsModal';
import { createDescWithDocs } from '../../../ui/settings/docsLinks';
import {
  appendStatusBadge,
  attachSearchKeywords,
  type StatusTone
} from '../../../ui/settings/settingUiHelpers';

export function renderActivityWatchSettings(
  containerEl: HTMLElement,
  plugin: FullCalendarPlugin,
  onChange: () => void
): void {
  const settings = PluginState.getSettings();
  const awSettings = settings.activityWatch;

  let statusText: string;
  let statusTone: StatusTone;
  if (!awSettings.enabled) {
    statusText = t('settings.common.off');
    statusTone = 'muted';
  } else if (awSettings.autoSyncEnabled) {
    statusText = `Auto-sync · ${awSettings.autoSyncIntervalMins}m`;
    statusTone = 'success';
  } else {
    statusText = 'Enabled · Manual sync';
    statusTone = 'success';
  }

  const setting = new Setting(containerEl)
    .setName(t('settings.activityWatch.enable.label'))
    .setDesc(
      createDescWithDocs(t('settings.activityWatch.enable.description'), [
        { text: t('global.docs.activityWatchIntegration'), path: 'user/calendars/activitywatch/' },
        { text: t('global.docs.troubleshooting'), path: 'user/calendars/activitywatch/#faq' }
      ])
    )
    .addToggle(toggle => {
      toggle.setValue(awSettings.enabled).onChange(async value => {
        awSettings.enabled = value;
        await PluginState.saveSettings();
        onChange();

        // If they just toggled it ON and no target calendar is set, prompt them
        if (value && (!awSettings.targetCalendarId || awSettings.targetCalendarId === '')) {
          showNotice(t('settings.activityWatch.sync.enabledPrompt'));
        }
      });
    })
    .addExtraButton(button => {
      button
        .setIcon('gear')
        .setTooltip(t('settings.activityWatch.configButton'))
        .onClick(() => {
          new ActivityWatchSettingsModal(plugin, onChange).open();
        });
    });

  appendStatusBadge(setting, statusText, statusTone);
  attachSearchKeywords(setting, [
    'activitywatch',
    'time tracking',
    'buckets',
    'regex',
    'context profiles',
    '5600'
  ]);
}
