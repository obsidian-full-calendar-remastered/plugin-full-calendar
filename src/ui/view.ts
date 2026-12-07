import { showNotice } from '../utils/showNotice';
/**
 * @file view.ts
 * @brief Defines the `CalendarView`, the main component for displaying the calendar.
 *
 * @description
 * This file contains the `CalendarView` class, which extends Obsidian's `ItemView`.
 * It is responsible for creating and managing the DOM element that hosts the
 * calendar, initializing FullCalendar.js, and subscribing to the `EventCache`
 * for updates. It handles all direct user interactions with the calendar and
 * translates them into actions on the `EventCache`.
 *
 * @exports CalendarView
 *
 * @see EventCache.ts
 *
 * @license See LICENSE.md
 */

import { PluginState } from '../core/PluginState';
import { ItemView, WorkspaceLeaf } from 'obsidian';

import type { Calendar } from '@fullcalendar/core';

import './settings/sections/calendars/styles/overrides.css';
import FullCalendarPlugin from '../main';
import { renderOnboarding } from './onboard';
import { CalendarInfo } from '../types';
import { UpdateViewCallback } from '../core/EventCache';
import { t } from '../features/i18n/i18n';
import { LoadDebugProfiler } from '../utils/LoadDebugProfiler';

import { ViewEnhancer } from '../core/ViewEnhancer';
import { createDateNavigation, DateNavigation } from '../features/navigation/DateNavigation';
import { openEventContextMenu } from './context/EventContextMenuBuilder';

// Import refactored handlers
import { ViewContext } from './calendar/ViewContext';
import { ViewZoomHandler } from './calendar/ViewZoomHandler';
import { ViewSearchHandler } from './calendar/ViewSearchHandler';
import { ViewTimelineHandler } from './calendar/ViewTimelineHandler';
import {
  resolveCalendarRenderConfig,
  ResolvedCalendarProps
} from './calendar/CalendarViewConfigResolver';
import { runBlankViewDiagnostic } from './calendar/BlankViewDiagnostic';
import { ViewUIHandler } from './calendar/ViewUIHandler';
import { ViewEventInteractionHandler } from './calendar/ViewEventInteractionHandler';
import { ViewSettingsHandler } from './calendar/ViewSettingsHandler';
import { buildLinkedNoteHoverPayload } from '../features/linked-notes/linkedNoteHover';
import { CalendarSidebarManager } from '../features/calendar-sidebar';
import { toLocalIsoDate } from '../utils/taskToggle';
export { getCalendarColors, isLightColor } from './calendar/utils';

export const FULL_CALENDAR_VIEW_TYPE = 'full-calendar-view';
export const FULL_CALENDAR_SIDEBAR_VIEW_TYPE = 'full-calendar-sidebar-view';

function throttle<TArgs extends unknown[], TReturn>(
  func: (...args: TArgs) => TReturn,
  limit: number
): (...args: TArgs) => TReturn {
  let inThrottle = false;
  let lastResult: TReturn | undefined;

  return function (this: ThisParameterType<typeof func>, ...args: TArgs): TReturn {
    if (!inThrottle) {
      inThrottle = true;
      window.setTimeout(() => (inThrottle = false), limit);
      const result = func.apply(this, args);
      lastResult = result;
      return result;
    }
    return lastResult as TReturn;
  };
}

export class CalendarView extends ItemView implements ViewContext {
  plugin: FullCalendarPlugin;
  inSidebar: boolean;
  fullCalendarView: Calendar | null = null;
  callback: UpdateViewCallback | null = null;
  viewEnhancer: ViewEnhancer | null = null;
  private dateNavigation: DateNavigation | null = null;
  private throttledZoom: (event: WheelEvent) => void;

  // Handlers
  private zoomHandler: ViewZoomHandler;
  private searchHandler: ViewSearchHandler;
  private timelineHandler: ViewTimelineHandler;
  private uiHandler: ViewUIHandler;
  private interactionHandler: ViewEventInteractionHandler;
  private settingsHandler: ViewSettingsHandler;
  private sidebarManager: CalendarSidebarManager | null = null;

  private renderConfig: ResolvedCalendarProps | null = null;
  private sidebarDisplayMode: 'planner' | 'calendar' = 'planner';
  private pendingSourceUpdateRaf: number | null = null;
  private pendingAffectedCalendars = new Set<string>();
  private updateAllSources = false;

  constructor(leaf: WorkspaceLeaf, plugin: FullCalendarPlugin, inSidebar = false) {
    super(leaf);
    this.plugin = plugin;
    this.inSidebar = inSidebar;

    // Initialize Handlers
    this.zoomHandler = new ViewZoomHandler(this);
    this.searchHandler = new ViewSearchHandler(this);
    this.timelineHandler = new ViewTimelineHandler(this);
    this.uiHandler = new ViewUIHandler(this);
    this.interactionHandler = new ViewEventInteractionHandler(this);
    this.settingsHandler = new ViewSettingsHandler(this, () => this.renderConfig);

    this.throttledZoom = throttle(
      (event: WheelEvent) => this.zoomHandler.handleWheelZoom(event),
      100
    );

    this.settingsHandler.register();
  }

  private isDockedSidebarView(): boolean {
    if (this.inSidebar) {
      return true;
    }
    const leafRoot = this.leaf?.getRoot?.();
    const ws = this.app?.workspace as { leftSplit?: unknown; rightSplit?: unknown } | undefined;
    return Boolean(leafRoot && ws && (leafRoot === ws.leftSplit || leafRoot === ws.rightSplit));
  }

  // Implementation of ViewContext
  public async refreshView(): Promise<void> {
    await this.onOpen();
  }

  getIcon(): string {
    return 'calendar-glyph';
  }

  getViewType() {
    return this.inSidebar ? FULL_CALENDAR_SIDEBAR_VIEW_TYPE : FULL_CALENDAR_VIEW_TYPE;
  }

  getDisplayText() {
    return this.isDockedSidebarView()
      ? t('ui.view.sidebarDisplayTitle')
      : t('ui.view.displayTitle');
  }

  private navigateCalendarToDate(date: Date): void {
    const syncAndGoto = (cal: Calendar | null) => {
      if (!cal) {
        return;
      }
      const calWithSync = cal as unknown as {
        syncSelectedDate?: (target: Date) => void;
      };
      calWithSync.syncSelectedDate?.(date);
      cal.gotoDate(date);
    };

    syncAndGoto(this.fullCalendarView);

    if (this.inSidebar) {
      const mainLeaves = this.app.workspace
        .getLeavesOfType(FULL_CALENDAR_VIEW_TYPE)
        .filter(leaf => !(leaf.view as CalendarView).inSidebar);
      for (const leaf of mainLeaves) {
        const mainView = leaf.view as CalendarView;
        if (mainView.fullCalendarView) {
          syncAndGoto(mainView.fullCalendarView);
        }
      }
    }
  }

  private async launchCreateForDate(date: Date): Promise<void> {
    const { launchCreateModal } = await import('./modals/event_modal');
    launchCreateModal(this.plugin, {
      type: 'single',
      date: toLocalIsoDate(date),
      endDate: null,
      allDay: true
    });
  }

  private refreshEventSourcesFromCache(): void {
    if (!this.viewEnhancer || !this.fullCalendarView) {
      return;
    }
    const fullCalendarView = this.fullCalendarView;

    this.viewEnhancer.updateSettings(PluginState.getSettings());
    const allCachedSources = PluginState.getCache().getAllEvents();
    const { sources } = this.viewEnhancer.getEnhancedData(allCachedSources);

    fullCalendarView.removeAllEventSources();
    sources.forEach(source => fullCalendarView.addEventSource(source));

    const viewType = fullCalendarView.view?.type;
    if (viewType && viewType.includes('resourceTimeline')) {
      this.timelineHandler.addShadowEventsToView();
    }

    this.searchHandler.clearCaches();
    this.searchHandler.scheduleApplyFilter();
    this.sidebarManager?.notifyCacheUpdate();
  }

  /**
   * Called when the view is opened or re-focused.
   */
  onOpen(): Promise<void> {
    return (async () => {
      const cache = PluginState.getCache();
      if (!cache) {
        showNotice(t('ui.view.errors.cacheNotLoaded'));
        return;
      }

      this.viewEnhancer = new ViewEnhancer(PluginState.getSettings());

      const isDockedView = this.isDockedSidebarView();

      const container = this.contentEl;
      container.empty();
      container.addClass('ofc-calendar-view-container');
      const calendarShellEl = container.createDiv({
        cls: `ofc-calendar-shell${isDockedView ? ' is-obsidian-sidebar' : ''}`
      });

      if (this.sidebarManager) {
        this.removeChild(this.sidebarManager);
        this.sidebarManager = null;
      }

      let sidebarModePlannerBtn: HTMLButtonElement | null = null;
      let sidebarModeCalendarBtn: HTMLButtonElement | null = null;

      if (isDockedView) {
        const modeBar = calendarShellEl.createDiv({ cls: 'ofc-obsidian-sidebar-mode-bar' });
        sidebarModePlannerBtn = modeBar.createEl('button', {
          cls: 'ofc-obsidian-sidebar-mode-btn',
          text: t('sidebar.modeSwitcher.widget'),
          attr: { type: 'button' }
        });
        sidebarModeCalendarBtn = modeBar.createEl('button', {
          cls: 'ofc-obsidian-sidebar-mode-btn',
          text: t('sidebar.modeSwitcher.calendar'),
          attr: { type: 'button' }
        });
      }

      const calendarMainEl = calendarShellEl.createDiv({ cls: 'ofc-calendar-main' });

      // Add loading progress bar and floating status badge for background syncing when cache is populating
      const loadingBarEl = calendarMainEl.createDiv({ cls: 'ofc-calendar-loading-bar' });
      const syncBadgeEl = calendarMainEl.createDiv({ cls: 'ofc-calendar-sync-badge' });
      syncBadgeEl.createDiv({ cls: 'ofc-sync-spinner' });
      syncBadgeEl.createSpan({ text: t('ui.view.loading.syncing') });

      const hideLoadingIndicators = () => {
        loadingBarEl.addClass('is-hidden');
        syncBadgeEl.addClass('is-hidden');
      };

      if (cache.initialized) {
        hideLoadingIndicators();
      }

      const calendarEl = calendarMainEl.createDiv({ cls: 'ofc-calendar-container' });

      const applyObsidianSidebarMode = (nextMode: 'planner' | 'calendar') => {
        this.sidebarDisplayMode = nextMode;
        if (!isDockedView) {
          return;
        }
        const isPlanner = nextMode === 'planner';
        this.sidebarManager?.getSidebarEl().toggleClass('is-mode-hidden', !isPlanner);
        calendarMainEl.toggleClass('is-mode-hidden', isPlanner);
        sidebarModePlannerBtn?.toggleClass('is-active', isPlanner);
        sidebarModeCalendarBtn?.toggleClass('is-active', !isPlanner);
        if (!isPlanner && this.fullCalendarView) {
          window.requestAnimationFrame(() => {
            this.fullCalendarView?.updateSize();
          });
        }
      };

      if (isDockedView) {
        sidebarModePlannerBtn?.addEventListener('click', () => applyObsidianSidebarMode('planner'));
        sidebarModeCalendarBtn?.addEventListener('click', () =>
          applyObsidianSidebarMode('calendar')
        );
      }

      this.sidebarManager = new CalendarSidebarManager({
        plugin: this.plugin,
        shellEl: calendarShellEl,
        calendarEl: calendarEl,
        anchorEl: calendarMainEl,
        embeddedInObsidianSidebar: isDockedView,
        calendarApi: () => this.fullCalendarView,
        triggerResize: () => {
          if (this.fullCalendarView) {
            (
              this.fullCalendarView as unknown as {
                refreshResponsiveLayout?: () => void;
              }
            ).refreshResponsiveLayout?.();
            this.fullCalendarView.updateSize();
          }
        },
        gotoDate: (date: Date) => {
          this.navigateCalendarToDate(date);
        },
        getActiveDate: () => {
          return this.fullCalendarView?.getDate() || new Date();
        },
        onCreateTaskForDate: (date: Date) => {
          void this.launchCreateForDate(date);
        }
      });
      this.addChild(this.sidebarManager);

      if (isDockedView) {
        applyObsidianSidebarMode(this.sidebarDisplayMode);
      }

      this.registerDomEvent(
        calendarEl,
        'wheel',
        (event: WheelEvent) => {
          this.throttledZoom(event);
        },
        { passive: false }
      );

      this.registerDomEvent(
        calendarEl,
        'touchstart',
        (event: TouchEvent) => {
          this.zoomHandler.handleTouchStart(event);
        },
        { passive: true }
      );

      this.registerDomEvent(
        calendarEl,
        'touchmove',
        (event: TouchEvent) => {
          this.zoomHandler.handleTouchMove(event);
        },
        { passive: false }
      );

      this.registerDomEvent(
        calendarEl,
        'touchend',
        (event: TouchEvent) => {
          this.zoomHandler.handleTouchEnd(event);
        },
        { passive: true }
      );

      if (
        PluginState.getSettings().calendarSources.filter(
          (s: CalendarInfo) => s.type !== 'FOR_TEST_ONLY'
        ).length === 0
      ) {
        hideLoadingIndicators();
        renderOnboarding(this.plugin, calendarEl);
        return;
      }

      try {
        const allSources = cache.getAllEvents();
        const { sources, config: calendarConfig } = this.viewEnhancer.getEnhancedData(allSources);

        if (this.fullCalendarView) {
          this.fullCalendarView.destroy();
          this.fullCalendarView = null;
        }
        this.searchHandler.clearCaches();

        // LAZY LOAD THE CALENDAR RENDERER
        const { renderCalendar } = await import('./settings/sections/calendars/calendar');
        let currentViewType = '';

        const handleViewChange = () => {
          const newViewType = this.fullCalendarView?.view?.type || '';
          const wasTimeline = currentViewType.includes('resourceTimeline');
          const isTimeline = newViewType.includes('resourceTimeline');

          if (wasTimeline !== isTimeline) {
            if (isTimeline) {
              if (!this.timelineHandler.timelineResources) {
                const resources = this.timelineHandler.buildTimelineResources();
                this.fullCalendarView?.setOption('resources', resources);
                this.fullCalendarView?.setOption('resourcesInitiallyExpanded', false);
              }
              this.timelineHandler.addShadowEventsToView();
            } else {
              this.timelineHandler.removeShadowEventsFromView();
            }
          }

          this.zoomHandler.applyZoomForView(newViewType);
          currentViewType = newViewType;

          if (this.sidebarManager && this.fullCalendarView) {
            this.sidebarManager.notifyDateChange(this.fullCalendarView.getDate());
            const activeStart = this.fullCalendarView.view?.activeStart;
            const activeEnd = this.fullCalendarView.view?.activeEnd;
            if (activeStart && activeEnd) {
              this.sidebarManager.notifyDateRangeChange({ start: activeStart, end: activeEnd });
            }
          }
        };

        const renderConfig = resolveCalendarRenderConfig(
          calendarConfig,
          PluginState.getSettings(),
          {
            forceNarrow: isDockedView,
            onViewChange: handleViewChange,
            onDateSelect: (selectedDate: Date) => {
              this.sidebarManager?.notifyDateChange(selectedDate);
            },
            onDatesSet: ({ activeStart, activeEnd, currentDate, forceSelectDate }) => {
              if (!this.sidebarManager) {
                return;
              }
              this.sidebarManager.notifyDateRangeChange({ start: activeStart, end: activeEnd });
              if (forceSelectDate) {
                this.sidebarManager.notifyDateChange(currentDate);
                return;
              }
              const selected = this.sidebarManager.getSelectedDate();
              if (
                selected.getTime() < activeStart.getTime() ||
                selected.getTime() >= activeEnd.getTime()
              ) {
                const now = new Date();
                const nextSelected =
                  now.getTime() >= activeStart.getTime() && now.getTime() < activeEnd.getTime()
                    ? now
                    : currentDate;
                this.sidebarManager.notifyDateChange(nextSelected);
              }
            },
            initialView: calendarConfig.initialView,
            defaultDate: calendarConfig.defaultDate,
            slotMinTime: calendarConfig.slotMinTime,
            slotMaxTime: calendarConfig.slotMaxTime,
            allDaySlot: calendarConfig.allDaySlot,
            timeGridDayHeaderFormat: calendarConfig.timeGridDayHeaderFormat,
            weekends: calendarConfig.weekends,
            hiddenDays: calendarConfig.hiddenDays,
            dayMaxEvents: calendarConfig.dayMaxEvents,
            slotDuration: calendarConfig.slotDuration,
            slotLabelInterval: calendarConfig.slotLabelInterval,
            headerToolbar: calendarConfig.headerToolbar,
            footerToolbar: calendarConfig.footerToolbar,
            height: calendarConfig.height,
            weatherHide: calendarConfig.weatherHide,
            initialSearchQuery: this.searchHandler.eventSearchQuery,
            onSearchQueryChange: (query: string) => {
              this.searchHandler.eventSearchQuery = query;
              this.searchHandler.scheduleApplyFilter();
            },
            onEventsSet: () => {
              this.searchHandler.clearCaches();
              this.searchHandler.scheduleApplyFilter();
              this.sidebarManager?.notifyCacheUpdate();
            },
            onBlankView: liveCal => {
              const storeCount = PluginState.getCache().store.getAllEvents().length;
              const workspace = this.viewEnhancer?.getActiveWorkspace() ?? null;
              runBlankViewDiagnostic(liveCal, renderConfig, storeCount, workspace);
            },
            customButtons: {
              workspace: {
                text: this.uiHandler.getWorkspaceSwitcherText(),
                click: (ev?: MouseEvent) => {
                  if (ev) this.uiHandler.showWorkspaceSwitcher(ev);
                }
              },
              analysis: {
                text: t('ui.view.buttons.analysis'),
                click: () => this.uiHandler.activateChronoAnalyser()
              },
              addEvent: {
                text: `+ ${t('ui.view.toolbar.add')}`,
                click: () => {
                  const targetDate =
                    this.sidebarManager?.getSelectedDate() ||
                    this.fullCalendarView?.getDate() ||
                    new Date();
                  void this.launchCreateForDate(targetDate);
                }
              }
            },
            onAddForDate: (date: Date) => {
              void this.launchCreateForDate(date);
            },
            eventClick: info => {
              void this.interactionHandler.handleEventClick(info);
            },
            select: (start, end, allDay, viewType) =>
              this.interactionHandler.handleSelect(start, end, allDay, viewType),
            modifyEvent: (newEvent, oldEvent, newResource) =>
              this.interactionHandler.handleModifyEvent(newEvent, oldEvent, newResource),
            eventMouseOver: (event, eventEl, mouseEvent) => {
              try {
                const details = PluginState.getCache().store.getEventDetails(event.id);
                if (details) {
                  const payload = buildLinkedNoteHoverPayload({
                    app: this.app,
                    event: details.event,
                    locationPath: details.location?.path,
                    mouseEvent,
                    eventEl
                  });
                  if (payload) this.app.workspace.trigger('hover-link', payload);
                }
              } catch {
                // Swallow hover-link errors
              }
            },
            openContextMenuForEvent: async (e, mouseEvent) => {
              await openEventContextMenu(this.plugin, e, mouseEvent);
            },
            toggleTask: (eventApi, isDone) =>
              this.interactionHandler.handleToggleTask(eventApi, isDone),
            getRecurringInstanceState: eventApi =>
              this.interactionHandler.getRecurringTaskInstanceState(eventApi),
            dateRightClick: (date: Date, mouseEvent: MouseEvent) => {
              if (!this.dateNavigation && this.fullCalendarView) {
                this.dateNavigation = createDateNavigation(this.fullCalendarView, calendarEl);
              }
              this.dateNavigation?.showDateContextMenu(mouseEvent, date);
            },
            viewRightClick: (mouseEvent: MouseEvent, calendar: Calendar) => {
              if (!this.dateNavigation && this.fullCalendarView) {
                this.dateNavigation = createDateNavigation(this.fullCalendarView, calendarEl);
              }
              this.dateNavigation?.showViewContextMenu(mouseEvent, calendar);
            },
            eventDragStop: (eventApi, mouseEvent) => {
              void this.interactionHandler.handleEventDragStop(eventApi, mouseEvent);
            },
            drop: (taskId, date, allDay) => this.interactionHandler.handleDrop(taskId, date, allDay)
          }
        );
        this.renderConfig = renderConfig;

        this.fullCalendarView = await renderCalendar(calendarEl, sources, renderConfig);

        // Initialize shadow events if starting in timeline view
        currentViewType = this.fullCalendarView?.view?.type || '';
        if (currentViewType.includes('resourceTimeline')) {
          if (!this.timelineHandler.timelineResources) {
            const resources = this.timelineHandler.buildTimelineResources();
            this.fullCalendarView?.setOption('resources', resources);
            this.fullCalendarView?.setOption('resourcesInitiallyExpanded', false);
          }
          this.timelineHandler.addShadowEventsToView();
        }

        this.searchHandler.scheduleApplyFilter();

        PluginState.getInternalAPI().registerView(this);

        if (this.fullCalendarView && !this.dateNavigation) {
          this.dateNavigation = createDateNavigation(this.fullCalendarView, calendarEl);
        }
      } catch (err) {
        console.error('Full Calendar: Failed to render calendar UI', err);
        hideLoadingIndicators();
        const errorContainer = calendarMainEl.createDiv({ cls: 'ofc-calendar-error-container' });
        errorContainer.createEl('h3', { text: t('ui.view.errors.renderFailed') });
        errorContainer.createEl('p', { text: String(err) });
        const retryBtn = errorContainer.createEl('button', {
          text: t('sidebar.agent.retry'),
          cls: 'mod-cta'
        });
        retryBtn.addEventListener('click', () => {
          void this.onOpen();
        });
        return;
      }

      this.registerDomEvent(this.containerEl, 'mouseenter', () => {
        PluginState.getProviderRegistry().revalidateRemoteCalendars();
      });

      if (this.callback) {
        PluginState.getCache().off('update', this.callback);
        this.callback = null;
      }

      this.callback = PluginState.getCache().on('update', info => {
        hideLoadingIndicators();
        if (!this.viewEnhancer || !this.fullCalendarView) {
          return;
        }

        if (info.type === 'resync') {
          if (this.pendingSourceUpdateRaf !== null) {
            window.cancelAnimationFrame(this.pendingSourceUpdateRaf);
            this.pendingSourceUpdateRaf = null;
          }
          this.pendingAffectedCalendars.clear();
          this.updateAllSources = false;
          this.refreshEventSourcesFromCache();
          return;
        }

        if (info.type === 'events') {
          if (info.affectedCalendars && info.affectedCalendars.length > 0) {
            info.affectedCalendars.forEach(id => this.pendingAffectedCalendars.add(id));
          } else {
            this.updateAllSources = true;
          }
        }

        if (this.fullCalendarView && this.pendingSourceUpdateRaf === null) {
          this.pendingSourceUpdateRaf = window.requestAnimationFrame(() => {
            this.pendingSourceUpdateRaf = null;
            if (!this.fullCalendarView || !this.viewEnhancer) {
              return;
            }

            this.viewEnhancer.updateSettings(PluginState.getSettings());
            const allCachedSources = PluginState.getCache().getAllEvents();
            const { sources } = this.viewEnhancer.getEnhancedData(allCachedSources);

            const fullCalendarView = this.fullCalendarView;
            const updateStartTime = performance.now();
            LoadDebugProfiler.pushContext('FullCalendar DOM Event Source Update');
            const affectedList = Array.from(this.pendingAffectedCalendars);
            const isFullReset = this.updateAllSources || affectedList.length === 0;

            try {
              if (!isFullReset) {
                affectedList.forEach(calendarId => {
                  const oldSource = fullCalendarView.getEventSourceById(calendarId);
                  if (oldSource) {
                    oldSource.remove();
                  }
                  const newSource = sources.find(
                    s => typeof s === 'object' && s !== null && 'id' in s && s.id === calendarId
                  );
                  if (newSource) {
                    fullCalendarView.addEventSource(newSource);
                  }
                });
              } else {
                fullCalendarView.removeAllEventSources();
                sources.forEach(source => fullCalendarView.addEventSource(source));
              }

              this.pendingAffectedCalendars.clear();
              this.updateAllSources = false;

              this.searchHandler.clearCaches();
              this.searchHandler.scheduleApplyFilter();
            } finally {
              LoadDebugProfiler.popContext();
            }

            const updateDuration = performance.now() - updateStartTime;
            if (updateDuration >= 50) {
              LoadDebugProfiler.recordFreeze(
                'FullCalendar DOM Event Source Update',
                updateDuration,
                `Affected calendars: ${isFullReset ? 'All' : affectedList.join(', ')}`
              );
            }

            const viewType = fullCalendarView.view?.type;
            if (viewType && viewType.includes('resourceTimeline')) {
              this.timelineHandler.addShadowEventsToView();
            }
          });
        }
      });

      this.refreshEventSourcesFromCache();

      // Non-blocking background initialization for Bases filter and event cache population
      void (async () => {
        try {
          if (this.viewEnhancer) {
            await this.viewEnhancer.loadBasesFilter();
            this.refreshEventSourcesFromCache();
          }
          if (!cache.initialized) {
            await cache.populate();
          }
        } catch (e) {
          console.warn('Full Calendar: Non-blocking cache populate exception', e);
        } finally {
          hideLoadingIndicators();
        }
      })();
    })();
  }

  onResize(): void {
    if (this.fullCalendarView) {
      const fullCalendarView = this.fullCalendarView;
      window.requestAnimationFrame(() => {
        fullCalendarView.render();
      });
    }
  }

  onunload(): void {
    if (this.pendingSourceUpdateRaf !== null) {
      window.cancelAnimationFrame(this.pendingSourceUpdateRaf);
      this.pendingSourceUpdateRaf = null;
    }
    PluginState.getInternalAPI().unregisterView(this);
    this.searchHandler.onunload();
    if (this.fullCalendarView) {
      this.fullCalendarView.destroy();
      this.fullCalendarView = null;
    }
    if (this.dateNavigation) {
      this.dateNavigation.destroy();
      this.dateNavigation = null;
    }
    if (this.sidebarManager) {
      this.removeChild(this.sidebarManager);
      this.sidebarManager = null;
    }
    if (this.callback) {
      PluginState.getCache().off('update', this.callback);
      this.callback = null;
    }
  }
}
