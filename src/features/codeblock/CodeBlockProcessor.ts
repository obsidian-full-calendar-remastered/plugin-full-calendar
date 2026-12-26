import { App, Component, parseYaml, MarkdownRenderChild, EventRef, Workspace } from 'obsidian';
import { t } from '../i18n/i18n';
import { Calendar, EventSourceInput, EventClickArg, EventApi } from '@fullcalendar/core';
import FullCalendarPlugin from '../../main';
import { PluginState } from '../../core/PluginState';
import type {
  AllDaySlotMode,
  FullCalendarSettings,
  TitleFilterSettings
} from '../../types/settings';
import { ViewContext } from '../../ui/calendar/ViewContext';
import { ViewEnhancer } from '../../core/ViewEnhancer';
import { ViewEventInteractionHandler } from '../../ui/calendar/ViewEventInteractionHandler';
import { findBestZoomConfigKey, VIEW_ZOOM_CONFIG } from '../../ui/calendar/ViewZoomHandler';
import { ViewTimelineHandler } from '../../ui/calendar/ViewTimelineHandler';
import {
  mergeInheritedAllDaySlotFields,
  normalizeAllDaySlotBoolean,
  normalizeAllDaySlotMode,
  resolveCalendarRenderConfig,
  syncMutableRenderConfig,
  type ResolvedCalendarProps
} from '../../ui/calendar/CalendarViewConfigResolver';
import { buildTimeFormatOptions } from '../../ui/calendar/calendarLocale';
import { resolveViewSlotOptions } from '../../ui/calendar/calendarSlotConfig';
import { replaceAllEventSourcesBatched } from '../../ui/calendar/utils';
import {
  assignViewSpans,
  isResourceTimelineView,
  pickInheritedEmbeddedSpans,
  pickViewSpans,
  resolveEmbeddedViewAndSpans,
  shouldInheritEmbeddedDuration,
  type ViewSpanSettings
} from '../../ui/calendar/views/ViewRegistry';
import {
  EmbeddedWidgetStrategy,
  EmbeddedWidgetInstance,
  WidgetContext,
  EmbeddedBlockRegistry
} from './EmbeddedBlockRegistry';

import './codeblock.css';

export interface ViewConfig extends ViewSpanSettings {
  view?: string;
  type?: string;
  orientation?: 'horizontal' | 'vertical';
  variant?: 'minimal' | 'default';
  height?: string;
  width?: string;
  defaultDate?: string;
  startOffset?: string;
  endOffset?: string;
  calendars?: string[];
  categories?: string[];
  subCategories?: string[];
  completed?: boolean;
  isTask?: boolean;
  excludeAllDayTasks?: boolean;
  textSearch?: string;
  titleFilter?: string | TitleFilterSettings;
  tagFilter?: string;
  pathFilter?: string;
  sortBy?: 'start' | 'end' | 'title' | 'category' | 'priority';
  sortOrder?: 'asc' | 'desc';
  inheritFilters?: boolean;
  header?: boolean;
  zoomLevel?: number;
  slotDuration?: string;
  slotLabelInterval?: string;
  snapDuration?: string;
  slotMinTime?: string;
  slotMaxTime?: string;
  allDaySlot?: boolean;
  allDaySlotMode?: AllDaySlotMode;
  weekNumbers?: boolean;
  dimEndedEvents?: boolean;
  duration?: string;
  styles?: Record<string, string>;
  weather?: boolean;
  stickyHeader?: boolean;
}

export interface CodeBlockConfig extends ViewConfig {
  orientation?: 'horizontal' | 'vertical';
  layout?: {
    orientation?: 'horizontal' | 'vertical';
    views: ViewConfig[];
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date)
  );
}

function sanitizeEmbeddedConfigValue(value: unknown): unknown {
  if (value === null || value === undefined) {
    return undefined;
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString().slice(0, 10);
  }

  if (typeof value === 'string') {
    return value.trim().length === 0 ? undefined : value;
  }

  if (Array.isArray(value)) {
    const sanitizedItems = value
      .map(item => sanitizeEmbeddedConfigValue(item))
      .filter((item): item is NonNullable<typeof item> => item !== undefined);
    return sanitizedItems.length > 0 ? sanitizedItems : undefined;
  }

  if (isPlainRecord(value)) {
    const sanitizedObject: Record<string, unknown> = {};
    for (const [key, innerValue] of Object.entries(value)) {
      const sanitizedValue = sanitizeEmbeddedConfigValue(innerValue);
      if (sanitizedValue !== undefined) {
        sanitizedObject[key] = sanitizedValue;
      }
    }
    return Object.keys(sanitizedObject).length > 0 ? sanitizedObject : undefined;
  }

  return value;
}

export function sanitizeEmbeddedConfig(config: Record<string, unknown>): Record<string, unknown> {
  const sanitized = sanitizeEmbeddedConfigValue(config);
  return isPlainRecord(sanitized) ? sanitized : {};
}

type WorkspaceWithSettingsUpdated = Workspace & {
  on(
    name: 'full-calendar:settings-updated',
    callback: (settings: FullCalendarSettings) => void,
    ctx?: unknown
  ): EventRef;
};

export class EmbeddedCalendar extends Component implements ViewContext {
  plugin: FullCalendarPlugin;
  app: App;
  containerEl: HTMLElement;
  contentEl: HTMLElement;
  inSidebar = false;

  private config: CodeBlockConfig;
  private calendars: Calendar[] = [];
  private mountedEntries: {
    cal: Calendar;
    config: ViewConfig;
    renderProps: ResolvedCalendarProps;
  }[] = [];
  private settingsEventRef: EventRef | null = null;
  private settingsUpdateSeq = 0;
  private activeCalendar: Calendar | null = null;
  private enhancerInstance: ViewEnhancer;
  private interactionHandler: ViewEventInteractionHandler;
  private timelineHandler: ViewTimelineHandler;
  private callback: (() => void) | null = null;
  private resizeObservers: ResizeObserver[] = [];
  private pendingUpdateRaf: number | null = null;
  isUnloaded = false;

  constructor(
    plugin: FullCalendarPlugin,
    containerEl: HTMLElement,
    config: CodeBlockConfig,
    private widgetCtx: WidgetContext
  ) {
    super();
    this.plugin = plugin;
    this.app = plugin.app;
    this.containerEl = containerEl;
    this.config = config;
    this.enhancerInstance = new ViewEnhancer(PluginState.getSettings());
    this.interactionHandler = new ViewEventInteractionHandler(this);
    this.timelineHandler = new ViewTimelineHandler(this);

    // Create shell wrapper to inherit overrides and prevent style leakage at the root
    const shellEl = containerEl.createDiv({ cls: 'ofc-calendar-shell' });
    // Create container
    this.contentEl = shellEl.createDiv({ cls: 'ofc-embedded-calendar-container' });
  }

  onload(): void {
    this.isUnloaded = false;
    this.registerSettingsListener();
    void this.initializeCalendars();
  }

  onunload(): void {
    this.isUnloaded = true;
    this.unregisterSettingsListener();
    if (this.pendingUpdateRaf !== null) {
      window.cancelAnimationFrame(this.pendingUpdateRaf);
      this.pendingUpdateRaf = null;
    }
    this.calendars.forEach(cal => cal.destroy());
    this.calendars = [];
    this.mountedEntries = [];
    this.activeCalendar = null;
    this.resizeObservers.forEach(obs => obs.disconnect());
    this.resizeObservers = [];
    if (this.callback) {
      this.callback = null;
    }
  }

  private registerSettingsListener(): void {
    const workspace = this.app?.workspace as WorkspaceWithSettingsUpdated | undefined;
    if (!workspace || typeof workspace.on !== 'function' || this.settingsEventRef) {
      return;
    }
    this.settingsEventRef = workspace.on('full-calendar:settings-updated', updatedSettings => {
      void this.handleSettingsUpdated(updatedSettings);
    });
  }

  private unregisterSettingsListener(): void {
    if (!this.settingsEventRef) {
      return;
    }
    const workspace = this.app?.workspace;
    if (workspace && typeof workspace.offref === 'function') {
      workspace.offref(this.settingsEventRef);
    }
    this.settingsEventRef = null;
  }

  private resolveEmbedRenderProps(
    config: ViewConfig,
    globalSettings: FullCalendarSettings,
    extraOverrides: ResolvedCalendarProps = {}
  ): ResolvedCalendarProps {
    const { resolvedView, spans: resolvedSpans } = resolveEmbeddedViewAndSpans(
      config.view,
      config.duration,
      pickViewSpans(config)
    );
    const viewType = resolvedView || 'dayGridMonth';

    let slotDuration = config.slotDuration;
    let slotLabelInterval = config.slotLabelInterval;
    if (config.zoomLevel !== undefined) {
      const bestMatchKey = findBestZoomConfigKey(viewType);
      if (bestMatchKey) {
        const levels = VIEW_ZOOM_CONFIG[bestMatchKey].levels;
        const idx = Math.max(0, Math.min(levels.length - 1, config.zoomLevel));
        const levelConfig = levels[idx];
        if (levelConfig) {
          if (!slotDuration) slotDuration = levelConfig.slotDuration;
          if (!slotLabelInterval) slotLabelInterval = levelConfig.slotLabelInterval;
        }
      }
    }

    const isTimelineView = isResourceTimelineView(resolvedView);
    const calendarConfig = this.enhancerInstance.getCalendarConfig();
    const embedBaseConfig = {
      ...calendarConfig,
      headerToolbar: undefined,
      footerToolbar: undefined,
      height: undefined,
      slotMinTime: undefined,
      slotMaxTime: undefined
    };
    assignViewSpans(embedBaseConfig, {});

    return resolveCalendarRenderConfig(embedBaseConfig, globalSettings, {
      initialView: {
        desktop: resolvedView || 'dayGridMonth',
        mobile: resolvedView || 'timeGrid3Days'
      },
      dayMaxEvents: true,
      slotMinTime: config.slotMinTime ?? '00:00',
      slotMaxTime: config.slotMaxTime ?? '24:00',
      ...(normalizeAllDaySlotBoolean(config.allDaySlot) !== undefined && {
        allDaySlot: normalizeAllDaySlotBoolean(config.allDaySlot)
      }),
      ...(normalizeAllDaySlotMode(config.allDaySlotMode) !== undefined && {
        allDaySlotMode: normalizeAllDaySlotMode(config.allDaySlotMode)
      }),
      ...pickViewSpans(resolvedSpans),
      height: config.height === 'fit' ? 'auto' : undefined,
      headerToolbar: config.header === false ? false : undefined,
      footerToolbar: config.header === false ? false : undefined,
      weatherHide: config.weather === false,
      ...(slotDuration !== undefined && { slotDuration }),
      ...(slotLabelInterval !== undefined && { slotLabelInterval }),
      ...(config.snapDuration !== undefined && { snapDuration: config.snapDuration }),
      ...(slotDuration !== undefined && { allowExplicitTimelineSlot: true }),
      ...(typeof config.weekNumbers === 'boolean' && { weekNumbers: config.weekNumbers }),
      ...(typeof config.dimEndedEvents === 'boolean' && { dimEndedEvents: config.dimEndedEvents }),
      ...(isTimelineView && { enableAdvancedCategorization: true }),
      ...extraOverrides
    });
  }

  private async handleSettingsUpdated(updatedSettings: FullCalendarSettings): Promise<void> {
    if (this.isUnloaded || this.mountedEntries.length === 0) {
      return;
    }
    const seq = ++this.settingsUpdateSeq;
    this.enhancerInstance.updateSettings(updatedSettings);
    if (this.enhancerInstance.getActiveWorkspace()?.basisQueryPath) {
      await this.enhancerInstance.reloadBasesFilter();
      if (this.isUnloaded || seq !== this.settingsUpdateSeq) {
        return;
      }
    }

    for (const entry of this.mountedEntries) {
      if (this.isUnloaded || seq !== this.settingsUpdateSeq) {
        return;
      }
      const { cal, config, renderProps } = entry;
      const nextProps = this.resolveEmbedRenderProps(config, updatedSettings);

      syncMutableRenderConfig(renderProps, nextProps);

      const calWithHelpers = cal as unknown as {
        resetOptions?: (opts: Record<string, unknown>, changedKeys?: string[]) => void;
        refreshDynamicViewsAndToolbar?: () => void;
        updateCurrentOrNextEventHighlight?: () => void;
        refreshMobileAgenda?: () => void;
        applyLiveOptions?: (
          props: ResolvedCalendarProps,
          options?: { applySlotOptions?: boolean }
        ) => void;
      };

      if (typeof calWithHelpers.applyLiveOptions === 'function') {
        calWithHelpers.applyLiveOptions(renderProps, { applySlotOptions: true });
      } else {
        const timeFormats = buildTimeFormatOptions(renderProps.timeFormat24h);
        cal.setOption('timeZone', renderProps.timeZone);
        cal.setOption('firstDay', renderProps.firstDay);
        cal.setOption('eventTimeFormat', timeFormats.eventTimeFormat);
        cal.setOption('slotLabelFormat', timeFormats.slotLabelFormat);
        cal.setOption('businessHours', renderProps.businessHours);
        cal.setOption('weekends', renderProps.weekends ?? true);
        cal.setOption('hiddenDays', renderProps.hiddenDays ?? []);
        cal.setOption('slotMinTime', renderProps.slotMinTime ?? '00:00');
        cal.setOption('slotMaxTime', renderProps.slotMaxTime ?? '24:00');
        cal.setOption('allDaySlot', renderProps.allDaySlot ?? true);
        cal.setOption('weekNumbers', Boolean(renderProps.weekNumbers));
        if (typeof calWithHelpers.resetOptions === 'function') {
          calWithHelpers.resetOptions({ dayMaxEvents: renderProps.dayMaxEvents ?? true }, [
            'dayMaxEvents'
          ]);
        } else {
          cal.setOption('dayMaxEvents', renderProps.dayMaxEvents ?? true);
        }
        const resolvedSlots = resolveViewSlotOptions(cal.view?.type, renderProps, {
          allowExplicitTimelineSlot: renderProps.allowExplicitTimelineSlot
        });
        cal.setOption('slotDuration', resolvedSlots.slotDuration);
        cal.setOption('slotLabelInterval', resolvedSlots.slotLabelInterval);
        cal.setOption('snapDuration', resolvedSlots.snapDuration);
        calWithHelpers.refreshDynamicViewsAndToolbar?.();
        cal.render();
        calWithHelpers.updateCurrentOrNextEventHighlight?.();
        calWithHelpers.refreshMobileAgenda?.();
      }
    }

    await this.refreshView();
  }

  get fullCalendarView(): Calendar | null {
    return this.activeCalendar || this.calendars[0] || null;
  }

  get viewEnhancer(): ViewEnhancer | null {
    this.enhancerInstance.updateSettings(PluginState.getSettings());
    return this.enhancerInstance;
  }

  public updateSize(): void {
    this.calendars.forEach(cal => cal.updateSize());
  }

  private async initializeCalendars(): Promise<void> {
    const cache = PluginState.getCache();
    if (!cache) {
      return;
    }
    if (this.viewEnhancer?.getActiveWorkspace()?.basisQueryPath) {
      await this.viewEnhancer.loadBasesFilter();
      if (this.isUnloaded) {
        return;
      }
    }
    if (!cache.initialized && !cache.isPopulating) {
      void cache.populate();
    }

    this.contentEl.empty();
    this.calendars = [];
    this.mountedEntries = [];

    if (this.config.height) {
      this.contentEl.setCssProps({
        height: this.config.height === 'fit' ? 'auto' : this.config.height
      });
    }

    // Register the update callback BEFORE the async render so that any cache
    // updates (e.g. remote Google/CalDAV events arriving mid-await) are not
    // silently dropped.  We track whether an update fired during the render
    // window and apply it once the calendar instance exists.
    let pendingUpdate = false;
    this.callback = () => {
      if (this.calendars.length === 0) {
        // Calendar not yet mounted — remember that a refresh is needed.
        pendingUpdate = true;
        return;
      }
      if (this.pendingUpdateRaf !== null) {
        return;
      }
      this.pendingUpdateRaf = window.requestAnimationFrame(() => {
        this.pendingUpdateRaf = null;
        if (this.isUnloaded || this.calendars.length === 0) {
          return;
        }
        this.calendars.forEach(calendar => {
          const activeViewType = calendar.view?.type;
          if (isResourceTimelineView(activeViewType)) {
            calendar.setOption(
              'resources',
              this.timelineHandler.buildTimelineResources({ forceEnable: true })
            );
          }
          const { sources: updatedSources } = this.getSourcesAndConfig(this.config, activeViewType);
          replaceAllEventSourcesBatched(calendar, updatedSources);
        });
      });
    };
    this.widgetCtx.onUpdate(this.callback);

    await this.renderSingleCalendar(this.contentEl, this.config);
    if (this.isUnloaded) {
      this.calendars.forEach(cal => cal.destroy());
      this.calendars = [];
      this.mountedEntries = [];
      this.activeCalendar = null;
      return;
    }

    // If a cache update arrived while we were awaiting renderSingleCalendar
    // (or the populate() above), apply it now that the calendar is mounted.
    if (pendingUpdate && this.callback) {
      this.callback();
    }
  }

  private async renderSingleCalendar(el: HTMLElement, config: ViewConfig): Promise<void> {
    if (config.styles && typeof config.styles === 'object' && !Array.isArray(config.styles)) {
      for (const [key, val] of Object.entries(config.styles)) {
        const cssKey = key.startsWith('--') ? key : key.replace(/([A-Z])/g, '-$1').toLowerCase();
        el.style.setProperty(cssKey, String(val));
      }
    }

    const { sources, initialDate } = this.getSourcesAndConfig(config);

    const { resolvedView } = resolveEmbeddedViewAndSpans(
      config.view,
      config.duration,
      pickViewSpans(config)
    );

    const viewType = resolvedView || 'dayGridMonth';

    const isTimelineView = isResourceTimelineView(resolvedView);
    const resources = isTimelineView
      ? this.timelineHandler.buildTimelineResources({ forceEnable: true })
      : undefined;

    // Render using renderCalendar factory
    let lastViewType = viewType;
    let cal: Calendar | null = null;
    const renderProps = this.resolveEmbedRenderProps(config, PluginState.getSettings(), {
      defaultDate: initialDate ?? 'today',
      ...(resources !== undefined && { resources }),
      onViewChange: () => {
        if (!cal) return;
        const nextViewType = cal.view?.type || '';
        const wasTimeline = isResourceTimelineView(lastViewType);
        const nowTimeline = isResourceTimelineView(nextViewType);
        lastViewType = nextViewType;
        if (wasTimeline !== nowTimeline) {
          if (nowTimeline) {
            cal.setOption(
              'resources',
              this.timelineHandler.buildTimelineResources({ forceEnable: true })
            );
          }
          const { sources: nextSources } = this.getSourcesAndConfig(config, nextViewType);
          replaceAllEventSourcesBatched(cal, nextSources);
        }
        const resolvedSlots = resolveViewSlotOptions(nextViewType, renderProps, {
          allowExplicitTimelineSlot: renderProps.allowExplicitTimelineSlot
        });
        if (cal.getOption('slotDuration') !== resolvedSlots.slotDuration) {
          cal.setOption('slotDuration', resolvedSlots.slotDuration);
        }
        if (cal.getOption('slotLabelInterval') !== resolvedSlots.slotLabelInterval) {
          cal.setOption('slotLabelInterval', resolvedSlots.slotLabelInterval);
        }
        if (cal.getOption('snapDuration') !== resolvedSlots.snapDuration) {
          cal.setOption('snapDuration', resolvedSlots.snapDuration);
        }
      },
      eventClick: (info: EventClickArg) => {
        if (cal) this.activeCalendar = cal;
        void this.interactionHandler.handleEventClick(info);
      },
      select: async (start: Date, end: Date, allDay: boolean, activeViewType: string) => {
        if (cal) this.activeCalendar = cal;
        await this.interactionHandler.handleSelect(start, end, allDay, activeViewType);
      },
      modifyEvent: async (
        newEvent: EventApi,
        oldEvent: EventApi,
        newResource: string | undefined
      ) => {
        if (cal) this.activeCalendar = cal;
        return await this.interactionHandler.handleModifyEvent(newEvent, oldEvent, newResource);
      },
      eventDragStop: (eventApi: EventApi, mouseEvent: MouseEvent) => {
        if (cal) this.activeCalendar = cal;
        void this.interactionHandler.handleEventDragStop(eventApi, mouseEvent);
      },
      drop: (taskId: string, date: Date, allDay: boolean) => {
        if (cal) this.activeCalendar = cal;
        return this.interactionHandler.handleDrop(taskId, date, allDay);
      },
      toggleTask: async (eventApi: EventApi, isDone: boolean) => {
        return await this.interactionHandler.handleToggleTask(eventApi, isDone);
      },
      getRecurringInstanceState: async (eventApi: EventApi) => {
        return await this.interactionHandler.getRecurringTaskInstanceState(eventApi);
      }
    });

    const { renderCalendar } = await import('../../ui/settings/sections/calendars/calendar');
    cal = await renderCalendar(el, sources, renderProps);
    if (this.isUnloaded) {
      cal.destroy();
      return;
    }

    const mountedCal = cal;
    this.calendars.push(mountedCal);
    this.mountedEntries.push({ cal: mountedCal, config, renderProps });

    const resizeObserver = new ResizeObserver(() => {
      mountedCal.updateSize();
    });
    resizeObserver.observe(el);
    this.resizeObservers.push(resizeObserver);
  }

  private getSourcesAndConfig(
    config: ViewConfig,
    activeViewType?: string
  ): {
    sources: EventSourceInput[];
    initialDate?: string;
  } {
    const internalAPI = PluginState.getInternalAPI() as unknown as {
      getEventSources: (
        cfg: ViewConfig,
        sp: string,
        opts?: {
          enhancer?: ViewEnhancer;
          activeViewType?: string;
          suppressUnavailableNotice?: boolean;
        }
      ) => { sources: EventSourceInput[]; initialDate?: string };
    };
    return internalAPI.getEventSources(config, this.widgetCtx.sourcePath, {
      enhancer: this.viewEnhancer ?? undefined,
      activeViewType,
      suppressUnavailableNotice: true
    });
  }

  public async refreshView(): Promise<void> {
    this.calendars.forEach(calendar => {
      const activeViewType = calendar.view?.type;
      if (isResourceTimelineView(activeViewType)) {
        calendar.setOption(
          'resources',
          this.timelineHandler.buildTimelineResources({ forceEnable: true })
        );
      }
      const { sources } = this.getSourcesAndConfig(this.config, activeViewType);
      replaceAllEventSourcesBatched(calendar, sources);
    });
  }
}

export class CalendarWidgetStrategy implements EmbeddedWidgetStrategy {
  constructor(private plugin: FullCalendarPlugin) {}

  async render(
    el: HTMLElement,
    config: Record<string, unknown>,
    ctx: WidgetContext
  ): Promise<EmbeddedWidgetInstance> {
    const calendarWidget = new EmbeddedCalendar(this.plugin, el, config, ctx);

    calendarWidget.load();

    return {
      updateSize() {
        calendarWidget.updateSize();
      },
      async refresh() {
        await calendarWidget.refreshView();
      },
      destroy() {
        calendarWidget.unload();
      }
    };
  }
}

export function resolveStrategy(config: Record<string, unknown>): string {
  // 1. Check if an explicit widget or type is requested
  const typeVal = config.type || config.widget;
  if (typeof typeVal === 'string') {
    const t = typeVal.toLowerCase();
    if (t === 'calendar') return 'calendar';
    if (t === 'weather') return 'weather';
    if (t === 'analysis' || t === 'chart') return 'analysis';
    if (t === 'backlog' || t === 'task-backlog') return 'backlog';
  }

  // 2. Check for legacy weather config parameter `view: weather`
  if (config.view === 'weather') {
    return 'weather';
  }

  return 'calendar';
}

export async function getOrLoadStrategy(
  strategyName: string,
  plugin: FullCalendarPlugin
): Promise<EmbeddedWidgetStrategy | null> {
  const strategy = EmbeddedBlockRegistry.get(strategyName);
  if (strategy) {
    return strategy;
  }

  if (strategyName === 'analysis') {
    try {
      const { registerChronoAnalysisStrategy } =
        await import('../../chrono_analyser/AnalysisWidgetStrategy');
      registerChronoAnalysisStrategy(plugin);
      return EmbeddedBlockRegistry.get('analysis') || null;
    } catch (e) {
      console.error('Failed to lazy load AnalysisWidgetStrategy:', e);
      return null;
    }
  }

  if (strategyName === 'weather') {
    try {
      const { registerWeatherStrategy } = await import('./WeatherWidgetStrategy');
      registerWeatherStrategy(plugin);
      return EmbeddedBlockRegistry.get('weather') || null;
    } catch (e) {
      console.error('Failed to lazy load WeatherWidgetStrategy:', e);
      return null;
    }
  }

  if (strategyName === 'backlog') {
    try {
      const { registerBacklogStrategy } = await import('./BacklogWidgetStrategy');
      registerBacklogStrategy(plugin);
      return EmbeddedBlockRegistry.get('backlog') || null;
    } catch (e) {
      console.error('Failed to lazy load BacklogWidgetStrategy:', e);
      return null;
    }
  }

  return null;
}

export function registerCodeBlockProcessor(plugin: FullCalendarPlugin) {
  // Register unified calendar strategy
  EmbeddedBlockRegistry.register('calendar', new CalendarWidgetStrategy(plugin));

  plugin.registerMarkdownCodeBlockProcessor('fc-calendar', async (source, el, ctx) => {
    const container = el.createDiv({
      cls: 'ofc-embedded-widget-container ofc-embed-fc-calendar'
    });

    let parsedConfig: Record<string, unknown> = {};
    try {
      const parsed: unknown = parseYaml(source);
      parsedConfig = sanitizeEmbeddedConfig(isPlainRecord(parsed) ? parsed : {});
    } catch (e) {
      container.createEl('pre', {
        text: t('ui.codeblock.parseConfigFailed', {
          error: e instanceof Error ? e.message : String(e)
        })
      });
      return;
    }

    const layout = parsedConfig.layout as
      { orientation?: 'horizontal' | 'vertical'; views?: Record<string, unknown>[] } | undefined;
    const hasLayout = layout && layout.views && layout.views.length > 0;

    const instances: EmbeddedWidgetInstance[] = [];
    const updateCallbacks: (() => void)[] = [];
    let isChildUnloaded = false;

    const mountWidget = async () => {
      if (isChildUnloaded) {
        return;
      }
      const renderItem = async (targetEl: HTMLElement, itemConfig: Record<string, unknown>) => {
        if (isChildUnloaded) {
          return;
        }
        const normalizedItemConfig = sanitizeEmbeddedConfig(itemConfig);

        if (!normalizedItemConfig || typeof normalizedItemConfig !== 'object') {
          const itemConfigType = Array.isArray(itemConfig) ? 'array' : typeof itemConfig;
          targetEl.empty();
          targetEl.createEl('pre', {
            text: t('ui.codeblock.invalidItemConfig', { type: itemConfigType })
          });
          return;
        }

        if (
          normalizedItemConfig.styles &&
          typeof normalizedItemConfig.styles === 'object' &&
          !Array.isArray(normalizedItemConfig.styles)
        ) {
          for (const [key, val] of Object.entries(normalizedItemConfig.styles)) {
            const cssKey = key.startsWith('--')
              ? key
              : key.replace(/([A-Z])/g, '-$1').toLowerCase();
            targetEl.style.setProperty(cssKey, String(val));
          }
        }

        const itemWidth = normalizedItemConfig.width;
        if (typeof itemWidth === 'string' || typeof itemWidth === 'number') {
          targetEl.setCssProps({
            width: String(itemWidth),
            flex: `0 0 ${itemWidth}`
          });
        }
        const itemHeight = normalizedItemConfig.height;
        if (
          (typeof itemHeight === 'string' || typeof itemHeight === 'number') &&
          itemHeight !== 'fit'
        ) {
          targetEl.setCssProps({
            height: String(itemHeight)
          });
        }

        const strategyName = resolveStrategy(normalizedItemConfig);
        const strategy = await getOrLoadStrategy(strategyName, plugin);
        if (isChildUnloaded) {
          return;
        }
        if (!strategy) {
          targetEl.empty();
          targetEl.createEl('pre', {
            text: t('ui.codeblock.unknownWidgetType', { type: strategyName })
          });
          return;
        }

        const inst = await strategy.render(targetEl, normalizedItemConfig, {
          sourcePath: ctx.sourcePath,
          onUpdate: callback => {
            if (isChildUnloaded) {
              return;
            }
            updateCallbacks.push(callback);
            PluginState.getCache().on('update', callback);
          }
        });
        if (isChildUnloaded) {
          inst.destroy();
          return;
        }
        instances.push(inst);
      };

      try {
        if (hasLayout && layout && layout.views) {
          const layoutOrientation = layout.orientation || 'horizontal';
          container.addClass(`ofc-layout-${layoutOrientation}`);

          for (const viewConfig of layout.views) {
            const viewEl = container.createDiv({ cls: 'ofc-layout-view-item' });

            // Custom width / flex layout control in horizontal layout
            const viewWidth = viewConfig?.width;
            if (
              layoutOrientation === 'horizontal' &&
              viewWidth !== undefined &&
              (typeof viewWidth === 'string' || typeof viewWidth === 'number')
            ) {
              viewEl.setCssProps({
                '--view-item-width': String(viewWidth),
                '--view-item-flex': `0 0 ${viewWidth}`
              });
            } else {
              viewEl.setCssProps({
                '--view-item-flex': '1'
              });
            }

            const viewHeight = viewConfig.height;
            if (typeof viewHeight === 'string' || typeof viewHeight === 'number') {
              viewEl.setCssProps({
                height: viewHeight === 'fit' ? 'auto' : String(viewHeight)
              });
            } else {
              const globalHeight = parsedConfig.height;
              if (typeof globalHeight === 'string' || typeof globalHeight === 'number') {
                viewEl.setCssProps({
                  height: globalHeight === 'fit' ? 'auto' : String(globalHeight)
                });
              }
            }

            const shouldInherit =
              viewConfig.inheritFilters !== false && parsedConfig.inheritFilters !== false;
            const childViewName = typeof viewConfig.view === 'string' ? viewConfig.view : undefined;
            const mergedAllDay = mergeInheritedAllDaySlotFields(
              shouldInherit ? parsedConfig : undefined,
              viewConfig
            );
            const mergedViewConfig = {
              ...(shouldInherit && {
                calendars: parsedConfig.calendars,
                categories: parsedConfig.categories,
                subCategories: parsedConfig.subCategories,
                completed: parsedConfig.completed,
                isTask: parsedConfig.isTask,
                excludeAllDayTasks: parsedConfig.excludeAllDayTasks,
                textSearch: parsedConfig.textSearch,
                titleFilter: parsedConfig.titleFilter,
                tagFilter: parsedConfig.tagFilter,
                pathFilter: parsedConfig.pathFilter,
                sortBy: parsedConfig.sortBy,
                sortOrder: parsedConfig.sortOrder,
                startOffset: parsedConfig.startOffset,
                endOffset: parsedConfig.endOffset,
                weather: parsedConfig.weather,
                defaultDate: parsedConfig.defaultDate,
                zoomLevel: parsedConfig.zoomLevel,
                slotDuration: parsedConfig.slotDuration,
                slotLabelInterval: parsedConfig.slotLabelInterval,
                snapDuration: parsedConfig.snapDuration,
                slotMinTime: parsedConfig.slotMinTime,
                slotMaxTime: parsedConfig.slotMaxTime,
                weekNumbers: parsedConfig.weekNumbers,
                dimEndedEvents: parsedConfig.dimEndedEvents,
                ...(shouldInheritEmbeddedDuration(childViewName) && {
                  duration: parsedConfig.duration
                }),
                ...pickInheritedEmbeddedSpans(parsedConfig, childViewName),
                header: parsedConfig.header,
                searchQuery: parsedConfig.searchQuery,
                showSearch: parsedConfig.showSearch,
                showFooter: parsedConfig.showFooter,
                showDateSelector: parsedConfig.showDateSelector
              }),
              ...viewConfig,
              allDaySlot: mergedAllDay.allDaySlot,
              allDaySlotMode: mergedAllDay.allDaySlotMode
            };
            await renderItem(viewEl, mergedViewConfig);
          }
        } else {
          const configObj = parsedConfig as {
            styles?: Record<string, string>;
            width?: string;
            height?: string;
          };
          if (
            configObj.styles &&
            typeof configObj.styles === 'object' &&
            !Array.isArray(configObj.styles)
          ) {
            for (const [key, val] of Object.entries(configObj.styles)) {
              const cssKey = key.startsWith('--')
                ? key
                : key.replace(/([A-Z])/g, '-$1').toLowerCase();
              container.style.setProperty(cssKey, String(val));
            }
          }

          if (configObj.width) {
            container.setCssProps({ width: configObj.width });
          }
          if (configObj.height && configObj.height !== 'fit') {
            container.setCssProps({ height: configObj.height });
          }

          await renderItem(container, parsedConfig);
        }
      } catch (e) {
        container.empty();
        container.createEl('pre', {
          text: t('ui.codeblock.renderingFailed', {
            error: e instanceof Error ? e.message : String(e)
          })
        });
      }
    };

    // Set up ResizeObserver on the container to update all widget instances
    const containerResizeObserver = new ResizeObserver(() => {
      instances.forEach(inst => inst.updateSize());
    });
    containerResizeObserver.observe(container);

    // Set up lazy rendering using IntersectionObserver
    let observer: IntersectionObserver | null = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            void mountWidget();
            observer?.disconnect();
            observer = null;
          }
        }
      },
      { rootMargin: '100px' }
    );
    observer.observe(container);

    const renderChild = new MarkdownRenderChild(container);
    renderChild.onunload = () => {
      isChildUnloaded = true;
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      if (containerResizeObserver) {
        containerResizeObserver.disconnect();
      }
      updateCallbacks.forEach(cb => {
        PluginState.getCache().off('update', cb);
      });
      instances.forEach(inst => inst.destroy());
      instances.length = 0;
    };
    ctx.addChild(renderChild);
  });
}
