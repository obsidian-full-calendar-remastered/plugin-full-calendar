import * as React from 'react';
import { showNotice } from '../../../utils/showNotice';
import { PluginState } from '../../../core/PluginState';
import { SettingsOps } from '../../../core/settings';
import { Setting } from 'obsidian';
import FullCalendarPlugin from '../../../main';
import { t } from '../../i18n/i18n';
import ReactModal from '../../../ui/ReactModal';
import { ActivityWatchConfigComponent } from './ActivityWatchConfigComponent';
import { createDescWithDocs } from '../../../ui/settings/docsLinks';
import {
  appendStatusBadge,
  attachSearchKeywords,
  type StatusTone
} from '../../../ui/settings/settingUiHelpers';

export function openActivityWatchSettingsModal(
  plugin: FullCalendarPlugin,
  onChange: () => void
): void {
  const modal = new ReactModal(plugin.app, closeModal =>
    Promise.resolve(
      React.createElement(ActivityWatchConfigComponent, {
        plugin,
        onClose: () => {
          closeModal();
          onChange();
        }
      })
    )
  );
  modal.modalEl.addClass('ofc-settings-modal-wide');
  modal.modalEl.addClass('activitywatch-settings-modal');
  modal.open();
}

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
        await PluginState.patchSettings([SettingsOps.set(['activityWatch', 'enabled'], value)]);
        onChange();

        const targetCalendarId = PluginState.getSettings().activityWatch.targetCalendarId;
        if (value && (!targetCalendarId || targetCalendarId === '')) {
          showNotice(t('settings.activityWatch.sync.enabledPrompt'));
        }
      });
    })
    .addExtraButton(button => {
      button
        .setIcon('gear')
        .setTooltip(t('settings.activityWatch.configButton'))
        .onClick(() => {
          openActivityWatchSettingsModal(plugin, onChange);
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
