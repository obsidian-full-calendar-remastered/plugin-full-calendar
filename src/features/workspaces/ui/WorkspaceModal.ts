/**
 * @file WorkspaceModal.tsx
 * @brief Modal component for creating and editing workspace configurations.
 * @license See LICENSE.md
 */

import { showNotice } from '../../../utils/showNotice';
import { PluginState } from '../../../core/PluginState';
import { deepClone } from '../../../core/SettingsPersistence';
import {
  SettingsValidationError,
  validateBusinessHoursBounds,
  validateSlotTimeBounds,
  validateVisibleWeekdays
} from '../../../core/settings';
import { Modal, Setting, DropdownComponent, TextComponent, ToggleComponent } from 'obsidian';
import FullCalendarPlugin from '../../../main';
import { WorkspaceSettings, generateWorkspaceId } from '../../../types/settings';
import { CalendarInfo } from '../../../types/calendar_settings';
import { t } from '../../i18n/i18n';
import { listWritableCalendars } from '../../../utils/writableCalendars';
import { createDateAnchorSetting } from '../../common/date/DateAnchorSetting';
import { createDescWithDocs } from '../../../ui/settings/docsLinks';
import { resolveAllDaySlotState } from '../../../ui/calendar/CalendarViewConfigResolver';
import {
  DEFAULT_SLOT_DURATION,
  SLOT_DURATION_MINUTES_PRESETS,
  formatMinutesAsDuration,
  getCompatibleSlotLabelIntervals,
  getCompatibleSnapDurations,
  normalizeDurationOption
} from '../../../ui/calendar/calendarSlotConfig';
import {
  formatCalendarSourceLabel,
  formatSlotDurationLabel,
  populateSlotDependentDropdown
} from '../../../ui/settings/settingUiHelpers';
import { parseTitlePatternLines } from '../titleFilter';
import {
  DEFAULT_LIST_SPAN,
  DEFAULT_MULTI_DAY_COUNT,
  DEFAULT_MULTI_WEEK_COUNT,
  DEFAULT_TIMELINE_SPAN,
  VIEW_SPAN_KEYS,
  clampMultiDayCount,
  clampMultiWeekCount,
  MAX_MULTI_DAY_COUNT,
  MAX_MULTI_WEEK_COUNT,
  MIN_MULTI_DAY_COUNT,
  MIN_MULTI_WEEK_COUNT,
  normalizeListSpan,
  normalizeTimelineSpan,
  type CustomUnitSpan,
  type ViewSpanKey
} from '../../../ui/calendar/views/ViewRegistry';

export class WorkspaceModal extends Modal {
  plugin: FullCalendarPlugin;
  workspace: WorkspaceSettings;
  isNew: boolean;
  onSave: (workspace: WorkspaceSettings) => void | Promise<void>;

  // Form state
  private nameInput!: TextComponent;
  private desktopViewDropdown!: DropdownComponent;
  private mobileViewDropdown!: DropdownComponent;
  private visibleCalendarsContainer!: HTMLElement;
  private categoryFilterContainer!: HTMLElement;
  private businessHoursToggle!: ToggleComponent;
  private businessHoursContainer!: HTMLElement;
  private timelineExpandedToggle!: ToggleComponent;
  private finalizeViewSpansBeforeSave: () => void = () => {};
  private hadInitialCategoryFilter: boolean;

  constructor(
    plugin: FullCalendarPlugin,
    workspace: WorkspaceSettings,
    isNew: boolean,
    onSave: (workspace: WorkspaceSettings) => void | Promise<void>
  ) {
    super(plugin.app);
    this.plugin = plugin;
    this.workspace = deepClone(workspace); // Deep copy to avoid mutating original nested objects on cancel
    this.hadInitialCategoryFilter = Boolean(workspace.categoryFilter);
    this.isNew = isNew;
    this.onSave = onSave;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.parentElement?.addClass('ofc-settings-modal-wide');
    contentEl.parentElement?.addClass('ofc-workspace-settings-modal');

    const shell = contentEl.createDiv({
      cls: 'ofc-settings-modal-shell ofc-workspace-settings-shell'
    });
    const body = shell.createDiv({ cls: 'ofc-settings-modal-body ofc-workspace-settings-body' });

    // Modal title
    body.createEl('h2', {
      text: this.isNew ? t('modals.workspace.title.create') : t('modals.workspace.title.edit')
    });

    this.renderGeneralSection(body);
    this.renderViewSection(body);
    this.renderCalendarFilterSection(body);
    this.renderCategoryFilterSection(body);
    this.renderTitleFilterSection(body);
    this.renderAdvancedBasesSection(body);
    this.renderAppearanceSection(body);

    const footer = shell.createEl('footer', {
      cls: 'ofc-settings-modal-footer ofc-workspace-settings-footer'
    });
    this.renderButtons(footer);
  }

  onClose() {
    const { contentEl } = this;
    contentEl.parentElement?.removeClass('ofc-settings-modal-wide');
    contentEl.parentElement?.removeClass('ofc-workspace-settings-modal');
    contentEl.empty();
  }

  private renderGeneralSection(containerEl: HTMLElement) {
    const section = containerEl.createDiv({ cls: 'ofc-workspace-modal-section' });
    section.createEl('h3', { text: t('modals.workspace.sections.general') });

    // Workspace name
    new Setting(section)
      .setName(t('modals.workspace.fields.name.label'))
      .setDesc(t('modals.workspace.fields.name.description'))
      .addText(text => {
        this.nameInput = text;
        text
          .setPlaceholder(t('modals.workspace.fields.name.placeholder'))
          .setValue(this.workspace.name || '')
          .onChange(value => {
            this.workspace.name = value;
          });
      });
  }

  private renderViewSection(containerEl: HTMLElement) {
    const section = containerEl.createDiv({ cls: 'ofc-workspace-modal-section' });
    section.createEl('h3', { text: t('modals.workspace.sections.viewConfiguration') });

    const showTimelineOptions =
      this.workspace.enableAdvancedCategorization ??
      PluginState.getSettings().enableAdvancedCategorization;

    // Desktop view
    const desktopViewOptions: { [key: string]: string } = {
      '': t('modals.workspace.fields.defaultCalendar.options.useDefault'),
      timeGridDay: t('settings.viewOptions.day'),
      timeGridWeek: t('settings.viewOptions.week'),
      timeGridMultiDay: t('settings.viewOptions.multiDay'),
      dayGridMonth: t('settings.viewOptions.month'),
      dayGridMultiWeek: t('settings.viewOptions.multiWeek'),
      listWeek: t('settings.viewOptions.list'),
      listMulti: t('settings.viewOptions.multiList')
    };

    if (showTimelineOptions) {
      desktopViewOptions['resourceTimelineWeek'] = t('settings.viewOptions.timelineWeek');
      desktopViewOptions['resourceTimelineDay'] = t('settings.viewOptions.timelineDay');
      desktopViewOptions['resourceTimelineMulti'] = t('settings.viewOptions.timelineMulti');
    }

    const preservedSpans = new Set<ViewSpanKey>(
      VIEW_SPAN_KEYS.filter(key => this.workspace[key] !== undefined)
    );

    const spanTargets: {
      view: string;
      key: ViewSpanKey;
      defaultVal: () => number | CustomUnitSpan;
    }[] = [
      {
        view: 'dayGridMultiWeek',
        key: 'multiWeekCount',
        defaultVal: () => DEFAULT_MULTI_WEEK_COUNT
      },
      { view: 'timeGridMultiDay', key: 'multiDayCount', defaultVal: () => DEFAULT_MULTI_DAY_COUNT },
      { view: 'listMulti', key: 'listSpan', defaultVal: () => ({ ...DEFAULT_LIST_SPAN }) },
      {
        view: 'resourceTimelineMulti',
        key: 'timelineSpan',
        defaultVal: () => ({ ...DEFAULT_TIMELINE_SPAN })
      }
    ];

    this.finalizeViewSpansBeforeSave = () => {
      const desktop = this.workspace.defaultView?.desktop;
      const mobile = this.workspace.defaultView?.mobile;
      for (const { view, key, defaultVal } of spanTargets) {
        if (desktop === view || mobile === view) {
          if (this.workspace[key] === undefined) {
            (this.workspace as unknown as Record<ViewSpanKey, unknown>)[key] = defaultVal();
          }
        } else if (!preservedSpans.has(key)) {
          delete this.workspace[key];
        }
      }
    };

    const renderCountDropdownSpan = (
      container: HTMLElement,
      opts: {
        labelKey: string;
        descKey: string;
        optionKey: string;
        min: number;
        max: number;
        value: number;
        isViewSelected: boolean;
        onChange: (n: number) => void;
        onClear: () => void;
      }
    ) => {
      const setting = new Setting(container)
        .setName(t(opts.labelKey))
        .setDesc(t(opts.descKey))
        .addDropdown(dropdown => {
          for (let n = opts.min; n <= opts.max; n++) {
            dropdown.addOption(String(n), t(opts.optionKey, { count: n }));
          }
          dropdown.setValue(String(opts.value));
          dropdown.onChange(val => {
            opts.onChange(parseInt(val, 10));
          });
        });
      if (!opts.isViewSelected) {
        setting.addExtraButton(btn => {
          btn
            .setIcon('cross')
            .setTooltip(t('modals.workspace.fields.spanResetTooltip'))
            .onClick(opts.onClear);
        });
      }
    };

    const renderUnitCountSpan = (
      container: HTMLElement,
      opts: {
        labelKey: string;
        descKey: string;
        span: CustomUnitSpan;
        normalize: (s?: CustomUnitSpan) => CustomUnitSpan;
        isViewSelected: boolean;
        onChange: (next: CustomUnitSpan) => void;
        onClear: () => void;
      }
    ) => {
      let currentSpan = opts.span;
      let countInput!: TextComponent;
      const setting = new Setting(container)
        .setName(t(opts.labelKey))
        .setDesc(t(opts.descKey))
        .addDropdown(dropdown => {
          dropdown.addOption('week', t('modals.workspace.fields.listSpan.weeksOption'));
          dropdown.addOption('day', t('modals.workspace.fields.listSpan.daysOption'));
          dropdown.setValue(currentSpan.unit);
          dropdown.onChange(value => {
            const unit = value === 'day' ? 'day' : 'week';
            currentSpan = opts.normalize({ unit, count: currentSpan.count });
            opts.onChange(currentSpan);
            countInput.setValue(String(currentSpan.count));
          });
        })
        .addText(text => {
          countInput = text;
          text.setValue(String(currentSpan.count)).onChange(value => {
            const parsed = parseInt(value, 10);
            if (Number.isFinite(parsed)) {
              currentSpan = opts.normalize({ unit: currentSpan.unit, count: parsed });
              opts.onChange(currentSpan);
            }
          });
          text.inputEl.addEventListener('blur', () => {
            text.setValue(String(currentSpan.count));
          });
        });
      if (!opts.isViewSelected) {
        setting.addExtraButton(btn => {
          btn
            .setIcon('cross')
            .setTooltip(t('modals.workspace.fields.spanResetTooltip'))
            .onClick(opts.onClear);
        });
      }
    };

    new Setting(section)
      .setName(t('modals.workspace.fields.desktopView.label'))
      .setDesc(t('modals.workspace.fields.desktopView.description'))
      .addDropdown(dropdown => {
        this.desktopViewDropdown = dropdown;
        Object.entries(desktopViewOptions).forEach(([value, display]) => {
          dropdown.addOption(value, display);
        });
        dropdown.setValue(this.workspace.defaultView?.desktop || '');
        dropdown.onChange(value => {
          if (!this.workspace.defaultView) this.workspace.defaultView = {};
          this.workspace.defaultView.desktop = value || undefined;
          renderContextualSpanControls();
        });
      });

    // Mobile view
    const mobileViewOptions: { [key: string]: string } = {
      '': t('modals.workspace.fields.defaultCalendar.options.useDefault'),
      dayGridMonth: t('settings.viewOptions.month'),
      dayGridMultiWeek: t('settings.viewOptions.multiWeek'),
      timeGrid3Days: t('settings.viewOptions.threeDays'),
      timeGridMultiDay: t('settings.viewOptions.multiDay'),
      timeGridWeek: t('settings.viewOptions.week'),
      timeGridDay: t('settings.viewOptions.day'),
      listWeek: t('settings.viewOptions.list'),
      listMulti: t('settings.viewOptions.multiList')
    };

    if (showTimelineOptions) {
      mobileViewOptions['resourceTimelineWeek'] = t('settings.viewOptions.timelineWeek');
      mobileViewOptions['resourceTimelineDay'] = t('settings.viewOptions.timelineDay');
      mobileViewOptions['resourceTimelineMulti'] = t('settings.viewOptions.timelineMulti');
    }

    new Setting(section)
      .setName(t('modals.workspace.fields.mobileView.label'))
      .setDesc(t('modals.workspace.fields.mobileView.description'))
      .addDropdown(dropdown => {
        this.mobileViewDropdown = dropdown;
        Object.entries(mobileViewOptions).forEach(([value, display]) => {
          dropdown.addOption(value, display);
        });
        dropdown.setValue(this.workspace.defaultView?.mobile || '');
        dropdown.onChange(value => {
          if (!this.workspace.defaultView) this.workspace.defaultView = {};
          this.workspace.defaultView.mobile = value || undefined;
          renderContextualSpanControls();
        });
      });

    const spanConfigContainer = section.createDiv({ cls: 'ofc-workspace-span-settings' });
    const renderContextualSpanControls = () => {
      spanConfigContainer.empty();

      const desktopView = this.workspace.defaultView?.desktop;
      const mobileView = this.workspace.defaultView?.mobile;
      const isSelected = (viewName: string) => desktopView === viewName || mobileView === viewName;

      if (isSelected('dayGridMultiWeek') || this.workspace.multiWeekCount !== undefined) {
        renderCountDropdownSpan(spanConfigContainer, {
          labelKey: 'modals.workspace.fields.multiWeekCount.label',
          descKey: 'modals.workspace.fields.multiWeekCount.description',
          optionKey: 'modals.workspace.fields.multiWeekCount.weeksOption',
          min: MIN_MULTI_WEEK_COUNT,
          max: MAX_MULTI_WEEK_COUNT,
          value: clampMultiWeekCount(this.workspace.multiWeekCount),
          isViewSelected: isSelected('dayGridMultiWeek'),
          onChange: n => {
            preservedSpans.add('multiWeekCount');
            this.workspace.multiWeekCount = clampMultiWeekCount(n);
          },
          onClear: () => {
            preservedSpans.delete('multiWeekCount');
            this.workspace.multiWeekCount = undefined;
            renderContextualSpanControls();
          }
        });
      }

      if (isSelected('timeGridMultiDay') || this.workspace.multiDayCount !== undefined) {
        renderCountDropdownSpan(spanConfigContainer, {
          labelKey: 'modals.workspace.fields.multiDayCount.label',
          descKey: 'modals.workspace.fields.multiDayCount.description',
          optionKey: 'modals.workspace.fields.multiDayCount.daysOption',
          min: MIN_MULTI_DAY_COUNT,
          max: MAX_MULTI_DAY_COUNT,
          value: clampMultiDayCount(this.workspace.multiDayCount),
          isViewSelected: isSelected('timeGridMultiDay'),
          onChange: n => {
            preservedSpans.add('multiDayCount');
            this.workspace.multiDayCount = clampMultiDayCount(n);
          },
          onClear: () => {
            preservedSpans.delete('multiDayCount');
            this.workspace.multiDayCount = undefined;
            renderContextualSpanControls();
          }
        });
      }

      if (isSelected('listMulti') || this.workspace.listSpan !== undefined) {
        renderUnitCountSpan(spanConfigContainer, {
          labelKey: 'modals.workspace.fields.listSpan.label',
          descKey: 'modals.workspace.fields.listSpan.description',
          span: normalizeListSpan(this.workspace.listSpan),
          normalize: normalizeListSpan,
          isViewSelected: isSelected('listMulti'),
          onChange: next => {
            preservedSpans.add('listSpan');
            this.workspace.listSpan = next;
          },
          onClear: () => {
            preservedSpans.delete('listSpan');
            this.workspace.listSpan = undefined;
            renderContextualSpanControls();
          }
        });
      }

      if (isSelected('resourceTimelineMulti') || this.workspace.timelineSpan !== undefined) {
        renderUnitCountSpan(spanConfigContainer, {
          labelKey: 'modals.workspace.fields.timelineSpan.label',
          descKey: 'modals.workspace.fields.timelineSpan.description',
          span: normalizeTimelineSpan(this.workspace.timelineSpan),
          normalize: normalizeTimelineSpan,
          isViewSelected: isSelected('resourceTimelineMulti'),
          onChange: next => {
            preservedSpans.add('timelineSpan');
            this.workspace.timelineSpan = next;
          },
          onClear: () => {
            preservedSpans.delete('timelineSpan');
            this.workspace.timelineSpan = undefined;
            renderContextualSpanControls();
          }
        });
      }
    };
    renderContextualSpanControls();

    // Default date
    createDateAnchorSetting(section, {
      label: t('modals.workspace.fields.defaultDate.label'),
      description: t('modals.workspace.fields.defaultDate.description'),
      placeholder: t('modals.workspace.fields.defaultDate.placeholder') || 'Today',
      resetTooltip: t('modals.workspace.fields.defaultDate.resetTooltip') || 'Reset to Today',
      value: this.workspace.defaultDate,
      onChange: value => {
        this.workspace.defaultDate = value;
      }
    });
  }

  private renderCalendarFilterSection(containerEl: HTMLElement) {
    const section = containerEl.createDiv({ cls: 'ofc-workspace-modal-section' });
    section.createEl('h3', { text: t('modals.workspace.sections.calendarFilters') });

    // Get available calendars
    const calendars = PluginState.getProviderRegistry().getAllSources();

    if (calendars.length === 0) {
      section.createEl('p', {
        text: t('modals.workspace.fields.visibleCalendars.noCalendars')
      });
      return;
    }

    // Visible calendars
    new Setting(section)
      .setName(t('modals.workspace.fields.visibleCalendars.label'))
      .setDesc(
        createDescWithDocs(t('modals.workspace.fields.visibleCalendars.description'), [
          {
            text: t('global.docs.workspacesGuide'),
            path: 'user/settings/workspaces/#workspace-configuration-overrides'
          }
        ])
      )
      .setClass('ofc-workspace-calendar-filter');

    this.visibleCalendarsContainer = section.createDiv({
      cls: 'ofc-workspace-calendar-checkboxes'
    });
    this.renderCalendarCheckboxes(this.visibleCalendarsContainer, calendars);

    // Default calendar for new events, overriding the global setting.
    new Setting(section)
      .setName(t('modals.workspace.fields.defaultCalendar.label'))
      .setDesc(
        createDescWithDocs(t('modals.workspace.fields.defaultCalendar.description'), [
          {
            text: t('global.docs.workspacesGuide'),
            path: 'user/views/workspaces/#workspace-default-calendar'
          }
        ])
      )
      .addDropdown(dropdown => {
        dropdown.addOption('', t('modals.workspace.fields.defaultCalendar.options.useDefault'));
        listWritableCalendars().forEach(calendar => {
          dropdown.addOption(calendar.id, calendar.name || calendar.id);
        });

        dropdown.setValue(this.workspace.defaultCalendarId ?? '');
        dropdown.onChange(value => {
          this.workspace.defaultCalendarId = value === '' ? undefined : value;
        });
      });
  }

  private renderCalendarCheckboxes(container: HTMLElement, calendars: CalendarInfo[]) {
    const selectedIds = new Set((this.workspace.visibleCalendars || []).map(String));

    calendars.forEach(calendar => {
      const checkboxContainer = container.createDiv({ cls: 'ofc-workspace-checkbox-item' });
      const displayName = formatCalendarSourceLabel(calendar);

      new Setting(checkboxContainer).setName(displayName).addToggle(toggle => {
        const settingsId = String(calendar.id);
        toggle.setValue(selectedIds.has(settingsId));

        toggle.onChange(checked => {
          const currentSelected = new Set((this.workspace.visibleCalendars || []).map(String));
          if (checked) {
            currentSelected.add(settingsId);
          } else {
            currentSelected.delete(settingsId);
          }
          const newList = Array.from(currentSelected);
          this.workspace.visibleCalendars = newList.length > 0 ? newList : undefined;
        });
      });
    });
  }

  private renderCategoryFilterSection(containerEl: HTMLElement) {
    const section = containerEl.createDiv({ cls: 'ofc-workspace-modal-section' });
    section.createEl('h3', { text: t('modals.workspace.sections.categoryFilters') });

    if (!PluginState.getSettings().enableAdvancedCategorization) {
      section.createEl('p', {
        text: t('modals.workspace.fields.categories.requiresAdvanced')
      });
      return;
    }

    // Ensure there is always a category filter object; empty selection means show all
    if (!this.workspace.categoryFilter) {
      this.workspace.categoryFilter = { mode: 'show-only', categories: [] };
    }

    // Category filter mode
    new Setting(section)
      .setName(t('modals.workspace.fields.categoryFilterMode.label'))
      .setDesc(t('modals.workspace.fields.categoryFilterMode.description'))
      .addDropdown(dropdown => {
        dropdown.addOption(
          'show-only',
          t('modals.workspace.fields.categoryFilterMode.options.showOnly')
        );
        dropdown.addOption('hide', t('modals.workspace.fields.categoryFilterMode.options.hide'));

        dropdown.setValue(this.workspace.categoryFilter?.mode ?? 'show-only');
        dropdown.onChange(value => {
          // Mode is always defined now; empty categories means show-all implicitly
          this.workspace.categoryFilter = this.workspace.categoryFilter || {
            mode: 'show-only',
            categories: []
          };
          this.workspace.categoryFilter.mode = value as 'show-only' | 'hide';
          this.renderCategoryCheckboxes();
        });
      });

    // Hint for selection semantics
    new Setting(section)
      .setName(t('modals.workspace.fields.categories.label'))
      .setDesc(t('modals.workspace.fields.categories.description'));

    this.categoryFilterContainer = section.createDiv({
      cls: 'ofc-workspace-category-checkboxes'
    });
    this.renderCategoryCheckboxes();
  }

  private renderCategoryCheckboxes() {
    this.categoryFilterContainer.empty();
    // Ensure filter object exists so checkboxes always render
    if (!this.workspace.categoryFilter) {
      this.workspace.categoryFilter = { mode: 'show-only', categories: [] };
    }

    const categories = PluginState.getSettings().categorySettings;
    if (categories.length === 0) {
      this.categoryFilterContainer.createEl('p', {
        text: t('modals.workspace.fields.categories.noCategories')
      });
      return;
    }

    categories.forEach(category => {
      const checkboxContainer = this.categoryFilterContainer.createDiv({
        cls: 'ofc-workspace-checkbox-item'
      });

      new Setting(checkboxContainer).setName(category.name).addToggle(toggle => {
        toggle.setValue((this.workspace.categoryFilter?.categories || []).includes(category.name));
        toggle.onChange(checked => {
          if (!this.workspace.categoryFilter) return;

          const current = this.workspace.categoryFilter.categories || [];
          if (checked) {
            if (!current.includes(category.name)) {
              this.workspace.categoryFilter.categories = [...current, category.name];
            }
          } else {
            this.workspace.categoryFilter.categories = current.filter(
              name => name !== category.name
            );
          }
        });
      });
    });
  }

  private renderTitleFilterSection(containerEl: HTMLElement) {
    const section = containerEl.createDiv({ cls: 'ofc-workspace-modal-section' });
    section.createEl('h3', { text: t('modals.workspace.sections.titleFilters') });

    let selectedMode: 'hide' | 'show-only' = this.workspace.titleFilter?.mode ?? 'hide';
    const currentPatterns = this.workspace.titleFilter?.patterns ?? [];

    new Setting(section)
      .setName(t('modals.workspace.fields.titleFilterMode.label'))
      .setDesc(t('modals.workspace.fields.titleFilterMode.description'))
      .addDropdown(dropdown => {
        dropdown.addOption('hide', t('modals.workspace.fields.titleFilterMode.options.hide'));
        dropdown.addOption(
          'show-only',
          t('modals.workspace.fields.titleFilterMode.options.showOnly')
        );
        dropdown.setValue(selectedMode);
        dropdown.onChange(value => {
          selectedMode = value === 'show-only' ? 'show-only' : 'hide';
          this.workspace.titleFilter = {
            mode: selectedMode,
            patterns: this.workspace.titleFilter?.patterns ?? []
          };
        });
      });

    const patternsSetting = new Setting(section)
      .setName(t('modals.workspace.fields.titlePatterns.label'))
      .setDesc(t('modals.workspace.fields.titlePatterns.description'));

    const handlePatternsChange = (value: string) => {
      const parsed = parseTitlePatternLines(value);
      this.workspace.titleFilter =
        parsed.length > 0 ? { mode: selectedMode, patterns: parsed } : undefined;
    };

    if (typeof patternsSetting.addTextArea === 'function') {
      patternsSetting.addTextArea(text => {
        text
          .setPlaceholder(t('modals.workspace.fields.titlePatterns.placeholder'))
          .setValue(currentPatterns.join('\n'))
          .onChange(handlePatternsChange);
        text.inputEl.rows = 3;
        text.inputEl.cols = 40;
        text.inputEl.addClass('u-w-full');
      });
    } else if (patternsSetting.controlEl) {
      const textarea = patternsSetting.controlEl.createEl('textarea', {
        cls: 'u-w-full',
        attr: {
          rows: '3',
          placeholder: t('modals.workspace.fields.titlePatterns.placeholder')
        }
      });
      textarea.value = currentPatterns.join('\n');
      textarea.addEventListener('input', () => handlePatternsChange(textarea.value));
    }
  }

  private renderAdvancedBasesSection(containerEl: HTMLElement) {
    const section = containerEl.createDiv({ cls: 'ofc-workspace-modal-section' });
    section.createEl('h3', { text: t('modals.workspace.sections.advancedBases') });

    new Setting(section)
      .setName(t('modals.workspace.fields.basisQueryPath.label'))
      .setDesc(
        createDescWithDocs(t('modals.workspace.fields.basisQueryPath.description'), [
          {
            text: t('global.docs.workspacesGuide'),
            path: 'user/views/workspaces/#advanced-bases-filtering'
          }
        ])
      )
      .addText(text => {
        text
          .setPlaceholder(t('modals.workspace.baseFilePlaceholder'))
          .setValue(this.workspace.basisQueryPath || '')
          .onChange(value => {
            this.workspace.basisQueryPath = value.trim() || undefined;
          });
      });
  }

  private renderAppearanceSection(containerEl: HTMLElement) {
    const section = containerEl.createDiv({ cls: 'ofc-workspace-modal-section' });
    section.createEl('h3', { text: t('modals.workspace.sections.appearanceOverrides') });

    // Business hours override
    new Setting(section)
      .setName(t('modals.workspace.fields.overrideBusinessHours.label'))
      .setDesc(t('modals.workspace.fields.overrideBusinessHours.description'))
      .addToggle(toggle => {
        this.businessHoursToggle = toggle;
        const hasOverride = !!this.workspace.businessHours;
        toggle.setValue(hasOverride);
        toggle.onChange(value => {
          if (value) {
            // Initialize with default business hours if enabling
            this.workspace.businessHours = {
              enabled: true,
              daysOfWeek: [1, 2, 3, 4, 5], // Monday to Friday
              startTime: '09:00',
              endTime: '17:00'
            };
          } else {
            this.workspace.businessHours = undefined;
          }
          this.renderBusinessHoursDetails();
        });
      });

    this.businessHoursContainer = section.createDiv({
      cls: 'ofc-workspace-business-hours-details'
    });
    this.renderBusinessHoursDetails();

    // Timeline expanded
    if (PluginState.getSettings().enableAdvancedCategorization) {
      new Setting(section)
        .setName(t('modals.workspace.fields.timelineCategories.label'))
        .setDesc(
          createDescWithDocs(t('modals.workspace.fields.timelineCategories.description'), [
            {
              text: t('global.docs.timelineView'),
              path: 'user/views/timeline_view/#how-to-use-timeline-view'
            }
          ])
        )
        .addDropdown(dropdown => {
          dropdown.addOption(
            '',
            t('modals.workspace.fields.timelineCategories.options.useDefault')
          );
          dropdown.addOption(
            'true',
            t('modals.workspace.fields.timelineCategories.options.expanded')
          );
          dropdown.addOption(
            'false',
            t('modals.workspace.fields.timelineCategories.options.collapsed')
          );

          const currentValue = this.workspace.timelineExpanded;
          dropdown.setValue(currentValue === undefined ? '' : currentValue.toString());
          dropdown.onChange(value => {
            this.workspace.timelineExpanded = value === '' ? undefined : value === 'true';
          });
        });
    }

    // Add separator
    section.createEl('hr', { cls: 'ofc-workspace-modal-separator' });
    section.createEl('h4', { text: t('modals.workspace.sections.viewClipping') });

    const addSlotBoundSetting = (
      field: 'slotMinTime' | 'slotMaxTime',
      labelKey: string,
      descKey: string,
      placeholderKey: string
    ) => {
      new Setting(section)
        .setName(t(labelKey))
        .setDesc(t(descKey))
        .addText(text => {
          text
            .setPlaceholder(t(placeholderKey))
            .setValue(this.workspace[field] || '')
            .onChange(value => {
              const trimmed = value.trim();
              this.workspace[field] = trimmed || undefined;
            });
        });
    };

    addSlotBoundSetting(
      'slotMinTime',
      'modals.workspace.fields.slotMinTime.label',
      'modals.workspace.fields.slotMinTime.description',
      'modals.workspace.fields.slotMinTime.placeholder'
    );

    addSlotBoundSetting(
      'slotMaxTime',
      'modals.workspace.fields.slotMaxTime.label',
      'modals.workspace.fields.slotMaxTime.description',
      'modals.workspace.fields.slotMaxTime.placeholder'
    );

    // All-day row display mode (week/day time-grid views)
    new Setting(section)
      .setName(t('settings.appearance.viewTimeRange.allDaySlot.label'))
      .setDesc(t('settings.appearance.viewTimeRange.allDaySlot.description'))
      .addDropdown(dropdown => {
        dropdown.addOption('', t('modals.workspace.fields.slotMinTime.placeholder'));
        dropdown.addOption(
          'capped',
          t('settings.appearance.viewTimeRange.allDaySlot.options.capped')
        );
        dropdown.addOption('full', t('settings.appearance.viewTimeRange.allDaySlot.options.full'));
        dropdown.addOption(
          'hidden',
          t('settings.appearance.viewTimeRange.allDaySlot.options.hidden')
        );

        const currentValue =
          this.workspace.allDaySlotMode === undefined && this.workspace.allDaySlot === undefined
            ? ''
            : resolveAllDaySlotState(this.workspace.allDaySlot, this.workspace.allDaySlotMode).mode;
        dropdown.setValue(currentValue);
        dropdown.onChange(value => {
          if (value === '') {
            this.workspace.allDaySlotMode = undefined;
            this.workspace.allDaySlot = undefined;
          } else {
            const mode = value === 'full' || value === 'hidden' ? value : 'capped';
            this.workspace.allDaySlotMode = mode;
            this.workspace.allDaySlot = mode !== 'hidden';
          }
        });
      });

    // Weekend visibility
    new Setting(section)
      .setName(t('modals.workspace.fields.weekendDisplay.label'))
      .setDesc(t('modals.workspace.fields.weekendDisplay.description'))
      .addDropdown(dropdown => {
        dropdown.addOption('', t('modals.workspace.fields.slotMinTime.placeholder'));
        dropdown.addOption('true', t('modals.workspace.fields.weekendDisplay.options.show'));
        dropdown.addOption('false', t('modals.workspace.fields.weekendDisplay.options.hide'));

        const currentValue = this.workspace.weekends;
        dropdown.setValue(currentValue === undefined ? '' : currentValue.toString());
        dropdown.onChange(value => {
          this.workspace.weekends = value === '' ? undefined : value === 'true';
        });
      });

    // Hidden days
    new Setting(section)
      .setName(t('modals.workspace.fields.hiddenDays.label'))
      .setDesc(t('modals.workspace.fields.hiddenDays.description'))
      .addDropdown(dropdown => {
        dropdown.addOption('', t('modals.workspace.fields.slotMinTime.placeholder'));
        dropdown.addOption('[]', t('modals.workspace.fields.hiddenDays.options.showAll'));
        dropdown.addOption('[0,6]', t('modals.workspace.fields.hiddenDays.options.hideWeekends'));
        dropdown.addOption('[0]', t('modals.workspace.fields.hiddenDays.options.hideSunday'));
        dropdown.addOption('[6]', t('modals.workspace.fields.hiddenDays.options.hideSaturday'));
        dropdown.addOption('[1]', t('modals.workspace.fields.hiddenDays.options.hideMonday'));
        dropdown.addOption('[5]', t('modals.workspace.fields.hiddenDays.options.hideFriday'));

        const currentValue = this.workspace.hiddenDays;
        const dropdownValue = currentValue === undefined ? '' : JSON.stringify(currentValue);
        dropdown.setValue(dropdownValue);
        dropdown.onChange(value => {
          if (value === '') {
            this.workspace.hiddenDays = undefined;
          } else {
            try {
              this.workspace.hiddenDays = JSON.parse(value) as number[];
            } catch {
              // Invalid JSON, keep current value
            }
          }
        });
      });

    // Max events per day (for month view)
    new Setting(section)
      .setName(t('modals.workspace.fields.dayMaxEvents.label'))
      .setDesc(t('modals.workspace.fields.dayMaxEvents.description'))
      .addDropdown(dropdown => {
        dropdown.addOption('', t('modals.workspace.fields.slotMinTime.placeholder'));
        dropdown.addOption('false', t('modals.workspace.fields.dayMaxEvents.options.useDefault'));
        dropdown.addOption('true', t('modals.workspace.fields.dayMaxEvents.options.noLimit'));
        dropdown.addOption('1', t('modals.workspace.fields.dayMaxEvents.options.one'));
        dropdown.addOption('2', t('modals.workspace.fields.dayMaxEvents.options.two'));
        dropdown.addOption('3', t('modals.workspace.fields.dayMaxEvents.options.three'));
        dropdown.addOption('4', t('modals.workspace.fields.dayMaxEvents.options.four'));
        dropdown.addOption('5', t('modals.workspace.fields.dayMaxEvents.options.five'));
        dropdown.addOption('10', t('modals.workspace.fields.dayMaxEvents.options.ten'));

        const currentValue = this.workspace.dayMaxEvents;
        const dropdownValue = currentValue === undefined ? '' : currentValue.toString();
        dropdown.setValue(dropdownValue);
        dropdown.onChange(value => {
          if (value === '') {
            this.workspace.dayMaxEvents = undefined;
          } else if (value === 'true') {
            this.workspace.dayMaxEvents = true;
          } else if (value === 'false') {
            this.workspace.dayMaxEvents = false;
          } else {
            this.workspace.dayMaxEvents = parseInt(value);
          }
        });
      });

    const resolveEffectiveSlotForWorkspace = (): string =>
      this.workspace.slotDuration ||
      PluginState.getSettings().slotDuration ||
      DEFAULT_SLOT_DURATION;

    let wsLabelDropdownRef: DropdownComponent | null = null;
    let wsSnapDropdownRef: DropdownComponent | null = null;

    const toWsSentinel = (val: string | undefined): string =>
      val === undefined ? '' : val === '' ? 'auto' : val;

    const rebuildWsLabelOptions = (slotDuration: string, currentValue: string | undefined) => {
      const next = populateSlotDependentDropdown(wsLabelDropdownRef, {
        compatibleDurations: getCompatibleSlotLabelIntervals(slotDuration),
        baseOptions: [
          ['', t('modals.workspace.fields.slotMinTime.placeholder')],
          ['auto', t('settings.appearance.viewTimeRange.slotLabelInterval.auto')]
        ],
        selectedValue: toWsSentinel(currentValue),
        fallbackValue: ''
      });
      if (next === '' && currentValue !== undefined) {
        this.workspace.slotLabelInterval = undefined;
      }
    };

    const rebuildWsSnapOptions = (slotDuration: string, currentValue: string | undefined) => {
      const next = populateSlotDependentDropdown(wsSnapDropdownRef, {
        compatibleDurations: getCompatibleSnapDurations(slotDuration),
        baseOptions: [
          ['', t('modals.workspace.fields.slotMinTime.placeholder')],
          ['auto', t('settings.appearance.viewTimeRange.snapDuration.matchSlot')]
        ],
        selectedValue: toWsSentinel(currentValue),
        fallbackValue: ''
      });
      if (next === '' && currentValue !== undefined) {
        this.workspace.snapDuration = undefined;
      }
    };

    new Setting(section)
      .setName(t('settings.appearance.viewTimeRange.slotDuration.label'))
      .setDesc(t('settings.appearance.viewTimeRange.slotDuration.description'))
      .addDropdown(dropdown => {
        dropdown.addOption('', t('modals.workspace.fields.slotMinTime.placeholder'));
        const presetValues = new Set<string>(['']);
        for (const mins of SLOT_DURATION_MINUTES_PRESETS) {
          const value = formatMinutesAsDuration(mins);
          presetValues.add(value);
          dropdown.addOption(value, formatSlotDurationLabel(value));
        }
        const normalizedWsSlot = normalizeDurationOption(this.workspace.slotDuration) ?? '';
        if (normalizedWsSlot && !presetValues.has(normalizedWsSlot)) {
          dropdown.addOption(normalizedWsSlot, formatSlotDurationLabel(normalizedWsSlot));
        }
        dropdown.setValue(normalizedWsSlot);
        dropdown.onChange(value => {
          this.workspace.slotDuration = value === '' ? undefined : value;
          const effSlot = resolveEffectiveSlotForWorkspace();
          rebuildWsLabelOptions(effSlot, this.workspace.slotLabelInterval);
          rebuildWsSnapOptions(effSlot, this.workspace.snapDuration);
        });
      });

    new Setting(section)
      .setName(t('settings.appearance.viewTimeRange.slotLabelInterval.label'))
      .setDesc(t('settings.appearance.viewTimeRange.slotLabelInterval.description'))
      .addDropdown(dropdown => {
        wsLabelDropdownRef = dropdown;
        rebuildWsLabelOptions(resolveEffectiveSlotForWorkspace(), this.workspace.slotLabelInterval);
        dropdown.onChange(value => {
          if (value === '') {
            this.workspace.slotLabelInterval = undefined;
          } else if (value === 'auto') {
            this.workspace.slotLabelInterval = '';
          } else {
            this.workspace.slotLabelInterval = value;
          }
        });
      });

    new Setting(section)
      .setName(t('settings.appearance.viewTimeRange.snapDuration.label'))
      .setDesc(t('settings.appearance.viewTimeRange.snapDuration.description'))
      .addDropdown(dropdown => {
        wsSnapDropdownRef = dropdown;
        rebuildWsSnapOptions(resolveEffectiveSlotForWorkspace(), this.workspace.snapDuration);
        dropdown.onChange(value => {
          if (value === '') {
            this.workspace.snapDuration = undefined;
          } else if (value === 'auto') {
            this.workspace.snapDuration = '';
          } else {
            this.workspace.snapDuration = value;
          }
        });
      });

    new Setting(section)
      .setName(t('settings.appearance.weekNumbers.label'))
      .setDesc(t('settings.appearance.weekNumbers.description'))
      .addDropdown(dropdown => {
        dropdown.addOption('', t('modals.workspace.fields.slotMinTime.placeholder'));
        dropdown.addOption('true', t('modals.workspace.fields.weekendDisplay.options.show'));
        dropdown.addOption('false', t('modals.workspace.fields.weekendDisplay.options.hide'));
        dropdown.setValue(
          this.workspace.weekNumbers === undefined ? '' : this.workspace.weekNumbers.toString()
        );
        dropdown.onChange(value => {
          this.workspace.weekNumbers = value === '' ? undefined : value === 'true';
        });
      });

    new Setting(section)
      .setName(t('settings.appearance.dimEndedEvents.label'))
      .setDesc(t('settings.appearance.dimEndedEvents.description'))
      .addDropdown(dropdown => {
        dropdown.addOption('', t('modals.workspace.fields.slotMinTime.placeholder'));
        dropdown.addOption('true', t('settings.common.on'));
        dropdown.addOption('false', t('settings.common.off'));
        dropdown.setValue(
          this.workspace.dimEndedEvents === undefined
            ? ''
            : this.workspace.dimEndedEvents.toString()
        );
        dropdown.onChange(value => {
          this.workspace.dimEndedEvents = value === '' ? undefined : value === 'true';
        });
      });
  }

  private renderBusinessHoursDetails() {
    this.businessHoursContainer.empty();

    if (!this.workspace.businessHours) return;

    // Enabled toggle
    new Setting(this.businessHoursContainer)
      .setName(t('modals.workspace.fields.enableBusinessHours.label'))
      .setDesc(t('modals.workspace.fields.enableBusinessHours.description'))
      .addToggle(toggle => {
        toggle.setValue(this.workspace.businessHours?.enabled || false);
        toggle.onChange(value => {
          if (this.workspace.businessHours) {
            this.workspace.businessHours.enabled = value;
            this.renderBusinessHoursDetails(); // Re-render to show/hide dependent settings
          }
        });
      })
      .settingEl.addClass('ofc-indented-setting');

    if (this.workspace.businessHours.enabled) {
      // Business days
      new Setting(this.businessHoursContainer)
        .setName(t('modals.workspace.fields.businessDays.label'))
        .setDesc(t('modals.workspace.fields.businessDays.description'))
        .addDropdown(dropdown => {
          dropdown
            .addOption('1,2,3,4,5', t('settings.appearance.businessHours.options.mondayFriday'))
            .addOption('0,1,2,3,4,5,6', t('settings.appearance.businessHours.options.everyDay'))
            .addOption('1,2,3,4', t('settings.appearance.businessHours.options.mondayThursday'))
            .addOption('2,3,4,5,6', t('settings.appearance.businessHours.options.tuesdaySaturday'));

          const currentDays = this.workspace.businessHours?.daysOfWeek.join(',') || '1,2,3,4,5';
          dropdown.setValue(currentDays);
          dropdown.onChange(value => {
            if (this.workspace.businessHours) {
              this.workspace.businessHours.daysOfWeek = value.split(',').map(Number);
            }
          });
        })
        .settingEl.addClass('ofc-indented-setting');

      // Start time
      new Setting(this.businessHoursContainer)
        .setName(t('modals.workspace.fields.businessHoursStart.label'))
        .setDesc(t('modals.workspace.fields.businessHoursStart.description'))
        .addText(text => {
          text.setValue(this.workspace.businessHours?.startTime || '09:00');
          text.onChange(value => {
            if (this.workspace.businessHours) {
              this.workspace.businessHours.startTime = value.trim();
            }
          });
        })
        .settingEl.addClass('ofc-indented-setting');

      // End time
      new Setting(this.businessHoursContainer)
        .setName(t('modals.workspace.fields.businessHoursEnd.label'))
        .setDesc(t('modals.workspace.fields.businessHoursEnd.description'))
        .addText(text => {
          text.setValue(this.workspace.businessHours?.endTime || '17:00');
          text.onChange(value => {
            if (this.workspace.businessHours) {
              this.workspace.businessHours.endTime = value.trim();
            }
          });
        })
        .settingEl.addClass('ofc-indented-setting');
    }
  }

  private renderButtons(containerEl: HTMLElement) {
    const buttonContainer = containerEl.createDiv({ cls: 'ofc-workspace-modal-buttons' });

    // Cancel button
    buttonContainer.createEl('button', { text: t('modals.workspace.buttons.cancel') }, button => {
      button.addEventListener('click', () => {
        this.close();
      });
    });

    // Save button
    buttonContainer.createEl(
      'button',
      {
        text: this.isNew
          ? t('modals.workspace.buttons.create')
          : t('modals.workspace.buttons.save'),
        cls: 'mod-cta'
      },
      button => {
        button.addEventListener('click', () => {
          if (this.validateWorkspace()) {
            this.finalizeViewSpansBeforeSave();
            // Prune ghost category/calendar references that no longer exist
            const liveSettings = PluginState.getSettings();
            if (this.workspace.visibleCalendars && this.workspace.visibleCalendars.length > 0) {
              const validSourceIds = new Set(liveSettings.calendarSources.map(s => s.id));
              const filteredCals = this.workspace.visibleCalendars.filter(id =>
                validSourceIds.has(id)
              );
              this.workspace.visibleCalendars = filteredCals.length > 0 ? filteredCals : undefined;
            }
            if (this.workspace.categoryFilter) {
              const validCategories = new Set(liveSettings.categorySettings.map(c => c.name));
              const deduped = Array.from(
                new Set(
                  (this.workspace.categoryFilter.categories || []).filter(
                    name => validCategories.size === 0 || validCategories.has(name)
                  )
                )
              );
              if (deduped.length === 0 && !this.hadInitialCategoryFilter) {
                this.workspace.categoryFilter = undefined;
              } else {
                this.workspace.categoryFilter.categories = deduped;
              }
            }
            if (this.workspace.titleFilter && this.workspace.titleFilter.patterns.length === 0) {
              this.workspace.titleFilter = undefined;
            }

            void (async () => {
              try {
                await this.onSave(this.workspace);
                this.close();
              } catch (err) {
                showNotice(
                  err instanceof SettingsValidationError ? err.message : String(err),
                  5000
                );
              }
            })();
          }
        });
      }
    );
  }

  private validateWorkspace(): boolean {
    if (!this.workspace.name || this.workspace.name.trim() === '') {
      // Focus the name input if it's empty
      this.nameInput.inputEl.focus();
      return false;
    }

    try {
      const { normalizedMin, normalizedMax } = validateSlotTimeBounds(
        this.workspace.slotMinTime,
        this.workspace.slotMaxTime,
        `Workspace "${this.workspace.name}"`
      );
      if (normalizedMin !== undefined) {
        this.workspace.slotMinTime = normalizedMin;
      }
      if (normalizedMax !== undefined) {
        this.workspace.slotMaxTime = normalizedMax;
      }
      if (this.workspace.businessHours) {
        const { normalizedStart, normalizedEnd } = validateBusinessHoursBounds(
          this.workspace.businessHours.startTime,
          this.workspace.businessHours.endTime,
          `Workspace "${this.workspace.name}" businessHours`
        );
        this.workspace.businessHours.startTime = normalizedStart;
        this.workspace.businessHours.endTime = normalizedEnd;
      }
      validateVisibleWeekdays(
        this.workspace.weekends,
        this.workspace.hiddenDays,
        `Workspace "${this.workspace.name}"`
      );
    } catch (err) {
      showNotice(err instanceof SettingsValidationError ? err.message : String(err), 5000);
      return false;
    }

    // Ensure we have a valid ID
    if (!this.workspace.id) {
      this.workspace.id = generateWorkspaceId();
    }

    return true;
  }
}
