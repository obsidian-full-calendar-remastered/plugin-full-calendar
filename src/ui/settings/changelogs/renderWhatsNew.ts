/**
 * @file renderWhatsNew.ts
 * @brief Renders the "What's New" section using native Obsidian components.
 * @license See LICENSE.md
 */

import { PluginState } from '../../../core/PluginState';
import { SettingsOps } from '../../../core/settings';
import { Setting } from 'obsidian';
import { changelogData } from './changelogData';
import './changelog.css';
import { t } from '../../../features/i18n/i18n';
import FullCalendarPlugin from '../../../main';
import { WhatsNewModal } from '../../modals/WhatsNewModal';
import * as ReactDOM from 'react-dom/client';
import { createElement } from 'react';
import { VersionSection } from './Changelog';
import type { FullCalendarSettingTab } from '../SettingsTab';
import { createDescWithDocs } from '../docsLinks';

/**
 * Checks if the plugin version has changed and displays the "What's New" modal if necessary.
 * This should be called after settings are loaded.
 */
export function checkAndShowWhatsNew(plugin: FullCalendarPlugin): void {
  const releaseVersion = plugin.manifest.version;

  // Defer to onLayoutReady to ensure the UI is initialized before showing the modal
  plugin.app.workspace.onLayoutReady(async () => {
    const isPluginActive = (): boolean => {
      try {
        return PluginState.getPlugin() === plugin;
      } catch {
        return false;
      }
    };

    if (!isPluginActive()) {
      return;
    }

    if (
      PluginState.getSettings().currentVersion === null ||
      PluginState.getSettings().currentVersion !== releaseVersion
    ) {
      new WhatsNewModal(plugin.app, plugin).open();
      const { refreshRemoteAssetsForVersionUpdate } =
        await import('../../../features/remoteAssets/versionedAssetRefresh');
      await refreshRemoteAssetsForVersionUpdate(plugin.app, plugin.manifest.id);

      if (!isPluginActive()) {
        return;
      }

      // Update the persisted version silently without triggering calendar re-renders
      await PluginState.patchSettings([SettingsOps.set('currentVersion', releaseVersion)], {
        persist: 'silent',
        source: 'background'
      });
    }
  });
}

export function renderWhatsNew(
  containerEl: HTMLElement,
  tab: FullCalendarSettingTab,
  onShowChangelog: () => void
): void {
  const whatsNewContainer = containerEl.createDiv('full-calendar-whats-new-container');
  const latestVersion = changelogData[0];

  const headerEl = whatsNewContainer.createDiv('full-calendar-whats-new-header');
  new Setting(headerEl)
    .setName(t('settings.changelog.whatsNew'))
    .setHeading()
    .setDesc(
      createDescWithDocs(
        t('settings.changelog.versionWithNumber', { version: latestVersion.version }),
        [
          { text: t('settings.changelog.whatsNewPageLink'), path: 'whats_new/' },
          { text: t('settings.changelog.changelogPageLink'), path: 'changelog/' }
        ]
      )
    );
  new Setting(headerEl).addExtraButton(button => {
    button
      .setIcon('ellipsis')
      .setTooltip(t('settings.changelog.viewFull'))
      .onClick(onShowChangelog);
  });

  whatsNewContainer.createEl('hr', { cls: 'settings-view-new-divider' });

  const whatsNewList = whatsNewContainer.createDiv('full-calendar-whats-new-list');
  const root = ReactDOM.createRoot(whatsNewList);
  tab.registerReactRoot(root);
  root.render(
    createElement(VersionSection, {
      version: latestVersion,
      isInitiallyOpen: true,
      embedded: true
    })
  );
}
