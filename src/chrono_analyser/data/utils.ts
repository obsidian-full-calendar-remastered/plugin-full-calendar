/**
 * @file Contains pure, stateless utility functions for common calculations and data transformations.
 * These helpers are used for date manipulation, duration calculation, and other reusable logic.
 */

import { DateTime } from 'luxon';
import { expandEventOccurrences } from '../../core/time/RecurrenceExpander';
import { resolveEffectiveTimezonePure } from '../../core/time/TimezoneResolver';
import { PluginState } from '../../core/PluginState';
import { OFCEvent } from '../../types';
import { TimeRecord } from './types';

export function getISODate(date: Date | null): string | null {
  if (!date || isNaN(date.getTime())) return null;
  return date.toISOString().split('T')[0];
}

export function getWeekStartDate(date: Date): Date | null {
  if (!(date instanceof Date) || isNaN(date.getTime())) return null;
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay(); // 0 = Sunday, 1 = Monday
  const diff = d.getUTCDate() - day + (day === 0 ? -6 : 1); // Monday as start
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), diff));
}

export function getMonthStartDate(date: Date): Date | null {
  if (!date || isNaN(date.getTime())) return null;
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

export function getHourFromTimeStr(
  timeStr: string | number | Date | null | undefined
): number | null {
  if (timeStr === null) return null;
  if (typeof timeStr === 'number') {
    const hour = Math.floor(timeStr);
    return hour >= 0 && hour <= 23 ? hour : null;
  }
  const sTimeStr = String(timeStr);
  const timeMatch = sTimeStr.match(/^(\d{1,2}):(\d{2})/);
  if (timeMatch) {
    const hour = parseInt(timeMatch[1], 10);
    return hour >= 0 && hour <= 23 ? hour : null;
  }
  try {
    const d = new Date(sTimeStr);
    if (!isNaN(d.getTime())) {
      const hour = d.getUTCHours();
      return hour >= 0 && hour <= 23 ? hour : null;
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function calculateDuration(
  startTime: string | number | Date | null | undefined,
  endTime: string | number | Date | null | undefined,
  days: number | undefined = 1
): number {
  const parseTime = (
    timeStr: string | number | Date | null | undefined
  ): { hours: number; minutes: number } | null => {
    if (timeStr === null) return null;
    if (typeof timeStr === 'number') {
      if (isNaN(timeStr) || !isFinite(timeStr)) return null;
      return {
        hours: Math.floor(timeStr),
        minutes: Math.round((timeStr - Math.floor(timeStr)) * 60)
      };
    }
    const sTimeStr = String(timeStr);
    const timeMatch = sTimeStr.match(/^(\d{1,2}):(\d{2})/);
    if (timeMatch) return { hours: parseInt(timeMatch[1]), minutes: parseInt(timeMatch[2]) };
    try {
      const d = new Date(sTimeStr);
      if (!isNaN(d.getTime())) return { hours: d.getUTCHours(), minutes: d.getUTCMinutes() };
    } catch {
      /* ignore */
    }
    return null;
  };

  try {
    const start = parseTime(startTime);
    const end = parseTime(endTime);
    if (!start || !end) return 0;
    const startMinutes = start.hours * 60 + start.minutes;
    let endMinutes = end.hours * 60 + end.minutes;
    if (endMinutes < startMinutes) endMinutes += 24 * 60; // Handles overnight
    const durationForOneDay = (endMinutes - startMinutes) / 60;
    const numDays = Number(days) || 0;
    return durationForOneDay * Math.max(0, numDays);
  } catch {
    return 0;
  }
}

function normalizeIsoDateField(val: unknown): string | undefined {
  if (val instanceof Date) {
    return getISODate(val) ?? undefined;
  }
  return typeof val === 'string' ? val : undefined;
}

function expandSeriesToUtcDayDates(
  event: Extract<OFCEvent, { type: 'recurring' | 'rrule' }>,
  filterStartDate: Date | null,
  filterEndDate: Date | null
): Date[] {
  const startDt = filterStartDate
    ? DateTime.fromJSDate(filterStartDate, { zone: 'utc' }).startOf('day')
    : DateTime.utc(1900, 1, 1).startOf('day');
  const endDt = filterEndDate
    ? DateTime.fromJSDate(filterEndDate, { zone: 'utc' }).endOf('day')
    : DateTime.utc(2100, 12, 31).endOf('day');

  if (!startDt.isValid || !endDt.isValid || endDt < startDt) {
    return [];
  }

  const startIso = startDt.toISODate();
  const endIso = endDt.toISODate();
  if (!startIso || !endIso) {
    return [];
  }

  // DataManager may hydrate startRecur/endRecur/startDate as JS Date objects in TimeRecord.metadata.
  const normalizedEvent: Extract<OFCEvent, { type: 'recurring' | 'rrule' }> =
    event.type === 'recurring'
      ? {
          ...event,
          startRecur: normalizeIsoDateField(event.startRecur),
          endRecur: normalizeIsoDateField(event.endRecur),
          endDate: normalizeIsoDateField(event.endDate) ?? null
        }
      : {
          ...event,
          startDate: normalizeIsoDateField(event.startDate) ?? '',
          endDate: normalizeIsoDateField(event.endDate) ?? null
        };

  let displayTzSetting: string | null | undefined;
  try {
    displayTzSetting = PluginState.getSettings()?.displayTimezone;
  } catch {
    displayTzSetting = undefined;
  }
  const occs = expandEventOccurrences(normalizedEvent, startDt, endDt, {
    displayTimezone: normalizedEvent.allDay
      ? 'UTC'
      : resolveEffectiveTimezonePure(normalizedEvent.timezone, displayTzSetting)
  });

  const out: Date[] = [];
  for (const occ of occs) {
    // Filter strictly by civil instanceDate so timed events on end-day are never clipped at 00:00Z.
    if (occ.instanceDate < startIso || occ.instanceDate > endIso) {
      continue;
    }
    const [y, m, d] = occ.instanceDate.split('-').map(Number);
    if (y && m && d) {
      out.push(new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0)));
    }
  }
  return out;
}

export function getRecurringInstances(
  record: TimeRecord,
  filterStartDate: Date | null,
  filterEndDate: Date | null
): Date[] {
  if (record.metadata.type !== 'recurring') return [];
  try {
    return expandSeriesToUtcDayDates(record.metadata, filterStartDate, filterEndDate);
  } catch (error) {
    console.warn('Failed to expand recurring instances:', record.metadata, error);
    return [];
  }
}

export function calculateRecurringInstancesInDateRange(
  metadata: OFCEvent,
  filterStartDate: Date | null,
  filterEndDate: Date | null
): number {
  if (metadata.type !== 'recurring') return 0;
  try {
    return expandSeriesToUtcDayDates(metadata, filterStartDate, filterEndDate).length;
  } catch (error) {
    console.warn('Failed to count recurring instances:', metadata, error);
    return 0;
  }
}

/**
 * Returns an array of dates for each occurrence of an rrule event within a range.
 * Filters out any dates that exist in the event's skipDates array.
 */
export function getRruleInstances(
  record: TimeRecord,
  filterStartDate: Date | null,
  filterEndDate: Date | null
): Date[] {
  if (record.metadata.type !== 'rrule') return [];
  const { rrule: rruleString, startDate } = record.metadata;
  if (!rruleString || !startDate) return [];

  try {
    return expandSeriesToUtcDayDates(record.metadata, filterStartDate, filterEndDate);
  } catch (error) {
    console.warn('Failed to expand rrule:', rruleString, error);
    return [];
  }
}

/**
 * Calculates how many times an rrule event occurs within a given date range.
 * Excludes any dates that exist in the event's skipDates array.
 */
export function calculateRruleInstancesInDateRange(
  metadata: OFCEvent,
  filterStartDate: Date | null,
  filterEndDate: Date | null
): number {
  if (metadata.type !== 'rrule') return 0;
  const { rrule: rruleString, startDate } = metadata;
  if (!rruleString || !startDate) return 0;

  try {
    return expandSeriesToUtcDayDates(metadata, filterStartDate, filterEndDate).length;
  } catch (error) {
    console.warn('Failed to count rrule instances:', rruleString, error);
    return 0;
  }
}
