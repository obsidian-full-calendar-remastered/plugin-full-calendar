/**
 * @file calendarInteractions.ts
 * @brief Mobile agenda drawer, event glow highlighting, task checkbox DOM binding,
 * and swipe/keyboard navigation for the calendar.
 *
 * @license See LICENSE.md
 */

import type { Calendar, EventApi, EventClickArg } from '@fullcalendar/core';
import { t } from '../../../../features/i18n/i18n';
import { DateTime } from 'luxon';
import type { RecurringInstanceState } from '../../../../providers/Provider';
import { resolveEffectiveTimezone } from '../../../../features/timezone/Timezone';
import { isLightColor } from '../../../calendar/utils';
import { createCalendarChildElement } from './calendarDom';
import { appendEventLocationElement } from './calendarEventLocation';
import type { ExtraRenderProps } from './calendar';

export { createCalendarChildElement } from './calendarDom';

const MAX_MONTH_CELL_DOTS = 4;

const resolveZoneOption = (timeZone?: string): string | undefined => {
  const effective = resolveEffectiveTimezone(timeZone);
  return effective === 'local' ? undefined : effective;
};

export const formatDateKeyInZone = (date: Date, timeZone?: string): string => {
  const zone = resolveZoneOption(timeZone);
  const dt = zone ? DateTime.fromJSDate(date, { zone }) : DateTime.fromJSDate(date);
  if (dt.isValid) {
    return (
      dt.toISODate() ??
      `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    );
  }
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const getDayBoundsInZone = (
  dateKey: string,
  timeZone?: string
): { startOfDay: number; endOfDay: number; startDate: Date; endDate: Date } => {
  const zone = resolveZoneOption(timeZone);
  const startDt = (zone ? DateTime.fromISO(dateKey, { zone }) : DateTime.fromISO(dateKey)).startOf(
    'day'
  );
  if (startDt.isValid) {
    const endDt = startDt.plus({ days: 1 });
    return {
      startOfDay: startDt.toMillis(),
      endOfDay: endDt.toMillis(),
      startDate: startDt.toJSDate(),
      endDate: endDt.toJSDate()
    };
  }
  const [y, m, d] = dateKey.split('-').map(Number);
  const startDate = new Date(y, (m || 1) - 1, d || 1);
  const endDate = new Date(y, (m || 1) - 1, (d || 1) + 1);
  return {
    startOfDay: startDate.getTime(),
    endOfDay: endDate.getTime(),
    startDate,
    endDate
  };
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
    if (/^\d{4}-\d{2}-\d{2}/.test(startStr)) {
      const startDay = startStr.slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}/.test(endStr)) {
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

export function createMobileAgendaManager(
  hostEl: HTMLElement,
  settings?: ExtraRenderProps
): {
  updateMobileAgenda: (
    dateOrKey: Date | string,
    cal: Calendar | null,
    wrappedEventClick?: (info: EventClickArg) => void
  ) => void;
  refreshIfOpen: (cal: Calendar | null, wrappedEventClick?: (info: EventClickArg) => void) => void;
  hideMobileAgenda: (cal: Calendar | null) => void;
  getSelectedDateKey: () => string | null;
  destroy: () => void;
} {
  let agendaEl: HTMLElement | null = null;
  let selectedDateKey: string | null = null;
  let isOpen = false;
  let isDestroyed = false;
  let pendingResizeRaf: number | null = null;
  let pendingGridSyncRaf: number | null = null;

  const scheduleCalendarResize = (cal: Calendar | null): void => {
    if (!cal || typeof cal.updateSize !== 'function' || isDestroyed) {
      return;
    }
    if (pendingResizeRaf !== null) {
      window.cancelAnimationFrame(pendingResizeRaf);
    }
    pendingResizeRaf = window.requestAnimationFrame(() => {
      pendingResizeRaf = null;
      if (!isDestroyed) {
        cal.updateSize();
      }
    });
  };

  const clearMonthDayDots = (): void => {
    hostEl.querySelectorAll('.ofc-month-day-dots').forEach(el => el.remove());
  };

  const syncMonthGridVisuals = (dateKey: string | null, cal: Calendar | null): void => {
    if (pendingGridSyncRaf !== null) {
      window.cancelAnimationFrame(pendingGridSyncRaf);
      pendingGridSyncRaf = null;
    }

    const applyVisuals = () => {
      if (isDestroyed) {
        return;
      }

      const dayCells = hostEl.querySelectorAll<HTMLElement>('.fc-daygrid-day');
      const allEvents =
        isOpen && cal && typeof cal.getEvents === 'function' ? cal.getEvents() : null;

      dayCells.forEach(cellEl => {
        const cellDateKey = cellEl.getAttribute('data-date');
        if (dateKey && cellDateKey === dateKey) {
          cellEl.classList.add('ofc-day-selected');
        } else {
          cellEl.classList.remove('ofc-day-selected');
        }

        const existingDots = cellEl.querySelector<HTMLElement>('.ofc-month-day-dots');
        if (!allEvents || !cellDateKey || !/^\d{4}-\d{2}-\d{2}$/.test(cellDateKey)) {
          existingDots?.remove();
          return;
        }

        const { startOfDay, endOfDay } = getDayBoundsInZone(cellDateKey, settings?.timeZone);
        const matchingEvents = allEvents.filter((event: EventApi) =>
          eventOccursOnDay(event, cellDateKey, startOfDay, endOfDay)
        );

        if (matchingEvents.length === 0) {
          existingDots?.remove();
          return;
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

    applyVisuals();
    pendingGridSyncRaf = window.requestAnimationFrame(() => {
      pendingGridSyncRaf = null;
      applyVisuals();
    });
  };

  const getOrCreateAgendaEl = (): HTMLElement => {
    if (agendaEl && agendaEl.parentElement === hostEl) {
      return agendaEl;
    }
    const existing = hostEl.querySelector<HTMLElement>(':scope > .ofc-mobile-agenda');
    if (existing) {
      agendaEl = existing;
      return agendaEl;
    }
    agendaEl = createCalendarChildElement(hostEl, 'div', { cls: 'ofc-mobile-agenda' });
    return agendaEl;
  };

  const hideMobileAgenda = (cal: Calendar | null): void => {
    const wasOpen = isOpen;
    isOpen = false;
    selectedDateKey = null;
    hostEl.classList.remove('ofc-mobile-agenda-open');
    clearMonthDayDots();
    syncMonthGridVisuals(null, null);
    if (wasOpen) {
      scheduleCalendarResize(cal);
    }
  };

  const updateMobileAgenda = (
    dateOrKey: Date | string,
    cal: Calendar | null,
    wrappedEventClick?: (info: EventClickArg) => void
  ): void => {
    if (isDestroyed || !cal) {
      return;
    }

    const dateKey =
      typeof dateOrKey === 'string' && /^\d{4}-\d{2}-\d{2}/.test(dateOrKey)
        ? dateOrKey.slice(0, 10)
        : formatDateKeyInZone(
            dateOrKey instanceof Date ? dateOrKey : new Date(dateOrKey),
            settings?.timeZone
          );
    selectedDateKey = dateKey;

    const { startOfDay, endOfDay, startDate, endDate } = getDayBoundsInZone(
      dateKey,
      settings?.timeZone
    );
    const zone = resolveZoneOption(settings?.timeZone);

    const el = getOrCreateAgendaEl();
    const wasOpen = isOpen;
    isOpen = true;
    hostEl.classList.add('ofc-mobile-agenda-open');
    syncMonthGridVisuals(dateKey, cal);

    if (!wasOpen) {
      scheduleCalendarResize(cal);
    }

    clearElementChildren(el);

    const headerEl = createCalendarChildElement(el, 'div', { cls: 'ofc-mobile-agenda-header' });
    const formattedDate = new Intl.DateTimeFormat(undefined, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      ...(zone ? { timeZone: zone } : {})
    }).format(startDate);
    createCalendarChildElement(headerEl, 'h4', { text: formattedDate });

    if (settings?.select) {
      const addBtn = createCalendarChildElement(headerEl, 'button', {
        cls: 'clickable-icon ofc-mobile-agenda-add-btn',
        text: '+',
        attr: {
          type: 'button',
          'aria-label': 'Create event',
          title: 'Create event'
        }
      });
      addBtn.addEventListener('click', () => {
        void settings.select?.(
          new Date(startDate.getTime()),
          new Date(endDate.getTime()),
          true,
          'mobileAgenda'
        );
      });
    }

    const listEl = createCalendarChildElement(el, 'div', { cls: 'ofc-mobile-agenda-list' });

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

    dayEvents.sort((a: EventApi, b: EventApi) => {
      if (a.allDay && !b.allDay) return -1;
      if (!a.allDay && b.allDay) return 1;
      const aStart = a.start?.getTime() || 0;
      const bStart = b.start?.getTime() || 0;
      return aStart - bStart;
    });

    dayEvents.forEach((event: EventApi) => {
      const itemEl = createCalendarChildElement(listEl, 'div', { cls: 'ofc-mobile-agenda-item' });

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
        const startStr = new Intl.DateTimeFormat(undefined, timeFormatOptions).format(event.start);

        let endStr = '';
        if (event.end) {
          endStr = ` - ${new Intl.DateTimeFormat(undefined, timeFormatOptions).format(event.end)}`;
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

  const refreshIfOpen = (
    cal: Calendar | null,
    wrappedEventClick?: (info: EventClickArg) => void
  ): void => {
    if (!isOpen || !selectedDateKey || !cal || isDestroyed) {
      return;
    }
    updateMobileAgenda(selectedDateKey, cal, wrappedEventClick);
  };

  const destroy = (): void => {
    isDestroyed = true;
    isOpen = false;
    selectedDateKey = null;
    if (pendingResizeRaf !== null) {
      window.cancelAnimationFrame(pendingResizeRaf);
      pendingResizeRaf = null;
    }
    if (pendingGridSyncRaf !== null) {
      window.cancelAnimationFrame(pendingGridSyncRaf);
      pendingGridSyncRaf = null;
    }
    clearMonthDayDots();
    hostEl.classList.remove('ofc-mobile-agenda-open');
    if (agendaEl) {
      agendaEl.remove();
      agendaEl = null;
    }
  };

  return {
    updateMobileAgenda,
    refreshIfOpen,
    hideMobileAgenda,
    getSelectedDateKey: () => selectedDateKey,
    destroy
  };
}

export function getEventInstanceKey(event: {
  id?: string;
  title?: string;
  start?: Date | string | null;
  startStr?: string;
}): string {
  const baseId = event.id || event.title || 'event';
  let startMs = 0;
  if (event.start instanceof Date) {
    startMs = event.start.getTime();
  } else if (event.start) {
    startMs = new Date(event.start).getTime();
  } else if (event.startStr) {
    startMs = new Date(event.startStr).getTime();
  }
  return `${baseId}::${Number.isNaN(startMs) ? 0 : startMs}`;
}

export function findCurrentOrNextEvent(
  events: EventApi[],
  options?: { highlightCurrentOrNextEvent?: boolean; nowMs?: number }
): EventApi | null {
  if (options?.highlightCurrentOrNextEvent === false) {
    return null;
  }

  const nowMs = options?.nowMs ?? Date.now();
  let currentCandidate: EventApi | null = null;
  let currentCandidateEnd = Number.POSITIVE_INFINITY;
  let nextCandidate: EventApi | null = null;
  let nextCandidateStart = Number.POSITIVE_INFINITY;

  for (const event of events) {
    if (event.extendedProps?.isShadow || !event.start || event.allDay) {
      continue;
    }

    const startMs = event.start.getTime();
    const rawEndMs = event.end?.getTime() ?? startMs;
    if (rawEndMs < nowMs) {
      continue;
    }
    const endMs = rawEndMs <= startMs ? startMs + 1 : rawEndMs;

    if (startMs <= nowMs && nowMs < endMs) {
      if (endMs < currentCandidateEnd) {
        currentCandidate = event;
        currentCandidateEnd = endMs;
      }
      continue;
    }

    if (startMs > nowMs && startMs < nextCandidateStart) {
      nextCandidate = event;
      nextCandidateStart = startMs;
    }
  }

  return currentCandidate ?? nextCandidate;
}

export function createEventHighlightManager(
  containerEl: HTMLElement,
  settings: ExtraRenderProps | undefined,
  getCalendar: () => Calendar | null,
  interactionDocument: Document
): {
  updateCurrentOrNextEventHighlight: (providedEvents?: EventApi[]) => void;
  isInstanceHighlighted: (instanceKey: string) => boolean;
  destroy: () => void;
} {
  let currentActiveInstanceKey: string | null = null;

  const escapeCss = (val: string): string => {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
      return CSS.escape(val);
    }
    return val.replace(/["\\#.:\s]/g, '\\$&');
  };

  const setClass = (el: HTMLElement, cls: string, force: boolean) => {
    if (typeof el.toggleClass === 'function') {
      el.toggleClass(cls, force);
    } else {
      el.classList.toggle(cls, force);
    }
  };

  const toggleEventHighlightByInstanceKey = (instanceKey: string, add: boolean) => {
    const escapedKey = escapeCss(instanceKey);
    const elements = containerEl.querySelectorAll<HTMLElement>(
      `[data-event-instance-key="${escapedKey}"]`
    );
    elements.forEach(el => {
      setClass(el, 'ofc-event-current-or-next', add);

      const harness = el.closest<HTMLElement>(
        '.fc-timegrid-event-harness, .fc-daygrid-event-harness, .fc-timeline-event-harness'
      );
      if (harness) {
        setClass(harness, 'ofc-event-current-or-next-harness', add);
      }
    });
  };

  const updateCurrentOrNextEventHighlight = (providedEvents?: EventApi[]) => {
    if (!settings?.highlightCurrentOrNextEvent) {
      currentActiveInstanceKey = null;
      containerEl.querySelectorAll<HTMLElement>('.ofc-event-current-or-next').forEach(el => {
        setClass(el, 'ofc-event-current-or-next', false);
        const harness = el.closest<HTMLElement>(
          '.fc-timegrid-event-harness, .fc-daygrid-event-harness, .fc-timeline-event-harness'
        );
        if (harness) {
          setClass(harness, 'ofc-event-current-or-next-harness', false);
        }
      });
      containerEl
        .querySelectorAll<HTMLElement>('.ofc-event-current-or-next-harness')
        .forEach(harness => {
          setClass(harness, 'ofc-event-current-or-next-harness', false);
        });
      return;
    }

    const events = providedEvents ?? getCalendar()?.getEvents() ?? [];
    const activeEvent = findCurrentOrNextEvent(events, {
      highlightCurrentOrNextEvent: settings.highlightCurrentOrNextEvent
    });
    const nextActiveInstanceKey = activeEvent ? getEventInstanceKey(activeEvent) : null;

    // Clean up any elements that are no longer the target active instance
    containerEl.querySelectorAll<HTMLElement>('.ofc-event-current-or-next').forEach(el => {
      const key = el.getAttribute('data-event-instance-key');
      if (!nextActiveInstanceKey || key !== nextActiveInstanceKey) {
        setClass(el, 'ofc-event-current-or-next', false);
        const harness = el.closest<HTMLElement>(
          '.fc-timegrid-event-harness, .fc-daygrid-event-harness, .fc-timeline-event-harness'
        );
        if (harness) {
          setClass(harness, 'ofc-event-current-or-next-harness', false);
        }
      }
    });

    // Clean up any orphaned harness elements
    containerEl
      .querySelectorAll<HTMLElement>('.ofc-event-current-or-next-harness')
      .forEach(harness => {
        const hasActiveEvent = harness.querySelector('.ofc-event-current-or-next');
        if (!hasActiveEvent) {
          setClass(harness, 'ofc-event-current-or-next-harness', false);
        }
      });

    if (nextActiveInstanceKey) {
      toggleEventHighlightByInstanceKey(nextActiveInstanceKey, true);
    }

    currentActiveInstanceKey = nextActiveInstanceKey;
  };

  const isInstanceHighlighted = (instanceKey: string): boolean => {
    return !!currentActiveInstanceKey && currentActiveInstanceKey === instanceKey;
  };

  const activeHighlightInterval = window.setInterval(updateCurrentOrNextEventHighlight, 60_000);
  const onVisibilityChange = () => {
    if (interactionDocument.visibilityState === 'visible') {
      updateCurrentOrNextEventHighlight();
    }
  };
  interactionDocument.addEventListener('visibilitychange', onVisibilityChange);

  const destroy = () => {
    window.clearInterval(activeHighlightInterval);
    interactionDocument.removeEventListener('visibilitychange', onVisibilityChange);
  };

  return {
    updateCurrentOrNextEventHighlight,
    isInstanceHighlighted,
    destroy
  };
}

export function attachTaskCheckbox(options: {
  event: EventApi;
  el: HTMLElement;
  eventColor: string;
  toggleTask?: (event: EventApi, isComplete: boolean) => Promise<boolean>;
  getRecurringInstanceState?: (event: EventApi) => Promise<RecurringInstanceState | null>;
}): void {
  const { event, el, eventColor, toggleTask, getRecurringInstanceState } = options;
  if (!toggleTask || !event.extendedProps.isTask) {
    return;
  }

  const checkbox = createEl('input', {
    attr: { type: 'checkbox' }
  });
  checkbox.checked = !!event.extendedProps.taskCompleted;

  const syncVisualState = (state: RecurringInstanceState | null) => {
    const completed = state?.completed ?? checkbox.checked;
    const skipped = state?.skipped ?? false;

    checkbox.checked = completed;
    el.toggleClass('ofc-task-completed', completed);
    el.toggleClass('ofc-task-skipped', skipped);
  };

  checkbox.onclick = async e => {
    e.stopPropagation();
    if (e.target) {
      const ret = await toggleTask(event, (e.target as HTMLInputElement).checked);
      if (!ret) {
        (e.target as HTMLInputElement).checked = !(e.target as HTMLInputElement).checked;
      }
    }
  };

  if (getRecurringInstanceState) {
    void (async () => {
      const instanceState = await getRecurringInstanceState(event);
      if (!instanceState) {
        return;
      }
      syncVisualState(instanceState);
    })();
  }

  const effectiveTextColor =
    event.textColor || (eventColor && isLightColor(eventColor) ? 'black' : 'white');
  if (effectiveTextColor === 'black') {
    checkbox.addClass('ofc-checkbox-black');
  } else {
    checkbox.addClass('ofc-checkbox-white');
  }

  if (checkbox.checked) {
    el.addClass('ofc-task-completed');
  }

  const container =
    el.querySelector('.fc-event-time') ||
    el.querySelector('.fc-event-title') ||
    el.querySelector('.fc-list-event-title');

  container?.addClass('ofc-has-checkbox');
  container?.prepend(checkbox);
}

export function setupCalendarNavigationGestures(options: {
  containerEl: HTMLElement;
  getCalendar: () => Calendar | null;
  interactionDocument: Document;
  onCoarseNavigate?: (direction: -1 | 1) => void;
}): {
  cancelSwipeGesture: () => void;
  teardown: () => void;
} {
  const { containerEl, getCalendar, interactionDocument, onCoarseNavigate } = options;

  const SWIPE_MIN_DISTANCE = 60;
  const SWIPE_DIRECTION_RATIO = 1.2;
  const SWIPE_EDGE_MARGIN = 30;

  let touchStartX: number | null = null;
  let touchStartY: number | null = null;
  let swipeEnabled = false;

  const cancelSwipeGesture = () => {
    touchStartX = null;
    touchStartY = null;
    swipeEnabled = false;
  };

  const isEditableTarget = (target: EventTarget | null): boolean => {
    let element: Element | null = null;
    if (target instanceof Element) {
      element = target;
    } else if (target instanceof Node && target.nodeType === Node.ELEMENT_NODE) {
      element = target as Element;
    } else if (
      target &&
      typeof (target as unknown as { instanceOf?: (cls: unknown) => boolean }).instanceOf ===
        'function'
    ) {
      element = (target as unknown as { instanceOf: (cls: unknown) => boolean }).instanceOf(Element)
        ? (target as Element)
        : null;
    }

    if (!element || typeof element.closest !== 'function') {
      return false;
    }

    if (
      element.closest(
        'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]'
      )
    ) {
      return true;
    }

    return (
      !containerEl.contains(element) &&
      !!element.closest('.cm-content, .cm-editor, .markdown-source-view, .markdown-preview-view')
    );
  };

  const onPointerDownFocus = (event: PointerEvent) => {
    if (isEditableTarget(event.target)) {
      return;
    }

    containerEl.focus({ preventScroll: true });
  };

  const onKeyDownNavigate = (event: KeyboardEvent) => {
    if (event.defaultPrevented) {
      return;
    }

    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
      return;
    }

    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }

    if (isEditableTarget(event.target) || isEditableTarget(interactionDocument.activeElement)) {
      return;
    }

    if (event.shiftKey) {
      if (onCoarseNavigate) {
        event.preventDefault();
        onCoarseNavigate(event.key === 'ArrowLeft' ? -1 : 1);
      }
      return;
    }

    event.preventDefault();
    const cal = getCalendar();
    if (event.key === 'ArrowLeft') {
      cal?.prev();
      return;
    }

    cal?.next();
  };

  const onTouchStartNavigate = (event: TouchEvent) => {
    if (event.touches.length !== 1 || isEditableTarget(event.target)) {
      cancelSwipeGesture();
      return;
    }

    const touch = event.touches[0];
    const screenWidth = interactionDocument.defaultView?.innerWidth ?? window.innerWidth;
    if (
      touch.clientX <= SWIPE_EDGE_MARGIN ||
      (screenWidth > 0 && touch.clientX >= screenWidth - SWIPE_EDGE_MARGIN)
    ) {
      cancelSwipeGesture();
      return;
    }

    touchStartX = touch.clientX;
    touchStartY = touch.clientY;
    swipeEnabled = true;
  };

  const onTouchEndNavigate = (event: TouchEvent) => {
    if (!swipeEnabled || touchStartX === null || touchStartY === null || !event.changedTouches[0]) {
      cancelSwipeGesture();
      return;
    }

    const touch = event.changedTouches[0];
    const deltaX = touch.clientX - touchStartX;
    const deltaY = touch.clientY - touchStartY;

    cancelSwipeGesture();

    if (Math.abs(deltaX) < SWIPE_MIN_DISTANCE) {
      return;
    }

    if (Math.abs(deltaX) < Math.abs(deltaY) * SWIPE_DIRECTION_RATIO) {
      return;
    }

    const cal = getCalendar();
    if (deltaX < 0) {
      cal?.next();
      return;
    }

    cal?.prev();
  };

  const onTouchCancelNavigate = () => {
    cancelSwipeGesture();
  };

  containerEl.addEventListener('pointerdown', onPointerDownFocus);
  containerEl.addEventListener('keydown', onKeyDownNavigate);
  containerEl.addEventListener('touchstart', onTouchStartNavigate, { passive: true });
  containerEl.addEventListener('touchend', onTouchEndNavigate, { passive: true });
  containerEl.addEventListener('touchcancel', onTouchCancelNavigate, { passive: true });

  const teardown = () => {
    containerEl.removeEventListener('pointerdown', onPointerDownFocus);
    containerEl.removeEventListener('keydown', onKeyDownNavigate);
    containerEl.removeEventListener('touchstart', onTouchStartNavigate);
    containerEl.removeEventListener('touchend', onTouchEndNavigate);
    containerEl.removeEventListener('touchcancel', onTouchCancelNavigate);
  };

  return {
    cancelSwipeGesture,
    teardown
  };
}
