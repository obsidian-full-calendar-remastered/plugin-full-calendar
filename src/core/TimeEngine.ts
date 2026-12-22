/**
 * @file TimeEngine.ts
 * @brief Centralized engine for all time-based state calculations.
 *
 * @description
 * This class runs a single `setInterval` loop to determine the plugin's
 * "state-in-time." It calculates which event is current and which are upcoming
 * by maintaining an optimized, short-term cache of concrete event occurrences.
 * It is designed to be the single source of truth for time-state, providing
 * that state to subscribers (like NotificationManager) via the EventCache.
 *
 * @license See LICENSE.md
 */

import { DateTime } from 'luxon';
import { RRule, rrulestr } from 'rrule';
import { OFCEvent, EventLocation } from '../types';
import { isTask } from '../types/tasks';
import EventCache from './EventCache';
import { EventFilterSortEngine } from './EventFilterSortEngine';
import { resolveEffectiveTimezone } from '../features/timezone/Timezone';
import { PluginState } from './PluginState';
import {
  createTitleFilterPredicate,
  getActiveWorkspaceTitleFilter,
  shouldIncludeEventByTitle,
  TitleFilterSubject
} from '../features/workspaces/titleFilter';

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

const parseEventDateTime = (date: string, time?: string, timezone?: string): DateTime => {
  const dateTimeString = time ? `${date}T${time}` : date;
  const zone = resolveEffectiveTimezone(timezone);
  const zoned = DateTime.fromISO(dateTimeString, { zone, setZone: true });
  return zoned.isValid ? zoned : DateTime.fromISO(dateTimeString);
};

const parseRecurringStart = (event: Extract<OFCEvent, { type: 'rrule' }>): DateTime => {
  if (event.startDate.includes('T')) {
    return parseEventDateTime(event.startDate, undefined, event.timezone);
  }

  return parseEventDateTime(
    event.startDate,
    event.allDay ? undefined : event.startTime,
    event.allDay ? undefined : event.timezone
  );
};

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
      // 1. Await the initial, critical build of the occurrence cache.
      await this.rebuildOccurrenceCache();
      if (gen !== this.runGeneration) {
        return;
      }

      // 2. Immediate tick so subscribers receive initial state without waiting a minute.
      this.tick();

      // 3. Begin regular ticking.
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

  /**
   * Schedules a debounced rebuild of the occurrence cache.
   * This should be called by the EventCache whenever its data changes.
   */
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
    }, 500); // 500ms debounce to batch rapid changes.
  }

  private tick(allowReplenish = true) {
    const now = DateTime.now();

    // Prune past events from the cache that are no longer relevant.
    if (this.occurrenceCache.some(occ => occ.end <= now)) {
      this.occurrenceCache = this.occurrenceCache.filter(occ => occ.end > now);
    }

    // Replenish when the count-truncated cache runs low OR the 7-day lookahead horizon is <= 2 days away.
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
    // NOTE: recentlyFinished is not implemented in Stage 1.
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
      const windowStartStr = windowStart.toISODate();
      const windowEndStr = lookaheadEnd.toISODate();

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
        const { id, event, location: pathLocation } = storedEvent; // RENAMED
        if (includeByTitle && !includeByTitle(event)) {
          continue;
        }
        // TRANSFORM to EventLocation shape expected by subscribers
        const location: EventLocation | null = pathLocation
          ? {
              file: { path: pathLocation.path },
              lineNumber: pathLocation.lineNumber
            }
          : null;

        if (event.type === 'single') {
          const dateStr = event.date;
          if (dateStr && windowStartStr && windowEndStr) {
            const endDateStr = event.endDate || dateStr;
            if (endDateStr < windowStartStr || dateStr > windowEndStr) {
              continue;
            }
          }

          if (event.allDay) {
            const start = parseEventDateTime(event.date).startOf('day');
            const end = parseEventDateTime(event.endDate || event.date).endOf('day');
            if (end >= now) {
              newOccurrences.push({ id, event, location, start, end });
            }
          } else {
            const start = parseEventDateTime(event.date, event.startTime, event.timezone);
            if (!start.isValid) continue;
            let end = event.endTime
              ? parseEventDateTime(event.endDate || event.date, event.endTime, event.timezone)
              : start.plus({ hours: 1 });
            if (event.endTime && !event.endDate && end < start) {
              end = end.plus({ days: 1 });
            }
            if (end >= now) {
              newOccurrences.push({ id, event, location, start, end });
            }
          }
        } else if (event.type === 'recurring' || event.type === 'rrule') {
          let rule: RRule;
          try {
            let dtstart: Date;
            if (event.type === 'rrule') {
              const dt = parseRecurringStart(event);
              dtstart = dt.isValid
                ? new Date(Date.UTC(dt.year, dt.month - 1, dt.day, dt.hour, dt.minute, dt.second))
                : new Date(event.startDate);
            } else {
              const dt = parseEventDateTime(
                event.startRecur || '1970-01-01',
                event.allDay ? undefined : event.startTime,
                event.allDay ? undefined : event.timezone
              );
              dtstart = dt.isValid
                ? new Date(Date.UTC(dt.year, dt.month - 1, dt.day, dt.hour, dt.minute, dt.second))
                : new Date(Date.UTC(1970, 0, 1));
            }

            let ruleOptions: Partial<import('rrule').Options> = { dtstart };
            if (event.type === 'recurring') {
              const weekdays = {
                U: RRule.SU,
                M: RRule.MO,
                T: RRule.TU,
                W: RRule.WE,
                R: RRule.TH,
                F: RRule.FR,
                S: RRule.SA
              };
              if (event.fcrDaily) {
                ruleOptions.freq = RRule.DAILY;
              } else if (event.daysOfWeek) {
                ruleOptions.freq = RRule.WEEKLY;
                ruleOptions.byweekday = event.daysOfWeek.map(c => weekdays[c]);
              } else if (event.repeatOn) {
                ruleOptions.freq = RRule.MONTHLY;
                const weekdaysList = [
                  RRule.SU,
                  RRule.MO,
                  RRule.TU,
                  RRule.WE,
                  RRule.TH,
                  RRule.FR,
                  RRule.SA
                ];
                const rruleWeekday = weekdaysList[event.repeatOn.weekday];
                ruleOptions.byweekday = [rruleWeekday.nth(event.repeatOn.week)];
              } else if (event.dayOfMonth) {
                ruleOptions.freq = RRule.MONTHLY;
                ruleOptions.bymonthday = event.dayOfMonth;
                if (event.month) {
                  ruleOptions.freq = RRule.YEARLY;
                  ruleOptions.bymonth = event.month;
                }
              }
              if (event.repeatInterval && event.repeatInterval > 1) {
                ruleOptions.interval = event.repeatInterval;
              }
              if (event.endRecur) {
                ruleOptions.until = DateTime.fromISO(event.endRecur, { zone: 'utc' })
                  .endOf('day')
                  .toJSDate();
              }
            } else {
              const parsed = rrulestr(event.rrule);
              ruleOptions = { ...parsed.origOptions, dtstart };
            }
            rule = new RRule(ruleOptions);

            const occWindowStart = new Date(
              Date.UTC(windowStart.year, windowStart.month - 1, windowStart.day, 0, 0, 0)
            );
            const occWindowEnd = new Date(
              Date.UTC(lookaheadEnd.year, lookaheadEnd.month - 1, lookaheadEnd.day, 23, 59, 59)
            );
            const occurrences = rule.between(occWindowStart, occWindowEnd, true);
            for (const occDate of occurrences) {
              const baseDate = DateTime.fromJSDate(occDate, { zone: 'utc' });
              const dateStr = baseDate.toISODate();
              if (dateStr && event.skipDates.includes(dateStr)) continue;

              const zone = resolveEffectiveTimezone(event.timezone);
              let start: DateTime;
              if (!event.allDay && event.startTime && dateStr) {
                const [h, m] = event.startTime.split(':').map(Number);
                start = DateTime.fromObject(
                  {
                    year: baseDate.year,
                    month: baseDate.month,
                    day: baseDate.day,
                    hour: h,
                    minute: m,
                    second: 0,
                    millisecond: 0
                  },
                  { zone }
                );
              } else {
                start = DateTime.fromObject(
                  {
                    year: baseDate.year,
                    month: baseDate.month,
                    day: baseDate.day,
                    hour: 0,
                    minute: 0,
                    second: 0,
                    millisecond: 0
                  },
                  { zone }
                );
              }

              const masterStartDateStr =
                event.type === 'rrule' ? event.startDate : event.startRecur;
              let spanDays = 0;
              if (masterStartDateStr && event.endDate && event.endDate > masterStartDateStr) {
                const mStart = DateTime.fromISO(masterStartDateStr, { zone });
                const mEnd = DateTime.fromISO(event.endDate, { zone });
                if (mStart.isValid && mEnd.isValid) {
                  spanDays = Math.max(
                    0,
                    Math.round(mEnd.startOf('day').diff(mStart.startOf('day'), 'days').days)
                  );
                }
              }

              let end: DateTime;
              if (!event.allDay && event.startTime && event.endTime) {
                const startTime = DateTime.fromFormat(event.startTime, 'HH:mm');
                const endTime = DateTime.fromFormat(event.endTime, 'HH:mm');
                if (startTime.isValid && endTime.isValid) {
                  const duration =
                    endTime < startTime && spanDays === 0
                      ? endTime.plus({ days: 1 }).diff(startTime)
                      : endTime.diff(startTime);
                  end = start.plus({ days: spanDays }).plus(duration);
                } else {
                  end = start.plus({ days: spanDays, hours: 1 });
                }
              } else if (!event.allDay && event.startTime) {
                end = start.plus({ days: spanDays, hours: 1 });
              } else {
                end = start.plus({ days: spanDays }).endOf('day');
              }
              if (end >= now) {
                newOccurrences.push({ id, event, location, start, end });
              }
            }
          } catch (e) {
            console.error(`[TimeEngine] Error parsing rrule for "${event.title}"`, e);
            continue;
          }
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
