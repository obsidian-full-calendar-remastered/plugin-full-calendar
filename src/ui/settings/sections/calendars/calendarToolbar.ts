/**
 * @file calendarToolbar.ts
 * @brief Toolbar layout, view specifications, custom buttons, and search control for the calendar.
 *
 * @license See LICENSE.md
 */

import { Menu, Platform } from 'obsidian';
import { DateTime } from 'luxon';
import { t } from '../../../../features/i18n/i18n';
import { isPlainEscapeEvent } from '../../../../features/keyboard/guard';
import { isMobileOrTabletPlatform } from '../../../../features/keyboard/keyboardSettings';
import { trackMenu } from '../../../../features/keyboard/menuTracker';
import type { Calendar } from '@fullcalendar/core';
import type { createDateNavigation } from '../../../../features/navigation/DateNavigation';
import type { ExtraRenderProps } from './calendar';
import type { AllDaySlotMode } from '../../../../types/settings';
import { resolveAllDaySlotState } from '../../../calendar/CalendarViewConfigResolver';
import { isDayBeforeMonthLocale } from '../../../calendar/calendarLocale';
import { resolveDateAnchor } from '../../../../features/common/date/DateAnchorResolver';
import { formatDateKeyInZone } from './calendarInteractions';
import {
  COMPACT_DESKTOP_BREAKPOINT,
  COMPACT_DESKTOP_HINTS_OFFSET,
  MOBILE_BREAKPOINT,
  clampMultiDayCount,
  clampMultiWeekCount,
  negateDurationDelta,
  normalizeListSpan,
  normalizeTimelineSpan,
  resolveEffectiveViewSpan,
  resolveNavigationSteps,
  type NavigationUnit,
  type ViewSpanSettings
} from '../../../calendar/views/ViewRegistry';

export { COMPACT_DESKTOP_BREAKPOINT, COMPACT_DESKTOP_HINTS_OFFSET, MOBILE_BREAKPOINT };

export type ToolbarMode = 'narrow' | 'compact-desktop' | 'desktop';

export type ToolbarLayout = {
  mode: ToolbarMode;
  headerToolbar: { left: string; center: string; right: string } | false;
  footerToolbar: { left: string; right: string } | false;
};

export type TimeGridDayHeaderFormat =
  'auto' | 'ddmm-day' | 'mmdd-day' | 'day-ddmm' | 'day-mmdd' | 'ddmmyyyy-day' | 'mmddyyyy-day';

export type ViewSpec = {
  type: string;
  duration?: { days?: number; weeks?: number };
  dateIncrement?: { days?: number; weeks?: number };
  buttonText?: string;
  slotMinWidth?: number;
  dayHeaderContent?: (arg: { date: Date }) => string;
  listDayFormat?: Record<string, string>;
  listDaySideFormat?: Record<string, string>;
  dayMaxEventRows?: boolean;
  dayMaxEvents?: boolean;
};

export const formatTimeGridDayHeader = (
  date: Date,
  timeGridDayHeaderFormat?: string,
  intlLocale?: string
): string => {
  const format = (timeGridDayHeaderFormat as TimeGridDayHeaderFormat | undefined) || 'day-mmdd';
  const weekday = new Intl.DateTimeFormat(intlLocale || undefined, { weekday: 'short' }).format(
    date
  );
  const day = date.getDate();
  const month = date.getMonth() + 1;
  const dd = String(day).padStart(2, '0');
  const mm = String(month).padStart(2, '0');
  const yyyy = String(date.getFullYear());

  switch (format) {
    case 'auto':
      return isDayBeforeMonthLocale(intlLocale ?? 'en')
        ? `${weekday} ${day}/${month}`
        : `${weekday} ${month}/${day}`;
    case 'ddmm-day':
      return `${day}/${month} ${weekday}`;
    case 'mmdd-day':
      return `${month}/${day} ${weekday}`;
    case 'day-ddmm':
      return `${weekday} ${day}/${month}`;
    case 'ddmmyyyy-day':
      return `${dd}/${mm}/${yyyy} ${weekday}`;
    case 'mmddyyyy-day':
      return `${mm}/${dd}/${yyyy} ${weekday}`;
    case 'day-mmdd':
    default:
      return `${weekday} ${month}/${day}`;
  }
};

export function buildCalendarViews(options: {
  isNarrow: boolean;
  showResourceViews: boolean;
  timeGridDayHeaderFormat?: string;
  allDaySlotMode?: AllDaySlotMode;
  spans?: ViewSpanSettings;
  getIntlLocale?: () => string;
}): Record<string, ViewSpec> {
  const {
    isNarrow,
    showResourceViews,
    timeGridDayHeaderFormat,
    allDaySlotMode,
    spans,
    getIntlLocale
  } = options;
  const multiWeekCount = clampMultiWeekCount(spans?.multiWeekCount);
  const multiDayCount = clampMultiDayCount(spans?.multiDayCount);
  const listSpan = normalizeListSpan(spans?.listSpan);
  const timelineSpan = normalizeTimelineSpan(spans?.timelineSpan);

  // Scoped strictly to timeGrid views via the SSOT resolver so Month view's `dayMaxEvents` stays unaffected.
  const allDayState = resolveAllDaySlotState(allDaySlotMode !== 'hidden', allDaySlotMode);
  const timeGridAllDayOptions: Pick<ViewSpec, 'dayMaxEventRows' | 'dayMaxEvents'> = {
    ...(allDayState.dayMaxEventRows !== undefined && {
      dayMaxEventRows: allDayState.dayMaxEventRows
    }),
    ...(allDayState.dayMaxEvents !== undefined && {
      dayMaxEvents: allDayState.dayMaxEvents
    })
  };

  const views: Record<string, ViewSpec> = {
    timeGridWeek: {
      type: 'timeGrid',
      duration: { weeks: 1 },
      dateIncrement: { weeks: 1 },
      buttonText: 'week',
      dayHeaderContent: arg =>
        formatTimeGridDayHeader(arg.date, timeGridDayHeaderFormat, getIntlLocale?.()),
      ...timeGridAllDayOptions
    },
    timeGridDay: {
      type: 'timeGrid',
      duration: { days: 1 },
      dateIncrement: { days: 1 },
      buttonText: isNarrow ? '1' : 'day',
      dayHeaderContent: arg =>
        formatTimeGridDayHeader(arg.date, timeGridDayHeaderFormat, getIntlLocale?.()),
      ...timeGridAllDayOptions
    },
    timeGrid3Days: {
      type: 'timeGrid',
      duration: { days: 3 },
      dateIncrement: { days: 1 },
      buttonText: '3',
      dayHeaderContent: arg =>
        formatTimeGridDayHeader(arg.date, timeGridDayHeaderFormat, getIntlLocale?.()),
      ...timeGridAllDayOptions
    },
    timeGridMultiDay: {
      type: 'timeGrid',
      duration: { days: multiDayCount },
      dateIncrement: { days: 1 },
      buttonText: `${multiDayCount}d`,
      dayHeaderContent: arg =>
        formatTimeGridDayHeader(arg.date, timeGridDayHeaderFormat, getIntlLocale?.()),
      ...timeGridAllDayOptions
    },
    dayGridMultiWeek: {
      type: 'dayGrid',
      duration: { weeks: multiWeekCount },
      dateIncrement: { weeks: 1 },
      buttonText: `${multiWeekCount}w`
    },
    listMulti: {
      type: 'list',
      duration: listSpan.unit === 'day' ? { days: listSpan.count } : { weeks: listSpan.count },
      dateIncrement: listSpan.unit === 'day' ? { days: 1 } : { weeks: 1 },
      buttonText: listSpan.unit === 'day' ? `${listSpan.count}d` : `${listSpan.count}w`,
      listDayFormat: { weekday: 'long' },
      listDaySideFormat: { month: 'long', day: 'numeric', year: 'numeric' }
    }
  };

  if (showResourceViews) {
    views.resourceTimelineDay = {
      type: 'resourceTimeline',
      duration: { days: 1 },
      dateIncrement: { days: 1 },
      buttonText: 'Timeline day'
    };
    views.resourceTimelineWeek = {
      type: 'resourceTimeline',
      duration: { weeks: 1 },
      dateIncrement: { weeks: 1 },
      buttonText: 'Timeline week',
      slotMinWidth: 100
    };
    views.resourceTimelineMulti = {
      type: 'resourceTimeline',
      duration:
        timelineSpan.unit === 'day' ? { days: timelineSpan.count } : { weeks: timelineSpan.count },
      dateIncrement: timelineSpan.unit === 'day' ? { days: 1 } : { weeks: 1 },
      buttonText: timelineSpan.unit === 'day' ? `${timelineSpan.count}d` : `${timelineSpan.count}w`,
      slotMinWidth: timelineSpan.unit === 'week' && timelineSpan.count >= 2 ? 60 : 100
    };
  }

  return views;
}

export function getToolbarLayout(
  windowWidth: number,
  options: {
    forceNarrow?: boolean;
    customButtons?: ExtraRenderProps['customButtons'];
    showResourceViews: boolean;
    hintsVisible?: boolean;
  }
): ToolbarLayout {
  const { forceNarrow, customButtons, showResourceViews, hintsVisible } = options;
  const narrow = !!forceNarrow || Platform.isPhone || windowWidth < MOBILE_BREAKPOINT;
  const effectiveCompactBreakpoint =
    COMPACT_DESKTOP_BREAKPOINT +
    (hintsVisible && !isMobileOrTabletPlatform() ? COMPACT_DESKTOP_HINTS_OFFSET : 0);

  const hasButton = (name: string): boolean => {
    if (['prev', 'next', 'prevYear', 'nextYear', 'today', 'title'].includes(name)) {
      return true;
    }
    if (['prevJump', 'nextJump', 'views', 'search', 'navigate', 'more'].includes(name)) {
      return true;
    }
    if (name === 'timeline') {
      return showResourceViews;
    }
    return !!(customButtons && customButtons[name]);
  };

  const filterToolbarString = (str: string): string => {
    return str
      .split(' ')
      .map(group => {
        return group
          .split(',')
          .filter(btn => hasButton(btn))
          .join(',');
      })
      .filter(group => group.length > 0)
      .join(' ');
  };

  if (narrow) {
    return {
      mode: 'narrow',
      headerToolbar: {
        left: 'title',
        center: '',
        right: filterToolbarString('prev,today,next search more')
      },
      footerToolbar: false
    };
  }

  if (windowWidth < effectiveCompactBreakpoint) {
    return {
      mode: 'compact-desktop',
      headerToolbar: {
        left: filterToolbarString('prevJump,prev,today,next,nextJump search'),
        center: 'title',
        right: filterToolbarString('analysis more')
      },
      footerToolbar: false
    };
  }

  const fullDesktopViewGroup = ['views', showResourceViews ? 'timeline' : null]
    .filter(Boolean)
    .join(',');

  return {
    mode: 'desktop',
    headerToolbar: {
      left: filterToolbarString('workspace prevJump,prev,today,navigate,next,nextJump search'),
      center: 'title',
      right: filterToolbarString(`analysis ${fullDesktopViewGroup}`)
    },
    footerToolbar: false
  };
}

export interface ViewMenuContext {
  spans?: ViewSpanSettings;
  initialView?: { desktop?: string; mobile?: string };
}

export function addViewOptionsToMenu(
  menu: Menu,
  mode: ToolbarMode,
  getCalendar: () => Calendar | null,
  context?: ViewMenuContext
): void {
  const spans = context?.spans;
  const initialView = context?.initialView;
  const activeViewType = getCalendar()?.view?.type;

  const hasMultiWeek =
    spans?.multiWeekCount !== undefined ||
    initialView?.desktop === 'dayGridMultiWeek' ||
    initialView?.mobile === 'dayGridMultiWeek' ||
    activeViewType === 'dayGridMultiWeek';

  const multiDayCount = clampMultiDayCount(spans?.multiDayCount);
  const hasMultiDay =
    spans?.multiDayCount !== undefined ||
    initialView?.desktop === 'timeGridMultiDay' ||
    initialView?.mobile === 'timeGridMultiDay' ||
    activeViewType === 'timeGridMultiDay';

  const hasMultiList =
    spans?.listSpan !== undefined ||
    initialView?.desktop === 'listMulti' ||
    initialView?.mobile === 'listMulti' ||
    activeViewType === 'listMulti';

  const viewOptions: Record<string, string> = {};
  viewOptions.dayGridMonth = t('settings.viewOptions.month');
  if (hasMultiWeek) {
    viewOptions.dayGridMultiWeek = t('ui.toolbar.multiWeekOption', {
      count: clampMultiWeekCount(spans?.multiWeekCount)
    });
  }

  if (mode === 'narrow') {
    if (hasMultiDay && multiDayCount === 3 && activeViewType === 'timeGridMultiDay') {
      viewOptions.timeGridMultiDay = t('settings.viewOptions.threeDays');
    } else {
      viewOptions.timeGrid3Days = t('settings.viewOptions.threeDays');
      if (hasMultiDay && multiDayCount !== 3) {
        viewOptions.timeGridMultiDay = t('ui.toolbar.multiDayOption', { count: multiDayCount });
      }
    }
  } else {
    viewOptions.timeGridWeek = t('settings.viewOptions.week');
    if (hasMultiDay) {
      viewOptions.timeGridMultiDay = t('ui.toolbar.multiDayOption', { count: multiDayCount });
    }
  }

  viewOptions.timeGridDay = t('settings.viewOptions.day');
  viewOptions.listWeek = t('settings.viewOptions.list');
  if (hasMultiList) {
    const listSpan = normalizeListSpan(spans?.listSpan);
    viewOptions.listMulti =
      listSpan.unit === 'day'
        ? t('ui.toolbar.multiListDaysOption', { count: listSpan.count })
        : t('ui.toolbar.multiListWeeksOption', { count: listSpan.count });
  }

  for (const [viewName, viewLabel] of Object.entries(viewOptions)) {
    menu.addItem(item => {
      item.setTitle(viewLabel).onClick(() => {
        getCalendar()?.changeView(viewName);
      });
      if (activeViewType && typeof item.setIcon === 'function') {
        item.setIcon(activeViewType === viewName ? 'check' : '');
      }
    });
  }
}

export function addTimelineOptionsToMenu(
  menu: Menu,
  getCalendar: () => Calendar | null,
  context?: ViewMenuContext
): void {
  const spans = context?.spans;
  const initialView = context?.initialView;
  const activeViewType = getCalendar()?.view?.type;

  const hasMultiTimeline =
    spans?.timelineSpan !== undefined ||
    initialView?.desktop === 'resourceTimelineMulti' ||
    initialView?.mobile === 'resourceTimelineMulti' ||
    activeViewType === 'resourceTimelineMulti';

  const items: [string, string][] = [
    ['resourceTimelineWeek', t('ui.toolbar.timelineWeek')],
    ['resourceTimelineDay', t('ui.toolbar.timelineDay')]
  ];

  if (hasMultiTimeline) {
    const timelineSpan = normalizeTimelineSpan(spans?.timelineSpan);
    const label =
      timelineSpan.unit === 'day'
        ? t('ui.toolbar.timelineMultiDaysOption', { count: timelineSpan.count })
        : t('ui.toolbar.timelineMultiWeeksOption', { count: timelineSpan.count });
    items.push(['resourceTimelineMulti', label]);
  }

  for (const [viewName, label] of items) {
    menu.addItem(item => {
      item.setTitle(label).onClick(() => {
        getCalendar()?.changeView(viewName);
      });
      if (activeViewType && typeof item.setIcon === 'function') {
        item.setIcon(activeViewType === viewName ? 'check' : '');
      }
    });
  }
}

export function syncRollingTodayButtonState(options: {
  containerEl: HTMLElement;
  viewType?: string;
  currentStart?: Date;
  spans?: ViewSpanSettings;
  timeZone?: string;
  firstDay?: number;
  weekends?: boolean;
  hiddenDays?: number[];
  now?: Date;
}): void {
  const {
    containerEl,
    viewType,
    currentStart,
    spans,
    timeZone,
    firstDay = 0,
    weekends,
    hiddenDays,
    now = new Date()
  } = options;
  if (!viewType || !currentStart) {
    return;
  }
  const { unit, count } = resolveEffectiveViewSpan(viewType, spans);
  if (count <= 1) {
    return;
  }

  const currentStartKey = formatDateKeyInZone(currentStart, timeZone);
  const todayKey = formatDateKeyInZone(now, timeZone);
  const baseAnchorKey =
    unit === 'week'
      ? (resolveDateAnchor('thisWeek', DateTime.fromISO(todayKey), true, firstDay) ?? todayKey)
      : todayKey;

  let expectedDt = DateTime.fromISO(baseAnchorKey);
  const excludedDows = new Set<number>(hiddenDays ?? []);
  if (weekends === false) {
    excludedDows.add(0);
    excludedDows.add(6);
  }
  const spanDays = unit === 'week' ? count * 7 : count;
  if (expectedDt.isValid && excludedDows.size > 0 && excludedDows.size < 7 && spanDays < 7) {
    let allDaysHidden = true;
    for (let offset = 0; offset < spanDays; offset++) {
      if (!excludedDows.has(expectedDt.plus({ days: offset }).weekday % 7)) {
        allDaysHidden = false;
        break;
      }
    }
    if (allDaysHidden) {
      for (let i = 0; i < 7 && excludedDows.has(expectedDt.weekday % 7); i++) {
        expectedDt = expectedDt.plus({ days: 1 });
      }
    }
  }
  const expectedStartKey = expectedDt.isValid
    ? (expectedDt.toISODate() ?? baseAnchorKey)
    : baseAnchorKey;

  if (currentStartKey !== expectedStartKey) {
    containerEl.querySelectorAll<HTMLButtonElement>('.fc-today-button').forEach(btn => {
      btn.disabled = false;
      btn.removeAttribute('disabled');
    });
  }
}

export function triggerCoarseJump(
  cal: Calendar | null,
  direction: -1 | 1,
  spans?: ViewSpanSettings
): void {
  if (!cal || typeof cal.incrementDate !== 'function') {
    return;
  }
  const { coarseStep } = resolveNavigationSteps(cal.view?.type, spans);
  cal.incrementDate(direction < 0 ? negateDurationDelta(coarseStep) : coarseStep);
}

function getLocalizedUnitLabel(unit: NavigationUnit, count: number): string {
  const plural = count !== 1;
  switch (unit) {
    case 'day':
      return plural ? t('ui.toolbar.units.days') : t('ui.toolbar.units.day');
    case 'week':
      return plural ? t('ui.toolbar.units.weeks') : t('ui.toolbar.units.week');
    case 'month':
      return plural ? t('ui.toolbar.units.months') : t('ui.toolbar.units.month');
    case 'year':
      return plural ? t('ui.toolbar.units.years') : t('ui.toolbar.units.year');
  }
}

export function updateNavigationButtonTooltips(
  containerEl: HTMLElement,
  viewType: string | undefined,
  spans?: ViewSpanSettings
): void {
  const steps = resolveNavigationSteps(viewType, spans);
  const fineUnitLabel = getLocalizedUnitLabel(steps.fineUnit, steps.fineCount);
  const coarseUnitLabel = getLocalizedUnitLabel(steps.coarseUnit, steps.coarseCount);

  const prevHint = t('ui.toolbar.navHints.prev', { unit: fineUnitLabel });
  const nextHint = t('ui.toolbar.navHints.next', { unit: fineUnitLabel });
  const prevJumpHint = t('ui.toolbar.navHints.jumpBack', {
    count: steps.coarseCount,
    unit: coarseUnitLabel
  });
  const nextJumpHint = t('ui.toolbar.navHints.jumpForward', {
    count: steps.coarseCount,
    unit: coarseUnitLabel
  });

  const applyHint = (selector: string, hint: string) => {
    containerEl.querySelectorAll<HTMLElement>(selector).forEach(btn => {
      btn.setAttribute('title', hint);
      btn.setAttribute('aria-label', hint);
    });
  };

  applyHint('.fc-prev-button', prevHint);
  applyHint('.fc-next-button', nextHint);
  applyHint('.fc-prevJump-button', prevJumpHint);
  applyHint('.fc-nextJump-button', nextJumpHint);
}

export type CustomToolbarButton = {
  text?: string;
  icon?: string;
  hint?: string;
  click: (ev: MouseEvent) => void;
};

export function buildCustomButtons(options: {
  customButtons?: ExtraRenderProps['customButtons'];
  showResourceViews: boolean | (() => boolean);
  getToolbarMode: () => ToolbarMode;
  getCalendar: () => Calendar | null;
  getDateNavigation: () => ReturnType<typeof createDateNavigation> | null;
  containerEl: HTMLElement;
  getSpans?: () => ViewSpanSettings;
  getInitialView?: () => { desktop?: string; mobile?: string } | undefined;
}): Record<string, CustomToolbarButton> {
  const {
    customButtons,
    showResourceViews,
    getToolbarMode,
    getCalendar,
    getDateNavigation,
    containerEl,
    getSpans,
    getInitialView
  } = options;

  const resolveShowResourceViews = () =>
    typeof showResourceViews === 'function' ? showResourceViews() : showResourceViews;
  const resolveSpans = () => getSpans?.();
  const resolveInitView = () => getInitialView?.();

  const customButtonConfig: Record<string, CustomToolbarButton> = {
    ...customButtons
  };

  customButtonConfig.prevJump = {
    icon: 'chevrons-left',
    hint: t('ui.toolbar.jumpBackward'),
    click: () => {
      triggerCoarseJump(getCalendar(), -1, resolveSpans());
    }
  };

  customButtonConfig.nextJump = {
    icon: 'chevrons-right',
    hint: t('ui.toolbar.jumpForward'),
    click: () => {
      triggerCoarseJump(getCalendar(), 1, resolveSpans());
    }
  };

  // Always add the "Views" dropdown
  customButtonConfig.views = {
    text: t('ui.toolbar.viewDropdown'),
    click: (ev: MouseEvent) => {
      const menu = new Menu();
      addViewOptionsToMenu(menu, getToolbarMode(), getCalendar, {
        spans: resolveSpans(),
        initialView: resolveInitView()
      });
      menu.showAtMouseEvent(ev);
      trackMenu(menu, 'views');
    }
  };

  customButtonConfig.search = {
    text: '⌕',
    click: () => {
      const searchBtn = containerEl.querySelector<HTMLButtonElement>('.fc-search-button');
      if (searchBtn?.dataset.ofcSearchBound === 'true') {
        return;
      }
      const input = containerEl.querySelector<HTMLInputElement>('.ofc-toolbar-search-input');
      const wrap = containerEl.querySelector<HTMLElement>('.ofc-toolbar-search-input-wrap');
      if (!input || !wrap) {
        return;
      }
      const isCompactSearch = getToolbarMode() === 'narrow' || Platform.isPhone;
      wrap.setCssProps({ width: isCompactSearch ? '140px' : '180px' });
      input.focus();
      input.select();
    }
  };

  // Add the "Navigate" dropdown - will be configured after calendar creation
  customButtonConfig.navigate = {
    text: '▾',
    click: (ev: MouseEvent) => {
      getDateNavigation()?.showNavigationMenu(ev);
    }
  };

  // Keep compact layouts uncluttered by routing secondary actions into a single menu.
  customButtonConfig.more = {
    text: t('ui.toolbar.moreDropdown'),
    click: (ev: MouseEvent) => {
      const menu = new Menu();

      if (customButtons?.workspace) {
        menu.addItem(item => {
          item.setTitle(t('ui.toolbar.workspace')).onClick(() => {
            void customButtons.workspace.click(ev);
          });
        });
      }

      menu.addItem(item => {
        item.setTitle(t('ui.toolbar.goToDate')).onClick(() => {
          getDateNavigation()?.showNavigationMenu(ev);
        });
      });

      const mode = getToolbarMode();
      if (mode === 'narrow') {
        menu.addItem(item => {
          item.setTitle(t('ui.toolbar.jumpBackward')).onClick(() => {
            triggerCoarseJump(getCalendar(), -1, resolveSpans());
          });
        });
        menu.addItem(item => {
          item.setTitle(t('ui.toolbar.jumpForward')).onClick(() => {
            triggerCoarseJump(getCalendar(), 1, resolveSpans());
          });
        });
      }

      if (mode === 'compact-desktop' || mode === 'narrow') {
        menu.addSeparator();
        addViewOptionsToMenu(menu, mode, getCalendar, {
          spans: resolveSpans(),
          initialView: resolveInitView()
        });
      }

      if (resolveShowResourceViews()) {
        menu.addSeparator();
        addTimelineOptionsToMenu(menu, getCalendar, {
          spans: resolveSpans(),
          initialView: resolveInitView()
        });
      }

      menu.showAtMouseEvent(ev);
      trackMenu(menu, 'more');
    }
  };

  // Always register "Timeline" custom button; toolbar layout controls visibility via hasButton('timeline')
  customButtonConfig.timeline = {
    text: t('ui.toolbar.timelineDropdown'),
    click: (ev: MouseEvent) => {
      if (!resolveShowResourceViews()) {
        return;
      }
      const menu = new Menu();
      addTimelineOptionsToMenu(menu, getCalendar, {
        spans: resolveSpans(),
        initialView: resolveInitView()
      });
      menu.showAtMouseEvent(ev);
      trackMenu(menu, 'timeline');
    }
  };

  return customButtonConfig;
}

export function createToolbarSearchController(options: {
  containerEl: HTMLElement;
  initialSearchQuery?: string;
  onSearchQueryChange?: (query: string) => void;
}): {
  ensureToolbarSearchControl: () => void;
  getSearchQuery: () => string;
  destroy: () => void;
} {
  const { containerEl, initialSearchQuery, onSearchQueryChange } = options;

  let searchQuery = initialSearchQuery || '';
  let searchExpanded = !!searchQuery;
  let searchDebounceId: number | null = null;

  const scheduleSearchQueryUpdate = () => {
    if (searchDebounceId !== null) {
      window.clearTimeout(searchDebounceId);
    }
    searchDebounceId = window.setTimeout(() => {
      onSearchQueryChange?.(searchQuery);
    }, 80);
  };

  const ensureToolbarSearchControl = () => {
    const searchButtonEl = containerEl.querySelector<HTMLButtonElement>('.fc-search-button');
    if (!searchButtonEl) {
      return;
    }

    const allWrapEls = Array.from(
      containerEl.querySelectorAll<HTMLElement>('.ofc-toolbar-search-input-wrap')
    );
    const anchoredWrapEl = searchButtonEl.nextElementSibling;
    const keepWrapEl = allWrapEls.find(wrapEl => wrapEl === anchoredWrapEl) ?? null;

    for (const wrapEl of allWrapEls) {
      if (keepWrapEl && wrapEl === keepWrapEl) {
        continue;
      }
      wrapEl.remove();
    }

    const getExpandedSearchWidth = (toolbarEl: Element | null): string => {
      if (Platform.isPhone || toolbarEl?.closest('.ofc-is-narrow')) return '140px';
      if (toolbarEl?.closest('.ofc-is-compact-desktop')) return '130px';
      return '180px';
    };

    if (searchButtonEl.dataset.ofcSearchBound === 'true' && keepWrapEl) {
      const isSearchActive = searchExpanded || !!searchQuery;
      const toolbarEl = searchButtonEl.closest('.fc-toolbar');
      keepWrapEl.setCssProps({
        width: isSearchActive ? getExpandedSearchWidth(toolbarEl) : '0px'
      });
      keepWrapEl.toggleClass('is-active-query', !!searchQuery);
      toolbarEl?.classList.toggle('ofc-search-active', isSearchActive);
      return;
    }

    searchButtonEl.dataset.ofcSearchBound = 'true';
    searchButtonEl.type = 'button';
    searchButtonEl.ariaLabel = t('ui.toolbar.searchEvents');
    searchButtonEl.toggleClass('clickable-icon', true);
    searchButtonEl.parentElement?.toggleClass('ofc-toolbar-search-host', true);

    const inputWrapEl =
      keepWrapEl ||
      (() => {
        const wrapEl = createDiv({ cls: 'ofc-toolbar-search-input-wrap' });
        const toolbarEl = searchButtonEl.closest('.fc-toolbar');
        wrapEl.setCssProps({
          width: searchExpanded || searchQuery ? getExpandedSearchWidth(toolbarEl) : '0px'
        });

        const inputEl = createEl('input', {
          cls: 'ofc-toolbar-search-input',
          attr: { type: 'text', placeholder: 'Search events...', 'aria-label': 'Search events' },
          value: searchQuery
        });

        const clearEl = createEl('button', {
          cls: 'clickable-icon ofc-toolbar-search-clear',
          text: '×',
          attr: { type: 'button', 'aria-label': 'Clear search' }
        });
        clearEl.setCssProps({ display: searchQuery ? 'inline-flex' : 'none' });

        wrapEl.appendChild(inputEl);
        wrapEl.appendChild(clearEl);
        searchButtonEl.insertAdjacentElement('afterend', wrapEl);
        return wrapEl;
      })();

    const searchInputEl = inputWrapEl.querySelector<HTMLInputElement>('.ofc-toolbar-search-input');
    const clearButtonEl = inputWrapEl.querySelector<HTMLButtonElement>('.ofc-toolbar-search-clear');
    if (!searchInputEl || !clearButtonEl) {
      return;
    }

    searchInputEl.value = searchQuery;

    const syncState = () => {
      const isSearchActive = searchExpanded || !!searchQuery;
      const toolbarEl = searchButtonEl.closest('.fc-toolbar');
      inputWrapEl.setCssProps({
        width: isSearchActive ? getExpandedSearchWidth(toolbarEl) : '0px'
      });
      clearButtonEl.setCssProps({ display: searchQuery ? 'inline-flex' : 'none' });
      searchButtonEl.toggleClass('is-active', isSearchActive);
      inputWrapEl.toggleClass('is-active-query', !!searchQuery);
      toolbarEl?.classList.toggle('ofc-search-active', isSearchActive);
    };

    searchButtonEl.addEventListener('click', () => {
      searchExpanded = true;
      syncState();
      searchInputEl.focus();
      searchInputEl.select();
    });

    searchInputEl.addEventListener('input', () => {
      searchQuery = searchInputEl.value;
      syncState();
      scheduleSearchQueryUpdate();
    });

    searchInputEl.addEventListener('blur', () => {
      if (searchQuery) {
        return;
      }
      searchExpanded = false;
      syncState();
    });

    searchInputEl.addEventListener('keydown', evt => {
      if (isPlainEscapeEvent(evt)) {
        evt.preventDefault();
        evt.stopPropagation();
        if (searchQuery) {
          searchQuery = '';
          searchInputEl.value = '';
          scheduleSearchQueryUpdate();
          syncState();
        } else {
          searchExpanded = false;
          syncState();
          searchInputEl.blur();
        }
      }
    });

    clearButtonEl.addEventListener('mousedown', evt => {
      evt.preventDefault();
      searchQuery = '';
      searchInputEl.value = '';
      scheduleSearchQueryUpdate();
      syncState();
      searchInputEl.focus();
    });

    syncState();
  };

  return {
    ensureToolbarSearchControl,
    getSearchQuery: () => searchQuery,
    destroy: () => {
      if (searchDebounceId !== null) {
        window.clearTimeout(searchDebounceId);
        searchDebounceId = null;
      }
    }
  };
}
