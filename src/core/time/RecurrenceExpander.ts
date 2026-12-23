/**
 * @file RecurrenceExpander.ts
 * @brief Single SSOT recurrence expansion engine (`prepareWallClockRRule`, `expandEventOccurrences`,
 *   `getUpcomingOccurrences`).
 *
 * @description
 * Feeds `rrule.js` exclusively `FloatingWallClock` (`Date.UTC`) lines — never `;TZID=`,
 * never `;VALUE=DATE`, never trailing `Z` on `DTSTART`, and never comma-joined `EXDATE:`.
 * Always embeds an inline `DTSTART:` line so `rrulestr(..., { forceset: true })` never drops it (#411).
 *
 * @license See LICENSE.md
 */

import { DateTime } from 'luxon';
import { rrulestr } from 'rrule';
import { OFCEvent } from '../../types';
import { isExplicitFloatingTimezone, resolveSourceZone } from './TimezoneResolver';
import { WallTimeParts, diffCivilDays, parseWallTimeParts } from './WallClockCodec';
import {
  buildRecurringRuleString,
  canonicalizeEventTiming,
  resolveSeriesAnchorDate
} from './RecurrenceCanonicalizer';
import { splitICalRecurrenceLines } from './ICalLineScanner';

export interface PreparedWallClockRRule {
  rruleSetText: string;
  sourceZone: string;
  isFloating: boolean;
  anchorDate: string;
  startParts: WallTimeParts;
}

export interface ExpandedEventOccurrence {
  start: DateTime;
  end: DateTime;
  instanceDate: string;
  allDay: boolean;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatCompactDate(isoDate: string): string | null {
  const dt = DateTime.fromISO(isoDate, { zone: 'utc' });
  return dt.isValid ? dt.toFormat('yyyyMMdd') : null;
}

function formatCompactWallTime(parts: WallTimeParts): string {
  return `${pad2(parts.hours)}${pad2(parts.minutes)}${pad2(parts.seconds)}`;
}

/**
 * Aligns any `UNTIL=YYYYMMDDTHHMMSSZ` token into `sourceZone` wall-clock components (no `Z`)
 * so `rrule.js` evaluates inclusive bounds in the series' own civil lattice.
 */
function alignUntilForWallClock(ruleText: string, sourceZone: string, allDay: boolean): string {
  if (allDay) {
    return ruleText.replace(
      /(^|[;:])UNTIL=(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?(?=;|\r|\n|$)/gi,
      (
        match,
        sep: string,
        y: string,
        m: string,
        d: string,
        hh: string,
        mm: string,
        ss: string,
        z?: string
      ) => {
        if (!z) return `${sep}UNTIL=${y}${m}${d}`;
        const utcDt = DateTime.fromISO(`${y}-${m}-${d}T${hh}:${mm}:${ss}Z`, { zone: 'utc' });
        if (!utcDt.isValid) return match;
        return `${sep}UNTIL=${utcDt.setZone(sourceZone).toFormat('yyyyMMdd')}`;
      }
    );
  }
  const withUtcAligned = ruleText.replace(
    /(^|[;:])UNTIL=(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z(?=;|\r|\n|$)/gi,
    (match, sep: string, y: string, m: string, d: string, hh: string, mm: string, ss: string) => {
      const utcDt = DateTime.fromISO(`${y}-${m}-${d}T${hh}:${mm}:${ss}Z`, { zone: 'utc' });
      if (!utcDt.isValid) return match;
      return `${sep}UNTIL=${utcDt.setZone(sourceZone).toFormat("yyyyMMdd'T'HHmmss")}`;
    }
  );
  // F1: DATE-only UNTIL on a timed rule must be inclusive through end-of-day (23:59:59).
  return withUtcAligned.replace(/(^|[;:])UNTIL=(\d{8})(?=;|\r|\n|$)/gi, '$1UNTIL=$2T235959');
}

/**
 * Converts a `recurring` or `rrule` OFCEvent into a pure `FloatingWallClock` iCalendar
 * string safe for `rrulestr(text, { forceset: true })`.
 */
export function prepareWallClockRRule(
  rawEvent: Extract<OFCEvent, { type: 'recurring' | 'rrule' }>,
  options?: { fallbackZone?: string }
): PreparedWallClockRRule | null {
  const event = canonicalizeEventTiming(rawEvent) as Extract<
    OFCEvent,
    { type: 'recurring' | 'rrule' }
  >;
  const allDay = Boolean(event.allDay);
  const isFloating = !allDay && isExplicitFloatingTimezone(event.timezone);
  const sourceZone = allDay ? 'UTC' : resolveSourceZone(event.timezone, options?.fallbackZone);

  const anchorDate = resolveSeriesAnchorDate(event, allDay || isFloating ? null : sourceZone);
  const compactAnchor = formatCompactDate(anchorDate);
  if (!compactAnchor) {
    return null;
  }

  let startParts: WallTimeParts = { hours: 0, minutes: 0, seconds: 0 };
  if (!event.allDay) {
    const rawStartTime =
      event.type === 'rrule' && event.startDate?.includes('T') && !event.startTime
        ? event.startDate.split('T')[1].replace(/(?:[zZ]|[+-]\d{2}(?::?\d{2})?)$/, '')
        : event.startTime;
    if (rawStartTime) {
      const parsed = parseWallTimeParts(rawStartTime);
      if (!parsed) {
        return null;
      }
      startParts = parsed;
    }
  }

  const dtstartLine = allDay
    ? `DTSTART:${compactAnchor}`
    : `DTSTART:${compactAnchor}T${formatCompactWallTime(startParts)}`;

  let ruleLines: string[];
  if (event.type === 'recurring') {
    const built = buildRecurringRuleString(event, { strict: true, fallbackZone: sourceZone });
    if (!built) {
      return null;
    }
    const aligned = isFloating ? built : alignUntilForWallClock(built, sourceZone, allDay);
    ruleLines = [`RRULE:${aligned}`];
  } else {
    const cleaned = splitICalRecurrenceLines(event.rrule).filter(
      line => !/^DTSTART[;:]/i.test(line) && !/^EXDATE[;:]/i.test(line)
    );
    if (cleaned.length === 0) {
      return null;
    }
    ruleLines = cleaned.map(line => {
      const normalizedPrefix = /^FREQ=/i.test(line) ? `RRULE:${line}` : line;
      return isFloating
        ? normalizedPrefix.replace(/(^|[;:])UNTIL=(\d{8}T\d{6})Z(?=;|\r|\n|$)/gi, '$1UNTIL=$2')
        : alignUntilForWallClock(normalizedPrefix, sourceZone, allDay);
    });
  }

  const exdateLines: string[] = [];
  const seenSkips = new Set<string>();
  for (const skipDate of event.skipDates || []) {
    if (!skipDate || !skipDate.trim()) continue;
    const compactSkip = formatCompactDate(skipDate.trim());
    if (!compactSkip || seenSkips.has(compactSkip)) continue;
    seenSkips.add(compactSkip);
    exdateLines.push(
      allDay
        ? `EXDATE:${compactSkip}`
        : `EXDATE:${compactSkip}T${formatCompactWallTime(startParts)}`
    );
  }

  return {
    rruleSetText: [dtstartLine, ...ruleLines, ...exdateLines].join('\n'),
    sourceZone,
    isFloating,
    anchorDate,
    startParts
  };
}

function computeOccurrenceEnd(
  start: DateTime,
  event: OFCEvent,
  masterStartDate: string | undefined
): DateTime {
  if (event.allDay) {
    const span =
      masterStartDate && event.endDate && event.endDate > masterStartDate
        ? Math.max(0, diffCivilDays(masterStartDate, event.endDate) ?? 0)
        : 0;
    return start.plus({ days: span }).endOf('day');
  }

  const spanDays =
    masterStartDate && event.endDate && event.endDate > masterStartDate
      ? Math.max(0, diffCivilDays(masterStartDate, event.endDate) ?? 0)
      : 0;

  const startParts = parseWallTimeParts(event.startTime);
  const endParts = event.endTime ? parseWallTimeParts(event.endTime) : null;
  if (startParts && endParts) {
    const refStart = DateTime.utc(
      2000,
      1,
      1,
      startParts.hours,
      startParts.minutes,
      startParts.seconds
    );
    let refEnd = DateTime.utc(2000, 1, 1, endParts.hours, endParts.minutes, endParts.seconds);
    if (refEnd < refStart && spanDays === 0) {
      refEnd = refEnd.plus({ days: 1 });
    }
    const wallDuration = refEnd.diff(refStart);
    return start.plus({ days: spanDays }).plus(wallDuration);
  }

  return start.plus({ days: spanDays, hours: 1 });
}

/**
 * Unified occurrence expander for `single`, `recurring`, and `rrule` events.
 * Used identically by `TimeEngine` ticker, `EventDetails`, `ChronoAnalyser`, and `AvailabilityService`.
 */
export function expandEventOccurrences(
  rawEvent: OFCEvent,
  windowStart: DateTime,
  windowEnd: DateTime,
  options?: {
    displayTimezone?: string;
    fallbackZone?: string;
    maxCount?: number;
    /**
     * When `true`, uses half-open `[windowStart, windowEnd)` overlap semantics so an occurrence
     * ending exactly at `windowStart` (or starting exactly at `windowEnd`) is excluded.
     */
    halfOpen?: boolean;
  }
): ExpandedEventOccurrence[] {
  const event = canonicalizeEventTiming(rawEvent);
  if (!windowStart.isValid || !windowEnd.isValid || windowEnd < windowStart) {
    return [];
  }
  const isOutsideWindow = (start: DateTime, end: DateTime): boolean =>
    options?.halfOpen
      ? start >= windowEnd || (end > start ? end <= windowStart : start < windowStart)
      : end < windowStart || start > windowEnd;

  const displayZone = options?.displayTimezone || options?.fallbackZone || 'utc';

  if (event.type === 'single') {
    if (event.allDay) {
      const start = DateTime.fromISO(event.date, { zone: displayZone }).startOf('day');
      if (!start.isValid) return [];
      const end = DateTime.fromISO(event.endDate || event.date, { zone: displayZone }).endOf('day');
      if (!end.isValid || isOutsideWindow(start, end)) return [];
      return [{ start, end, instanceDate: event.date, allDay: true }];
    }

    const isFloating = isExplicitFloatingTimezone(event.timezone);
    const zone = isFloating
      ? displayZone
      : resolveSourceZone(event.timezone, options?.fallbackZone ?? displayZone);
    const startParts = parseWallTimeParts(event.startTime);
    const startBase = DateTime.fromISO(event.date, { zone });
    if (!startBase.isValid || !startParts) return [];
    const start = startBase.set({
      hour: startParts.hours,
      minute: startParts.minutes,
      second: startParts.seconds,
      millisecond: 0
    });
    if (!start.isValid) return [];

    let end: DateTime;
    if (event.endTime) {
      const endParts = parseWallTimeParts(event.endTime);
      const endBase = DateTime.fromISO(event.endDate || event.date, { zone });
      if (endBase.isValid && endParts) {
        end = endBase.set({
          hour: endParts.hours,
          minute: endParts.minutes,
          second: endParts.seconds,
          millisecond: 0
        });
        if (!event.endDate && end < start) {
          end = end.plus({ days: 1 });
        }
      } else {
        end = start.plus({ hours: 1 });
      }
    } else if (event.endDate && event.endDate > event.date) {
      const endBase = DateTime.fromISO(event.endDate, { zone });
      end = endBase.isValid
        ? endBase.set({
            hour: startParts.hours,
            minute: startParts.minutes,
            second: startParts.seconds,
            millisecond: 0
          })
        : start.plus({ hours: 1 });
    } else {
      end = start.plus({ hours: 1 });
    }

    if (isOutsideWindow(start, end)) return [];
    return [{ start, end, instanceDate: event.date, allDay: false }];
  }

  const prepared = prepareWallClockRRule(event, {
    fallbackZone: options?.fallbackZone ?? options?.displayTimezone
  });
  if (!prepared) {
    return [];
  }

  let rset: ReturnType<typeof rrulestr>;
  try {
    rset = rrulestr(prepared.rruleSetText, { forceset: true });
  } catch {
    return [];
  }

  // Add 48h leeway in UTC to safely cover +/-26h global timezone differences.
  const queryStart = windowStart.toUTC().minus({ hours: 48 }).toJSDate();
  const queryEnd = windowEnd.toUTC().plus({ hours: 48 }).toJSDate();
  const rawDates = rset.between(queryStart, queryEnd, true);

  const occurrenceZone = event.allDay
    ? displayZone
    : prepared.isFloating
      ? displayZone
      : prepared.sourceZone;
  const masterStartDate = event.type === 'rrule' ? event.startDate : event.startRecur;
  const results: ExpandedEventOccurrence[] = [];

  for (const d of rawDates) {
    const start = DateTime.fromObject(
      {
        year: d.getUTCFullYear(),
        month: d.getUTCMonth() + 1,
        day: d.getUTCDate(),
        hour: event.allDay ? 0 : d.getUTCHours(),
        minute: event.allDay ? 0 : d.getUTCMinutes(),
        second: event.allDay ? 0 : d.getUTCSeconds(),
        millisecond: 0
      },
      { zone: occurrenceZone }
    );
    if (!start.isValid) continue;

    const end = computeOccurrenceEnd(start, event, masterStartDate);
    if (isOutsideWindow(start, end)) continue;

    const instanceDate = `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
    results.push({ start, end, instanceDate, allDay: Boolean(event.allDay) });

    if (options?.maxCount !== undefined && results.length >= options.maxCount) {
      break;
    }
  }

  return results;
}

/**
 * Returns up to `limit` upcoming occurrence JS Dates encoded in UTC wall-clock fields
 * (suitable for `DateTime.fromJSDate(d, { zone: 'utc' })` in `EventDetails.tsx`).
 */
export function getUpcomingOccurrences(
  event: OFCEvent,
  options?: {
    now?: DateTime;
    limit?: number;
    horizonDays?: number;
    displayTimezone?: string;
  }
): Date[] {
  if (event.type !== 'rrule' && event.type !== 'recurring') {
    return [];
  }
  const limit = options?.limit ?? 5;
  const horizonDays = options?.horizonDays ?? 730;
  const now = options?.now ?? DateTime.now();
  const windowEnd = now.plus({ days: horizonDays });
  const occurrences = expandEventOccurrences(event, now, windowEnd, {
    displayTimezone: options?.displayTimezone,
    maxCount: limit
  });
  return occurrences.map(occ => {
    const target = event.allDay
      ? occ.start
      : options?.displayTimezone
        ? occ.start.setZone(options.displayTimezone)
        : occ.start;
    return new Date(
      Date.UTC(
        target.year,
        target.month - 1,
        target.day,
        target.hour,
        target.minute,
        target.second,
        0
      )
    );
  });
}
