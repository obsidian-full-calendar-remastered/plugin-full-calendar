/**
 * @file index.ts
 * @brief Stateless barrel façade for the `src/core/time/` Single Source of Truth kernel.
 *
 * @description
 * Consumers and tests that only need timezone resolution, wall-clock codecs, RFC 5545
 * line scanning, recurrence canonicalization/expansion, or FullCalendar time bridge
 * helpers import from here (rather than the stateful 60s `TimeEngine` ticker class)
 * so unit tests that mock `./TimeEngine` never break stateless time operations.
 *
 * @license See LICENSE.md
 */

import type { DateTime } from 'luxon';
import type { OFCEvent } from '../../types';
import { PluginState } from '../PluginState';
import { resolveEffectiveTimezonePure } from './TimezoneResolver';
import {
  expandEventOccurrences as expandOccurrencesCore,
  getUpcomingOccurrences as getUpcomingOccurrencesCore,
  ExpandedEventOccurrence
} from './RecurrenceExpander';
import {
  getEventDayDelta as bridgeGetEventDayDelta,
  getEventInstanceDate as bridgeGetEventInstanceDate,
  patchRRuleTimezoneExpansion as bridgePatchRRuleTimezoneExpansion,
  RRulePluginLike
} from './FullCalendarTimeBridge';

export {
  WINDOWS_TO_IANA,
  classifyTimezone,
  isExplicitFloatingTimezone,
  normalizeTimezone,
  resolveEffectiveTimezonePure,
  resolveSourceZone,
  sanitizeTimezoneInput,
  toLuxonZoneName
} from './TimezoneResolver';
export type { ClassifiedTimezone } from './TimezoneResolver';

export {
  DEFAULT_TIMED_START_TIME,
  DEFAULT_TIMED_END_TIME,
  DEFAULT_TIMED_DURATION_MINUTES,
  addCivilDays,
  combineDateAndWallTime,
  computeDefaultTimedEnd,
  computeRecurringEventDuration,
  diffCivilDays,
  formatDateInZone,
  formatTimeInZone,
  isEndBeforeStart,
  normalizeTimeString,
  parseFlexibleTime,
  parseWallTimeParts,
  recurrenceIdToMasterDate,
  shiftEndDatePreservingSpan,
  toHtmlTimeInputValue,
  toSeriesLocalDate
} from './WallClockCodec';
export type { WallTimeParts } from './WallClockCodec';

export {
  decodeRRuleTzid,
  encodeRRuleTzid,
  extractPrimaryRRuleLine,
  findICalValueSeparator,
  parseInlineDtstartLine,
  parseInlineExdateLineToSeriesDates,
  quoteICalPropertyTzidParam,
  quoteUnquotedColonTzids,
  splitICalRecurrenceLines,
  splitMultiValueExdateLine,
  unfoldICalLines
} from './ICalLineScanner';
export type { ParsedInlineDtstart } from './ICalLineScanner';

export {
  buildRecurringRuleString,
  canonicalizeEventTiming,
  getRecurringEventRule,
  normalizeRRuleUntil,
  resolveSeriesAnchorDate
} from './RecurrenceCanonicalizer';

export { prepareWallClockRRule } from './RecurrenceExpander';
export type { ExpandedEventOccurrence, PreparedWallClockRRule } from './RecurrenceExpander';

export {
  applyEventTimingToInput,
  extractTimingFromEventApi,
  invertEndpointsToFrontmatter,
  resetRRulePatchStateForTests
} from './FullCalendarTimeBridge';
export type {
  RRuleDateEnvLike,
  RRuleExpandData,
  RRuleFrameRange,
  RRulePluginLike,
  RRuleSetLike
} from './FullCalendarTimeBridge';

function getDisplayTimezoneSetting(): string | null | undefined {
  try {
    return PluginState.getSettings()?.displayTimezone;
  } catch {
    return undefined;
  }
}

export function resolveEffectiveTimezone(eventTimezone?: string | null): string {
  return resolveEffectiveTimezonePure(eventTimezone, getDisplayTimezoneSetting());
}

export function expandEventOccurrences(
  event: OFCEvent,
  windowStart: DateTime,
  windowEnd: DateTime,
  options?: {
    displayTimezone?: string;
    fallbackZone?: string;
    maxCount?: number;
    halfOpen?: boolean;
  }
): ExpandedEventOccurrence[] {
  const resolvedDisplay = options?.displayTimezone ?? resolveEffectiveTimezone();
  return expandOccurrencesCore(event, windowStart, windowEnd, {
    ...options,
    displayTimezone: resolvedDisplay,
    fallbackZone: options?.fallbackZone ?? resolvedDisplay
  });
}

export function getUpcomingOccurrences(
  event: OFCEvent,
  options?: {
    now?: DateTime;
    limit?: number;
    horizonDays?: number;
    displayTimezone?: string;
  }
): Date[] {
  return getUpcomingOccurrencesCore(event, {
    ...options,
    displayTimezone:
      options?.displayTimezone ??
      resolveEffectiveTimezone(event.allDay ? undefined : event.timezone)
  });
}

export function getEventInstanceDate(
  start: Date | string | null | undefined,
  allDay: boolean = false,
  timezone?: string | null,
  startStr?: string | null
): string | undefined {
  return bridgeGetEventInstanceDate(start, allDay, timezone, startStr, z =>
    resolveEffectiveTimezone(z)
  );
}

export function getEventDayDelta(
  oldEvent: { start: Date | null; allDay: boolean; startStr?: string },
  newEvent: { start: Date | null; allDay: boolean; startStr?: string },
  timezone?: string | null
): number {
  return bridgeGetEventDayDelta(oldEvent, newEvent, timezone, z => resolveEffectiveTimezone(z));
}

export function patchRRuleTimezoneExpansion(
  rrulePlugin: RRulePluginLike,
  settingsTimeZone?: string | null
): void {
  bridgePatchRRuleTimezoneExpansion(rrulePlugin, settingsTimeZone, z =>
    resolveEffectiveTimezone(z)
  );
}
