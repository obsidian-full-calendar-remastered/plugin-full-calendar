/**
 * @file calendarEventOrder.ts
 * @brief Zero-allocation source-aware event ordering for FullCalendar and Mobile Agenda (#466).
 *
 * Groups same-time items lexicographically by:
 * 1. Source group: task-only providers (0) before event calendars (1)
 * 2. Source index in `settings.calendarSources` (preserving user-configured order)
 * 3. Completion status: open items (0) before completed items (1)
 *
 * Resolves calendar source identity directly from FullCalendar's native `source.id`,
 * explicit `calendarId` props, or `EventStore.getEventDetails()` in O(1) without cloning
 * or mutating `extendedProps`.
 *
 * @license See LICENSE.md
 */

import type { CalendarOptions, EventApi } from '@fullcalendar/core';
import { PluginState } from '../../../../core/PluginState';
import {
  resolveProviderTaskSupport,
  type CalendarProviderCapabilities
} from '../../../../providers/Provider';
import type { CalendarInfo } from '../../../../types/calendar_settings';

export interface SourceOrderRank {
  group: 0 | 1;
  index: number;
}

export interface OrderableEventSubject {
  id?: string;
  title?: string;
  allDay?: boolean | number;
  start?: Date | number | null;
  end?: Date | number | null;
  duration?: number;
  source?: { id?: string } | null;
  extendedProps?: Record<string, unknown>;
}

type CapabilityLookup = (sourceId: string) => CalendarProviderCapabilities | null | undefined;

const SOURCE_ORDER_CACHE_TTL_MS = 50;
let cachedSourcesRef: readonly CalendarInfo[] | null = null;
let cachedOrderMapAt = 0;
let cachedOrderMap: Map<string, SourceOrderRank> = new Map();

function defaultCapabilityLookup(
  sourceId: string
): CalendarProviderCapabilities | null | undefined {
  try {
    return PluginState.getProviderRegistry().getCapabilities(sourceId);
  } catch {
    return undefined;
  }
}

/**
 * Builds an O(1) lookup map from calendar `sourceId` to `{ group, index }`.
 * Purely capability-driven (`resolveProviderTaskSupport(capabilities) === 'task-only'`).
 */
export function buildSourceOrderMap(
  calendarSources: readonly CalendarInfo[],
  getCapabilities: CapabilityLookup = defaultCapabilityLookup
): Map<string, SourceOrderRank> {
  const map = new Map<string, SourceOrderRank>();
  for (let i = 0; i < calendarSources.length; i++) {
    const source = calendarSources[i];
    const capabilities = getCapabilities(source.id);
    const isTaskOnly = capabilities
      ? resolveProviderTaskSupport(capabilities) === 'task-only'
      : false;
    map.set(source.id, {
      group: isTaskOnly ? 0 : 1,
      index: i
    });
  }
  return map;
}

function getRuntimeSourceOrderMap(): ReadonlyMap<string, SourceOrderRank> {
  let calendarSources: readonly CalendarInfo[];
  try {
    calendarSources = PluginState.getSettings()?.calendarSources ?? [];
  } catch {
    return cachedOrderMap;
  }

  const now = Date.now();
  if (calendarSources === cachedSourcesRef && now - cachedOrderMapAt < SOURCE_ORDER_CACHE_TTL_MS) {
    return cachedOrderMap;
  }

  cachedSourcesRef = calendarSources;
  cachedOrderMapAt = now;
  cachedOrderMap = buildSourceOrderMap(calendarSources, defaultCapabilityLookup);
  return cachedOrderMap;
}

function resolveEventCalendarId(subject: OrderableEventSubject): string | undefined {
  if (subject.source?.id) {
    return subject.source.id;
  }
  const props = (subject.extendedProps ?? subject) as Record<string, unknown>;
  if (typeof props.calendarId === 'string' && props.calendarId) {
    return props.calendarId;
  }
  const rawId =
    (typeof props.originalEventId === 'string' && props.originalEventId) ||
    (typeof subject.id === 'string' ? subject.id : '');
  if (!rawId) {
    return undefined;
  }
  const storeId = rawId.endsWith('-shadow') ? rawId.slice(0, -'-shadow'.length) : rawId;
  try {
    return PluginState.getCache()?.store.getEventDetails(storeId)?.calendarId;
  } catch {
    return undefined;
  }
}

/**
 * Returns true if an event's extended properties indicate a completed task.
 */
export function isEventOrderCompleted(props: Record<string, unknown>): boolean {
  return Boolean(props.taskCompleted);
}

/**
 * Comparator for same-time events, compatible with both FullCalendar's flattened
 * `buildSegCompareObj` subject and raw `EventApi` instances.
 */
export function compareSameTimeEvents(
  a: OrderableEventSubject,
  b: OrderableEventSubject,
  sourceOrderMap?: ReadonlyMap<string, SourceOrderRank>
): number {
  const map = sourceOrderMap ?? getRuntimeSourceOrderMap();

  const calA = resolveEventCalendarId(a);
  const calB = resolveEventCalendarId(b);
  const rankA = calA ? map.get(calA) : undefined;
  const rankB = calB ? map.get(calB) : undefined;

  const groupA = rankA?.group ?? 1;
  const groupB = rankB?.group ?? 1;
  if (groupA !== groupB) {
    return groupA - groupB;
  }

  const indexA = rankA?.index ?? Number.MAX_SAFE_INTEGER;
  const indexB = rankB?.index ?? Number.MAX_SAFE_INTEGER;
  if (indexA !== indexB) {
    return indexA - indexB;
  }

  const propsA = (a.extendedProps ?? a) as Record<string, unknown>;
  const propsB = (b.extendedProps ?? b) as Record<string, unknown>;
  const doneA = isEventOrderCompleted(propsA) ? 1 : 0;
  const doneB = isEventOrderCompleted(propsB) ? 1 : 0;
  if (doneA !== doneB) {
    return doneA - doneB;
  }

  return 0;
}

function getNumericStart(subject: OrderableEventSubject): number {
  if (typeof subject.start === 'number') return subject.start;
  if (subject.start instanceof Date) return subject.start.getTime();
  return 0;
}

function getNumericDuration(subject: OrderableEventSubject, startMs: number): number {
  if (typeof subject.duration === 'number') return subject.duration;
  const endMs =
    typeof subject.end === 'number'
      ? subject.end
      : subject.end instanceof Date
        ? subject.end.getTime()
        : startMs;
  return endMs - startMs;
}

/**
 * FullCalendar `eventOrder` comparator matching FullCalendar's default
 * `start -> -duration -> allDay -> title` order with source-group/index + open-before-done
 * tie-breaking before alphabetical title.
 */
export function compareFullCalendarEventOrder(
  a: OrderableEventSubject,
  b: OrderableEventSubject,
  sourceOrderMap?: ReadonlyMap<string, SourceOrderRank>
): number {
  const startA = getNumericStart(a);
  const startB = getNumericStart(b);
  if (startA !== startB) {
    return startA - startB;
  }

  const durationA = getNumericDuration(a, startA);
  const durationB = getNumericDuration(b, startB);
  if (durationA !== durationB) {
    return durationB - durationA;
  }

  const allDayA = a.allDay ? 1 : 0;
  const allDayB = b.allDay ? 1 : 0;
  if (allDayA !== allDayB) {
    return allDayA - allDayB;
  }

  const sameTime = compareSameTimeEvents(a, b, sourceOrderMap);
  if (sameTime !== 0) {
    return sameTime;
  }

  return (a.title || '').localeCompare(b.title || '');
}

/**
 * Mobile Agenda & Mobile Month-cell dot comparator:
 * all-day first -> start -> longest duration -> source group/index + open-before-done -> title.
 */
export function compareMobileDayEvents(
  a: EventApi,
  b: EventApi,
  sourceOrderMap?: ReadonlyMap<string, SourceOrderRank>
): number {
  if (a.allDay !== b.allDay) {
    return a.allDay ? -1 : 1;
  }
  const aStart = a.start?.getTime() || 0;
  const bStart = b.start?.getTime() || 0;
  if (aStart !== bStart) {
    return aStart - bStart;
  }
  const aDuration = (a.end?.getTime() ?? aStart) - aStart;
  const bDuration = (b.end?.getTime() ?? bStart) - bStart;
  if (aDuration !== bDuration) {
    return bDuration - aDuration;
  }
  const sameTime = compareSameTimeEvents(a, b, sourceOrderMap);
  if (sameTime !== 0) {
    return sameTime;
  }
  return (a.title || '').localeCompare(b.title || '');
}

export const DEFAULT_FC_EVENT_ORDER: CalendarOptions['eventOrder'] = (a: unknown, b: unknown) =>
  compareFullCalendarEventOrder(a as OrderableEventSubject, b as OrderableEventSubject);
