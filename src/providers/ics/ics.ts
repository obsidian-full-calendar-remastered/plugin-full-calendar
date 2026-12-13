/**
 * @file ics.ts
 * @brief Provides functions for parsing iCalendar (ICS) data into OFCEvents.
 *
 * @description
 * This file serves as the primary data translation layer for the iCalendar
 * format. It uses the `ical.js` library to parse raw ICS text and converts
 * iCalendar components (Vevent) into the plugin's internal `OFCEvent` format.
 * It correctly handles single events, recurring events (RRULE), and
 * recurrence exceptions (EXDATE, RECURRENCE-ID).
 *
 * @license See LICENSE.md
 */

import { DateTime } from 'luxon';
import { rrulestr } from 'rrule';

import ical from 'ical.js';
import { OFCEvent, validateEvent, AlarmSchema, OFCAlarm } from '../../types';
import { injectMeetingUrl } from '../../utils/meetingUrl';
import { ICAL_DISPLAY_PROPERTY, isDisplayValue } from '../utils/displayProperty';

import { parseTimezoneAwareString } from '../../features/timezone/Timezone';
import { recurrenceIdToMasterDate } from '../../utils/eventTimeUtils';
import { yieldToMainThread, yieldIfFrameBudgetExceeded } from '../../utils/async';
import { LoadDebugProfiler } from '../../utils/LoadDebugProfiler';

/**
 * Extracts the time part (HH:mm) from a Luxon DateTime object.
 * We must specify the format string to ensure it's always 24-hour time.
 */
function getLuxonTime(dt: DateTime): string | null {
  return dt.toFormat('HH:mm');
}

// Keep the getLuxonDate function as is:
function getLuxonDate(dt: DateTime): string | null {
  return dt.toISODate();
}

// ====================================================================

function extractEventUrl(iCalEvent: ical.Event): string {
  const urlProp = iCalEvent.component.getFirstProperty('url');
  return urlProp ? String(urlProp.getFirstValue()) : '';
}

function specifiesEnd(iCalEvent: ical.Event) {
  return (
    Boolean(iCalEvent.component.getFirstProperty('dtend')) ||
    Boolean(iCalEvent.component.getFirstProperty('duration'))
  );
}

type ProviderAlarm = OFCAlarm;

function durationToSeconds(value: unknown): number | null {
  if (typeof value === 'string') {
    const match = value.match(
      /^(-?)P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i
    );
    if (!match) return null;
    const sign = match[1] === '-' ? -1 : 1;
    const weeks = Number(match[2] || 0);
    const days = Number(match[3] || 0);
    const hours = Number(match[4] || 0);
    const minutes = Number(match[5] || 0);
    const seconds = Number(match[6] || 0);
    return sign * (weeks * 7 * 86400 + days * 86400 + hours * 3600 + minutes * 60 + seconds);
  }

  if (value && typeof value === 'object') {
    const candidate = value as {
      toSeconds?: () => number;
      isNegative?: boolean;
      weeks?: number;
      days?: number;
      hours?: number;
      minutes?: number;
      seconds?: number;
      icaltype?: string;
    };
    if (typeof candidate.toSeconds === 'function') {
      return candidate.toSeconds();
    }
    const hasDurationUnits =
      typeof candidate.weeks === 'number' ||
      typeof candidate.days === 'number' ||
      typeof candidate.hours === 'number' ||
      typeof candidate.minutes === 'number' ||
      typeof candidate.seconds === 'number';
    if (!hasDurationUnits) {
      return null;
    }
    const seconds =
      (candidate.weeks || 0) * 7 * 86400 +
      (candidate.days || 0) * 86400 +
      (candidate.hours || 0) * 3600 +
      (candidate.minutes || 0) * 60 +
      (candidate.seconds || 0);
    return candidate.isNegative ? -seconds : seconds;
  }

  return null;
}

function extractProviderAlarms(component: ical.Component): ProviderAlarm[] | undefined {
  const alarms = component
    .getAllSubcomponents('valarm')
    .map((alarm): ProviderAlarm | null => {
      const trigger = alarm.getFirstProperty('trigger');
      if (!trigger) return null;

      const seconds = durationToSeconds(trigger.getFirstValue());
      if (seconds === null || seconds > 0) return null;

      const action = String(alarm.getFirstPropertyValue('action') || 'DISPLAY').toUpperCase();
      const candidateAction =
        action === 'DISPLAY' || action === 'AUDIO' || action === 'EMAIL' ? action : null;
      if (!candidateAction) return null;

      const minutesBefore = Math.round(Math.abs(seconds) / 60);
      if (!Number.isFinite(minutesBefore) || minutesBefore < 0) return null;

      const parseResult = AlarmSchema.safeParse({
        minutesBefore,
        action: candidateAction
      });

      if (!parseResult.success) {
        console.warn(
          'Full Calendar ICS Parser: Dropping invalid VALARM reminder:',
          parseResult.error.issues
        );
        return null;
      }

      return parseResult.data;
    })
    .filter((alarm): alarm is ProviderAlarm => alarm !== null);

  return alarms.length > 0 ? alarms : undefined;
}

function extractDisplayMode(component: ical.Component): OFCEvent['display'] | undefined {
  const stored = component.getFirstPropertyValue(ICAL_DISPLAY_PROPERTY);
  return isDisplayValue(stored) ? stored : undefined;
}

function recurrenceIdToString(
  recurrenceId: ical.Time | null,
  recurrenceProp?: ical.Property | null
): string | undefined {
  if (!recurrenceId) return undefined;

  const dt = parseTimezoneAwareString(recurrenceId);
  if (!dt.isValid) return undefined;

  if (recurrenceId.isDate) {
    return dt.toISODate() || undefined;
  }

  const paramTzid =
    (
      recurrenceProp as unknown as { getParameter?: (name: string) => string | undefined } | null
    )?.getParameter?.('tzid') ||
    (
      recurrenceProp as unknown as { getParameter?: (name: string) => string | undefined } | null
    )?.getParameter?.('TZID');
  if (paramTzid) {
    const zoned = DateTime.fromObject(
      {
        year: recurrenceId.year,
        month: recurrenceId.month,
        day: recurrenceId.day,
        hour: recurrenceId.hour,
        minute: recurrenceId.minute,
        second: recurrenceId.second || 0
      },
      { zone: paramTzid }
    );
    if (zoned.isValid) {
      return zoned.toISO({ suppressMilliseconds: true }) || undefined;
    }
  }

  const isExplicitUtc = recurrenceId.zone === ical.Timezone.utcTimezone;
  return isExplicitUtc
    ? dt.toISO({ suppressMilliseconds: true }) || undefined
    : dt.toISO({ includeOffset: false, suppressMilliseconds: true }) || undefined;
}

function isCancelled(component: ical.Component): boolean {
  return String(component.getFirstPropertyValue('status') || '').toUpperCase() === 'CANCELLED';
}

function getCancelledRecurrenceRaw(
  component: ical.Component
): { uid: string; recurrenceId: string } | null {
  if (!isCancelled(component)) return null;
  const recurrenceIdProp = component.getFirstProperty('recurrence-id');
  if (!recurrenceIdProp) return null;
  const recurrenceId = recurrenceIdToString(recurrenceIdProp.getFirstValue(), recurrenceIdProp);
  const uid = String(component.getFirstPropertyValue('uid') || '');
  return uid && recurrenceId ? { uid, recurrenceId } : null;
}

function reconcileParsedIcsComponents(params: {
  baseEvents: Record<string, OFCEvent>;
  recurrenceExceptions: [string, OFCEvent][];
  cancelledRecurrences: { uid: string; recurrenceId: string }[];
  baseTodos: Record<string, OFCEvent>;
  recurrenceExceptionsTodos: OFCEvent[];
  cancelledTodoRecurrences: { uid: string; recurrenceId: string }[];
}): OFCEvent[] {
  const {
    baseEvents,
    recurrenceExceptions,
    cancelledRecurrences,
    baseTodos,
    recurrenceExceptionsTodos,
    cancelledTodoRecurrences
  } = params;

  for (const [uid, event] of recurrenceExceptions) {
    const baseEvent = baseEvents[uid];
    if (!baseEvent) {
      continue;
    }
    if (baseEvent.type !== 'rrule' || event.type !== 'single') {
      console.warn('Recurrence exception was recurring or base event was not recurring', {
        baseEvent,
        recurrenceException: event
      });
      continue;
    }
    const originalDate =
      recurrenceIdToMasterDate(event.recurrenceId, baseEvent.timezone) || event.date;
    if (originalDate && !baseEvent.skipDates.includes(originalDate)) {
      baseEvent.skipDates.push(originalDate);
    }
  }

  for (const { uid, recurrenceId } of cancelledRecurrences) {
    const baseEvent = baseEvents[uid];
    if (baseEvent?.type !== 'rrule') {
      continue;
    }
    const date = recurrenceIdToMasterDate(recurrenceId, baseEvent.timezone);
    if (date && !baseEvent.skipDates.includes(date)) {
      baseEvent.skipDates.push(date);
    }
  }

  for (const todoExc of recurrenceExceptionsTodos) {
    const uid = todoExc.uid || '';
    const baseTodo = baseTodos[uid];
    if (!baseTodo || baseTodo.type !== 'rrule' || todoExc.type !== 'single') {
      continue;
    }
    const originalDate =
      recurrenceIdToMasterDate(todoExc.recurrenceId, baseTodo.timezone) || todoExc.date;
    if (originalDate && !baseTodo.skipDates.includes(originalDate)) {
      baseTodo.skipDates.push(originalDate);
    }
  }

  for (const { uid, recurrenceId } of cancelledTodoRecurrences) {
    const baseTodo = baseTodos[uid];
    if (baseTodo?.type !== 'rrule') {
      continue;
    }
    const date = recurrenceIdToMasterDate(recurrenceId, baseTodo.timezone);
    if (date && !baseTodo.skipDates.includes(date)) {
      baseTodo.skipDates.push(date);
    }
  }

  const allEvents = Object.values(baseEvents).concat(recurrenceExceptions.map(e => e[1]));
  const allTodos = Object.values(baseTodos).concat(recurrenceExceptionsTodos);
  return allEvents
    .concat(allTodos)
    .map(validateEvent)
    .flatMap(e => (e ? [e] : []));
}

// MODIFICATION: Remove settings parameter from icsToOFC
function icsToOFC(input: ical.Event): OFCEvent | null {
  const summary = input.summary || '';
  const uid = input.uid;
  const rruleProp = input.component.getFirstProperty('rrule');
  const rruleVal = rruleProp ? String(rruleProp.getFirstValue()) : null;
  const rruleStr = rruleVal ? String(rruleVal) : '';
  const recurrenceId = recurrenceIdToString(
    input.recurrenceId,
    input.component.getFirstProperty('recurrence-id')
  );

  // Simplified: just use the title directly
  const eventData = { title: summary };

  const conferenceProp = input.component.getFirstProperty('conference');
  const conferenceUrl = conferenceProp ? String(conferenceProp.getFirstValue()) : '';

  const teamsMeetingProp = input.component.getFirstProperty('x-microsoft-skypeteamsmeetingurl');
  const teamsMeetingUrl = teamsMeetingProp ? String(teamsMeetingProp.getFirstValue()) : '';

  const msConfLinkProp = input.component.getFirstProperty('x-microsoft-onlinemeetingconflink');
  const msConfLinkUrl = msConfLinkProp ? String(msConfLinkProp.getFirstValue()) : '';

  const meetingUrl = conferenceUrl || teamsMeetingUrl || msConfLinkUrl || '';

  const initialDescription = String(
    input.component.getFirstProperty('description')?.getFirstValue() || ''
  );
  const initialLocation = String(
    input.component.getFirstProperty('location')?.getFirstValue() || ''
  );

  let description = initialDescription;
  let location = initialLocation;

  if (meetingUrl) {
    const injected = injectMeetingUrl(meetingUrl, location, description);
    location = injected.location;
    description = injected.description;
  }

  // Use extractEventUrl helper or input.component.getFirstProperty('url')
  const url = extractEventUrl(input);
  const alarms = extractProviderAlarms(input.component);
  const display = extractDisplayMode(input.component);

  const startDate = parseTimezoneAwareString(input.startDate);

  // Validate start date - if invalid, skip this event
  if (!startDate.isValid) {
    console.warn(
      `Full Calendar ICS Parser: Skipping event "${summary}" due to invalid start date. Reason: ${startDate.invalidReason}`
    );
    return null;
  }

  const endDate = input.endDate ? parseTimezoneAwareString(input.endDate) : startDate;

  // Validate end date - if invalid, use start date
  const validEndDate = endDate.isValid ? endDate : startDate;
  if (!endDate.isValid && input.endDate) {
    console.warn(
      `Full Calendar ICS Parser: Event "${summary}" has invalid end date, using start date instead.`
    );
  }

  const isAllDay = input.startDate.isDate;

  // The Luxon DateTime object now holds the correct zone from the ICS file.
  // Coalesce null to undefined to match the schema.
  const dtstartProperty = input.component.getFirstProperty('dtstart');

  const hasTzid = Boolean(
    (
      dtstartProperty as unknown as {
        getParameter(name: string): string | null;
      } | null
    )?.getParameter('tzid')
  );

  const isUtc =
    input.startDate.timezone === 'Z' ||
    input.startDate.zone === ical.Timezone.utcTimezone ||
    input.startDate.zone?.tzid === 'UTC';

  const isFloating = !isAllDay && !hasTzid && !isUtc;

  const timezone = isAllDay || isFloating ? undefined : startDate.zoneName || undefined;

  if (input.isRecurring()) {
    const rrule = rrulestr(rruleStr);
    const exdates = input.component
      .getAllProperties('exdate')
      .flatMap(exdateProp => exdateProp.getValues<ical.Time>())
      .map(exdate => {
        const exdateLuxon = parseTimezoneAwareString(exdate);
        if (!exdateLuxon.isValid) {
          console.warn(`Full Calendar ICS Parser: Skipping invalid EXDATE for event "${summary}"`);
          return null;
        }
        return exdateLuxon.toISODate();
      })
      .filter((d): d is string => d !== null);

    const startDateISO = getLuxonDate(startDate);
    let endDateISO: string | null = null;
    if (specifiesEnd(input)) {
      if (isAllDay) {
        // For all-day events, RFC 5545 DTEND is exclusive. Make it inclusive by subtracting one day.
        endDateISO = getLuxonDate(validEndDate.minus({ days: 1 }));
      } else {
        endDateISO = getLuxonDate(validEndDate);
      }
    }

    // Ensure we have valid ISO dates
    if (!startDateISO) {
      console.warn(
        `Full Calendar ICS Parser: Could not convert start date to ISO for event "${summary}"`
      );
      return null;
    }
    const recurringTiming = (() => {
      if (isAllDay) {
        return { allDay: true } as const;
      }
      const startTime = getLuxonTime(startDate);
      const endTime = getLuxonTime(endDate);
      if (!startTime || !endTime) {
        return null;
      }
      return { allDay: false, startTime, endTime } as const;
    })();
    if (!recurringTiming) {
      console.warn(`Full Calendar ICS Parser: Missing start or end time for event "${summary}"`);
      return null;
    }

    return {
      type: 'rrule',
      uid,
      ...(recurrenceId ? { recurrenceId } : {}),
      title: eventData.title,
      id: `ics::${uid}::${startDateISO}::recurring`,
      rrule: rrule.toString(),
      skipDates: exdates,
      startDate: startDateISO,
      endDate: endDateISO && endDateISO > startDateISO ? endDateISO : null,
      timezone,
      ...recurringTiming,
      description,
      location: location || undefined,
      ...(alarms ? { alarms } : {}),
      ...(display ? { display } : {}),
      url:
        url ||
        (location && typeof location === 'string' && location.startsWith('http')
          ? location
          : undefined)
    };
  }
  const date = getLuxonDate(startDate);

  // Ensure we have a valid date
  if (!date) {
    console.warn(
      `Full Calendar ICS Parser: Could not convert start date to ISO for event "${summary}"`
    );
    return null;
  }

  let finalEndDate: string | null | undefined = null;
  if (specifiesEnd(input)) {
    if (isAllDay) {
      // For all-day events, ICS end date is exclusive. Make it inclusive by subtracting one day.
      const inclusiveEndDate = validEndDate.minus({ days: 1 });
      finalEndDate = getLuxonDate(inclusiveEndDate);
    } else {
      finalEndDate = getLuxonDate(validEndDate);
    }
  }

  const singleTiming = (() => {
    if (isAllDay) {
      return { allDay: true } as const;
    }
    const startTime = getLuxonTime(startDate);
    const endTime = getLuxonTime(endDate);
    if (!startTime || !endTime) {
      return null;
    }
    return { allDay: false, startTime, endTime } as const;
  })();
  if (!singleTiming) {
    console.warn(`Full Calendar ICS Parser: Missing start or end time for event "${summary}"`);
    return null;
  }

  return {
    type: 'single',
    uid,
    ...(recurrenceId ? { recurrenceId } : {}),
    title: eventData.title,
    date: date,
    endDate: finalEndDate && finalEndDate > date ? finalEndDate : null,
    timezone,
    ...singleTiming,
    description,
    location: location || undefined,
    ...(alarms ? { alarms } : {}),
    ...(display ? { display } : {}),
    url:
      url ||
      (location && typeof location === 'string' && location.startsWith('http')
        ? location
        : undefined)
  };
}

function todoToOFC(todo: ical.Component): OFCEvent | null {
  const summary = String(todo.getFirstPropertyValue('summary') || '');
  const uid = String(todo.getFirstPropertyValue('uid') || '');

  const dtstartProp = todo.getFirstProperty('dtstart');
  const dtstart: ical.Time | null = dtstartProp ? dtstartProp.getFirstValue() : null;

  const dueProp = todo.getFirstProperty('due');
  const due: ical.Time | null = dueProp ? dueProp.getFirstValue() : null;

  const dtstartDate = dtstart ? parseTimezoneAwareString(dtstart) : null;
  const dueDate = due ? parseTimezoneAwareString(due) : null;
  const hasValidDtstart = !!dtstartDate?.isValid;
  const hasValidDue = !!dueDate?.isValid;

  // VTODO CREATED/DTSTAMP describe metadata, not scheduling. Without DTSTART or
  // DUE, the task has no calendar placement and should not render as an event.
  const baseTime: ical.Time | null = hasValidDtstart ? dtstart : hasValidDue ? due : null;
  const startDate: DateTime | null = hasValidDtstart ? dtstartDate : hasValidDue ? dueDate : null;

  if (!baseTime || !startDate) {
    return null;
  }

  const isAllDay = baseTime ? baseTime.isDate : true;
  const timezone = isAllDay ? undefined : startDate.zoneName || undefined;

  const conferenceProp = todo.getFirstProperty('conference');
  const conferenceUrl = conferenceProp ? String(conferenceProp.getFirstValue()) : '';

  const teamsMeetingProp = todo.getFirstProperty('x-microsoft-skypeteamsmeetingurl');
  const teamsMeetingUrl = teamsMeetingProp ? String(teamsMeetingProp.getFirstValue()) : '';

  const msConfLinkProp = todo.getFirstProperty('x-microsoft-onlinemeetingconflink');
  const msConfLinkUrl = msConfLinkProp ? String(msConfLinkProp.getFirstValue()) : '';

  const meetingUrl = conferenceUrl || teamsMeetingUrl || msConfLinkUrl || '';

  const initialDescription = String(todo.getFirstPropertyValue('description') || '');
  const initialLocation = String(todo.getFirstPropertyValue('location') || '');

  let description = initialDescription;
  let location = initialLocation;

  if (meetingUrl) {
    const injected = injectMeetingUrl(meetingUrl, location, description);
    location = injected.location;
    description = injected.description;
  }

  const url = String(todo.getFirstPropertyValue('url') || '');
  const alarms = extractProviderAlarms(todo);
  const recurrenceIdProp = todo.getFirstProperty('recurrence-id');
  const recurrenceId = recurrenceIdProp
    ? recurrenceIdToString(recurrenceIdProp.getFirstValue())
    : undefined;

  // Handle completed status
  const status = todo.getFirstPropertyValue('status');
  const completedProp = todo.getFirstProperty('completed');
  let completedValue: string | false = false;

  if (completedProp) {
    const completedTime: ical.Time = completedProp.getFirstValue();
    const completedLuxon = parseTimezoneAwareString(completedTime);
    if (completedLuxon.isValid) {
      completedValue = completedLuxon.toISO() || completedLuxon.toISODate() || '';
    } else {
      completedValue = (completedTime as unknown as { toString(): string }).toString();
    }
  } else if (status === 'COMPLETED') {
    completedValue = DateTime.now().toISO() || '';
  }

  // Check if recurring
  const rruleProp = todo.getFirstProperty('rrule');
  const rruleVal = rruleProp ? String(rruleProp.getFirstValue()) : null;
  const rruleStr = rruleVal ? String(rruleVal) : '';

  if (rruleStr) {
    const rrule = rrulestr(rruleStr);
    const exdates = todo
      .getAllProperties('exdate')
      .flatMap(exdateProp => exdateProp.getValues<ical.Time>())
      .map(exdate => {
        const exdateLuxon = parseTimezoneAwareString(exdate);
        if (!exdateLuxon.isValid) {
          console.warn(`Full Calendar ICS Parser: Skipping invalid EXDATE for task "${summary}"`);
          return null;
        }
        return exdateLuxon.toISODate();
      })
      .filter((d): d is string => d !== null);

    const startDateISO = getLuxonDate(startDate);
    let endDateISO: string | null = null;
    if (due) {
      const dueLuxon = parseTimezoneAwareString(due);
      if (dueLuxon.isValid) {
        endDateISO = getLuxonDate(dueLuxon);
      }
    }

    if (!startDateISO) {
      console.warn(
        `Full Calendar ICS Parser: Could not convert start date to ISO for task "${summary}"`
      );
      return null;
    }

    const recurringTiming = (() => {
      if (!startDate) {
        return null;
      }
      if (isAllDay) {
        return { allDay: true } as const;
      }
      const startTime = getLuxonTime(startDate);
      let endTime = startTime;
      if (due) {
        const dueLuxon = parseTimezoneAwareString(due);
        if (dueLuxon.isValid) {
          endTime = getLuxonTime(dueLuxon);
        }
      }
      if (!startTime || !endTime) {
        return null;
      }
      return { allDay: false, startTime, endTime } as const;
    })();

    if (!recurringTiming) {
      console.warn(`Full Calendar ICS Parser: Missing start or end time for task "${summary}"`);
      return null;
    }

    return {
      type: 'rrule',
      uid,
      ...(recurrenceId ? { recurrenceId } : {}),
      title: summary,
      id: `ics::${uid}::${startDateISO}::recurring`,
      rrule: rrule.toString(),
      skipDates: exdates,
      startDate: startDateISO,
      endDate: endDateISO && endDateISO > startDateISO ? endDateISO : null,
      timezone,
      ...recurringTiming,
      isTask: true,
      description,
      location: location || undefined,
      ...(alarms ? { alarms } : {}),
      url:
        url ||
        (location && typeof location === 'string' && location.startsWith('http')
          ? location
          : undefined)
    };
  }

  // Single task
  const date = getLuxonDate(startDate);
  if (!date) {
    console.warn(
      `Full Calendar ICS Parser: Could not convert start date to ISO for task "${summary}"`
    );
    return null;
  }

  let finalEndDate: string | null = null;
  if (due) {
    const dueLuxon = parseTimezoneAwareString(due);
    if (dueLuxon.isValid) {
      finalEndDate = getLuxonDate(dueLuxon);
    }
  }

  const singleTiming = (() => {
    if (!startDate) {
      return null;
    }
    if (isAllDay) {
      return { allDay: true } as const;
    }
    const startTime = getLuxonTime(startDate);
    let endTime = startTime;
    if (due) {
      const dueLuxon = parseTimezoneAwareString(due);
      if (dueLuxon.isValid) {
        endTime = getLuxonTime(dueLuxon);
      }
    }
    if (!startTime || !endTime) {
      return null;
    }
    return { allDay: false, startTime, endTime } as const;
  })();

  if (!singleTiming) {
    console.warn(`Full Calendar ICS Parser: Missing start or end time for task "${summary}"`);
    return null;
  }

  return {
    type: 'single',
    uid,
    ...(recurrenceId ? { recurrenceId } : {}),
    title: summary,
    date: date,
    endDate: finalEndDate && finalEndDate > date ? finalEndDate : null,
    timezone,
    ...singleTiming,
    completed: completedValue,
    description,
    location: location || undefined,
    ...(alarms ? { alarms } : {}),
    url:
      url ||
      (location && typeof location === 'string' && location.startsWith('http')
        ? location
        : undefined)
  };
}

/**
 * Pre-processes ICS text to normalize date formats.
 * Converts YYYYMMDD and YYYYMMDDTHHMMSSZ formats to ensure proper parsing.
 */
function preprocessICSText(text: string): string {
  let correctedText = text;

  // Handle DTSTART:YYYYMMDD (date only, missing VALUE=DATE)
  correctedText = correctedText.replace(/DTSTART:(\d{8})(\r?\n|$)/gm, 'DTSTART;VALUE=DATE:$1$2');

  // Handle DTEND:YYYYMMDD (date only, missing VALUE=DATE)
  correctedText = correctedText.replace(/DTEND:(\d{8})(\r?\n|$)/gm, 'DTEND;VALUE=DATE:$1$2');

  // Handle EXDATE:YYYYMMDD (date only, missing VALUE=DATE)
  correctedText = correctedText.replace(/EXDATE[^:]*:(\d{8})(\r?\n|$)/gm, (match, date) => {
    // Preserve any parameters before the colon
    const prefix = match.substring(0, match.indexOf(':'));
    return `${prefix};VALUE=DATE:${date}${match.endsWith('\r\n') ? '\r\n' : match.endsWith('\n') ? '\n' : ''}`;
  });

  // Handle RECURRENCE-ID:YYYYMMDD (date only, missing VALUE=DATE)
  correctedText = correctedText.replace(/RECURRENCE-ID[^:]*:(\d{8})(\r?\n|$)/gm, (match, date) => {
    const prefix = match.substring(0, match.indexOf(':'));
    return `${prefix};VALUE=DATE:${date}${match.endsWith('\r\n') ? '\r\n' : match.endsWith('\n') ? '\n' : ''}`;
  });

  // Note: YYYYMMDDTHHMMSSZ format should be handled correctly by ical.js,
  // but we ensure it's properly formatted if needed

  return correctedText;
}

// MODIFICATION: Remove settings parameter from getEventsFromICS
export function getEventsFromICS(text: string): OFCEvent[] {
  if (!text.trim()) {
    throw new Error('ICS content is empty.');
  }

  // Parsing robustness: strictly require VCALENDAR to avoid opaque parser failures.
  if (!text.includes('BEGIN:VCALENDAR')) {
    throw new Error('ICS content is missing BEGIN:VCALENDAR header.');
  }

  // Pre-process the text to normalize date formats
  // This ensures VALUE=DATE:YYYYMMDD and YYYYMMDDTHHMMSSZ formats are properly handled
  const correctedText = preprocessICSText(text);

  let jCalData: ReturnType<typeof ical.parse>;
  try {
    jCalData = ical.parse(correctedText); // Use the corrected text
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to parse ICS content: ${message}`, { cause: error });
  }
  const component = new ical.Component(jCalData);
  const vevents = component.getAllSubcomponents('vevent');
  const cancelledRecurrences = vevents
    .map(getCancelledRecurrenceRaw)
    .filter((entry): entry is { uid: string; recurrenceId: string } => entry !== null);

  const events: ical.Event[] = vevents
    .map(vevent => new ical.Event(vevent))
    .filter(evt => {
      try {
        evt.startDate.toJSDate();
        evt.endDate.toJSDate();
        return true;
      } catch {
        return false;
      }
    });

  const baseEvents = Object.fromEntries(
    events
      .filter(e => e.recurrenceId === null && !isCancelled(e.component))
      .map(e => [e.uid, icsToOFC(e)])
      .filter(([_uid, event]) => event !== null) as [string, OFCEvent][]
  );

  const recurrenceExceptions = events
    .filter(e => e.recurrenceId !== null && !isCancelled(e.component))
    .map((e): [string, OFCEvent | null] => [e.uid, icsToOFC(e)])
    .filter(([_uid, event]) => event !== null) as [string, OFCEvent][];

  const vtodos = component.getAllSubcomponents('vtodo');
  const cancelledTodoRecurrences = vtodos
    .map(getCancelledRecurrenceRaw)
    .filter((entry): entry is { uid: string; recurrenceId: string } => entry !== null);

  const baseTodos = Object.fromEntries(
    vtodos
      .filter(todo => !todo.getFirstProperty('recurrence-id') && !isCancelled(todo))
      .map(todo => {
        try {
          const parsed = todoToOFC(todo);
          return parsed ? [parsed.uid || '', parsed] : null;
        } catch {
          return null;
        }
      })
      .filter((pair): pair is [string, OFCEvent] => pair !== null)
  );

  const recurrenceExceptionsTodos = vtodos
    .filter(todo => !!todo.getFirstProperty('recurrence-id') && !isCancelled(todo))
    .map(todo => {
      try {
        return todoToOFC(todo);
      } catch {
        return null;
      }
    })
    .filter((e): e is OFCEvent => e !== null);

  return reconcileParsedIcsComponents({
    baseEvents,
    recurrenceExceptions,
    cancelledRecurrences,
    baseTodos,
    recurrenceExceptionsTodos,
    cancelledTodoRecurrences
  });
}

/**
 * Non-blocking, async variant of getEventsFromICS.
 * Yields to main thread during parsing if the ICS payload contains a large number of components,
 * and records any freeze duration in the LoadDebugProfiler.
 */
export async function getEventsFromICSAsync(text: string): Promise<OFCEvent[]> {
  return LoadDebugProfiler.withContext('ICS Payload Parsing & Recurrence Expansion', async () => {
    const startTime = performance.now();
    if (!text.trim() || !text.includes('BEGIN:VCALENDAR')) {
      return getEventsFromICS(text);
    }

    const correctedText = preprocessICSText(text);
    let jCalData: ReturnType<typeof ical.parse>;
    try {
      jCalData = ical.parse(correctedText);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to parse ICS content: ${message}`, { cause: error });
    }

    const component = new ical.Component(jCalData);
    const vevents = component.getAllSubcomponents('vevent');
    const cancelledRecurrences = vevents
      .map(getCancelledRecurrenceRaw)
      .filter((entry): entry is { uid: string; recurrenceId: string } => entry !== null);
    const validEvents: ical.Event[] = [];
    let frameStart = performance.now();

    for (let i = 0; i < vevents.length; i++) {
      const vevent = vevents[i];
      try {
        const evt = new ical.Event(vevent);
        evt.startDate.toJSDate();
        evt.endDate.toJSDate();
        validEvents.push(evt);
      } catch {
        // Skip invalid event
      }
      frameStart = await yieldIfFrameBudgetExceeded(frameStart, 6);
    }

    const baseEvents: Record<string, OFCEvent> = {};
    const recurrenceExceptions: [string, OFCEvent][] = [];

    for (let i = 0; i < validEvents.length; i++) {
      const e = validEvents[i];
      if (!isCancelled(e.component)) {
        const parsed = icsToOFC(e);
        if (parsed) {
          if (e.recurrenceId === null) {
            baseEvents[e.uid] = parsed;
          } else {
            recurrenceExceptions.push([e.uid, parsed]);
          }
        }
      }
      frameStart = await yieldIfFrameBudgetExceeded(frameStart, 6);
    }

    const vtodos = component.getAllSubcomponents('vtodo');
    const cancelledTodoRecurrences = vtodos
      .map(getCancelledRecurrenceRaw)
      .filter((entry): entry is { uid: string; recurrenceId: string } => entry !== null);
    const baseTodos: Record<string, OFCEvent> = {};
    const recurrenceExceptionsTodos: OFCEvent[] = [];

    for (let i = 0; i < vtodos.length; i++) {
      const todo = vtodos[i];
      if (!isCancelled(todo)) {
        try {
          const parsed = todoToOFC(todo);
          if (parsed) {
            if (todo.getFirstProperty('recurrence-id')) {
              recurrenceExceptionsTodos.push(parsed);
            } else {
              baseTodos[parsed.uid || ''] = parsed;
            }
          }
        } catch {
          // Skip invalid todo
        }
      }
      frameStart = await yieldIfFrameBudgetExceeded(frameStart, 6);
    }

    const result = reconcileParsedIcsComponents({
      baseEvents,
      recurrenceExceptions,
      cancelledRecurrences,
      baseTodos,
      recurrenceExceptionsTodos,
      cancelledTodoRecurrences
    });

    const durationMs = performance.now() - startTime;
    if (durationMs >= 50) {
      LoadDebugProfiler.recordFreeze(
        `ICS Parsing (${result.length} events)`,
        durationMs,
        `Payload size: ${(text.length / 1024).toFixed(1)} KB`
      );
    }

    await yieldToMainThread();
    return result;
  });
}
