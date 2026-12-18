/**
 * @file exdate.ts
 * @brief Shared RFC 5545 `EXDATE` → OFC `skipDates` conversion for recurrence-aware providers.
 *
 * @description
 * RFC 5545 §3.8.5.1 allows an `EXDATE` property to carry either one value per line or a
 * comma-separated list of values, optionally with a `TZID` parameter, `VALUE=DATE`, or a UTC
 * (`Z`) suffix. Every provider that ingests `EXDATE`s (ICS/CalDAV via `ical.js` components and
 * Google Calendar via raw `recurrence` strings) funnels through this module so value splitting,
 * timezone resolution and date projection behave identically everywhere.
 *
 * OFC `skipDates` are plain `YYYY-MM-DD` dates interpreted in the series' own timezone (see
 * `core/interop.ts`, which rebuilds `EXDATE;TZID=<seriesZone>` from them). An exclusion whose
 * absolute instant is known in a different zone (most commonly UTC) is projected into the
 * series zone via `toSeriesLocalDate`; otherwise its own wall-clock date is used.
 *
 * @license See LICENSE.md
 */

import ical from 'ical.js';
import { parseTimezoneAwareString } from '../../features/timezone/Timezone';
import { toSeriesLocalDate } from '../../utils/eventTimeUtils';

const EXDATE_LINE = /^EXDATE[;:]/i;
const DATE_ONLY_VALUE = /^\d{8}$/;
const VALUE_PARAM = /;VALUE=/i;

/**
 * Whether the parsed value pins a trustworthy absolute instant that may be re-projected:
 * - date-only and floating values (RFC 5545 §3.3.5 form #1) are wall-clock in the series zone;
 * - a TZID unknown to Luxon with no VTIMEZONE offset collapses to a UTC fallback whose instant
 *   is meaningless, so only its wall-clock date can be trusted.
 */
function hasReliableInstant(time: ical.Time, offsetMinutes: number, zoneType: string): boolean {
  if (time.isDate) return false;
  if (time.timezone === 'Z' || time.zone?.tzid === 'UTC') return true;
  if (!time.timezone && (!time.zone || time.zone.tzid === 'floating')) return false;
  // Known IANA/Windows zone, or a non-zero VTIMEZONE fixed offset. A zero fixed offset is
  // indistinguishable from the unknown-TZID UTC fallback, so keep its wall-clock date.
  return zoneType === 'iana' || offsetMinutes !== 0;
}

/**
 * Converts parsed `EXDATE` values into de-duplicated OFC `skipDates`.
 *
 * @param times Values from one or more `EXDATE` properties (multi-value already split).
 * @param seriesTimeZone Zone of the recurring series' `DTSTART`. Omit for all-day or floating
 *   series, in which case each value's own calendar date is used.
 * @param context Human-readable label used in warnings for unusable values.
 */
export function exdateTimesToSkipDates(
  times: Iterable<unknown>,
  seriesTimeZone?: string,
  context = 'recurring event'
): string[] {
  const skipDates = new Set<string>();

  for (const time of times) {
    // EXDATE only permits DATE / DATE-TIME (RFC 5545 §3.8.5.1); reject PERIOD or junk values
    // instead of letting them coerce to "now".
    if (!(time instanceof ical.Time)) {
      console.warn(`Full Calendar: Skipping non DATE/DATE-TIME EXDATE value for ${context}`);
      continue;
    }

    const parsed = parseTimezoneAwareString(time);
    if (!parsed.isValid) {
      console.warn(`Full Calendar: Skipping invalid EXDATE for ${context}`);
      continue;
    }

    const isoDate = hasReliableInstant(time, parsed.offset, parsed.zone.type)
      ? toSeriesLocalDate(parsed, seriesTimeZone)
      : parsed.toISODate();
    if (isoDate) {
      skipDates.add(isoDate);
    }
  }

  return [...skipDates];
}

/**
 * Index of the `:` separating property name/parameters from the value list, skipping any
 * `:` inside DQUOTE-quoted parameter values (RFC 5545 §3.1, e.g. `TZID="urn:x:Zone"`).
 */
function findValueSeparator(line: string): number {
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === ':' && !inQuotes) return i;
  }
  return -1;
}

/**
 * Extracts OFC `skipDates` from raw iCalendar content lines (e.g. Google Calendar's
 * `recurrence` array). Non-`EXDATE` lines are ignored.
 *
 * Each value of a multi-valued line is parsed independently (re-attaching the line's
 * parameters), so one malformed value cannot discard its siblings, and bare `YYYYMMDD`
 * values without `VALUE=DATE` (tolerated by many producers) are still read as dates.
 */
export function parseExdateLines(
  lines: readonly string[],
  seriesTimeZone?: string,
  context = 'recurring event'
): string[] {
  const values: unknown[] = [];

  for (const line of lines) {
    if (!EXDATE_LINE.test(line)) continue;

    const separator = findValueSeparator(line);
    if (separator < 0) {
      console.warn(`Full Calendar: Skipping malformed EXDATE line for ${context}: "${line}"`);
      continue;
    }
    const head = line.slice(0, separator);
    const hasValueParam = VALUE_PARAM.test(head);

    for (const rawValue of line.slice(separator + 1).split(',')) {
      const value = rawValue.trim();
      if (!value) continue;
      const valueHead = !hasValueParam && DATE_ONLY_VALUE.test(value) ? `${head};VALUE=DATE` : head;
      try {
        values.push(ical.Property.fromString(`${valueHead}:${value}`).getFirstValue());
      } catch {
        console.warn(`Full Calendar: Skipping malformed EXDATE value "${value}" for ${context}`);
      }
    }
  }

  return exdateTimesToSkipDates(values, seriesTimeZone, context);
}
