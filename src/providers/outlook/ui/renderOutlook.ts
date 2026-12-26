/**
 * @file renderOutlook.ts
 * @brief Renders the Microsoft Outlook management section and modal content.
 * @license See LICENSE.md
 */

import { Setting } from 'obsidian';
import FullCalendarPlugin from '../../../main';
import { PluginState } from '../../../core/PluginState';
import { SettingsOps } from '../../../core/settings';
import { OutlookAuthManager } from '../auth/OutlookAuthManager';
import { startOutlookLogin } from '../auth/auth';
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
 * Renders the internal Outlook settings controls (used inside the common SettingsModal).
 */
export function renderOutlookSettingsContent(
  containerEl: HTMLElement,
  plugin: FullCalendarPlugin,
  rerender: () => void
): void {
  const authManager = new OutlookAuthManager(plugin);

  new Setting(containerEl)
    .setName(t('outlook.customCredentials.enable.label'))
    .setDesc(
      createDescWithDocs(t('outlook.customCredentials.enable.description'), [
        { text: t('outlook.docs.setupGuide'), path: 'user/calendars/outlook/#setup' },
        {
          text: t('global.docs.troubleshooting'),
          path: 'user/guides/troubleshooting/#outlook-calendar'
        }
      ])
    )
    .addToggle(toggle => {
      toggle.setValue(PluginState.getSettings().useCustomMicrosoftClient).onChange(async value => {
        await PluginState.patchSettings([SettingsOps.set('useCustomMicrosoftClient', value)]);
        rerender();
      });
    });

  if (PluginState.getSettings().useCustomMicrosoftClient) {
    new Setting(containerEl)
      .setName(t('outlook.config.clientId.label'))
      .setDesc(t('outlook.config.clientId.description'))
      .addText(text => {
        text.setPlaceholder(t('outlook.config.clientIdPlaceholder'));
        text.setValue(PluginState.getSettings().microsoftClientId || '').onChange(async value => {
          await PluginState.patchSettings([SettingsOps.set('microsoftClientId', value)], {
            immediate: false
          });
        });
      });

    new Setting(containerEl)
      .setName(t('outlook.config.proxyUrl.label'))
      .setDesc(t('outlook.config.proxyUrl.description'))
      .addText(text => {
        text.setPlaceholder(t('outlook.config.proxyUrl.placeholder'));
        text
          .setValue(PluginState.getSettings().microsoftProxyBaseUrl || '')
          .onChange(async value => {
            await PluginState.patchSettings([SettingsOps.set('microsoftProxyBaseUrl', value)], {
              immediate: false
            });
          });
      });
  }

  containerEl.createEl('h3', { text: t('outlook.title') });

  const accounts = PluginState.getSettings().microsoftAccounts || [];
  if (accounts.length === 0) {
    containerEl.createEl('p', {
      text: t('outlook.noAccounts'),
      cls: 'setting-item-description'
    });
  }

  accounts.forEach(account => {
    const hasToken = CredentialStore.hasMicrosoftRefreshToken(account.id);
    const isTokenMissingOrExpired = !hasToken || account.expiryDate === null;
    const displayName =
      account.email + (hasToken ? '' : ` (${t('settings.credentials.keychainMissing')})`);
    const setting = new Setting(containerEl)
      .setName(displayName)
      .setDesc(t('outlook.accountDescription', { id: account.id }));

    setting.addButton(button => {
      button.setButtonText(t('outlook.buttons.reconnect') || 'Reconnect').onClick(async () => {
        await startOutlookLogin(plugin, {
          isReconnect: true,
          email: account.email
        });
        rerender();
      });

      if (isTokenMissingOrExpired) {
        button.setCta();
      }
    });

    setting.addButton(button => {
      button
        .setButtonText(t('outlook.buttons.disconnect'))
        .setClass('mod-warning')
        .onClick(async () => {
          await authManager.removeAccount(account.id);
          rerender();
        });
    });
  });
}

/**
 * Renders the consolidated Outlook integration setting row with gear button.
 */
export function renderOutlookSettings(
  containerEl: HTMLElement,
  plugin: FullCalendarPlugin,
  rerender: () => void
): void {
  const accounts = PluginState.getSettings().microsoftAccounts || [];
  const hasMissingToken = accounts.some(acc => !CredentialStore.hasMicrosoftRefreshToken(acc.id));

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
    .setName(t('outlook.title'))
    .setDesc(
      createDescWithDocs(t('outlook.description'), [
        { text: t('outlook.docs.setupGuide'), path: 'user/calendars/outlook/' },
        {
          text: t('outlook.misc.settingsSourcesLink'),
          path: 'user/settings/sources/#remote-cloud-sources'
        },
        {
          text: t('global.docs.troubleshooting'),
          path: 'user/guides/troubleshooting/#outlook-calendar'
        }
      ])
    )
    .addExtraButton(button => {
      button
        .setIcon('gear')
        .setTooltip(t('outlook.configTooltip'))
        .onClick(() => {
          SettingsModal.open(
            plugin.app,
            {
              title: t('outlook.title') || 'Outlook Accounts',
              docsLinks: [
                {
                  text: t('outlook.docs.setupGuide'),
                  path: 'user/calendars/outlook/'
                },
                {
                  text: t('outlook.misc.settingsSourcesLink'),
                  path: 'user/settings/sources/#remote-cloud-sources'
                },
                {
                  text: t('global.docs.troubleshooting'),
                  path: 'user/guides/troubleshooting/#outlook-calendar'
                }
              ],
              onClose: () => {
                void PluginState.flushDebouncedSave();
                rerender();
              }
            },
            (contentEl, rerenderModal) => {
              renderOutlookSettingsContent(contentEl, plugin, () => {
                rerenderModal();
              });
            }
          );
        });
    });

  appendStatusBadge(setting, statusText, statusTone);
  attachSearchKeywords(setting, ['outlook', 'microsoft', 'oauth', 'client id', 'proxy']);
}
