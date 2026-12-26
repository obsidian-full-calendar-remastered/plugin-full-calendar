/**
 * @file renderReminders.ts
 * @brief Renders the reminders settings section of the plugin settings tab.
 * @license See LICENSE.md
 */

import { PluginState } from '../../../core/PluginState';
import { SettingsOps } from '../../../core/settings';
import { Setting } from 'obsidian';
import FullCalendarPlugin from '../../../main';
import { t } from '../../i18n/i18n';
import { createDescWithDocs } from '../../../ui/settings/docsLinks';
import { createFoldableSetting } from '../../../ui/settings/settingUiHelpers';

export function renderRemindersSettings(
  containerEl: HTMLElement,
  _plugin: FullCalendarPlugin,
  _rerender: () => void,
  expandedState: Map<string, boolean> = new Map()
): void {
  createFoldableSetting(containerEl, {
    id: 'defaultReminder',
    expandedState,
    name: t('settings.reminders.enableDefault.label'),
    desc: createDescWithDocs(t('settings.reminders.enableDefault.description'), [
      {
        text: t('global.docs.remindersAndNotifications'),
        path: 'user/settings/reminders/#notification-controls'
      },
      {
        text: t('global.docs.troubleshooting'),
        path: 'user/guides/troubleshooting/#why-are-my-reminders-not-firing'
      }
    ]),
    isEnabled: () => PluginState.getSettings().enableDefaultReminder,
    getSummary: () =>
      PluginState.getSettings().enableDefaultReminder
        ? t('settings.reminders.summary', {
            minutes: PluginState.getSettings().defaultReminderMinutes
          })
        : t('settings.common.off'),
    onToggle: async val => {
      await PluginState.patchSettings([SettingsOps.set('enableDefaultReminder', val)]);
    },
    searchKeywords: ['reminders', 'notifications', 'alarms', 'minutes'],
    renderChildren: (drawerEl, refreshSummary) => {
      new Setting(drawerEl)
        .setName(t('settings.reminders.defaultTime.label'))
        .setDesc(
          createDescWithDocs(t('settings.reminders.defaultTime.description'), [
            {
              text: t('global.docs.remindersAndNotifications'),
              path: 'user/settings/reminders/#notification-controls'
            }
          ])
        )
        .addText(text => {
          text.inputEl.type = 'number';
          text.setValue(String(PluginState.getSettings().defaultReminderMinutes));
          text.onChange(val => {
            const parsed = parseInt(val, 10);
            if (!isNaN(parsed) && parsed >= 0) {
              void PluginState.patchSettings([SettingsOps.set('defaultReminderMinutes', parsed)], {
                immediate: false
              });
              refreshSummary();
            }
          });
        });
    }
  });
}
