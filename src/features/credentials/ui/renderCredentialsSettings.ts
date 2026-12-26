import { Setting } from 'obsidian';
import { PluginState } from '../../../core/PluginState';
import { SettingsOps } from '../../../core/settings';
import { t } from '../../i18n/i18n';
import { createDescWithDocs } from '../../../ui/settings/docsLinks';
import { attachSearchKeywords } from '../../../ui/settings/settingUiHelpers';

/**
 * Renders the toggle setting for storing credentials in plaintext (legacy/sync compatibility).
 */
export function renderCredentialsSettings(containerEl: HTMLElement, onChange: () => void): void {
  const setting = new Setting(containerEl)
    .setName(t('settings.credentials.legacyToggle.name'))
    .setDesc(
      createDescWithDocs(t('settings.credentials.legacyToggle.desc'), [
        {
          text: t('global.docs.secureCredentialStorage'),
          path: 'user/settings/api/#secure-credential-storage'
        },
        {
          text: t('global.docs.troubleshooting'),
          path: 'user/guides/troubleshooting/#mobile-authentication-workaround'
        }
      ])
    )
    .addToggle(toggle => {
      toggle
        .setValue(PluginState.getSettings().useLegacyPlaintextCredentials)
        .onChange(async value => {
          await PluginState.patchSettings([
            SettingsOps.set('useLegacyPlaintextCredentials', value)
          ]);
          onChange();
        });
    });

  attachSearchKeywords(setting, ['credentials', 'keychain', 'plaintext', 'sync', 'secret']);
}
