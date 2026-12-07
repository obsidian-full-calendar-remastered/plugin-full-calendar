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
  EventApi,
  EventClickArg,
  EventSourceInput,
  LocaleSingularArg,
  PluginDef
} from '@fullcalendar/core';

import { activeDocument, Platform, setTooltip } from 'obsidian';
import type { RecurringInstanceState } from '../../../../providers/Provider';
import { createDateNavigation } from '../../../../features/navigation/DateNavigation';
import {
  patchRRuleTimezoneExpansion,
  resolveEffectiveTimezone,
  type RRulePluginLike
} from '../../../../features/timezone/Timezone';
import { i18n, t } from '../../../../features/i18n/i18n';
import {
  buildCalendarViews,
  buildCustomButtons,
  COMPACT_DESKTOP_BREAKPOINT,
  createToolbarSearchController,
  getButtonLabelDensity,
  getToolbarLayout,
  MOBILE_BREAKPOINT,
  type ButtonLabelDensity,
  type ToolbarMode
} from './calendarToolbar';
import {
  attachTaskCheckbox,
  createEventHighlightManager,
  createMobileAgendaManager,
  getEventInstanceKey,
  setupCalendarNavigationGestures
} from './calendarInteractions';
import { createWeatherDecorator } from './calendarWeather';
import { resolveDateAnchor } from '../../../../features/common/date/DateAnchorResolver';

export interface ExtraRenderProps {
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
  allDaySlot?: boolean;
  timeGridDayHeaderFormat?: string;
  weekends?: boolean;
  hiddenDays?: number[];
  dayMaxEvents?: number | boolean;
  highlightCurrentOrNextEvent?: boolean;
  onSearchQueryChange?: (query: string) => void;
  initialSearchQuery?: string;
  onEventsSet?: () => void;
  onBlankView?: (cal: Calendar) => void;
  headerToolbar?: false | object;
  footerToolbar?: false | object;
  height?: 'auto' | number | 'parent';
  weatherHide?: boolean;
  defaultDate?: string;
  onAddForDate?: (date: Date) => void;
  onDateSelect?: (date: Date) => void;
  onDatesSet?: (info: {
    activeStart: Date;
    activeEnd: Date;
    currentDate: Date;
    forceSelectDate?: boolean;
  }) => void;
}

function formatEventHoverTooltip(event: EventApi, timeFormat24h?: boolean): string {
  const title = (event.title || '').trim();
  if (!title) {
    return '';
  }
  if (event.allDay || !event.start) {
    return title;
  }
  const lang = i18n.language || undefined;
  const formatter = new Intl.DateTimeFormat(lang, {
    hour: '2-digit',
    minute: '2-digit',
    ...(timeFormat24h !== undefined ? { hour12: !timeFormat24h } : {})
  });
  const startText = formatter.format(event.start);
  if (event.end && event.end.getTime() > event.start.getTime()) {
    return `${title}\n${startText} - ${formatter.format(event.end)}`;
  }
  return `${title}\n${startText}`;
}

export async function renderCalendar(
  containerEl: HTMLElement,
  eventSources: EventSourceInput[],
  settings?: ExtraRenderProps & { enableAdvancedCategorization?: boolean }
): Promise<Calendar> {
  const interactionDocument = activeDocument ?? containerEl.ownerDocument;
  const mirrorParent = (activeDocument ?? containerEl.ownerDocument).body;

  // Map plugin locale codes to FullCalendar locale identifiers.
  const pluginLang = i18n.language ?? 'en';
  let fcLocalePromise: Promise<{ default: LocaleSingularArg } | null>;
  switch (pluginLang) {
    case 'de':
      fcLocalePromise = import('@fullcalendar/core/locales/de.js');
      break;
    case 'fr':
      fcLocalePromise = import('@fullcalendar/core/locales/fr.js');
      break;
    case 'it':
      fcLocalePromise = import('@fullcalendar/core/locales/it.js');
      break;
    case 'es':
      fcLocalePromise = import('@fullcalendar/core/locales/es.js');
      break;
    case 'zh':
      fcLocalePromise = import('@fullcalendar/core/locales/zh-cn.js');
      break;
    case 'pt-BR':
      fcLocalePromise = import('@fullcalendar/core/locales/pt-br.js');
      break;
    case 'ru':
      fcLocalePromise = import('@fullcalendar/core/locales/ru.js');
      break;
    default:
      fcLocalePromise = Promise.resolve(null);
  }

  const [core, list, rrule, daygrid, timegrid, interaction, luxon, fcLocale] = await Promise.all([
    import('@fullcalendar/core'),
    import('@fullcalendar/list'),
    import('@fullcalendar/rrule'),
    import('@fullcalendar/daygrid'),
    import('@fullcalendar/timegrid'),
    import('@fullcalendar/interaction'),
    import('@fullcalendar/luxon3'),
    fcLocalePromise
  ]);

  const showResourceViews = !!settings?.enableAdvancedCategorization;
  const resourceTimeline = showResourceViews
    ? await import('@fullcalendar/resource-timeline')
    : null;

  const getResponsiveWidth = (): number => {
    const measuredWidth = containerEl.getBoundingClientRect().width || containerEl.clientWidth;
    return measuredWidth > 0 ? measuredWidth : window.innerWidth;
  };

  const checkNarrow = (): boolean =>
    Boolean(settings?.forceNarrow || Platform.isPhone || getResponsiveWidth() < MOBILE_BREAKPOINT);

  let currentIsNarrow = checkNarrow();
  let currentLabelDensity: ButtonLabelDensity = getButtonLabelDensity(getResponsiveWidth());
  let selectedAgendaDate: Date | null = null;

  const hasVisibleCockpitSidebar = (): boolean => {
    const shell = containerEl.closest('.ofc-calendar-shell');
    if (!shell) {
      return false;
    }
    return Boolean(
      shell.querySelector(
        '.ofc-calendar-sidebar:not(.is-collapsed):not(.is-embedded-obsidian-sidebar)'
      )
    );
  };

  const isEmbeddedCockpitSidebar = (): boolean => {
    const shell = containerEl.closest('.ofc-calendar-shell');
    return Boolean(shell?.querySelector('.ofc-calendar-sidebar.is-embedded-obsidian-sidebar'));
  };

  const shouldShowBottomAgenda = (): boolean =>
    (currentIsNarrow || isEmbeddedCockpitSidebar()) &&
    cal?.view?.type === 'dayGridMonth' &&
    !hasVisibleCockpitSidebar();

  const syncWidthClasses = (width: number) => {
    containerEl.classList.toggle('ofc-width-compact', width < COMPACT_DESKTOP_BREAKPOINT);
    containerEl.classList.toggle('ofc-width-narrow', width < 600);
    containerEl.classList.toggle('ofc-width-xs', width < 405);
  };

  const formatIsoDateLocal = (date: Date): string => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  };

  const applySelectedDayHighlight = (date: Date) => {
    const dateStr = formatIsoDateLocal(date);
    window.requestAnimationFrame(() => {
      containerEl.querySelectorAll('.fc-daygrid-day').forEach(el => {
        if (el.getAttribute('data-date') === dateStr) {
          el.classList.add('ofc-day-selected');
        } else {
          el.classList.remove('ofc-day-selected');
        }
      });
    });
  };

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
    onBlankView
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
  const mobileAgendaManager = createMobileAgendaManager(containerEl, currentIsNarrow, settings);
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
        }
      })();
    });

  const initialWidth = getResponsiveWidth();
  syncWidthClasses(initialWidth);

  const initialToolbarLayout = getToolbarLayout(initialWidth, {
    forceNarrow: settings?.forceNarrow,
    customButtons,
    showResourceViews
  });
  let currentToolbarMode: ToolbarMode = initialToolbarLayout.mode;

  const resolveFooterVisible = (): boolean => {
    if (settings?.footerToolbar !== undefined) {
      return settings.footerToolbar !== false;
    }
    if (currentToolbarMode === 'compact-desktop' || currentToolbarMode === 'narrow') {
      const layout = getToolbarLayout(getResponsiveWidth(), {
        forceNarrow: settings?.forceNarrow,
        customButtons,
        showResourceViews
      });
      return layout.footerToolbar !== false;
    }
    return false;
  };

  const views = buildCalendarViews({
    isNarrow: currentIsNarrow,
    labelDensity: currentLabelDensity,
    showResourceViews,
    timeGridDayHeaderFormat: settings?.timeGridDayHeaderFormat
  });

  const customButtonConfig = buildCustomButtons({
    customButtons,
    showResourceViews,
    getToolbarMode: () => currentToolbarMode,
    hasFooterToolbar: resolveFooterVisible,
    getCalendar: () => cal,
    getDateNavigation: () => dateNavigation,
    containerEl
  });

  const gestures = setupCalendarNavigationGestures({
    containerEl,
    getCalendar: () => cal,
    interactionDocument
  });

  const CalendarCtor = (core as { Calendar: typeof Calendar }).Calendar;
  const dayGridPlugin = daygrid.default;
  const timeGridPlugin = timegrid.default;
  const listPlugin = list.default;
  const rrulePlugin = rrule.default;
  const interactionPlugin = (interaction as { default: PluginDef }).default;
  const luxonPlugin = (luxon as { default: PluginDef }).default;
  const resourceTimelinePlugin = resourceTimeline ? resourceTimeline.default : null;

  const buildButtonText = (density: ButtonLabelDensity) => ({
    today: t('ui.view.toolbar.today'),
    month:
      density === 'xs'
        ? t('ui.view.toolbar.shortMonth')
        : density === 'compact'
          ? t('ui.view.toolbar.compactMonth')
          : t('ui.view.toolbar.month'),
    week:
      density === 'xs'
        ? t('ui.view.toolbar.shortWeek')
        : density === 'compact'
          ? t('ui.view.toolbar.compactWeek')
          : t('ui.view.toolbar.week'),
    day:
      density === 'xs'
        ? t('ui.view.toolbar.shortDay')
        : density === 'compact'
          ? t('ui.view.toolbar.compactDay')
          : t('ui.view.toolbar.day'),
    list:
      density === 'xs'
        ? t('ui.view.toolbar.shortList')
        : density === 'compact'
          ? t('ui.view.toolbar.compactList')
          : t('ui.view.toolbar.list')
  });

  const syncResponsiveLayout = (ensureSearchControl = false) => {
    const responsiveWidth = getResponsiveWidth();
    syncWidthClasses(responsiveWidth);

    const nextIsNarrow = checkNarrow();
    const nextDensity = getButtonLabelDensity(responsiveWidth);
    const nextToolbarLayout = getToolbarLayout(responsiveWidth, {
      forceNarrow: settings?.forceNarrow,
      customButtons,
      showResourceViews
    });

    if (nextIsNarrow !== currentIsNarrow || nextDensity !== currentLabelDensity) {
      currentIsNarrow = nextIsNarrow;
      currentLabelDensity = nextDensity;
      cal?.setOption(
        'views',
        buildCalendarViews({
          isNarrow: currentIsNarrow,
          labelDensity: currentLabelDensity,
          showResourceViews,
          timeGridDayHeaderFormat: settings?.timeGridDayHeaderFormat
        })
      );
      cal?.setOption('buttonText', buildButtonText(currentLabelDensity));
      if (ensureSearchControl) {
        window.requestAnimationFrame(() => searchController.ensureToolbarSearchControl());
      }

      if (cal?.view?.type === 'dayGridMonth') {
        if (shouldShowBottomAgenda()) {
          const target = selectedAgendaDate ?? cal.getDate();
          applySelectedDayHighlight(target);
          mobileAgendaManager.updateMobileAgenda(target, cal, wrappedEventClick);
        } else {
          mobileAgendaManager.hideMobileAgenda(cal);
        }
      }
    }

    if (nextToolbarLayout.mode !== currentToolbarMode) {
      currentToolbarMode = nextToolbarLayout.mode;
      if (settings?.headerToolbar !== false) {
        cal?.setOption('headerToolbar', nextToolbarLayout.headerToolbar);
      }
      if (settings?.footerToolbar !== false) {
        cal?.setOption('footerToolbar', nextToolbarLayout.footerToolbar);
      }
      if (ensureSearchControl) {
        window.requestAnimationFrame(() => {
          searchController.ensureToolbarSearchControl();
        });
      }
    }
  };

  cal = new CalendarCtor(containerEl, {
    dayHeaderDidMount: weatherDecorator.handleDayHeaderDidMount,
    dayCellDidMount: weatherDecorator.handleDayCellDidMount,
    datesSet: (info: { view: { activeStart: Date; activeEnd: Date; type: string } }) => {
      void weatherDecorator.handleViewChangeAndFetchWeather(info.view);
      highlightManager.updateCurrentOrNextEventHighlight();

      currentIsNarrow = checkNarrow();
      const visibleAnchorDate = cal?.getDate() ?? info.view.activeStart;
      settings?.onDatesSet?.({
        activeStart: info.view.activeStart,
        activeEnd: info.view.activeEnd,
        currentDate: visibleAnchorDate
      });

      if ((currentIsNarrow || isEmbeddedCockpitSidebar()) && info.view.type === 'dayGridMonth') {
        const today = new Date();
        const anchorDate = selectedAgendaDate ?? visibleAnchorDate ?? today;
        const targetDate =
          anchorDate >= info.view.activeStart && anchorDate < info.view.activeEnd
            ? anchorDate
            : today >= info.view.activeStart && today < info.view.activeEnd
              ? today
              : visibleAnchorDate;

        selectedAgendaDate = new Date(targetDate);
        applySelectedDayHighlight(targetDate);
        if (shouldShowBottomAgenda()) {
          mobileAgendaManager.updateMobileAgenda(targetDate, cal, wrappedEventClick);
        } else {
          mobileAgendaManager.hideMobileAgenda(cal);
        }
      } else {
        mobileAgendaManager.hideMobileAgenda(cal);
      }
    },
    ...(showResourceViews && resourceTimelinePlugin
      ? { schedulerLicenseKey: 'GPL-My-Project-Is-Open-Source' }
      : {}),
    customButtons: customButtonConfig,
    buttonText: buildButtonText(currentLabelDensity),
    timeZone: resolveEffectiveTimezone(settings?.timeZone),
    height: settings?.height ?? '100%',
    expandRows: true,
    ...(fcLocale ? { locale: fcLocale.default } : {}),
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
    initialView:
      settings?.initialView?.[currentIsNarrow ? 'mobile' : 'desktop'] ||
      (currentIsNarrow ? 'timeGrid3Days' : 'timeGridWeek'),
    ...(() => {
      const resolved = resolveDateAnchor(settings?.defaultDate);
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
      resourceAreaHeaderContent: t('ui.view.toolbar.categories'),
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
    ...(settings?.slotDuration !== undefined && { slotDuration: settings.slotDuration }),
    ...(settings?.slotLabelInterval !== undefined && {
      slotLabelInterval: settings.slotLabelInterval
    }),
    ...(settings?.allDaySlot !== undefined && { allDaySlot: settings.allDaySlot }),
    ...(settings?.weekends !== undefined && { weekends: settings.weekends }),
    ...(settings?.hiddenDays !== undefined && { hiddenDays: settings.hiddenDays }),
    ...(settings?.timeFormat24h && {
      eventTimeFormat: {
        hour: 'numeric',
        minute: '2-digit',
        hour12: false
      },
      slotLabelFormat: {
        hour: 'numeric',
        minute: '2-digit',
        hour12: false
      }
    }),
    eventSources,
    eventClick: wrappedEventClick,

    selectable: select && true,
    selectMirror: select && true,
    select:
      select &&
      ((info): void => {
        gestures.cancelSwipeGesture();
        const msPerDay = 24 * 60 * 60 * 1000;
        const daySpan = Math.round((info.end.getTime() - info.start.getTime()) / msPerDay);
        const isSingleMonthDayClick =
          info.view.type === 'dayGridMonth' && info.allDay && daySpan === 1;
        if (isSingleMonthDayClick) {
          info.view.calendar.unselect();
          return;
        }
        void (async () => {
          await select(info.start, info.end, info.allDay, info.view.type);
          info.view.calendar.unselect();
        })();
      }),

    dateClick: info => {
      if (info.jsEvent.button === 2 && dateRightClick) {
        info.jsEvent.preventDefault();
        dateRightClick(info.date, info.jsEvent);
        return;
      }

      if (info.view.type === 'dayGridMonth') {
        selectedAgendaDate = new Date(info.date);
        applySelectedDayHighlight(info.date);
        settings?.onDateSelect?.(new Date(info.date));
        if (shouldShowBottomAgenda()) {
          mobileAgendaManager.openAgendaForDate(info.date, cal, wrappedEventClick);
        }
      }
    },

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

    eventDidMount: ({ event, el }) => {
      if (event.extendedProps.isShadow) {
        el.addClass('fc-event-shadow');
        return;
      }

      el.setAttribute('data-event-id', event.id);
      const instanceKey = getEventInstanceKey(event);
      el.setAttribute('data-event-instance-key', instanceKey);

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
      const tooltipText = formatEventHoverTooltip(event, settings?.timeFormat24h);
      if (tooltipText) {
        el.setAttribute('aria-label', tooltipText);
        const maybeSetTooltip: unknown = setTooltip;
        if (!Platform.isPhone && typeof maybeSetTooltip === 'function') {
          (maybeSetTooltip as typeof setTooltip)(el, tooltipText, { placement: 'top' });
        }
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
    },

    viewDidMount: () => {
      onViewChange?.();
      highlightManager.updateCurrentOrNextEventHighlight();
      window.requestAnimationFrame(() => {
        searchController.ensureToolbarSearchControl();
      });
    },

    eventsSet: (events?: EventApi[]) => {
      highlightManager.updateCurrentOrNextEventHighlight(events);
      onEventsSet?.();
      if (cal && shouldShowBottomAgenda()) {
        mobileAgendaManager.updateMobileAgenda(
          selectedAgendaDate ?? cal.getDate(),
          cal,
          wrappedEventClick
        );
      } else if (cal?.view?.type === 'dayGridMonth') {
        mobileAgendaManager.hideMobileAgenda(cal);
      }

      if (blankViewTimer !== null) {
        window.clearTimeout(blankViewTimer);
        blankViewTimer = null;
      }

      if (onBlankView && cal) {
        const currentEvents = events ?? cal.getEvents() ?? [];
        const nonShadowCount = currentEvents.filter(e => !e.extendedProps?.isShadow).length;
        if (nonShadowCount === 0) {
          blankViewTimer = window.setTimeout(() => {
            blankViewTimer = null;
            if (cal && cal.el) {
              const currentNonShadowCount = cal
                .getEvents()
                .filter(e => !e.extendedProps?.isShadow).length;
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
    cal.updateSize();
  });
  resizeObserver.observe(containerEl);

  cal.render();
  syncWidthClasses(getResponsiveWidth());
  searchController.ensureToolbarSearchControl();

  const onTodayClick = (ev: MouseEvent) => {
    const targetEl = ev.target as HTMLElement | null;
    if (!targetEl?.closest('.fc-today-button') || !cal) {
      return;
    }
    const todayDate = new Date();
    selectedAgendaDate = new Date(todayDate);
    if (cal.view?.type === 'dayGridMonth') {
      applySelectedDayHighlight(todayDate);
      if (shouldShowBottomAgenda()) {
        mobileAgendaManager.updateMobileAgenda(todayDate, cal, wrappedEventClick);
      } else {
        mobileAgendaManager.hideMobileAgenda(cal);
      }
    }
    settings?.onDatesSet?.({
      activeStart: cal.view.activeStart,
      activeEnd: cal.view.activeEnd,
      currentDate: todayDate,
      forceSelectDate: true
    });
  };
  containerEl.addEventListener('click', onTodayClick);

  if (!containerEl.hasAttribute('tabindex')) {
    containerEl.setAttribute('tabindex', '0');
  }

  highlightManager.updateCurrentOrNextEventHighlight();

  const originalDestroy = cal.destroy.bind(cal);
  cal.destroy = () => {
    if (blankViewTimer !== null) {
      window.clearTimeout(blankViewTimer);
      blankViewTimer = null;
    }
    containerEl.removeEventListener('click', onTodayClick);
    resizeObserver.disconnect();
    gestures.teardown();
    highlightManager.destroy();
    mobileAgendaManager.destroy();
    originalDestroy();
  };

  dateNavigation = createDateNavigation(cal, containerEl);

  const navigateButton = containerEl.querySelector('.fc-navigate-button') as HTMLButtonElement;
  if (navigateButton) {
    navigateButton.addEventListener('click', (ev: MouseEvent) => {
      dateNavigation.showNavigationMenu(ev);
    });
  }

  if (viewRightClick) {
    containerEl.addEventListener('contextmenu', (event: MouseEvent) => {
      if (!event.defaultPrevented) {
        event.preventDefault();
        viewRightClick(event, cal);
      }
    });
  }

  (
    cal as unknown as {
      updateCurrentOrNextEventHighlight?: () => void;
      syncSelectedDate?: (date: Date) => void;
    }
  ).updateCurrentOrNextEventHighlight = highlightManager.updateCurrentOrNextEventHighlight;

  (
    cal as unknown as {
      syncSelectedDate?: (date: Date) => void;
      refreshResponsiveLayout?: () => void;
    }
  ).syncSelectedDate = (date: Date) => {
    selectedAgendaDate = new Date(date);
    if (cal?.view?.type === 'dayGridMonth') {
      applySelectedDayHighlight(date);
      if (shouldShowBottomAgenda()) {
        mobileAgendaManager.updateMobileAgenda(date, cal, wrappedEventClick);
      } else {
        mobileAgendaManager.hideMobileAgenda(cal);
      }
    }
  };

  (
    cal as unknown as {
      refreshResponsiveLayout?: () => void;
    }
  ).refreshResponsiveLayout = () => {
    syncResponsiveLayout(true);
    if (cal?.view?.type === 'dayGridMonth') {
      if (shouldShowBottomAgenda()) {
        mobileAgendaManager.updateMobileAgenda(
          selectedAgendaDate ?? cal.getDate(),
          cal,
          wrappedEventClick
        );
      } else {
        mobileAgendaManager.hideMobileAgenda(cal);
      }
    }
  };

  return cal;
}
