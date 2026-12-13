import { DateTime } from 'luxon';

export const DEFAULT_TIMED_START_TIME = '09:00';
export const DEFAULT_TIMED_END_TIME = '10:00';
export const DEFAULT_TIMED_DURATION_MINUTES = 60;

const NEUTRAL_DATE = '2000-01-01';

/**
 * Normalizes `H:mm` / `H:mm:ss` into zero-padded `HH:mm` / `HH:mm:ss` for ISO parsing.
 */
export function normalizeTimeString(time: string): string {
  const trimmed = time.trim();
  return /^\d:\d{2}(:\d{2})?$/.test(trimmed) ? `0${trimmed}` : trimmed;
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
 * Computes the non-negative duration in minutes between a start date/time and end date/time.
 * Returns `null` when either endpoint is missing, invalid, or end precedes start.
 */
export function getTimedDurationMinutes(
  startDate: string,
  startTime: string,
  endDate: string,
  endTime: string
): number | null {
  if (!startTime.trim() || !endTime.trim()) {
    return null;
  }
  const hasRealStartDate = Boolean(parseUtcDate(startDate));
  const effectiveStartDate = hasRealStartDate ? startDate.trim() : NEUTRAL_DATE;
  const effectiveEndDate =
    hasRealStartDate && parseUtcDate(endDate) ? endDate.trim() : effectiveStartDate;

  const startDt = parseUtcDateTime(effectiveStartDate, startTime);
  const endDt = parseUtcDateTime(effectiveEndDate, endTime);
  if (!startDt || !endDt || endDt < startDt) {
    return null;
  }

  const diffMinutes = Math.round(endDt.diff(startDt, 'minutes').minutes);
  return Number.isFinite(diffMinutes) && diffMinutes >= 0 ? diffMinutes : null;
}

/**
 * Computes an end time (and overflowed end date if the interval crosses midnight)
 * by adding `durationMinutes` to `startDate` + `startTime`.
 *
 * Returns `endDate: null` when the end falls on the same calendar date as `startDate`
 * (or when `startDate` is omitted).
 */
export function computeDefaultTimedEnd(
  startDate: string,
  startTime: string,
  durationMinutes = DEFAULT_TIMED_DURATION_MINUTES
): { endDate: string | null; endTime: string } | null {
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
  const endDate = hasRealDate && endIsoDate && endIsoDate !== inputIsoDate ? endIsoDate : null;

  return { endDate, endTime };
}

/**
 * Shifts `oldEndDate` when the user updates `oldStartDate` -> `newStartDate`,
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
 * Adjusts `endDate` and `endTime` when `startTime` changes in the edit modal,
 * preserving the current non-negative duration (including zero-duration and multi-day spans,
 * or falling back to `fallbackDurationMinutes` / `defaultDurationMinutes`)
 * and advancing `endDate` when the resulting end crosses midnight.
 */
export function shiftEndForStartTimeChange(params: {
  date: string;
  oldStartTime: string;
  newStartTime: string;
  oldEndDate: string;
  oldEndTime: string;
  allowMultiDayOverflow: boolean;
  fallbackDurationMinutes?: number | null;
  defaultDurationMinutes?: number;
}): { endDate: string; endTime: string } | null {
  const {
    date,
    oldStartTime,
    newStartTime,
    oldEndDate,
    oldEndTime,
    allowMultiDayOverflow,
    fallbackDurationMinutes,
    defaultDurationMinutes = DEFAULT_TIMED_DURATION_MINUTES
  } = params;

  const hasRealDate = Boolean(parseUtcDate(date));
  const effectiveDate = hasRealDate ? date.trim() : NEUTRAL_DATE;
  const newStartDt = parseUtcDateTime(effectiveDate, newStartTime);
  if (!newStartDt) {
    return null;
  }

  const existingDuration = getTimedDurationMinutes(
    effectiveDate,
    oldStartTime,
    oldEndDate,
    oldEndTime
  );
  const durationMinutes =
    existingDuration !== null
      ? existingDuration
      : typeof fallbackDurationMinutes === 'number' && fallbackDurationMinutes >= 0
        ? fallbackDurationMinutes
        : defaultDurationMinutes;

  const newEndDt = newStartDt.plus({ minutes: durationMinutes });
  if (!newEndDt.isValid) {
    return null;
  }

  const newEndIsoDate = newEndDt.toISODate() || effectiveDate;
  const newEndTime = newEndDt.toFormat('HH:mm');

  if (!allowMultiDayOverflow && newEndIsoDate !== effectiveDate) {
    return {
      endDate: hasRealDate ? effectiveDate : '',
      endTime: ''
    };
  }

  return {
    endDate: hasRealDate ? newEndIsoDate : '',
    endTime: newEndTime
  };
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
    // Never mix a neutral fallback startDate with a real endDate when startDate is empty.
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
