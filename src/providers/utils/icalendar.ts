/**
 * @file icalendar.ts
 * @brief Single read/write toolkit for iCalendar objects FCR ingests and emits.
 *
 * @description
 * All outgoing iCalendar data goes through these helpers so RFC 5545 requirements are applied
 * uniformly instead of per call site:
 * - `createDateTimeProperty` is the only place that emits DATE / DATE-TIME values and `TZID`
 *   parameters: zones are normalized via `classifyTimezone` (Windows → IANA), UTC is written as
 *   `…Z` (never `TZID=UTC`), the wall-clock time is taken *in* the declared zone, `tzid` is
 *   stored jCal-lowercase alongside `ical.Time#timezone` for clean in-memory hydration, and
 *   unresolvable zones degrade deterministically to UTC.
 * - `icalUtcNow` / `icalUtcFromDateTime` provide the UTC timestamps RFC 5545 §3.8.7 mandates
 *   for DTSTAMP/CREATED/LAST-MODIFIED/COMPLETED.
 * - `addICalRecurrenceRule` normalizes `RRULE` `UNTIL` and preserves unparseable rules.
 * - `extractICalPropertyTimezone` and `readICalRecurrenceId` provide a single read-side SSOT for
 *   `TZID` / `RECURRENCE-ID` extraction across `ics.ts`, `vtodo.ts`, and `recurrenceOverrides.ts`.
 * - `serializeICalendar` adds a `VTIMEZONE` for every `TZID` in use (RFC 5545 §3.6.5, #463).
 *
 * @license See LICENSE.md
 */

import ical from 'ical.js';
import { DateTime } from 'luxon';
import { ensureVTimezones } from '../../features/timezone/vtimezone';
import { parseTimezoneAwareString } from '../../features/timezone/Timezone';
import { classifyTimezone, toLuxonZoneName } from '../../utils/timezoneUtils';
import { normalizeRRuleUntil } from './recurrenceRule';
import { extractPrimaryRRuleLine } from '../../core/time/ICalLineScanner';

export const DEFAULT_ICAL_PRODID = '-//Obsidian Full Calendar Plugin//NONSGML v1.0//EN';

export type ICalZoneKind =
  | { kind: 'floating' }
  | { kind: 'utc' }
  | { kind: 'zoned'; tzid: string }
  | { kind: 'unresolved'; raw: string };

/**
 * Classifies an event timezone for iCalendar output. `zoned.tzid` is the normalized identifier
 * Luxon understands (IANA, or a fixed offset such as `UTC+1`), suitable both for `TZID` and for
 * building wall-clock times.
 */
export function resolveICalZone(timezone?: string | null): ICalZoneKind {
  const classified = classifyTimezone(timezone);
  switch (classified.kind) {
    case 'floating':
      return { kind: 'floating' };
    case 'utc':
      return { kind: 'utc' };
    case 'iana':
    case 'fixed':
      return { kind: 'zoned', tzid: classified.tzid };
    case 'invalid':
      return { kind: 'unresolved', raw: classified.raw };
  }
}

/**
 * Luxon `zone` option for building an event's wall-clock DateTime from its stored date/time
 * strings. Never returns `undefined` (host OS local zone): both `'floating'` and `'unresolved'`
 * parse deterministically in `'utc'` so host OS DST/offsets never leak into iCalendar output.
 */
export function luxonZoneFor(timezone?: string | null): string {
  const zone = resolveICalZone(timezone);
  return zone.kind === 'zoned' ? zone.tzid : 'utc';
}

/**
 * Builds a DATE (all-day) or DATE-TIME property for `instant` expressed in `timezone`.
 *
 * @param instant The moment to encode. For floating output its own wall-clock fields are used;
 *   for zoned/UTC output it is converted into the target zone first, so callers may pass any
 *   zone (e.g. a JS Date via `DateTime.fromJSDate`).
 * @throws if `instant` is invalid, rather than emitting `NaN` values.
 */
export function createDateTimeProperty(
  name: string,
  instant: DateTime,
  allDay: boolean,
  timezone?: string | null
): ical.Property {
  if (!instant.isValid) {
    throw new Error(
      `Full Calendar: refusing to write invalid ${name.toUpperCase()} (${instant.invalidReason ?? 'invalid date'}).`
    );
  }

  const prop = new ical.Property(name);
  if (allDay) {
    prop.setValue(
      new ical.Time({ year: instant.year, month: instant.month, day: instant.day, isDate: true })
    );
    return prop;
  }

  let zone = resolveICalZone(timezone);
  if (zone.kind === 'unresolved') {
    console.warn(
      `Full Calendar: Unknown timezone "${zone.raw}" for ${name.toUpperCase()}; writing the instant as UTC.`
    );
    zone = { kind: 'utc' };
  }

  const wall =
    zone.kind === 'utc'
      ? instant.zone.isUniversal && instant.offset === 0
        ? instant
        : instant.toUTC()
      : zone.kind === 'zoned'
        ? instant.zoneName === zone.tzid
          ? instant
          : instant.setZone(zone.tzid)
        : instant;

  if (zone.kind === 'zoned') {
    // Store jCal-standard lowercase `'tzid'` alongside `Time#timezone` so immediate in-memory
    // inspection and `ical.js` serialization (which emits `;TZID=`) both work seamlessly.
    prop.setParameter('tzid', zone.tzid);
  }
  prop.setValue(
    new ical.Time({
      year: wall.year,
      month: wall.month,
      day: wall.day,
      hour: wall.hour,
      minute: wall.minute,
      second: wall.second,
      isDate: false,
      ...(zone.kind === 'utc'
        ? { timezone: 'Z' }
        : zone.kind === 'zoned'
          ? { timezone: zone.tzid }
          : {})
    })
  );
  return prop;
}

/** Creates an empty `VCALENDAR` 2.0 component with `PRODID`. */
export function createVCalendar(prodId: string = DEFAULT_ICAL_PRODID): ical.Component {
  const calendar = new ical.Component('vcalendar');
  calendar.addPropertyWithValue('version', '2.0');
  calendar.addPropertyWithValue('prodid', prodId);
  return calendar;
}

/** Parses an ICS string into an `ical.Component`. */
export function parseVCalendar(ics: string): ical.Component {
  return new ical.Component(ical.parse(ics));
}

/** Current time as a UTC DATE-TIME (`…Z`), as required for DTSTAMP/CREATED/LAST-MODIFIED. */
export function icalUtcNow(): ical.Time {
  return ical.Time.fromJSDate(new Date(), true);
}

/** Converts a Luxon DateTime to a UTC `ical.Time` (`…Z`). */
export function icalUtcFromDateTime(dt: DateTime): ical.Time {
  const valid = dt.isValid ? dt : DateTime.utc();
  return ical.Time.fromJSDate(valid.toJSDate(), true);
}

/** Reads `tzid` / `TZID` from an `ical.Property` defensively, returning `undefined` if empty. */
export function getTzidParameter(prop?: ical.Property | null): string | undefined {
  if (!prop) return undefined;
  const raw = prop.getParameter('tzid') ?? prop.getParameter('TZID');
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

/**
 * Extracts the normalized OFC `timezone` for a parsed DATE/DATE-TIME property, preserving
 * floating (`undefined`), UTC (`'UTC'`), normalized IANA/fixed zones, and `VTIMEZONE`-derived
 * fallback offsets (e.g. `'UTC+2'` for Outlook `"Customized Time Zone"`).
 */
export function extractICalPropertyTimezone(
  prop: ical.Property | null | undefined,
  time: ical.Time,
  parsedDt: DateTime
): string | undefined {
  if (time.isDate) return undefined;

  const paramTzid = getTzidParameter(prop);
  if (paramTzid) {
    const resolved = toLuxonZoneName(paramTzid);
    if (resolved) return resolved;
    if (classifyTimezone(paramTzid).kind === 'floating') return undefined;
    // Unmapped custom TZID (e.g. "Customized Time Zone"): retain parsed VTIMEZONE offset zone
    // so subsequent edits never fall back to host OS time.
    return parsedDt.zoneName || undefined;
  }

  const isUtc =
    time.timezone === 'Z' || time.zone === ical.Timezone.utcTimezone || time.zone?.tzid === 'UTC';
  return isUtc ? 'UTC' : undefined;
}

/**
 * Adds an `RRULE` property to `component`, normalizing `UNTIL` per RFC 5545 §3.3.10 and
 * falling back to raw text if `ical.Recur.fromString` cannot parse an exotic rule.
 */
export function addICalRecurrenceRule(
  component: ical.Component,
  rule: string | undefined | null,
  allDay: boolean,
  timezone?: string | null
): void {
  if (!rule || !rule.trim()) return;
  const rruleLine = extractPrimaryRRuleLine(rule);
  if (!rruleLine) return;
  const isFloatingTimed = !allDay && resolveICalZone(timezone).kind === 'floating';
  const normalized = normalizeRRuleUntil(
    rruleLine.trim(),
    allDay,
    timezone ?? undefined,
    isFloatingTimed
  );
  const ruleStr = normalized.replace(/^RRULE:/i, '');
  try {
    const recur = ical.Recur.fromString(ruleStr);
    component.addPropertyWithValue('rrule', recur);
  } catch {
    const entries = ruleStr
      .split(';')
      .map(part => {
        const eq = part.indexOf('=');
        if (eq <= 0) return null;
        const key = part.slice(0, eq).trim().toLowerCase();
        const rawVal = part.slice(eq + 1).trim();
        if (!key || !rawVal) return null;
        return [key, rawVal.includes(',') ? rawVal.split(',') : rawVal] as const;
      })
      .filter((entry): entry is readonly [string, string | string[]] => entry !== null);
    if (entries.length === 0) return;
    component.addProperty(new ical.Property(['rrule', {}, 'recur', Object.fromEntries(entries)]));
  }
}

/** Normalizes a `RECURRENCE-ID` string for canonical comparison across overrides. */
export function normalizeRecurrenceIdString(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;

  const hasExplicitZone = /(?:[zZ]|[+-]\d{2}(?::?\d{2})?)$/.test(trimmed);
  if (!hasExplicitZone) {
    const floatingDt = DateTime.fromISO(trimmed, { zone: 'utc' });
    if (!floatingDt.isValid) return trimmed;
    return floatingDt.toISO({ includeOffset: false, suppressMilliseconds: true });
  }

  const dt = DateTime.fromISO(trimmed, { setZone: true });
  if (!dt.isValid) return trimmed;
  return dt.toISO({ suppressMilliseconds: true });
}

/**
 * Reads and normalizes the `RECURRENCE-ID` of a `VEVENT` or `VTODO` component, normalizing
 * Windows `TZID` parameters to IANA so overrides match consistently across read/write cycles.
 */
export function readICalRecurrenceId(component: ical.Component): string | null {
  const prop = component.getFirstProperty('recurrence-id');
  if (!prop) return null;

  const value = prop.getFirstValue();
  if (!(value instanceof ical.Time)) {
    return normalizeRecurrenceIdString(String(value));
  }

  if (value.isDate) {
    return parseTimezoneAwareString(value).toISODate();
  }

  const paramTzid = getTzidParameter(prop);
  if (paramTzid) {
    const classified = classifyTimezone(paramTzid);
    if (classified.kind === 'iana' || classified.kind === 'fixed' || classified.kind === 'utc') {
      const zone = classified.kind === 'utc' ? 'utc' : classified.tzid;
      const zoned = DateTime.fromObject(
        {
          year: value.year,
          month: value.month,
          day: value.day,
          hour: value.hour,
          minute: value.minute,
          second: value.second || 0
        },
        { zone }
      );
      if (zoned.isValid) {
        return zoned.toISO({ suppressMilliseconds: true });
      }
    }
  }

  const dt = parseTimezoneAwareString(value);
  if (!dt.isValid) return null;

  const isExplicitUtc = value.timezone === 'Z' || value.zone === ical.Timezone.utcTimezone;
  return isExplicitUtc || Boolean(paramTzid)
    ? dt.toISO({ suppressMilliseconds: true })
    : dt.toISO({ includeOffset: false, suppressMilliseconds: true });
}

/** Serializes a `VCALENDAR` component to RFC 5545 text, adding any missing `VTIMEZONE`s. */
export function serializeICalendar(vcalendar: ical.Component): string {
  ensureVTimezones(vcalendar);
  return vcalendar.toString();
}
