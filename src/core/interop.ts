/**
 * @file interop.ts
 * @brief Thin presentation adapter between OFCEvent and FullCalendar's EventInput / EventApi.
 *
 * @description
 * All timezone resolution, wall-clock parsing, RRULE/EXDATE canonicalization, duration math,
 * and FullCalendar coordinate projection/inversion live in `TimeEngine` (`src/core/time/`).
 * This module only maps presentation fields (IDs, titles, colors, resources, metadata) and
 * delegates timing to `FullCalendarTimeBridge`.
 *
 * @packageDocumentation
 * @module interop
 *
 * @exports toEventInput
 * @exports fromEventApi
 * @exports dateEndpointsToFrontmatter
 * @exports resolveEventBaseColor
 *
 * @license See LICENSE.md
 */

import { OFCEvent } from '../types';
import { getCalendarColors } from '../ui/calendar/utils';
import { FullCalendarSettings } from '../types/settings';
import { EventApi, EventInput } from '@fullcalendar/core';
import { getCategoryLookup } from '../features/category/categoryParser';
import { formatDateInZone, shiftEndDatePreservingSpan } from './time/WallClockCodec';
import {
  applyEventTimingToInput,
  extractTimingFromEventApi,
  invertEndpointsToFrontmatter
} from './time/FullCalendarTimeBridge';

const DAYS = 'UMTWRFS';

export function dateEndpointsToFrontmatter(
  start: Date,
  end: Date,
  allDay: boolean,
  displayZone: string
): Partial<OFCEvent> {
  return invertEndpointsToFrontmatter(start, end, allDay, displayZone);
}

/**
 * Resolves the display color for an event with precedence:
 * per-event `eventColor` > Advanced Categorization color > `fallbackColor`.
 */
export function resolveEventBaseColor(
  event: Pick<OFCEvent, 'eventColor' | 'category'>,
  fallbackColor: string | undefined,
  settings: Pick<FullCalendarSettings, 'enableAdvancedCategorization' | 'categorySettings'>
): string | undefined {
  if (event.eventColor) {
    return event.eventColor;
  }
  if (settings.enableAdvancedCategorization && event.category && settings.categorySettings) {
    const color = getCategoryLookup(settings.categorySettings).colors.get(event.category);
    if (color !== undefined) {
      return color;
    }
  }
  return fallbackColor;
}

/**
 * Converts an OFCEvent from the cache into a FullCalendar `EventInput`.
 * Delegates all timing, timezone, RRULE, EXDATE, and duration logic to `FullCalendarTimeBridge`.
 */
export function toEventInput(
  id: string,
  event: OFCEvent,
  settings: FullCalendarSettings
): EventInput | null {
  const baseEvent: EventInput = {
    id,
    title: event.title,
    allDay: event.allDay,
    extendedProps: {
      ...event,
      uid: event.uid,
      recurringEventId: event.recurringEventId,
      category: event.category,
      subCategory: event.subCategory,
      location: event.location,
      description: event.description,
      url: event.url,
      isShadow: false
    },
    ...(event.display && { display: event.display })
  };

  if (settings.enableAdvancedCategorization && event.category) {
    const subCategoryName = event.subCategory || '__NONE__';
    baseEvent.resourceId = `${event.category}::${subCategoryName}`;
  }

  const resolvedColor = resolveEventBaseColor(event, undefined, settings);
  if (resolvedColor) {
    const { color, textColor } = getCalendarColors(resolvedColor);
    baseEvent.color = color;
    baseEvent.textColor = textColor;
  }

  return applyEventTimingToInput(baseEvent, event, settings);
}

/**
 * Converts a FullCalendar `EventApi` back into an `OFCEvent` after drag/resize/drop.
 * Delegates coordinate inversion to `FullCalendarTimeBridge`.
 */
export function fromEventApi(
  event: EventApi,
  settings: FullCalendarSettings,
  newResource?: string,
  options?: { forceSingle?: boolean }
): OFCEvent {
  const extendedProps = (event.extendedProps || {}) as Record<string, unknown>;

  let category: string | undefined = extendedProps.category as string | undefined;
  let subCategory: string | undefined = extendedProps.subCategory as string | undefined;

  const resourceId =
    newResource ||
    (() => {
      const eventWithResource = event as EventApi & { resource?: { id: string } };
      return eventWithResource.resource?.id;
    })();

  if (resourceId) {
    const parts = resourceId.split('::');
    if (parts.length === 2) {
      category = parts[0];
      subCategory = parts[1] === '__NONE__' ? undefined : parts[1];
    } else {
      category = resourceId;
      subCategory = undefined;
    }
  }

  const timing = extractTimingFromEventApi(event, settings);
  const { sourceZone, startDate, endDate } = timing;
  const taskCompleted = extendedProps.taskCompleted as string | boolean | null | undefined;

  const isRecurring: boolean =
    !options?.forceSingle &&
    (extendedProps.daysOfWeek !== undefined ||
      extendedProps.fcrDaily === true ||
      extendedProps.repeatInterval !== undefined ||
      extendedProps.repeatOn !== undefined ||
      extendedProps.month !== undefined ||
      extendedProps.dayOfMonth !== undefined ||
      (extendedProps.type === 'recurring' && !extendedProps.rrule));

  const {
    isShadow: _isShadow,
    sourceTimezone: _sourceTimezone,
    taskCompleted: _taskCompleted,
    cleanTitle: _cleanTitle,
    isTask: _isTask,
    startTime: _oldStartTime,
    endTime: _oldEndTime,
    date: _oldDate,
    endDate: _oldEndDate,
    allDay: _oldAllDay,
    type: _oldType,
    timezone: _oldTimezone,
    title: _oldTitle,
    category: _oldCategory,
    subCategory: _oldSubCategory,
    daysOfWeek: _oldDaysOfWeek,
    rrule: _oldRrule,
    fcrDaily: _oldFcrDaily,
    repeatInterval: _oldRepeatInterval,
    repeatOn: _oldRepeatOn,
    startRecur: _oldStartRecur,
    endRecur: _oldEndRecur,
    skipDates: _oldSkipDates,
    month: _oldMonth,
    dayOfMonth: _oldDayOfMonth,
    ...restProps
  } = extendedProps;

  const baseResult = {
    ...restProps,
    title: (extendedProps.cleanTitle as string | undefined) || event.title,
    category,
    subCategory,
    location: extendedProps.location as string | undefined,
    description: extendedProps.description as string | undefined,
    url: extendedProps.url as string | undefined,
    uid: extendedProps.uid as string | undefined,
    recurringEventId: extendedProps.recurringEventId as string | undefined,
    ...(event.allDay ? {} : { timezone: sourceZone }),
    ...(event.allDay
      ? { allDay: true as const }
      : {
          allDay: false as const,
          startTime: timing.startTime ?? '00:00',
          endTime: timing.endTime ?? '01:00'
        })
  };

  if (isRecurring) {
    const dateFieldZone = event.allDay || timing.isFloating ? 'utc' : sourceZone;
    const resolvedStartRecur = extendedProps.startRecur
      ? typeof extendedProps.startRecur === 'string'
        ? extendedProps.startRecur
        : formatDateInZone(extendedProps.startRecur as Date, dateFieldZone)
      : undefined;
    const recurringEndDate =
      resolvedStartRecur && startDate && endDate && endDate !== startDate
        ? (() => {
            const shifted = shiftEndDatePreservingSpan(startDate, endDate, resolvedStartRecur);
            return shifted && shifted !== resolvedStartRecur ? shifted : null;
          })()
        : null;

    return {
      ...baseResult,
      type: 'recurring' as const,
      endDate: recurringEndDate,
      ...(extendedProps.fcrDaily ? { fcrDaily: true } : {}),
      ...(extendedProps.repeatInterval
        ? { repeatInterval: extendedProps.repeatInterval as number }
        : {}),
      ...(extendedProps.repeatOn
        ? { repeatOn: extendedProps.repeatOn as { week: number; weekday: number } }
        : {}),
      ...(extendedProps.daysOfWeek
        ? {
            daysOfWeek: (
              extendedProps.daysOfWeek as (number | 'U' | 'M' | 'T' | 'W' | 'R' | 'F' | 'S')[]
            ).map(i => (typeof i === 'number' ? DAYS[i] : i)) as (
              'U' | 'M' | 'T' | 'W' | 'R' | 'F' | 'S'
            )[]
          }
        : {}),
      ...(extendedProps.month !== undefined ? { month: extendedProps.month as number } : {}),
      ...(extendedProps.dayOfMonth !== undefined
        ? { dayOfMonth: extendedProps.dayOfMonth as number }
        : {}),
      startRecur: resolvedStartRecur,
      endRecur: extendedProps.endRecur
        ? typeof extendedProps.endRecur === 'string'
          ? extendedProps.endRecur
          : formatDateInZone(extendedProps.endRecur as Date, dateFieldZone)
        : undefined,
      skipDates: (extendedProps.skipDates as string[]) || [],
      isTask: extendedProps.isTask as boolean | undefined
    };
  }

  return {
    ...baseResult,
    type: 'single' as const,
    date: startDate,
    ...(startDate !== endDate ? { endDate } : { endDate: null }),
    completed: extendedProps.isTask ? (taskCompleted ?? false) : taskCompleted
  };
}
