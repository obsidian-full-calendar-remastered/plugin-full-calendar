/**
 * @file FullCalendarTimeBridge.ts
 * @brief SSOT bridge between `TimeEngine` coordinate systems and FullCalendar's EventInput /
 *   EventApi / `@fullcalendar/rrule` plugin.
 *
 * @description
 * Centralizes:
 * - `patchRRuleTimezoneExpansion`: wraps BOTH `recurringTypes[0].parse` and `.expand`
 *   using a `WeakMap` keyed on the plugin's `recurringType` object. Rewrites all-day
 *   `DTSTART`/`EXDATE` to bare `YYYYMMDD` with `_ofcIsDateOnly: true` so midnight-DST
 *   spring-forward (e.g. `America/Havana` `2026-03-08`) never shifts backward by 1 day.
 * - `applyEventTimingToInput`: attaches timing/RRULE/EXDATE/duration fields onto FullCalendar `EventInput`.
 * - `invertEndpointsToFrontmatter` & `extractTimingFromEventApi`: bidirectional inversion back to `OFCEvent`.
 * - `getEventInstanceDate` & `getEventDayDelta`: consistent click/delete/drag date helpers.
 *
 * @license See LICENSE.md
 */

import { DateTime } from 'luxon';
import type { EventApi, EventInput } from '@fullcalendar/core';
import type { OFCEvent } from '../../types';
import type { FullCalendarSettings } from '../../types/settings';
import { isExplicitFloatingTimezone, resolveSourceZone } from './TimezoneResolver';
import {
  addCivilDays,
  combineDateAndWallTime,
  computeRecurringEventDuration,
  diffCivilDays,
  formatDateInZone,
  formatTimeInZone,
  parseWallTimeParts
} from './WallClockCodec';
import {
  decodeRRuleTzid,
  encodeRRuleTzid,
  splitICalRecurrenceLines,
  splitMultiValueExdateLine
} from './ICalLineScanner';
import {
  buildRecurringRuleString,
  canonicalizeEventTiming,
  normalizeRRuleUntil
} from './RecurrenceCanonicalizer';

/** Signature for the rrule expand function used by FullCalendar's rrule plugin. */
type RRuleExpandFn = (
  this: unknown,
  errd: RRuleExpandData,
  fr: RRuleFrameRange,
  de: RRuleDateEnvLike
) => Date[];

/** Signature for the rrule parse function used by FullCalendar's rrule plugin. */
type RRuleParseFn = (
  this: unknown,
  eventProps: Record<string, unknown>,
  dateEnv: unknown
) => {
  typeData?: Record<string, unknown>;
  allDayGuess?: boolean;
  duration?: unknown;
} | null;

interface RRuleSetInternal extends RRuleSetLike {
  _dtstart?: Date;
  dtstart?: () => Date;
  _rrule?: {
    options?: { tzid?: string | null; until?: Date | null };
    origOptions?: { tzid?: string | null };
  }[];
  _exrule?: {
    options?: { tzid?: string | null; until?: Date | null };
    origOptions?: { tzid?: string | null };
  }[];
  between?: (after: Date, before: Date, inc?: boolean) => Date[];
}

export interface RRuleDateEnvLike {
  toDate: (input: Date | string | number) => Date;
  createMarker: (input: Date | string | number) => Date;
}

export interface RRuleFrameRange {
  start: Date | string | number;
  end: Date | string | number;
}

export interface RRuleSetLike {
  tzid: () => string | null | undefined;
}

export interface RRuleExpandData {
  rruleSet: RRuleSetLike;
  _ofcIsDateOnly?: boolean;
  _ofcHasFloatingUntil?: boolean;
}

export interface RRulePluginLike {
  recurringTypes: { expand: RRuleExpandFn; parse?: RRuleParseFn }[];
}

// Store truly-original parse/expand functions per recurringType object so we never double-wrap.
const _originals = new WeakMap<object, { expand: RRuleExpandFn; parse?: RRuleParseFn }>();

/**
 * Test helper (retained for compatibility with `Timezone.test.ts`).
 * Because originals are stored in a `WeakMap` keyed by `recurringTypes[0]`, each test
 * plugin instance automatically keeps its own original reference.
 */
export function resetRRulePatchStateForTests(): void {
  // No global mutable singleton to reset; WeakMap tracks originals per plugin instance.
}

function formatRRuleZonedDate(name: 'DTSTART' | 'EXDATE', zone: string, date: DateTime): string {
  return `${name};TZID=${encodeRRuleTzid(zone)}:${date.toFormat("yyyyMMdd'T'HHmmss")}`;
}

function formatRRuleFloatingDate(name: 'DTSTART' | 'EXDATE', date: DateTime): string {
  return `${name}:${date.toFormat("yyyyMMdd'T'HHmmss")}`;
}

function formatRRuleDateOnly(name: 'DTSTART' | 'EXDATE', isoDate: string): string | null {
  const dt = DateTime.fromISO(isoDate, { zone: 'utc' });
  return dt.isValid ? `${name}:${dt.toFormat('yyyyMMdd')}` : null;
}

function rewriteDateOnlyRRuleLine(line: string): string {
  const match = /^(DTSTART|EXDATE)(?:;[^:\r\n]*)?:(\d{8})(?:T\d{6}Z?)?$/i.exec(line.trim());
  if (!match) {
    return line;
  }
  return `${match[1].toUpperCase()}:${match[2]}`;
}

function sanitizeIncomingRRuleStringForFC(
  raw: string,
  allDayFlag: boolean
): { text: string; isDateOnly: boolean; hasFloatingUntil: boolean } {
  const expandedLines: string[] = [];
  for (const line of splitICalRecurrenceLines(raw)) {
    expandedLines.push(...splitMultiValueExdateLine(line));
  }

  const hasFloatingUntil = expandedLines.some(l =>
    /(?:^|[;:])UNTIL=\d{8}(?:T\d{6})?(?=;|\r|\n|$)/i.test(l)
  );

  const isDateOnly =
    allDayFlag ||
    expandedLines.some(
      l => /^DTSTART(?:;[^:\r\n]*)?;VALUE=DATE(?:;|:)/i.test(l) || /^DTSTART:\d{8}$/i.test(l)
    );

  if (isDateOnly) {
    return {
      isDateOnly: true,
      hasFloatingUntil,
      text: expandedLines
        .map(line => {
          if (/^(DTSTART|EXDATE)[;:]/i.test(line)) {
            return rewriteDateOnlyRRuleLine(line);
          }
          return line;
        })
        .join('\n')
    };
  }

  const isFloating = expandedLines.some(
    l => /^DTSTART;TZID=["']?floating["']?:/i.test(l) || /^DTSTART:\d{8}T\d{6}$/i.test(l)
  );

  if (isFloating) {
    return {
      isDateOnly: false,
      hasFloatingUntil: true,
      text: expandedLines
        .map(line => {
          if (/^DTSTART;TZID=["']?floating["']?:/i.test(line)) {
            return line.replace(/^DTSTART;TZID=["']?floating["']?:/i, 'DTSTART:');
          }
          if (/^EXDATE;TZID=["']?floating["']?:/i.test(line)) {
            return line.replace(/^EXDATE;TZID=["']?floating["']?:/i, 'EXDATE:');
          }
          if (/^(?:RRULE:|FREQ=)/i.test(line)) {
            return line.replace(/(^|[;:])UNTIL=(\d{8}T\d{6})Z(?=;|\r|\n|$)/gi, '$1UNTIL=$2');
          }
          return line;
        })
        .join('\n')
    };
  }

  return {
    isDateOnly: false,
    hasFloatingUntil,
    text: expandedLines
      .map(line => {
        if (/^(DTSTART|EXDATE);TZID=/i.test(line)) {
          return line.replace(
            /;TZID=(?:"([^"]+)"|([^;:]+))/i,
            (_m, quoted?: string, bare?: string) => {
              const tz = quoted ?? bare ?? '';
              return `;TZID=${encodeRRuleTzid(decodeRRuleTzid(tz))}`;
            }
          );
        }
        return line;
      })
      .join('\n')
  };
}

function flushRRuleCaches(rruleObj: RRuleSetInternal, rrules: { _cache?: unknown }[]): void {
  if ((rruleObj as unknown as { _cache?: unknown })._cache) {
    (rruleObj as unknown as { _cache?: unknown })._cache = null;
  }
  rrules.forEach(r => {
    if (r?._cache) {
      r._cache = null;
    }
  });
}

function runBetweenClearingTzid(
  rruleObj: RRuleSetInternal,
  rangeStart: Date,
  rangeEnd: Date,
  alignUntilZone: string | null
): Date[] | null {
  const hasTzidMethod = typeof rruleObj?.tzid === 'function';
  const originalSetTzid = hasTzidMethod
    ? rruleObj.tzid()
    : (rruleObj as { options?: { tzid?: string | null } }).options?.tzid;
  const rrules = Array.isArray(rruleObj?._rrule)
    ? rruleObj._rrule
    : (rruleObj as { options?: { tzid?: string | null; until?: Date | null } })?.options
      ? [
          rruleObj as unknown as {
            options?: { tzid?: string | null; until?: Date | null };
            origOptions?: { tzid?: string | null };
          }
        ]
      : [];
  const exrules = Array.isArray(rruleObj?._exrule) ? rruleObj._exrule : [];
  const allRules = [...rrules, ...exrules];
  const savedRuleStates = allRules.map(r => ({
    tzid: r?.options?.tzid,
    until: r?.options?.until
  }));

  try {
    if (hasTzidMethod) {
      try {
        (rruleObj as unknown as { tzid: (v: string | null) => void }).tzid(null);
      } catch {
        // Getter-only in custom test stubs
      }
    }
    const setOptions = (rruleObj as { options?: { tzid?: string | null } }).options;
    if (setOptions) {
      setOptions.tzid = null;
    }
    allRules.forEach((r, idx) => {
      if (r?.options) {
        r.options.tzid = null;
        const origUntil = savedRuleStates[idx].until;
        if (alignUntilZone && r.options.until && origUntil) {
          const dtLocal = DateTime.fromJSDate(origUntil, { zone: 'utc' }).setZone(alignUntilZone);
          if (dtLocal.isValid) {
            r.options.until = new Date(
              Date.UTC(
                dtLocal.year,
                dtLocal.month - 1,
                dtLocal.day,
                dtLocal.hour,
                dtLocal.minute,
                dtLocal.second,
                dtLocal.millisecond
              )
            );
          }
        }
      }
      if (r?.origOptions) {
        r.origOptions.tzid = null;
      }
    });

    // Flush internal rrule cache so cleared tzid / aligned UNTIL always take effect.
    flushRRuleCaches(rruleObj, rrules as { _cache?: unknown }[]);

    return typeof rruleObj.between === 'function' ? rruleObj.between(rangeStart, rangeEnd) : null;
  } finally {
    if (hasTzidMethod) {
      try {
        (rruleObj as unknown as { tzid: (v: string | null | undefined) => void }).tzid(
          originalSetTzid
        );
      } catch {
        // Getter-only in custom test stubs
      }
    }
    const setOptions = (rruleObj as { options?: { tzid?: string | null } }).options;
    if (setOptions) {
      setOptions.tzid = originalSetTzid;
    }
    allRules.forEach((r, idx) => {
      const saved = savedRuleStates[idx];
      if (r?.options) {
        r.options.tzid = saved.tzid;
        r.options.until = saved.until;
      }
      if (r?.origOptions) {
        r.origOptions.tzid = saved.tzid;
      }
    });
    // F7: Flush again after restoring tzid/until so external callers never read un-tzid'd cache entries.
    flushRRuleCaches(rruleObj, rrules as { _cache?: unknown }[]);
  }
}

/**
 * Patches FullCalendar's `@fullcalendar/rrule` plugin (`parse` AND `expand`) so:
 * - Multi-value `EXDATE`s are split into single-value lines before `parseMarker`.
 * - All-day (`VALUE=DATE` / `allDay`) series return pure UTC midnight DateMarkers (never shifted
 *   by midnight DST like `America/Havana` `2026-03-08`).
 * - Zoned timed series clear `tzid` during `between()`, align UTC `UNTIL` to source wall-clock,
 *   and project each occurrence via Luxon into UTC-field FullCalendar DateMarkers.
 */
export function patchRRuleTimezoneExpansion(
  rrulePlugin: RRulePluginLike,
  settingsTimeZone?: string | null,
  resolveEffectiveZone: (zone?: string | null) => string = z =>
    resolveSourceZone(z, settingsTimeZone)
): void {
  const target = rrulePlugin.recurringTypes[0];
  if (!target) {
    return;
  }

  let saved = _originals.get(target);
  if (!saved) {
    saved = { expand: target.expand, parse: target.parse };
    _originals.set(target, saved);
  }
  const trueOriginalExpand = saved.expand;
  const trueOriginalParse = saved.parse;

  if (typeof trueOriginalParse === 'function') {
    target.parse = function (eventProps: Record<string, unknown>, dateEnv: unknown) {
      if (typeof eventProps?.rrule === 'string') {
        const sanitized = sanitizeIncomingRRuleStringForFC(
          eventProps.rrule,
          Boolean(eventProps.allDay)
        );
        const patchedProps =
          sanitized.text === eventProps.rrule
            ? eventProps
            : { ...eventProps, rrule: sanitized.text };
        const parsed = trueOriginalParse.call(this, patchedProps, dateEnv);
        if (parsed && parsed.typeData) {
          if (sanitized.hasFloatingUntil) {
            parsed.typeData._ofcHasFloatingUntil = true;
          }
          if (sanitized.isDateOnly) {
            parsed.typeData._ofcIsDateOnly = true;
            parsed.typeData.dateEnv = undefined;
            parsed.allDayGuess = true;
          }
        }
        return parsed;
      }
      return trueOriginalParse.call(this, eventProps, dateEnv);
    };
  }

  target.expand = function (errd: RRuleExpandData, fr: RRuleFrameRange, de: RRuleDateEnvLike) {
    const rruleObj = errd.rruleSet as RRuleSetInternal;

    // Fast pure-UTC path for all-day recurring events (prevents midnight DST shifts).
    if (errd._ofcIsDateOnly === true) {
      const frameStart = new Date(fr.start);
      const frameEnd = new Date(fr.end);
      const leewayMs = 48 * 60 * 60 * 1000;
      const rawExpanded = runBetweenClearingTzid(
        rruleObj,
        new Date(frameStart.getTime() - leewayMs),
        new Date(frameEnd.getTime() + leewayMs),
        null
      );
      if (!rawExpanded) {
        return trueOriginalExpand.call(this, errd, fr, de);
      }
      return rawExpanded.map(
        d => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0, 0))
      );
    }

    const rsetLike = errd.rruleSet as
      (RRuleSetInternal & { options?: { tzid?: string | null } }) | undefined;
    const hasTzidMethod = typeof rsetLike?.tzid === 'function';
    const rawTzid = hasTzidMethod ? rsetLike?.tzid() : rsetLike?.options?.tzid;
    const tzid =
      rawTzid && typeof rawTzid === 'string' && rawTzid.trim() !== ''
        ? resolveSourceZone(decodeRRuleTzid(rawTzid))
        : null;

    if (tzid) {
      const deTimeZone = (de as { timeZone?: unknown } | null | undefined)?.timeZone;
      const activeZone =
        typeof deTimeZone === 'string' && deTimeZone !== 'local' && deTimeZone !== ''
          ? deTimeZone
          : settingsTimeZone;
      const targetDisplayZone = resolveEffectiveZone(activeZone);

      const frameStart = new Date(fr.start);
      const frameEnd = new Date(fr.end);
      const leewayMs = 48 * 60 * 60 * 1000;
      const rawExpandedDates = runBetweenClearingTzid(
        rruleObj,
        new Date(frameStart.getTime() - leewayMs),
        new Date(frameEnd.getTime() + leewayMs),
        errd._ofcHasFloatingUntil ? null : tzid
      );

      if (!rawExpandedDates) {
        return trueOriginalExpand.call(this, errd, fr, de);
      }

      return rawExpandedDates.map((d: Date) => {
        const sourceDt = DateTime.fromObject(
          {
            year: d.getUTCFullYear(),
            month: d.getUTCMonth() + 1,
            day: d.getUTCDate(),
            hour: d.getUTCHours(),
            minute: d.getUTCMinutes(),
            second: d.getUTCSeconds(),
            millisecond: d.getUTCMilliseconds()
          },
          { zone: tzid }
        );
        if (!sourceDt.isValid) {
          return de.createMarker(d);
        }
        const displayDt = sourceDt.setZone(targetDisplayZone);
        if (!displayDt.isValid) {
          return de.createMarker(new Date(sourceDt.toMillis()));
        }
        return new Date(
          Date.UTC(
            displayDt.year,
            displayDt.month - 1,
            displayDt.day,
            displayDt.hour,
            displayDt.minute,
            displayDt.second,
            displayDt.millisecond
          )
        );
      });
    }

    return trueOriginalExpand.call(this, errd, fr, de);
  };
}

/**
 * Applies all timing, timezone, RRULE, EXDATE, and duration fields onto a FullCalendar `EventInput`.
 */
export function applyEventTimingToInput(
  baseEvent: EventInput,
  rawEvent: OFCEvent,
  settings: FullCalendarSettings
): EventInput | null {
  const event = canonicalizeEventTiming(rawEvent);

  if (event.type === 'recurring' || event.type === 'rrule') {
    const allDay = Boolean(event.allDay);
    const isFloating = !allDay && isExplicitFloatingTimezone(event.timezone);
    const sourceZone = allDay
      ? 'UTC'
      : isFloating
        ? 'floating'
        : resolveSourceZone(event.timezone, settings.displayTimezone || DateTime.local().zoneName);

    const anchorDate =
      event.type === 'recurring'
        ? event.startRecur ||
          DateTime.local().startOf('year').toISODate() ||
          DateTime.local().toISODate() ||
          '2025-01-01'
        : event.startDate;

    let dtstart: DateTime;
    if (event.allDay) {
      dtstart = DateTime.fromISO(anchorDate, { zone: 'utc' }).startOf('day');
    } else {
      const combined = combineDateAndWallTime(
        anchorDate,
        event.startTime,
        isFloating ? 'utc' : sourceZone
      );
      if (!combined) {
        return null;
      }
      dtstart = combined;
    }

    if (!dtstart.isValid) {
      return null;
    }

    const ruleLines: string[] = [];
    if (event.type === 'recurring') {
      const rruleStr = buildRecurringRuleString(event, {
        strict: true,
        fallbackZone: isFloating ? undefined : sourceZone
      });
      if (!rruleStr) {
        return null;
      }
      ruleLines.push(`RRULE:${rruleStr}`);
    } else {
      const cleaned = splitICalRecurrenceLines(event.rrule).filter(
        line => !/^DTSTART[;:]/i.test(line) && !/^EXDATE[;:]/i.test(line)
      );
      for (const line of cleaned) {
        if (isFloating && /^(?:RRULE:|FREQ=)/i.test(line)) {
          ruleLines.push(normalizeRRuleUntil(line, false, 'floating', true));
        } else {
          ruleLines.push(line);
        }
      }
    }

    const dtstartLine = allDay
      ? formatRRuleDateOnly('DTSTART', anchorDate)
      : isFloating
        ? formatRRuleFloatingDate('DTSTART', dtstart)
        : formatRRuleZonedDate('DTSTART', sourceZone, dtstart);
    if (!dtstartLine) {
      return null;
    }

    const exdateLines: string[] = [];
    for (const rawSkip of event.skipDates || []) {
      const skip = rawSkip?.trim();
      if (!skip) continue;
      if (event.allDay) {
        const line = formatRRuleDateOnly('EXDATE', skip);
        if (line) exdateLines.push(line);
      } else if (event.startTime) {
        const parts = parseWallTimeParts(event.startTime);
        if (!parts) continue;
        const exDt = DateTime.fromISO(skip, { zone: isFloating ? 'utc' : sourceZone }).set({
          hour: parts.hours,
          minute: parts.minutes,
          second: parts.seconds,
          millisecond: 0
        });
        if (!exDt.isValid) continue;
        exdateLines.push(
          isFloating
            ? formatRRuleFloatingDate('EXDATE', exDt)
            : formatRRuleZonedDate('EXDATE', sourceZone, exDt)
        );
      }
    }

    baseEvent.rrule = [dtstartLine, ...ruleLines, ...exdateLines].join('\n');
    baseEvent.allDay = allDay;

    if (!allDay && !isFloating && event.type === 'rrule') {
      baseEvent.timeZone = sourceZone;
    }

    const duration = computeRecurringEventDuration({
      allDay,
      anchorStartDate: anchorDate,
      hasExplicitStartDate:
        event.type === 'rrule' ? Boolean(event.startDate) : Boolean(event.startRecur),
      endDate: event.endDate,
      startTime: event.allDay ? undefined : event.startTime,
      endTime: event.allDay ? undefined : event.endTime
    });
    if (duration === null) {
      return null;
    }
    if (duration !== undefined) {
      baseEvent.duration = duration;
    }

    baseEvent.extendedProps = {
      ...baseEvent.extendedProps,
      isTask: Boolean(event.isTask),
      ...(!allDay ? { sourceTimezone: isFloating ? 'floating' : sourceZone } : {}),
      ...(event.type === 'recurring'
        ? {
            fcrDaily: event.fcrDaily,
            repeatInterval: event.repeatInterval,
            repeatOn: event.repeatOn
          }
        : {})
    };

    return baseEvent;
  }

  // Single event
  if (event.allDay) {
    const adjustedEndDate = event.endDate
      ? (addCivilDays(event.endDate, 1) ?? undefined)
      : undefined;
    baseEvent.start = event.date;
    baseEvent.end = adjustedEndDate;
    baseEvent.extendedProps = {
      ...baseEvent.extendedProps,
      isTask: event.completed !== undefined && event.completed !== null,
      taskCompleted: event.completed
    };
    return baseEvent;
  }

  const isFloating = isExplicitFloatingTimezone(event.timezone);
  const sourceZone = isFloating
    ? 'utc'
    : resolveSourceZone(event.timezone, settings.displayTimezone || DateTime.local().zoneName);

  const startDt = combineDateAndWallTime(event.date, event.startTime, sourceZone);
  if (!startDt) {
    return null;
  }

  baseEvent.start = isFloating
    ? (startDt.toISO({ includeOffset: false, suppressMilliseconds: true }) ?? undefined)
    : (startDt.toISO() ?? undefined);

  const hasMultiDaySpan = Boolean(event.endDate && event.endDate !== event.date);
  const effectiveEndTime = event.endTime || (hasMultiDaySpan ? event.startTime : null);
  let end: string | undefined;
  if (effectiveEndTime) {
    let endDt = combineDateAndWallTime(event.endDate || event.date, effectiveEndTime, sourceZone);
    if (!endDt) {
      return null;
    }
    if (endDt < startDt) {
      endDt = endDt.plus({ days: 1 });
    }
    end = isFloating
      ? (endDt.toISO({ includeOffset: false, suppressMilliseconds: true }) ?? undefined)
      : (endDt.toISO() ?? undefined);
  }
  baseEvent.end = end;
  baseEvent.extendedProps = {
    ...baseEvent.extendedProps,
    isTask: event.completed !== undefined && event.completed !== null,
    taskCompleted: event.completed,
    sourceTimezone: isFloating ? 'floating' : sourceZone
  };

  return baseEvent;
}

/**
 * Converts FullCalendar start/end `Date` endpoints into partial `OFCEvent` frontmatter fields.
 */
export function invertEndpointsToFrontmatter(
  start: Date,
  end: Date,
  allDay: boolean,
  displayZone: string
): Partial<OFCEvent> {
  const date = formatDateInZone(start, displayZone);
  const endDate = formatDateInZone(end, displayZone);
  return {
    type: 'single',
    date,
    endDate: date !== endDate ? endDate : undefined,
    allDay,
    ...(allDay
      ? {}
      : {
          startTime: formatTimeInZone(start, displayZone),
          endTime: formatTimeInZone(end, displayZone),
          timezone: displayZone
        })
  };
}

/**
 * Extracts normalized timing fields (`date`, `endDate`, `startTime`, `endTime`, `timezone`,
 * `allDay`) from a FullCalendar `EventApi` back into `OFCEvent` source coordinates.
 */
export function extractTimingFromEventApi(
  event: EventApi,
  settings: FullCalendarSettings
): {
  sourceZone: string;
  isFloating: boolean;
  startDate: string;
  endDate: string;
  startTime?: string;
  endTime?: string;
} {
  const extendedProps = (event.extendedProps || {}) as Record<string, unknown>;
  const rawSourceTz = !event.allDay
    ? (extendedProps.sourceTimezone as string | undefined)
    : undefined;
  const isFloating = !event.allDay && isExplicitFloatingTimezone(rawSourceTz);
  const sourceZone = isFloating
    ? 'floating'
    : resolveSourceZone(rawSourceTz, settings.displayTimezone || DateTime.local().zoneName);
  const zoneForFormat = isFloating ? 'utc' : sourceZone;

  const parseIsoWallParts = (raw?: string | null): { date: string; time: string } | null => {
    if (!raw) return null;
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?/.exec(raw.trim());
    if (!m) return null;
    const time = m[3] && m[3] !== '00' ? `${m[2]}:${m[3]}` : m[2];
    return { date: m[1], time };
  };

  if (event.allDay) {
    const startDate =
      (event.startStr ? DateTime.fromISO(event.startStr, { zone: 'utc' }).toISODate() : null) ||
      (event.start ? DateTime.fromJSDate(event.start, { zone: 'utc' }).toISODate() : null) ||
      '';
    const endDate = (() => {
      if (event.endStr) {
        return addCivilDays(event.endStr, -1) ?? startDate;
      }
      if (event.end) {
        const exclusiveIso = DateTime.fromJSDate(event.end, { zone: 'utc' }).toISODate();
        return (exclusiveIso ? addCivilDays(exclusiveIso, -1) : null) ?? startDate;
      }
      return startDate;
    })();
    return { sourceZone, isFloating: false, startDate, endDate };
  }

  // F2: For floating timed events, preserve exact wall-clock fields from startStr/endStr when present
  // so host-local Date offsets (`timeZone: 'local'`) never shift the saved time.
  if (isFloating) {
    const startParts = parseIsoWallParts(event.startStr);
    const endParts = parseIsoWallParts(event.endStr);
    const timedStart = event.start as Date;
    const timedEnd = event.end ?? new Date(timedStart.getTime() + 60 * 60 * 1000);
    return {
      sourceZone,
      isFloating: true,
      startDate: startParts?.date ?? formatDateInZone(timedStart, 'utc'),
      endDate: endParts?.date ?? formatDateInZone(timedEnd, 'utc'),
      startTime: startParts?.time ?? formatTimeInZone(timedStart, 'utc', true),
      endTime: endParts?.time ?? formatTimeInZone(timedEnd, 'utc', true)
    };
  }

  const timedStart = event.start as Date;
  const timedEnd = event.end ?? new Date(timedStart.getTime() + 60 * 60 * 1000);

  return {
    sourceZone,
    isFloating: false,
    startDate: formatDateInZone(timedStart, zoneForFormat),
    endDate: formatDateInZone(timedEnd, zoneForFormat),
    startTime: formatTimeInZone(timedStart, zoneForFormat, true),
    endTime: formatTimeInZone(timedEnd, zoneForFormat, true)
  };
}

/**
 * Extracts a `YYYY-MM-DD` ISO date string representing the local occurrence date of an event.
 * Respects all-day events (`startStr` first) and effective timezone offsets for timed events.
 */
export function getEventInstanceDate(
  start: Date | string | null | undefined,
  allDay: boolean = false,
  timezone?: string | null,
  startStr?: string | null,
  resolveEffectiveZone: (zone?: string | null) => string = z => resolveSourceZone(z)
): string | undefined {
  if (!start) return undefined;
  if (typeof start === 'string') {
    return DateTime.fromISO(start).toISODate() || undefined;
  }
  const effectiveZone = resolveEffectiveZone(timezone);
  if (allDay) {
    if (startStr) {
      const fromStr = DateTime.fromISO(startStr).toISODate();
      if (fromStr) return fromStr;
    }
    return (
      DateTime.fromJSDate(start).setZone(effectiveZone).toISODate() ||
      DateTime.fromJSDate(start, { zone: 'utc' }).toISODate() ||
      undefined
    );
  }
  return DateTime.fromJSDate(start).setZone(effectiveZone).toISODate() || undefined;
}

/**
 * Computes the integer calendar-day delta between `oldEvent` and `newEvent`.
 * Uses pure UTC `CivilDate` arithmetic when both events are all-day with `startStr`.
 */
export function getEventDayDelta(
  oldEvent: { start: Date | null; allDay: boolean; startStr?: string },
  newEvent: { start: Date | null; allDay: boolean; startStr?: string },
  timezone?: string | null,
  resolveEffectiveZone: (zone?: string | null) => string = z => resolveSourceZone(z)
): number {
  if (oldEvent.allDay && newEvent.allDay && oldEvent.startStr && newEvent.startStr) {
    const delta = diffCivilDays(oldEvent.startStr, newEvent.startStr);
    if (delta !== null) {
      return delta;
    }
  }
  if (!oldEvent.start || !newEvent.start) {
    return 0;
  }
  const zone = resolveEffectiveZone(oldEvent.allDay || newEvent.allDay ? undefined : timezone);
  const oldStart = DateTime.fromJSDate(oldEvent.start).setZone(zone).startOf('day');
  const newStart = DateTime.fromJSDate(newEvent.start).setZone(zone).startOf('day');
  return Math.round(newStart.diff(oldStart, 'days').days);
}
