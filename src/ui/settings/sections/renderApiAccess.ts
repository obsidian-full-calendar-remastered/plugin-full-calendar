import { Modal, Setting, App } from 'obsidian';
import { PluginState } from '../../../core/PluginState';
import { SettingsOps } from '../../../core/settings';
import type FullCalendarPlugin from '../../../main';
import type { ApiScope, ApiTokenRecord } from '../../../types/settings';
import { API_SCOPES, FULL_ACCESS_SCOPE } from '../../../api/apiScopes';
import { t } from '../../../features/i18n/i18n';
import { createDescWithDocs, createDocsLinksFragment } from '../docsLinks';
import { SettingsModal } from '../../modals/SettingsModal';
import { CopyTextModal } from '../../modals/CopyTextModal';
import { appendStatusBadge, attachSearchKeywords, type StatusTone } from '../settingUiHelpers';

type TokenEntry = [string, ApiTokenRecord];

function summarizeScopes(scopes: ApiScope[] | undefined): string {
  if (!Array.isArray(scopes) || scopes.length === 0) {
    return 'No permissions';
  }
  if (scopes.includes(FULL_ACCESS_SCOPE)) {
    return 'Full control';
  }
  return scopes.join(', ');
}

function groupTokensByPlugin(tokens: TokenEntry[]): Map<string, TokenEntry[]> {
  const grouped = new Map<string, TokenEntry[]>();
  tokens.forEach(entry => {
    const record = entry[1];
    if (!record || typeof record !== 'object' || typeof record.pluginId !== 'string') {
      return;
    }
    const pluginId = record.pluginId;
    if (!grouped.has(pluginId)) {
      grouped.set(pluginId, []);
    }
    grouped.get(pluginId)?.push(entry);
  });
  return grouped;
}

function sanitizeScopes(scopes: ApiScope[]): ApiScope[] {
  if (scopes.includes(FULL_ACCESS_SCOPE)) {
    return [FULL_ACCESS_SCOPE];
  }
  return Array.from(new Set(scopes));
}

class ApiAccessModal extends Modal {
  private pluginId: string;
  private grantedScopes: Set<ApiScope>;
  private onSave: (scopes: ApiScope[]) => void;

  constructor(
    app: FullCalendarPlugin['app'],
    pluginId: string,
    currentScopes: ApiScope[],
    onSave: (scopes: ApiScope[]) => void
  ) {
    super(app);
    this.pluginId = pluginId;
    this.grantedScopes = new Set(currentScopes);
    this.onSave = onSave;
  }

  onOpen() {
    const { contentEl, titleEl } = this;
    titleEl.setText(t('api.settings.title'));

    contentEl.createEl('p', {
      text: t('api.settings.managePermissions', { pluginId: this.pluginId })
    });

    const scopesContainer = contentEl.createDiv({ cls: 'ofc-auth-scopes' });

    API_SCOPES.forEach(scope => {
      const row = scopesContainer.createDiv({ cls: 'ofc-auth-scope-row' });
      if (scope.risky) {
        row.addClass('is-risky');
      }

      const label = row.createEl('label', { cls: 'ofc-auth-scope-label' });
      const checkbox = label.createEl('input');
      checkbox.setAttribute('type', 'checkbox');
      checkbox.checked = this.grantedScopes.has(scope.id);
      checkbox.onchange = () => {
        if (checkbox.checked) {
          this.grantedScopes.add(scope.id);
        } else {
          this.grantedScopes.delete(scope.id);
        }
        updateSaveState();
      };
      label.createSpan({ text: scope.label });
      row.createDiv({ cls: 'ofc-auth-scope-desc', text: scope.description });
    });

    const buttonContainer = contentEl.createDiv({ cls: 'ofc-auth-buttons' });
    const cancelBtn = buttonContainer.createEl('button', { text: t('api.settings.cancel') });
    cancelBtn.onclick = () => this.close();

    const saveBtn = buttonContainer.createEl('button', {
      text: t('api.settings.save'),
      cls: 'mod-cta'
    });
    const updateSaveState = () => {
      saveBtn.disabled = this.grantedScopes.size === 0;
    };
    updateSaveState();

    saveBtn.onclick = () => {
      const nextScopes = sanitizeScopes(Array.from(this.grantedScopes));
      if (nextScopes.length === 0) {
        return;
      }
      this.onSave(nextScopes);
      this.close();
    };
  }

  onClose() {
    this.contentEl.empty();
  }
}

class GeneratePatModal extends Modal {
  private tokenName: string = '';
  private selectedScopes: Set<ApiScope> = new Set();
  private onGenerate: (name: string, scopes: ApiScope[]) => void;

  constructor(app: App, onGenerate: (name: string, scopes: ApiScope[]) => void) {
    super(app);
    this.onGenerate = onGenerate;
  }

  onOpen() {
    const { contentEl, titleEl } = this;
    titleEl.setText(t('api.settings.patModalTitle'));

    const descEl = contentEl.createDiv({ cls: 'ofc-settings-modal-docs ofc-pat-modal-docs' });
    descEl.appendChild(
      createDescWithDocs(t('api.settings.patModalDesc'), [
        {
          text: t('global.docs.patDocumentation'),
          path: 'user/features/api/#1-setup-configuration'
        },
        {
          text: t('global.docs.scopesAndPermissions'),
          path: 'user/settings/api/#permission-scopes'
        }
      ])
    );

    new Setting(contentEl)
      .setName(t('api.settings.patModalName'))
      .setDesc(t('api.settings.patModalNameDesc'))
      .addText(text => {
        text.onChange(value => {
          this.tokenName = value;
          updateGenerateButton();
        });
      });

    contentEl.createEl('h3', { text: t('api.settings.patModalPermissions') });
    const scopesContainer = contentEl.createDiv({ cls: 'ofc-auth-scopes' });

    API_SCOPES.forEach(scope => {
      const row = scopesContainer.createDiv({ cls: 'ofc-auth-scope-row' });
      if (scope.risky) {
        row.addClass('is-risky');
      }

      const label = row.createEl('label', { cls: 'ofc-auth-scope-label' });
      const checkbox = label.createEl('input');
      checkbox.setAttribute('type', 'checkbox');
      checkbox.checked = false;
      checkbox.onchange = () => {
        if (checkbox.checked) {
          this.selectedScopes.add(scope.id);
        } else {
          this.selectedScopes.delete(scope.id);
        }
        updateGenerateButton();
      };
      label.createSpan({ text: scope.label });
      row.createDiv({ cls: 'ofc-auth-scope-desc', text: scope.description });
    });

    const buttonContainer = contentEl.createDiv({ cls: 'ofc-auth-buttons' });
    const cancelBtn = buttonContainer.createEl('button', {
      text: t('api.settings.patModalCancel')
    });
    cancelBtn.onclick = () => this.close();

    const generateBtn = buttonContainer.createEl('button', {
      text: t('api.settings.patModalGenerate'),
      cls: 'mod-cta'
    });
    generateBtn.disabled = true;

    const updateGenerateButton = () => {
      generateBtn.disabled = !this.tokenName.trim() || this.selectedScopes.size === 0;
    };

    generateBtn.onclick = () => {
      const name = this.tokenName.trim();
      const scopes = Array.from(this.selectedScopes);
      this.close();
      this.onGenerate(name, scopes);
    };
  }

  onClose() {
    this.contentEl.empty();
  }
}

export function renderApiAccessSettingsContent(
  containerEl: HTMLElement,
  plugin: FullCalendarPlugin,
  onChange: () => void
): void {
  const settings = PluginState.getSettings();

  // --- 1. LOCAL REST SERVER CONFIGURATION ---
  new Setting(containerEl)
    .setName(t('api.settings.serverTitle'))
    .setHeading()
    .setDesc(
      createDocsLinksFragment([
        {
          text: t('global.docs.restServerDocumentation'),
          path: 'user/features/api/#1-setup-configuration'
        },
        { text: t('global.docs.restApiArchitecture'), path: 'architecture/api/rest-server/' }
      ])
    );

  new Setting(containerEl)
    .setName(t('api.settings.serverEnable'))
    .setDesc(
      createDescWithDocs(t('api.settings.serverEnableDesc'), [
        {
          text: t('global.docs.localServerSetup'),
          path: 'user/features/api/#1-setup-configuration'
        }
      ])
    )
    .addToggle(toggle => {
      toggle.setValue(settings.enableLocalServer).onChange(value => {
        void (async () => {
          await PluginState.patchSettings([SettingsOps.set('enableLocalServer', value)]);
          onChange();
        })();
      });
    });

  new Setting(containerEl)
    .setName(t('api.settings.serverPort'))
    .setDesc(t('api.settings.serverPortDesc'))
    .addText(text => {
      text
        .setValue(String(settings.localServerPort))
        .setPlaceholder('8540')
        .onChange(value => {
          void (async () => {
            const port = parseInt(value, 10);
            if (!isNaN(port) && port >= 1024 && port <= 65535) {
              await PluginState.patchSettings([SettingsOps.set('localServerPort', port)], {
                immediate: false
              });
            }
          })();
        });
    });

  // --- 2. PERSONAL ACCESS TOKENS (PATs) ---
  const patSetting = new Setting(containerEl)
    .setName(t('api.settings.patTitle'))
    .setHeading()
    .setDesc(
      createDocsLinksFragment([
        {
          text: t('global.docs.personalAccessTokens'),
          path: 'user/features/api/#1-setup-configuration'
        },
        { text: t('global.docs.scopesAndSecurity'), path: 'user/settings/api/#permission-scopes' }
      ])
    );

  const tokenStore = settings.apiTokens || {};
  const tokenEntries = Object.entries(tokenStore) as TokenEntry[];

  const pluginTokens = tokenEntries.filter(entry => entry[1].pluginId !== 'personal');
  const personalTokens = tokenEntries.filter(entry => entry[1].pluginId === 'personal');

  patSetting.addButton(btn => {
    btn
      .setButtonText(t('api.settings.patGenerate'))
      .setCta()
      .onClick(() => {
        const modal = new GeneratePatModal(plugin.app, (name, scopes) => {
          void (async () => {
            const token = `ofc_pat_${crypto.randomUUID()}`;
            const record: ApiTokenRecord = {
              pluginId: 'personal',
              reason: name,
              requestedScopes: scopes,
              grantedScopes: scopes,
              grantedAt: Date.now()
            };
            await PluginState.patchSettings([SettingsOps.set(['apiTokens', token], record)]);
            onChange();

            new CopyTextModal(plugin.app, {
              titleText: t('api.settings.patSuccessTitle'),
              descriptionText: t('api.settings.patSuccessDesc', { name }),
              valueToCopy: token,
              autoCloseOnCopy: false,
              copyButtonLabel: t('api.settings.patSuccessCopy'),
              copiedButtonLabel: t('api.settings.patSuccessCopied'),
              closeButtonLabel: t('api.settings.patSuccessClose')
            }).open();
          })();
        });
        modal.open();
      });
  });

  if (personalTokens.length === 0) {
    containerEl.createEl('p', {
      text: t('api.settings.patNone'),
      cls: 'setting-item-description'
    });
  } else {
    personalTokens.forEach(([token, record]) => {
      const scopeSummary = summarizeScopes(record.grantedScopes);
      const createdStr = new Date(record.grantedAt).toLocaleDateString();
      const lastUsedStr = record.lastUsedAt
        ? new Date(record.lastUsedAt).toLocaleString()
        : t('api.settings.patNeverUsed');

      const desc = [
        t('api.settings.patScopes', { scopes: scopeSummary }),
        t('api.settings.patCreated', { date: createdStr }),
        t('api.settings.patLastUsed', { date: lastUsedStr })
      ].join(' · ');

      new Setting(containerEl)
        .setName(record.reason)
        .setDesc(desc)
        .addButton(btn => {
          btn
            .setButtonText(t('api.settings.revoke'))
            .setClass('mod-warning')
            .onClick(() => {
              void (async () => {
                await PluginState.patchSettings([
                  SettingsOps.unset(['apiTokens', token]),
                  SettingsOps.unset(['authorizedTokens', token])
                ]);
                onChange();
              })();
            });
        });
    });
  }

  // --- 3. AUTHORIZED PLUGINS ---
  new Setting(containerEl)
    .setName(t('api.settings.title'))
    .setHeading()
    .setDesc(
      createDocsLinksFragment([
        {
          text: t('global.docs.authorizedPluginsGuide'),
          path: 'user/settings/api/#api-token-management'
        },
        {
          text: t('global.docs.securityBestPractices'),
          path: 'user/settings/api/#security-best-practices'
        }
      ])
    );

  if (pluginTokens.length === 0) {
    containerEl.createEl('p', {
      text: t('api.settings.noAuthorizedPlugins'),
      cls: 'setting-item-description'
    });
    return;
  }

  const grouped = groupTokensByPlugin(pluginTokens);

  grouped.forEach((entries, pluginId) => {
    const grantedScopes = sanitizeScopes(entries.flatMap(entry => entry[1].grantedScopes || []));
    const reasons = Array.from(new Set(entries.map(entry => entry[1].reason).filter(Boolean)));
    const reasonSummary = reasons.length > 0 ? `Reason: ${reasons.join('; ')}` : '';
    const scopeSummary = summarizeScopes(grantedScopes);

    new Setting(containerEl)
      .setName(pluginId)
      .setDesc([scopeSummary, reasonSummary].filter(Boolean).join(' · '))
      .addButton(btn => {
        btn.setButtonText(t('api.settings.editAccess')).onClick(() => {
          const modal = new ApiAccessModal(plugin.app, pluginId, grantedScopes, scopes => {
            const liveTokens = PluginState.getSettings().apiTokens || {};
            const ops = entries.map(([token, record]) => {
              const currentRecord = liveTokens[token] ?? record;
              return SettingsOps.set(['apiTokens', token], {
                ...currentRecord,
                grantedScopes: scopes
              });
            });
            void PluginState.patchSettings(ops);
            onChange();
          });
          modal.open();
        });
      })
      .addButton(btn => {
        btn
          .setButtonText(t('api.settings.revoke'))
          .setClass('mod-warning')
          .onClick(() => {
            void (async () => {
              const ops = entries.flatMap(([token]) => [
                SettingsOps.unset(['apiTokens', token]),
                SettingsOps.unset(['authorizedTokens', token])
              ]);
              await PluginState.patchSettings(ops);
              onChange();
            })();
          });
      });
  });
}

/**
 * Renders the consolidated API Access setting row with gear button.
 */
export function renderApiAccessSettings(
  containerEl: HTMLElement,
  plugin: FullCalendarPlugin,
  onChange: () => void
): void {
  const settings = PluginState.getSettings();
  const tokens = Object.values(settings.apiTokens || {});
  const patCount = tokens.filter(rec => rec.pluginId === 'personal').length;
  const pluginCount = new Set(
    tokens.filter(rec => rec.pluginId !== 'personal').map(rec => rec.pluginId)
  ).size;

  const serverStatus = settings.enableLocalServer
    ? `REST on (:${settings.localServerPort || 8540})`
    : 'REST off';
  const statusText = `${serverStatus} · ${patCount} PATs · ${pluginCount} plugins`;
  const statusTone: StatusTone = settings.enableLocalServer ? 'success' : 'muted';

  const setting = new Setting(containerEl)
    .setName(t('api.settings.title'))
    .setDesc(
      createDescWithDocs(t('api.settings.rowDesc'), [
        { text: t('global.docs.developerApiAndRestServer'), path: 'user/features/api/' },
        { text: t('global.docs.apiAndSecuritySettings'), path: 'user/settings/api/' },
        { text: t('global.docs.troubleshooting'), path: 'user/guides/troubleshooting/' }
      ])
    )
    .addToggle(toggle => {
      toggle.setValue(settings.enableLocalServer).onChange(value => {
        void (async () => {
          await PluginState.patchSettings([SettingsOps.set('enableLocalServer', value)]);
          onChange();
        })();
      });
    })
    .addExtraButton(button => {
      button
        .setIcon('gear')
        .setTooltip(t('api.settings.configureTooltip'))
        .onClick(() => {
          SettingsModal.open(
            plugin.app,
            {
              title: t('api.settings.title') || 'API access',
              docsLinks: [
                { text: t('global.docs.developerApiAndRestServer'), path: 'user/features/api/' },
                { text: t('global.docs.apiAndSecuritySettings'), path: 'user/settings/api/' },
                { text: t('global.docs.troubleshooting'), path: 'user/guides/troubleshooting/' }
              ],
              onClose: () => {
                void PluginState.flushDebouncedSave();
                onChange();
              }
            },
            (contentEl, rerenderModal) => {
              renderApiAccessSettingsContent(contentEl, plugin, () => {
                rerenderModal();
              });
            }
          );
        });
    });

  appendStatusBadge(setting, statusText, statusTone);
  attachSearchKeywords(setting, [
    'api',
    'rest',
    'server',
    'port',
    '8540',
    'pat',
    'personal access token',
    'scopes',
    'authorized plugins',
    'cli'
  ]);
}
