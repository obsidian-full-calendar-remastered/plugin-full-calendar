/**
 * @file calendarEventTiming.ts
 * @brief Single source of truth for ended timed event classification and DOM reconciliation.
 *
 * @license See LICENSE.md
 */

import type { EventApi } from '@fullcalendar/core';

/** Matches FullCalendar's default `defaultTimedEventDuration` (1 hour) when `event.end` is null. */
export const DEFAULT_TIMED_EVENT_DURATION_MS = 60 * 60 * 1000;

export const ENDED_EVENT_CLASS = 'ofc-event-ended';
export const ENDED_EVENT_DATA_ATTR = 'ofcEndMs';

export function escapeCssAttr(val: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(val);
  }
  return val.replace(/["\\#.:\s]/g, '\\$&');
}

export function toggleElementClass(el: HTMLElement, cls: string, force: boolean): void {
  if (typeof el.toggleClass === 'function') {
    el.toggleClass(cls, force);
  } else {
    el.classList.toggle(cls, force);
  }
}

/**
 * Returns the effective end timestamp (epoch ms) for a timed calendar event, or `null`
 * for all-day, shadow, agent-ghost, or background events.
 *
 * When a timed event has no explicit `end` (`event.end === null`, as FullCalendar produces
 * for events/tasks without `endTime`), falls back to `start + 1 hour` to match FullCalendar's
 * rendered block duration (`defaultTimedEventDuration`).
 */
export function getTimedEventEndMs(
  event: Pick<EventApi, 'allDay' | 'start' | 'end' | 'display' | 'extendedProps'>
): number | null {
  if (
    event.allDay ||
    event.extendedProps?.isShadow ||
    event.extendedProps?.isAgentGhost ||
    event.display === 'background' ||
    event.display === 'inverse-background'
  ) {
    return null;
  }

  if (event.end instanceof Date && !Number.isNaN(event.end.getTime())) {
    return event.end.getTime();
  }

  if (event.start instanceof Date && !Number.isNaN(event.start.getTime())) {
    return event.start.getTime() + DEFAULT_TIMED_EVENT_DURATION_MS;
  }

  return null;
}

/**
 * Returns `true` when the given timed event end timestamp is at or before `nowMs`.
 * Consistent with `findCurrentOrNextEvent`, so an event never simultaneously receives
 * both `.ofc-event-current-or-next` and `.ofc-event-ended`.
 */
export function isTimedEventEnded(endMs: number | null, nowMs = Date.now()): boolean {
  return endMs !== null && endMs <= nowMs;
}

/**
 * Stamps `data-ofc-end-ms` (or removes it when `endMs === null`) and toggles `.ofc-event-ended`
 * on a rendered event or mobile agenda row element.
 */
export function stampEndedEventElement(
  el: HTMLElement,
  endMs: number | null,
  enabled: boolean,
  nowMs = Date.now()
): void {
  if (endMs !== null) {
    el.dataset[ENDED_EVENT_DATA_ATTR] = String(endMs);
  } else {
    delete el.dataset[ENDED_EVENT_DATA_ATTR];
  }
  toggleElementClass(el, ENDED_EVENT_CLASS, enabled && isTimedEventEnded(endMs, nowMs));
}

/**
 * Updates `data-event-instance-key` and `data-ofc-end-ms` / `.ofc-event-ended` on mounted DOM
 * nodes when an event moves (e.g. same-day drag/drop or keyboard `Alt+ArrowUp/Down`) and Preact
 * reuses the existing DOM node without re-firing `eventDidMount`.
 */
export function rekeyMovedEventElements(
  containerEl: HTMLElement,
  options: {
    oldInstanceKey: string;
    newInstanceKey: string;
    newEndMs: number | null;
    enabled: boolean;
    nowMs?: number;
  }
): void {
  const { oldInstanceKey, newInstanceKey, newEndMs, enabled } = options;
  const nowMs = options.nowMs ?? Date.now();
  const escapedOldKey = escapeCssAttr(oldInstanceKey);
  containerEl
    .querySelectorAll<HTMLElement>(`[data-event-instance-key="${escapedOldKey}"]`)
    .forEach(el => {
      el.setAttribute('data-event-instance-key', newInstanceKey);
      stampEndedEventElement(el, newEndMs, enabled, nowMs);
    });
}

/**
 * Synchronizes `.ofc-event-ended` across all mounted event and mobile agenda elements inside
 * `containerEl`. When `options.enabled` is `false`, exits immediately after stripping any
 * lingering `.ofc-event-ended` classes so 60s ticks incur zero unnecessary work by default.
 */
export function syncEndedEventElements(
  containerEl: HTMLElement,
  options: {
    enabled: boolean;
    events?: EventApi[];
    getInstanceKey?: (event: EventApi) => string;
    nowMs?: number;
  }
): void {
  if (!options.enabled) {
    containerEl.querySelectorAll<HTMLElement>(`.${ENDED_EVENT_CLASS}`).forEach(el => {
      toggleElementClass(el, ENDED_EVENT_CLASS, false);
    });
    return;
  }

  const nowMs = options.nowMs ?? Date.now();
  const handled = new Set<HTMLElement>();

  if (options.events && options.getInstanceKey) {
    const endByInstanceKey = new Map<string, number | null>();
    for (const ev of options.events) {
      endByInstanceKey.set(options.getInstanceKey(ev), getTimedEventEndMs(ev));
    }

    containerEl.querySelectorAll<HTMLElement>('[data-event-instance-key]').forEach(el => {
      const key = el.getAttribute('data-event-instance-key');
      if (!key || !endByInstanceKey.has(key)) {
        return;
      }
      stampEndedEventElement(el, endByInstanceKey.get(key) ?? null, true, nowMs);
      handled.add(el);
    });
  }

  containerEl.querySelectorAll<HTMLElement>('[data-ofc-end-ms]').forEach(el => {
    if (handled.has(el)) {
      return;
    }
    const raw = el.dataset[ENDED_EVENT_DATA_ATTR];
    const parsed = raw !== undefined && raw !== '' ? Number(raw) : NaN;
    const endMs = Number.isFinite(parsed) ? parsed : null;
    toggleElementClass(el, ENDED_EVENT_CLASS, isTimedEventEnded(endMs, nowMs));
  });
}
