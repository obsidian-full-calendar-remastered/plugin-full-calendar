import { DateTime } from 'luxon';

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

/**
 * Parses flexible 24-hour or 12-hour time strings (`09:00`, `9:00`, `09:00:30`, `9:00 AM`)
 * on a neutral UTC reference day so callers can format or compare times reliably.
 */
export function parseFlexibleTime(time: string | null | undefined): DateTime | null {
  if (!time || !time.trim()) {
    return null;
  }
  const normalized = time.trim().replace(/\s*([ap]m)$/i, ' $1');
  for (const fmt of FLEXIBLE_TIME_FORMATS) {
    const dt = DateTime.fromFormat(normalized, fmt, { zone: 'utc' });
    if (dt.isValid) {
      return dt;
    }
  }
  return null;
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
    // Floating wall-clock datetime: extract its local calendar date directly without timezone shifting.
    const floatingDt = DateTime.fromISO(trimmed, { zone: 'utc' });
    return floatingDt.isValid ? floatingDt.toISODate() || undefined : undefined;
  }
  const dt = DateTime.fromISO(trimmed, { setZone: true });
  return toSeriesLocalDate(dt, masterTimezone) || undefined;
}

type ZoneKind = 'exact' | 'fixed' | 'invalid';

// Bounded in practice by the handful of distinct zone names a vault's calendars use.
const zoneKindCache = new Map<string, ZoneKind>();

function zoneKindOf(dt: DateTime): ZoneKind {
  if (!dt.isValid) return 'invalid';
  return dt.zone.type === 'iana' || (dt.zone.isUniversal && dt.offset === 0) ? 'exact' : 'fixed';
}

/**
 * Classifies a zone name: `exact` for IANA zones and UTC (DST-aware / offset-free), `fixed` for
 * non-zero fixed offsets such as `UTC+1` (produced when a source TZID like Outlook's
 * "Customized Time Zone" is unknown to Luxon and its VTIMEZONE offset is used instead), or
 * `invalid`.
 */
function classifyZone(zone: string): ZoneKind {
  let kind = zoneKindCache.get(zone);
  if (kind === undefined) {
    kind = zoneKindOf(DateTime.now().setZone(zone));
    zoneKindCache.set(zone, kind);
  }
  return kind;
}

/**
 * Returns the calendar date (`YYYY-MM-DD`) of an absolute instant as seen by a recurring
 * series expanded in `seriesTimeZone`. This is the single conversion used for every
 * "exclusion/override instant → series-local skip date" mapping (EXDATE, RECURRENCE-ID,
 * Google `originalStartTime`), matching how `core/interop.ts` rebuilds EXDATEs.
 *
 * Projection rules:
 * - IANA/UTC series zone: always project.
 * - Lossy fixed-offset series zone: project only UTC instants (their UTC date is never better,
 *   and the projection is exact for half the year). Zoned instants (IANA or VTIMEZONE fixed
 *   offsets) keep their own wall-clock date, which is exact, whereas projecting through the
 *   DST-less offset would shift summer/winter values onto the wrong day.
 * - Missing/invalid series zone: the instant's own calendar date.
 */
export function toSeriesLocalDate(
  instant: DateTime,
  seriesTimeZone?: string | null
): string | null {
  if (!instant.isValid) {
    return null;
  }
  const seriesKind = seriesTimeZone ? classifyZone(seriesTimeZone) : 'invalid';
  const isUtcInstant = instant.zone.isUniversal && instant.offset === 0;
  const shouldProject = seriesKind === 'exact' || (seriesKind === 'fixed' && isUtcInstant);
  if (seriesTimeZone && shouldProject) {
    const projected = instant.setZone(seriesTimeZone);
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
 * Computes an end time (and overflowed end date if the interval crosses midnight)
 * by adding `durationMinutes` to `startDate` + `startTime`.
 *
 * Returns `endDate: null` when the end falls on the same calendar date as `startDate`
 * (or when `startDate` is omitted), while `crossedMidnight` always reports whether
 * adding `durationMinutes` rolled past 24:00.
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
