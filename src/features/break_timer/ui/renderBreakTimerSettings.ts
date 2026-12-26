/**
 * @file renderBreakTimerSettings.ts
 * @brief Renders the Break Timer configuration section in settings.
 * @license See LICENSE.md
 */

import { PluginState } from '../../../core/PluginState';
import { SettingsOps } from '../../../core/settings';
import { Setting } from 'obsidian';
import FullCalendarPlugin from '../../../main';
import { t } from '../../i18n/i18n';
import { createDescWithDocs } from '../../../ui/settings/docsLinks';
import { createFoldableSetting } from '../../../ui/settings/settingUiHelpers';

export function renderBreakTimerSettings(
  containerEl: HTMLElement,
  _plugin: FullCalendarPlugin,
  _rerender: () => void,
  expandedState: Map<string, boolean> = new Map()
): void {
  createFoldableSetting(containerEl, {
    id: 'breakTimer',
    expandedState,
    name: t('settings.breakTimer.enable.label'),
    desc: createDescWithDocs(t('settings.breakTimer.enable.description'), [
      {
        text: t('global.docs.breakTimerGuide'),
        path: 'user/features/break-timer/#settings-defaults'
      }
    ]),
    isEnabled: () => PluginState.getSettings().breakTimer.enabled,
    getSummary: () =>
      PluginState.getSettings().breakTimer.enabled
        ? t('settings.breakTimer.summary', {
            interval: PluginState.getSettings().breakTimer.intervalMins,
            duration: PluginState.getSettings().breakTimer.breakDurationSecs
          })
        : t('settings.common.off'),
    onToggle: async val => {
      await PluginState.patchSettings([SettingsOps.set(['breakTimer', 'enabled'], val)]);
    },
    searchKeywords: ['break', 'timer', 'wellness', 'idle', 'overlay', 'cat'],
    renderChildren: (drawerEl, refreshSummary) => {
      new Setting(drawerEl)
        .setName(t('settings.breakTimer.interval.label'))
        .setDesc(
          createDescWithDocs(t('settings.breakTimer.interval.description'), [
            {
              text: t('global.docs.breakTimerGuide'),
              path: 'user/features/break-timer/#settings-defaults'
            }
          ])
        )
        .addText(text => {
          text.inputEl.type = 'number';
          text.setValue(String(PluginState.getSettings().breakTimer.intervalMins));
          text.onChange(val => {
            const parsed = parseInt(val, 10);
            if (!isNaN(parsed) && parsed > 0) {
              void PluginState.patchSettings(
                [SettingsOps.set(['breakTimer', 'intervalMins'], parsed)],
                { immediate: false }
              );
              refreshSummary();
            }
          });
        });

      new Setting(drawerEl)
        .setName(t('settings.breakTimer.idleThreshold.label'))
        .setDesc(
          createDescWithDocs(t('settings.breakTimer.idleThreshold.description'), [
            {
              text: t('global.docs.breakTimerGuide'),
              path: 'user/features/break-timer/#runtime-behavior'
            }
          ])
        )
        .addText(text => {
          text.inputEl.type = 'number';
          text.setValue(String(PluginState.getSettings().breakTimer.idleThresholdMins));
          text.onChange(val => {
            const parsed = parseInt(val, 10);
            if (!isNaN(parsed) && parsed >= 0) {
              void PluginState.patchSettings(
                [SettingsOps.set(['breakTimer', 'idleThresholdMins'], parsed)],
                { immediate: false }
              );
            }
          });
        });

      new Setting(drawerEl)
        .setName(t('settings.breakTimer.duration.label'))
        .setDesc(
          createDescWithDocs(t('settings.breakTimer.duration.description'), [
            {
              text: t('global.docs.breakTimerGuide'),
              path: 'user/features/break-timer/#settings-defaults'
            }
          ])
        )
        .addText(text => {
          text.inputEl.type = 'number';
          text.setValue(String(PluginState.getSettings().breakTimer.breakDurationSecs));
          text.onChange(val => {
            const parsed = parseInt(val, 10);
            if (!isNaN(parsed) && parsed > 0) {
              void PluginState.patchSettings(
                [SettingsOps.set(['breakTimer', 'breakDurationSecs'], parsed)],
                { immediate: false }
              );
              refreshSummary();
            }
          });
        });
    }
  });
}
