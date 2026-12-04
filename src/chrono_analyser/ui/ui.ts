import { showNotice } from '../../utils/showNotice';
// src/chrono_analyser/modules/ui.ts

import { App, Modal, Setting, TFolder, SuggestModal } from 'obsidian';
import { t } from '../../features/i18n/i18n';
import { createDescWithDocs, DocsLink } from '../../ui/settings/docsLinks';

const CHRONO_DOCS_PATHS = {
  overview: 'user/chrono_analyser/introduction',
  settings: 'user/chrono_analyser/settings',
  ruleParameters: 'user/chrono_analyser/settings/#rule-parameters',
  persona: 'user/chrono_analyser/settings/#persona',
  matching: 'user/chrono_analyser/settings/#how-matching-works',
  filters: 'user/chrono_analyser/settings/#filter-and-chart-controls',
  faq: 'user/chrono_analyser/faq'
} as const;

// DATA STRUCTURES
interface InsightRule {
  hierarchies: string[];
  projects: string[];
  subprojectKeywords: string[];
  mutedSubprojectKeywords: string[];
  mutedProjects: string[];
  // Legacy field for migration
  subprojectKeywords_exclude?: string[];
}

interface InsightGroup {
  rules: InsightRule;
  persona: 'productivity' | 'wellness' | 'none';
}

// Legacy interface for migration - allows partial persona
interface LegacyInsightGroup {
  rules: InsightRule;
  persona?: 'productivity' | 'wellness' | 'none';
}

interface InsightGroups {
  [groupName: string]: InsightGroup;
}

interface LegacyInsightGroups {
  [groupName: string]: LegacyInsightGroup;
}

export interface InsightsConfig {
  version: number;
  lastUpdated: string;
  insightGroups: InsightGroups;
}

// Legacy config interface for migration
interface LegacyInsightsConfig {
  version: number;
  lastUpdated: string;
  insightGroups: LegacyInsightGroups;
}

function getChronoConfigDocsLinks(): {
  configurationGuide: DocsLink;
  matchingRules: DocsLink;
  faq: DocsLink;
  personaGuide: DocsLink;
  insightsGuide: DocsLink;
  ruleParameters: DocsLink;
  terminology: DocsLink;
  filtersGuide: DocsLink;
} {
  return {
    configurationGuide: {
      text: t('chrono.ui.docs.configurationGuide'),
      path: CHRONO_DOCS_PATHS.settings
    },
    matchingRules: {
      text: t('chrono.ui.docs.matchingRules'),
      path: CHRONO_DOCS_PATHS.matching
    },
    faq: {
      text: t('chrono.ui.docs.faq'),
      path: CHRONO_DOCS_PATHS.faq
    },
    personaGuide: {
      text: t('chrono.ui.docs.personaGuide'),
      path: CHRONO_DOCS_PATHS.persona
    },
    insightsGuide: {
      text: t('chrono.ui.docs.insightsGuide'),
      path: CHRONO_DOCS_PATHS.settings
    },
    ruleParameters: {
      text: t('chrono.ui.docs.ruleParameters'),
      path: CHRONO_DOCS_PATHS.ruleParameters
    },
    terminology: {
      text: t('chrono.ui.docs.terminology'),
      path: CHRONO_DOCS_PATHS.overview
    },
    filtersGuide: {
      text: t('chrono.ui.docs.filtersGuide'),
      path: CHRONO_DOCS_PATHS.filters
    }
  };
}

// --- Autocomplete Component Class ---
class AutocompleteComponent {
  private inputEl: HTMLInputElement;
  private wrapperEl: HTMLElement;
  private suggestionsEl: HTMLElement;
  private onSelectCallback: (value: string) => void;
  private getDataFunc: () => string[];
  private activeSuggestionIndex = -1;
  private isSelectionInProgress = false;

  constructor(
    wrapperEl: HTMLElement,
    onSelectCallback: (value: string) => void,
    getDataFunc: () => string[]
  ) {
    this.wrapperEl = wrapperEl;
    const inputEl = wrapperEl.querySelector('input');
    if (!inputEl) {
      throw new Error('AutocompleteComponent requires an input element in its wrapper.');
    }
    this.inputEl = inputEl;
    this.onSelectCallback = onSelectCallback;
    this.getDataFunc = getDataFunc;

    this.suggestionsEl = this.wrapperEl.createDiv({ cls: 'autocomplete-suggestions' });

    this.bindEvents();
  }

  private bindEvents() {
    this.inputEl.addEventListener('focus', this.updateFilteredSuggestions);
    this.inputEl.addEventListener('input', this.updateFilteredSuggestions);
    this.inputEl.addEventListener('blur', this.onBlur);
    this.inputEl.addEventListener('keydown', this.onKeyDown);
  }

  private onBlur = () => {
    // Delay hiding to allow click events on suggestions to fire
    window.setTimeout(() => {
      this.suggestionsEl.removeClass('is-visible');
      this.suggestionsEl.addClass('is-hidden');
    }, 200);
  };

  private onKeyDown = (e: KeyboardEvent) => {
    const suggestions = Array.from(this.suggestionsEl.children).filter(
      (child): child is HTMLElement => child instanceof HTMLElement
    );
    if (suggestions.length === 0 && e.key !== 'Enter' && e.key !== 'Escape') return;

    switch (e.key) {
      case 'Enter': {
        e.preventDefault();
        const selectedText =
          this.activeSuggestionIndex > -1
            ? suggestions[this.activeSuggestionIndex]?.textContent
            : null;
        const valueToSubmit = selectedText ?? this.inputEl.value;

        this.isSelectionInProgress = true;
        this.onSelectCallback(valueToSubmit);
        this.suggestionsEl.removeClass('is-visible');
        this.suggestionsEl.addClass('is-hidden');
        this.inputEl.blur();
        this.isSelectionInProgress = false;
        break;
      }
      case 'Escape':
        this.suggestionsEl.removeClass('is-visible');
        this.suggestionsEl.addClass('is-hidden');
        break;
      case 'ArrowDown':
      case 'ArrowUp':
        e.preventDefault();
        this.activeSuggestionIndex =
          e.key === 'ArrowDown'
            ? (this.activeSuggestionIndex + 1) % suggestions.length
            : (this.activeSuggestionIndex - 1 + suggestions.length) % suggestions.length;
        this.updateActiveSuggestion(suggestions, this.activeSuggestionIndex);
        break;
    }
  };

  private updateFilteredSuggestions = () => {
    if (this.isSelectionInProgress) return;
    const value = this.inputEl.value.toLowerCase().trim();
    const allData = this.getDataFunc();
    const filteredData =
      value === '' ? allData : allData.filter(item => item.toLowerCase().includes(value));
    this.populateSuggestions(filteredData);
  };

  private populateSuggestions = (suggestions: string[]) => {
    this.suggestionsEl.empty();
    this.activeSuggestionIndex = -1;

    if (suggestions.length > 0) {
      suggestions.forEach((item, _idx) => {
        const div = createDiv({ cls: 'autocomplete-suggestion-item', text: item });

        div.addEventListener('mousedown', e => {
          e.preventDefault(); // Prevent blur event from firing first
          this.isSelectionInProgress = true;
          this.onSelectCallback(item);
          this.suggestionsEl.removeClass('is-visible');
          this.suggestionsEl.addClass('is-hidden');
          this.isSelectionInProgress = false;
        });

        this.suggestionsEl.appendChild(div);
      });
      this.suggestionsEl.removeClass('is-hidden');
      this.suggestionsEl.addClass('is-visible');
    } else {
      this.suggestionsEl.removeClass('is-visible');
      this.suggestionsEl.addClass('is-hidden');
    }
  };

  private updateActiveSuggestion(suggestions: HTMLElement[], index: number) {
    suggestions.forEach((suggestion, idx) => {
      suggestion.classList.toggle('is-active', idx === index);
    });
  }
}

// --- NEW simplified setup function ---
export function setupAutocomplete(
  wrapperEl: HTMLElement,
  onSelectCallback: (value: string) => void,
  getDataFunc: () => string[]
) {
  if (wrapperEl.querySelector('input')) {
    new AutocompleteComponent(wrapperEl, onSelectCallback, getDataFunc);
  }
}

// INSIGHTS CONFIG MODAL - NOW WITH WORKING AUTOCOMPLETE
export class InsightConfigModal extends Modal {
  private config: InsightsConfig;
  private onSave: (newConfig: InsightsConfig) => void;
  private knownHierarchies: string[];
  private knownProjects: string[];
  private expandedGroupName: string | null = null; // Collapsible state

  private groupsContainerEl!: HTMLElement; // Our stable container
  private originalConfigString: string = '';
  private hasUnsavedChanges: boolean = false;
  private isSaving: boolean = false;

  constructor(
    app: App,
    existingConfig: InsightsConfig | null,
    knownHierarchies: string[],
    knownProjects: string[],
    onSaveCallback: (newConfig: InsightsConfig) => void
  ) {
    super(app);
    this.onSave = onSaveCallback;
    this.knownHierarchies = knownHierarchies;
    this.knownProjects = knownProjects;

    const defaultConfig: InsightsConfig = {
      version: 1,
      lastUpdated: new Date().toISOString(),
      insightGroups: {
        Work: {
          persona: 'productivity',
          rules: {
            hierarchies: ['Work'],
            projects: [],
            subprojectKeywords: [],
            mutedSubprojectKeywords: [],
            mutedProjects: []
          }
        },
        Personal: {
          persona: 'wellness',
          rules: {
            hierarchies: ['Personal'],
            projects: [],
            subprojectKeywords: [],
            mutedSubprojectKeywords: [],
            mutedProjects: []
          }
        }
      }
    };

    // --- MIGRATION LOGIC: safely migrate legacy config ---
    const migratedConfig = existingConfig || defaultConfig;
    if (migratedConfig && migratedConfig.insightGroups) {
      // Cast to legacy config for safe migration
      const legacyConfig = migratedConfig as unknown as LegacyInsightsConfig;

      Object.entries(legacyConfig.insightGroups).forEach(([_groupName, group]) => {
        if (group) {
          // Safely add persona if missing
          if (group.persona === undefined) {
            group.persona = 'productivity';
          }

          // Existing migration for muted fields
          if (group.rules.mutedProjects === undefined) {
            group.rules.mutedProjects = [];
          }

          if (group.rules.mutedSubprojectKeywords === undefined) {
            if (group.rules.subprojectKeywords_exclude) {
              group.rules.mutedSubprojectKeywords = group.rules.subprojectKeywords_exclude;
            } else {
              group.rules.mutedSubprojectKeywords = [];
            }
          }

          // Clean up legacy field
          if (group.rules.subprojectKeywords_exclude !== undefined) {
            delete group.rules.subprojectKeywords_exclude;
          }
        }
      });
    }

    // Now we can safely assign the migrated config
    this.config = migratedConfig;
    // --- END MIGRATION LOGIC ---
  }

  private rerender() {
    this.renderGroups(this.groupsContainerEl);
  }

  onOpen() {
    const { contentEl } = this;
    const docsLinks = getChronoConfigDocsLinks();
    contentEl.empty();
    contentEl.addClass('chrono-analyser-modal');
    contentEl.createEl('h2', { text: t('chrono.ui.title') });
    const descriptionEl = contentEl.createEl('p');
    descriptionEl.append(
      createDescWithDocs(t('chrono.ui.description'), [
        docsLinks.configurationGuide,
        docsLinks.matchingRules,
        docsLinks.faq
      ])
    );

    // --- INITIALIZE THE STABLE CONTAINER ---
    this.groupsContainerEl = contentEl.createDiv();
    this.rerender(); // Initial render

    new Setting(contentEl)
      .addButton(btn =>
        btn
          .setButtonText(t('chrono.ui.save'))
          .setCta()
          .onClick(() => {
            // Prune any empty or invalid group names before saving
            Object.keys(this.config.insightGroups).forEach(name => {
              if (!name) delete this.config.insightGroups[name];
            });

            this.config.lastUpdated = new Date().toISOString();
            this.onSave(this.config);

            this.isSaving = true;
            this.close();
          })
      )
      .addButton(btn => btn.setButtonText(t('chrono.ui.cancel')).onClick(() => this.close()));

    // Track original config for unsaved changes
    this.originalConfigString = JSON.stringify(this.config);
    this.hasUnsavedChanges = false;
    this.isSaving = false;
  }

  private renderGroups(container: HTMLElement) {
    container.empty();
    const groupsEl = container.createDiv('insight-groups-container');
    for (const groupName in this.config.insightGroups) {
      const groupData = this.config.insightGroups[groupName];
      if (groupData && groupData.rules) {
        this.renderGroupSetting(groupsEl, groupName, groupData); // Pass groupData (with persona)
      } else {
        // Clean up corrupt group
        console.warn(`[Chrono Analyser] Found and removed corrupt insight group: "${groupName}"`);
        delete this.config.insightGroups[groupName];
      }
    }
    new Setting(container).addButton(btn =>
      btn.setButtonText(t('chrono.ui.addGroup')).onClick(() => {
        const newGroupName = `New Group ${Object.keys(this.config.insightGroups).length + 1}`;
        this.config.insightGroups[newGroupName] = {
          persona: 'productivity', // <-- ADD persona to new groups
          rules: {
            hierarchies: [],
            projects: [],
            subprojectKeywords: [],
            mutedSubprojectKeywords: [],
            mutedProjects: []
          }
        };
        this.checkForUnsavedChanges();
        this.expandedGroupName = newGroupName; // Expand the new group by default
        this.rerender();
      })
    );
  }

  // --- REPLACE THE ENTIRE renderGroupSetting METHOD ---
  private renderGroupSetting(container: HTMLElement, groupName: string, groupData: InsightGroup) {
    const docsLinks = getChronoConfigDocsLinks();
    const currentGroupName = groupName;
    const { rules, persona } = groupData;
    const isExpanded = this.expandedGroupName === currentGroupName;

    const groupContainer = container.createDiv({ cls: 'insight-group-setting' });
    groupContainer.toggleClass('is-expanded', isExpanded);

    groupContainer.addEventListener('click', _evt => {
      // Only expand if collapsed. Collapsing is handled by the header's click listener.
      if (!isExpanded) {
        this.expandedGroupName = currentGroupName;
        this.rerender();
      }
    });

    const nameSetting = new Setting(groupContainer)
      .setName(t('chrono.ui.groupName'))
      .addText(text => {
        text
          .setValue(currentGroupName)
          .setPlaceholder(t('chrono.ui.groupNamePlaceholder'))
          .setDisabled(!isExpanded)
          .onChange(() => {
            this.checkForUnsavedChanges();
          });

        // Use 'blur' to finalize the rename
        text.inputEl.addEventListener('blur', () => {
          // If the group was deleted while this input had focus, do nothing.
          if (!this.config.insightGroups[currentGroupName]) {
            return;
          }

          const newNameTrimmed = text.inputEl.value.trim();
          if (!newNameTrimmed || newNameTrimmed === currentGroupName) {
            text.inputEl.value = currentGroupName;
            return;
          }
          if (this.config.insightGroups[newNameTrimmed]) {
            showNotice(t('chrono.ui.errors.groupExists', { name: newNameTrimmed }));
            text.inputEl.value = currentGroupName;
            return;
          }
          const groupData = this.config.insightGroups[currentGroupName];
          if (groupData) {
            delete this.config.insightGroups[currentGroupName];
            this.config.insightGroups[newNameTrimmed] = groupData;
            this.expandedGroupName = newNameTrimmed;
            this.rerender();
          }
        });
      })
      .addExtraButton(btn => {
        btn
          .setIcon('trash')
          .setTooltip(t('chrono.ui.deleteGroup'))
          .setDisabled(!isExpanded)
          // REMOVE 'evt' and 'stopPropagation'
          .onClick(() => {
            delete this.config.insightGroups[currentGroupName];
            this.checkForUnsavedChanges();

            // If we deleted the currently expanded group, no group should be expanded.
            if (this.expandedGroupName === currentGroupName) {
              this.expandedGroupName = null;
            }

            this.rerender();
          });
      });

    // Make the header clickable to collapse the group
    nameSetting.settingEl.addEventListener('click', evt => {
      const target = evt.target as HTMLElement;
      if (target.closest('input, button, .tag-remove')) return;

      if (isExpanded) {
        this.expandedGroupName = null;
        this.rerender();
      }
    });

    // Foldable content container
    const foldableContent = groupContainer.createDiv('foldable-content');

    // --- ADD Persona Dropdown ---
    new Setting(foldableContent)
      .setName(t('chrono.ui.persona.name'))
      .setDesc(
        createDescWithDocs(t('chrono.ui.persona.desc'), [
          docsLinks.personaGuide,
          docsLinks.insightsGuide
        ])
      )
      .setDisabled(!isExpanded)
      .addDropdown(dd => {
        dd.addOption('productivity', t('chrono.ui.persona.productivity'))
          .addOption('wellness', t('chrono.ui.persona.wellness'))
          .addOption('none', t('chrono.ui.persona.none'))
          .setValue(persona || 'productivity')
          .onChange(value => {
            // Type-safe assignment using proper type guard
            if (value === 'productivity' || value === 'wellness' || value === 'none') {
              groupData.persona = value;
              this.checkForUnsavedChanges();
            }
          });
      });

    this.createTagInput(
      foldableContent,
      t('chrono.ui.hierarchies.name'),
      createDescWithDocs(t('chrono.ui.hierarchies.desc'), [
        docsLinks.ruleParameters,
        docsLinks.terminology
      ]),
      t('chrono.ui.hierarchies.add'),
      rules.hierarchies || [],
      this.knownHierarchies,
      () => this.checkForUnsavedChanges()
    );
    this.createTagInput(
      foldableContent,
      t('chrono.ui.projects.name'),
      createDescWithDocs(t('chrono.ui.projects.desc'), [
        docsLinks.ruleParameters,
        docsLinks.matchingRules
      ]),
      t('chrono.ui.projects.add'),
      rules.projects || [],
      this.knownProjects,
      () => this.checkForUnsavedChanges()
    );
    this.createTagInput(
      foldableContent,
      t('chrono.ui.mutedProjects.name'),
      createDescWithDocs(t('chrono.ui.mutedProjects.desc'), [
        docsLinks.matchingRules,
        docsLinks.faq
      ]),
      t('chrono.ui.mutedProjects.add'),
      rules.mutedProjects || [],
      this.knownProjects,
      () => this.checkForUnsavedChanges()
    );

    new Setting(foldableContent)
      .setName(t('chrono.ui.subprojectKeywords.name'))
      .setDesc(
        createDescWithDocs(t('chrono.ui.subprojectKeywords.desc'), [
          docsLinks.matchingRules,
          docsLinks.filtersGuide
        ])
      )
      .addTextArea(text => {
        text
          .setValue((rules.subprojectKeywords || []).join('\n'))
          .setPlaceholder(t('chrono.ui.subprojectKeywords.placeholder'))
          .setDisabled(!isExpanded)
          .onChange(value => {
            rules.subprojectKeywords = value
              .split('\n')
              .map(s => s.trim())
              .filter(Boolean);
            this.checkForUnsavedChanges();
          });
      });

    new Setting(foldableContent)
      .setName(t('chrono.ui.mutedSubprojectKeywords.name'))
      .setDesc(
        createDescWithDocs(t('chrono.ui.mutedSubprojectKeywords.desc'), [
          docsLinks.matchingRules,
          docsLinks.faq
        ])
      )
      .addTextArea(text => {
        text
          .setValue((rules.mutedSubprojectKeywords || []).join('\n'))
          .setPlaceholder(t('chrono.ui.mutedSubprojectKeywords.placeholder'))
          .setDisabled(!isExpanded)
          .onChange(value => {
            rules.mutedSubprojectKeywords = value
              .split('\n')
              .map(s => s.trim())
              .filter(Boolean);
            this.checkForUnsavedChanges();
          });
      });
  }

  private createTagInput(
    container: HTMLElement,
    name: string,
    desc: string | DocumentFragment,
    placeholder: string,
    values: string[],
    suggestions: string[],
    onChange?: () => void
  ) {
    const setting = new Setting(container).setName(name).setDesc(desc);
    const wrapper = setting.controlEl.createDiv({ cls: 'autocomplete-wrapper' });
    const tagInputContainer = wrapper.createDiv({ cls: 'tag-input-container' });
    const tagsEl = tagInputContainer.createDiv({ cls: 'tags' });
    const inputEl = tagInputContainer.createEl('input', { cls: 'tag-input' });
    inputEl.setAttribute('type', 'text');
    inputEl.setAttribute('placeholder', placeholder);

    const renderTags = () => {
      tagsEl.empty();
      values.forEach((tag, index) => {
        const tagEl = tagsEl.createDiv({ cls: 'tag' });
        tagEl.setText(tag);
        const removeEl = tagEl.createSpan({ cls: 'tag-remove' });
        removeEl.setText('×');
        removeEl.onClickEvent(() => {
          values.splice(index, 1);
          renderTags();
          if (onChange) onChange();
        });
      });
    };

    inputEl.addEventListener('keydown', e => {
      if (e.key === 'Enter' && inputEl.value) {
        e.preventDefault();
        const newTag = inputEl.value.trim();
        if (newTag && !values.includes(newTag)) {
          values.push(newTag);

          renderTags();
          if (onChange) onChange();
        }
        inputEl.value = '';
      }
    });

    setupAutocomplete(
      wrapper,
      value => {
        const newTag = value.trim();
        if (newTag && !values.includes(newTag)) {
          values.push(newTag);

          renderTags();
          if (onChange) onChange();
        }
        inputEl.value = '';
        inputEl.focus();
      },
      () => suggestions
    );

    renderTags();
  }

  private checkForUnsavedChanges() {
    const currentConfigString = JSON.stringify(this.config);
    this.hasUnsavedChanges = currentConfigString !== this.originalConfigString;
  }

  close() {
    this.checkForUnsavedChanges();
    if (this.hasUnsavedChanges && !this.isSaving) {
      this.showConfirmationModal();
    } else {
      super.close();
    }
  }

  private showConfirmationModal() {
    const confirmationModal = new Modal(this.app);
    confirmationModal.contentEl.addClass('chrono-analyser-modal');
    confirmationModal.contentEl.createEl('h2', { text: t('chrono.ui.unsavedChanges.title') });
    confirmationModal.contentEl.createEl('p', {
      text: t('chrono.ui.unsavedChanges.message')
    });

    new Setting(confirmationModal.contentEl)
      .addButton(btn =>
        btn
          .setButtonText(t('chrono.ui.unsavedChanges.saveAndClose'))
          .setCta()
          .onClick(() => {
            this.isSaving = true;
            const saveButton = this.modalEl.querySelector('.mod-cta') as HTMLButtonElement;
            saveButton?.click();
            confirmationModal.close();
          })
      )
      .addButton(btn =>
        btn.setButtonText(t('chrono.ui.unsavedChanges.discard')).onClick(() => {
          this.isSaving = true;
          confirmationModal.close();
          this.close();
        })
      );

    confirmationModal.open();
  }

  onClose() {
    this.contentEl.empty();
  }
}

// FOLDER SUGGEST MODAL
export class FolderSuggestModal extends SuggestModal<TFolder> {
  constructor(
    app: App,
    private onChoose: (folder: TFolder) => void
  ) {
    super(app);
    this.setPlaceholder(t('chrono.ui.folderSelectPlaceholder'));
  }
  getSuggestions(query: string): TFolder[] {
    const queryLower = query.toLowerCase();
    return this.app.vault
      .getAllLoadedFiles()
      .filter(
        (file): file is TFolder =>
          file instanceof TFolder && file.path.toLowerCase().includes(queryLower)
      );
  }
  renderSuggestion(folder: TFolder, el: HTMLElement) {
    el.createDiv({ text: folder.path });
  }
  onChooseSuggestion(folder: TFolder, _evt: MouseEvent | KeyboardEvent) {
    this.onChoose(folder);
  }
}
