/**
 * @file calendar.ts
 * @brief A wrapper for initializing and rendering the FullCalendar.js library.
 *
 * @description
 * This file provides the `renderCalendar` function, which acts as the orchestrator
 * for creating a `Calendar` instance from the `@fullcalendar/core` library. It wires
 * together toolbar controls, interactive event handlers, gestures, and decorators.
 *
 * @exports renderCalendar
 *
 * @license See LICENSE.md
 */

import type {
  Calendar,
  CalendarOptions,
  EventApi,
  EventClickArg,
  EventSourceInput,
  PluginDef
} from '@fullcalendar/core';

import { activeDocument, Platform } from 'obsidian';
import type { RecurringInstanceState } from '../../../../providers/Provider';
import type { AllDaySlotMode, EnglishDateFormatMode } from '../../../../types/settings';
import {
  resolveAllDaySlotState,
  syncMutableRenderConfig
} from '../../../calendar/CalendarViewConfigResolver';
import {
  buildTimeFormatOptions,
  loadFullCalendarLocale,
  resolveLiveEnglishLocale
} from '../../../calendar/calendarLocale';
import {
  applyResolvedSlotOptionsToCalendar,
  resolveViewSlotOptions
} from '../../../calendar/calendarSlotConfig';
import { createDateNavigation } from '../../../../features/navigation/DateNavigation';
import {
  patchRRuleTimezoneExpansion,
  resolveEffectiveTimezone,
  type RRulePluginLike
} from '../../../../features/timezone/Timezone';
import { i18n } from '../../../../features/i18n/i18n';
import {
  areKeyboardHintsVisible,
  registerKeyboardController,
  unregisterKeyboardController
} from '../../../../features/keyboard/keyboardSettings';
import {
  buildCalendarViews,
  buildCustomButtons,
  createToolbarSearchController,
  getToolbarLayout,
  MOBILE_BREAKPOINT,
  syncRollingTodayButtonState,
  triggerCoarseJump,
  updateNavigationButtonTooltips,
  type ToolbarMode
} from './calendarToolbar';
import {
  isDayGridView,
  isResourceTimelineView,
  pickViewSpans,
  sanitizeViewForCategorization,
  type ViewSpanSettings
} from '../../../calendar/views/ViewRegistry';
import {
  attachTaskCheckbox,
  createCalendarChildElement,
  createEventHighlightManager,
  createMobileAgendaManager,
  createMonthDayInteractionController,
  formatDateKeyInZone,
  getEventInstanceKey,
  setupCalendarNavigationGestures
} from './calendarInteractions';
import { attachListEventLocation } from './calendarEventLocation';
import {
  ENDED_EVENT_CLASS,
  getTimedEventEndMs,
  isTimedEventEnded,
  rekeyMovedEventElements,
  stampEndedEventElement
} from './calendarEventTiming';
import { createWeatherDecorator } from './calendarWeather';
import { createDailyNoteLinks } from './calendarDailyNoteLinks';
import {
  getNowInTimezone,
  resolveDateAnchor
} from '../../../../features/common/date/DateAnchorResolver';
import { DEFAULT_FC_EVENT_ORDER } from './calendarEventOrder';

export interface ExtraRenderProps extends ViewSpanSettings {
  eventOrder?: CalendarOptions['eventOrder'];
  eventClick?: (info: EventClickArg) => void;
  customButtons?: {
    [key: string]: {
      text: string;
      click: (ev?: MouseEvent) => void | Promise<void>;
    };
  };

  select?: (startDate: Date, endDate: Date, allDay: boolean, viewType: string) => Promise<void>;
  modifyEvent?: (event: EventApi, oldEvent: EventApi, newResource?: string) => Promise<boolean>;
  eventMouseOver?: (event: EventApi, el: HTMLElement, mouseEvent: MouseEvent) => void;
  firstDay?: number;
  initialView?: { desktop: string; mobile: string };
  timeFormat24h?: boolean;
  openContextMenuForEvent?: (event: EventApi, mouseEvent: MouseEvent) => Promise<void>;
  toggleTask?: (event: EventApi, isComplete: boolean) => Promise<boolean>;
  getRecurringInstanceState?: (event: EventApi) => Promise<RecurringInstanceState | null>;
  dateRightClick?: (date: Date, mouseEvent: MouseEvent) => void;
  viewRightClick?: (mouseEvent: MouseEvent, calendar: Calendar) => void;
  eventDragStop?: (event: EventApi, mouseEvent: MouseEvent) => void;
  forceNarrow?: boolean;
  resources?: { id: string; title: string; eventColor?: string }[];
  onViewChange?: () => void;
  businessHours?: boolean | object;
  drop?: (taskId: string, date: Date, allDay: boolean) => Promise<void>;
  timeZone?: string;

  slotMinTime?: string;
  slotMaxTime?: string;
  slotDuration?: string;
  slotLabelInterval?: string;
  snapDuration?: string;
  allowExplicitTimelineSlot?: boolean;
  allDaySlot?: boolean;
  allDaySlotMode?: AllDaySlotMode;
  timeGridDayHeaderFormat?: string;
  englishDateFormat?: EnglishDateFormatMode;
  weekends?: boolean;
  weekNumbers?: boolean;
  hiddenDays?: number[];
  dayMaxEvents?: number | boolean;
  highlightCurrentOrNextEvent?: boolean;
  dimEndedEvents?: boolean;
  onSearchQueryChange?: (query: string) => void;
  initialSearchQuery?: string;
  onEventsSet?: () => void;
  onEventDidMount?: (event: EventApi, el: HTMLElement) => void;
  onDatesSet?: (activeStart: Date, activeEnd: Date) => void;
  onBlankView?: (cal: Calendar) => void;
  shouldSkipKeyboardNavigation?: () => boolean;
  headerToolbar?: false | object;
  footerToolbar?: false | object;
  height?: 'auto' | number | 'parent';
  weatherHide?: boolean;
  openDailyNoteOnDateClick?: boolean;
  defaultDate?: string;
}

export async function renderCalendar(
  containerEl: HTMLElement,
  eventSources: EventSourceInput[],
  settings?: ExtraRenderProps & { enableAdvancedCategorization?: boolean }
): Promise<Calendar> {
  const interactionDocument = activeDocument ?? containerEl.ownerDocument;
  const mirrorParent = (activeDocument ?? containerEl.ownerDocument).body;

  // Load FullCalendar locale (dynamic import for non-English UIs, BCP-47 string for English).
  const loadedLocale = await loadFullCalendarLocale({
    englishDateFormat: settings?.englishDateFormat
  });
  let currentIntlLocale = loadedLocale.intlLocale;
  let currentFcLocale = loadedLocale.fcLocale;

  const [core, list, rrule, daygrid, timegrid, interaction, luxon] = await Promise.all([
    import('@fullcalendar/core'),
    import('@fullcalendar/list'),
    import('@fullcalendar/rrule'),
    import('@fullcalendar/daygrid'),
    import('@fullcalendar/timegrid'),
    import('@fullcalendar/interaction'),
    import('@fullcalendar/luxon3')
  ]);

  const showResourceViews = !!settings?.enableAdvancedCategorization;
  const resourceTimeline = showResourceViews
    ? await import('@fullcalendar/resource-timeline')
    : null;

  const getResponsiveWidth = (): number => {
    const measuredWidth = containerEl.getBoundingClientRect().width || containerEl.clientWidth;
    return measuredWidth > 0 ? measuredWidth : window.innerWidth;
  };

  const computeIsNarrow = (): boolean =>
    !!settings?.forceNarrow || Platform.isPhone || getResponsiveWidth() < MOBILE_BREAKPOINT;

  let isNarrow = computeIsNarrow();
  let isDestroyed = false;
  const ownHeight = containerEl.style.height;
  const layoutItemHeight =
    containerEl.closest<HTMLElement>('.ofc-layout-view-item')?.style.height ?? '';
  const hasExplicitEmbeddedHeight =
    (!!ownHeight && ownHeight !== 'auto') || (!!layoutItemHeight && layoutItemHeight !== 'auto');
  const isAutoHeight =
    settings?.height === 'auto' ||
    (containerEl.classList.contains('ofc-embedded-calendar-container') &&
      !hasExplicitEmbeddedHeight);

  containerEl.classList.add('ofc-calendar-render-host');
  containerEl.classList.toggle('ofc-calendar-height-auto', isAutoHeight);
  containerEl.classList.toggle('ofc-is-narrow', isNarrow);
  containerEl.classList.toggle('ofc-has-week-numbers', Boolean(settings?.weekNumbers));

  const existingMount = containerEl.querySelector<HTMLElement>(':scope > .ofc-fc-mount');
  if (existingMount) {
    existingMount.remove();
  }
  const fcMountEl = createCalendarChildElement(containerEl, 'div', { cls: 'ofc-fc-mount' });

  // Apply RRULE monkeypatch on every render to capture the latest settings.timeZone.
  {
    const rrulePlugin = ((rrule as unknown as { default?: RRulePluginLike }).default ||
      rrule) as unknown as RRulePluginLike;

    patchRRuleTimezoneExpansion(rrulePlugin, resolveEffectiveTimezone(settings?.timeZone));
  }

  const {
    eventClick,
    select,
    modifyEvent,
    eventMouseOver,
    openContextMenuForEvent,
    toggleTask,
    getRecurringInstanceState,
    dateRightClick,
    viewRightClick,
    eventDragStop,
    customButtons,
    resources,
    onViewChange,
    businessHours,
    drop,
    onSearchQueryChange,
    initialSearchQuery,
    onEventsSet,
    onEventDidMount,
    onDatesSet,
    onBlankView,
    shouldSkipKeyboardNavigation
  } = settings || {};

  // Wrap eventClick to ignore shadow events
  const wrappedEventClick =
    eventClick &&
    ((info: EventClickArg) => {
      if (info.event.extendedProps.isShadow) {
        return;
      }
      return eventClick(info);
    });

  let cal: Calendar | null = null;
  let blankViewTimer: number | null = null;
  let dateNavigation: ReturnType<typeof createDateNavigation> | null = null;

  const weatherDecorator = createWeatherDecorator(containerEl, settings);
  const dailyNoteLinks = createDailyNoteLinks(containerEl, !!settings?.openDailyNoteOnDateClick);
  let cancelSwipeFn: (() => void) | null = null;
  const mobileAgendaManager = createMobileAgendaManager(containerEl, settings, {
    onResizeStart: () => cancelSwipeFn?.(),
    getIntlLocale: () => currentIntlLocale
  });
  const monthDayInteraction = createMonthDayInteractionController({
    isNarrow: () => isNarrow,
    getCalendar: () => cal,
    mobileAgendaManager,
    timeZone: settings?.timeZone,
    select,
    dateRightClick,
    wrappedEventClick,
    onCancelSwipe: () => cancelSwipeFn?.()
  });
  const highlightManager = createEventHighlightManager(
    containerEl,
    settings,
    () => cal,
    interactionDocument
  );
  const searchController = createToolbarSearchController({
    containerEl,
    initialSearchQuery,
    onSearchQueryChange
  });

  const modifyEventCallback =
    modifyEvent &&
    (({
      event,
      oldEvent,
      revert,
      newResource
    }: {
      event: EventApi;
      oldEvent: EventApi;
      revert: () => void;
      newResource?: { id: string };
    }): void => {
      void (async () => {
        const success = await modifyEvent(event, oldEvent, newResource?.id);
        if (!success) {
          revert();
          rekeyMovedEventElements(containerEl, {
            oldInstanceKey: getEventInstanceKey(event),
            newInstanceKey: getEventInstanceKey(oldEvent),
            newEndMs: getTimedEventEndMs(oldEvent),
            enabled: Boolean(settings?.dimEndedEvents)
          });
          highlightManager.updateCurrentOrNextEventHighlight();
        }
      })();
    });

  const areHintsVisible = (): boolean =>
    areKeyboardHintsVisible(undefined, containerEl.ownerDocument?.defaultView);
  const syncTightCompactClass = (mode: ToolbarMode, width: number): void => {
    containerEl.classList.toggle('ofc-is-tight-compact', mode === 'compact-desktop' && width < 720);
  };
  const initialResponsiveWidth = getResponsiveWidth();
  const initialToolbarLayout = getToolbarLayout(initialResponsiveWidth, {
    forceNarrow: settings?.forceNarrow,
    customButtons,
    showResourceViews,
    hintsVisible: areHintsVisible()
  });
  let currentToolbarMode: ToolbarMode = initialToolbarLayout.mode;
  containerEl.classList.toggle(
    'ofc-is-compact-desktop',
    initialToolbarLayout.mode === 'compact-desktop'
  );
  syncTightCompactClass(initialToolbarLayout.mode, initialResponsiveWidth);

  const getShowResourceViews = (): boolean => !!settings?.enableAdvancedCategorization;
  const getSpans = (): ViewSpanSettings => pickViewSpans(settings);
  const getInitialView = () => settings?.initialView;

  const initialAllDayState = resolveAllDaySlotState(settings?.allDaySlot, settings?.allDaySlotMode);
  const views = buildCalendarViews({
    isNarrow,
    showResourceViews,
    timeGridDayHeaderFormat: settings?.timeGridDayHeaderFormat,
    allDaySlotMode: initialAllDayState.mode,
    spans: getSpans(),
    getIntlLocale: () => currentIntlLocale
  });

  const customButtonConfig = buildCustomButtons({
    customButtons,
    showResourceViews: getShowResourceViews,
    getToolbarMode: () => currentToolbarMode,
    getCalendar: () => cal,
    getDateNavigation: () => dateNavigation,
    containerEl,
    getSpans,
    getInitialView
  });

  const gestures = setupCalendarNavigationGestures({
    containerEl,
    getCalendar: () => cal,
    interactionDocument,
    onCoarseNavigate: direction => {
      triggerCoarseJump(cal, direction, getSpans());
    },
    shouldSkipKeyboardNavigation
  });
  cancelSwipeFn = gestures.cancelSwipeGesture;

  const CalendarCtor = (core as { Calendar: typeof Calendar }).Calendar;
  const dayGridPlugin = daygrid.default;
  const timeGridPlugin = timegrid.default;
  const listPlugin = list.default;
  const rrulePlugin = rrule.default;
  const interactionPlugin = (interaction as { default: PluginDef }).default;
  const luxonPlugin = (luxon as { default: PluginDef }).default;
  const resourceTimelinePlugin = resourceTimeline ? resourceTimeline.default : null;

  const syncMobileAgendaForView = (
    viewInfo?: {
      activeStart?: Date;
      activeEnd?: Date;
      currentStart?: Date;
      currentEnd?: Date;
      type?: string;
    } | null
  ): void => {
    if (isDestroyed || !cal) {
      return;
    }
    const activeView = viewInfo ?? cal.view;
    if (isNarrow && isDayGridView(activeView?.type)) {
      const monthStart = activeView.currentStart ?? activeView.activeStart ?? new Date();
      const monthEnd =
        activeView.currentEnd ??
        activeView.activeEnd ??
        new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, monthStart.getDate());
      const monthStartKey = formatDateKeyInZone(monthStart, settings?.timeZone);
      const monthEndKey = formatDateKeyInZone(monthEnd, settings?.timeZone);
      const existingKey = mobileAgendaManager.getSelectedDateKey();
      const todayKey = formatDateKeyInZone(new Date(), settings?.timeZone);

      let targetKey: string;
      if (existingKey && existingKey >= monthStartKey && existingKey < monthEndKey) {
        targetKey = existingKey;
      } else if (todayKey >= monthStartKey && todayKey < monthEndKey) {
        targetKey = todayKey;
      } else {
        targetKey = monthStartKey;
      }

      mobileAgendaManager.updateMobileAgenda(targetKey, cal, wrappedEventClick);
    } else {
      mobileAgendaManager.hideMobileAgenda(cal);
    }
  };

  let navUiRafId: number | null = null;
  let hasSyncedNavUi = false;

  const syncNavigationUiForActiveView = (
    viewInfo?: { currentStart?: Date; activeStart?: Date; type?: string } | null
  ): void => {
    hasSyncedNavUi = true;
    if (navUiRafId !== null) {
      window.cancelAnimationFrame(navUiRafId);
      navUiRafId = null;
    }
    const activeView = viewInfo ?? cal?.view;
    const apply = () => {
      if (isDestroyed) return;
      updateNavigationButtonTooltips(containerEl, activeView?.type, getSpans());
      syncRollingTodayButtonState({
        containerEl,
        viewType: activeView?.type,
        currentStart: activeView?.currentStart ?? activeView?.activeStart,
        spans: getSpans(),
        timeZone: settings?.timeZone,
        firstDay: settings?.firstDay ?? 0,
        weekends: settings?.weekends,
        hiddenDays: settings?.hiddenDays
      });
    };
    apply();
    navUiRafId = window.requestAnimationFrame(() => {
      navUiRafId = null;
      apply();
    });
  };

  const syncResponsiveLayout = (shouldUpdateSize: boolean): void => {
    if (isDestroyed || !cal) {
      return;
    }

    const responsiveWidth = getResponsiveWidth();
    const nextIsNarrow = computeIsNarrow();
    const narrowChanged = nextIsNarrow !== isNarrow;
    if (narrowChanged) {
      isNarrow = nextIsNarrow;
      containerEl.classList.toggle('ofc-is-narrow', isNarrow);
    }

    const nextToolbarLayout = getToolbarLayout(responsiveWidth, {
      forceNarrow: settings?.forceNarrow,
      customButtons,
      showResourceViews: getShowResourceViews(),
      hintsVisible: areHintsVisible()
    });
    syncTightCompactClass(nextToolbarLayout.mode, responsiveWidth);
    if (nextToolbarLayout.mode !== currentToolbarMode) {
      currentToolbarMode = nextToolbarLayout.mode;
      containerEl.classList.toggle(
        'ofc-is-compact-desktop',
        nextToolbarLayout.mode === 'compact-desktop'
      );
      if (settings?.headerToolbar === undefined && typeof cal.setOption === 'function') {
        cal.setOption('headerToolbar', nextToolbarLayout.headerToolbar);
      }
      if (settings?.footerToolbar === undefined && typeof cal.setOption === 'function') {
        cal.setOption('footerToolbar', nextToolbarLayout.footerToolbar);
      }
      syncNavigationUiForActiveView(cal.view);
      window.requestAnimationFrame(() => {
        if (!isDestroyed) {
          searchController.ensureToolbarSearchControl();
        }
      });
    }

    if (narrowChanged) {
      syncMobileAgendaForView();
    }

    if (shouldUpdateSize && typeof cal.updateSize === 'function') {
      cal.updateSize();
    }
  };

  const initialViewName =
    sanitizeViewForCategorization(
      settings?.initialView?.[isNarrow ? 'mobile' : 'desktop'],
      showResourceViews,
      isNarrow
    ) || (isNarrow ? 'timeGrid3Days' : 'timeGridWeek');
  const initialSlotOptions = resolveViewSlotOptions(initialViewName, settings, {
    allowExplicitTimelineSlot: settings?.allowExplicitTimelineSlot
  });
  const initialTimeFormats = buildTimeFormatOptions(settings?.timeFormat24h);

  let isInitialRender = true;
  cal = new CalendarCtor(fcMountEl, {
    dayHeaderDidMount: arg => {
      dailyNoteLinks.handleDayHeaderDidMount(arg);
      weatherDecorator.handleDayHeaderDidMount(arg);
    },
    dayCellDidMount: arg => {
      dailyNoteLinks.handleDayCellDidMount(arg);
      weatherDecorator.handleDayCellDidMount(arg);
    },
    datesSet: (info: {
      startStr: string;
      endStr: string;
      view: {
        activeStart: Date;
        activeEnd: Date;
        currentStart?: Date;
        currentEnd?: Date;
        type: string;
      };
    }) => {
      void weatherDecorator.handleViewChangeAndFetchWeather(info);
      if (!isInitialRender) {
        highlightManager.updateCurrentOrNextEventHighlight();
      }
      onDatesSet?.(info.view.activeStart, info.view.activeEnd);
      syncMobileAgendaForView(info.view);
      syncNavigationUiForActiveView(info.view);
    },
    ...(showResourceViews && resourceTimelinePlugin
      ? { schedulerLicenseKey: 'GPL-My-Project-Is-Open-Source' }
      : {}),
    customButtons: customButtonConfig,
    timeZone: resolveEffectiveTimezone(settings?.timeZone),
    height: settings?.height,
    ...(currentFcLocale ? { locale: currentFcLocale } : {}),
    weekNumbers: Boolean(settings?.weekNumbers),
    plugins: [
      dayGridPlugin,
      timeGridPlugin,
      listPlugin,
      ...(showResourceViews && resourceTimelinePlugin
        ? ([resourceTimelinePlugin] as const)
        : ([] as const)),
      interactionPlugin,
      rrulePlugin,
      luxonPlugin
    ],
    initialView: initialViewName,
    ...(() => {
      const nowInZone = getNowInTimezone(resolveEffectiveTimezone(settings?.timeZone));
      const resolved = resolveDateAnchor(
        settings?.defaultDate,
        nowInZone,
        false,
        settings?.firstDay ?? 0
      );
      return resolved ? { initialDate: resolved } : {};
    })(),
    nowIndicator: true,
    scrollTimeReset: false,
    dayMaxEvents: settings?.dayMaxEvents !== undefined ? settings.dayMaxEvents : true,
    headerToolbar:
      settings?.headerToolbar !== undefined
        ? settings.headerToolbar
        : initialToolbarLayout.headerToolbar,
    footerToolbar:
      settings?.footerToolbar !== undefined
        ? settings.footerToolbar
        : initialToolbarLayout.footerToolbar,
    views,
    ...(showResourceViews && {
      resourceAreaHeaderContent: 'Categories',
      resources,
      resourcesInitiallyExpanded: false
    }),

    ...(businessHours && { businessHours }),

    eventAllow: (dropInfo, _draggedEvent) => {
      const resource = (dropInfo as { resource?: { extendedProps?: { isParent?: boolean } } })
        .resource;
      if (resource?.extendedProps?.isParent) {
        return false;
      }
      return true;
    },

    windowResize: () => {
      syncResponsiveLayout(false);
    },

    firstDay: settings?.firstDay,
    ...(settings?.slotMinTime !== undefined && { slotMinTime: settings.slotMinTime }),
    ...(settings?.slotMaxTime !== undefined && { slotMaxTime: settings.slotMaxTime }),
    ...(initialSlotOptions.slotDuration !== undefined && {
      slotDuration: initialSlotOptions.slotDuration
    }),
    ...(initialSlotOptions.slotLabelInterval !== undefined && {
      slotLabelInterval: initialSlotOptions.slotLabelInterval
    }),
    ...(initialSlotOptions.snapDuration !== undefined && {
      snapDuration: initialSlotOptions.snapDuration
    }),
    allDaySlot: initialAllDayState.allDaySlot,
    ...(settings?.weekends !== undefined && { weekends: settings.weekends }),
    ...(settings?.hiddenDays !== undefined && { hiddenDays: settings.hiddenDays }),
    eventTimeFormat: initialTimeFormats.eventTimeFormat,
    slotLabelFormat: initialTimeFormats.slotLabelFormat,
    eventClassNames: ({ event }) =>
      settings?.dimEndedEvents && isTimedEventEnded(getTimedEventEndMs(event))
        ? [ENDED_EVENT_CLASS]
        : [],
    eventChange: ({ event, oldEvent }) => {
      if (oldEvent) {
        rekeyMovedEventElements(containerEl, {
          oldInstanceKey: getEventInstanceKey(oldEvent),
          newInstanceKey: getEventInstanceKey(event),
          newEndMs: getTimedEventEndMs(event),
          enabled: Boolean(settings?.dimEndedEvents)
        });
      }
      highlightManager.updateCurrentOrNextEventHighlight();
    },
    ...(dailyNoteLinks.enabled
      ? {
          navLinkWeekClick: (date: Date) => {
            cal?.changeView(isNarrow ? 'timeGrid3Days' : 'timeGridWeek', date);
          }
        }
      : {}),
    eventSources,
    eventOrder: settings?.eventOrder ?? DEFAULT_FC_EVENT_ORDER,
    eventInteractive: true,
    eventClick: wrappedEventClick,

    // FullCalendar never starts a selection or a dateClick from its own date links.
    navLinks: dailyNoteLinks.enabled,
    navLinkDayClick: dailyNoteLinks.handleNavLinkDayClick,
    slotLabelDidMount: dailyNoteLinks.handleSlotLabelDidMount,

    selectable: select && true,
    selectMirror: select && true,
    select: select && (info => monthDayInteraction.handleSelect(info)),

    dateClick: info => monthDayInteraction.handleDateClick(info),

    editable: modifyEvent && true,
    fixedMirrorParent: mirrorParent,
    eventDragStart: () => {
      gestures.cancelSwipeGesture();
    },
    eventDragStop: info => {
      gestures.cancelSwipeGesture();
      if (eventDragStop) {
        eventDragStop(info.event, info.jsEvent);
      }
    },
    eventResizeStart: () => {
      gestures.cancelSwipeGesture();
    },
    eventResizeStop: () => {
      gestures.cancelSwipeGesture();
    },
    eventDrop: modifyEventCallback,
    eventResize: modifyEventCallback,

    eventDidMount: ({ event, el, view }) => {
      if (event.extendedProps.isShadow) {
        el.addClass('fc-event-shadow');
        return;
      }

      if (event.extendedProps.isAgentGhost) {
        const ghostColor = event.backgroundColor || event.borderColor || '';
        if (ghostColor) {
          el.style.setProperty('--event-color', ghostColor);
        }
        attachListEventLocation({
          event,
          el,
          viewType: view?.type,
          interactiveLinks: false
        });
        onEventDidMount?.(event, el);
        return;
      }

      el.setAttribute('data-event-id', event.id);
      const instanceKey = getEventInstanceKey(event);
      el.setAttribute('data-event-instance-key', instanceKey);
      stampEndedEventElement(el, getTimedEventEndMs(event), Boolean(settings?.dimEndedEvents));

      if (highlightManager.isInstanceHighlighted(instanceKey)) {
        el.addClass('ofc-event-current-or-next');
        const harness = el.closest<HTMLElement>(
          '.fc-timegrid-event-harness, .fc-daygrid-event-harness, .fc-timeline-event-harness'
        );
        harness?.addClass('ofc-event-current-or-next-harness');
      }
      if (eventMouseOver) {
        el.addEventListener('mouseover', mouseEvent => {
          eventMouseOver(event, el, mouseEvent);
        });
      }
      const eventColor = event.backgroundColor || event.borderColor || '';
      if (eventColor) {
        el.style.setProperty('--event-color', eventColor);
      }

      el.addEventListener('contextmenu', e => {
        e.preventDefault();
        if (openContextMenuForEvent) {
          void openContextMenuForEvent(event, e);
        }
      });

      attachTaskCheckbox({
        event,
        el,
        eventColor,
        toggleTask,
        getRecurringInstanceState
      });

      attachListEventLocation({ event, el, viewType: view?.type });

      onEventDidMount?.(event, el);
    },

    viewDidMount: () => {
      onViewChange?.();
      if (!isInitialRender) {
        highlightManager.updateCurrentOrNextEventHighlight();
      }
      window.requestAnimationFrame(() => searchController.ensureToolbarSearchControl());
    },

    eventsSet: (events?: EventApi[]) => {
      if (!isInitialRender) {
        highlightManager.updateCurrentOrNextEventHighlight(events);
      }
      onEventsSet?.();
      if (isNarrow && isDayGridView(cal?.view?.type)) {
        mobileAgendaManager.refreshIfOpen(cal, wrappedEventClick);
      }

      if (blankViewTimer !== null) {
        window.clearTimeout(blankViewTimer);
        blankViewTimer = null;
      }

      if (onBlankView && cal) {
        const currentEvents = events ?? cal.getEvents() ?? [];
        const nonShadowCount = currentEvents.filter(
          e => !e.extendedProps?.isShadow && !e.extendedProps?.isAgentGhost
        ).length;
        if (nonShadowCount === 0) {
          blankViewTimer = window.setTimeout(() => {
            blankViewTimer = null;
            if (cal && cal.el) {
              const currentNonShadowCount = cal
                .getEvents()
                .filter(e => !e.extendedProps?.isShadow && !e.extendedProps?.isAgentGhost).length;
              if (currentNonShadowCount === 0) {
                onBlankView(cal);
              }
            }
          }, 300);
        }
      }
    },

    droppable: drop && true,
    drop:
      drop &&
      (info => {
        const taskId = info.draggedEl.getAttribute('data-task-id');
        if (taskId) {
          void drop(taskId, info.date, info.allDay);
        }
      }),

    longPressDelay: 250
  });

  const resizeObserver = new ResizeObserver(() => {
    syncResponsiveLayout(true);
  });
  resizeObserver.observe(containerEl);
  const kbdLayoutListener = {
    onKeyboardSettingsChanged: () => {
      syncResponsiveLayout(false);
    }
  };
  registerKeyboardController(kbdLayoutListener);

  try {
    cal.render();
  } catch (err) {
    resizeObserver.disconnect();
    unregisterKeyboardController(kbdLayoutListener);
    throw err;
  }
  isInitialRender = false;
  searchController.ensureToolbarSearchControl();
  if (!hasSyncedNavUi) {
    syncNavigationUiForActiveView(cal.view);
  }

  if (!containerEl.hasAttribute('tabindex')) {
    containerEl.setAttribute('tabindex', '0');
  }

  highlightManager.updateCurrentOrNextEventHighlight();

  const handleContextMenu = (event: MouseEvent) => {
    if (!event.defaultPrevented && viewRightClick) {
      event.preventDefault();
      viewRightClick(event, cal);
    }
  };

  const originalDestroy = cal.destroy.bind(cal);
  cal.destroy = () => {
    isDestroyed = true;
    if (navUiRafId !== null) {
      window.cancelAnimationFrame(navUiRafId);
      navUiRafId = null;
    }
    if (blankViewTimer !== null) {
      window.clearTimeout(blankViewTimer);
      blankViewTimer = null;
    }
    resizeObserver.disconnect();
    unregisterKeyboardController(kbdLayoutListener);
    gestures.teardown();
    highlightManager.destroy();
    mobileAgendaManager.destroy();
    searchController.destroy();
    dateNavigation?.destroy();
    if (viewRightClick) {
      containerEl.removeEventListener('contextmenu', handleContextMenu);
    }
    originalDestroy();
    fcMountEl.remove();
    containerEl.style.removeProperty('--ofc-month-split-pct');
    containerEl.classList.remove(
      'ofc-calendar-render-host',
      'ofc-calendar-height-auto',
      'ofc-is-narrow',
      'ofc-is-compact-desktop',
      'ofc-is-tight-compact',
      'ofc-mobile-agenda-open',
      'ofc-mobile-agenda-collapsed',
      'ofc-has-week-numbers'
    );
  };

  dateNavigation = createDateNavigation(cal, containerEl);

  if (viewRightClick) {
    containerEl.addEventListener('contextmenu', handleContextMenu);
  }

  const calWithHelpers = cal as unknown as {
    updateCurrentOrNextEventHighlight?: () => void;
    refreshMobileAgenda?: () => void;
    refreshDynamicViewsAndToolbar?: () => void;
    applyLiveOptions?: (
      nextProps: ExtraRenderProps & { enableAdvancedCategorization?: boolean },
      options?: {
        applySlotOptions?: boolean;
        zoomOverride?: { slotDuration: string; slotLabelInterval: string };
      }
    ) => void;
  };
  calWithHelpers.updateCurrentOrNextEventHighlight =
    highlightManager.updateCurrentOrNextEventHighlight;
  calWithHelpers.refreshMobileAgenda = () => {
    if (isNarrow && isDayGridView(cal?.view?.type)) {
      mobileAgendaManager.refreshIfOpen(cal, wrappedEventClick);
    }
  };
  calWithHelpers.applyLiveOptions = (nextProps, options) => {
    if (isDestroyed || !cal) return;
    if (settings && nextProps !== settings) {
      syncMutableRenderConfig(settings, nextProps);
    }
    const nextTimeFormats = buildTimeFormatOptions(nextProps.timeFormat24h);
    const resetOptions = (
      cal as unknown as {
        resetOptions?: (opts: Record<string, unknown>, changedKeys?: string[]) => void;
      }
    ).resetOptions;

    cal.setOption('timeZone', nextProps.timeZone);
    cal.setOption('firstDay', nextProps.firstDay);
    cal.setOption('eventTimeFormat', nextTimeFormats.eventTimeFormat);
    cal.setOption('slotLabelFormat', nextTimeFormats.slotLabelFormat);
    cal.setOption('businessHours', nextProps.businessHours);
    cal.setOption('weekends', nextProps.weekends ?? true);
    cal.setOption('hiddenDays', nextProps.hiddenDays ?? []);
    cal.setOption('slotMinTime', nextProps.slotMinTime ?? '00:00:00');
    cal.setOption('slotMaxTime', nextProps.slotMaxTime ?? '24:00:00');
    cal.setOption('allDaySlot', nextProps.allDaySlot ?? true);
    cal.setOption('weekNumbers', Boolean(nextProps.weekNumbers));
    containerEl.classList.toggle('ofc-has-week-numbers', Boolean(nextProps.weekNumbers));

    if (typeof resetOptions === 'function') {
      resetOptions.call(cal, { dayMaxEvents: nextProps.dayMaxEvents ?? true }, ['dayMaxEvents']);
    } else {
      cal.setOption('dayMaxEvents', nextProps.dayMaxEvents ?? true);
    }

    if ((i18n.language ?? 'en') === 'en') {
      const nextLocale = resolveLiveEnglishLocale(nextProps.englishDateFormat);
      currentIntlLocale = nextLocale.intlLocale;
      if (nextLocale.fcLocale !== currentFcLocale) {
        currentFcLocale = nextLocale.fcLocale;
        cal.setOption('locale', nextLocale.fcLocale);
      }
    }

    if (options?.applySlotOptions) {
      const resolvedSlots = resolveViewSlotOptions(cal.view?.type, nextProps, {
        zoomOverride: options.zoomOverride,
        allowExplicitTimelineSlot: nextProps.allowExplicitTimelineSlot
      });
      applyResolvedSlotOptionsToCalendar(cal, resolvedSlots);
    }

    calWithHelpers.refreshDynamicViewsAndToolbar?.();
    cal.render();
    highlightManager.updateCurrentOrNextEventHighlight();
    calWithHelpers.refreshMobileAgenda?.();
  };
  calWithHelpers.refreshDynamicViewsAndToolbar = () => {
    if (isDestroyed || !cal) return;
    const nextShowResourceViews = getShowResourceViews();
    if (
      !nextShowResourceViews &&
      isResourceTimelineView(cal.view?.type) &&
      typeof cal.changeView === 'function'
    ) {
      cal.changeView(isNarrow ? 'timeGrid3Days' : 'timeGridWeek');
    }
    const nextAllDayState = resolveAllDaySlotState(settings?.allDaySlot, settings?.allDaySlotMode);
    const nextViews = buildCalendarViews({
      isNarrow,
      showResourceViews: nextShowResourceViews,
      timeGridDayHeaderFormat: settings?.timeGridDayHeaderFormat,
      allDaySlotMode: nextAllDayState.mode,
      spans: getSpans(),
      getIntlLocale: () => currentIntlLocale
    });
    const resetOptions = (
      cal as unknown as {
        resetOptions?: (opts: Record<string, unknown>, changedKeys?: string[]) => void;
      }
    ).resetOptions;
    if (typeof resetOptions === 'function') {
      resetOptions.call(cal, { views: nextViews }, ['views']);
    } else if (typeof cal.setOption === 'function') {
      cal.setOption('views', nextViews);
    }

    const nextWidth = getResponsiveWidth();
    const nextToolbarLayout = getToolbarLayout(nextWidth, {
      forceNarrow: settings?.forceNarrow,
      customButtons,
      showResourceViews: nextShowResourceViews,
      hintsVisible: areHintsVisible()
    });
    currentToolbarMode = nextToolbarLayout.mode;
    containerEl.classList.toggle(
      'ofc-is-compact-desktop',
      nextToolbarLayout.mode === 'compact-desktop'
    );
    syncTightCompactClass(nextToolbarLayout.mode, nextWidth);
    if (settings?.headerToolbar === undefined && typeof cal.setOption === 'function') {
      cal.setOption('headerToolbar', nextToolbarLayout.headerToolbar);
    }
    if (settings?.footerToolbar === undefined && typeof cal.setOption === 'function') {
      cal.setOption('footerToolbar', nextToolbarLayout.footerToolbar);
    }

    syncNavigationUiForActiveView(cal.view);
    window.requestAnimationFrame(() => {
      if (!isDestroyed) {
        searchController.ensureToolbarSearchControl();
      }
    });
  };

  return cal;
}
