/**
 * @file TimeEngine.ts
 * @brief Centralized Single Source of Truth (SSOT) for all time, timezone, DST,
 *   wall-clock, recurrence canonicalization/expansion, and live time-state calculations.
 *
 * @description
 * Static methods expose the pure kernel modules under `src/core/time/` so every layer
 * (EventEnhancer, interop, UI modals/handlers, ChronoAnalyser, AvailabilityService,
 * providers) shares one exact implementation.
 *
 * Instances run a single 60-second `setInterval` loop for live reminders, status bar,
 * and Cockpit "Up Next", delegating occurrence expansion to `expandEventOccurrences`.
 *
 * @license See LICENSE.md
 */

import { DateTime } from 'luxon';
import { OFCEvent, EventLocation } from '../types';
import { isTask } from '../types/tasks';
import EventCache from './EventCache';
import { EventFilterSortEngine } from './EventFilterSortEngine';
import { PluginState } from './PluginState';
import {
  createTitleFilterPredicate,
  getActiveWorkspaceTitleFilter,
  shouldIncludeEventByTitle,
  TitleFilterSubject
} from '../features/workspaces/titleFilter';
import {
  addCivilDays,
  buildRecurringRuleString,
  canonicalizeEventTiming,
  classifyTimezone,
  combineDateAndWallTime,
  computeDefaultTimedEnd,
  computeRecurringEventDuration,
  decodeRRuleTzid,
  diffCivilDays,
  encodeRRuleTzid,
  expandEventOccurrences,
  findICalValueSeparator,
  formatDateInZone,
  formatTimeInZone,
  getEventDayDelta,
  getEventInstanceDate,
  getRecurringEventRule,
  getUpcomingOccurrences,
  isEndBeforeStart,
  isExplicitFloatingTimezone,
  normalizeRRuleUntil,
  normalizeTimeString,
  normalizeTimezone,
  parseFlexibleTime,
  parseInlineDtstartLine,
  parseInlineExdateLineToSeriesDates,
  parseWallTimeParts,
  patchRRuleTimezoneExpansion,
  prepareWallClockRRule,
  quoteICalPropertyTzidParam,
  quoteUnquotedColonTzids,
  recurrenceIdToMasterDate,
  resolveEffectiveTimezone,
  resolveSourceZone,
  sanitizeTimezoneInput,
  shiftEndDatePreservingSpan,
  splitICalRecurrenceLines,
  splitMultiValueExdateLine,
  toHtmlTimeInputValue,
  toLuxonZoneName,
  toSeriesLocalDate,
  unfoldICalLines,
  WINDOWS_TO_IANA
} from './time';

// ============== INTERFACES ==============

export interface EnrichedOFCEvent {
  id: string; // Session ID
  event: OFCEvent;
  location: EventLocation | null;
  start: DateTime;
  end: DateTime;
}

export interface TimeState {
  current: EnrichedOFCEvent | null;
  upcoming: EnrichedOFCEvent[];
  recentlyFinished: EnrichedOFCEvent[];
}

// ============== CONSTANTS ==============

const CHECK_INTERVAL_MS = 60 * 1000; // Check every minute
const OCCURRENCE_CACHE_LOOKAHEAD = { days: 7 }; // Pre-calculate occurrences for the next 7 days.
const MAX_OCCURRENCES = 100; // Max number of occurrences to cache to prevent performance issues.

const shouldExcludeFromTimeState = (event: OFCEvent): boolean => {
  if (event.allDay && isTask(event)) {
    return true;
  }
  try {
    const wsTitleFilter = getActiveWorkspaceTitleFilter(PluginState.getSettings());
    if (wsTitleFilter && !shouldIncludeEventByTitle(event, undefined, wsTitleFilter)) {
      return true;
    }
  } catch {
    // PluginState may be uninitialized in isolated unit tests
  }
  return false;
};

const compareCurrentEventPriority = (
  candidate: EnrichedOFCEvent,
  current: EnrichedOFCEvent | null
): number => {
  if (!current) return -1;

  if (candidate.event.allDay !== current.event.allDay) {
    return candidate.event.allDay ? 1 : -1;
  }

  const candidateEnd = candidate.end.toMillis();
  const currentEnd = current.end.toMillis();
  if (candidateEnd !== currentEnd) {
    return candidateEnd - currentEnd;
  }

  return candidate.start.toMillis() - current.start.toMillis();
};

// ============== CLASS DEFINITION ==============

export class TimeEngine {
  // ---- Static SSOT Domain Façade ----

  static readonly WINDOWS_TO_IANA = WINDOWS_TO_IANA;
  static readonly classifyTimezone = classifyTimezone;
  static readonly sanitizeTimezoneInput = sanitizeTimezoneInput;
  static readonly toLuxonZoneName = toLuxonZoneName;
  static readonly normalizeTimezone = normalizeTimezone;
  static readonly isExplicitFloatingTimezone = isExplicitFloatingTimezone;
  static readonly resolveSourceZone = resolveSourceZone;
  static readonly resolveEffectiveTimezone = resolveEffectiveTimezone;

  static readonly parseWallTimeParts = parseWallTimeParts;
  static readonly parseFlexibleTime = parseFlexibleTime;
  static readonly normalizeTimeString = normalizeTimeString;
  static readonly toHtmlTimeInputValue = toHtmlTimeInputValue;
  static readonly toSeriesLocalDate = toSeriesLocalDate;
  static readonly recurrenceIdToMasterDate = recurrenceIdToMasterDate;
  static readonly addCivilDays = addCivilDays;
  static readonly diffCivilDays = diffCivilDays;
  static readonly formatDateInZone = formatDateInZone;
  static readonly formatTimeInZone = formatTimeInZone;
  static readonly combineDateAndWallTime = combineDateAndWallTime;
  static readonly computeRecurringEventDuration = computeRecurringEventDuration;
  static readonly computeDefaultTimedEnd = computeDefaultTimedEnd;
  static readonly shiftEndDatePreservingSpan = shiftEndDatePreservingSpan;
  static readonly isEndBeforeStart = isEndBeforeStart;

  static readonly unfoldICalLines = unfoldICalLines;
  static readonly encodeRRuleTzid = encodeRRuleTzid;
  static readonly decodeRRuleTzid = decodeRRuleTzid;
  static readonly quoteICalPropertyTzidParam = quoteICalPropertyTzidParam;
  static readonly quoteUnquotedColonTzids = quoteUnquotedColonTzids;
  static readonly findICalValueSeparator = findICalValueSeparator;
  static readonly splitICalRecurrenceLines = splitICalRecurrenceLines;
  static readonly splitMultiValueExdateLine = splitMultiValueExdateLine;
  static readonly parseInlineDtstartLine = parseInlineDtstartLine;
  static readonly parseInlineExdateLineToSeriesDates = parseInlineExdateLineToSeriesDates;

  static readonly canonicalizeEventTiming = canonicalizeEventTiming;
  static readonly buildRecurringRuleString = buildRecurringRuleString;
  static readonly getRecurringEventRule = getRecurringEventRule;
  static readonly normalizeRRuleUntil = normalizeRRuleUntil;

  static readonly prepareWallClockRRule = prepareWallClockRRule;
  static readonly expandEventOccurrences = expandEventOccurrences;
  static readonly getUpcomingOccurrences = getUpcomingOccurrences;
  static readonly getEventInstanceDate = getEventInstanceDate;
  static readonly getEventDayDelta = getEventDayDelta;
  static readonly patchRRuleTimezoneExpansion = patchRRuleTimezoneExpansion;

  // ---- Stateful 60-second Time-State Ticker ----

  private cache: EventCache;
  private intervalId: number | null = null;
  private occurrenceCache: EnrichedOFCEvent[] = [];
  private isBuildingCache = false;
  private isCacheTruncated = false;
  private cacheHorizonEnd: DateTime | null = null;
  private rebuildTimeout: number | null = null;
  private runGeneration = 0;

  constructor(cache: EventCache) {
    this.cache = cache;
  }

  start(): Promise<void> {
    if (this.intervalId !== null) {
      this.stop();
    }
    const gen = ++this.runGeneration;

    return (async () => {
      await this.rebuildOccurrenceCache();
      if (gen !== this.runGeneration) {
        return;
      }

      this.tick();

      if (gen === this.runGeneration) {
        this.intervalId = window.setInterval(() => this.tick(), CHECK_INTERVAL_MS);
      }
    })();
  }

  stop() {
    this.runGeneration++;
    if (this.intervalId !== null) {
      window.clearInterval(this.intervalId);
      this.intervalId = null;
    }
    if (this.rebuildTimeout) {
      window.clearTimeout(this.rebuildTimeout);
      this.rebuildTimeout = null;
    }
    this.occurrenceCache = [];
    this.isCacheTruncated = false;
    this.cacheHorizonEnd = null;
  }

  public scheduleCacheRebuild() {
    if (this.rebuildTimeout) {
      window.clearTimeout(this.rebuildTimeout);
    }
    const gen = this.runGeneration;
    this.rebuildTimeout = window.setTimeout(() => {
      this.rebuildTimeout = null;
      void (async () => {
        await this.rebuildOccurrenceCache();
        if (gen === this.runGeneration && this.intervalId !== null) {
          this.tick(false);
        }
      })();
    }, 500);
  }

  private tick(allowReplenish = true) {
    const now = DateTime.now();

    if (this.occurrenceCache.some(occ => occ.end <= now)) {
      this.occurrenceCache = this.occurrenceCache.filter(occ => occ.end > now);
    }

    const horizonRunningLow =
      this.cacheHorizonEnd !== null && now.plus({ days: 2 }) >= this.cacheHorizonEnd;
    if (
      allowReplenish &&
      ((this.isCacheTruncated && this.occurrenceCache.length < MAX_OCCURRENCES / 2) ||
        horizonRunningLow)
    ) {
      this.scheduleCacheRebuild();
    }

    const state = this.calculateCurrentState(now);
    this.cache.broadcastTimeTick(state);
  }

  private calculateCurrentState(now: DateTime): TimeState {
    let current: EnrichedOFCEvent | null = null;
    const upcoming: EnrichedOFCEvent[] = [];

    for (const occurrence of this.occurrenceCache) {
      if (shouldExcludeFromTimeState(occurrence.event)) {
        continue;
      }

      if (occurrence.start <= now && now < occurrence.end) {
        if (compareCurrentEventPriority(occurrence, current) < 0) {
          current = occurrence;
        }
      } else if (occurrence.start > now) {
        upcoming.push(occurrence);
      }
    }
    return { current, upcoming, recentlyFinished: [] };
  }

  public getOccurrenceCache(): EnrichedOFCEvent[] {
    return this.occurrenceCache;
  }

  private rebuildOccurrenceCache(): Promise<void> {
    if (this.isBuildingCache) return Promise.resolve();
    this.isBuildingCache = true;

    try {
      const allStoredEvents = this.cache.store.getAllEvents();
      const newOccurrences: EnrichedOFCEvent[] = [];
      const now = DateTime.now();
      const windowStart = now.minus({ hours: 24 });
      const lookaheadEnd = now.plus(OCCURRENCE_CACHE_LOOKAHEAD);
      const displayZone = TimeEngine.resolveEffectiveTimezone();

      let includeByTitle: ((ev: TitleFilterSubject) => boolean) | null = null;
      try {
        includeByTitle = createTitleFilterPredicate(
          undefined,
          getActiveWorkspaceTitleFilter(PluginState.getSettings())
        );
      } catch {
        // PluginState may be uninitialized in isolated unit tests
      }

      for (const storedEvent of allStoredEvents) {
        const { id, event, location: pathLocation } = storedEvent;
        if (includeByTitle && !includeByTitle(event)) {
          continue;
        }
        const location: EventLocation | null = pathLocation
          ? {
              file: { path: pathLocation.path },
              lineNumber: pathLocation.lineNumber
            }
          : null;

        try {
          const expanded = expandEventOccurrences(event, windowStart, lookaheadEnd, {
            displayTimezone: displayZone,
            fallbackZone: displayZone
          });
          for (const occ of expanded) {
            if (occ.end >= now) {
              newOccurrences.push({ id, event, location, start: occ.start, end: occ.end });
            }
          }
        } catch (e) {
          console.error(`[TimeEngine] Error expanding event "${event.title}"`, e);
        }
      }

      const queryables = newOccurrences.map(occ => {
        const q = EventFilterSortEngine.fromEnrichedEvent(occ);
        q.rawEvent = occ;
        return q;
      });
      const sortedQueryables = EventFilterSortEngine.sortEvents(queryables, [
        { field: 'start', order: 'asc' }
      ]);
      this.isCacheTruncated = sortedQueryables.length > MAX_OCCURRENCES;
      this.cacheHorizonEnd = lookaheadEnd;
      this.occurrenceCache = sortedQueryables
        .map(q => q.rawEvent as EnrichedOFCEvent)
        .slice(0, MAX_OCCURRENCES);
    } finally {
      this.isBuildingCache = false;
    }

    return Promise.resolve();
  }
}
