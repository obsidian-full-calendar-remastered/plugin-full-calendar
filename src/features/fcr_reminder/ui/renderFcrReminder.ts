/**
 * @file renderFcrReminder.ts
 * @brief Renders the FCR Reminder settings section and modal content.
 * @license See LICENSE.md
 */

import { PluginState } from '../../../core/PluginState';
import { SettingsOps } from '../../../core/settings';
import { Setting } from 'obsidian';
import FullCalendarPlugin from '../../../main';
import { t } from '../../../features/i18n/i18n';
import { createDescWithDocs } from '../../../ui/settings/docsLinks';
import { SettingsModal } from '../../../ui/modals/SettingsModal';
import {
  appendStatusBadge,
  attachSearchKeywords,
  type StatusTone
} from '../../../ui/settings/settingUiHelpers';

/**
 * Renders the internal FCR Reminder settings controls (used inside the common SettingsModal).
 */
export function renderFcrReminderSettingsContent(
  containerEl: HTMLElement,
  plugin: FullCalendarPlugin,
  rerender: () => void
): void {
  const manager = plugin.fcrReminderManager;
  if (!manager) {
    containerEl.createEl('p', {
      text: t('settings.fcrReminder.managerNotInitialized'),
      cls: 'setting-item-description'
    });
    if (typeof plugin.ensureManagersInitialized === 'function') {
      void plugin.ensureManagersInitialized().then(() => {
        if (containerEl.isConnected && plugin.fcrReminderManager) {
          containerEl.empty();
          renderFcrReminderSettingsContent(containerEl, plugin, rerender);
        }
      });
    }
    return;
  }

  const companionSettings = manager.getCompanionSettings();

  // 1. Enable/Disable Toggle
  new Setting(containerEl)
    .setName(t('settings.fcrReminder.enable.label'))
    .setDesc(
      createDescWithDocs(t('settings.fcrReminder.enable.description'), [
        {
          text: t('settings.fcrReminder.learnMore'),
          path: 'user/features/fcr-reminder/#configuration'
        }
      ])
    )
    .addToggle(toggle => {
      toggle.setValue(companionSettings.enabled);
      toggle.onChange(async val => {
        await PluginState.patchSettings([
          SettingsOps.set(['fcrReminderCompanion', 'enabled'], val)
        ]);
        rerender();
      });
    });

  // 2. Companion Settings UI when enabled
  if (companionSettings.enabled) {
    // 2.1. API Server URL
    new Setting(containerEl)
      .setName(t('settings.fcrReminder.apiUrl.label'))
      .setDesc(t('settings.fcrReminder.apiUrl.description'))
      .addText(text => {
        text.inputEl.type = 'text';
        text.setPlaceholder(t('settings.fcrReminder.apiUrl.placeholder'));
        text.setValue(companionSettings.apiUrl ?? '');
        text.onChange(val => {
          void PluginState.patchSettings(
            [SettingsOps.set(['fcrReminderCompanion', 'apiUrl'], val.trim())],
            { immediate: false }
          ).catch(err => console.error('[FcrReminder] Failed to update API URL:', err));
        });
        text.inputEl.addEventListener('blur', () => {
          void (async () => {
            await PluginState.flushDebouncedSave();
            const isOnline = await manager.checkDaemonStatus();
            if (bannerEl.isConnected) {
              bannerEl.classList.toggle('is-visible', !isOnline);
            }
          })();
        });
      });

    // 2.2. Offline Warning Banner element
    const bannerEl = containerEl.createDiv('full-calendar-companion-offline-banner');

    bannerEl.createEl('strong', {
      cls: 'full-calendar-companion-offline-banner-title',
      text: t('settings.fcrReminder.offlineBanner.title')
    });

    bannerEl.createSpan({
      text: t('settings.fcrReminder.offlineBanner.message')
    });

    // 2.3. Asynchronous Status Verification Check
    void (async () => {
      const isOnline = await manager.checkDaemonStatus();
      bannerEl.classList.toggle('is-visible', !isOnline);
    })();
  }
}

/**
 * Renders the consolidated FCR Reminder integration setting row with gear button.
 */
export function renderFcrReminderSettings(
  containerEl: HTMLElement,
  plugin: FullCalendarPlugin,
  rerender: () => void
): void {
  const manager = plugin.fcrReminderManager;
  const companionSettings = manager
    ? manager.getCompanionSettings()
    : PluginState.getSettings().fcrReminderCompanion;

  const statusText = companionSettings.enabled
    ? `Enabled · ${companionSettings.apiUrl || 'http://127.0.0.1:45677'}`
    : t('settings.common.off');
  const statusTone: StatusTone = companionSettings.enabled ? 'success' : 'muted';

  const setting = new Setting(containerEl)
    .setName(t('settings.fcrReminder.title'))
    .setDesc(
      createDescWithDocs(t('settings.fcrReminder.description'), [
        { text: t('settings.fcrReminder.learnMore'), path: 'user/features/fcr-reminder/' },
        {
          text: t('global.docs.troubleshooting'),
          path: 'user/guides/troubleshooting/#why-are-my-reminders-not-firing'
        }
      ])
    )
    .addToggle(toggle => {
      toggle.setValue(companionSettings.enabled);
      toggle.onChange(async val => {
        await PluginState.patchSettings([
          SettingsOps.set(['fcrReminderCompanion', 'enabled'], val)
        ]);
        rerender();
      });
    })
    .addExtraButton(button => {
      button
        .setIcon('gear')
        .setTooltip(t('settings.fcrReminder.configButton'))
        .onClick(() => {
          SettingsModal.open(
            plugin.app,
            {
              title: t('settings.fcrReminder.title') || 'FCR Reminder Companion',
              headerDesc: t('settings.fcrReminder.description'),
              docsLinks: [
                {
                  text: t('settings.fcrReminder.learnMore'),
                  path: 'user/features/fcr-reminder/'
                },
                {
                  text: t('global.docs.troubleshooting'),
                  path: 'user/guides/troubleshooting/#why-are-my-reminders-not-firing'
                }
              ],
              onClose: () => {
                void PluginState.flushDebouncedSave();
                rerender();
              }
            },
            (contentEl, rerenderModal) => {
              renderFcrReminderSettingsContent(contentEl, plugin, () => {
                rerenderModal();
              });
            }
          );
        });
    });

  appendStatusBadge(setting, statusText, statusTone);
  attachSearchKeywords(setting, [
    'fcr reminder',
    'companion',
    'daemon',
    'toast',
    'offline notifications',
    '45677'
  ]);
}
