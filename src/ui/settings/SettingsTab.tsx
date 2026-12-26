/**
 * @file SettingsTab.tsx
 * @brief Implements the Full Calendar plugin's settings tab UI for Obsidian.
 *
 * @description
 * This file defines the `FullCalendarSettingTab` class, which extends Obsidian's
 * `PluginSettingTab`. It acts as an orchestrator, calling dedicated rendering
 * modules for each section of the settings UI and managing the top-level view
 * state (e.g., switching between main settings and the full changelog).
 *
 * @exports FullCalendarSettingTab
 *
 * @license See LICENSE.md
 */

import { showNotice } from '../../utils/showNotice';
import { PluginState } from '../../core/PluginState';
import FullCalendarPlugin from '../../main';
import { App, DropdownComponent, setIcon, Setting, TFolder } from 'obsidian';

import ReactModal from '../ReactModal';
import * as ReactDOM from 'react-dom/client';
import React, { createElement, createRef } from 'react';

import { CalendarSettingsRef } from './sections/calendars/CalendarSetting';
import { getObsidianDailyNoteTemplateHeadings } from '../../providers/dailynote/DailyNoteSourceAdapter';
import { CalendarInfo } from '../../types/calendar_settings';
import { ProviderRegistry } from '../../providers/ProviderRegistry';
import { makeDefaultPartialCalendarSource } from '../../types/calendar_settings';

import { generateCalendarId } from '../../types/calendar_settings';
import { t } from '../../features/i18n/i18n';
import { createDescWithDocs } from './docsLinks';
import { getMilestoneCards } from '../../features/milestones/milestones';
import { canAddCalendarOfType } from './calendarSourceValidation';
import { CredentialStore } from '../../features/credentials/CredentialStore';
import { attachSearchKeywords, createSettingsCard } from './settingUiHelpers';
import {
  extractCleanSettingDescription,
  extractCleanSettingTitle,
  scoreSettingCandidate
} from './settingsSearch';

// Import the new React components
import './changelogs/changelog.css';

export type SettingsCategoryId =
  'general' | 'appearance' | 'calendars' | 'organization' | 'integrations';

interface SettingsCategory {
  id: SettingsCategoryId;
}

const SETTINGS_CATEGORIES: SettingsCategory[] = [
  {
    id: 'general'
  },
  {
    id: 'appearance'
  },
  {
    id: 'calendars'
  },
  {
    id: 'organization'
  },
  {
    id: 'integrations'
  }
];

function getCategoryLabel(id: SettingsCategoryId): string {
  switch (id) {
    case 'general':
      return t('settings.categories.general.label');
    case 'appearance':
      return t('settings.categories.appearance.label');
    case 'calendars':
      return t('settings.categories.calendars.label');
    case 'organization':
      return t('settings.categories.organization.label');
    case 'integrations':
      return t('settings.categories.integrations.label');
  }
}

function getCategoryDescription(id: SettingsCategoryId): string {
  switch (id) {
    case 'general':
      return t('settings.categories.general.description');
    case 'appearance':
      return t('settings.categories.appearance.description');
    case 'calendars':
      return t('settings.categories.calendars.description');
    case 'organization':
      return t('settings.categories.organization.description');
    case 'integrations':
      return t('settings.categories.integrations.description');
  }
}

const UNLOCKED_MILESTONE_ICONS = ['🏆', '✨', '🚀', '🌟', '🎉', '🥇'];
const LOCKED_MILESTONE_ICONS = ['🎯', '🧩', '📌', '📈', '🛠️', '🗓️'];

function selectMilestoneIcon(id: string, unlocked: boolean): string {
  const source = unlocked ? UNLOCKED_MILESTONE_ICONS : LOCKED_MILESTONE_ICONS;
  const hash = Array.from(id).reduce((acc, char) => acc + char.charCodeAt(0), 0);
  return source[hash % source.length];
}

export function addCalendarButton(
  plugin: FullCalendarPlugin,
  containerEl: HTMLElement,
  submitCallback: (setting: CalendarInfo | CalendarInfo[]) => void,
  listUsedDirectories?: () => string[]
) {
  let dropdown: DropdownComponent;

  const setting = new Setting(containerEl)
    .setName(t('settings.calendars.addCalendar'))
    .setDesc(t('settings.calendars.addCalendarDesc'))
    .addDropdown(
      d =>
        (dropdown = d.addOptions({
          local: t('settings.calendars.types.local'),
          dailynote: t('settings.calendars.types.dailynote'),
          journals: t('settings.calendars.types.journals'),
          icloud: t('settings.calendars.types.icloud'),
          caldav: t('settings.calendars.types.caldav'),
          caldavtasks: t('settings.calendars.types.caldavTasks'),
          ical: t('settings.calendars.types.ical'),
          google: t('settings.calendars.types.google'),
          googletasks: t('settings.calendars.docs.googleTasks'),
          outlook: t('settings.calendars.types.outlook'),
          tasks: t('settings.calendars.types.tasks'),
          tasknotes: t('settings.calendars.types.tasknotes'),
          bases: t('settings.calendars.types.bases'),
          holidays: t('settings.calendars.types.holidays')
        }))
    )
    .addExtraButton(button => {
      button.setTooltip(t('settings.calendars.addCalendarTooltip'));
      button.setIcon('plus-with-circle');
      button.onClick(async () => {
        const sourceType = dropdown.getValue();

        if (sourceType === 'bases') {
          const app = plugin.app as unknown as {
            internalPlugins?: { getPluginById: (id: string) => unknown };
            plugins?: { getPlugin: (id: string) => unknown };
          };
          const basesPlugin =
            app.internalPlugins?.getPluginById('bases') || app.plugins?.getPlugin('bases');
          if (!basesPlugin) {
            showNotice(t('modals.workspace.fields.notices.enableBases'));
            return;
          }
        }

        const providerType = sourceType === 'icloud' ? 'caldav' : sourceType;

        const providerClass =
          await PluginState.getProviderRegistry().getProviderForType(providerType);
        if (!providerClass) {
          showNotice(t('notices.providerNotRegistered', { providerType }));
          return;
        }
        // Provider classes expose a static getConfigurationComponent; keep a loose unknown cast locally.
        const ConfigComponent = (
          providerClass as unknown as {
            // Providers expose a static method returning a React component.
            getConfigurationComponent(): React.ComponentType<Record<string, unknown>>;
          }
        ).getConfigurationComponent();

        const modal = new ReactModal(plugin.app, async () => {
          await PluginState.flushDebouncedSave();

          const usedDirectories = listUsedDirectories ? listUsedDirectories() : [];
          const directories = plugin.app.vault
            .getAllLoadedFiles()
            .filter((f): f is TFolder => f instanceof TFolder)
            .map(f => f.path);

          const headings = getObsidianDailyNoteTemplateHeadings(plugin.app);

          const existingCalendarColors = PluginState.getSettings().calendarSources.map(
            s => s.color
          );

          const initialConfig =
            sourceType === 'icloud'
              ? { url: 'https://caldav.icloud.com' }
              : sourceType === 'journals'
                ? { provider: 'journals' }
                : sourceType === 'dailynote'
                  ? { provider: 'daily-notes' }
                  : {};

          // Base props for all provider components
          // Minimal shared config component props; provider-specific components can accept additional fields.
          interface BaseConfigProps {
            plugin: FullCalendarPlugin;
            config: Record<string, unknown>;
            context: {
              allDirectories: string[];
              usedDirectories: string[];
              headings: string[];
            };
            onClose: () => void;
            onConfigChange: (c: Record<string, unknown>) => void;
            onSave: (
              finalConfigs: Record<string, unknown> | Record<string, unknown>[],
              accountId?: string
            ) => void;
          }
          const componentProps: BaseConfigProps = {
            plugin: plugin, // Pass plugin for GoogleConfigComponent
            config: initialConfig,
            context: {
              allDirectories: directories.filter(dir => usedDirectories.indexOf(dir) === -1),
              usedDirectories: usedDirectories,
              headings: headings
            },
            onClose: () => modal.close(),
            onConfigChange: (): void => {
              /* no-op */
            },
            onSave: (
              finalConfigs: Record<string, unknown> | Record<string, unknown>[],
              accountId?: string
            ): void => {
              void (async () => {
                try {
                  const configs = Array.isArray(finalConfigs) ? finalConfigs : [finalConfigs];

                  // Validate: only one dailynote source allowed
                  if (
                    !canAddCalendarOfType(
                      providerType as CalendarInfo['type'],
                      PluginState.getSettings().calendarSources
                    )
                  ) {
                    showNotice(t('settings.warnings.oneDailyNote'));
                    modal.close();
                    return;
                  }
                  // Collect IDs from both settings and ProviderRegistry to prevent race conditions
                  const settingsIds = PluginState.getSettings().calendarSources.map(s => s.id);
                  const registryIds = PluginState.getProviderRegistry()
                    .getAllSources()
                    .map(s => s.id);
                  const existingIds = Array.from(new Set([...settingsIds, ...registryIds]));

                  const finalSources: CalendarInfo[] = [];

                  for (const finalConfig of configs) {
                    const effectiveType =
                      typeof finalConfig.type === 'string' && finalConfig.type
                        ? (finalConfig.type as CalendarInfo['type'])
                        : (providerType as CalendarInfo['type']);

                    const candidateId =
                      typeof finalConfig.id === 'string' &&
                      finalConfig.id &&
                      !existingIds.includes(finalConfig.id) &&
                      providerType !== 'google' &&
                      providerType !== 'googletasks' &&
                      providerType !== 'outlook'
                        ? finalConfig.id
                        : generateCalendarId(effectiveType, existingIds);
                    existingIds.push(candidateId);

                    const partialSource = makeDefaultPartialCalendarSource(
                      effectiveType,
                      existingCalendarColors
                    );

                    if (sourceType === 'journals') {
                      const journalId = finalConfig.journalId;
                      partialSource.name =
                        typeof journalId === 'string' && journalId.length > 0
                          ? `${t('settings.calendars.defaults.journals')}: ${journalId}`
                          : t('settings.calendars.defaults.journals');
                    }

                    const color =
                      typeof finalConfig.color === 'string' && finalConfig.color
                        ? finalConfig.color
                        : partialSource.color;

                    // Create the full, valid CalendarInfo object first.
                    const finalSource = {
                      ...partialSource,
                      ...finalConfig,
                      id: candidateId,
                      color,
                      ...(providerType === 'google' && accountId && { googleAccountId: accountId }),
                      ...(providerType === 'googletasks' &&
                        accountId && { googleAccountId: accountId }),
                      ...(providerType === 'outlook' &&
                        accountId && { microsoftAccountId: accountId }),
                      // For Google, the config's 'id' is the calendarId for the API.
                      ...((providerType === 'google' || providerType === 'outlook') && {
                        calendarId: finalConfig.id as string
                      }),
                      ...(providerType === 'googletasks' && {
                        listId: finalConfig.id as string
                      })
                    } as CalendarInfo;

                    if (
                      (effectiveType === 'caldav' || effectiveType === 'caldavtasks') &&
                      typeof finalConfig.password === 'string' &&
                      finalConfig.password
                    ) {
                      CredentialStore.setCalDAVPassword(finalSource.id, finalConfig.password);
                      if (
                        CredentialStore.isSecretStorageSupported() &&
                        !PluginState.getSettings().useLegacyPlaintextCredentials
                      ) {
                        (
                          finalSource as Extract<CalendarInfo, { type: 'caldav' | 'caldavtasks' }>
                        ).password = '';
                      }
                    }

                    // Add the provider instance to the registry BEFORE updating the UI.
                    await PluginState.getProviderRegistry().addInstance(finalSource);

                    finalSources.push(finalSource);
                    existingCalendarColors.push(finalSource.color);
                  }

                  if (finalSources.length > 0) {
                    submitCallback(finalSources.length === 1 ? finalSources[0] : finalSources);
                  }
                } catch (err) {
                  console.error('[SettingsTab] Failed to add calendar source:', err);
                  showNotice(err instanceof Error ? err.message : 'Failed to add calendar source.');
                } finally {
                  modal.close();
                }
              })();
            }
          };

          return createElement(
            ConfigComponent,
            componentProps as unknown as Record<string, unknown>
          );
        });
        modal.open();
      });
    });

  if (setting.settingEl) {
    attachSearchKeywords(setting, [
      'google calendar',
      'google tasks',
      'outlook',
      'icloud',
      'caldav',
      'ics',
      'ical',
      'daily note',
      'full note',
      'journals',
      'tasks',
      'tasknotes',
      'bases',
      'holidays'
    ]);
  }

  return setting;
}

export class FullCalendarSettingTab {
  app: App;
  plugin: FullCalendarPlugin;
  containerEl!: HTMLElement;
  private showFullChangelog = false;
  private showMilestonesPage = false;
  private activeCategory: SettingsCategoryId = 'general';
  private searchQuery = '';
  private searchExpanded = false;
  private searchDebounceId: number | null = null;
  private renderSeq = 0;
  private contentRenderSeq = 0;
  private foldableExpandedState = new Map<string, boolean>();
  private calendarSettingsRef: React.RefObject<CalendarSettingsRef | null> =
    createRef<CalendarSettingsRef>();
  registry: ProviderRegistry;
  private reactRoots: ReactDOM.Root[] = [];

  constructor(app: App, plugin: FullCalendarPlugin, registry: ProviderRegistry) {
    this.app = app;
    this.plugin = plugin;
    this.registry = registry;
  }

  public registerReactRoot(root: ReactDOM.Root): void {
    this.reactRoots.push(root);
  }

  public unmountReactRoots(): void {
    this.reactRoots.forEach(root => {
      try {
        root.unmount();
      } catch (e) {
        console.warn('Full Calendar: Failed to unmount React root', e);
      }
    });
    this.reactRoots = [];
  }

  private clearSearchDebounce(): void {
    if (this.searchDebounceId !== null) {
      window.clearTimeout(this.searchDebounceId);
      this.searchDebounceId = null;
    }
  }

  hide(): void {
    void PluginState.flushDebouncedSave();
    this.clearSearchDebounce();
    this.renderSeq += 1;
    this.contentRenderSeq += 1;
    this.foldableExpandedState.clear();
    this.unmountReactRoots();
  }

  display(): void {
    this.renderSettings();
  }

  renderSettings(): void {
    this.unmountReactRoots();
    const seq = ++this.renderSeq;
    this.contentRenderSeq += 1;
    void (async () => {
      this.containerEl.empty();
      if (this.showFullChangelog) {
        await this._renderFullChangelog(seq);
      } else if (this.showMilestonesPage) {
        await this._renderMilestonesPage(seq);
      } else {
        await this._renderMainSettings(seq);
      }
    })();
  }

  public showChangelog(): void {
    this.clearSearchDebounce();
    this.showFullChangelog = true;
    this.showMilestonesPage = false;
    this.renderSettings();
  }

  public showMilestones(): void {
    this.clearSearchDebounce();
    this.showMilestonesPage = true;
    this.showFullChangelog = false;
    this.renderSettings();
  }

  public openCategory(category: SettingsCategoryId): void {
    this.clearSearchDebounce();
    this.activeCategory = category;
    this.showFullChangelog = false;
    this.showMilestonesPage = false;
    this.searchQuery = '';
    this.renderSettings();
  }

  private async _renderFullChangelog(seq: number): Promise<void> {
    const { Changelog } = await import('./changelogs/Changelog');
    if (seq !== this.renderSeq) {
      return;
    }
    const root = ReactDOM.createRoot(this.containerEl);
    this.registerReactRoot(root);
    root.render(
      createElement(Changelog, {
        onBack: () => {
          this.showFullChangelog = false;
          this.renderSettings();
        }
      })
    );
  }

  private async _renderMainSettings(seq: number): Promise<void> {
    const shellEl = this.containerEl.createDiv('full-calendar-settings-shell');
    const tabsRowEl = shellEl.createDiv('full-calendar-settings-tabs-row');

    const tabsEl = tabsRowEl.createDiv('full-calendar-settings-tabs');
    tabsEl.toggleClass('is-searching', !!this.searchQuery.trim());
    SETTINGS_CATEGORIES.forEach(category => {
      const isActive = category.id === this.activeCategory;
      const button = tabsEl.createEl('button', {
        cls: `full-calendar-settings-tab${isActive ? ' is-active' : ''}`,
        text: getCategoryLabel(category.id)
      });
      button.type = 'button';
      button.setAttribute('aria-pressed', isActive && !this.searchQuery.trim() ? 'true' : 'false');
      button.addEventListener('click', () => {
        const hadSearch = Boolean(this.searchQuery.trim());
        if (this.activeCategory === category.id && !hadSearch) {
          return;
        }
        this.clearSearchDebounce();
        this.activeCategory = category.id;
        this.searchQuery = '';
        this.searchExpanded = false;
        this.renderSettings();
      });
    });

    const contentEl = shellEl.createDiv('full-calendar-settings-content');

    const searchWrapEl = tabsRowEl.createDiv('full-calendar-settings-search-wrap');

    const searchButtonEl = searchWrapEl.createEl('button', {
      cls: 'clickable-icon full-calendar-settings-search-trigger'
    });
    searchButtonEl.type = 'button';
    searchButtonEl.ariaLabel = t('settings.search.ariaLabel');
    searchButtonEl.toggleClass('is-hidden', this.searchExpanded || !!this.searchQuery);
    setIcon(searchButtonEl, 'search');

    const inputWrapEl = searchWrapEl.createDiv('full-calendar-settings-search-input-wrap');
    inputWrapEl.toggleClass('is-expanded', this.searchExpanded || !!this.searchQuery);
    inputWrapEl.toggleClass('is-active-query', !!this.searchQuery.trim());

    const searchInputEl = inputWrapEl.createEl('input', {
      cls: 'full-calendar-settings-search-input'
    });
    searchInputEl.type = 'text';
    searchInputEl.placeholder = t('settings.search.placeholder');
    searchInputEl.value = this.searchQuery;

    const clearButtonEl = inputWrapEl.createEl('button', {
      cls: 'clickable-icon full-calendar-settings-search-clear'
    });
    clearButtonEl.type = 'button';
    clearButtonEl.ariaLabel = t('settings.search.clearAriaLabel');
    clearButtonEl.toggleClass('is-visible', !!this.searchQuery);
    setIcon(clearButtonEl, 'x');

    const syncTabSearchVisuals = () => {
      const hasQuery = !!this.searchQuery.trim();
      tabsEl.toggleClass('is-searching', hasQuery);
      Array.from(tabsEl.querySelectorAll<HTMLButtonElement>('.full-calendar-settings-tab')).forEach(
        (tabBtn, idx) => {
          const isCurrent = SETTINGS_CATEGORIES[idx]?.id === this.activeCategory;
          tabBtn.setAttribute('aria-pressed', isCurrent && !hasQuery ? 'true' : 'false');
        }
      );
    };

    const renderSearchResults = () => {
      void this._renderSettingsContent(contentEl);
      clearButtonEl.toggleClass('is-visible', !!this.searchQuery);
      searchButtonEl.toggleClass('is-hidden', this.searchExpanded || !!this.searchQuery);
      searchButtonEl.toggleClass('is-active', this.searchExpanded || !!this.searchQuery);
      inputWrapEl.toggleClass('is-active-query', !!this.searchQuery.trim());
      syncTabSearchVisuals();
    };

    searchButtonEl.addEventListener('click', () => {
      this.searchExpanded = true;
      inputWrapEl.addClass('is-expanded');
      searchButtonEl.addClass('is-hidden');
      searchInputEl.focus();
      searchButtonEl.toggleClass('is-active', true);
    });

    searchInputEl.addEventListener('blur', () => {
      if (this.searchQuery) return;
      this.searchExpanded = false;
      inputWrapEl.removeClass('is-expanded');
      searchButtonEl.removeClass('is-hidden');
      searchButtonEl.toggleClass('is-active', false);
    });

    searchInputEl.addEventListener('keydown', evt => {
      if (evt.key === 'Escape' && (this.searchQuery || this.searchExpanded)) {
        evt.preventDefault();
        evt.stopPropagation();
        this.clearSearchDebounce();
        this.searchQuery = '';
        searchInputEl.value = '';
        renderSearchResults();
        searchInputEl.blur();
      }
    });

    searchInputEl.addEventListener('input', () => {
      this.searchQuery = searchInputEl.value;
      if (this.searchDebounceId !== null) {
        window.clearTimeout(this.searchDebounceId);
      }
      this.searchDebounceId = window.setTimeout(renderSearchResults, 80);
    });

    clearButtonEl.addEventListener('mousedown', evt => {
      evt.preventDefault();
      this.clearSearchDebounce();
      this.searchQuery = '';
      searchInputEl.value = '';
      renderSearchResults();
      searchInputEl.focus();
    });

    await this._renderSettingsContent(contentEl);
    if (seq !== this.renderSeq) {
      return;
    }

    const { renderFooter } = await import('./sections/calendars/renderFooter');
    if (seq !== this.renderSeq) {
      return;
    }
    renderFooter(shellEl);
  }

  private async _renderMilestonesPage(seq: number): Promise<void> {
    const wrapper = this.containerEl.createDiv('full-calendar-changelog-wrapper');
    const header = wrapper.createDiv('full-calendar-changelog-header');

    const backButton = header.createEl('button', { text: '<' });
    backButton.type = 'button';
    backButton.addEventListener('click', () => {
      this.showMilestonesPage = false;
      this.renderSettings();
    });

    new Setting(header)
      .setName(t('settings.appearance.milestones.modal.title'))
      .setHeading()
      .setDesc(
        createDescWithDocs(t('settings.appearance.milestones.modal.description'), [
          { text: t('global.docs.milestonesGuide'), path: 'user/features/milestones/' }
        ])
      );

    const cards = getMilestoneCards();
    const content = wrapper.createDiv({ cls: 'full-calendar-version-content' });

    for (const card of cards) {
      const cardEl = content.createDiv({
        cls: `full-calendar-change-item ${card.unlocked ? 'full-calendar-change-type-new' : 'full-calendar-change-type-improvement'} ofc-milestone-card ${card.unlocked ? 'is-unlocked' : 'is-locked'}`
      });

      cardEl.createDiv({
        text: selectMilestoneIcon(card.id, card.unlocked),
        cls: 'full-calendar-change-icon'
      });
      const cardContent = cardEl.createDiv({ cls: 'change-content u-flex-grow-1' });

      const topRow = cardContent.createDiv({ cls: 'full-calendar-whats-new-header' });
      topRow.createDiv({ text: card.title, cls: 'setting-item-name' });
      topRow.createSpan({
        text: card.unlocked
          ? t('settings.appearance.milestones.modal.completed')
          : t('settings.appearance.milestones.modal.inProgress'),
        cls: `ofc-milestone-badge ${card.unlocked ? 'is-unlocked' : 'is-locked'}`
      });

      cardContent.createDiv({
        text: `${card.targetLabel} • ${card.description}`,
        cls: 'full-calendar-change-description'
      });

      const progressTrack = cardContent.createDiv({ cls: 'ofc-milestone-progress-track' });
      const progressFill = progressTrack.createDiv({
        cls: 'ofc-milestone-progress-fill'
      });
      progressFill.setCssProps({ width: `${card.percent.toFixed(1)}%` });

      cardContent.createDiv({
        text: t('settings.appearance.milestones.modal.progress', { current: card.current }),
        cls: 'ofc-milestone-progress-label'
      });
    }

    const { renderFooter } = await import('./sections/calendars/renderFooter');
    if (seq !== this.renderSeq) {
      return;
    }
    renderFooter(wrapper);
  }

  private async _renderSettingsContent(containerEl: HTMLElement): Promise<void> {
    const contentSeq = ++this.contentRenderSeq;
    this.unmountReactRoots();
    containerEl.empty();
    const query = this.searchQuery.trim();

    if (!query) {
      const activeCategory = SETTINGS_CATEGORIES.find(
        category => category.id === this.activeCategory
      );
      const introEl = containerEl.createDiv('full-calendar-settings-category-intro');
      if (activeCategory) {
        introEl.createEl('p', { text: getCategoryDescription(activeCategory.id) });
      }
      const panelEl = containerEl.createDiv('full-calendar-settings-panel');
      await this._renderActiveCategory(panelEl, this.activeCategory, contentSeq, false);
      if (contentSeq !== this.contentRenderSeq) {
        return;
      }
      return;
    }

    interface RankedSearchEntry {
      element: HTMLElement;
      score: number;
      order: number;
    }

    const stagingHost = createDiv();
    const learnMorePrefix = t('global.learnMore');
    const matchedEntries: RankedSearchEntry[] = [];
    let nextOrder = 0;

    for (const category of SETTINGS_CATEGORIES) {
      const catStagingEl = stagingHost.createDiv();
      await this._renderActiveCategory(catStagingEl, category.id, contentSeq, true);
      if (contentSeq !== this.contentRenderSeq) {
        return;
      }

      const categoryLabel = getCategoryLabel(category.id);
      const candidateNodes = Array.from(
        catStagingEl.querySelectorAll<HTMLElement>('.ofc-foldable-group, .setting-item')
      );

      for (const node of candidateNodes) {
        if (node.classList.contains('ofc-foldable-group')) {
          const parentRow = node.querySelector<HTMLElement>(':scope > .setting-item');
          if (!parentRow) {
            continue;
          }
          const cardSectionEl = node.closest<HTMLElement>('.ofc-settings-card-section');
          const sectionHeading = extractCleanSettingTitle(
            cardSectionEl?.querySelector<HTMLElement>(
              '.ofc-settings-card-header .setting-item-name'
            ) ?? null
          );

          const parentTitleEl = parentRow.querySelector<HTMLElement>('.setting-item-name');
          const parentDescEl = parentRow.querySelector<HTMLElement>('.setting-item-description');
          const parentTitle = extractCleanSettingTitle(parentTitleEl);
          const parentRes = scoreSettingCandidate(query, {
            title: parentTitle,
            description: extractCleanSettingDescription(parentDescEl, learnMorePrefix),
            keywords: parentRow.dataset.searchKeywords ?? '',
            categoryLabel,
            sectionHeading
          });

          const drawerEl = node.querySelector<HTMLElement>(':scope > .ofc-foldable-drawer');
          const childRows = Array.from(
            node.querySelectorAll<HTMLElement>(
              ':scope > .ofc-foldable-drawer > .ofc-foldable-drawer-items > .setting-item'
            )
          );
          const childResults = childRows.map(childRow => {
            const childTitleEl = childRow.querySelector<HTMLElement>('.setting-item-name');
            const childDescEl = childRow.querySelector<HTMLElement>('.setting-item-description');
            return {
              row: childRow,
              titleEl: childTitleEl,
              descEl: childDescEl,
              res: scoreSettingCandidate(query, {
                title: extractCleanSettingTitle(childTitleEl),
                description: extractCleanSettingDescription(childDescEl, learnMorePrefix),
                keywords: childRow.dataset.searchKeywords ?? '',
                categoryLabel,
                sectionHeading: parentTitle || sectionHeading
              })
            };
          });

          const matchingChildren = childResults.filter(item => item.res.matched);
          if (!parentRes.matched && matchingChildren.length === 0) {
            continue;
          }

          const bestScore = Math.max(
            parentRes.matched ? parentRes.score : 0,
            ...matchingChildren.map(item => item.res.score)
          );

          if (parentRes.matched) {
            this._highlightSearchTokens(parentTitleEl, parentRes.highlightTerms);
            this._highlightSearchTokens(parentDescEl, parentRes.highlightTerms);
          }

          if (matchingChildren.length > 0) {
            drawerEl?.classList.add('is-search-open');
            for (const item of childResults) {
              if (item.res.matched) {
                this._highlightSearchTokens(item.titleEl, item.res.highlightTerms);
                this._highlightSearchTokens(item.descEl, item.res.highlightTerms);
              } else {
                item.row.remove();
              }
            }
          } else {
            drawerEl?.classList.remove('is-search-open');
          }

          this._appendCategoryPill(
            parentTitleEl,
            category.id,
            categoryLabel,
            sectionHeading,
            parentTitle
          );
          matchedEntries.push({
            element: node,
            score: bestScore,
            order: nextOrder++
          });
          continue;
        }

        // Standalone .setting-item (skip children of foldable groups, headings, and nameless doc rows)
        if (
          node.closest('.ofc-foldable-group') ||
          node.dataset.cardHeading === 'true' ||
          node.classList.contains('setting-item-heading')
        ) {
          continue;
        }

        const titleEl = node.querySelector<HTMLElement>('.setting-item-name');
        const descEl = node.querySelector<HTMLElement>('.setting-item-description');
        const title = extractCleanSettingTitle(titleEl);
        if (!title) {
          continue;
        }

        const cardSectionEl = node.closest<HTMLElement>('.ofc-settings-card-section');
        const sectionHeading = extractCleanSettingTitle(
          cardSectionEl?.querySelector<HTMLElement>(
            '.ofc-settings-card-header .setting-item-name'
          ) ?? null
        );

        const res = scoreSettingCandidate(query, {
          title,
          description: extractCleanSettingDescription(descEl, learnMorePrefix),
          keywords: node.dataset.searchKeywords ?? '',
          categoryLabel,
          sectionHeading
        });

        if (!res.matched) {
          continue;
        }

        this._highlightSearchTokens(titleEl, res.highlightTerms);
        this._highlightSearchTokens(descEl, res.highlightTerms);
        this._appendCategoryPill(titleEl, category.id, categoryLabel, sectionHeading, title);

        matchedEntries.push({
          element: node,
          score: res.score,
          order: nextOrder++
        });
      }
    }

    if (matchedEntries.length === 0) {
      const emptyEl = containerEl.createDiv('full-calendar-settings-search-empty');
      emptyEl.createEl('p', {
        text: t('settings.search.noMatches', { query })
      });
      return;
    }

    matchedEntries.sort((a, b) => b.score - a.score || a.order - b.order);

    const metaEl = containerEl.createDiv('full-calendar-settings-search-meta');
    metaEl.createSpan({
      cls: 'full-calendar-settings-search-count',
      text:
        matchedEntries.length === 1
          ? t('settings.search.resultsCountOne')
          : t('settings.search.resultsCount', { count: matchedEntries.length })
    });

    const resultsCard = createSettingsCard(containerEl, {
      cls: 'ofc-settings-search-results-card'
    });
    for (const entry of matchedEntries) {
      resultsCard.itemsEl.appendChild(entry.element);
    }
  }

  private _appendCategoryPill(
    titleEl: HTMLElement | null,
    categoryId: SettingsCategoryId,
    categoryLabel: string,
    sectionHeading: string,
    settingTitle: string
  ): void {
    if (!titleEl) {
      return;
    }
    const showSection =
      Boolean(sectionHeading) &&
      sectionHeading.toLowerCase() !== settingTitle.toLowerCase() &&
      sectionHeading.toLowerCase() !== categoryLabel.toLowerCase();
    const label = showSection ? `${categoryLabel} · ${sectionHeading}` : categoryLabel;

    const pillBtn = titleEl.createEl('button', {
      cls: 'ofc-search-category-pill',
      text: label,
      attr: { type: 'button' }
    });
    pillBtn.addEventListener('click', evt => {
      evt.preventDefault();
      evt.stopPropagation();
      this.openCategory(categoryId);
    });
  }

  private _highlightSearchTokens(el: HTMLElement | null, tokens: string[]): void {
    if (!el || tokens.length === 0) {
      return;
    }

    const escapedTokens = tokens
      .filter(Boolean)
      .sort((a, b) => b.length - a.length)
      .map(token => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (escapedTokens.length === 0) {
      return;
    }

    const doc = el.ownerDocument;
    const regex = new RegExp(`(${escapedTokens.join('|')})`, 'gi');
    const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const textNodes: Text[] = [];
    let current = walker.nextNode();
    while (current) {
      const parentEl = current.parentElement;
      if (
        parentEl &&
        parentEl.tagName !== 'MARK' &&
        !parentEl.closest(
          'a, .ofc-doc-link, .ofc-setting-status-badge, .ofc-setting-status-pill, .ofc-search-category-pill'
        )
      ) {
        textNodes.push(current as Text);
      }
      current = walker.nextNode();
    }

    for (const textNode of textNodes) {
      const rawText = textNode.nodeValue ?? '';
      if (!rawText) {
        continue;
      }

      regex.lastIndex = 0;
      const matches = Array.from(rawText.matchAll(regex));
      if (matches.length === 0) {
        continue;
      }

      const fragment = createFragment();
      let lastIndex = 0;
      for (const match of matches) {
        const matchText = match[0];
        const matchIndex = match.index ?? -1;
        if (matchIndex < 0) {
          continue;
        }
        if (matchIndex > lastIndex) {
          fragment.append(doc.createTextNode(rawText.slice(lastIndex, matchIndex)));
        }
        const markEl = createEl('mark', { text: matchText });
        fragment.append(markEl);
        lastIndex = matchIndex + matchText.length;
      }

      if (lastIndex < rawText.length) {
        fragment.append(doc.createTextNode(rawText.slice(lastIndex)));
      }

      textNode.parentNode?.replaceChild(fragment, textNode);
    }
  }

  private async _renderActiveCategory(
    containerEl: HTMLElement,
    categoryId: SettingsCategoryId,
    contentSeq: number,
    isSearchMode = false
  ): Promise<void> {
    switch (categoryId) {
      case 'general': {
        const [
          { renderGeneralSettings, renderAboutAndDiagnostics },
          { renderRemindersSettings },
          { renderWhatsNew },
          { renderBreakTimerSettings },
          { renderKeyboardSettings }
        ] = await Promise.all([
          import('./sections/renderGeneral'),
          import('../../features/notifications/ui/renderReminders'),
          import('./changelogs/renderWhatsNew'),
          import('../../features/break_timer/ui/renderBreakTimerSettings'),
          import('../../features/keyboard/ui/renderKeyboardSettings')
        ]);
        if (contentSeq !== this.contentRenderSeq) {
          return;
        }

        this._renderInitialSetupNotice(containerEl);
        renderGeneralSettings(containerEl, this.plugin, () => {
          this.renderSettings();
        });

        renderKeyboardSettings(containerEl, this.app);

        const remindersCard = createSettingsCard(containerEl, {
          heading: t('settings.general.remindersAndTimersTitle')
        });
        renderRemindersSettings(
          remindersCard.itemsEl,
          this.plugin,
          () => {
            this.renderSettings();
          },
          this.foldableExpandedState
        );
        renderBreakTimerSettings(
          remindersCard.itemsEl,
          this.plugin,
          () => {
            this.renderSettings();
          },
          this.foldableExpandedState
        );

        renderAboutAndDiagnostics(containerEl, this.plugin);
        if (!isSearchMode) {
          renderWhatsNew(containerEl, this, () => {
            this.showFullChangelog = true;
            this.renderSettings();
          });
        }
        break;
      }
      case 'appearance': {
        const [{ renderAppearanceSettings }] = await Promise.all([
          import('./sections/renderAppearance')
        ]);
        if (contentSeq !== this.contentRenderSeq) {
          return;
        }
        renderAppearanceSettings(
          containerEl,
          this.plugin,
          () => {
            this.renderSettings();
          },
          this.foldableExpandedState
        );
        break;
      }
      case 'calendars': {
        const [{ renderCalendarManagement }] = await Promise.all([
          import('./sections/renderCalendars')
        ]);
        if (contentSeq !== this.contentRenderSeq) {
          return;
        }
        renderCalendarManagement(
          containerEl,
          this,
          this.calendarSettingsRef as unknown as React.RefObject<CalendarSettingsRef>,
          { isSearchMode }
        );
        break;
      }
      case 'organization': {
        const [
          { renderWorkspaceSettings },
          { renderCategorizationSettings },
          { renderLinkedNotesSection }
        ] = await Promise.all([
          import('../../features/workspaces/ui/renderWorkspaces'),
          import('../../features/category/ui/renderCategorization'),
          import('../../features/linked-notes/ui/renderLinkedNotes')
        ]);
        if (contentSeq !== this.contentRenderSeq) {
          return;
        }

        renderLinkedNotesSection(containerEl, this.plugin, () => {
          this.renderSettings();
        });
        renderWorkspaceSettings(containerEl, this.plugin, () => {
          this.renderSettings();
        });
        renderCategorizationSettings(
          containerEl,
          this,
          () => {
            this.renderSettings();
          },
          { isSearchMode }
        );
        break;
      }
      case 'integrations': {
        const [
          { renderActivityWatchSettings },
          { renderGoogleSettings },
          { renderOutlookSettings },
          { renderTasksIntegrationSettings },
          { renderTaskNotesIntegrationSettings },
          { renderApiAccessSettings },
          { renderFcrReminderSettings },
          { renderCredentialsSettings },
          { renderAvailabilitySettings }
        ] = await Promise.all([
          import('../../features/activitywatch/ui/renderActivityWatch'),
          import('../../providers/google/ui/renderGoogle'),
          import('../../providers/outlook/ui/renderOutlook'),
          import('../../providers/tasks/renderTasksIntegration'),
          import('../../providers/tasknotes/renderTaskNotesIntegration'),
          import('./sections/renderApiAccess'),
          import('../../features/fcr_reminder/ui/renderFcrReminder'),
          import('../../features/credentials/ui/renderCredentialsSettings'),
          import('../../features/availability/ui/AvailabilitySettings')
        ]);
        if (contentSeq !== this.contentRenderSeq) {
          return;
        }

        const cloudCard = createSettingsCard(containerEl, {
          heading: t('settings.integrations.sections.cloudAccounts')
        });
        renderGoogleSettings(cloudCard.itemsEl, this.plugin, () => {
          this.renderSettings();
        });
        renderOutlookSettings(cloudCard.itemsEl, this.plugin, () => {
          this.renderSettings();
        });

        const aiAndPluginsCard = createSettingsCard(containerEl, {
          heading: t('settings.integrations.sections.aiAndPlugins')
        });
        if (this.plugin.agentManager) {
          this.plugin.agentManager.renderSettings(aiAndPluginsCard.itemsEl, () => {
            this.renderSettings();
          });
        } else if (typeof this.plugin.ensureManagersInitialized === 'function') {
          void this.plugin.ensureManagersInitialized().then(() => {
            if (aiAndPluginsCard.itemsEl.isConnected && this.plugin.agentManager) {
              this.plugin.agentManager.renderSettings(aiAndPluginsCard.itemsEl, () => {
                this.renderSettings();
              });
            }
          });
        }
        renderTasksIntegrationSettings(aiAndPluginsCard.itemsEl, this.plugin, () => {
          this.renderSettings();
        });
        renderTaskNotesIntegrationSettings(aiAndPluginsCard.itemsEl, this.plugin, () => {
          this.renderSettings();
        });

        const companionCard = createSettingsCard(containerEl, {
          heading: t('settings.integrations.sections.companionAndSharing')
        });
        renderAvailabilitySettings(companionCard.itemsEl, this.plugin, () => {
          this.renderSettings();
        });
        renderActivityWatchSettings(companionCard.itemsEl, this.plugin, () => {
          this.renderSettings();
        });
        renderFcrReminderSettings(companionCard.itemsEl, this.plugin, () => {
          this.renderSettings();
        });

        const developerCard = createSettingsCard(containerEl, {
          heading: t('settings.integrations.sections.developerAndSecurity')
        });
        renderApiAccessSettings(developerCard.itemsEl, this.plugin, () => {
          this.renderSettings();
        });
        renderCredentialsSettings(developerCard.itemsEl, () => {
          this.renderSettings();
        });
        break;
      }
    }
  }

  private _renderInitialSetupNotice(containerEl: HTMLElement): void {
    if (PluginState.getSettings().calendarSources.length === 0) {
      const notice = containerEl.createDiv('full-calendar-initial-setup-notice');
      new Setting(notice)
        .setName(t('settings.quickStart.title'))
        .setDesc(
          createDescWithDocs(t('settings.quickStart.description'), [
            {
              text: t('global.docs.onboardingAndDailyUse'),
              path: 'getting_started/#first-time-setup'
            },
            { text: t('global.docs.calendarTypes'), path: 'user/calendars/' },
            { text: t('global.docs.troubleshooting'), path: 'user/guides/troubleshooting/' }
          ])
        )
        .addButton(btn => {
          btn
            .setButtonText(t('settings.quickStart.addCalendarButton'))
            .setCta()
            .onClick(() => {
              this.openCategory('calendars');
            });
        });
    }
  }
}
