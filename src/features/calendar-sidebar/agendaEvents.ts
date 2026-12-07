import { DateTime } from 'luxon';
import { RRule, rrulestr } from 'rrule';
import type { OFCEvent } from '../../types';
import { isTask } from '../../types/tasks';
import { getActiveWorkspace, type FullCalendarSettings } from '../../types/settings';
import { resolveEffectiveTimezone } from '../timezone/Timezone';

export interface StoredCalendarItem {
  id: string;
  event: OFCEvent;
  calendarId: string;
  location: { path: string; lineNumber?: number } | null;
}

export interface SidebarAgendaItem {
  id: string;
  title: string;
  start: Date;
  end: Date | null;
  allDay: boolean;
  calendarId?: string;
  locationPath?: string;
  lineNumber?: number;
  isTask: boolean;
  completed: boolean;
  sourceEvent: OFCEvent;
}

function parseTimeParts(timeStr: string): { hour: number; minute: number } | null {
  const match = timeStr.trim().match(/^(\d{1,2}):(\d{2})(?:\s*([AaPp][Mm]))?$/);
  if (!match) {
    return null;
  }
  let hour = Number.parseInt(match[1], 10);
  const minute = Number.parseInt(match[2], 10);
  const ampm = match[3]?.toUpperCase();
  if (ampm === 'PM' && hour < 12) {
    hour += 12;
  } else if (ampm === 'AM' && hour === 12) {
    hour = 0;
  }
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) {
    return null;
  }
  return { hour, minute };
}

function buildLocalDateFromIso(isoDate: string, timeStr?: string, timezone?: string): Date | null {
  const parts = isoDate.split('T')[0]?.split('-').map(Number);
  if (!parts || parts.length !== 3 || parts.some(Number.isNaN)) {
    return null;
  }
  const [year, month, day] = parts;

  if (!timeStr) {
    return new Date(year, month - 1, day, 0, 0, 0, 0);
  }

  const timeParts = parseTimeParts(timeStr);
  if (!timeParts) {
    return new Date(year, month - 1, day, 0, 0, 0, 0);
  }

  if (timezone) {
    const dt = DateTime.fromObject(
      {
        year,
        month,
        day,
        hour: timeParts.hour,
        minute: timeParts.minute,
        second: 0,
        millisecond: 0
      },
      { zone: resolveEffectiveTimezone(timezone) }
    );
    if (dt.isValid) {
      return dt.toJSDate();
    }
  }

  return new Date(year, month - 1, day, timeParts.hour, timeParts.minute, 0, 0);
}

function buildRRuleForEvent(
  event: Extract<OFCEvent, { type: 'recurring' | 'rrule' }>
): RRule | null {
  try {
    let dtstart: Date;
    if (event.type === 'rrule') {
      const startIso = event.startDate.split('T')[0];
      dtstart =
        buildLocalDateFromIso(startIso, event.allDay ? undefined : event.startTime) ??
        new Date(event.startDate);
      const parsed = rrulestr(event.rrule);
      return new RRule({ ...parsed.origOptions, dtstart });
    }

    dtstart =
      buildLocalDateFromIso(
        event.startRecur || '1970-01-01',
        event.allDay ? undefined : event.startTime
      ) ?? new Date(1970, 0, 1);

    const ruleOptions: Partial<import('rrule').Options> = { dtstart };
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
    } else if (event.daysOfWeek && event.daysOfWeek.length > 0) {
      ruleOptions.freq = RRule.WEEKLY;
      ruleOptions.byweekday = event.daysOfWeek.map(code => weekdays[code]);
    } else if (event.repeatOn) {
      ruleOptions.freq = RRule.MONTHLY;
      const weekdaysList = [RRule.SU, RRule.MO, RRule.TU, RRule.WE, RRule.TH, RRule.FR, RRule.SA];
      ruleOptions.byweekday = [weekdaysList[event.repeatOn.weekday].nth(event.repeatOn.week)];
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
      const until = buildLocalDateFromIso(event.endRecur);
      if (until) {
        until.setHours(23, 59, 59, 999);
        ruleOptions.until = until;
      }
    }

    return new RRule(ruleOptions);
  } catch {
    return null;
  }
}

export function getDayStart(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
}

export function getDayEndExclusive(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 0, 0, 0, 0);
}

export function getWeekBounds(
  anchorDate: Date,
  firstDay: number
): { start: Date; endExclusive: Date; days: Date[] } {
  const normalizedFirstDay = ((firstDay % 7) + 7) % 7;
  const anchor = getDayStart(anchorDate);
  const diff = (anchor.getDay() - normalizedFirstDay + 7) % 7;
  const start = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - diff);
  const days: Date[] = [];
  for (let i = 0; i < 7; i++) {
    days.push(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  }
  const endExclusive = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7);
  return { start, endExclusive, days };
}

/**
 * Expands all stored events (single, multi-day, recurring, rrule) intersecting [rangeStart, rangeEndExclusive).
 */
export function expandStoredEventsInRange(
  storedEvents: StoredCalendarItem[],
  rangeStart: Date,
  rangeEndExclusive: Date,
  settings?: FullCalendarSettings
): SidebarAgendaItem[] {
  const items: SidebarAgendaItem[] = [];
  const activeWorkspace = settings ? getActiveWorkspace(settings) : null;
  const visibleCalendars = activeWorkspace?.visibleCalendars;
  const hasVisibilityFilter = Boolean(visibleCalendars && visibleCalendars.length > 0);
  const displayZone = settings?.displayTimezone || undefined;

  const rangeStartMs = rangeStart.getTime();
  const rangeEndMs = rangeEndExclusive.getTime();

  for (const stored of storedEvents) {
    if (hasVisibilityFilter && !visibleCalendars?.includes(stored.calendarId)) {
      continue;
    }

    const ev = stored.event;
    if (!ev.title || ev.display === 'background' || ev.display === 'none') {
      continue;
    }

    const eventIsTask = isTask(ev);

    if (ev.type === 'single') {
      if (!ev.date) {
        continue;
      }

      if (ev.allDay || !ev.startTime) {
        const start = buildLocalDateFromIso(ev.date);
        const endInclusive = buildLocalDateFromIso(ev.endDate || ev.date);
        if (!start || !endInclusive) {
          continue;
        }
        const endExclusive = new Date(
          endInclusive.getFullYear(),
          endInclusive.getMonth(),
          endInclusive.getDate() + 1,
          0,
          0,
          0,
          0
        );
        if (endExclusive.getTime() <= rangeStartMs || start.getTime() >= rangeEndMs) {
          continue;
        }

        items.push({
          id: stored.id,
          title: ev.title,
          start,
          end: endExclusive,
          allDay: true,
          calendarId: stored.calendarId,
          locationPath: stored.location?.path,
          lineNumber: stored.location?.lineNumber,
          isTask: eventIsTask,
          completed: Boolean(ev.completed),
          sourceEvent: ev
        });
      } else {
        const start = buildLocalDateFromIso(ev.date, ev.startTime, ev.timezone || displayZone);
        if (!start) {
          continue;
        }
        const end = ev.endTime
          ? buildLocalDateFromIso(ev.endDate || ev.date, ev.endTime, ev.timezone || displayZone)
          : new Date(start.getTime() + 60 * 60 * 1000);
        const effectiveEnd = end ?? new Date(start.getTime() + 60 * 60 * 1000);

        if (effectiveEnd.getTime() <= rangeStartMs || start.getTime() >= rangeEndMs) {
          continue;
        }

        items.push({
          id: stored.id,
          title: ev.title,
          start,
          end: effectiveEnd,
          allDay: false,
          calendarId: stored.calendarId,
          locationPath: stored.location?.path,
          lineNumber: stored.location?.lineNumber,
          isTask: eventIsTask,
          completed: Boolean(ev.completed),
          sourceEvent: ev
        });
      }
      continue;
    }

    if (ev.type === 'recurring' || ev.type === 'rrule') {
      const rule = buildRRuleForEvent(ev);
      if (!rule) {
        continue;
      }
      const paddedStart = new Date(rangeStartMs - 24 * 60 * 60 * 1000);
      const paddedEnd = new Date(rangeEndMs + 24 * 60 * 60 * 1000);
      const occurrences = rule.between(paddedStart, paddedEnd, true);

      for (const occDate of occurrences) {
        const baseDt = DateTime.fromJSDate(occDate);
        const isoDate = baseDt.toISODate();
        if (!isoDate || ev.skipDates.includes(isoDate)) {
          continue;
        }

        const start = ev.allDay
          ? buildLocalDateFromIso(isoDate)
          : buildLocalDateFromIso(isoDate, ev.startTime, ev.timezone || displayZone);
        if (!start) {
          continue;
        }

        let end: Date;
        if (ev.allDay) {
          end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1, 0, 0, 0, 0);
        } else if (ev.endTime && ev.startTime) {
          const parsedStart = parseTimeParts(ev.startTime);
          const parsedEnd = parseTimeParts(ev.endTime);
          if (parsedStart && parsedEnd) {
            const startMins = parsedStart.hour * 60 + parsedStart.minute;
            const endMins = parsedEnd.hour * 60 + parsedEnd.minute;
            const durationMins = endMins > startMins ? endMins - startMins : 60;
            end = new Date(start.getTime() + durationMins * 60 * 1000);
          } else {
            end = new Date(start.getTime() + 60 * 60 * 1000);
          }
        } else {
          end = new Date(start.getTime() + 60 * 60 * 1000);
        }

        if (end.getTime() <= rangeStartMs || start.getTime() >= rangeEndMs) {
          continue;
        }

        items.push({
          id: stored.id,
          title: ev.title,
          start,
          end,
          allDay: Boolean(ev.allDay),
          calendarId: stored.calendarId,
          locationPath: stored.location?.path,
          lineNumber: stored.location?.lineNumber,
          isTask: eventIsTask,
          completed: false,
          sourceEvent: ev
        });
      }
    }
  }

  items.sort((a, b) => {
    if (a.allDay && !b.allDay) return -1;
    if (!a.allDay && b.allDay) return 1;
    return a.start.getTime() - b.start.getTime();
  });

  return items;
}
