/**
 * @file eventOccurrenceExpander.ts
 * @brief Expands single, recurring, and rrule OFCEvents into concrete display-timezone instances within a date range.
 *
 * @description
 * Reuses the calendar's existing `toEventInput` (`core/interop.ts`) and
 * `expandRRuleSetInTimezone` (`features/timezone/Timezone.ts`) pipeline so the
 * Calendar Agent sees the exact same occurrences, exceptions (`skipDates` / `EXDATE`),
 * series boundaries (`startRecur`, `endRecur`, `UNTIL`, `COUNT`), multi-day spans,
 * and timezone / DST projections rendered on the calendar grid.
 *
 * @license See LICENSE.md
 */

import { DateTime } from 'luxon';
import { rrulestr } from 'rrule';
import { toEventInput } from '../../../core/interop';
import {
  expandRRuleSetInTimezone,
  resolveEffectiveTimezone,
  resolveSourceZone,
  type RRuleSetLike
} from '../../timezone/Timezone';
import { normalizeRRuleUntil } from '../../../providers/utils/recurrenceRule';
import { normalizeTimeString, parseWallTimeParts } from '../../../utils/eventTimeUtils';
import type { OFCEvent } from '../../../types';
import type { FullCalendarSettings } from '../../../types/settings';

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const DATE_ONLY_RE = /^(\d{4})[-/](\d{2})[-/](\d{2})$/;
const EXPLICIT_OFFSET_RE = /(?:[zZ]|[+-]\d{2}(?::?\d{2})?)$/;
const UTC_UNTIL_RE = /(?:^|[;:])UNTIL=\d{8}T\d{6}Z(?=;|\r|\n|$)/i;
const INLINE_UTC_EXDATE_LINE_RE = /^EXDATE(?::|;VALUE=DATE-TIME:)([^\r\n]+)$/i;

export interface ExpandedEventOccurrence {
  date: string;
  endDate?: string;
  startTime?: string;
  endTime?: string | null;
  sortKey: string;
}

export interface ExpandEventOccurrencesParams {
  eventId: string;
  event: OFCEvent;
  startDate: string;
  endDate: string;
  settings: FullCalendarSettings;
  maxOccurrences?: number;
}

function parseIsoCalendarDate(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  const match = DATE_ONLY_RE.exec(trimmed);
  if (!match) {
    return null;
  }
  const iso = `${match[1]}-${match[2]}-${match[3]}`;
  const dt = DateTime.fromISO(iso, { zone: 'utc' });
  if (!dt.isValid || dt.toISODate() !== iso) {
    return null;
  }
  return iso;
}

function parseQueryIsoDate(raw: string, displayZone: string): string | null {
  const dateOnly = parseIsoCalendarDate(raw);
  if (dateOnly) {
    return dateOnly;
  }
  if (!raw || typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed.includes('T')) {
    return null;
  }
  if (EXPLICIT_OFFSET_RE.test(trimmed)) {
    const dt = DateTime.fromISO(trimmed, { setZone: true }).setZone(displayZone);
    return dt.isValid ? dt.toISODate() : null;
  }
  const dt = DateTime.fromISO(trimmed, { zone: displayZone });
  return dt.isValid ? dt.toISODate() : null;
}

function buildZonedDateTime(dateIso: string, timeStr: string, zone: string): DateTime | null {
  const parts = parseWallTimeParts(timeStr);
  if (!parts) {
    return null;
  }
  const base = DateTime.fromISO(dateIso, { zone });
  if (!base.isValid) {
    return null;
  }
  const dt = base.set({
    hour: parts.hours,
    minute: parts.minutes,
    second: parts.seconds,
    millisecond: 0
  });
  return dt.isValid ? dt : null;
}

function computeOccurrenceSpan(params: {
  allDay: boolean;
  anchorStartDate: string;
  hasExplicitStartDate: boolean;
  endDate?: string | null;
  startTime?: string;
  endTime?: string | null;
}): { spanDays: number; durationMs: number | null; hasExplicitEndTime: boolean } {
  const { allDay, anchorStartDate, hasExplicitStartDate, endDate, startTime, endTime } = params;

  if (allDay) {
    if (!hasExplicitStartDate || !endDate) {
      return { spanDays: 0, durationMs: null, hasExplicitEndTime: false };
    }
    const startDay = DateTime.fromISO(anchorStartDate, { zone: 'utc' }).startOf('day');
    const endDay = DateTime.fromISO(endDate, { zone: 'utc' }).startOf('day');
    if (startDay.isValid && endDay.isValid && endDay > startDay) {
      const spanDays = Math.max(0, Math.round(endDay.diff(startDay, 'days').days));
      return { spanDays, durationMs: null, hasExplicitEndTime: false };
    }
    return { spanDays: 0, durationMs: null, hasExplicitEndTime: false };
  }

  const parsedStart = parseWallTimeParts(startTime);
  const parsedEndExplicit = parseWallTimeParts(endTime);
  const hasExplicitEndTime = Boolean(parsedEndExplicit);
  const hasMultiDaySpan = Boolean(hasExplicitStartDate && endDate && endDate !== anchorStartDate);
  const effectiveEndParts = parsedEndExplicit ?? (hasMultiDaySpan ? parsedStart : null);
  if (!parsedStart || !effectiveEndParts) {
    return { spanDays: 0, durationMs: null, hasExplicitEndTime };
  }

  const effectiveEndDate = hasExplicitStartDate && endDate ? endDate : anchorStartDate;
  const startBase = DateTime.fromISO(anchorStartDate, { zone: 'utc' });
  const endBase = DateTime.fromISO(effectiveEndDate, { zone: 'utc' });
  if (!startBase.isValid || !endBase.isValid) {
    return { spanDays: 0, durationMs: null, hasExplicitEndTime };
  }

  const startDt = startBase.set({
    hour: parsedStart.hours,
    minute: parsedStart.minutes,
    second: parsedStart.seconds,
    millisecond: 0
  });
  let endDt = endBase.set({
    hour: effectiveEndParts.hours,
    minute: effectiveEndParts.minutes,
    second: effectiveEndParts.seconds,
    millisecond: 0
  });
  if (endDt < startDt) {
    endDt = endDt.plus({ days: 1 });
  }

  const durationMs = endDt.diff(startDt).as('milliseconds');
  const spanDays = durationMs > 0 ? Math.ceil(durationMs / MS_PER_DAY) : 0;
  return {
    spanDays,
    durationMs: durationMs > 0 ? durationMs : null,
    hasExplicitEndTime
  };
}

function normalizeInlineUtcExdates(rruleText: string, sourceZone: string): string {
  const escapedZone = sourceZone.replace(':', '%3A');
  return rruleText
    .split(/\r?\n/)
    .map(line => {
      const match = INLINE_UTC_EXDATE_LINE_RE.exec(line.trim());
      if (!match) {
        return line;
      }
      const tokens = match[1]
        .split(',')
        .map(t => t.trim())
        .filter(Boolean);
      if (tokens.length === 0 || !tokens.every(t => /^\d{8}T\d{6}Z$/i.test(t))) {
        return line;
      }
      const converted = tokens
        .map(token => {
          const utcDt = DateTime.fromFormat(token.toUpperCase(), "yyyyMMdd'T'HHmmss'Z'", {
            zone: 'utc'
          });
          if (!utcDt.isValid) {
            return null;
          }
          const localDt = utcDt.setZone(sourceZone);
          return localDt.isValid ? localDt.toFormat("yyyyMMdd'T'HHmmss") : null;
        })
        .filter((v): v is string => Boolean(v));
      if (converted.length !== tokens.length) {
        return line;
      }
      return `EXDATE;TZID=${escapedZone}:${converted.join(',')}`;
    })
    .join('\n');
}

function stripRedundantInlineDtstart(rruleText: string): string {
  const lines = rruleText
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  const withoutDtstart = lines.filter(line => !/^DTSTART(?:[:;=])/i.test(line));
  return withoutDtstart.length > 0 ? withoutDtstart.join('\n') : rruleText;
}

function expandSingleEvent(
  event: Extract<OFCEvent, { type: 'single' }>,
  queryStartIso: string,
  queryEndIso: string,
  queryStartDt: DateTime,
  queryEndExclusive: DateTime,
  displayZone: string
): ExpandedEventOccurrence[] {
  const startIso = parseIsoCalendarDate(event.date);
  if (!startIso) {
    return [];
  }

  if (event.allDay) {
    const parsedEndIso = parseIsoCalendarDate(event.endDate);
    const endIso = parsedEndIso && parsedEndIso >= startIso ? parsedEndIso : startIso;
    if (startIso > queryEndIso || endIso < queryStartIso) {
      return [];
    }
    return [
      {
        date: startIso,
        ...(endIso !== startIso ? { endDate: endIso } : {}),
        startTime: undefined,
        endTime: undefined,
        sortKey: `${startIso}|0|00:00`
      }
    ];
  }

  const sourceZone = resolveSourceZone(event.timezone, displayZone);
  const startInSource = buildZonedDateTime(startIso, event.startTime, sourceZone);
  if (!startInSource) {
    return [];
  }

  const parsedEndIso = parseIsoCalendarDate(event.endDate);
  const hasMultiDaySpan = Boolean(parsedEndIso && parsedEndIso !== startIso);
  const hasExplicitEndTime = Boolean(event.endTime && parseWallTimeParts(event.endTime));
  const effectiveEndTime = hasExplicitEndTime
    ? event.endTime
    : hasMultiDaySpan
      ? event.startTime
      : null;

  let endInSource: DateTime | null = null;
  if (effectiveEndTime) {
    const endDateBase = parsedEndIso || startIso;
    const candidateEnd = buildZonedDateTime(endDateBase, effectiveEndTime, sourceZone);
    if (candidateEnd) {
      endInSource = candidateEnd < startInSource ? candidateEnd.plus({ days: 1 }) : candidateEnd;
    }
  }

  const displayStart = startInSource.setZone(displayZone);
  if (!displayStart.isValid) {
    return [];
  }
  const displayEnd = endInSource ? endInSource.setZone(displayZone) : null;

  const overlaps =
    displayEnd && displayEnd.isValid && displayEnd > displayStart
      ? displayStart < queryEndExclusive && displayEnd > queryStartDt
      : displayStart >= queryStartDt && displayStart < queryEndExclusive;

  if (!overlaps) {
    return [];
  }

  const occDate = displayStart.toISODate();
  if (!occDate) {
    return [];
  }
  const occEndDate = displayEnd && displayEnd.isValid ? displayEnd.toISODate() : null;
  const occStartTime = displayStart.toFormat('HH:mm');
  const occEndTime =
    hasExplicitEndTime && displayEnd && displayEnd.isValid
      ? displayEnd.toFormat('HH:mm')
      : event.endTime;

  return [
    {
      date: occDate,
      ...(occEndDate && occEndDate !== occDate ? { endDate: occEndDate } : {}),
      startTime: occStartTime,
      endTime: occEndTime,
      sortKey: `${occDate}|1|${occStartTime}`
    }
  ];
}

function expandRecurringOrRRuleEvent(
  eventId: string,
  event: Extract<OFCEvent, { type: 'recurring' | 'rrule' }>,
  queryStartIso: string,
  queryEndIso: string,
  queryStartDt: DateTime,
  queryEndExclusive: DateTime,
  displayZone: string,
  settings: FullCalendarSettings,
  maxOccurrences: number
): ExpandedEventOccurrence[] {
  const sourceZone = resolveSourceZone(event.allDay ? undefined : event.timezone, displayZone);
  const queryStartUtc = DateTime.fromISO(queryStartIso, { zone: 'utc' }).startOf('day');
  const queryEndUtc = DateTime.fromISO(queryEndIso, { zone: 'utc' }).startOf('day');
  if (!queryStartUtc.isValid || !queryEndUtc.isValid) {
    return [];
  }

  const explicitStartDate =
    event.type === 'rrule'
      ? parseQueryIsoDate(event.startDate, sourceZone)
      : parseIsoCalendarDate(event.startRecur);
  const explicitEndRecur = event.type === 'recurring' ? parseIsoCalendarDate(event.endRecur) : null;

  if (
    event.type === 'recurring' &&
    explicitStartDate &&
    explicitEndRecur &&
    explicitEndRecur < explicitStartDate
  ) {
    return [];
  }

  const anchorForDuration = explicitStartDate || queryStartIso;
  const { spanDays, durationMs, hasExplicitEndTime } = computeOccurrenceSpan({
    allDay: event.allDay,
    anchorStartDate: anchorForDuration,
    hasExplicitStartDate: Boolean(explicitStartDate),
    endDate: event.endDate,
    startTime: event.allDay ? undefined : event.startTime,
    endTime: event.allDay ? undefined : event.endTime
  });

  if (event.type === 'recurring' && explicitEndRecur) {
    const endRecurUtc = DateTime.fromISO(explicitEndRecur, { zone: 'utc' }).startOf('day');
    if (endRecurUtc.isValid && endRecurUtc < queryStartUtc.minus({ days: spanDays + 2 })) {
      return [];
    }
  }

  let eventForInput: OFCEvent;
  if (event.type === 'recurring') {
    if (!explicitStartDate) {
      const currentYearStart =
        DateTime.local().startOf('year').toISODate() ||
        DateTime.local().toISODate() ||
        '2025-01-01';
      const queryYearStart =
        queryStartUtc
          .minus({ days: spanDays + 7 })
          .startOf('year')
          .toISODate() || currentYearStart;
      const fallbackStartRecur =
        queryYearStart < currentYearStart ? queryYearStart : currentYearStart;
      eventForInput = {
        ...event,
        startRecur: fallbackStartRecur
      };
    } else {
      eventForInput = event;
    }
  } else {
    if (!explicitStartDate || !event.rrule || !event.rrule.trim()) {
      return [];
    }
    let normalizedRule = stripRedundantInlineDtstart(event.rrule.trim());
    normalizedRule = normalizeRRuleUntil(normalizedRule, event.allDay, sourceZone);
    if (!event.allDay) {
      normalizedRule = normalizeInlineUtcExdates(normalizedRule, sourceZone);
    }
    eventForInput = event.allDay
      ? {
          ...event,
          startDate: explicitStartDate,
          rrule: normalizedRule
        }
      : {
          ...event,
          startDate: explicitStartDate,
          startTime: normalizeTimeString(event.startTime),
          rrule: normalizedRule
        };
  }

  const eventInput = toEventInput(eventId, eventForInput, settings);
  if (!eventInput || typeof eventInput.rrule !== 'string') {
    return [];
  }

  let rruleSet: RRuleSetLike;
  try {
    rruleSet = rrulestr(eventInput.rrule, { forceset: true }) as unknown as RRuleSetLike;
  } catch (err) {
    console.warn(`Full Calendar Agent: Failed to parse RRULE for event "${event.title}":`, err);
    return [];
  }

  const beforeLeewayDays = Math.max(2, spanDays + 2);
  const afterLeewayDays = 2;
  const rangeStartUtc = new Date(
    Date.UTC(queryStartUtc.year, queryStartUtc.month - 1, queryStartUtc.day, 0, 0, 0) -
      beforeLeewayDays * MS_PER_DAY
  );
  const rangeEndUtc = new Date(
    Date.UTC(queryEndUtc.year, queryEndUtc.month - 1, queryEndUtc.day, 23, 59, 59) +
      afterLeewayDays * MS_PER_DAY
  );

  const skipDatesSet = new Set(
    (event.skipDates || []).map(d => parseIsoCalendarDate(d)).filter((d): d is string => Boolean(d))
  );

  const hasUtcUntil = UTC_UNTIL_RE.test(eventInput.rrule);
  const queryStartThresholdMs =
    Date.UTC(queryStartUtc.year, queryStartUtc.month - 1, queryStartUtc.day, 0, 0, 0) -
    Math.max(1, spanDays + 1) * MS_PER_DAY;
  const maxInWindowCandidates = maxOccurrences + skipDatesSet.size + 48;
  const maxAbsoluteIterations = Math.max(10_000, maxInWindowCandidates * 4);
  let inWindowCandidates = 0;

  let expanded: ReturnType<typeof expandRRuleSetInTimezone>;
  try {
    expanded = expandRRuleSetInTimezone(
      rruleSet,
      rangeStartUtc,
      rangeEndUtc,
      sourceZone,
      displayZone,
      {
        inclusive: true,
        alignUntilToSourceZone: hasUtcUntil,
        iterator: (date, count) => {
          if (count >= maxAbsoluteIterations) {
            return false;
          }
          if (date.getTime() >= queryStartThresholdMs) {
            inWindowCandidates += 1;
            if (inWindowCandidates > maxInWindowCandidates) {
              return false;
            }
          }
          return true;
        }
      }
    );
  } catch (err) {
    console.warn(`Full Calendar Agent: Failed to expand RRULE for event "${event.title}":`, err);
    return [];
  }

  if (!expanded) {
    return [];
  }

  const occurrences: ExpandedEventOccurrence[] = [];

  for (const { sourceDate, displayDate } of expanded) {
    if (!sourceDate.isValid || !displayDate.isValid) {
      continue;
    }

    const sourceIso = sourceDate.toISODate();
    if (!sourceIso) {
      continue;
    }

    if (skipDatesSet.has(sourceIso)) {
      continue;
    }

    if (event.type === 'recurring') {
      if (explicitStartDate && sourceIso < explicitStartDate) {
        continue;
      }
      if (explicitEndRecur && sourceIso > explicitEndRecur) {
        continue;
      }
    }

    if (event.allDay) {
      const occDate = displayDate.toISODate();
      if (!occDate) {
        continue;
      }
      const occEndDate =
        spanDays > 0 ? displayDate.plus({ days: spanDays }).toISODate() || occDate : occDate;

      if (occDate > queryEndIso || occEndDate < queryStartIso) {
        continue;
      }

      occurrences.push({
        date: occDate,
        ...(occEndDate !== occDate ? { endDate: occEndDate } : {}),
        startTime: undefined,
        endTime: undefined,
        sortKey: `${occDate}|0|00:00`
      });
    } else {
      const displayEnd =
        durationMs !== null && durationMs > 0
          ? sourceDate.plus({ milliseconds: durationMs }).setZone(displayZone)
          : null;

      const overlaps =
        displayEnd && displayEnd.isValid && displayEnd > displayDate
          ? displayDate < queryEndExclusive && displayEnd > queryStartDt
          : displayDate >= queryStartDt && displayDate < queryEndExclusive;

      if (!overlaps) {
        continue;
      }

      const occDate = displayDate.toISODate();
      if (!occDate) {
        continue;
      }
      const occEndDate = displayEnd && displayEnd.isValid ? displayEnd.toISODate() : null;
      const occStartTime = displayDate.toFormat('HH:mm');
      const occEndTime =
        hasExplicitEndTime && displayEnd && displayEnd.isValid
          ? displayEnd.toFormat('HH:mm')
          : event.endTime;

      occurrences.push({
        date: occDate,
        ...(occEndDate && occEndDate !== occDate ? { endDate: occEndDate } : {}),
        startTime: occStartTime,
        endTime: occEndTime,
        sortKey: `${occDate}|1|${occStartTime}`
      });
    }

    if (occurrences.length >= maxOccurrences) {
      break;
    }
  }

  return occurrences;
}

/**
 * Expands a single `OFCEvent` (non-recurring, `recurring`, or `rrule`) into concrete
 * event occurrences overlapping `[startDate, endDate]` in the active display timezone.
 */
export function expandEventOccurrencesInRange(
  params: ExpandEventOccurrencesParams
): ExpandedEventOccurrence[] {
  const { eventId, event, startDate, endDate, settings, maxOccurrences = 60 } = params;
  const displayZone = resolveEffectiveTimezone(settings.displayTimezone);

  const queryStartIso = parseQueryIsoDate(startDate, displayZone);
  const queryEndIso = parseQueryIsoDate(endDate, displayZone);
  if (!queryStartIso || !queryEndIso || queryStartIso > queryEndIso) {
    return [];
  }

  const queryStartDt = DateTime.fromISO(queryStartIso, { zone: displayZone }).startOf('day');
  const queryEndExclusive = DateTime.fromISO(queryEndIso, { zone: displayZone })
    .startOf('day')
    .plus({ days: 1 });
  if (!queryStartDt.isValid || !queryEndExclusive.isValid) {
    return [];
  }

  if (event.type === 'single') {
    return expandSingleEvent(
      event,
      queryStartIso,
      queryEndIso,
      queryStartDt,
      queryEndExclusive,
      displayZone
    );
  }

  return expandRecurringOrRRuleEvent(
    eventId,
    event,
    queryStartIso,
    queryEndIso,
    queryStartDt,
    queryEndExclusive,
    displayZone,
    settings,
    maxOccurrences
  );
}
