/**
 * @file WallClockCodec.ts
 * @brief Pure SSOT for CivilDate, FloatingWallClock, and ZonedWallClock parsing/formatting/math.
 *
 * @description
 * Centralizes all flexible wall-clock time parsing (`9:00`, `09:00:30`, `2:30 PM`),
 * UTC CivilDate arithmetic (`addCivilDays`, `diffCivilDays`, `shiftEndDatePreservingSpan`),
 * series-local date projection (`toSeriesLocalDate`, `recurrenceIdToMasterDate`), and
 * recurring event duration computation.
 *
 * @license See LICENSE.md
 */

import { DateTime, Duration } from 'luxon';
import { classifyTimezone } from './TimezoneResolver';

export const DEFAULT_TIMED_START_TIME = '09:00';
export const DEFAULT_TIMED_END_TIME = '10:00';
export const DEFAULT_TIMED_DURATION_MINUTES = 60;

const NEUTRAL_DATE = '2000-01-01';
const FLEXIBLE_TIME_FORMATS = [
  'HH:mm',
  'H:mm',
  'HH:mm:ss',
  'H:mm:ss',
  'h:mm a',
  'h:mm:ss a'
] as const;

const FLEXIBLE_24H_RE = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const FLEXIBLE_12H_RE = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)$/i;

export interface WallTimeParts {
  hours: number;
  minutes: number;
  seconds: number;
}

/**
 * Parses flexible 24-hour or 12-hour wall-clock time strings (`09:00`, `9:00`, `09:00:30`, `9:00 AM`)
 * into validated numeric `{ hours, minutes, seconds }` without allocating a Luxon DateTime on fast paths.
 */
export function parseWallTimeParts(time: string | null | undefined): WallTimeParts | null {
  if (!time) {
    return null;
  }
  const trimmed = time.trim();
  if (!trimmed) {
    return null;
  }
  const m24 = FLEXIBLE_24H_RE.exec(trimmed);
  if (m24) {
    const hours = Number(m24[1]);
    const minutes = Number(m24[2]);
    const seconds = m24[3] ? Number(m24[3]) : 0;
    if (hours < 24 && minutes < 60 && seconds < 60) {
      return { hours, minutes, seconds };
    }
  }
  const m12 = FLEXIBLE_12H_RE.exec(trimmed);
  if (m12) {
    let hours = Number(m12[1]);
    const minutes = Number(m12[2]);
    const seconds = m12[3] ? Number(m12[3]) : 0;
    const isPm = m12[4].toLowerCase() === 'pm';
    if (hours >= 1 && hours <= 12 && minutes < 60 && seconds < 60) {
      if (isPm && hours < 12) hours += 12;
      else if (!isPm && hours === 12) hours = 0;
      return { hours, minutes, seconds };
    }
  }
  const tail = trimmed.slice(-2).toLowerCase();
  const normalized =
    tail === 'am' || tail === 'pm'
      ? `${trimmed.slice(0, -2).trimEnd()} ${trimmed.slice(-2)}`
      : trimmed;
  for (const fmt of FLEXIBLE_TIME_FORMATS) {
    const dt = DateTime.fromFormat(normalized, fmt, { zone: 'utc' });
    if (dt.isValid) {
      return { hours: dt.hour, minutes: dt.minute, seconds: dt.second };
    }
  }
  return null;
}

/**
 * Parses flexible 24-hour or 12-hour time strings (`09:00`, `9:00`, `09:00:30`, `9:00 AM`)
 * on a neutral UTC reference day so callers can format or compare times reliably.
 */
export function parseFlexibleTime(time: string | null | undefined): DateTime | null {
  const parts = parseWallTimeParts(time);
  if (!parts) {
    return null;
  }
  return DateTime.utc(2000, 1, 1, parts.hours, parts.minutes, parts.seconds);
}

/**
 * Extracts the master series' local occurrence date (`YYYY-MM-DD`) from an ISO
 * `RECURRENCE-ID` string, converting zoned/UTC timestamps into `masterTimezone`
 * when provided so evening occurrences that cross UTC midnight map to the right day.
 */
export function recurrenceIdToMasterDate(
  recurrenceId: string | undefined,
  masterTimezone?: string
): string | undefined {
  if (!recurrenceId) {
    return undefined;
  }
  const trimmed = recurrenceId.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }
  const hasExplicitZone = /(?:[zZ]|[+-]\d{2}(?::?\d{2})?)$/.test(trimmed);
  if (!hasExplicitZone) {
    const floatingDt = DateTime.fromISO(trimmed, { zone: 'utc' });
    return floatingDt.isValid ? floatingDt.toISODate() || undefined : undefined;
  }
  const dt = DateTime.fromISO(trimmed, { setZone: true });
  return toSeriesLocalDate(dt, masterTimezone) || undefined;
}

/**
 * Returns the calendar date (`YYYY-MM-DD`) of an absolute instant as seen by a recurring
 * series expanded in `seriesTimeZone`.
 */
export function toSeriesLocalDate(
  instant: DateTime,
  seriesTimeZone?: string | null
): string | null {
  if (!instant.isValid) {
    return null;
  }
  const classified = seriesTimeZone ? classifyTimezone(seriesTimeZone) : null;
  const seriesKind =
    classified?.kind === 'iana' || classified?.kind === 'utc'
      ? 'exact'
      : classified?.kind === 'fixed'
        ? 'fixed'
        : 'invalid';
  const isUtcInstant = instant.zone.isUniversal && instant.offset === 0;
  const shouldProject = seriesKind === 'exact' || (seriesKind === 'fixed' && isUtcInstant);
  if (
    classified &&
    shouldProject &&
    (classified.kind === 'iana' || classified.kind === 'utc' || classified.kind === 'fixed')
  ) {
    const projected = instant.setZone(classified.tzid);
    if (projected.isValid) {
      return projected.toISODate();
    }
  }
  return instant.toISODate();
}

/**
 * Normalizes flexible time formats (`9:00`, `9:00 AM`, `14:30:00`) into
 * HTML `<input type="time">` compatible 24-hour `HH:mm` (or `HH:mm:ss` when seconds are non-zero).
 */
export function toHtmlTimeInputValue(time: string | null | undefined): string {
  if (!time || !time.trim()) {
    return '';
  }
  const dt = parseFlexibleTime(time);
  if (!dt) {
    return normalizeTimeString(time);
  }
  return dt.second > 0 ? dt.toFormat('HH:mm:ss') : dt.toFormat('HH:mm');
}

/**
 * Normalizes `H:mm` / `H:mm:ss` / `h:mm a` into zero-padded 24-hour `HH:mm` / `HH:mm:ss` for ISO parsing.
 */
export function normalizeTimeString(time: string): string {
  const trimmed = time.trim();
  if (/^\d:\d{2}(:\d{2})?$/.test(trimmed)) {
    return `0${trimmed}`;
  }
  if (/[ap]m$/i.test(trimmed)) {
    const dt = parseFlexibleTime(trimmed);
    if (dt) {
      return dt.second > 0 ? dt.toFormat('HH:mm:ss') : dt.toFormat('HH:mm');
    }
  }
  return trimmed;
}

function parseUtcDate(date: string): DateTime | null {
  if (!date || !date.trim()) {
    return null;
  }
  const dt = DateTime.fromISO(date.trim(), { zone: 'utc' });
  return dt.isValid ? dt.startOf('day') : null;
}

function parseUtcDateTime(date: string, time: string): DateTime | null {
  if (!time || !time.trim()) {
    return null;
  }
  const baseDate = date && date.trim() ? date.trim() : NEUTRAL_DATE;
  const dt = DateTime.fromISO(`${baseDate}T${normalizeTimeString(time)}`, { zone: 'utc' });
  return dt.isValid ? dt : null;
}

/**
 * Adds `days` to a `CivilDate` (`YYYY-MM-DD`) strictly in UTC so DST transitions
 * and host OS timezone offsets can never shift the calendar date.
 */
export function addCivilDays(isoDate: string | null | undefined, days: number): string | null {
  if (!isoDate) {
    return null;
  }
  const base = parseUtcDate(isoDate);
  if (!base) {
    return null;
  }
  return base.plus({ days }).toISODate() || null;
}

/**
 * Returns the integer day difference `endIsoDate - startIsoDate` strictly in UTC.
 */
export function diffCivilDays(
  startIsoDate: string | null | undefined,
  endIsoDate: string | null | undefined
): number | null {
  if (!startIsoDate || !endIsoDate) {
    return null;
  }
  const start = parseUtcDate(startIsoDate);
  const end = parseUtcDate(endIsoDate);
  if (!start || !end) {
    return null;
  }
  return Math.round(end.diff(start, 'days').days);
}

/**
 * Formats a JS `Date` instant as `YYYY-MM-DD` in the given Luxon zone.
 */
export function formatDateInZone(date: Date, zone: string): string {
  return DateTime.fromJSDate(date).setZone(zone).toISODate() ?? '';
}

/**
 * Formats a JS `Date` instant as `HH:mm` (or `HH:mm:ss` when `preserveNonZeroSeconds` is true
 * and seconds > 0) in the given Luxon zone.
 */
export function formatTimeInZone(date: Date, zone: string, preserveNonZeroSeconds = false): string {
  const dt = DateTime.fromJSDate(date).setZone(zone);
  if (!dt.isValid) {
    return '';
  }
  if (preserveNonZeroSeconds && dt.second > 0) {
    return dt.toFormat('HH:mm:ss');
  }
  return (
    dt.toISOTime({
      suppressMilliseconds: true,
      includeOffset: false,
      suppressSeconds: true
    }) ?? ''
  );
}

/**
 * Combines a calendar date string (`YYYY-MM-DD`) and a flexible wall-clock time string
 * (`9:00`, `09:00:30`, `2:30 PM`) in the target `zone`, preserving non-zero seconds.
 */
export function combineDateAndWallTime(date: string, time: string, zone = 'utc'): DateTime | null {
  const parsedDate = DateTime.fromISO(date, { zone });
  if (!parsedDate.isValid) {
    return null;
  }
  const parts = parseWallTimeParts(time);
  if (!parts) {
    return null;
  }
  const combined = parsedDate.set({
    hour: parts.hours,
    minute: parts.minutes,
    second: parts.seconds,
    millisecond: 0
  });
  return combined.isValid ? combined : null;
}

/**
 * Computes FullCalendar `EventInput.duration` for both `recurring` and `rrule` events.
 * Uses UTC wall-clock arithmetic so DST transitions on the master anchor date do not
 * distort occurrence durations, and uses `toFormat('hh:mm')` (or `'hh:mm:ss'` when seconds > 0)
 * so >=24h timed durations never collapse to `null`.
 *
 * Returns `null` when timed endpoints are unparseable (caller should reject event),
 * `undefined` when no explicit duration applies.
 */
export function computeRecurringEventDuration(params: {
  allDay: boolean;
  anchorStartDate: string;
  hasExplicitStartDate: boolean;
  endDate?: string | null;
  startTime?: string;
  endTime?: string | null;
}): { days: number } | string | undefined | null {
  const { allDay, anchorStartDate, hasExplicitStartDate, endDate, startTime, endTime } = params;

  if (allDay) {
    if (!hasExplicitStartDate || !endDate) {
      return undefined;
    }
    const span = diffCivilDays(anchorStartDate, endDate);
    if (span !== null && span > 0) {
      const days = span + 1;
      return days > 1 ? { days } : undefined;
    }
    return undefined;
  }

  const hasMultiDaySpan = Boolean(hasExplicitStartDate && endDate && endDate !== anchorStartDate);
  const effectiveEndTime = endTime || (hasMultiDaySpan ? startTime : undefined);
  if (!startTime || !effectiveEndTime) {
    return undefined;
  }

  const parsedStart = parseWallTimeParts(startTime);
  const parsedEnd = parseWallTimeParts(effectiveEndTime);
  if (!parsedStart || !parsedEnd) {
    return undefined;
  }

  const effectiveEndDate = hasExplicitStartDate && endDate ? endDate : anchorStartDate;
  const startBaseDay = DateTime.fromISO(anchorStartDate, { zone: 'utc' });
  const endBaseDay = DateTime.fromISO(effectiveEndDate, { zone: 'utc' });
  if (!startBaseDay.isValid || !endBaseDay.isValid) {
    return null;
  }

  const startDt = startBaseDay.set({
    hour: parsedStart.hours,
    minute: parsedStart.minutes,
    second: parsedStart.seconds,
    millisecond: 0
  });
  let endDt = endBaseDay.set({
    hour: parsedEnd.hours,
    minute: parsedEnd.minutes,
    second: parsedEnd.seconds,
    millisecond: 0
  });
  if (endDt < startDt) {
    endDt = endDt.plus({ days: 1 });
  }

  const duration: Duration = endDt.diff(startDt);
  const ms = duration.as('milliseconds');
  if (ms <= 0) {
    return undefined;
  }
  const hasSeconds = parsedStart.seconds !== 0 || parsedEnd.seconds !== 0;
  return hasSeconds ? duration.toFormat('hh:mm:ss') : duration.toFormat('hh:mm');
}

/**
 * Computes an end time (and overflowed end date if the interval crosses midnight)
 * by adding `durationMinutes` to `startDate` + `startTime`.
 */
export function computeDefaultTimedEnd(
  startDate: string,
  startTime: string,
  durationMinutes = DEFAULT_TIMED_DURATION_MINUTES
): { endDate: string | null; endTime: string; crossedMidnight: boolean } | null {
  const parsedInputDay = parseUtcDate(startDate);
  const hasRealDate = Boolean(parsedInputDay);
  const inputIsoDate = parsedInputDay?.toISODate() || NEUTRAL_DATE;
  const startDt = parseUtcDateTime(inputIsoDate, startTime);
  if (!startDt) {
    return null;
  }

  const endDt = startDt.plus({ minutes: durationMinutes });
  if (!endDt.isValid) {
    return null;
  }

  const endTime = endDt.toFormat('HH:mm');
  const endIsoDate = endDt.toISODate();
  const crossedMidnight = Boolean(endIsoDate && endIsoDate !== inputIsoDate);
  const endDate = hasRealDate && crossedMidnight ? endIsoDate : null;

  return { endDate, endTime, crossedMidnight };
}

/**
 * Shifts `oldEndDate` when `oldStartDate` moves to `newStartDate`,
 * preserving any multi-day span (or keeping single-day events aligned to `newStartDate`).
 */
export function shiftEndDatePreservingSpan(
  oldStartDate: string,
  oldEndDate: string | undefined,
  newStartDate: string
): string {
  if (!newStartDate || !newStartDate.trim()) {
    return oldEndDate || '';
  }

  const newStart = parseUtcDate(newStartDate);
  if (!newStart) {
    return newStartDate;
  }

  const oldStart = parseUtcDate(oldStartDate);
  const oldEnd = parseUtcDate(oldEndDate || '');
  if (oldStart && oldEnd && oldEnd >= oldStart) {
    const spanDays = Math.round(oldEnd.diff(oldStart, 'days').days);
    return newStart.plus({ days: spanDays }).toISODate() || newStartDate;
  }

  return newStartDate;
}

/**
 * Returns `true` when the configured end date/time is strictly earlier than the start date/time.
 * Zero-duration intervals (end === start) are considered valid.
 */
export function isEndBeforeStart(params: {
  startDate: string;
  endDate: string;
  allDay: boolean;
  startTime?: string;
  endTime?: string;
}): boolean {
  const { startDate, endDate, allDay, startTime, endTime } = params;
  const startDay = parseUtcDate(startDate);
  const endDay = parseUtcDate(endDate);

  if (startDay && endDay && endDay < startDay) {
    return true;
  }

  if (!allDay && startTime && startTime.trim() && endTime && endTime.trim()) {
    const effectiveStartDate = startDay ? startDate.trim() : NEUTRAL_DATE;
    const effectiveEndDate = startDay && endDay ? endDate.trim() : effectiveStartDate;
    const startDt = parseUtcDateTime(effectiveStartDate, startTime);
    const endDt = parseUtcDateTime(effectiveEndDate, endTime);
    if (startDt && endDt && endDt < startDt) {
      return true;
    }
  }

  return false;
}
