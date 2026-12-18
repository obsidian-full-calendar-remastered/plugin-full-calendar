/**
 * @file renderEventFilters.ts
 * @brief Renders global event title filter settings in the Organization settings tab (#374).
 * @license See LICENSE.md
 */

import { Setting } from 'obsidian';
import { PluginState } from '../../../core/PluginState';
import { parseTitlePatternLines } from '../titleFilter';
import { t } from '../../i18n/i18n';
import FullCalendarPlugin from '../../../main';
import { createDescWithDocs } from '../../../ui/settings/docsLinks';
import {
  appendStatusBadge,
  attachSearchKeywords,
  createSettingsCard,
  updateStatusBadge
} from '../../../ui/settings/settingUiHelpers';

export function renderEventFiltersSection(
  containerEl: HTMLElement,
  _plugin: FullCalendarPlugin
): void {
  const settings = PluginState.getSettings();
  const card = createSettingsCard(containerEl, {
    heading: t('settings.organization.titleFilters.title')
  });

  const patterns = settings.hiddenEventTitlePatterns ?? [];
  let badgeEl: HTMLElement | null = null;
  const syncBadge = (count: number) => {
    if (!badgeEl) return;
    updateStatusBadge(
      badgeEl,
      count > 0
        ? t('settings.organization.titleFilters.hiddenTitles.activeCount', { count })
        : t('settings.common.off'),
      count > 0 ? 'success' : 'muted'
    );
  };

  const setting = new Setting(card.itemsEl)
    .setName(t('settings.organization.titleFilters.hiddenTitles.label'))
    .setDesc(
      createDescWithDocs(t('settings.organization.titleFilters.hiddenTitles.description'), [
        {
          text: t('global.docs.workspacesGuide'),
          path: 'user/settings/workspaces/#title-filtering'
        }
      ])
    )
    .addTextArea(text => {
      text
        .setPlaceholder(t('settings.organization.titleFilters.hiddenTitles.placeholder'))
        .setValue(patterns.join('\n'))
        .onChange(value => {
          const parsed = parseTitlePatternLines(value);
          PluginState.getSettings().hiddenEventTitlePatterns = parsed;
          syncBadge(parsed.length);
          void PluginState.saveSettings(false);
        });
      text.inputEl.rows = 4;
      text.inputEl.cols = 40;
      text.inputEl.addClass('u-w-full');
    });

  badgeEl = appendStatusBadge(
    setting,
    patterns.length > 0
      ? t('settings.organization.titleFilters.hiddenTitles.activeCount', { count: patterns.length })
      : t('settings.common.off'),
    patterns.length > 0 ? 'success' : 'muted'
  );

  attachSearchKeywords(setting, [
    'filter',
    'title',
    'hide',
    'exclude',
    'office',
    'working location',
    'google',
    'regex'
  ]);
}
