import { MarkdownView, TFile, setIcon } from 'obsidian';
import { ISidebarModule, SidebarContext } from '../types';
import { PluginState } from '../../../core/PluginState';
import { getEffectiveLocaleTag, t } from '../../i18n/i18n';
import { CollapsibleSection } from '../components/CollapsibleSection';
import { SidebarStateStore } from '../SidebarStateStore';
import {
  fetchWeatherForecast,
  formatTemp,
  HourlyForecast,
  WeatherInfo
} from '../../weather/Weather';
import {
  expandStoredEventsInRange,
  getDayEndExclusive,
  getDayStart,
  getWeekBounds,
  SidebarAgendaItem
} from '../agendaEvents';
import { toLocalIsoDate, toggleTaskCompletionById } from '../../../utils/taskToggle';
import { showNotice } from '../../../utils/showNotice';
import { selectDefaultCalendar } from '../../../utils/writableCalendars';
import type { TasksPluginProvider } from '../../../providers/tasks/TasksPluginProvider';
import type { RecurringInstanceStateProvider } from '../../../providers/Provider';

type AgendaScope = 'day' | 'week';

export class UpNextWeatherModule implements ISidebarModule {
  public readonly id = 'up-next';
  public readonly title = t('sidebar.agenda.title');
  public readonly icon = 'clock';
  public readonly defaultCollapsed = false;

  private context!: SidebarContext;
  private section!: CollapsibleSection;
  private store!: SidebarStateStore;
  private headerScopeDayBtn!: HTMLButtonElement;
  private headerScopeWeekBtn!: HTMLButtonElement;
  private quickAddWrapperEl!: HTMLElement;
  private listEl!: HTMLElement;
  private weatherData: Record<string, WeatherInfo> | null = null;
  private isFetchingWeather = false;

  private selectedDate: Date = new Date();
  private scope: AgendaScope = 'day';
  private showQuickAdd = false;
  private quickAddTitle = '';
  private quickAddDate = '';
  private quickAddTime = '';
  private quickAddNotePath = '';
  private isSubmittingQuickAdd = false;
  private recurringStateMap = new Map<string, boolean>();

  constructor(store: SidebarStateStore) {
    this.store = store;
  }

  public mount(containerEl: HTMLElement, context: SidebarContext): void {
    this.context = context;
    const initialDate = context.getSelectedDate
      ? context.getSelectedDate()
      : context.getActiveDate
        ? context.getActiveDate()
        : new Date();
    this.selectedDate = getDayStart(initialDate);
    this.quickAddDate = toLocalIsoDate(this.selectedDate);
    this.quickAddNotePath = this.resolveInitialNotePath();

    this.section = new CollapsibleSection(containerEl, {
      id: this.id,
      title: t('sidebar.agenda.title'),
      icon: this.icon,
      store: this.store,
      defaultCollapsed: this.defaultCollapsed
    });

    this.renderHeaderActions(this.section.getActionsEl());

    const bodyEl = this.section.getBodyEl();
    this.quickAddWrapperEl = bodyEl.createDiv({ cls: 'ofc-agenda-quick-add-host is-hidden' });
    this.listEl = bodyEl.createDiv({ cls: 'ofc-upnext-list' });

    void this.refreshData();
  }

  public renderHeaderActions(actionsEl: HTMLElement): void {
    const scopeGroup = actionsEl.createDiv({ cls: 'ofc-agenda-scope-switch' });

    this.headerScopeDayBtn = scopeGroup.createEl('button', {
      cls: 'ofc-agenda-scope-btn is-active',
      text: t('sidebar.agenda.scopeDay'),
      attr: {
        type: 'button',
        title: t('sidebar.agenda.scopeDayTitle')
      }
    });
    this.headerScopeDayBtn.addEventListener('click', (e: MouseEvent) => {
      e.stopPropagation();
      this.setScope('day');
    });

    this.headerScopeWeekBtn = scopeGroup.createEl('button', {
      cls: 'ofc-agenda-scope-btn',
      text: t('sidebar.agenda.scopeWeek'),
      attr: {
        type: 'button',
        title: t('sidebar.agenda.scopeWeekTitle')
      }
    });
    this.headerScopeWeekBtn.addEventListener('click', (e: MouseEvent) => {
      e.stopPropagation();
      this.setScope('week');
    });

    const addBtn = actionsEl.createEl('button', {
      cls: 'ofc-sidebar-icon-btn ofc-agenda-add-toggle-btn',
      attr: {
        type: 'button',
        'aria-label': t('sidebar.agenda.addTaskAriaLabel'),
        title: t('sidebar.agenda.addTaskTitle')
      }
    });
    setIcon(addBtn, 'plus');
    addBtn.addEventListener('click', (e: MouseEvent) => {
      e.stopPropagation();
      this.openQuickAddForDate(this.selectedDate, !this.showQuickAdd);
    });
  }

  private setScope(nextScope: AgendaScope): void {
    if (this.scope === nextScope) {
      return;
    }
    this.scope = nextScope;
    this.headerScopeDayBtn?.toggleClass('is-active', nextScope === 'day');
    this.headerScopeWeekBtn?.toggleClass('is-active', nextScope === 'week');
    void this.refreshData();
  }

  public onCacheUpdate(): void {
    void this.refreshData();
  }

  public onDateChange(date?: Date): void {
    if (date instanceof Date && !Number.isNaN(date.getTime())) {
      this.selectedDate = getDayStart(date);
      this.quickAddDate = toLocalIsoDate(this.selectedDate);
      if (this.showQuickAdd) {
        this.renderQuickAddForm();
      }
    }
    void this.refreshData();
  }

  private resolveInitialNotePath(): string {
    try {
      const settings = PluginState.getSettings();
      const configured = settings.tasksIntegration?.defaultTaskNotePath?.trim();
      if (configured) {
        return configured;
      }
      const lastUsed = settings.tasksIntegration?.lastTaskTargetNotePath?.trim();
      if (lastUsed) {
        return lastUsed;
      }
      const activePath = this.context.plugin?.app?.workspace?.getActiveFile?.()?.path;
      if (activePath && activePath.toLowerCase().endsWith('.md')) {
        return activePath;
      }
      const files = this.context.plugin?.app?.vault?.getMarkdownFiles?.() ?? [];
      const tasksFile = files.find(f => /(^|\/)(tasks?|задач)/i.test(f.path));
      if (tasksFile) {
        return tasksFile.path;
      }
      return files[0]?.path || '';
    } catch {
      return '';
    }
  }

  private getTasksProvider(): TasksPluginProvider | null {
    try {
      const providers = PluginState.getProviderRegistry().getActiveProviders();
      const found = providers.find(provider => provider.type === 'tasks');
      return (found as TasksPluginProvider | undefined) ?? null;
    } catch {
      return null;
    }
  }

  private openQuickAddForDate(date: Date, openState = true): void {
    this.showQuickAdd = openState;
    if (openState) {
      this.quickAddDate = toLocalIsoDate(date);
      if (!this.quickAddNotePath) {
        this.quickAddNotePath = this.resolveInitialNotePath();
      }
      if (this.section.getIsCollapsed()) {
        this.section.setCollapsed(false);
      }
    }
    this.renderQuickAddForm();
  }

  private renderQuickAddForm(): void {
    if (!this.quickAddWrapperEl) {
      return;
    }

    this.quickAddWrapperEl.empty();
    this.quickAddWrapperEl.toggleClass('is-hidden', !this.showQuickAdd);
    if (!this.showQuickAdd) {
      return;
    }

    const tasksProvider = this.getTasksProvider();
    const form = this.quickAddWrapperEl.createEl('form', { cls: 'ofc-agenda-quick-add-form' });

    const titleInput = form.createEl('input', {
      cls: 'ofc-agenda-quick-title-input',
      attr: {
        type: 'text',
        placeholder: t('sidebar.agenda.quickAddPlaceholder'),
        'aria-label': t('sidebar.agenda.quickAddPlaceholder')
      }
    });
    titleInput.value = this.quickAddTitle;
    titleInput.disabled = this.isSubmittingQuickAdd;
    titleInput.addEventListener('input', () => {
      this.quickAddTitle = titleInput.value;
    });

    const dateTimeRow = form.createDiv({ cls: 'ofc-agenda-quick-row' });
    const dateInput = dateTimeRow.createEl('input', {
      cls: 'ofc-agenda-quick-date-input',
      attr: {
        type: 'date',
        'aria-label': t('modals.editEvent.fields.date.label')
      }
    });
    dateInput.value = this.quickAddDate || toLocalIsoDate(this.selectedDate);
    dateInput.disabled = this.isSubmittingQuickAdd;
    dateInput.addEventListener('change', () => {
      this.quickAddDate = dateInput.value;
    });

    const timeInput = dateTimeRow.createEl('input', {
      cls: 'ofc-agenda-quick-time-input',
      attr: {
        type: 'time',
        'aria-label': t('modals.editEvent.fields.time.label')
      }
    });
    timeInput.value = this.quickAddTime;
    timeInput.disabled = this.isSubmittingQuickAdd;
    timeInput.addEventListener('change', () => {
      this.quickAddTime = timeInput.value;
    });

    if (tasksProvider) {
      const datalistId = 'ofc-agenda-quick-note-list';
      const noteRow = form.createDiv({ cls: 'ofc-agenda-quick-note-row' });
      const noteInput = noteRow.createEl('input', {
        cls: 'ofc-agenda-quick-note-input',
        attr: {
          type: 'text',
          list: datalistId,
          placeholder: t('sidebar.agenda.notePlaceholder'),
          'aria-label': t('modals.editEvent.fields.taskNote.label')
        }
      });
      noteInput.value = this.quickAddNotePath;
      noteInput.disabled = this.isSubmittingQuickAdd;
      noteInput.addEventListener('input', () => {
        this.quickAddNotePath = noteInput.value;
      });

      const datalist = noteRow.createEl('datalist', { attr: { id: datalistId } });
      const mdFiles =
        this.context.plugin?.app?.vault
          ?.getMarkdownFiles?.()
          .map(file => file.path)
          .sort((a, b) => a.localeCompare(b)) ?? [];
      mdFiles.forEach(filePath => {
        datalist.createEl('option', { attr: { value: filePath } });
      });
    }

    const actionsRow = form.createDiv({ cls: 'ofc-agenda-quick-actions' });

    const submitBtn = actionsRow.createEl('button', {
      cls: 'mod-cta ofc-agenda-quick-submit',
      text: t('sidebar.agenda.addBtn'),
      attr: { type: 'submit' }
    });
    submitBtn.disabled = this.isSubmittingQuickAdd;

    if (this.context.onCreateTaskForDate) {
      const fullModalBtn = actionsRow.createEl('button', {
        cls: 'ofc-sidebar-action-btn ofc-agenda-quick-modal-btn',
        text: t('sidebar.agenda.moreOptionsBtn'),
        attr: {
          type: 'button',
          title: t('sidebar.agenda.openFullModal')
        }
      });
      fullModalBtn.addEventListener('click', () => {
        const targetDate = this.quickAddDate
          ? new Date(`${this.quickAddDate}T00:00:00`)
          : new Date(this.selectedDate);
        this.context.onCreateTaskForDate?.(targetDate);
      });
    }

    const cancelBtn = actionsRow.createEl('button', {
      cls: 'ofc-sidebar-icon-btn ofc-agenda-quick-cancel',
      attr: {
        type: 'button',
        'aria-label': t('modals.deleteRecurring.cancel'),
        title: t('modals.deleteRecurring.cancel')
      }
    });
    setIcon(cancelBtn, 'x');
    cancelBtn.addEventListener('click', () => {
      this.openQuickAddForDate(this.selectedDate, false);
    });

    form.addEventListener('submit', e => {
      e.preventDefault();
      void this.handleQuickAddSubmit();
    });

    window.requestAnimationFrame(() => {
      titleInput.focus();
    });
  }

  private async handleQuickAddSubmit(): Promise<void> {
    const title = this.quickAddTitle.trim();
    if (!title || this.isSubmittingQuickAdd) {
      return;
    }

    const dateStr = this.quickAddDate || toLocalIsoDate(this.selectedDate);
    const startTime = this.quickAddTime.trim() || null;
    const allDay = !startTime;

    this.isSubmittingQuickAdd = true;
    this.renderQuickAddForm();

    try {
      const tasksProvider = this.getTasksProvider();
      if (tasksProvider) {
        const notePath = this.quickAddNotePath.trim();
        if (!notePath) {
          showNotice(t('notices.tasks.configureNoteFirst'));
          return;
        }
        await tasksProvider.createTaskInNote({
          title,
          date: dateStr,
          startTime,
          endTime: null,
          allDay,
          targetNotePath: notePath,
          syncToCache: true
        });
      } else {
        const { id: defaultCalId } = selectDefaultCalendar();
        if (!defaultCalId) {
          showNotice(t('modals.editEvent.errors.createNoCalendars'));
          return;
        }
        await PluginState.getCache().addEvent(
          defaultCalId,
          allDay
            ? {
                type: 'single',
                title,
                date: dateStr,
                endDate: null,
                allDay: true,
                completed: false
              }
            : {
                type: 'single',
                title,
                date: dateStr,
                endDate: null,
                allDay: false,
                startTime,
                endTime: null,
                completed: false
              }
        );
      }

      this.quickAddTitle = '';
      this.quickAddTime = '';
      this.showQuickAdd = false;
      this.renderQuickAddForm();
      await this.refreshData();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      showNotice(t('modals.editEvent.errors.createError', { message }));
    } finally {
      this.isSubmittingQuickAdd = false;
      this.renderQuickAddForm();
    }
  }

  private async refreshData(): Promise<void> {
    if (!this.listEl) return;

    const items = this.getAgendaItems();
    this.section.setBadge(items.length > 0 ? String(items.length) : null);

    await this.hydrateRecurringTaskStates(items);
    await this.ensureWeatherData();
    this.renderItems(items);
  }

  private getAgendaItems(): SidebarAgendaItem[] {
    try {
      const cache = PluginState.getCache();
      if (!cache?.store) return [];

      const settings = PluginState.getSettings();
      if (this.scope === 'week') {
        const { start, endExclusive } = getWeekBounds(this.selectedDate, settings.firstDay ?? 1);
        return expandStoredEventsInRange(cache.store.getAllEvents(), start, endExclusive, settings);
      }

      const start = getDayStart(this.selectedDate);
      const endExclusive = getDayEndExclusive(this.selectedDate);
      return expandStoredEventsInRange(cache.store.getAllEvents(), start, endExclusive, settings);
    } catch {
      return [];
    }
  }

  private async hydrateRecurringTaskStates(items: SidebarAgendaItem[]): Promise<void> {
    this.recurringStateMap.clear();
    const recurringTasks = items.filter(
      item =>
        item.isTask &&
        (item.sourceEvent.type === 'recurring' ||
          item.sourceEvent.type === 'rrule' ||
          Boolean(item.sourceEvent.recurringEventId))
    );
    if (recurringTasks.length === 0) {
      return;
    }

    try {
      const registry = PluginState.getProviderRegistry();
      await Promise.all(
        recurringTasks.map(async item => {
          if (!item.calendarId) {
            return;
          }
          const provider = registry.getInstance(item.calendarId);
          if (
            provider &&
            'getRecurringInstanceState' in provider &&
            typeof provider.getRecurringInstanceState === 'function'
          ) {
            const isoDate = toLocalIsoDate(item.start);
            const state = await (
              provider as unknown as RecurringInstanceStateProvider
            ).getRecurringInstanceState(item.sourceEvent, isoDate);
            if (state) {
              this.recurringStateMap.set(`${item.id}::${isoDate}`, state.completed);
            }
          }
        })
      );
    } catch {
      // Ignore if registry is unavailable in unit tests
    }
  }

  private async ensureWeatherData(): Promise<void> {
    let settings;
    try {
      settings = PluginState.getSettings();
    } catch {
      return;
    }

    if (settings.weatherHide || !settings.weatherLatitude || !settings.weatherLongitude) {
      return;
    }

    if (this.isFetchingWeather) return;

    try {
      this.isFetchingWeather = true;
      const todayStr = toLocalIsoDate(new Date());
      const tomorrowStr = toLocalIsoDate(new Date(Date.now() + 24 * 60 * 60 * 1000));

      const data = await fetchWeatherForecast(
        settings.weatherLatitude,
        settings.weatherLongitude,
        todayStr,
        tomorrowStr
      );
      if (data) {
        this.weatherData = data;
      }
    } catch {
      // Weather failure is non-blocking
    } finally {
      this.isFetchingWeather = false;
    }
  }

  private shiftSelectedPeriod(delta: number): void {
    const stepDays = this.scope === 'week' ? delta * 7 : delta;
    const nextDate = new Date(
      this.selectedDate.getFullYear(),
      this.selectedDate.getMonth(),
      this.selectedDate.getDate() + stepDays
    );
    this.selectedDate = nextDate;
    this.context.onSelectDate?.(new Date(nextDate));
    this.context.gotoDate(nextDate);
  }

  private renderDateBanner(localeTag: string): void {
    const settings = PluginState.getSettings();
    const banner = this.listEl.createDiv({ cls: 'ofc-agenda-date-banner' });

    const prevBtn = banner.createEl('button', {
      cls: 'ofc-sidebar-icon-btn ofc-agenda-nav-btn',
      attr: {
        type: 'button',
        'aria-label': t('sidebar.agenda.prevPeriod')
      }
    });
    setIcon(prevBtn, 'chevron-left');
    prevBtn.addEventListener('click', () => this.shiftSelectedPeriod(-1));

    const labelEl = banner.createDiv({ cls: 'ofc-agenda-date-label' });
    if (this.scope === 'week') {
      const { start, days } = getWeekBounds(this.selectedDate, settings.firstDay ?? 1);
      const end = days[6];
      const startFmt = start.toLocaleDateString(localeTag, { day: 'numeric', month: 'short' });
      const endFmt = end.toLocaleDateString(localeTag, { day: 'numeric', month: 'short' });
      labelEl.setText(`${startFmt} - ${endFmt}`);
    } else {
      const formatted = this.selectedDate.toLocaleDateString(localeTag, {
        weekday: 'short',
        day: 'numeric',
        month: 'long'
      });
      labelEl.createSpan({ text: formatted });
      if (toLocalIsoDate(this.selectedDate) === toLocalIsoDate(new Date())) {
        labelEl.createSpan({
          cls: 'ofc-agenda-today-tag',
          text: t('sidebar.miniMonth.today')
        });
      }
    }

    const nextBtn = banner.createEl('button', {
      cls: 'ofc-sidebar-icon-btn ofc-agenda-nav-btn',
      attr: {
        type: 'button',
        'aria-label': t('sidebar.agenda.nextPeriod')
      }
    });
    setIcon(nextBtn, 'chevron-right');
    nextBtn.addEventListener('click', () => this.shiftSelectedPeriod(1));
  }

  private renderItems(items: SidebarAgendaItem[]): void {
    this.listEl.empty();

    const localeTag = getEffectiveLocaleTag();

    if (items.length === 0 && this.scope === 'day') {
      try {
        this.renderDateBanner(localeTag);
      } catch {
        // Ignore banner if PluginState isn't initialized (e.g. isolated unit test)
      }
      const emptyEl = this.listEl.createDiv({ cls: 'ofc-upnext-empty' });
      emptyEl.createSpan({ text: t('sidebar.agenda.emptyDay') });
      return;
    }

    const settings = PluginState.getSettings();
    this.renderDateBanner(localeTag);

    if (this.scope === 'week') {
      this.renderWeekGroupedItems(items, localeTag, settings.firstDay ?? 1);
      return;
    }

    items.forEach(item => {
      this.renderEventCard(this.listEl, item, localeTag);
    });
  }

  private renderWeekGroupedItems(
    items: SidebarAgendaItem[],
    localeTag: string,
    firstDay: number
  ): void {
    const { days } = getWeekBounds(this.selectedDate, firstDay);
    const todayIso = toLocalIsoDate(new Date());
    const selectedIso = toLocalIsoDate(this.selectedDate);

    const grouped = new Map<string, SidebarAgendaItem[]>();
    for (const day of days) {
      grouped.set(toLocalIsoDate(day), []);
    }

    for (const item of items) {
      if (item.allDay && item.end) {
        const cursor = getDayStart(item.start);
        while (cursor.getTime() < item.end.getTime()) {
          const iso = toLocalIsoDate(cursor);
          const bucket = grouped.get(iso);
          if (bucket) {
            bucket.push(item);
          }
          cursor.setDate(cursor.getDate() + 1);
        }
      } else {
        const iso = toLocalIsoDate(item.start);
        const bucket = grouped.get(iso);
        if (bucket) {
          bucket.push(item);
        }
      }
    }

    for (const day of days) {
      const dayIso = toLocalIsoDate(day);
      const dayItems = grouped.get(dayIso) ?? [];

      const dayGroup = this.listEl.createDiv({ cls: 'ofc-agenda-week-day-group' });
      const dayHeader = dayGroup.createDiv({
        cls: `ofc-agenda-week-day-header${dayIso === todayIso ? ' is-today' : ''}${dayIso === selectedIso ? ' is-selected' : ''}`
      });

      const dayTitle = dayHeader.createDiv({ cls: 'ofc-agenda-week-day-title' });
      dayTitle.createSpan({
        text: day.toLocaleDateString(localeTag, {
          weekday: 'short',
          day: 'numeric',
          month: 'short'
        })
      });
      if (dayItems.length > 0) {
        dayTitle.createSpan({
          cls: 'ofc-agenda-week-day-count',
          text: String(dayItems.length)
        });
      }

      const dayAddBtn = dayHeader.createEl('button', {
        cls: 'ofc-sidebar-icon-btn ofc-agenda-day-add-btn',
        attr: {
          type: 'button',
          'aria-label': t('sidebar.agenda.addTaskForDateAriaLabel'),
          title: t('sidebar.agenda.addTaskTitle')
        }
      });
      setIcon(dayAddBtn, 'plus');
      dayAddBtn.addEventListener('click', e => {
        e.stopPropagation();
        this.openQuickAddForDate(day, true);
      });

      dayHeader.addEventListener('click', () => {
        this.selectedDate = getDayStart(day);
        this.context.onSelectDate?.(new Date(day));
        this.context.gotoDate(day);
      });

      if (dayItems.length > 0) {
        const dayList = dayGroup.createDiv({ cls: 'ofc-agenda-week-day-items' });
        dayItems.forEach(item => this.renderEventCard(dayList, item, localeTag));
      }
    }
  }

  private renderEventCard(parentEl: HTMLElement, item: SidebarAgendaItem, localeTag: string): void {
    const now = new Date();
    const settings = PluginState.getSettings();
    const unit = settings.weatherUnit || 'C';
    const itemIso = toLocalIsoDate(item.start);
    const recurringDone = this.recurringStateMap.get(`${item.id}::${itemIso}`);
    let isCompleted = recurringDone !== undefined ? recurringDone : item.completed;

    const card = parentEl.createDiv({
      cls: `ofc-upnext-card${isCompleted ? ' is-completed' : ''}`
    });

    // Left accent color bar based on calendar
    const colorBar = card.createDiv({ cls: 'ofc-upnext-color-indicator' });
    if (item.calendarId) {
      const cal = settings.calendarSources.find(c => c.id === item.calendarId);
      if (cal && cal.color) {
        colorBar.style.backgroundColor = cal.color;
      }
    }

    if (item.isTask) {
      const checkboxWrap = card.createDiv({ cls: 'ofc-upnext-checkbox-wrap' });
      const checkbox = checkboxWrap.createEl('input', {
        cls: 'ofc-upnext-checkbox',
        attr: {
          type: 'checkbox',
          'aria-label': item.title
        }
      });
      checkbox.checked = isCompleted;
      checkbox.addEventListener('click', e => {
        e.stopPropagation();
      });
      checkbox.addEventListener('change', () => {
        const nextDone = checkbox.checked;
        isCompleted = nextDone;
        card.toggleClass('is-completed', nextDone);
        void toggleTaskCompletionById(item.id, nextDone, item.start).then(ok => {
          if (!ok) {
            isCompleted = !nextDone;
            checkbox.checked = !nextDone;
            card.toggleClass('is-completed', !nextDone);
          }
        });
      });
    }

    const contentBox = card.createDiv({ cls: 'ofc-upnext-content' });

    // Title & Status
    const topRow = contentBox.createDiv({ cls: 'ofc-upnext-top-row' });
    const titleEl = topRow.createSpan({ cls: 'ofc-upnext-title', text: item.title });
    titleEl.setAttribute('title', item.title);

    const pillRow = topRow.createDiv({ cls: 'ofc-upnext-top-actions' });

    if (item.locationPath) {
      const openNoteBtn = pillRow.createEl('button', {
        cls: 'ofc-sidebar-icon-btn ofc-upnext-open-note-btn',
        attr: {
          type: 'button',
          'aria-label': t('settings.taskBacklog.openNoteAriaLabel', { title: item.title }),
          title: item.locationPath
        }
      });
      setIcon(openNoteBtn, 'file-text');
      openNoteBtn.addEventListener('click', e => {
        e.stopPropagation();
        void this.openSourceNote(item.locationPath, item.lineNumber);
      });
    }

    // Relative timing pill
    const timePill = pillRow.createSpan({ cls: 'ofc-upnext-time-pill' });
    const diffMins = Math.round((item.start.getTime() - now.getTime()) / 60000);
    const isTodayCard = toLocalIsoDate(item.start) === toLocalIsoDate(now);
    let pillShowsStartOnly = false;

    if (item.allDay) {
      timePill.setText(t('ui.view.agenda.allDay'));
    } else if (isTodayCard && diffMins <= 0 && (!item.end || item.end > now)) {
      timePill.setText(t('sidebar.agenda.now'));
      timePill.addClass('is-ongoing');
    } else if (isTodayCard && diffMins > 0 && diffMins < 60) {
      timePill.setText(t('sidebar.agenda.inMinutes', { mins: diffMins }));
      timePill.addClass('is-soon');
    } else {
      timePill.setText(this.formatTime(item.start, localeTag));
      pillShowsStartOnly = true;
    }

    // Bottom Row: Time details (when it adds info beyond top pill) & Weather
    const timeRangeText =
      item.allDay || (pillShowsStartOnly && !item.end)
        ? ''
        : `${this.formatTime(item.start, localeTag)}${item.end ? ` - ${this.formatTime(item.end, localeTag)}` : ''}`;
    const forecast = this.getHourlyWeatherForDate(item.start);

    if (timeRangeText || forecast) {
      const bottomRow = contentBox.createDiv({ cls: 'ofc-upnext-bottom-row' });
      if (timeRangeText) {
        bottomRow.createSpan({ cls: 'ofc-upnext-time-range', text: timeRangeText });
      }

      // Weather forecast for this event time
      if (forecast) {
        const weatherChip = bottomRow.createSpan({ cls: 'ofc-upnext-weather-chip' });
        weatherChip.createSpan({ cls: 'ofc-upnext-weather-emoji', text: forecast.emoji });
        weatherChip.createSpan({
          cls: 'ofc-upnext-weather-temp',
          text: formatTemp(forecast.temp, unit)
        });

        if (forecast.precipProb > 40) {
          const rainWarn = weatherChip.createSpan({
            cls: 'ofc-upnext-weather-rain-warn',
            text: `🌧️ ${forecast.precipProb}%`
          });
          rainWarn.setAttribute(
            'title',
            t('sidebar.agenda.precipTooltip', { prob: forecast.precipProb })
          );
        }
      }
    }

    // Card click interaction: jumps to date and selects it
    card.addEventListener('click', () => {
      this.context.onSelectDate?.(new Date(item.start));
      this.context.gotoDate(item.start);
    });
  }

  private async openSourceNote(locationPath?: string, lineNumber?: number): Promise<void> {
    if (!locationPath) {
      return;
    }
    const app = this.context.plugin?.app;
    if (!app) {
      return;
    }
    const file = app.vault.getAbstractFileByPath(locationPath);
    if (!(file instanceof TFile)) {
      return;
    }
    const leaf = app.workspace.getLeaf(false);
    await leaf.openFile(file);
    if (leaf.view instanceof MarkdownView && typeof lineNumber === 'number' && lineNumber > 0) {
      leaf.view.editor.setCursor({ line: Math.max(0, lineNumber - 1), ch: 0 });
    }
  }

  private formatTime(d: Date, localeTag: string): string {
    const is24h = PluginState.getSettings().timeFormat24h;
    return d.toLocaleTimeString(localeTag, {
      hour: is24h ? '2-digit' : 'numeric',
      minute: '2-digit',
      hour12: !is24h
    });
  }

  private getHourlyWeatherForDate(date: Date): HourlyForecast | null {
    if (!this.weatherData) return null;

    const dateStr = toLocalIsoDate(date);
    const dayData = this.weatherData[dateStr];
    if (!dayData || !dayData.hourly || dayData.hourly.length === 0) return null;

    const targetHour = date.getHours();
    // Hourly data items have format "YYYY-MM-DDTHH:00"
    const matched = dayData.hourly.find(h => {
      const matchHour = parseInt(h.time.split('T')[1]?.split(':')[0] || '-1', 10);
      return matchHour === targetHour;
    });

    return matched || dayData.hourly[0] || null;
  }

  public setCollapsed(collapsed: boolean): void {
    this.section.setCollapsed(collapsed);
  }

  public isCollapsed(): boolean {
    return this.section.getIsCollapsed();
  }

  public destroy(): void {
    this.section.destroy();
  }
}
