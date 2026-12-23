/**
 * @file RecurrenceCanonicalizer.ts
 * @brief Single SSOT for `recurring -> RRULE` translation, RFC 5545 `UNTIL=` alignment,
 *   and in-memory event timing canonicalization (`canonicalizeEventTiming`).
 *
 * @license See LICENSE.md
 */

import { DateTime } from 'luxon';
import { OFCEvent } from '../../types';
import { isExplicitFloatingTimezone, toLuxonZoneName } from './TimezoneResolver';
import {
  parseInlineDtstartLine,
  parseInlineExdateLineToSeriesDates,
  splitICalRecurrenceLines
} from './ICalLineScanner';

const WEEKDAY_MAP: Readonly<Record<string, string>> = {
  U: 'SU',
  M: 'MO',
  T: 'TU',
  W: 'WE',
  R: 'TH',
  F: 'FR',
  S: 'SA'
};

const WEEKDAY_LIST = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;

/**
 * Single SSOT for a recurrence series' DTSTART calendar date (`YYYY-MM-DD`).
 *
 * - `rrule`: the date part of `startDate`.
 * - `recurring` with `startRecur`: `startRecur`.
 * - `recurring` without `startRecur` (open-ended): January 1 of the current year in `zone`
 *   (system zone when `zone` is absent/floating), bounding expansion cost while guaranteeing the
 *   FullCalendar grid, `TimeEngine`, `EventDetails`, `AvailabilityService`, ChronoAnalyser and the
 *   Calendar Agent all observe the identical occurrence lattice.
 */
export function resolveSeriesAnchorDate(
  event: Extract<OFCEvent, { type: 'recurring' | 'rrule' }>,
  zone?: string | null
): string {
  if (event.type === 'rrule') {
    return event.startDate?.includes('T') ? event.startDate.split('T')[0] : event.startDate;
  }
  if (event.startRecur) {
    return event.startRecur;
  }
  const luxonZone = toLuxonZoneName(zone);
  const now = luxonZone ? DateTime.now().setZone(luxonZone) : DateTime.local();
  return (now.isValid ? now : DateTime.local()).startOf('year').toISODate();
}

/**
 * Single `recurring -> RRULE` translator used across FullCalendar, TimeEngine,
 * EventDetails, ChronoAnalyser, ICS/CalDAV, Google, and Outlook.
 */
export function buildRecurringRuleString(
  event: Extract<OFCEvent, { type: 'recurring' }>,
  options?: { strict?: boolean; fallbackZone?: string }
): string | null {
  const parts: string[] = [];

  if (event.fcrDaily) {
    parts.push('FREQ=DAILY');
  } else if (event.month !== undefined && event.dayOfMonth !== undefined) {
    parts.push('FREQ=YEARLY', `BYMONTH=${event.month}`, `BYMONTHDAY=${event.dayOfMonth}`);
  } else if (event.month !== undefined && event.repeatOn) {
    const weekday = WEEKDAY_LIST[event.repeatOn.weekday] || 'MO';
    const weekPrefix = event.repeatOn.week === -1 ? '-1' : String(event.repeatOn.week);
    parts.push('FREQ=YEARLY', `BYMONTH=${event.month}`, `BYDAY=${weekPrefix}${weekday}`);
  } else if (event.repeatOn) {
    const weekday = WEEKDAY_LIST[event.repeatOn.weekday] || 'MO';
    const weekPrefix = event.repeatOn.week === -1 ? '-1' : String(event.repeatOn.week);
    parts.push('FREQ=MONTHLY', `BYDAY=${weekPrefix}${weekday}`);
  } else if (event.dayOfMonth !== undefined) {
    parts.push('FREQ=MONTHLY', `BYMONTHDAY=${event.dayOfMonth}`);
  } else if (event.daysOfWeek?.length) {
    parts.push('FREQ=WEEKLY', `BYDAY=${event.daysOfWeek.map(day => WEEKDAY_MAP[day]).join(',')}`);
  } else if (options?.strict) {
    return null;
  } else {
    parts.push('FREQ=DAILY');
  }

  if (event.repeatInterval && event.repeatInterval > 1) {
    parts.push(`INTERVAL=${event.repeatInterval}`);
  }

  if (event.endRecur) {
    if (event.allDay) {
      // RFC 5545 §3.3.10: all-day DTSTART (VALUE=DATE) requires DATE UNTIL (YYYYMMDD).
      const untilDay = DateTime.fromISO(event.endRecur, { zone: 'utc' });
      if (untilDay.isValid) {
        parts.push(`UNTIL=${untilDay.toFormat('yyyyMMdd')}`);
      }
    } else if (isExplicitFloatingTimezone(event.timezone)) {
      // RFC 5545 §3.3.10: floating timed DTSTART requires floating UNTIL (no trailing Z).
      const untilDay = DateTime.fromISO(event.endRecur, { zone: 'utc' });
      if (untilDay.isValid) {
        parts.push(`UNTIL=${untilDay.toFormat('yyyyMMdd')}T235959`);
      }
    } else {
      const candidateZones = [
        event.timezone,
        options?.fallbackZone,
        Intl.DateTimeFormat().resolvedOptions().timeZone,
        'UTC'
      ];
      for (const candidate of candidateZones) {
        const zone = toLuxonZoneName(candidate);
        if (!zone) continue;
        const until = DateTime.fromISO(event.endRecur, { zone }).endOf('day').toUTC();
        if (until.isValid) {
          parts.push(`UNTIL=${until.toFormat("yyyyMMdd'T'HHmmss'Z'")}`);
          break;
        }
      }
    }
  }

  return parts.join(';');
}

/**
 * Backward-compatible wrapper returning a non-null RRULE string for a `recurring` event.
 */
export function getRecurringEventRule(event: Extract<OFCEvent, { type: 'recurring' }>): string {
  return buildRecurringRuleString(event, { strict: false }) ?? 'FREQ=DAILY';
}

/**
 * Aligns all RFC 5545 RRULE `UNTIL=` tokens with the event's all-day/timed/floating format.
 * Uses global `/gi` regexes so multi-line or multi-rule inputs normalize every occurrence.
 */
export function normalizeRRuleUntil(
  rrule: string,
  allDay: boolean,
  timeZone?: string,
  floating: boolean = false
): string {
  const isFloatingTimed = !allDay && (floating || isExplicitFloatingTimezone(timeZone));
  const resolvedZone = toLuxonZoneName(timeZone) ?? 'UTC';

  if (allDay) {
    return rrule.replace(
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
        if (!z) {
          return `${sep}UNTIL=${y}${m}${d}`;
        }
        const utcDt = DateTime.fromISO(`${y}-${m}-${d}T${hh}:${mm}:${ss}Z`, { zone: 'utc' });
        if (!utcDt.isValid) {
          return match;
        }
        return `${sep}UNTIL=${utcDt.setZone(resolvedZone).toFormat('yyyyMMdd')}`;
      }
    );
  }

  if (isFloatingTimed) {
    const withoutZ = rrule.replace(/(^|[;:])UNTIL=(\d{8}T\d{6})Z(?=;|\r|\n|$)/gi, '$1UNTIL=$2');
    return withoutZ.replace(
      /(^|[;:])UNTIL=(\d{4})(\d{2})(\d{2})(?=;|\r|\n|$)/gi,
      '$1UNTIL=$2$3$4T235959'
    );
  }

  // Convert floating DATE-TIME UNTIL (no trailing Z) to UTC.
  const withUtcFloating = rrule.replace(
    /(^|[;:])UNTIL=(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(?=;|\r|\n|$)/gi,
    (match, sep: string, y: string, m: string, d: string, hh: string, mm: string, ss: string) => {
      const localDt = DateTime.fromISO(`${y}-${m}-${d}T${hh}:${mm}:${ss}`, { zone: resolvedZone });
      if (!localDt.isValid) {
        return match;
      }
      return `${sep}UNTIL=${localDt.toUTC().toFormat("yyyyMMdd'T'HHmmss'Z'")}`;
    }
  );

  // Convert DATE-only UNTIL to end-of-day UTC DATE-TIME.
  return withUtcFloating.replace(
    /(^|[;:])UNTIL=(\d{4})(\d{2})(\d{2})(?=;|\r|\n|$)/gi,
    (match, sep: string, y: string, m: string, d: string) => {
      const endOfDay = DateTime.fromISO(`${y}-${m}-${d}`, { zone: resolvedZone }).endOf('day');
      if (!endOfDay.isValid) {
        return match;
      }
      return `${sep}UNTIL=${endOfDay.toUTC().toFormat("yyyyMMdd'T'HHmmss'Z'")}`;
    }
  );
}

/**
 * Pure, non-mutating, idempotent in-memory timing canonicalizer called on the read path
 * (`EventEnhancer.enhance()`) and defensively inside `TimeEngine` helpers.
 *
 * Guarantees:
 * - Never mutates `event`.
 * - Preserves exact keys (never adds `timezone: undefined`) when `event` is already canonical.
 * - Strips `timezone` from `allDay: true` events.
 * - For `rrule` events with inline `DTSTART` / `EXDATE` (or semicolon-joined `DTSTART;...;RRULE:...`),
 *   hoists `date`/`startTime`/`timezone`/`skipDates` to top-level fields and leaves `event.rrule` clean.
 */
export function canonicalizeEventTiming(event: OFCEvent): OFCEvent {
  const stripAllDayTimezone = event.allDay === true && 'timezone' in event;
  const lines =
    event.type === 'rrule' && typeof event.rrule === 'string'
      ? splitICalRecurrenceLines(event.rrule)
      : null;
  const hasInlineDtstart = lines ? lines.some(line => /^DTSTART[;:]/i.test(line)) : false;
  const hasInlineExdate = lines ? lines.some(line => /^EXDATE[;:]/i.test(line)) : false;

  if (!stripAllDayTimezone && !hasInlineDtstart && !hasInlineExdate) {
    return event;
  }

  const draft: Record<string, unknown> = { ...event };
  if (stripAllDayTimezone) {
    delete draft.timezone;
  }

  if (event.type === 'rrule' && lines && (hasInlineDtstart || hasInlineExdate)) {
    const dtstartLine = lines.find(line => /^DTSTART[;:]/i.test(line));
    const exdateLines = lines.filter(line => /^EXDATE[;:]/i.test(line));
    const ruleLines = lines.filter(
      line => !/^DTSTART[;:]/i.test(line) && !/^EXDATE[;:]/i.test(line)
    );

    let effectiveTimezone = event.allDay ? undefined : event.timezone;

    if (dtstartLine) {
      const parsed = parseInlineDtstartLine(dtstartLine);
      if (parsed) {
        if (!event.allDay && !effectiveTimezone) {
          if (parsed.tzid && !isExplicitFloatingTimezone(parsed.tzid)) {
            effectiveTimezone = toLuxonZoneName(parsed.tzid) ?? parsed.tzid;
            draft.timezone = effectiveTimezone;
          } else if (parsed.isUtc) {
            effectiveTimezone = 'UTC';
            draft.timezone = 'UTC';
          }
        }
        if (!event.startDate && parsed.date) {
          draft.startDate = parsed.date;
        }
        if (!event.allDay && !('startTime' in event && event.startTime) && parsed.time) {
          draft.startTime = parsed.time;
        }
      }
    }

    if (exdateLines.length > 0) {
      const mergedSkips = new Set<string>(Array.isArray(event.skipDates) ? event.skipDates : []);
      let changed = false;
      for (const exLine of exdateLines) {
        for (const skipDate of parseInlineExdateLineToSeriesDates(exLine, effectiveTimezone)) {
          if (!mergedSkips.has(skipDate)) {
            mergedSkips.add(skipDate);
            changed = true;
          }
        }
      }
      if (changed) {
        draft.skipDates = [...mergedSkips];
      }
    }

    draft.rrule = ruleLines.join('\n');
  }

  return draft as OFCEvent;
}
