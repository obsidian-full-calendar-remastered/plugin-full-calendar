/**
 * @file renderWorkspaces.ts
 * @brief Renders the workspace management section of the plugin settings tab.
 * @license See LICENSE.md
 */

import { PluginState } from '../../../core/PluginState';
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
            PluginState.getSettings().workspaces.push(workspace);
            void PluginState.saveSettings();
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

    PluginState.getSettings().workspaces.forEach((workspace, index) => {
      const workspaceItem = workspaceList.createDiv({ cls: 'ofc-workspace-item' });

      new Setting(workspaceItem)
        .setName(workspace.name)
        .setDesc(getWorkspaceDescription(workspace))
        .addButton(button => {
          button
            .setButtonText(t('settings.workspaces.buttons.edit'))
            .setIcon('pencil')
            .onClick(() => {
              new WorkspaceModal(plugin, workspace, false, updatedWorkspace => {
                PluginState.getSettings().workspaces[index] = updatedWorkspace;
                void PluginState.saveSettings();
                rerender();
              }).open();
            });
        })
        .addButton(button => {
          button
            .setButtonText(t('settings.workspaces.buttons.duplicate'))
            .setIcon('copy')
            .onClick(() => {
              const duplicatedWorkspace = createDefaultWorkspace(
                t('settings.workspaces.copyName', { name: workspace.name })
              );
              Object.assign(duplicatedWorkspace, {
                ...workspace,
                id: duplicatedWorkspace.id,
                name: duplicatedWorkspace.name
              });

              new WorkspaceModal(plugin, duplicatedWorkspace, true, newWorkspace => {
                PluginState.getSettings().workspaces.push(newWorkspace);
                void PluginState.saveSettings();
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
              PluginState.getSettings().activeWorkspace = workspace.id;
              await PluginState.saveSettings();
              rerender();
            });
        })
        .addButton(button => {
          button
            .setButtonText(t('settings.workspaces.buttons.delete'))
            .setIcon('trash-2')
            .setClass('mod-warning')
            .onClick(async () => {
              if (PluginState.getSettings().activeWorkspace === workspace.id) {
                PluginState.getSettings().activeWorkspace = null;
              }

              PluginState.getSettings().workspaces.splice(index, 1);
              await PluginState.saveSettings();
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
