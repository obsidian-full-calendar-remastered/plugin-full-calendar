import { DateTime } from 'luxon';
import { RRule, Weekday, rrulestr } from 'rrule';
import { OFCEvent, AlarmSchema } from '../../../types';
import { constructTitle } from '../../../features/category/categoryParser';
import { injectMeetingUrl } from '../../../utils/meetingUrl';
import { resolveEffectiveTimezone } from '../../../features/timezone/Timezone';
import {
  computeDefaultTimedEnd,
  isEndBeforeStart,
  normalizeTimeString,
  shiftEndDatePreservingSpan
} from '../../../utils/eventTimeUtils';
import { classifyTimezone } from '../../../utils/timezoneUtils';
import { extractPrimaryRRuleLine } from '../../../core/time/ICalLineScanner';

export interface OutlookEventLike {
  id?: string;
  subject?: string;
  isAllDay?: boolean;
  type?: 'singleInstance' | 'occurrence' | 'exception' | 'seriesMaster';
  seriesMasterId?: string;
  originalStart?: string;
  recurrence?: {
    pattern?: {
      type?:
        | 'daily'
        | 'weekly'
        | 'absoluteMonthly'
        | 'relativeMonthly'
        | 'absoluteYearly'
        | 'relativeYearly';
      interval?: number;
      daysOfWeek?: string[];
      dayOfMonth?: number;
      index?: 'first' | 'second' | 'third' | 'fourth' | 'last';
      month?: number;
    };
    range?: {
      type?: 'endDate' | 'noEnd' | 'numbered';
      startDate?: string;
      endDate?: string;
      numberOfOccurrences?: number;
      recurrenceTimeZone?: string;
    };
  };
  start?: {
    dateTime?: string;
    timeZone?: string;
  } | null;
  end?: {
    dateTime?: string;
    timeZone?: string;
  } | null;
  isReminderOn?: boolean;
  reminderMinutesBeforeStart?: number;
  location?: {
    displayName?: string;
  } | null;
  body?: {
    content?: string;
    contentType?: 'html' | 'text';
  } | null;
  bodyPreview?: string;
  isOnlineMeeting?: boolean;
  onlineMeetingUrl?: string;
  onlineMeeting?: {
    joinUrl?: string;
  } | null;
}

const OUTLOOK_DAY_TO_CHAR: Record<string, 'U' | 'M' | 'T' | 'W' | 'R' | 'F' | 'S'> = {
  sunday: 'U',
  monday: 'M',
  tuesday: 'T',
  wednesday: 'W',
  thursday: 'R',
  friday: 'F',
  saturday: 'S'
};

const CHAR_TO_OUTLOOK_DAY: Record<'U' | 'M' | 'T' | 'W' | 'R' | 'F' | 'S', string> = {
  U: 'sunday',
  M: 'monday',
  T: 'tuesday',
  W: 'wednesday',
  R: 'thursday',
  F: 'friday',
  S: 'saturday'
};

const OUTLOOK_INDEX_TO_WEEK: Record<string, -1 | 1 | 2 | 3 | 4> = {
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  last: -1
};

const WEEK_TO_OUTLOOK_INDEX: Record<-1 | 1 | 2 | 3 | 4, string> = {
  1: 'first',
  2: 'second',
  3: 'third',
  4: 'fourth',
  [-1]: 'last'
};

function extractOutlookAlarm(event: OutlookEventLike): OFCEvent['alarms'] {
  if (event.isReminderOn && typeof event.reminderMinutesBeforeStart === 'number') {
    const parsed = AlarmSchema.safeParse({
      minutesBefore: event.reminderMinutesBeforeStart,
      action: 'DISPLAY'
    });
    if (parsed.success) {
      return [parsed.data];
    }
  }
  return undefined;
}

function buildRecurringFromOutlookMaster(
  event: OutlookEventLike,
  base: Record<string, unknown>
): OFCEvent {
  const pattern = event.recurrence?.pattern;
  const range = event.recurrence?.range;
  const recurringBase: Record<string, unknown> = {
    type: 'recurring',
    uid: event.id,
    title: event.subject,
    repeatInterval: pattern?.interval,
    endRecur: range?.type === 'endDate' ? range?.endDate : undefined,
    isTask: false,
    skipDates: [],
    ...base
  };

  const outlookAlarms = extractOutlookAlarm(event);
  if (outlookAlarms) {
    recurringBase.alarms = outlookAlarms;
  }

  switch (pattern?.type) {
    case 'weekly': {
      const days = (pattern.daysOfWeek || [])
        .map(day => OUTLOOK_DAY_TO_CHAR[day.toLowerCase()])
        .filter((day): day is 'U' | 'M' | 'T' | 'W' | 'R' | 'F' | 'S' => !!day);
      if (days.length > 0) {
        recurringBase.daysOfWeek = days;
      }
      break;
    }
    case 'absoluteMonthly':
      recurringBase.dayOfMonth = pattern.dayOfMonth;
      break;
    case 'relativeMonthly': {
      const week = pattern.index ? OUTLOOK_INDEX_TO_WEEK[pattern.index] : undefined;
      const day = (pattern.daysOfWeek || [])[0]?.toLowerCase();
      const weekdayChar = day ? OUTLOOK_DAY_TO_CHAR[day] : undefined;
      if (week && weekdayChar) {
        recurringBase.repeatOn = {
          week,
          weekday: ['U', 'M', 'T', 'W', 'R', 'F', 'S'].indexOf(weekdayChar)
        };
      }
      break;
    }
    case 'absoluteYearly':
      recurringBase.dayOfMonth = pattern.dayOfMonth;
      recurringBase.month = pattern.month;
      break;
    case 'relativeYearly': {
      const week = pattern.index ? OUTLOOK_INDEX_TO_WEEK[pattern.index] : undefined;
      const day = (pattern.daysOfWeek || [])[0]?.toLowerCase();
      const weekdayChar = day ? OUTLOOK_DAY_TO_CHAR[day] : undefined;
      if (week && weekdayChar) {
        recurringBase.repeatOn = {
          week,
          weekday: ['U', 'M', 'T', 'W', 'R', 'F', 'S'].indexOf(weekdayChar)
        };
      }
      recurringBase.month = pattern.month;
      break;
    }
    case 'daily':
    default:
      recurringBase.fcrDaily = true;
      break;
  }

  return recurringBase as OFCEvent;
}

export function fromOutlookEvent(event: OutlookEventLike): OFCEvent | null {
  if (!event.id || !event.subject || !event.start || !event.end) {
    return null;
  }

  let location = event.location?.displayName || '';
  let description =
    event.body?.contentType?.toLowerCase() === 'text' && event.body.content
      ? event.body.content
      : event.bodyPreview || event.body?.content || '';
  const meetingUrl = event.onlineMeetingUrl || event.onlineMeeting?.joinUrl || '';
  if (meetingUrl) {
    const injected = injectMeetingUrl(meetingUrl, location, description);
    location = injected.location;
    description = injected.description;
  }

  const locationVal = location || undefined;
  const descriptionVal = description || undefined;

  const recurringEventId = event.seriesMasterId ?? undefined;

  if (event.isAllDay) {
    const allDayStart = event.start.dateTime
      ? DateTime.fromISO(event.start.dateTime, { zone: 'utc' })
      : null;
    const allDayEnd = event.end.dateTime
      ? DateTime.fromISO(event.end.dateTime, { zone: 'utc' })
      : null;
    if (!allDayStart || !allDayEnd || !allDayStart.isValid || !allDayEnd.isValid) {
      return null;
    }
    const startIso = allDayStart.toISODate() || '';
    const inclusiveEnd = allDayEnd.minus({ days: 1 }).toISODate();
    const normalizedEndDate = inclusiveEnd && inclusiveEnd > startIso ? inclusiveEnd : null;

    if (event.type === 'seriesMaster' && event.recurrence?.pattern) {
      const resolvedStartRecur = event.recurrence.range?.startDate || startIso || undefined;
      const shiftedSeriesEndDate =
        resolvedStartRecur && normalizedEndDate
          ? (() => {
              const shifted = shiftEndDatePreservingSpan(
                startIso,
                normalizedEndDate,
                resolvedStartRecur
              );
              return shifted && shifted > resolvedStartRecur ? shifted : null;
            })()
          : null;
      return buildRecurringFromOutlookMaster(event, {
        allDay: true,
        startRecur: resolvedStartRecur,
        endDate: shiftedSeriesEndDate,
        location: locationVal,
        description: descriptionVal
      });
    }

    return {
      type: 'single',
      uid: event.id,
      recurringEventId,
      title: event.subject,
      allDay: true,
      date: startIso,
      endDate: normalizedEndDate,
      location: locationVal,
      description: descriptionVal,
      ...(extractOutlookAlarm(event) ? { alarms: extractOutlookAlarm(event) } : {})
    };
  }

  const rawTimezone = event.start.timeZone;
  const sourceZone = resolveEffectiveTimezone(rawTimezone);
  const start = event.start.dateTime
    ? DateTime.fromISO(event.start.dateTime, { zone: sourceZone })
    : null;
  const end = event.end.dateTime
    ? DateTime.fromISO(event.end.dateTime, { zone: sourceZone })
    : null;

  if (!start || !end || !start.isValid || !end.isValid) {
    return null;
  }

  // If Outlook returned UTC (default Graph API behavior or event stored in UTC),
  // convert to effective display timezone so local time is stored in cache
  // and displayed in event dialogs.
  const displayZone = resolveEffectiveTimezone();
  const targetZone = sourceZone === 'UTC' && displayZone !== 'UTC' ? displayZone : sourceZone;
  const zonedStart = start.setZone(targetZone);
  const zonedEnd = end.setZone(targetZone);
  const zonedStartIso = zonedStart.toISODate() || '';
  const zonedEndIso = zonedEnd.toISODate();
  const timedEndDate = zonedEndIso && zonedEndIso > zonedStartIso ? zonedEndIso : null;

  if (event.type === 'seriesMaster' && event.recurrence?.pattern) {
    const resolvedStartRecur = event.recurrence.range?.startDate || zonedStartIso || undefined;
    const shiftedSeriesEndDate =
      resolvedStartRecur && timedEndDate
        ? (() => {
            const shifted = shiftEndDatePreservingSpan(
              zonedStartIso,
              timedEndDate,
              resolvedStartRecur
            );
            return shifted && shifted > resolvedStartRecur ? shifted : null;
          })()
        : null;
    return buildRecurringFromOutlookMaster(event, {
      allDay: false,
      startRecur: resolvedStartRecur,
      endDate: shiftedSeriesEndDate,
      location: locationVal,
      description: descriptionVal,
      startTime: zonedStart.toFormat('HH:mm'),
      endTime: zonedEnd.toFormat('HH:mm'),
      timezone: targetZone
    });
  }

  return {
    type: 'single',
    uid: event.id,
    recurringEventId,
    title: event.subject,
    allDay: false,
    date: zonedStart.toISODate() || '',
    startTime: zonedStart.toFormat('HH:mm'),
    endDate: timedEndDate,
    endTime: zonedEnd.toFormat('HH:mm'),
    timezone: targetZone,
    location: locationVal,
    description: descriptionVal,
    ...(extractOutlookAlarm(event) ? { alarms: extractOutlookAlarm(event) } : {})
  };
}

export function toOutlookEvent(event: OFCEvent): object {
  const payload: Record<string, unknown> = {
    subject: constructTitle(event.category, event.subCategory, event.title)
  };

  if (event.location) {
    payload.location = {
      displayName: event.location
    };
  }

  if (event.description) {
    payload.body = {
      contentType: 'text',
      content: event.description
    };
  }

  if (event.alarms && event.alarms.length > 0) {
    payload.isReminderOn = true;
    payload.reminderMinutesBeforeStart = event.alarms[0].minutesBefore;
  } else {
    payload.isReminderOn = false;
  }

  if (event.allDay) {
    const allDayStartDate =
      event.type === 'single'
        ? event.date
        : event.type === 'recurring'
          ? event.startRecur
          : event.startDate;
    if (!allDayStartDate) {
      throw new Error('All-day Outlook event is missing a valid start date.');
    }

    const endDate = DateTime.fromISO(event.endDate || allDayStartDate, { zone: 'utc' })
      .plus({ days: 1 })
      .toISODate();
    if (!endDate) {
      throw new Error('All-day Outlook event has an invalid end date.');
    }
    payload.isAllDay = true;
    payload.start = {
      dateTime: `${allDayStartDate}T00:00:00`,
      timeZone: 'UTC'
    };
    payload.end = {
      dateTime: `${endDate}T00:00:00`,
      timeZone: 'UTC'
    };

    if (event.type === 'recurring') {
      payload.recurrence = buildOutlookRecurrence(event);
    } else if (event.type === 'rrule') {
      payload.recurrence = buildOutlookRecurrenceFromRRule(event, allDayStartDate);
    }

    return payload;
  }

  const timezone = resolveEffectiveTimezone(event.timezone);
  let startDate: string | undefined;
  let endDate: string | undefined;

  if (event.type === 'single') {
    startDate = event.date;
    endDate = event.endDate || event.date;
  } else if (event.type === 'rrule') {
    startDate = event.startDate;
    endDate = event.endDate || event.startDate;
  } else if (event.type === 'recurring') {
    startDate = event.startRecur;
    endDate = event.endDate || event.startRecur;
  }

  if (!startDate || !event.startTime) {
    throw new Error('Timed Outlook event is missing required date/time fields.');
  }

  const normalizedStartTime = normalizeTimeString(event.startTime);
  let normalizedEndTime: string;
  let resolvedEndDate = endDate || startDate;

  if (event.endTime && event.endTime.trim()) {
    normalizedEndTime = normalizeTimeString(event.endTime);
    if (
      resolvedEndDate === startDate &&
      isEndBeforeStart({
        startDate,
        endDate: resolvedEndDate,
        allDay: false,
        startTime: normalizedStartTime,
        endTime: normalizedEndTime
      })
    ) {
      const nextDay = DateTime.fromISO(startDate, { zone: 'utc' }).plus({ days: 1 }).toISODate();
      if (nextDay) {
        resolvedEndDate = nextDay;
      }
    }
  } else if (resolvedEndDate !== startDate) {
    // Preserve multi-day span consistently with Google/CalDAV when endTime is omitted.
    normalizedEndTime = normalizedStartTime;
  } else {
    const computedEnd = computeDefaultTimedEnd(startDate, normalizedStartTime);
    if (!computedEnd) {
      throw new Error('Timed Outlook event has an invalid start time.');
    }
    normalizedEndTime = computedEnd.endTime;
    if (computedEnd.endDate) {
      resolvedEndDate = computedEnd.endDate;
    }
  }

  const formatOutlookTime = (time: string) =>
    /^\d{2}:\d{2}:\d{2}$/.test(time) ? time : `${time}:00`;

  const classifiedTz = classifyTimezone(timezone);
  if (classifiedTz.kind === 'fixed') {
    // Microsoft Graph API rejects Luxon fixed-offset names like "UTC+2"; convert the
    // exact instants to UTC so Graph accepts the payload without shifting the time.
    const startUtc = DateTime.fromISO(`${startDate}T${formatOutlookTime(normalizedStartTime)}`, {
      zone: classifiedTz.tzid
    }).toUTC();
    const endUtc = DateTime.fromISO(`${resolvedEndDate}T${formatOutlookTime(normalizedEndTime)}`, {
      zone: classifiedTz.tzid
    }).toUTC();
    payload.isAllDay = false;
    payload.start = {
      dateTime: startUtc.toFormat("yyyy-MM-dd'T'HH:mm:ss"),
      timeZone: 'UTC'
    };
    payload.end = {
      dateTime: endUtc.toFormat("yyyy-MM-dd'T'HH:mm:ss"),
      timeZone: 'UTC'
    };
  } else {
    const outZone = classifiedTz.kind === 'iana' ? classifiedTz.tzid : 'UTC';
    payload.isAllDay = false;
    payload.start = {
      dateTime: `${startDate}T${formatOutlookTime(normalizedStartTime)}`,
      timeZone: outZone
    };
    payload.end = {
      dateTime: `${resolvedEndDate}T${formatOutlookTime(normalizedEndTime)}`,
      timeZone: outZone
    };
  }

  if (event.type === 'recurring') {
    payload.recurrence = buildOutlookRecurrence(event);
  } else if (event.type === 'rrule') {
    payload.recurrence = buildOutlookRecurrenceFromRRule(event, startDate);
  }

  return payload;
}

const RRULE_WEEKDAY_TO_OUTLOOK = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday'
] as const;

function buildOutlookRecurrenceFromRRule(
  event: Extract<OFCEvent, { type: 'rrule' }>,
  startDate: string
): object {
  if (!event.rrule || !event.rrule.trim()) {
    throw new Error('Recurring RRULE Outlook event requires a non-empty rrule.');
  }

  const cleanRule = extractPrimaryRRuleLine(event.rrule) ?? event.rrule;
  const parsed = rrulestr(cleanRule);
  if (!('origOptions' in parsed)) {
    throw new Error('Outlook does not support multi-rule recurrence sets.');
  }

  const opts = parsed.origOptions;
  if (
    opts.byhour !== undefined ||
    opts.byminute !== undefined ||
    opts.bysecond !== undefined ||
    opts.byyearday !== undefined ||
    opts.byweekno !== undefined
  ) {
    throw new Error('Outlook does not support sub-daily or ordinal year-day/week RRULE options.');
  }

  const toArray = <T>(val: T | T[] | null | undefined): T[] =>
    val === undefined || val === null ? [] : Array.isArray(val) ? val : [val];

  const bysetpos = toArray(opts.bysetpos);
  const bymonthday = toArray(opts.bymonthday);
  const bymonth = toArray(opts.bymonth);
  if (
    bysetpos.length > 1 ||
    (bysetpos.length === 1 && ![-1, 1, 2, 3, 4].includes(bysetpos[0])) ||
    bymonthday.length > 1 ||
    (bymonthday.length === 1 && bymonthday[0] < 1) ||
    bymonth.length > 1
  ) {
    throw new Error('Outlook does not support multi-position or negative month-day RRULEs.');
  }

  const parsedWeekdays = toArray(opts.byweekday).map(entry => {
    if (typeof entry === 'number') {
      return { weekday: entry, n: undefined as number | undefined };
    }
    const wd = entry as Weekday;
    return { weekday: wd.weekday, n: wd.n };
  });

  const interval = opts.interval || 1;
  const startDt = DateTime.fromISO(startDate, { zone: 'utc' });
  const defaultOutlookDay = startDt.isValid
    ? RRULE_WEEKDAY_TO_OUTLOOK[startDt.weekday - 1]
    : 'monday';

  const resolvePositionalIndex = (): string => {
    const explicitNValues = parsedWeekdays
      .map(d => d.n)
      .filter((n): n is number => n !== undefined);
    if (explicitNValues.length > 0 && explicitNValues.length !== parsedWeekdays.length) {
      throw new Error('Outlook does not support mixing ordinal and non-ordinal BYDAY entries.');
    }
    const uniqueN = Array.from(new Set(explicitNValues));
    if (
      uniqueN.length > 1 ||
      (uniqueN.length === 1 && bysetpos.length === 1 && uniqueN[0] !== bysetpos[0])
    ) {
      throw new Error('Outlook requires a single consistent weekday ordinal in RRULE.');
    }
    const pos = uniqueN[0] ?? bysetpos[0];
    if (pos === undefined || ![-1, 1, 2, 3, 4].includes(pos)) {
      throw new Error(
        'Outlook requires an ordinal week index (1..4 or -1) for weekday monthly/yearly RRULEs.'
      );
    }
    return WEEK_TO_OUTLOOK_INDEX[pos as -1 | 1 | 2 | 3 | 4];
  };

  const firstDayOfWeek =
    typeof opts.wkst === 'number'
      ? RRULE_WEEKDAY_TO_OUTLOOK[opts.wkst]
      : opts.wkst && typeof opts.wkst.weekday === 'number'
        ? RRULE_WEEKDAY_TO_OUTLOOK[opts.wkst.weekday]
        : 'sunday';

  let pattern: Record<string, unknown>;
  switch (opts.freq) {
    case RRule.DAILY: {
      if (bymonth.length > 0 || bymonthday.length > 0 || bysetpos.length > 0) {
        throw new Error('Outlook daily recurrence does not support BYMONTH/BYMONTHDAY/BYSETPOS.');
      }
      if (parsedWeekdays.length > 0) {
        if (interval !== 1 || parsedWeekdays.some(d => d.n !== undefined)) {
          throw new Error('Outlook daily recurrence with BYDAY is only supported for interval 1.');
        }
        pattern = {
          type: 'weekly',
          interval: 1,
          daysOfWeek: parsedWeekdays.map(d => RRULE_WEEKDAY_TO_OUTLOOK[d.weekday]),
          firstDayOfWeek
        };
      } else {
        pattern = { type: 'daily', interval };
      }
      break;
    }
    case RRule.WEEKLY: {
      if (
        parsedWeekdays.some(d => d.n !== undefined) ||
        bysetpos.length > 0 ||
        bymonth.length > 0 ||
        bymonthday.length > 0
      ) {
        throw new Error(
          'Outlook weekly recurrence does not support BYMONTH, BYMONTHDAY, or ordinal weekday positions.'
        );
      }
      const daysOfWeek =
        parsedWeekdays.length > 0
          ? parsedWeekdays.map(d => RRULE_WEEKDAY_TO_OUTLOOK[d.weekday])
          : [defaultOutlookDay];
      pattern = {
        type: 'weekly',
        interval,
        daysOfWeek,
        firstDayOfWeek
      };
      break;
    }
    case RRule.MONTHLY: {
      if (bymonth.length > 0) {
        throw new Error('Outlook monthly recurrence does not support BYMONTH constraints.');
      }
      if (parsedWeekdays.length > 0) {
        if (bymonthday.length > 0) {
          throw new Error('Outlook monthly recurrence cannot combine BYDAY and BYMONTHDAY.');
        }
        pattern = {
          type: 'relativeMonthly',
          interval,
          index: resolvePositionalIndex(),
          daysOfWeek: parsedWeekdays.map(d => RRULE_WEEKDAY_TO_OUTLOOK[d.weekday])
        };
      } else {
        pattern = {
          type: 'absoluteMonthly',
          interval,
          dayOfMonth: bymonthday[0] ?? (startDt.isValid ? startDt.day : 1)
        };
      }
      break;
    }
    case RRule.YEARLY: {
      const month = bymonth[0] ?? (startDt.isValid ? startDt.month : 1);
      if (parsedWeekdays.length > 0) {
        if (bymonthday.length > 0) {
          throw new Error('Outlook yearly recurrence cannot combine BYDAY and BYMONTHDAY.');
        }
        pattern = {
          type: 'relativeYearly',
          interval,
          month,
          index: resolvePositionalIndex(),
          daysOfWeek: parsedWeekdays.map(d => RRULE_WEEKDAY_TO_OUTLOOK[d.weekday])
        };
      } else {
        pattern = {
          type: 'absoluteYearly',
          interval,
          month,
          dayOfMonth: bymonthday[0] ?? (startDt.isValid ? startDt.day : 1)
        };
      }
      break;
    }
    default:
      throw new Error(
        'Outlook supports only daily, weekly, monthly, or yearly recurrence frequencies.'
      );
  }

  const range: Record<string, unknown> = { startDate };
  if (opts.until) {
    const hasExplicitUtcUntil = /(?:^|;)UNTIL=\d{8}T\d{6}Z/i.test(event.rrule);
    const untilDt = DateTime.fromJSDate(opts.until, { zone: 'utc' });
    const endDate = (
      !event.allDay && hasExplicitUtcUntil
        ? untilDt.setZone(resolveEffectiveTimezone(event.timezone))
        : untilDt
    ).toISODate();
    if (!endDate) {
      throw new Error('Invalid UNTIL date in RRULE for Outlook recurrence.');
    }
    range.type = 'endDate';
    range.endDate = endDate;
  } else if (typeof opts.count === 'number' && opts.count > 0) {
    range.type = 'numbered';
    range.numberOfOccurrences = opts.count;
  } else {
    range.type = 'noEnd';
  }

  return { pattern, range };
}

function buildOutlookRecurrence(event: Extract<OFCEvent, { type: 'recurring' }>): object {
  const interval = event.repeatInterval || 1;
  const startDate = event.startRecur;
  if (!startDate) {
    throw new Error('Recurring Outlook event requires startRecur.');
  }

  let pattern: Record<string, unknown>;

  if (event.month && event.repeatOn) {
    const weekday = ['U', 'M', 'T', 'W', 'R', 'F', 'S'][event.repeatOn.weekday] as
      'U' | 'M' | 'T' | 'W' | 'R' | 'F' | 'S';
    pattern = {
      type: 'relativeYearly',
      interval,
      month: event.month,
      index: WEEK_TO_OUTLOOK_INDEX[event.repeatOn.week as -1 | 1 | 2 | 3 | 4],
      daysOfWeek: [CHAR_TO_OUTLOOK_DAY[weekday]]
    };
  } else if (event.month && event.dayOfMonth) {
    pattern = {
      type: 'absoluteYearly',
      interval,
      month: event.month,
      dayOfMonth: event.dayOfMonth
    };
  } else if (event.repeatOn) {
    const weekday = ['U', 'M', 'T', 'W', 'R', 'F', 'S'][event.repeatOn.weekday] as
      'U' | 'M' | 'T' | 'W' | 'R' | 'F' | 'S';
    pattern = {
      type: 'relativeMonthly',
      interval,
      index: WEEK_TO_OUTLOOK_INDEX[event.repeatOn.week as -1 | 1 | 2 | 3 | 4],
      daysOfWeek: [CHAR_TO_OUTLOOK_DAY[weekday]]
    };
  } else if (event.dayOfMonth) {
    pattern = {
      type: 'absoluteMonthly',
      interval,
      dayOfMonth: event.dayOfMonth
    };
  } else if (event.daysOfWeek && event.daysOfWeek.length > 0) {
    pattern = {
      type: 'weekly',
      interval,
      daysOfWeek: event.daysOfWeek.map(day => CHAR_TO_OUTLOOK_DAY[day]),
      firstDayOfWeek: 'sunday'
    };
  } else {
    pattern = {
      type: 'daily',
      interval
    };
  }

  const range: Record<string, unknown> = {
    type: event.endRecur ? 'endDate' : 'noEnd',
    startDate
  };

  if (event.endRecur) {
    range.endDate = event.endRecur;
  }

  return {
    pattern,
    range
  };
}
