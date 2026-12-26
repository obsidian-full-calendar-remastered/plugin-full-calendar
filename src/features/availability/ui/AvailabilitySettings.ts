/**
 * @file AvailabilitySettings.ts
 * @brief Renders configuration settings for the Availability Sharing feature in the plugin settings panel.
 * @license See LICENSE.md
 */

import { Modal, Setting } from 'obsidian';
import { showNotice } from '../../../utils/showNotice';
import { PluginState } from '../../../core/PluginState';
import {
  SettingsOps,
  SettingsValidationError,
  validateBusinessHoursBounds
} from '../../../core/settings';
import { CredentialStore } from '../../credentials/CredentialStore';
import FullCalendarPlugin from '../../../main';
import { t } from '../../i18n/i18n';
import { openExternalUrl } from '../../../utils/openExternalUrl';
import { createDescWithDocs } from '../../../ui/settings/docsLinks';
import {
  appendStatusBadge,
  attachSearchKeywords,
  type StatusTone
} from '../../../ui/settings/settingUiHelpers';

class AvailabilitySettingsModal extends Modal {
  private plugin: FullCalendarPlugin;
  private onChange: () => void;

  constructor(plugin: FullCalendarPlugin, onChange: () => void) {
    super(plugin.app);
    this.plugin = plugin;
    this.onChange = onChange;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();

    // Modal Title
    this.titleEl.setText(t('availability.settings.header'));

    // GitHub Personal Access Token
    const tokenSetting = new Setting(contentEl)
      .setName(t('availability.settings.githubPat'))
      .setDesc(
        createDescWithDocs(t('availability.settings.githubPatDesc'), [
          {
            text: t('availability.settings.links.guide'),
            path: 'user/features/availability/#setting-up-web-sharing'
          },
          {
            text: t('availability.settings.links.security'),
            path: 'user/settings/api/#secure-credential-storage'
          }
        ])
      )
      .addText(text => {
        text.inputEl.type = 'password';
        text.setValue(CredentialStore.getGitHubToken() || '').onChange(value => {
          CredentialStore.setGitHubToken(value ? value.trim() : null);
          void PluginState.saveSettings(false);
        });
      });

    // Setup/Onboarding Helper Link
    const descEl = tokenSetting.descEl;
    const linkDiv = descEl.createDiv({ cls: 'ofc-availability-desc-link' });
    const tokenLink = linkDiv.createEl('a', {
      text: t('availability.settings.githubPatLink'),
      cls: 'ofc-doc-link external-link'
    });
    tokenLink.setAttribute('href', '#');
    tokenLink.addEventListener('click', e => {
      e.preventDefault();
      openExternalUrl(
        'https://github.com/settings/tokens/new?scopes=gist&description=Obsidian%20Full%20Calendar%20Availability%20Sharing'
      );
    });

    // Data Privacy & Cleanup Info Section
    const privacySetting = new Setting(contentEl)
      .setName(t('availability.settings.privacyCleanupTitle'))
      .setDesc(
        createDescWithDocs(t('availability.settings.privacyCleanupDesc'), [
          {
            text: t('availability.settings.links.guide'),
            path: 'user/features/availability/#safety-invariants-warnings'
          }
        ])
      );

    const privacyDescEl = privacySetting.descEl;
    const privacyLinksDiv = privacyDescEl.createDiv({ cls: 'ofc-availability-desc-link' });

    privacyLinksDiv.createSpan({
      text: `${t('availability.settings.cleanupTokenHelp')} `
    });

    const gistDashboardLink = privacyLinksDiv.createEl('a', {
      text: t('availability.settings.cleanupGistLink'),
      cls: 'ofc-doc-link external-link'
    });
    gistDashboardLink.setAttribute('href', '#');
    gistDashboardLink.addEventListener('click', e => {
      e.preventDefault();
      openExternalUrl('https://gist.github.com/');
    });

    // Default Export Path
    new Setting(contentEl)
      .setName(t('availability.settings.exportPath'))
      .setDesc(
        createDescWithDocs(t('availability.settings.exportPathDesc'), [
          {
            text: t('availability.settings.links.guide'),
            path: 'user/features/availability/#configuration-settings'
          }
        ])
      )
      .addText(text => {
        text
          .setValue(PluginState.getSettings().availabilityExportPath || '')
          .setPlaceholder(t('availability.settings.exportPathPlaceholder'))
          .onChange(value => {
            void PluginState.patchSettings(
              [SettingsOps.set('availabilityExportPath', value.trim())],
              { immediate: false }
            ).catch(err => console.error('[Availability] Failed to save export path:', err));
          });
      });

    // Default Daily Start Hour
    new Setting(contentEl)
      .setName(t('availability.settings.startTime'))
      .setDesc(
        createDescWithDocs(t('availability.settings.startTimeDesc'), [
          {
            text: t('availability.settings.links.guide'),
            path: 'user/features/availability/#configuration-settings'
          }
        ])
      )
      .addText(text => {
        text.inputEl.type = 'time';
        text
          .setValue(PluginState.getSettings().availabilityDefaultTimeRange?.startTime || '09:00')
          .onChange(async value => {
            const cur = PluginState.getSettings().availabilityDefaultTimeRange;
            try {
              const { normalizedStart } = validateBusinessHoursBounds(
                value,
                cur?.endTime || '17:00',
                'Availability default time range'
              );
              await PluginState.patchSettings([
                SettingsOps.set(['availabilityDefaultTimeRange', 'startTime'], normalizedStart)
              ]);
            } catch (err) {
              text.setValue(cur?.startTime || '09:00');
              showNotice(err instanceof SettingsValidationError ? err.message : String(err), 5000);
            }
          });
      });

    // Default Daily End Hour
    new Setting(contentEl)
      .setName(t('availability.settings.endTime'))
      .setDesc(
        createDescWithDocs(t('availability.settings.endTimeDesc'), [
          {
            text: t('availability.settings.links.guide'),
            path: 'user/features/availability/#configuration-settings'
          }
        ])
      )
      .addText(text => {
        text.inputEl.type = 'time';
        text
          .setValue(PluginState.getSettings().availabilityDefaultTimeRange?.endTime || '17:00')
          .onChange(async value => {
            const cur = PluginState.getSettings().availabilityDefaultTimeRange;
            try {
              const { normalizedEnd } = validateBusinessHoursBounds(
                cur?.startTime || '09:00',
                value,
                'Availability default time range'
              );
              await PluginState.patchSettings([
                SettingsOps.set(['availabilityDefaultTimeRange', 'endTime'], normalizedEnd)
              ]);
            } catch (err) {
              text.setValue(cur?.endTime || '17:00');
              showNotice(err instanceof SettingsValidationError ? err.message : String(err), 5000);
            }
          });
      });
  }

  onClose(): void {
    void PluginState.flushDebouncedSave();
    super.onClose();
    this.onChange();
  }
}

export function renderAvailabilitySettings(
  containerEl: HTMLElement,
  plugin: FullCalendarPlugin,
  rerender: () => void
): void {
  const hasToken = Boolean(CredentialStore.getGitHubToken());
  const range = PluginState.getSettings().availabilityDefaultTimeRange;
  const rangeText = `${range?.startTime || '09:00'} - ${range?.endTime || '17:00'}`;
  const statusText = hasToken
    ? t('availability.settings.statusGist', { range: rangeText })
    : t('availability.settings.statusLocal', { range: rangeText });
  const statusTone: StatusTone = hasToken ? 'success' : 'muted';

  const setting = new Setting(containerEl)
    .setName(t('availability.settings.header'))
    .setDesc(
      createDescWithDocs(t('availability.settings.headerDesc'), [
        { text: t('availability.settings.links.guide'), path: 'user/features/availability/' },
        {
          text: t('availability.settings.links.security'),
          path: 'user/settings/api/#secure-credential-storage'
        },
        {
          text: t('availability.settings.links.privacy'),
          path: 'user/legal/privacy-policy/#outbound-network-requests'
        }
      ])
    )
    .addExtraButton(button => {
      button
        .setIcon('gear')
        .setTooltip(t('availability.settings.configureTooltip'))
        .onClick(() => {
          new AvailabilitySettingsModal(plugin, rerender).open();
        });
    });

  appendStatusBadge(setting, statusText, statusTone);
  attachSearchKeywords(setting, [
    'availability',
    'share',
    'gist',
    'github',
    'booking',
    'free busy'
  ]);
}
