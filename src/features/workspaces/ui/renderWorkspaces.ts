/**
 * @file renderWorkspaces.ts
 * @brief Renders the workspace management section of the plugin settings tab.
 * @license See LICENSE.md
 */

import { showNotice } from '../../../utils/showNotice';
import { PluginState } from '../../../core/PluginState';
import {
  SettingsOps,
  SettingsValidationError,
  areSettingValuesEqual
} from '../../../core/settings';
import { deepClone } from '../../../core/SettingsPersistence';
import { Setting } from 'obsidian';
import FullCalendarPlugin from '../../../main';
import { WorkspaceSettings, createDefaultWorkspace } from '../../../types/settings';
import { WorkspaceModal } from './WorkspaceModal';
import { t } from '../../i18n/i18n';
import { createDescWithDocs } from '../../../ui/settings/docsLinks';
import { attachSearchKeywords, createSettingsCard } from '../../../ui/settings/settingUiHelpers';

export function renderWorkspaceSettings(
  containerEl: HTMLElement,
  plugin: FullCalendarPlugin,
  rerender: () => void
): void {
  const card = createSettingsCard(containerEl, {
    heading: t('settings.workspaces.title'),
    desc: createDescWithDocs(t('settings.workspaces.description'), [
      { text: t('global.docs.workspacesGuide'), path: 'user/views/workspaces/' },
      { text: t('global.docs.viewsGuide'), path: 'user/settings/workspaces/' }
    ])
  });

  // Add workspace button
  const addWorkspaceSetting = new Setting(card.itemsEl)
    .setName(t('settings.workspaces.addNew.label'))
    .setDesc(
      createDescWithDocs(t('settings.workspaces.addNew.description'), [
        {
          text: t('global.docs.workspacesGuide'),
          path: 'user/views/workspaces/#creating-and-managing-workspaces'
        }
      ])
    )
    .addButton(button => {
      button
        .setButtonText(t('settings.workspaces.buttons.new'))
        .setIcon('plus')
        .onClick(() => {
          const newWorkspace = createDefaultWorkspace(t('settings.workspaces.defaultName'));
          new WorkspaceModal(plugin, newWorkspace, true, workspace => {
            void PluginState.patchSettings([SettingsOps.upsertById('workspaces', workspace)]).catch(
              err => {
                showNotice(
                  err instanceof SettingsValidationError ? err.message : String(err),
                  5000
                );
              }
            );
            rerender();
          }).open();
        });
    });

  attachSearchKeywords(addWorkspaceSetting, [
    'title filter',
    'title filters',
    'hide events',
    'working location',
    'office',
    'regex',
    'wildcard',
    'category filter',
    'visible calendars'
  ]);

  // Workspace list
  if (PluginState.getSettings().workspaces.length > 0) {
    const workspaceList = card.itemsEl.createDiv({ cls: 'ofc-workspace-list' });

    PluginState.getSettings().workspaces.forEach(workspace => {
      const workspaceItem = workspaceList.createDiv({ cls: 'ofc-workspace-item' });

      new Setting(workspaceItem)
        .setName(workspace.name)
        .setDesc(getWorkspaceDescription(workspace))
        .addButton(button => {
          button
            .setButtonText(t('settings.workspaces.buttons.edit'))
            .setIcon('pencil')
            .onClick(() => {
              const liveWs =
                PluginState.getSettings().workspaces.find(w => w.id === workspace.id) ?? workspace;
              const baseline = deepClone(liveWs);
              new WorkspaceModal(plugin, deepClone(liveWs), false, async updatedWorkspace => {
                const baseRec = baseline as unknown as Record<string, unknown>;
                const nextRec = updatedWorkspace as unknown as Record<string, unknown>;
                const allKeys = new Set([...Object.keys(baseRec), ...Object.keys(nextRec)]);
                const patch: Record<string, unknown> = {};
                const unsetKeys: (keyof WorkspaceSettings)[] = [];
                for (const key of allKeys) {
                  if (areSettingValuesEqual(baseRec[key], nextRec[key])) continue;
                  if (nextRec[key] === undefined) {
                    unsetKeys.push(key as keyof WorkspaceSettings);
                  } else {
                    patch[key] = nextRec[key];
                  }
                }
                if (Object.keys(patch).length > 0 || unsetKeys.length > 0) {
                  await PluginState.patchSettings([
                    SettingsOps.patchById('workspaces', baseline.id, patch, unsetKeys)
                  ]);
                }
                rerender();
              }).open();
            });
        })
        .addButton(button => {
          button
            .setButtonText(t('settings.workspaces.buttons.duplicate'))
            .setIcon('copy')
            .onClick(() => {
              const liveWs =
                PluginState.getSettings().workspaces.find(w => w.id === workspace.id) ?? workspace;
              const generated = createDefaultWorkspace(
                t('settings.workspaces.copyName', { name: liveWs.name })
              );
              const duplicatedWorkspace: WorkspaceSettings = {
                ...deepClone(liveWs),
                id: generated.id,
                name: generated.name
              };

              new WorkspaceModal(plugin, duplicatedWorkspace, true, async newWorkspace => {
                await PluginState.patchSettings([
                  SettingsOps.upsertById('workspaces', newWorkspace)
                ]);
                rerender();
              }).open();
            });
        })
        .addButton(button => {
          const isActive = PluginState.getSettings().activeWorkspace === workspace.id;
          button
            .setButtonText(
              isActive
                ? t('settings.workspaces.buttons.active')
                : t('settings.workspaces.buttons.activate')
            )
            .setIcon(isActive ? 'check' : 'play')
            .setDisabled(isActive)
            .onClick(async () => {
              await PluginState.patchSettings([SettingsOps.set('activeWorkspace', workspace.id)]);
              rerender();
            });
        })
        .addButton(button => {
          button
            .setButtonText(t('settings.workspaces.buttons.delete'))
            .setIcon('trash-2')
            .setClass('mod-warning')
            .onClick(async () => {
              await PluginState.patchSettings([SettingsOps.removeById('workspaces', workspace.id)]);
              rerender();
            });
        });
    });
  }
}

function getWorkspaceDescription(workspace: WorkspaceSettings): string {
  const parts: string[] = [];

  if (workspace.defaultView?.desktop || workspace.defaultView?.mobile) {
    const views = [];
    if (workspace.defaultView.desktop) views.push(`Desktop: ${workspace.defaultView.desktop}`);
    if (workspace.defaultView.mobile) views.push(`Mobile: ${workspace.defaultView.mobile}`);
    parts.push(views.join(', '));
  }

  if (workspace.visibleCalendars?.length) {
    parts.push(`Shows ${workspace.visibleCalendars.length} calendar(s)`);
  }

  if (workspace.categoryFilter?.categories.length) {
    const mode = workspace.categoryFilter.mode === 'show-only' ? 'Shows' : 'Hides';
    parts.push(
      `${mode} ${workspace.categoryFilter.categories.length} categor${workspace.categoryFilter.categories.length === 1 ? 'y' : 'ies'}`
    );
  }

  if (workspace.titleFilter?.patterns.length) {
    const mode = workspace.titleFilter.mode === 'show-only' ? 'Shows' : 'Hides';
    const count = workspace.titleFilter.patterns.length;
    parts.push(`${mode} ${count} title pattern${count === 1 ? '' : 's'}`);
  }

  return parts.length > 0 ? parts.join(' • ') : 'Default settings';
}
