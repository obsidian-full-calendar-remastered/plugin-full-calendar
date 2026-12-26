/**
 * @file mobileMonthAgenda.ts
 * @brief Narrow/mobile month view agenda drawer, compact dot indicators,
 * resizable/collapsible vertical splitter, per-device layout persistence,
 * and SSOT day-grid click/select interaction controller.
 *
 * @license See LICENSE.md
 */

import type { Calendar, DateSelectArg, EventApi, EventClickArg } from '@fullcalendar/core';
import type { DateClickArg } from '@fullcalendar/interaction';
import { DateTime } from 'luxon';
import { setIcon } from 'obsidian';
import { PluginState } from '../../../../core/PluginState';
import { diffCivilDays, formatDateInZone, resolveEffectiveTimezone } from '../../../../core/time';
import { t } from '../../../../features/i18n/i18n';
import { isDayGridView } from '../../../calendar/views/ViewRegistry';
import type { ExtraRenderProps } from './calendar';
import { createCalendarChildElement } from './calendarDom';
import { appendEventLocationElement } from './calendarEventLocation';
import { compareMobileDayEvents } from './calendarEventOrder';
import { getTimedEventEndMs, stampEndedEventElement } from './calendarEventTiming';

const MAX_MONTH_CELL_DOTS = 4;

export const MOBILE_AGENDA_LAYOUT_STORAGE_KEY = 'ofc-mobile-agenda-layout';
const DEFAULT_SPLIT_RATIO = 0.58;
const MIN_SPLIT_RATIO = 0.3;
const MAX_SPLIT_RATIO = 0.85;
const COLLAPSE_THRESHOLD_RATIO = 0.88;
const MIN_EXPANDED_AGENDA_PX = 64;
const SPLIT_KEYBOARD_STEP = 0.05;

interface PersistedAgendaLayout {
  splitRatio: number;
  isCollapsed: boolean;
}

type LocalStorageAppLike = {
  loadLocalStorage?: (key: string) => unknown;
  saveLocalStorage?: (key: string, data: unknown) => void;
};

const ISO_DATE_PREFIX_RE = /^\d{4}-\d{2}-\d{2}/;
const ISO_DATE_EXACT_RE = /^\d{4}-\d{2}-\d{2}$/;

const isIsoDateString = (value: unknown): value is string =>
  typeof value === 'string' && ISO_DATE_PREFIX_RE.test(value);

const extractDateKey = (value: Date | string, timeZone?: string): string => {
  if (isIsoDateString(value)) {
    return value.slice(0, 10);
  }
  return formatDateKeyInZone(value instanceof Date ? value : new Date(value), timeZone);
};

const getLocalStorageApp = (): LocalStorageAppLike | null => {
  try {
    return PluginState.getPlugin()?.app ?? null;
  } catch {
    return null;
  }
};

const clampSplitRatio = (ratio: number): number => {
  if (!Number.isFinite(ratio)) {
    return DEFAULT_SPLIT_RATIO;
  }
  return Math.max(MIN_SPLIT_RATIO, Math.min(MAX_SPLIT_RATIO, ratio));
};

const loadAgendaLayout = (): PersistedAgendaLayout => {
  const defaults: PersistedAgendaLayout = {
    splitRatio: DEFAULT_SPLIT_RATIO,
    isCollapsed: false
  };
  const app = getLocalStorageApp();
  if (!app || typeof app.loadLocalStorage !== 'function') {
    return defaults;
  }
  try {
    const raw = app.loadLocalStorage(MOBILE_AGENDA_LAYOUT_STORAGE_KEY);
    if (!raw) {
      return defaults;
    }
    const parsed: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!parsed || typeof parsed !== 'object') {
      return defaults;
    }
    const record = parsed as Partial<PersistedAgendaLayout>;
    return {
      splitRatio:
        typeof record.splitRatio === 'number'
          ? clampSplitRatio(record.splitRatio)
          : DEFAULT_SPLIT_RATIO,
      isCollapsed: record.isCollapsed === true
    };
  } catch {
    return defaults;
  }
};

const saveAgendaLayout = (layout: PersistedAgendaLayout): void => {
  const app = getLocalStorageApp();
  if (!app || typeof app.saveLocalStorage !== 'function') {
    return;
  }
  try {
    app.saveLocalStorage(
      MOBILE_AGENDA_LAYOUT_STORAGE_KEY,
      JSON.stringify({
        splitRatio: clampSplitRatio(layout.splitRatio),
        isCollapsed: layout.isCollapsed
      })
    );
  } catch {
    // Ignore storage errors (e.g. quota exceeded or unavailable in tests).
  }
};

const resolveZoneOption = (timeZone?: string): string | undefined => {
  const effective = resolveEffectiveTimezone(timeZone);
  return effective === 'local' ? undefined : effective;
};

export const formatDateKeyInZone = (date: Date, timeZone?: string): string => {
  const zone = resolveZoneOption(timeZone) ?? 'local';
  const formatted = formatDateInZone(date, zone);
  if (formatted) {
    return formatted;
  }
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const getDayMillisBoundsInZone = (
  dateKey: string,
  timeZone?: string
): { startOfDay: number; endOfDay: number } => {
  const zone = resolveZoneOption(timeZone);
  const startDt = (zone ? DateTime.fromISO(dateKey, { zone }) : DateTime.fromISO(dateKey)).startOf(
    'day'
  );
  if (startDt.isValid) {
    return {
      startOfDay: startDt.toMillis(),
      endOfDay: startDt.plus({ days: 1 }).toMillis()
    };
  }
  const [y, m, d] = dateKey.split('-').map(Number);
  return {
    startOfDay: new Date(y, (m || 1) - 1, d || 1).getTime(),
    endOfDay: new Date(y, (m || 1) - 1, (d || 1) + 1).getTime()
  };
};

export const getDayBoundsInZone = (
  dateKey: string,
  timeZone?: string
): { startOfDay: number; endOfDay: number; startDate: Date; endDate: Date } => {
  const { startOfDay, endOfDay } = getDayMillisBoundsInZone(dateKey, timeZone);
  return {
    startOfDay,
    endOfDay,
    startDate: new Date(startOfDay),
    endDate: new Date(endOfDay)
  };
};

export const isSingleAllDaySpan = (
  info: { start: Date; end: Date; allDay: boolean; startStr?: string; endStr?: string },
  timeZone?: string
): boolean => {
  if (!info.allDay) {
    return false;
  }
  const startKey = extractDateKey(
    isIsoDateString(info.startStr) ? info.startStr : info.start,
    timeZone
  );
  const endKey = extractDateKey(isIsoDateString(info.endStr) ? info.endStr : info.end, timeZone);

  const delta = diffCivilDays(startKey, endKey);
  if (delta !== null) {
    return delta <= 1;
  }
  return Math.abs(info.end.getTime() - info.start.getTime()) <= 25 * 60 * 60 * 1000;
};

export const isTouchInteractionEvent = (jsEvent?: Event | null): boolean => {
  if (!jsEvent) {
    return false;
  }
  if (jsEvent.type.startsWith('touch')) {
    return true;
  }
  const pointerType = (jsEvent as { pointerType?: unknown }).pointerType;
  return pointerType === 'touch';
};

const clearElementChildren = (el: HTMLElement): void => {
  if (typeof el.empty === 'function') {
    el.empty();
  } else {
    el.replaceChildren();
  }
};

export const eventOccursOnDay = (
  event: EventApi,
  dateKey: string,
  startOfDay: number,
  endOfDay: number
): boolean => {
  if (
    event.display === 'none' ||
    event.extendedProps?.isShadow ||
    event.extendedProps?.isAgentGhost
  ) {
    return false;
  }

  if (event.allDay) {
    const startStr = typeof event.startStr === 'string' ? event.startStr : '';
    const endStr = typeof event.endStr === 'string' ? event.endStr : '';
    if (isIsoDateString(startStr)) {
      const startDay = startStr.slice(0, 10);
      if (isIsoDateString(endStr)) {
        const endDay = endStr.slice(0, 10);
        if (endDay > startDay) {
          return dateKey >= startDay && dateKey < endDay;
        }
      }
      return dateKey === startDay;
    }

    const eventStart = event.start?.getTime();
    if (eventStart === undefined) {
      return false;
    }
    const rawEnd = event.end?.getTime();
    const eventEnd =
      rawEnd !== undefined && rawEnd > eventStart ? rawEnd : eventStart + 24 * 60 * 60 * 1000;
    return eventStart < endOfDay && eventEnd > startOfDay;
  }

  const eventStart = event.start?.getTime();
  if (eventStart === undefined) {
    return false;
  }
  const rawEnd = event.end?.getTime();
  const eventEnd = rawEnd !== undefined && rawEnd > eventStart ? rawEnd : eventStart + 1;
  return eventStart < endOfDay && eventEnd > startOfDay;
};

export interface MobileAgendaManager {
  updateMobileAgenda: (
    dateOrKey: Date | string,
    cal: Calendar | null,
    wrappedEventClick?: (info: EventClickArg) => void,
    options?: { syncDots?: boolean }
  ) => void;
  refreshIfOpen: (cal: Calendar | null, wrappedEventClick?: (info: EventClickArg) => void) => void;
  hideMobileAgenda: (cal: Calendar | null) => void;
  getSelectedDateKey: () => string | null;
  isCollapsed: () => boolean;
  setCollapsed: (collapsed: boolean, cal?: Calendar | null) => void;
  destroy: () => void;
}

export function createMobileAgendaManager(
  hostEl: HTMLElement,
  settings?: ExtraRenderProps,
  options?: { onResizeStart?: () => void; getIntlLocale?: () => string }
): MobileAgendaManager {
  let agendaEl: HTMLElement | null = null;
  let resizerEl: HTMLElement | null = null;
  let headerEl: HTMLElement | null = null;
  let titleEl: HTMLHeadingElement | null = null;
  let toggleBtnEl: HTMLButtonElement | null = null;
  let addBtnEl: HTMLButtonElement | null = null;
  let listEl: HTMLElement | null = null;

  let selectedDateKey: string | null = null;
  let isOpen = false;
  let isDestroyed = false;
  let lastCal: Calendar | null = null;
  let lastRenderedCollapsed: boolean | null = null;
  let pendingResizeRaf: number | null = null;
  let pendingGridSyncRaf: number | null = null;

  const initialLayout = loadAgendaLayout();
  let splitRatio = initialLayout.splitRatio;
  let collapsed = initialLayout.isCollapsed;

  let isDragging = false;
  let activePointerId: number | null = null;

  const getOwnerDocument = (): Document => hostEl.ownerDocument;
  const getOwnerWindow = (): Window => getOwnerDocument().defaultView ?? window;

  const scheduleCalendarResize = (cal: Calendar | null): void => {
    if (!cal || typeof cal.updateSize !== 'function' || isDestroyed) {
      return;
    }
    const win = getOwnerWindow();
    if (pendingResizeRaf !== null) {
      win.cancelAnimationFrame(pendingResizeRaf);
    }
    pendingResizeRaf = win.requestAnimationFrame(() => {
      pendingResizeRaf = null;
      if (!isDestroyed) {
        cal.updateSize();
      }
    });
  };

  const renderToggleButtonState = (force = false): void => {
    if (!force && lastRenderedCollapsed === collapsed) {
      return;
    }
    lastRenderedCollapsed = collapsed;

    if (titleEl) {
      if (collapsed) {
        titleEl.setAttribute('role', 'button');
        titleEl.setAttribute('tabindex', '0');
      } else {
        titleEl.removeAttribute('role');
        titleEl.removeAttribute('tabindex');
      }
    }

    if (!toggleBtnEl) {
      return;
    }
    const label = collapsed ? t('ui.agenda.expand') : t('ui.agenda.collapse');
    toggleBtnEl.setAttribute('aria-label', label);
    toggleBtnEl.setAttribute('title', label);
    toggleBtnEl.setAttribute('aria-expanded', String(!collapsed));
    clearElementChildren(toggleBtnEl);
    if (typeof setIcon === 'function') {
      setIcon(toggleBtnEl, collapsed ? 'chevron-up' : 'chevron-down');
    }
    if (!toggleBtnEl.firstChild) {
      toggleBtnEl.textContent = collapsed ? '▴' : '▾';
    }
  };

  const applySplitAndCollapseClasses = (): void => {
    const clampedPct = Math.round(clampSplitRatio(splitRatio) * 100);
    const pct = `${(clampSplitRatio(splitRatio) * 100).toFixed(2)}%`;
    hostEl.style.setProperty('--ofc-month-split-pct', pct);
    const showCollapsed = isOpen && collapsed;
    hostEl.classList.toggle('ofc-mobile-agenda-collapsed', showCollapsed);
    if (resizerEl) {
      resizerEl.setAttribute('aria-valuenow', String(showCollapsed ? 100 : clampedPct));
    }
    renderToggleButtonState();
  };

  const persistLayout = (): void => {
    saveAgendaLayout({ splitRatio, isCollapsed: collapsed });
  };

  const setCollapsedInternal = (
    nextCollapsed: boolean,
    cal?: Calendar | null,
    persist = true
  ): void => {
    const targetCal = cal ?? lastCal;
    const changed = collapsed !== nextCollapsed;
    collapsed = nextCollapsed;
    applySplitAndCollapseClasses();
    if (persist && changed) {
      persistLayout();
    }
    if (changed && isOpen) {
      scheduleCalendarResize(targetCal);
    }
  };

  const endDrag = (persist: boolean): void => {
    if (!isDragging) {
      return;
    }
    const win = getOwnerWindow();
    const doc = getOwnerDocument();
    isDragging = false;
    if (resizerEl && activePointerId !== null) {
      try {
        resizerEl.releasePointerCapture?.(activePointerId);
      } catch {
        // Ignore if capture was already released.
      }
    }
    activePointerId = null;
    doc.body?.classList.remove('ofc-agenda-is-resizing');
    win.removeEventListener('pointermove', onPointerMove);
    win.removeEventListener('pointerup', onPointerUp);
    win.removeEventListener('pointercancel', onPointerUp);
    if (persist) {
      persistLayout();
    }
  };

  const onPointerMove = (ev: PointerEvent): void => {
    if (!isDragging || isDestroyed) {
      return;
    }
    if (activePointerId !== null && ev.pointerId !== activePointerId) {
      return;
    }
    const rect = hostEl.getBoundingClientRect();
    const totalHeight = rect.height || hostEl.clientHeight;
    if (totalHeight <= 0) {
      return;
    }
    const offsetY = ev.clientY - rect.top;
    const rawRatio = offsetY / totalHeight;
    const remainingPx = totalHeight - offsetY;

    if (rawRatio >= COLLAPSE_THRESHOLD_RATIO || remainingPx < MIN_EXPANDED_AGENDA_PX) {
      if (!collapsed) {
        collapsed = true;
        applySplitAndCollapseClasses();
        scheduleCalendarResize(lastCal);
      }
      return;
    }

    collapsed = false;
    splitRatio = clampSplitRatio(rawRatio);
    applySplitAndCollapseClasses();
    scheduleCalendarResize(lastCal);
  };

  const onPointerUp = (ev: PointerEvent): void => {
    if (activePointerId !== null && ev.pointerId !== activePointerId) {
      return;
    }
    endDrag(true);
  };

  const onResizerPointerDown = (ev: PointerEvent): void => {
    if (ev.pointerType === 'mouse' && ev.button !== 0) {
      return;
    }
    if (hostEl.classList.contains('ofc-calendar-height-auto')) {
      return;
    }
    ev.preventDefault();
    ev.stopPropagation();
    options?.onResizeStart?.();

    const win = getOwnerWindow();
    const doc = getOwnerDocument();
    isDragging = true;
    activePointerId = ev.pointerId;
    try {
      resizerEl?.setPointerCapture?.(ev.pointerId);
    } catch {
      // Synthetic pointer events in tests may not register an active pointer id.
    }
    doc.body?.classList.add('ofc-agenda-is-resizing');
    win.addEventListener('pointermove', onPointerMove);
    win.addEventListener('pointerup', onPointerUp);
    win.addEventListener('pointercancel', onPointerUp);
  };

  const onResizerDoubleClick = (ev: MouseEvent): void => {
    if (hostEl.classList.contains('ofc-calendar-height-auto')) {
      return;
    }
    ev.preventDefault();
    ev.stopPropagation();
    setCollapsedInternal(!collapsed, lastCal, true);
  };

  const onResizerKeyDown = (ev: KeyboardEvent): void => {
    if (hostEl.classList.contains('ofc-calendar-height-auto')) {
      return;
    }
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      ev.stopPropagation();
      setCollapsedInternal(!collapsed, lastCal, true);
      return;
    }
    if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.key === 'ArrowUp' && collapsed) {
        setCollapsedInternal(false, lastCal, true);
        return;
      }
      const delta = ev.key === 'ArrowUp' ? -SPLIT_KEYBOARD_STEP : SPLIT_KEYBOARD_STEP;
      const nextRatio = splitRatio + delta;
      if (ev.key === 'ArrowDown' && nextRatio > MAX_SPLIT_RATIO) {
        setCollapsedInternal(true, lastCal, true);
        return;
      }
      splitRatio = clampSplitRatio(nextRatio);
      collapsed = false;
      applySplitAndCollapseClasses();
      persistLayout();
      scheduleCalendarResize(lastCal);
    }
  };

  const clearMonthDayDots = (): void => {
    hostEl.querySelectorAll('.ofc-month-day-dots').forEach(el => el.remove());
  };

  const syncSelectedDayClass = (dateKey: string | null): void => {
    hostEl.querySelectorAll<HTMLElement>('.fc-daygrid-day').forEach(cellEl => {
      const cellDateKey = cellEl.getAttribute('data-date');
      if (dateKey && cellDateKey === dateKey) {
        cellEl.classList.add('ofc-day-selected');
      } else {
        cellEl.classList.remove('ofc-day-selected');
      }
    });
  };

  const applyMonthDayDots = (cal: Calendar | null): void => {
    if (isDestroyed) {
      return;
    }
    const dayCells = hostEl.querySelectorAll<HTMLElement>('.fc-daygrid-day');
    if (dayCells.length === 0) {
      return;
    }
    const allEvents = isOpen && cal && typeof cal.getEvents === 'function' ? cal.getEvents() : null;

    dayCells.forEach(cellEl => {
      const cellDateKey = cellEl.getAttribute('data-date');
      const existingDots = cellEl.querySelector<HTMLElement>('.ofc-month-day-dots');
      if (!allEvents || !cellDateKey || !ISO_DATE_EXACT_RE.test(cellDateKey)) {
        existingDots?.remove();
        return;
      }

      const { startOfDay, endOfDay } = getDayMillisBoundsInZone(cellDateKey, settings?.timeZone);
      const matchingEvents = allEvents.filter((event: EventApi) =>
        eventOccursOnDay(event, cellDateKey, startOfDay, endOfDay)
      );
      if (matchingEvents.length === 0) {
        existingDots?.remove();
        return;
      }
      if (matchingEvents.length > 1) {
        matchingEvents.sort((a: EventApi, b: EventApi) => compareMobileDayEvents(a, b));
      }

      const frameEl = cellEl.querySelector<HTMLElement>('.fc-daygrid-day-frame') ?? cellEl;
      const dotsEl =
        existingDots && existingDots.parentElement === frameEl
          ? existingDots
          : (() => {
              existingDots?.remove();
              return createCalendarChildElement(frameEl, 'div', { cls: 'ofc-month-day-dots' });
            })();

      clearElementChildren(dotsEl);
      const visibleCount = Math.min(matchingEvents.length, MAX_MONTH_CELL_DOTS);
      for (let i = 0; i < visibleCount; i++) {
        const ev = matchingEvents[i];
        const dot = createCalendarChildElement(dotsEl, 'span', { cls: 'ofc-month-day-dot' });
        const color = ev.backgroundColor || ev.borderColor || 'var(--interactive-accent)';
        dot.style.setProperty('background-color', color);
      }
      if (matchingEvents.length > MAX_MONTH_CELL_DOTS) {
        createCalendarChildElement(dotsEl, 'span', {
          cls: 'ofc-month-day-dot-more',
          text: '+'
        });
      }
    });
  };

  const syncMonthGridVisuals = (
    dateKey: string | null,
    cal: Calendar | null,
    syncDots = true
  ): void => {
    const win = getOwnerWindow();
    if (pendingGridSyncRaf !== null) {
      win.cancelAnimationFrame(pendingGridSyncRaf);
      pendingGridSyncRaf = null;
    }

    syncSelectedDayClass(dateKey);
    if (syncDots) {
      applyMonthDayDots(cal);
    }

    // Defer a follow-up frame when FullCalendar has not mounted the target month's day cells yet.
    if (
      isOpen &&
      syncDots &&
      (!dateKey || !hostEl.querySelector(`.fc-daygrid-day[data-date="${dateKey}"]`))
    ) {
      pendingGridSyncRaf = win.requestAnimationFrame(() => {
        pendingGridSyncRaf = null;
        if (!isDestroyed && isOpen) {
          syncSelectedDayClass(selectedDateKey);
          applyMonthDayDots(lastCal);
        }
      });
    }
  };

  const ensureAgendaShell = (): HTMLElement => {
    if (agendaEl && agendaEl.parentElement === hostEl && listEl && titleEl) {
      return agendaEl;
    }

    const existing = hostEl.querySelector<HTMLElement>(':scope > .ofc-mobile-agenda');
    if (existing) {
      existing.remove();
    }

    agendaEl = createCalendarChildElement(hostEl, 'div', { cls: 'ofc-mobile-agenda' });

    const resizeLabel = t('ui.agenda.resizeHandle');
    resizerEl = createCalendarChildElement(agendaEl, 'div', {
      cls: 'ofc-mobile-agenda-resizer',
      attr: {
        role: 'separator',
        'aria-orientation': 'horizontal',
        tabindex: '0',
        'aria-valuemin': String(Math.round(MIN_SPLIT_RATIO * 100)),
        'aria-valuemax': '100',
        'aria-valuenow': String(Math.round(clampSplitRatio(splitRatio) * 100)),
        'aria-label': resizeLabel,
        title: resizeLabel
      }
    });
    createCalendarChildElement(resizerEl, 'div', { cls: 'ofc-mobile-agenda-resizer-pill' });
    resizerEl.addEventListener('pointerdown', onResizerPointerDown);
    resizerEl.addEventListener('dblclick', onResizerDoubleClick);
    resizerEl.addEventListener('keydown', onResizerKeyDown);

    headerEl = createCalendarChildElement(agendaEl, 'div', { cls: 'ofc-mobile-agenda-header' });
    titleEl = createCalendarChildElement(headerEl, 'h4', { cls: 'ofc-mobile-agenda-title' });
    titleEl.addEventListener('click', () => {
      if (collapsed) {
        setCollapsedInternal(false, lastCal, true);
      }
    });
    titleEl.addEventListener('keydown', ev => {
      if (collapsed && (ev.key === 'Enter' || ev.key === ' ')) {
        ev.preventDefault();
        ev.stopPropagation();
        setCollapsedInternal(false, lastCal, true);
      }
    });

    const actionsEl = createCalendarChildElement(headerEl, 'div', {
      cls: 'ofc-mobile-agenda-actions'
    });

    toggleBtnEl = createCalendarChildElement(actionsEl, 'button', {
      cls: 'clickable-icon ofc-mobile-agenda-toggle-btn',
      attr: { type: 'button' }
    });
    toggleBtnEl.addEventListener('click', ev => {
      ev.stopPropagation();
      setCollapsedInternal(!collapsed, lastCal, true);
    });
    renderToggleButtonState(true);

    if (settings?.select) {
      const createLabel = t('ui.agenda.createEvent');
      addBtnEl = createCalendarChildElement(actionsEl, 'button', {
        cls: 'clickable-icon ofc-mobile-agenda-add-btn',
        text: '+',
        attr: {
          type: 'button',
          'aria-label': createLabel,
          title: createLabel
        }
      });
      addBtnEl.addEventListener('click', ev => {
        ev.stopPropagation();
        if (!selectedDateKey) {
          return;
        }
        const { startDate, endDate } = getDayBoundsInZone(selectedDateKey, settings?.timeZone);
        void settings.select?.(
          new Date(startDate.getTime()),
          new Date(endDate.getTime()),
          true,
          'mobileAgenda'
        );
      });
    } else {
      addBtnEl = null;
    }

    listEl = createCalendarChildElement(agendaEl, 'div', { cls: 'ofc-mobile-agenda-list' });

    return agendaEl;
  };

  const hideMobileAgenda = (cal: Calendar | null): void => {
    const wasOpen = isOpen;
    endDrag(false);
    isOpen = false;
    selectedDateKey = null;
    hostEl.classList.remove('ofc-mobile-agenda-open', 'ofc-mobile-agenda-collapsed');
    clearMonthDayDots();
    syncSelectedDayClass(null);
    if (pendingGridSyncRaf !== null) {
      getOwnerWindow().cancelAnimationFrame(pendingGridSyncRaf);
      pendingGridSyncRaf = null;
    }
    if (wasOpen) {
      scheduleCalendarResize(cal);
    }
  };

  const updateAgendaInternal = (
    dateOrKey: Date | string,
    cal: Calendar | null,
    wrappedEventClick: ((info: EventClickArg) => void) | undefined,
    syncDots: boolean
  ): void => {
    if (isDestroyed || !cal) {
      return;
    }

    lastCal = cal;
    const dateKey = extractDateKey(dateOrKey, settings?.timeZone);
    selectedDateKey = dateKey;

    const { startOfDay, endOfDay, startDate } = getDayBoundsInZone(dateKey, settings?.timeZone);
    const zone = resolveZoneOption(settings?.timeZone);

    ensureAgendaShell();
    const wasOpen = isOpen;
    isOpen = true;
    hostEl.classList.add('ofc-mobile-agenda-open');
    applySplitAndCollapseClasses();
    syncMonthGridVisuals(dateKey, cal, syncDots || !wasOpen);

    if (!wasOpen) {
      scheduleCalendarResize(cal);
    }

    const activeLocale = options?.getIntlLocale?.() || undefined;
    if (titleEl) {
      const formattedDate = new Intl.DateTimeFormat(activeLocale, {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        ...(zone ? { timeZone: zone } : {})
      }).format(startDate);
      titleEl.textContent = formattedDate;
    }

    if (!listEl) {
      return;
    }
    clearElementChildren(listEl);

    const allEvents = typeof cal.getEvents === 'function' ? cal.getEvents() : [];
    const dayEvents = allEvents.filter((event: EventApi) =>
      eventOccursOnDay(event, dateKey, startOfDay, endOfDay)
    );

    if (dayEvents.length === 0) {
      createCalendarChildElement(listEl, 'div', {
        cls: 'ofc-mobile-agenda-empty',
        text: t('ui.agenda.noEvents')
      });
      return;
    }

    dayEvents.sort((a: EventApi, b: EventApi) => compareMobileDayEvents(a, b));

    dayEvents.forEach((event: EventApi) => {
      if (!listEl) {
        return;
      }
      const itemEl = createCalendarChildElement(listEl, 'div', { cls: 'ofc-mobile-agenda-item' });
      stampEndedEventElement(itemEl, getTimedEventEndMs(event), Boolean(settings?.dimEndedEvents));

      const dotEl = createCalendarChildElement(itemEl, 'div', {
        cls: 'ofc-mobile-agenda-item-dot'
      });
      const eventColor = event.backgroundColor || event.borderColor || 'var(--interactive-accent)';
      dotEl.style.setProperty('background-color', eventColor);

      const timeEl = createCalendarChildElement(itemEl, 'div', {
        cls: 'ofc-mobile-agenda-item-time'
      });
      if (event.allDay) {
        timeEl.textContent = t('ui.sidebar.allDay');
      } else if (event.start) {
        const timeFormatOptions: Intl.DateTimeFormatOptions = {
          hour: 'numeric',
          minute: '2-digit',
          hour12: !settings?.timeFormat24h,
          ...(zone ? { timeZone: zone } : {})
        };
        const startStr = new Intl.DateTimeFormat(activeLocale, timeFormatOptions).format(
          event.start
        );

        let endStr = '';
        if (event.end) {
          endStr = ` - ${new Intl.DateTimeFormat(activeLocale, timeFormatOptions).format(event.end)}`;
        }
        timeEl.textContent = `${startStr}${endStr}`;
      }

      const contentEl = createCalendarChildElement(itemEl, 'div', {
        cls: 'ofc-mobile-agenda-item-content'
      });

      createCalendarChildElement(contentEl, 'div', {
        cls: 'ofc-mobile-agenda-item-title',
        text: event.title
      });

      appendEventLocationElement(contentEl, event.extendedProps?.location, {
        extraClass: 'ofc-mobile-agenda-item-location'
      });

      itemEl.addEventListener('click', ev => {
        if (wrappedEventClick && cal) {
          wrappedEventClick({
            event,
            el: itemEl,
            jsEvent: ev,
            view: cal.view
          } as unknown as EventClickArg);
        }
      });
    });
  };

  const updateMobileAgenda = (
    dateOrKey: Date | string,
    cal: Calendar | null,
    wrappedEventClick?: (info: EventClickArg) => void,
    options?: { syncDots?: boolean }
  ): void => {
    updateAgendaInternal(dateOrKey, cal, wrappedEventClick, options?.syncDots ?? true);
  };

  const refreshIfOpen = (
    cal: Calendar | null,
    wrappedEventClick?: (info: EventClickArg) => void
  ): void => {
    if (!isOpen || !selectedDateKey || !cal || isDestroyed) {
      return;
    }
    updateAgendaInternal(selectedDateKey, cal, wrappedEventClick, true);
  };

  const destroy = (): void => {
    isDestroyed = true;
    endDrag(false);
    isOpen = false;
    selectedDateKey = null;
    lastCal = null;
    const win = getOwnerWindow();
    if (pendingResizeRaf !== null) {
      win.cancelAnimationFrame(pendingResizeRaf);
      pendingResizeRaf = null;
    }
    if (pendingGridSyncRaf !== null) {
      win.cancelAnimationFrame(pendingGridSyncRaf);
      pendingGridSyncRaf = null;
    }
    clearMonthDayDots();
    hostEl.classList.remove('ofc-mobile-agenda-open', 'ofc-mobile-agenda-collapsed');
    hostEl.style.removeProperty('--ofc-month-split-pct');
    if (resizerEl) {
      resizerEl.removeEventListener('pointerdown', onResizerPointerDown);
      resizerEl.removeEventListener('dblclick', onResizerDoubleClick);
      resizerEl.removeEventListener('keydown', onResizerKeyDown);
      resizerEl = null;
    }
    if (agendaEl) {
      agendaEl.remove();
      agendaEl = null;
    }
    headerEl = null;
    titleEl = null;
    toggleBtnEl = null;
    addBtnEl = null;
    listEl = null;
  };

  return {
    updateMobileAgenda,
    refreshIfOpen,
    hideMobileAgenda,
    getSelectedDateKey: () => selectedDateKey,
    isCollapsed: () => collapsed,
    setCollapsed: (nextCollapsed, cal) => setCollapsedInternal(nextCollapsed, cal, true),
    destroy
  };
}

export function createMonthDayInteractionController(options: {
  isNarrow: () => boolean;
  getCalendar: () => Calendar | null;
  mobileAgendaManager: MobileAgendaManager;
  timeZone?: string;
  select?: ExtraRenderProps['select'];
  dateRightClick?: ExtraRenderProps['dateRightClick'];
  wrappedEventClick?: (info: EventClickArg) => void;
  onCancelSwipe?: () => void;
}): {
  handleDateClick: (info: DateClickArg) => void;
  handleSelect: (info: DateSelectArg) => void;
} {
  const {
    isNarrow,
    getCalendar,
    mobileAgendaManager,
    timeZone,
    select,
    dateRightClick,
    wrappedEventClick,
    onCancelSwipe
  } = options;

  // Deduplicates FullCalendar's synchronous dateClick -> select pair sharing the same jsEvent.
  const handledClickEvents = new WeakSet<Event>();

  const invokeDaySelect = (dateKey: string, viewType: string): void => {
    if (!select) {
      return;
    }
    const { startDate, endDate } = getDayBoundsInZone(dateKey, timeZone);
    void select(new Date(startDate.getTime()), new Date(endDate.getTime()), true, viewType);
  };

  const handleDateClick = (info: DateClickArg): void => {
    if (info.jsEvent.button === 2 && dateRightClick) {
      info.jsEvent.preventDefault();
      dateRightClick(info.date, info.jsEvent);
      return;
    }

    if (!isDayGridView(info.view.type)) {
      return;
    }

    const dateKey = extractDateKey(
      isIsoDateString(info.dateStr) ? info.dateStr : info.date,
      timeZone
    );

    if (isNarrow()) {
      const wasAlreadySelected = mobileAgendaManager.getSelectedDateKey() === dateKey;
      const wasCollapsed = mobileAgendaManager.isCollapsed();
      mobileAgendaManager.updateMobileAgenda(dateKey, getCalendar(), wrappedEventClick, {
        syncDots: false
      });
      const alreadyHandled = handledClickEvents.has(info.jsEvent);
      handledClickEvents.add(info.jsEvent);
      if (!alreadyHandled && (wasAlreadySelected || wasCollapsed) && select) {
        invokeDaySelect(dateKey, info.view.type);
      }
      return;
    }

    if (select && isTouchInteractionEvent(info.jsEvent) && !handledClickEvents.has(info.jsEvent)) {
      handledClickEvents.add(info.jsEvent);
      invokeDaySelect(dateKey, info.view.type);
    }
  };

  const handleSelect = (info: DateSelectArg): void => {
    onCancelSwipe?.();

    if (info.jsEvent && handledClickEvents.has(info.jsEvent)) {
      info.view.calendar.unselect();
      return;
    }

    if (
      isNarrow() &&
      isDayGridView(info.view.type) &&
      isSingleAllDaySpan(info, timeZone) &&
      info.jsEvent !== undefined &&
      info.jsEvent !== null
    ) {
      const selectionDateKey = extractDateKey(
        isIsoDateString(info.startStr) ? info.startStr : info.start,
        timeZone
      );
      if (
        !mobileAgendaManager.isCollapsed() &&
        selectionDateKey !== mobileAgendaManager.getSelectedDateKey()
      ) {
        info.view.calendar.unselect();
        return;
      }
    }

    if (!select) {
      info.view.calendar.unselect();
      return;
    }

    if (info.jsEvent) {
      handledClickEvents.add(info.jsEvent);
    }

    void (async () => {
      await select(info.start, info.end, info.allDay, info.view.type);
      info.view.calendar.unselect();
    })();
  };

  return {
    handleDateClick,
    handleSelect
  };
}
