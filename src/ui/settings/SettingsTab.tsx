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
import { App, DropdownComponent, setIcon, Setting, TFile, TFolder } from 'obsidian';

import ReactModal from '../ReactModal';
import * as ReactDOM from 'react-dom/client';
import React, { createElement, createRef } from 'react';

import { CalendarSettingsRef } from './sections/calendars/CalendarSetting';
import { getDailyNoteSettings } from 'obsidian-daily-notes-interface';
import { CalendarInfo } from '../../types/calendar_settings';
import { ProviderRegistry } from '../../providers/ProviderRegistry';
import { makeDefaultPartialCalendarSource } from '../../types/calendar_settings';

import { generateCalendarId } from '../../types/calendar_settings';
import { t } from '../../features/i18n/i18n';
import { createDescWithDocs } from './docsLinks';
import { getMilestoneCards } from '../../features/milestones/milestones';
import { canAddCalendarOfType } from './calendarSourceValidation';
import { CredentialStore } from '../../features/credentials/CredentialStore';
import { createSettingsCard } from './settingUiHelpers';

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

  return new Setting(containerEl)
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
          await PluginState.loadSettings();

          const usedDirectories = listUsedDirectories ? listUsedDirectories() : [];
          const directories = plugin.app.vault
            .getAllLoadedFiles()
            .filter((f): f is TFolder => f instanceof TFolder)
            .map(f => f.path);

          let headings: string[] = [];
          let { template } = getDailyNoteSettings();
          if (template) {
            if (!template.endsWith('.md')) template += '.md';
            const file = plugin.app.vault.getAbstractFileByPath(template);
            if (file instanceof TFile) {
              headings =
                plugin.app.metadataCache.getFileCache(file)?.headings?.map(h => h.heading) || [];
            }
          }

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
                  }

                  // Add the provider instance to the registry BEFORE updating the UI.
                  await PluginState.getProviderRegistry().addInstance(finalSource);

                  finalSources.push(finalSource);
                  existingCalendarColors.push(finalSource.color);
                }

                if (finalSources.length > 0) {
                  submitCallback(finalSources.length === 1 ? finalSources[0] : finalSources);
                }
                modal.close();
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
    const headerEl = shellEl.createDiv('full-calendar-settings-header');
    headerEl.createEl('p', {
      text: t('global.settingsHeader')
    });

    const tabsRowEl = shellEl.createDiv('full-calendar-settings-tabs-row');

    const tabsEl = tabsRowEl.createDiv('full-calendar-settings-tabs');
    SETTINGS_CATEGORIES.forEach(category => {
      const isActive = category.id === this.activeCategory;
      const button = tabsEl.createEl('button', {
        cls: `full-calendar-settings-tab${isActive ? ' is-active' : ''}`,
        text: getCategoryLabel(category.id)
      });
      button.type = 'button';
      button.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      button.addEventListener('click', () => {
        if (this.activeCategory === category.id) {
          return;
        }
        this.activeCategory = category.id;
        this.renderSettings();
      });
    });

    const contentEl = shellEl.createDiv('full-calendar-settings-content');

    const searchWrapEl = tabsRowEl.createDiv('full-calendar-settings-search-wrap');
    searchWrapEl.addClass('full-calendar-settings-search-wrap-style');

    const searchButtonEl = searchWrapEl.createEl('button', {
      cls: 'clickable-icon full-calendar-settings-search-trigger'
    });
    searchButtonEl.type = 'button';
    searchButtonEl.ariaLabel = t('settings.search.ariaLabel');
    searchButtonEl.addClass('full-calendar-settings-search-button-style');
    setIcon(searchButtonEl, 'search');

    const inputWrapEl = searchWrapEl.createDiv('full-calendar-settings-search-input-wrap');
    inputWrapEl.toggleClass('is-expanded', this.searchExpanded || !!this.searchQuery);

    const searchInputEl = inputWrapEl.createEl('input', {
      cls: 'full-calendar-settings-search-input'
    });
    searchInputEl.type = 'text';
    searchInputEl.placeholder = t('settings.search.placeholder');
    searchInputEl.value = this.searchQuery;
    searchInputEl.addClass('full-calendar-settings-search-input-style');

    const clearButtonEl = inputWrapEl.createEl('button', {
      cls: 'clickable-icon full-calendar-settings-search-clear'
    });
    clearButtonEl.type = 'button';
    clearButtonEl.ariaLabel = t('settings.search.clearAriaLabel');
    clearButtonEl.toggleClass('is-visible', !!this.searchQuery);
    setIcon(clearButtonEl, 'x');

    const renderSearchResults = () => {
      void this._renderSettingsContent(contentEl);
      clearButtonEl.toggleClass('is-visible', !!this.searchQuery);
      searchButtonEl.toggleClass('is-hidden', this.searchExpanded || !!this.searchQuery);
      searchButtonEl.toggleClass('is-active', this.searchExpanded || !!this.searchQuery);
      inputWrapEl.toggleClass('is-active-query', !!this.searchQuery);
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

    searchInputEl.addEventListener('input', () => {
      this.searchQuery = searchInputEl.value;
      if (this.searchDebounceId !== null) {
        window.clearTimeout(this.searchDebounceId);
      }
      this.searchDebounceId = window.setTimeout(renderSearchResults, 80);
    });

    clearButtonEl.addEventListener('mousedown', evt => {
      evt.preventDefault();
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
      await this._renderActiveCategory(panelEl, this.activeCategory, contentSeq);
      if (contentSeq !== this.contentRenderSeq) {
        return;
      }
      return;
    }

    let hasAnyMatches = false;
    for (const category of SETTINGS_CATEGORIES) {
      const sectionEl = containerEl.createDiv('full-calendar-settings-search-section');
      const introEl = sectionEl.createDiv('full-calendar-settings-category-intro');
      new Setting(introEl).setName(getCategoryLabel(category.id)).setHeading();
      introEl.createEl('p', { text: getCategoryDescription(category.id) });

      const panelEl = sectionEl.createDiv('full-calendar-settings-panel');
      await this._renderActiveCategory(panelEl, category.id, contentSeq);
      if (contentSeq !== this.contentRenderSeq) {
        return;
      }

      const sectionHasMatches = this._applySearchFilter(panelEl, query);
      if (!sectionHasMatches) {
        sectionEl.remove();
      } else {
        hasAnyMatches = true;
      }
    }

    if (!hasAnyMatches) {
      const emptyEl = containerEl.createDiv('full-calendar-settings-search-empty');
      emptyEl.createEl('p', {
        text: t('settings.search.noMatches', { query })
      });
    }
  }

  private _applySearchFilter(containerEl: HTMLElement, query: string): boolean {
    const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);

    Array.from(containerEl.querySelectorAll<HTMLElement>('.ofc-foldable-drawer')).forEach(
      drawerEl => {
        drawerEl.classList.remove('is-search-open');
      }
    );

    const settingEls = Array.from(containerEl.querySelectorAll<HTMLElement>('.setting-item'));

    let visibleCount = 0;
    settingEls.forEach(settingEl => {
      if (
        settingEl.dataset.cardHeading === 'true' ||
        settingEl.classList.contains('setting-item-heading')
      ) {
        return;
      }

      const titleEl = settingEl.querySelector<HTMLElement>('.setting-item-name');
      const descriptionEl = settingEl.querySelector<HTMLElement>('.setting-item-description');
      const title = titleEl?.textContent ?? '';
      const description = descriptionEl?.textContent ?? '';
      const extraKeywords = settingEl.dataset.searchKeywords ?? '';
      const haystack = `${title} ${description} ${extraKeywords}`.toLowerCase();

      // Strict search: every token must appear in visible title/description or indexed keywords.
      const isMatch = tokens.every(token => haystack.includes(token));
      settingEl.setCssProps({ display: isMatch ? '' : 'none' });
      if (isMatch) {
        this._highlightSearchTokens(titleEl, tokens);
        this._highlightSearchTokens(descriptionEl, tokens);
        visibleCount += 1;

        const drawerEl = settingEl.closest<HTMLElement>('.ofc-foldable-drawer');
        if (drawerEl) {
          drawerEl.classList.add('is-search-open');
          const parentGroup = drawerEl.closest<HTMLElement>('.ofc-foldable-group');
          const parentRow = parentGroup?.querySelector<HTMLElement>(':scope > .setting-item');
          if (parentRow) {
            parentRow.setCssProps({ display: '' });
          }
        }
      }
    });

    // Hide What's New block if none of its rows matched
    const whatsNewEl = containerEl.querySelector<HTMLElement>('.full-calendar-whats-new-container');
    if (whatsNewEl) {
      const whatsNewText = (whatsNewEl.textContent ?? '').toLowerCase();
      const whatsNewMatches = tokens.every(token => whatsNewText.includes(token));
      whatsNewEl.setCssProps({ display: whatsNewMatches ? '' : 'none' });
      if (whatsNewMatches) {
        visibleCount += 1;
      }
    }

    // Hide card sections that have zero visible non-heading items
    const cardSections = Array.from(
      containerEl.querySelectorAll<HTMLElement>('.ofc-settings-card-section')
    );
    cardSections.forEach(sectionEl => {
      const cardItems = Array.from(
        sectionEl.querySelectorAll<HTMLElement>('.ofc-settings-card .setting-item')
      );
      const hasVisibleChild = cardItems.some(itemEl => itemEl.style.display !== 'none');
      sectionEl.setCssProps({ display: hasVisibleChild ? '' : 'none' });
    });

    return visibleCount > 0;
  }

  private _highlightSearchTokens(el: HTMLElement | null, tokens: string[]): void {
    if (!el || tokens.length === 0) {
      return;
    }

    const escapedTokens = tokens
      .filter(Boolean)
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
        !parentEl.closest('.ofc-setting-status-badge, .ofc-setting-status-pill')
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
    contentSeq: number
  ): Promise<void> {
    switch (categoryId) {
      case 'general': {
        const [
          { renderGeneralSettings, renderAboutAndDiagnostics },
          { renderRemindersSettings },
          { renderWhatsNew },
          { renderBreakTimerSettings }
        ] = await Promise.all([
          import('./sections/renderGeneral'),
          import('../../features/notifications/ui/renderReminders'),
          import('./changelogs/renderWhatsNew'),
          import('../../features/break_timer/ui/renderBreakTimerSettings')
        ]);
        if (contentSeq !== this.contentRenderSeq) {
          return;
        }

        this._renderInitialSetupNotice(containerEl);
        renderGeneralSettings(containerEl, this.plugin, () => {
          this.renderSettings();
        });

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
        renderWhatsNew(containerEl, this, () => {
          this.showFullChangelog = true;
          this.renderSettings();
        });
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
          this.calendarSettingsRef as unknown as React.RefObject<CalendarSettingsRef>
        );
        break;
      }
      case 'organization': {
        const [
          { renderWorkspaceSettings },
          { renderCategorizationSettings },
          { renderLinkedNotesSection },
          { renderEventFiltersSection }
        ] = await Promise.all([
          import('../../features/workspaces/ui/renderWorkspaces'),
          import('../../features/category/ui/renderCategorization'),
          import('../../features/linked-notes/ui/renderLinkedNotes'),
          import('../../features/workspaces/ui/renderEventFilters')
        ]);
        if (contentSeq !== this.contentRenderSeq) {
          return;
        }

        renderWorkspaceSettings(containerEl, this.plugin, () => {
          this.renderSettings();
        });
        renderLinkedNotesSection(containerEl, this.plugin, () => {
          this.renderSettings();
        });
        renderCategorizationSettings(containerEl, this, () => {
          this.renderSettings();
        });
        renderEventFiltersSection(containerEl, this.plugin);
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
          this.plugin.agentManager.renderSettings(aiAndPluginsCard.itemsEl);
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
