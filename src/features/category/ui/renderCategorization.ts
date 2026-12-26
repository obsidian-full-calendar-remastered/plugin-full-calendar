/**
 * @file renderCategorization.ts
 * @brief Renders the advanced categorization settings section.
 * @license See LICENSE.md
 */

import { PluginState } from '../../../core/PluginState';
import { SettingsOps } from '../../../core/settings';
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
            const bulkModal = new BulkCategorizeModal(plugin.app, (choice, defaultCategory) => {
              void (async () => {
                await PluginState.patchSettings([
                  SettingsOps.set('enableAdvancedCategorization', true)
                ]);
                await bulkUpdateCategories(plugin, choice, defaultCategory);
                rerender();
              })();
            });
            const origOnClose = bulkModal.onClose.bind(bulkModal);
            bulkModal.onClose = () => {
              origOnClose();
              toggle.setValue(PluginState.getSettings().enableAdvancedCategorization);
            };
            bulkModal.open();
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
                    await PluginState.patchSettings([
                      SettingsOps.set('enableAdvancedCategorization', false)
                    ]);
                    confirmModal.close();
                    rerender();
                  })
              )
              .addButton(btn =>
                btn
                  .setButtonText(t('settings.categorization.disable.buttonDisable'))
                  .onClick(async () => {
                    const existingNames = PluginState.getSettings().categorySettings.map(
                      c => c.name
                    );
                    await PluginState.patchSettings([
                      SettingsOps.set('enableAdvancedCategorization', false),
                      ...existingNames.map(name =>
                        SettingsOps.removeByKey('categorySettings', 'name', name)
                      )
                    ]);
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
            confirmModal.onClose = () => {
              toggle.setValue(PluginState.getSettings().enableAdvancedCategorization);
            };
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

    let baselineCategories = PluginState.getSettings().categorySettings.map(c => ({ ...c }));
    categoryRoot.render(
      createElement(CategorySettingsManager, {
        settings: baselineCategories,
        suggestions: availableSuggestions,
        onSave: async (newSettings, renames) => {
          const ops = SettingsOps.diffKeyedCollection(
            'categorySettings',
            'name',
            baselineCategories,
            newSettings
          );
          if (renames && renames.size > 0) {
            for (const ws of PluginState.getSettings().workspaces || []) {
              const cats = ws.categoryFilter?.categories;
              if (!ws.categoryFilter || !Array.isArray(cats) || cats.length === 0) {
                continue;
              }
              if (cats.some(c => renames.has(c))) {
                const updatedCats = Array.from(new Set(cats.map(c => renames.get(c) ?? c)));
                ops.push(
                  SettingsOps.patchById('workspaces', ws.id, {
                    categoryFilter: { ...ws.categoryFilter, categories: updatedCats }
                  })
                );
              }
            }
          }
          if (ops.length > 0) {
            await PluginState.patchSettings(ops);
            baselineCategories = newSettings.map(c => ({ ...c }));
          }
        }
      })
    );
  }
}
