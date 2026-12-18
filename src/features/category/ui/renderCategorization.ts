/**
 * @file renderCategorization.ts
 * @brief Renders the advanced categorization settings section.
 * @license See LICENSE.md
 */

import { PluginState } from '../../../core/PluginState';
import { createElement } from 'react';
import { Setting, Modal } from 'obsidian';
import * as ReactDOM from 'react-dom/client';
import { CategorySettingsManager } from './CategorySetting';
import { bulkUpdateCategories, bulkRemoveCategories } from '../bulkCategorization';
import { t } from '../../i18n/i18n';
import { createDescWithDocs, createDocsLinksFragment } from '../../../ui/settings/docsLinks';
import { FullCalendarSettingTab } from '../../../ui/settings/SettingsTab';
import { attachSearchKeywords, createSettingsCard } from '../../../ui/settings/settingUiHelpers';

export function renderCategorizationSettings(
  containerEl: HTMLElement,
  tab: FullCalendarSettingTab,
  rerender: () => void,
  options?: { isSearchMode?: boolean }
): void {
  const plugin = tab.plugin;
  const isSearchMode = Boolean(options?.isSearchMode);
  const card = createSettingsCard(containerEl, {
    heading: t('settings.categorization.title'),
    desc: createDocsLinksFragment([
      { text: t('global.docs.categoryColoring'), path: 'user/events/categories/' },
      { text: t('global.docs.categorizationSettings'), path: 'user/settings/categories/' },
      { text: t('global.docs.timelineView'), path: 'user/views/timeline_view/' }
    ])
  });

  const enableSetting = new Setting(card.itemsEl)
    .setName(t('settings.categorization.enable.label'))
    .setDesc(
      createDescWithDocs(t('settings.categorization.enable.description'), [
        {
          text: t('global.docs.categoryColoring'),
          path: 'user/events/categories/#enabling-advanced-categories'
        },
        {
          text: t('global.docs.categorizationSettings'),
          path: 'user/reference/data_integrity/#enablingdisabling-advanced-categories'
        }
      ])
    )
    .addToggle(toggle => {
      toggle
        .setValue(PluginState.getSettings().enableAdvancedCategorization)
        .onChange(async value => {
          if (value) {
            const { BulkCategorizeModal } = await import('./BulkCategorizeModal');
            new BulkCategorizeModal(plugin.app, (choice, defaultCategory) => {
              void (async () => {
                PluginState.getSettings().enableAdvancedCategorization = true;
                await PluginState.saveSettings();
                await bulkUpdateCategories(plugin, choice, defaultCategory);
                rerender();
              })();
            }).open();
          } else {
            const confirmModal = new Modal(plugin.app);
            confirmModal.modalEl.addClass('full-calendar-confirm-modal');
            const { contentEl } = confirmModal;
            contentEl.createEl('h2', { text: t('settings.categorization.disable.modalTitle') });
            contentEl.createEl('p', {
              text: t('settings.categorization.disable.modalDescription')
            });
            new Setting(contentEl)
              .addButton(btn =>
                btn
                  .setButtonText(t('settings.categorization.disable.buttonDisableWithoutCleanup'))
                  .setCta()
                  .onClick(async () => {
                    PluginState.getSettings().enableAdvancedCategorization = false;
                    await PluginState.saveSettings();
                    confirmModal.close();
                    rerender();
                  })
              )
              .addButton(btn =>
                btn
                  .setButtonText(t('settings.categorization.disable.buttonDisable'))
                  .onClick(async () => {
                    PluginState.getSettings().enableAdvancedCategorization = false;
                    PluginState.getSettings().categorySettings = [];
                    await PluginState.saveSettings();
                    await bulkRemoveCategories(plugin);
                    confirmModal.close();
                    rerender();
                  })
              )
              .addButton(btn =>
                btn.setButtonText(t('settings.categorization.disable.buttonCancel')).onClick(() => {
                  toggle.setValue(true);
                  confirmModal.close();
                })
              );
            confirmModal.open();
          }
        });
    });

  attachSearchKeywords(enableSetting, [
    'category',
    'categories',
    'subcategory',
    'coloring',
    'timeline',
    'resource timeline',
    ...PluginState.getSettings().categorySettings.map(s => s.name)
  ]);

  if (!isSearchMode && PluginState.getSettings().enableAdvancedCategorization) {
    const categoryDiv = card.itemsEl.createDiv();
    const categoryRoot = ReactDOM.createRoot(categoryDiv);
    tab.registerReactRoot(categoryRoot);

    const allCategoriesInVault = PluginState.getCache().getAllCategories();
    const configuredCategoryNames = new Set(
      PluginState.getSettings().categorySettings.map(s => s.name)
    );
    const availableSuggestions = allCategoriesInVault.filter(
      cat => !configuredCategoryNames.has(cat)
    );

    categoryRoot.render(
      createElement(CategorySettingsManager, {
        settings: PluginState.getSettings().categorySettings,
        suggestions: availableSuggestions,
        onSave: async newSettings => {
          PluginState.getSettings().categorySettings = newSettings;
          await PluginState.saveSettings();
        }
      })
    );
  }
}
