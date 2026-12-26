/**
 * @file renderGoogle.ts
 * @brief Renders the Google Account management section and modal content.
 * @license See LICENSE.md
 */

import { Setting } from 'obsidian';
import { PluginState } from '../../../core/PluginState';
import { SettingsOps } from '../../../core/settings';
import FullCalendarPlugin from '../../../main';
import { GoogleAuthManager } from '../auth/GoogleAuthManager';
import { startGoogleLogin } from '../auth/auth';
import { CredentialStore } from '../../../features/credentials/CredentialStore';
import { t } from '../../../features/i18n/i18n';
import { createDescWithDocs } from '../../../ui/settings/docsLinks';
import { SettingsModal } from '../../../ui/modals/SettingsModal';
import {
  appendStatusBadge,
  attachSearchKeywords,
  type StatusTone
} from '../../../ui/settings/settingUiHelpers';

/**
 * Renders the internal Google settings controls (used inside the common SettingsModal).
 */
export function renderGoogleSettingsContent(
  containerEl: HTMLElement,
  plugin: FullCalendarPlugin,
  rerender: () => void
): void {
  const authManager = new GoogleAuthManager(plugin);

  // Copy-paste Auth toggle
  new Setting(containerEl)
    .setName(t('google.copyPasteAuth.enable.label'))
    .setDesc(
      createDescWithDocs(t('google.copyPasteAuth.enable.description'), [
        {
          text: t('global.docs.troubleshooting'),
          path: 'user/guides/troubleshooting/#google-calendar-authentication-manual-flow'
        }
      ])
    )
    .addToggle(toggle => {
      toggle.setValue(PluginState.getSettings().googleUseCopyPasteAuth).onChange(async value => {
        await PluginState.patchSettings([SettingsOps.set('googleUseCopyPasteAuth', value)]);
        rerender();
      });
    });

  // Custom credentials toggle
  new Setting(containerEl)
    .setName(t('google.customCredentials.enable.label'))
    .setDesc(
      createDescWithDocs(t('google.customCredentials.enable.description'), [
        {
          text: t('global.docs.googleCalendarSetup'),
          path: 'user/calendars/gcal/#advanced-custom-google-cloud-credentials-optional'
        }
      ])
    )
    .addToggle(toggle => {
      toggle.setValue(PluginState.getSettings().useCustomGoogleClient).onChange(async value => {
        await PluginState.patchSettings([SettingsOps.set('useCustomGoogleClient', value)]);
        rerender();
      });
    });

  // Custom credentials inputs (only shown when toggle is enabled)
  if (PluginState.getSettings().useCustomGoogleClient) {
    new Setting(containerEl)
      .setName(t('google.customCredentials.clientId.label'))
      .setDesc(t('google.customCredentials.clientId.description'))
      .addText(text => {
        text.setValue(PluginState.getSettings().googleClientId).onChange(async value => {
          await PluginState.patchSettings([SettingsOps.set('googleClientId', value)], {
            immediate: false
          });
        });
      });

    new Setting(containerEl)
      .setName(t('google.customCredentials.clientSecret.label'))
      .setDesc(t('google.customCredentials.clientSecret.description'))
      .addText(text => {
        text.inputEl.type = 'password';
        text.setValue(CredentialStore.getGoogleClientSecret()).onChange(async value => {
          CredentialStore.setGoogleClientSecret(value.trim());
          await PluginState.saveSettings(false);
        });
      });
  }

  containerEl.createEl('h3', { text: t('google.title') });

  const accounts = PluginState.getSettings().googleAccounts || [];

  if (accounts.length === 0) {
    containerEl.createEl('p', {
      text: t('google.noAccounts'),
      cls: 'setting-item-description'
    });
  }

  accounts.forEach(account => {
    const hasToken = CredentialStore.hasGoogleRefreshToken(account.id);
    const isTokenMissingOrExpired = !hasToken || account.expiryDate === null;
    const displayName =
      account.email + (hasToken ? '' : ` (${t('settings.credentials.keychainMissing')})`);
    const setting = new Setting(containerEl)
      .setName(displayName)
      .setDesc(t('google.accountDescription', { id: account.id }));

    setting.addButton(button => {
      button.setButtonText(t('google.buttons.reconnect') || 'Reconnect').onClick(async () => {
        await startGoogleLogin(plugin, 'calendar', {
          isReconnect: true,
          ...(account.email && account.email.includes('@') ? { email: account.email } : {})
        });
        rerender();
      });

      if (isTokenMissingOrExpired) {
        button.setCta();
      }
    });

    setting.addButton(button => {
      button
        .setButtonText(t('google.buttons.disconnect'))
        .setClass('mod-warning')
        .onClick(async () => {
          await authManager.removeAccount(account.id);
          rerender();
        });
    });
  });
}

/**
 * Renders the consolidated Google integration setting row with gear button.
 */
export function renderGoogleSettings(
  containerEl: HTMLElement,
  plugin: FullCalendarPlugin,
  rerender: () => void
): void {
  const accounts = PluginState.getSettings().googleAccounts || [];
  const hasMissingToken = accounts.some(acc => !CredentialStore.hasGoogleRefreshToken(acc.id));

  let statusText: string;
  let statusTone: StatusTone;
  if (accounts.length === 0) {
    statusText = t('settings.integrations.status.notConnected');
    statusTone = 'muted';
  } else if (hasMissingToken) {
    statusText = t('settings.integrations.status.missingTokenWarning');
    statusTone = 'warning';
  } else {
    statusText = t('settings.integrations.status.accountsConnected', { count: accounts.length });
    statusTone = 'success';
  }

  const setting = new Setting(containerEl)
    .setName(t('google.title'))
    .setDesc(
      createDescWithDocs(t('google.description'), [
        { text: t('global.docs.googleCalendarSetup'), path: 'user/calendars/gcal/' },
        {
          text: t('global.docs.calendarSourcesSettings'),
          path: 'user/settings/sources/#remote-cloud-sources'
        },
        {
          text: t('global.docs.troubleshooting'),
          path: 'user/guides/troubleshooting/#google-outlook-calendars'
        }
      ])
    )
    .addExtraButton(button => {
      button
        .setIcon('gear')
        .setTooltip(t('google.configTooltip'))
        .onClick(() => {
          SettingsModal.open(
            plugin.app,
            {
              title: t('google.title') || 'Google Accounts',
              docsLinks: [
                { text: t('global.docs.googleCalendarSetup'), path: 'user/calendars/gcal/' },
                {
                  text: t('global.docs.calendarSourcesSettings'),
                  path: 'user/settings/sources/#remote-cloud-sources'
                },
                {
                  text: t('global.docs.troubleshooting'),
                  path: 'user/guides/troubleshooting/#google-outlook-calendars'
                }
              ],
              onClose: () => {
                void PluginState.flushDebouncedSave();
                rerender();
              }
            },
            (contentEl, rerenderModal) => {
              renderGoogleSettingsContent(contentEl, plugin, () => {
                rerenderModal();
              });
            }
          );
        });
    });

  appendStatusBadge(setting, statusText, statusTone);
  attachSearchKeywords(setting, [
    'google',
    'oauth',
    'gmail',
    'google tasks',
    'copy-paste',
    'client id',
    'client secret'
  ]);
}
