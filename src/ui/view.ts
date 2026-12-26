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

import type { Calendar, EventApi } from '@fullcalendar/core';

import './calendar/styles/calendar.css';
import FullCalendarPlugin from '../main';
import { renderOnboarding } from './onboard';
import { CalendarInfo } from '../types';
import { UpdateViewCallback } from '../core/EventCache';
import { t } from '../features/i18n/i18n';
import { runWhenIdle } from '../utils/async';
import { LoadDebugProfiler } from '../utils/LoadDebugProfiler';

import { ViewEnhancer } from '../core/ViewEnhancer';
import { isResourceTimelineView } from './calendar/views/ViewRegistry';
import { createDateNavigation, DateNavigation } from '../features/navigation/DateNavigation';
import { openEventContextMenu } from './context/EventContextMenuBuilder';
import { KeyboardController } from '../features/keyboard/KeyboardController';
import type { KeyboardHost } from '../features/keyboard/actions';
import { getKeyboardSettings } from '../features/keyboard/keyboardSettings';
import { triggerCoarseJump } from './settings/sections/calendars/calendarToolbar';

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
import { replaceAllEventSourcesBatched } from './calendar/utils';
import { buildLinkedNoteHoverPayload } from '../features/linked-notes/linkedNoteHover';
import { CalendarSidebarManager } from '../features/calendar-sidebar';
import { AgentGhostOverlayController } from '../features/agent-ghosts';
import { openAgentSidebarLeaf } from '../features/agent/ui/openAgentSidebar';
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

export class CalendarView extends ItemView implements ViewContext, KeyboardHost {
  plugin: FullCalendarPlugin;
  inSidebar: boolean;
  fullCalendarView: Calendar | null = null;
  callback: UpdateViewCallback | null = null;
  viewEnhancer: ViewEnhancer | null = null;
  public isMounting = false;
  private hasRegisteredMouseEnter = false;
  private hasRegisteredZoomEvents = false;
  private pendingResizeRaf: number | null = null;
  private dateNavigation: DateNavigation | null = null;
  private throttledZoom: (event: WheelEvent) => void;

  // Handlers
  private zoomHandler: ViewZoomHandler;
  private searchHandler: ViewSearchHandler;
  private timelineHandler: ViewTimelineHandler;
  private uiHandler: ViewUIHandler;
  private interactionHandler: ViewEventInteractionHandler;
  private settingsHandler: ViewSettingsHandler;
  private keyboard: KeyboardController;
  private sidebarManager: CalendarSidebarManager | null = null;
  private renderedStoreRevision = -1;
  private openGeneration = 0;
  public isUnloaded = false;
  private ghostOverlayController: AgentGhostOverlayController | null = null;

  private renderConfig: ResolvedCalendarProps | null = null;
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
    this.keyboard = new KeyboardController(this);
    this.addChild(this.keyboard);
  }

  // Implementation of KeyboardHost
  public get rootEl(): HTMLElement {
    return this.contentEl;
  }

  public isActive(): boolean {
    return this.app.workspace.getActiveViewOfType(CalendarView) === this;
  }

  public getCalendar(): Calendar | null {
    return this.fullCalendarView;
  }

  public showWorkspaceSwitcher(ev?: MouseEvent): void {
    this.uiHandler.showWorkspaceSwitcher(ev);
  }

  public openAnalysis(): Promise<void> {
    return this.uiHandler.activateChronoAnalyser();
  }

  public showDateNavigation(ev: MouseEvent): void {
    if (!this.dateNavigation && this.fullCalendarView) {
      this.dateNavigation = createDateNavigation(this.fullCalendarView, this.contentEl);
    }
    this.dateNavigation?.showNavigationMenu(ev);
  }

  public triggerCoarseJump(direction: -1 | 1): boolean {
    if (!this.fullCalendarView) return false;
    triggerCoarseJump(this.fullCalendarView, direction, this.renderConfig ?? undefined);
    return true;
  }

  public stepZoom(direction: 1 | -1): boolean {
    return this.zoomHandler.stepZoom(direction);
  }

  public isCockpitAvailable(): boolean {
    return this.sidebarManager !== null;
  }

  public setCockpitCollapsed(collapsed: boolean): boolean {
    if (!this.sidebarManager) return false;
    this.sidebarManager.setCollapsed(collapsed);
    return true;
  }

  public toggleCockpit(): boolean {
    if (!this.sidebarManager) return false;
    this.sidebarManager.toggleCollapse();
    return true;
  }

  public modifyEvent(newEvent: EventApi, oldEvent: EventApi): Promise<boolean> {
    return this.interactionHandler.handleModifyEvent(newEvent, oldEvent);
  }

  public runKeyboardAction(id: string): boolean {
    return this.keyboard.runAction(id);
  }

  // Implementation of ViewContext
  public async refreshView(): Promise<void> {
    await this.onOpen();
  }

  public refreshEventSources(): void {
    this.refreshEventSourcesFromCache();
  }

  public getBaselineSlotOptions() {
    if (!this.renderConfig) {
      return null;
    }
    return {
      slotDuration: this.renderConfig.slotDuration,
      slotLabelInterval: this.renderConfig.slotLabelInterval,
      snapDuration: this.renderConfig.snapDuration
    };
  }

  public resetZoom(options?: { keepMultiDayTimelineZoom?: boolean }): void {
    this.zoomHandler.resetZoom(options);
  }

  public applyZoomForCurrentView(): void {
    const viewType = this.fullCalendarView?.view?.type;
    if (viewType) {
      this.zoomHandler.applyZoomForView(viewType);
    }
  }

  getIcon(): string {
    return 'calendar-glyph';
  }

  getViewType() {
    return this.inSidebar ? FULL_CALENDAR_SIDEBAR_VIEW_TYPE : FULL_CALENDAR_VIEW_TYPE;
  }

  getDisplayText() {
    return this.inSidebar ? 'Full Calendar' : 'Calendar';
  }

  private refreshEventSourcesFromCache(): void {
    if (!this.viewEnhancer || !this.fullCalendarView) {
      return;
    }
    const fullCalendarView = this.fullCalendarView;

    this.viewEnhancer.updateSettings(PluginState.getSettings());
    const cache = PluginState.getCache();
    const allCachedSources = cache.getAllEvents();
    const { sources } = this.viewEnhancer.getEnhancedData(allCachedSources);

    replaceAllEventSourcesBatched(fullCalendarView, sources);
    this.renderedStoreRevision = cache.storeRevision;

    const viewType = fullCalendarView.view?.type;
    if (isResourceTimelineView(viewType)) {
      this.timelineHandler.addShadowEventsToView();
    }

    this.searchHandler.clearCaches();
    this.searchHandler.scheduleApplyFilter();
    this.sidebarManager?.notifyCacheUpdate();
    this.ghostOverlayController?.syncAfterEventSourceReset();
  }

  /**
   * Called when the view is opened or re-focused.
   */
  onOpen(): Promise<void> {
    return (async () => {
      const gen = ++this.openGeneration;
      this.isUnloaded = false;
      this.isMounting = true;
      this.settingsHandler.consumePendingUpdateDuringMount();
      try {
        const cache = PluginState.getCache();
        if (!cache) {
          showNotice(t('ui.view.errors.cacheNotLoaded'));
          return;
        }

        if (this.pendingResizeRaf !== null) {
          window.cancelAnimationFrame(this.pendingResizeRaf);
          this.pendingResizeRaf = null;
        }
        if (this.pendingSourceUpdateRaf !== null) {
          window.cancelAnimationFrame(this.pendingSourceUpdateRaf);
          this.pendingSourceUpdateRaf = null;
        }
        this.pendingAffectedCalendars.clear();
        this.updateAllSources = false;
        if (this.callback) {
          cache.off('update', this.callback);
          this.callback = null;
        }
        if (this.fullCalendarView) {
          this.fullCalendarView.destroy();
          this.fullCalendarView = null;
        }
        if (this.dateNavigation) {
          this.dateNavigation.destroy();
          this.dateNavigation = null;
        }
        this.timelineHandler.resetState();
        this.zoomHandler.resetZoom();

        this.viewEnhancer = new ViewEnhancer(PluginState.getSettings());

        const container = this.contentEl;
        container.empty();
        container.addClass('ofc-calendar-view-container');
        const calendarShellEl = container.createDiv({ cls: 'ofc-calendar-shell' });

        // Add loading progress bar and floating status badge for background syncing when cache is populating
        const loadingBarEl = calendarShellEl.createDiv({ cls: 'ofc-calendar-loading-bar' });
        const syncBadgeEl = calendarShellEl.createDiv({ cls: 'ofc-calendar-sync-badge' });
        syncBadgeEl.createDiv({ cls: 'ofc-sync-spinner' });
        syncBadgeEl.createSpan({ text: t('ui.view.syncingEvents') });

        const hideLoadingIndicators = () => {
          loadingBarEl.addClass('is-hidden');
          syncBadgeEl.addClass('is-hidden');
        };

        if (cache.initialized && !cache.isPopulating) {
          hideLoadingIndicators();
        }

        if (this.sidebarManager) {
          this.removeChild(this.sidebarManager);
          this.sidebarManager = null;
        }
        if (this.ghostOverlayController) {
          this.removeChild(this.ghostOverlayController);
          this.ghostOverlayController = null;
        }

        const calendarEl = calendarShellEl.createDiv({ cls: 'ofc-calendar-container' });

        const attachGhostOverlay = () => {
          const agentManager = this.plugin.agentManager;
          if (
            this.isUnloaded ||
            gen !== this.openGeneration ||
            !agentManager ||
            this.ghostOverlayController
          ) {
            return;
          }
          const controller = new AgentGhostOverlayController({
            calendarContainerEl: calendarEl,
            calendarApi: () => this.fullCalendarView,
            engine: agentManager.engine,
            bridge: agentManager.bridge,
            getSettings: () => PluginState.getSettings(),
            onShowInChat: (proposalId, panelId) => {
              const visibleChatCard = Array.from(
                calendarShellEl.ownerDocument.querySelectorAll<HTMLElement>(
                  '.ofc-calendar-sidebar .ofc-agent-sidebar-messages .ofc-proposal-card'
                )
              ).find(el => {
                if (el.closest('.ofc-calendar-sidebar.is-collapsed')) return false;
                if (el.offsetParent === null) return false;
                const rect = el.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
              });
              if (visibleChatCard) {
                this.plugin.agentManager?.engine.notifyProposalFocus(proposalId, 'chat', panelId);
                return;
              }
              void openAgentSidebarLeaf(this.app).then(() => {
                this.plugin.agentManager?.engine.notifyProposalFocus(proposalId, 'chat', panelId);
              });
            },
            fallbackEventClick: info => this.interactionHandler.handleEventClick(info)
          });
          this.ghostOverlayController = controller;
          this.addChild(controller);
          if (this.fullCalendarView) {
            controller.sync();
          }
        };

        if (this.plugin.agentManager) {
          attachGhostOverlay();
        } else if (typeof this.plugin.ensureManagersInitialized === 'function') {
          void this.plugin.ensureManagersInitialized().then(attachGhostOverlay);
        }

        if (!this.inSidebar && PluginState.getSettings().sidebarConfig?.enabled !== false) {
          this.sidebarManager = new CalendarSidebarManager({
            plugin: this.plugin,
            shellEl: calendarShellEl,
            calendarEl: calendarEl,
            calendarApi: () => this.fullCalendarView,
            triggerResize: () => {
              if (this.fullCalendarView) {
                this.fullCalendarView.updateSize();
              }
            },
            gotoDate: (date: Date) => {
              if (this.fullCalendarView) {
                this.fullCalendarView.gotoDate(date);
              }
            },
            getActiveDate: () => {
              return this.fullCalendarView?.getDate() || new Date();
            }
          });
          this.addChild(this.sidebarManager);
        }

        if (!this.hasRegisteredZoomEvents) {
          this.hasRegisteredZoomEvents = true;
          const isInsideCalendar = (event: Event): boolean => {
            const target = event.target;
            return target instanceof Element && Boolean(target.closest('.ofc-calendar-container'));
          };
          this.registerDomEvent(
            this.contentEl,
            'wheel',
            (event: WheelEvent) => {
              if (isInsideCalendar(event)) {
                this.throttledZoom(event);
              }
            },
            { passive: false }
          );
          this.registerDomEvent(
            this.contentEl,
            'touchstart',
            (event: TouchEvent) => {
              if (isInsideCalendar(event)) {
                this.zoomHandler.handleTouchStart(event);
              }
            },
            { passive: true }
          );
          this.registerDomEvent(
            this.contentEl,
            'touchmove',
            (event: TouchEvent) => {
              if (isInsideCalendar(event)) {
                this.zoomHandler.handleTouchMove(event);
              }
            },
            { passive: false }
          );
          this.registerDomEvent(
            this.contentEl,
            'touchend',
            (event: TouchEvent) => {
              if (isInsideCalendar(event)) {
                this.zoomHandler.handleTouchEnd(event);
              }
            },
            { passive: true }
          );
        }

        if (
          PluginState.getSettings().calendarSources.filter(
            (s: CalendarInfo) => s.type !== 'FOR_TEST_ONLY'
          ).length === 0
        ) {
          hideLoadingIndicators();
          renderOnboarding(this.plugin, calendarEl);
          if (this.settingsHandler.consumePendingUpdateDuringMount()) {
            void this.refreshView();
          }
          return;
        }

        try {
          if (this.viewEnhancer.getActiveWorkspace()?.basisQueryPath) {
            await this.viewEnhancer.loadBasesFilter();
            if (this.isUnloaded || gen !== this.openGeneration) {
              return;
            }
          }
          const initialStoreRevision = cache.storeRevision;
          const allSources = cache.getAllEvents();
          const { sources, config: calendarConfig } = this.viewEnhancer.getEnhancedData(allSources);
          this.renderedStoreRevision = initialStoreRevision;

          this.searchHandler.clearCaches();

          // LAZY LOAD THE CALENDAR RENDERER
          const { renderCalendar } = await import('./settings/sections/calendars/calendar');
          if (this.isUnloaded || gen !== this.openGeneration) {
            return;
          }
          let currentViewType = '';

          const handleViewChange = () => {
            const newViewType = this.fullCalendarView?.view?.type || '';
            const wasTimeline = isResourceTimelineView(currentViewType);
            const isTimeline = isResourceTimelineView(newViewType);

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

            syncSidebarDateState();
          };

          const syncSidebarDateState = () => {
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
              forceNarrow: this.inSidebar,
              shouldSkipKeyboardNavigation: () => getKeyboardSettings().enabled,
              onViewChange: handleViewChange,
              initialSearchQuery: this.searchHandler.eventSearchQuery,
              onSearchQueryChange: (query: string) => {
                this.searchHandler.eventSearchQuery = query;
                this.searchHandler.scheduleApplyFilter();
              },
              onEventsSet: () => {
                if (this.searchHandler.isApplyingFilter) {
                  return;
                }
                this.searchHandler.scheduleApplyFilter();
                this.sidebarManager?.notifyCacheUpdate();
                this.ghostOverlayController?.handleEventsSet();
              },
              onEventDidMount: (event, el) => {
                this.keyboard.registerEventEl(event, el);
                this.ghostOverlayController?.handleEventDidMount(event, el);
              },
              onDatesSet: () => {
                this.ghostOverlayController?.handleDatesSet();
                syncSidebarDateState();
              },
              onBlankView: liveCal => {
                const liveCache = PluginState.getCache();
                if (
                  !liveCache.initialized ||
                  liveCache.isPopulating ||
                  this.pendingSourceUpdateRaf !== null ||
                  this.renderedStoreRevision !== liveCache.storeRevision
                ) {
                  return;
                }
                const storeCount = liveCache.store.eventCount;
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
                }
              },
              eventClick: info => {
                if (this.ghostOverlayController?.handleEventClick(info)) {
                  return;
                }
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
              drop: (taskId, date, allDay) =>
                this.interactionHandler.handleDrop(taskId, date, allDay)
            }
          );
          this.renderConfig = renderConfig;
          this.settingsHandler.recordMountedState(PluginState.getSettings(), renderConfig);

          const fcRootEl = calendarEl.createDiv({ cls: 'ofc-calendar-fc-root' });
          const mountedCalendar = await renderCalendar(fcRootEl, sources, renderConfig);
          if (this.isUnloaded || gen !== this.openGeneration) {
            mountedCalendar.destroy();
            return;
          }
          this.fullCalendarView = mountedCalendar;
          this.isMounting = false;
          (this.ghostOverlayController as AgentGhostOverlayController | null)?.sync();

          // Initialize shadow events if starting in timeline view
          currentViewType = this.fullCalendarView?.view?.type || '';
          if (isResourceTimelineView(currentViewType)) {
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
            this.dateNavigation = createDateNavigation(this.fullCalendarView, fcRootEl);
          }
        } catch (err) {
          console.error('Full Calendar: Failed to render calendar UI', err);
          hideLoadingIndicators();
          const errorContainer = calendarShellEl.createDiv({ cls: 'ofc-calendar-error-container' });
          errorContainer.createEl('h3', { text: t('ui.view.unableToRender') });
          errorContainer.createEl('p', { text: String(err) });
          const retryBtn = errorContainer.createEl('button', {
            text: t('global.retry'),
            cls: 'mod-cta'
          });
          retryBtn.addEventListener('click', () => {
            void this.onOpen();
          });
          if (this.settingsHandler.consumePendingUpdateDuringMount()) {
            void this.refreshView();
          }
          return;
        }

        if (!this.hasRegisteredMouseEnter) {
          this.hasRegisteredMouseEnter = true;
          this.registerDomEvent(this.containerEl, 'mouseenter', () => {
            PluginState.getProviderRegistry().revalidateRemoteCalendars();
          });
        }

        if (this.callback) {
          PluginState.getCache().off('update', this.callback);
          this.callback = null;
        }

        this.callback = PluginState.getCache().on('update', info => {
          if (!PluginState.getCache().isPopulating) {
            hideLoadingIndicators();
          }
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
          } else if (info.type === 'calendar') {
            this.pendingAffectedCalendars.add(info.calendar.id);
          }

          if (this.fullCalendarView && this.pendingSourceUpdateRaf === null) {
            this.pendingSourceUpdateRaf = window.requestAnimationFrame(() => {
              this.pendingSourceUpdateRaf = null;
              if (!this.fullCalendarView || !this.viewEnhancer) {
                return;
              }

              this.viewEnhancer.updateSettings(PluginState.getSettings());
              const cache = PluginState.getCache();
              const fullCalendarView = this.fullCalendarView;
              const updateStartTime = performance.now();
              LoadDebugProfiler.pushContext('FullCalendar DOM Event Source Update');
              const affectedList = Array.from(this.pendingAffectedCalendars);
              const isFullReset = this.updateAllSources || affectedList.length === 0;

              const targetShadowIds = isFullReset ? undefined : new Set(affectedList);
              try {
                if (!isFullReset) {
                  const subsetCachedSources = cache.getEventsForCalendars(affectedList);
                  const { sources } = this.viewEnhancer.getEnhancedData(subsetCachedSources, {
                    suppressUnavailableNotice: true
                  });
                  fullCalendarView.batchRendering(() => {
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
                  });
                  this.renderedStoreRevision = cache.storeRevision;
                } else {
                  const allCachedSources = cache.getAllEvents();
                  const { sources } = this.viewEnhancer.getEnhancedData(allCachedSources);
                  replaceAllEventSourcesBatched(fullCalendarView, sources);
                  this.ghostOverlayController?.syncAfterEventSourceReset();
                  this.renderedStoreRevision = cache.storeRevision;
                }

                this.pendingAffectedCalendars.clear();
                this.updateAllSources = false;

                this.searchHandler.clearCaches();
                this.searchHandler.scheduleApplyFilter();
                this.sidebarManager?.notifyCacheUpdate();
              } finally {
                LoadDebugProfiler.popContext('FullCalendar DOM Event Source Update');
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
              if (isResourceTimelineView(viewType)) {
                this.timelineHandler.addShadowEventsToView(targetShadowIds);
              }
            });
          }
        });

        if (this.settingsHandler.consumePendingUpdateDuringMount()) {
          void this.refreshView();
          return;
        }

        if (cache.storeRevision !== this.renderedStoreRevision) {
          this.refreshEventSourcesFromCache();
        }

        // Non-blocking background initialization for event cache population.
        // Yield a frame + idle turn before heavy hydration when uninitialized so
        // Obsidian finishes loadCSS() and initial .fc-view-harness paint first.
        void (async () => {
          try {
            if (
              !cache.initialized &&
              !(typeof process !== 'undefined' && process.env.NODE_ENV === 'test')
            ) {
              await new Promise<void>(resolve => {
                if (typeof window.requestAnimationFrame !== 'undefined') {
                  window.requestAnimationFrame(() => runWhenIdle(resolve, 150));
                } else {
                  runWhenIdle(resolve, 150);
                }
              });
            }
            while (
              !this.isUnloaded &&
              gen === this.openGeneration &&
              (!cache.initialized || cache.isPopulating)
            ) {
              await cache.populate();
            }
          } catch (e) {
            console.warn('Full Calendar: Non-blocking cache populate exception', e);
          } finally {
            if (!cache.isPopulating) {
              hideLoadingIndicators();
            }
          }
        })();
      } finally {
        if (gen === this.openGeneration) {
          this.isMounting = false;
        }
      }
    })();
  }

  onResize(): void {
    if (this.fullCalendarView) {
      const fullCalendarView = this.fullCalendarView;
      if (this.pendingResizeRaf !== null) {
        window.cancelAnimationFrame(this.pendingResizeRaf);
      }
      this.pendingResizeRaf = window.requestAnimationFrame(() => {
        this.pendingResizeRaf = null;
        if (!this.isUnloaded && this.fullCalendarView === fullCalendarView) {
          fullCalendarView.render();
        }
      });
    }
  }

  onunload(): void {
    this.isUnloaded = true;
    this.openGeneration++;
    this.settingsHandler.unregister();
    this.timelineHandler.cancelPendingShadowEvents();
    if (this.pendingResizeRaf !== null) {
      window.cancelAnimationFrame(this.pendingResizeRaf);
      this.pendingResizeRaf = null;
    }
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
    if (this.ghostOverlayController) {
      this.removeChild(this.ghostOverlayController);
      this.ghostOverlayController = null;
    }
    if (this.callback) {
      PluginState.getCache().off('update', this.callback);
      this.callback = null;
    }
  }
}
