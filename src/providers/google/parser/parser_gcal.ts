/**
 * @file parser.ts
 * @brief Handles the transformation of Google Calendar API event data into OFCEvents.
 *
 * @description
 * This module is the data translation layer for Google Calendar. It takes a JSON
 * object from the Google API and maps its fields to the plugin's internal OFCEvent
 * format, handling all-day events, timed events, and recurrence rules.
 *
 * @license See LICENSE.md
 */

import { DateTime } from 'luxon';
import { OFCEvent, AlarmSchema, OFCAlarm, OFCAttendee } from '../../../types';
import { constructTitle } from '../../../features/category/categoryParser';
import { rrulestr } from 'rrule';
import { injectMeetingUrl } from '../../../utils/meetingUrl';
import {
  parseGooglePrivateProperties,
  serializeGooglePrivatePropertiesForCreate
} from './googleExtendedProperties';
import { getRecurringEventRule, normalizeRRuleUntil } from '../../utils/recurrenceRule';
import { normalizeTimeString } from '../../../utils/eventTimeUtils';
import { classifyTimezone } from '../../../utils/timezoneUtils';
import { parseExdateLines } from '../../utils/exdate';
import { extractPrimaryRRuleLine } from '../../../core/time/ICalLineScanner';

/**
 * Transforms a single event object from the Google Calendar API into the OFCEvent format.
 *
 * @param gEvent The raw event object from the Google API.
 * @returns An OFCEvent object, or null if the input is invalid.
 */
// Minimal subset of the Google Calendar API event we actually consume.
// Fields not used are intentionally omitted for simplicity.
export interface GoogleEventLike {
  id?: string;
  status?: string;
  summary?: string;
  recurringEventId?: string;
  originalStartTime?: {
    date?: string;
    dateTime?: string;
    timeZone?: string;
  } | null;
  start?: {
    date?: string;
    dateTime?: string;
    timeZone?: string;
  } | null;
  end?: {
    date?: string;
    dateTime?: string;
    timeZone?: string;
  } | null;
  recurrence?: string[];
  location?: string;
  description?: string;
  colorId?: string;
  eventLabelId?: string;
  hangoutLink?: string;
  reminders?: {
    useDefault?: boolean;
    overrides?: {
      method?: string;
      minutes?: number;
    }[];
  };
  attendees?: {
    self?: boolean;
    responseStatus?: string;
    email?: string;
    displayName?: string;
    organizer?: boolean;
    resource?: boolean;
  }[];
  conferenceData?: {
    entryPoints?: {
      entryPointType?: string;
      uri?: string;
      label?: string;
    }[];
    conferenceSolution?: {
      name?: string;
    };
  };
  extendedProperties?: {
    private?: Record<string, string>;
  };
}

/**
 * Pads `H:mm` -> `HH:mm` and formats a date + time in the target timezone as a valid
 * RFC3339 timestamp for Google Calendar API v3. Falls back to OS local timezone / UTC
 * if `preferredTimeZone` is invalid, and throws rather than returning `dateTime: null`.
 */
export function formatGoogleDateTime(
  date: string,
  time: string,
  preferredTimeZone?: string
): { dateTime: string; timeZone: string } {
  const paddedTime = normalizeTimeString(time);
  const fallbackZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const candidates = [preferredTimeZone, fallbackZone, 'UTC'];

  for (const candidate of candidates) {
    const classified = classifyTimezone(candidate);
    if (classified.kind === 'floating' || classified.kind === 'invalid') {
      continue;
    }

    const parseZone = classified.kind === 'utc' ? 'UTC' : classified.tzid;
    const dt = DateTime.fromISO(`${date}T${paddedTime}`, { zone: parseZone });
    if (!dt.isValid) continue;

    if (classified.kind === 'fixed') {
      // Google Calendar API v3 rejects Luxon fixed-offset names like "UTC+2" in `timeZone`;
      // preserve the exact instant in UTC so it is always accepted.
      const utcIso = dt.toUTC().toISO();
      if (utcIso) {
        return { dateTime: utcIso, timeZone: 'UTC' };
      }
      continue;
    }

    const iso = dt.toISO();
    if (iso) {
      return { dateTime: iso, timeZone: classified.kind === 'utc' ? 'UTC' : classified.tzid };
    }
  }

  throw new Error(`Invalid Google event date/time: "${date}T${time}"`);
}

/**
 * Google Calendar event colorId (1-11) hex palette matching the Google Calendar web/mobile app.
 */
export const GCAL_EVENT_COLORS: Readonly<Record<string, string>> = {
  '1': '#7986cb',
  '2': '#33b679',
  '3': '#8e24aa',
  '4': '#e67c73',
  '5': '#f6bf26',
  '6': '#f4511e',
  '7': '#039be5',
  '8': '#616161',
  '9': '#3f51b5',
  '10': '#0b8043',
  '11': '#d50000'
};

export function isValidHexColor(val: unknown): val is string {
  return typeof val === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(val.trim());
}

/**
 * Resolves a Google Calendar event's per-event color from custom labels first,
 * falling back to the standard 1-11 `colorId` palette.
 */
export function resolveGoogleEventColor(
  gEvent: Pick<GoogleEventLike, 'colorId' | 'eventLabelId'>,
  labelColors?: ReadonlyMap<string, string>
): string | undefined {
  if (gEvent.eventLabelId && labelColors) {
    const labelColor = labelColors.get(gEvent.eventLabelId);
    if (isValidHexColor(labelColor)) {
      return labelColor.trim();
    }
  }
  if (gEvent.colorId !== undefined && gEvent.colorId !== null) {
    const mapped = GCAL_EVENT_COLORS[String(gEvent.colorId)];
    if (mapped) {
      return mapped;
    }
  }
  return undefined;
}

const VALID_ATTENDEE_STATUSES = new Set<NonNullable<OFCAttendee['responseStatus']>>([
  'accepted',
  'declined',
  'tentative',
  'needsAction'
]);

export interface FromGoogleEventOptions {
  useEventColors?: boolean;
  labelColors?: ReadonlyMap<string, string>;
}

export function fromGoogleEvent(
  gEvent: GoogleEventLike,
  options?: FromGoogleEventOptions
): OFCEvent | null {
  if (gEvent.status === 'cancelled') {
    // This is an exception marker for a deleted instance of a recurring event.
    // Its information is already incorporated into the master event's `exdates`.
    // We should not display it as a separate event.

    return null;
  }

  const selfAttendee = gEvent.attendees?.find(attendee => attendee.self);
  if (selfAttendee && selfAttendee.responseStatus === 'declined') {
    // The user has declined the invitation / cancelled their participation.
    return null;
  }

  if (!gEvent.id || (!gEvent.start && !gEvent.end)) {
    // Not a valid event.

    return null;
  }

  // Basic Information
  const uid = gEvent.id;
  const recurringEventId = gEvent.recurringEventId;

  // We'll build up a partial raw event; cast at the end once required fields are ensured
  const eventData: Record<string, unknown> = { uid, recurringEventId };

  // Title and Category Parsing
  eventData.title =
    gEvent.summary !== undefined && gEvent.summary !== null && gEvent.summary.trim() !== ''
      ? gEvent.summary
      : '(No title)';

  let location = gEvent.location || '';
  let description = gEvent.description || '';
  let meetingUrl = '';
  if (gEvent.conferenceData && Array.isArray(gEvent.conferenceData.entryPoints)) {
    const videoEntryPoint = gEvent.conferenceData.entryPoints.find(
      ep => ep.entryPointType === 'video' && ep.uri
    );
    if (videoEntryPoint && videoEntryPoint.uri) {
      meetingUrl = videoEntryPoint.uri;
    }
  }
  if (!meetingUrl && gEvent.hangoutLink) {
    meetingUrl = gEvent.hangoutLink;
  }

  if (meetingUrl) {
    const injected = injectMeetingUrl(meetingUrl, location, description);
    location = injected.location;
    description = injected.description;
  }

  eventData.location = location || undefined;
  eventData.description = description || undefined;

  if (Array.isArray(gEvent.attendees) && gEvent.attendees.length > 0) {
    const parsedAttendees: OFCAttendee[] = [];
    for (const rawAttendee of gEvent.attendees) {
      if (rawAttendee.resource === true) {
        continue;
      }
      const name = rawAttendee.displayName?.trim() || undefined;
      const email = rawAttendee.email?.trim() || undefined;
      if (!name && !email) {
        continue;
      }
      const rawStatus = rawAttendee.responseStatus;
      const responseStatus =
        rawStatus &&
        VALID_ATTENDEE_STATUSES.has(rawStatus as NonNullable<OFCAttendee['responseStatus']>)
          ? (rawStatus as OFCAttendee['responseStatus'])
          : undefined;
      parsedAttendees.push({
        ...(name ? { name } : {}),
        ...(email ? { email } : {}),
        ...(responseStatus ? { responseStatus } : {}),
        ...(rawAttendee.organizer ? { organizer: true } : {}),
        ...(rawAttendee.self ? { self: true } : {})
      });
    }
    if (parsedAttendees.length > 0) {
      eventData.attendees = parsedAttendees;
    }
  }

  if (options?.useEventColors) {
    const resolvedColor = resolveGoogleEventColor(gEvent, options.labelColors);
    if (resolvedColor) {
      eventData.eventColor = resolvedColor;
    }
  }

  // Capture all overrides (popup + email), not just the first. `useDefault: true` means no
  // `overrides` at all - leave `alarms` unset (see toGoogleEvent: unset = don't touch reminders).
  const reminderOverrides = gEvent.reminders?.overrides
    ?.filter(
      (reminder): reminder is { method: 'popup' | 'email'; minutes: number } =>
        (reminder.method === 'popup' || reminder.method === 'email') &&
        typeof reminder.minutes === 'number'
    )
    .map(reminder => ({
      minutesBefore: reminder.minutes,
      action: reminder.method === 'email' ? ('EMAIL' as const) : ('DISPLAY' as const)
    }))
    .map(alarm => AlarmSchema.safeParse(alarm))
    .filter((res): res is { success: true; data: OFCAlarm } => res.success)
    .map(res => res.data);
  if (reminderOverrides && reminderOverrides.length > 0) {
    eventData.alarms = reminderOverrides;
  }

  const parsedPrivateProps = parseGooglePrivateProperties(gEvent.extendedProperties?.private);
  if (parsedPrivateProps.display) {
    eventData.display = parsedPrivateProps.display;
  }

  // All-Day vs. Timed Events
  if (gEvent.start && gEvent.start.date) {
    // All-day event
    eventData.allDay = true;
    eventData.date = gEvent.start.date;

    // Google's all-day end date is exclusive. To make it inclusive like FullCalendar's
    // internal model for local events, we subtract one day.
    if (gEvent.end && gEvent.end.date && gEvent.end.date !== gEvent.start.date) {
      eventData.endDate = DateTime.fromISO(gEvent.end.date).minus({ days: 1 }).toISODate();
    } else {
      eventData.endDate = null;
    }
  } else if (gEvent.start && gEvent.start.dateTime) {
    // Timed event
    eventData.allDay = false;

    // Google's dateTime is the absolute time (with offset). When `start.timeZone` is provided,
    // convert to it so local wall-clock time aligns with BYDAY rules. When omitted, preserve
    // the dateTime's own offset/zone and record it on `eventData.timezone` so subsequent writes
    // (like toggling a task checkbox) do not reinterpret the wall-clock time in another zone.
    const parsedStart = DateTime.fromISO(gEvent.start.dateTime, { setZone: true });
    const start = gEvent.start.timeZone ? parsedStart.setZone(gEvent.start.timeZone) : parsedStart;
    const effectiveTimezone = gEvent.start.timeZone || start.zoneName || 'UTC';
    const end =
      gEvent.end && gEvent.end.dateTime
        ? DateTime.fromISO(gEvent.end.dateTime, { setZone: true }).setZone(
            gEvent.end.timeZone || effectiveTimezone
          )
        : start.plus({ hours: 1 });

    eventData.date = start.toISODate();
    eventData.startTime = start.toFormat('HH:mm');

    if (end.toISODate() !== start.toISODate()) {
      eventData.endDate = end.toISODate();
    } else {
      eventData.endDate = null;
    }
    eventData.endTime = end.toFormat('HH:mm');
    eventData.timezone = effectiveTimezone;
  } else {
    // Invalid event time data
    return null;
  }

  // Recurrence
  if (Array.isArray(gEvent.recurrence) && gEvent.recurrence.length > 0) {
    // This is a master recurring event.
    // Google recurrence arrays can contain multiple RRULE/EXRULE/RDATE/EXDATE lines.
    // We'll extract the RRULE and EXDATEs.
    const rruleString = gEvent.recurrence.find((r: string) => r.startsWith('RRULE:'));
    if (rruleString) {
      const rrule = rrulestr(rruleString);

      // Exclusions from CalDAV/PIM clients and ICS imports are stored as EXDATE lines, often
      // multi-valued (`EXDATE;TZID=…:v1,v2`). Project them into the series zone (#462).
      const exdates = parseExdateLines(
        gEvent.recurrence,
        eventData.allDay ? undefined : (eventData.timezone as string),
        `Google event "${String(eventData.title)}"`
      );

      const parsedRRule = eventData.allDay
        ? normalizeRRuleUntil(rrule.toString(), true, 'UTC')
        : rrule.toString();

      const rruleEvent: Partial<OFCEvent> = {
        type: 'rrule',
        // Google doesn't have a separate startDate for rrules, so we use the event's start date.
        startDate: eventData.date as string,
        rrule: parsedRRule,
        skipDates: exdates,
        isTask: parsedPrivateProps.isTask
      };

      const result = { ...eventData, ...rruleEvent } as OFCEvent;

      return result;
    }
  }

  // If it's not a recurring master, it's a single event (or an override, handled by recurringEventId).
  const singleEvent: Partial<OFCEvent> = {
    type: 'single',
    ...(parsedPrivateProps.isTask ? { completed: parsedPrivateProps.completed ?? false } : {})
  };

  const result = { ...eventData, ...singleEvent } as OFCEvent;

  return result;
}

/**
 * Re-exports the shared RFC 5545 `UNTIL=` normalizer for Google Calendar RRULEs.
 */
export const normalizeGoogleRRuleUntil = normalizeRRuleUntil;

/**
 * Serializes an OFC recurring event's rule into Google's `recurrence` array (RRULE only;
 * exclusions are owned by Google and never re-serialized from `skipDates`). Returns `[]` for
 * non-recurring events.
 */
export function toGoogleRecurrence(event: OFCEvent, rruleReferenceTimeZone?: string): string[] {
  if (event.type === 'rrule' && event.rrule) {
    const rruleLine = extractPrimaryRRuleLine(event.rrule);
    if (!rruleLine || !/^(?:RRULE:|FREQ=)/i.test(rruleLine)) {
      return [];
    }
    const rawRule = /^RRULE:/i.test(rruleLine)
      ? rruleLine.replace(/^RRULE:/i, 'RRULE:')
      : `RRULE:${rruleLine}`;
    return [
      normalizeGoogleRRuleUntil(
        rawRule,
        Boolean(event.allDay),
        event.timezone || rruleReferenceTimeZone
      )
    ];
  }
  if (event.type === 'recurring') {
    const rule = getRecurringEventRule(event);
    return rule ? [`RRULE:${rule}`] : [];
  }
  return [];
}

/**
 * Whether the per-occurrence start (value type, wall-clock time, zone) of a series changed.
 * EXDATE values must equal an occurrence start (RFC 5545 §3.8.5.1), so such a change
 * invalidates the server's existing EXDATE values.
 */
export function hasGoogleSeriesTimingChanged(oldEvent: OFCEvent, newEvent: OFCEvent): boolean {
  if (Boolean(oldEvent.allDay) !== Boolean(newEvent.allDay)) return true;
  if (oldEvent.allDay || newEvent.allDay) return false;
  return oldEvent.startTime !== newEvent.startTime || oldEvent.timezone !== newEvent.timezone;
}

/**
 * Carries the server's non-RRULE `recurrence` lines (EXDATE/RDATE/EXRULE, owned by Google and
 * PIM clients) over into a series PATCH, which replaces `recurrence` wholesale.
 *
 * When the occurrence timing changed, EXDATEs are re-anchored: each exclusion keeps its
 * series-local date but is re-emitted at the new start time/zone (or as `VALUE=DATE` for
 * all-day), so previously deleted occurrences stay deleted. RDATE/EXRULE lines are dropped only
 * when the value type (timed ↔ all-day) changes, since they would no longer match DTSTART.
 */
export function carryOverGoogleRecurrenceLines(
  serverLines: readonly string[],
  oldEvent: OFCEvent,
  newEvent: OFCEvent
): string[] {
  const extras = serverLines.filter(line => !/^RRULE:/i.test(line));
  if (!hasGoogleSeriesTimingChanged(oldEvent, newEvent)) {
    return extras;
  }

  const valueTypeChanged = Boolean(oldEvent.allDay) !== Boolean(newEvent.allDay);
  const kept = valueTypeChanged ? [] : extras.filter(line => !/^EXDATE[;:]/i.test(line));
  const skipDates = parseExdateLines(
    extras,
    oldEvent.allDay ? undefined : oldEvent.timezone,
    `Google event "${newEvent.title}"`
  );
  if (skipDates.length === 0) {
    return kept;
  }

  if (newEvent.allDay) {
    return [...kept, `EXDATE;VALUE=DATE:${skipDates.map(d => d.replace(/-/g, '')).join(',')}`];
  }
  const anchored = skipDates.map(date =>
    formatGoogleDateTime(date, newEvent.startTime, newEvent.timezone)
  );
  const timeZone = anchored[0].timeZone;
  const values = anchored.map(({ dateTime }) =>
    DateTime.fromISO(dateTime, { zone: timeZone }).toFormat("yyyyMMdd'T'HHmmss")
  );
  if (timeZone === 'UTC') {
    return [...kept, `EXDATE:${values.map(v => `${v}Z`).join(',')}`];
  }
  return [...kept, `EXDATE;TZID=${timeZone}:${values.join(',')}`];
}

/**
 * Transforms an OFCEvent into a Google Calendar API-compatible JSON object for `POST` (`events.insert`).
 *
 * @param event The internal OFCEvent to convert.
 * @returns A JSON object ready to be sent to the Google Calendar API.
 */
export function toGoogleEvent(event: OFCEvent, rruleReferenceTimeZone?: string): object {
  // Use a plain object with inferred type; keep it loose but not `any`.
  const gEvent: Record<string, unknown> = {};

  // 1. Summary (Title)
  gEvent.summary = constructTitle(event.category, event.subCategory, event.title);
  gEvent.location = event.location;
  gEvent.description = event.description;

  // 2. Recurrence
  const recurrence = toGoogleRecurrence(event, rruleReferenceTimeZone);
  if (recurrence.length > 0) {
    gEvent.recurrence = recurrence;
  }

  // `alarms === undefined` means "no authoritative data" (default reminders, or untouched) -
  // omit `reminders` so Google's existing state is left alone. Sending `overrides: []` here
  // would silently kill the user's default notifications for the event.
  if (event.alarms !== undefined) {
    gEvent.reminders = {
      useDefault: false,
      overrides: event.alarms.map(alarm => ({
        method: alarm.action === 'EMAIL' ? 'email' : 'popup',
        minutes: Math.min(40320, Math.max(0, alarm.minutesBefore))
      }))
    };
  }

  const privateProps = serializeGooglePrivatePropertiesForCreate(event);
  if (privateProps) {
    gEvent.extendedProperties = {
      private: privateProps
    };
  }

  // Handle Overrides (Exceptions)
  if (event.recurringEventId && event.type === 'single') {
    gEvent.recurringEventId = event.recurringEventId;
    if (event.allDay === false) {
      gEvent.originalStartTime = formatGoogleDateTime(event.date, event.startTime, event.timezone);
    } else {
      gEvent.originalStartTime = {
        date: event.date
      };
    }
  }

  // 3. Time / Date
  if (event.allDay === false) {
    // Timed Event
    let startDate: string | undefined;
    let endDate: string | undefined;

    // Type Guard to access properties like `date` and `startDate`
    if (event.type === 'single') {
      startDate = event.date;
      endDate = event.endDate || undefined;
    } else if (event.type === 'rrule') {
      startDate = event.startDate;
      endDate = event.endDate || undefined;
    } else if (event.type === 'recurring') {
      // Use startRecur for the start date of a recurring event
      startDate = event.startRecur || (event as { date?: string }).date;
      endDate = event.endDate || undefined;
    }

    if (!startDate) {
      throw new Error('Cannot create a timed Google event without a start date.');
    }

    const formattedStart = formatGoogleDateTime(startDate, event.startTime, event.timezone);
    gEvent.start = formattedStart;

    const endTimeZone = event.timezone || formattedStart.timeZone;
    if (event.endTime) {
      let resolvedEndDate = endDate || startDate;
      let formattedEnd = formatGoogleDateTime(resolvedEndDate, event.endTime, endTimeZone);

      // Guard against legacy overnight events with no distinct `endDate` (e.g., 23:30 -> 00:30).
      if (!endDate || endDate === startDate) {
        const startDt = DateTime.fromISO(formattedStart.dateTime, { setZone: true });
        const endDt = DateTime.fromISO(formattedEnd.dateTime, { setZone: true });
        if (startDt.isValid && endDt.isValid && endDt < startDt) {
          const nextDay = DateTime.fromISO(startDate, { zone: 'utc' })
            .plus({ days: 1 })
            .toISODate();
          if (nextDay) {
            resolvedEndDate = nextDay;
            formattedEnd = formatGoogleDateTime(resolvedEndDate, event.endTime, endTimeZone);
          }
        }
      }

      gEvent.end = formattedEnd;
    } else if (endDate && endDate !== startDate) {
      // Preserve multi-day span when endTime is omitted by anchoring end at startTime on endDate.
      gEvent.end = formatGoogleDateTime(endDate, event.startTime, endTimeZone);
    } else {
      // Google Calendar API strictly requires an end time for timed events.
      // Default to 1 hour after start if endTime is omitted.
      const defaultEndDateTime = DateTime.fromISO(formattedStart.dateTime, {
        zone: formattedStart.timeZone
      }).plus({ hours: 1 });
      gEvent.end = {
        dateTime: defaultEndDateTime.toISO(),
        timeZone: formattedStart.timeZone
      };
    }
  } else {
    // All-Day Event
    let startDate: string | undefined;
    let endDate: string | undefined;

    if (event.type === 'single') {
      startDate = event.date;
      endDate = event.endDate || undefined;
    } else if (event.type === 'rrule') {
      startDate = event.startDate;
      endDate = event.endDate || undefined;
    } else if (event.type === 'recurring') {
      startDate = event.startRecur || (event as { date?: string }).date;
      endDate = event.endDate || undefined;
    }

    if (!startDate) {
      throw new Error('Cannot create an all-day Google event without a start date.');
    }

    gEvent.start = {
      date: startDate
    };
    const inclusiveEndDate = endDate || startDate;
    const exclusiveEndDate = DateTime.fromISO(inclusiveEndDate, { zone: 'utc' })
      .plus({ days: 1 })
      .toISODate();
    if (!exclusiveEndDate) {
      throw new Error(`Invalid all-day Google event end date: "${inclusiveEndDate}"`);
    }
    gEvent.end = {
      date: exclusiveEndDate
    };
  }

  return gEvent;
}

/**
 * Builds a Google Calendar API v3 `PATCH` (`events.patch`) payload from an `OFCEvent`.
 *
 * Google's `PATCH` endpoint performs RFC 7396 JSON Merge Patch on nested `start` and `end`
 * objects, so transitioning an event between timed (`dateTime`/`timeZone`) and all-day (`date`)
 * requires explicitly setting the unused keys to `null` (which is a no-op when already absent
 * and also protects against stale local cache state).
 *
 * Also strips immutable recurrence linkage fields (`recurringEventId`, `originalStartTime`).
 */
export function toGoogleEventPatch(
  event: OFCEvent,
  rruleReferenceTimeZone?: string
): Record<string, unknown> {
  const body = toGoogleEvent(event, rruleReferenceTimeZone) as Record<string, unknown>;

  // Never resend recurrence linkage fields on PATCH of an existing event/exception:
  // `originalStartTime` is immutable once an exception exists, and `toGoogleEvent`
  // derives it from the current date/time (which would be wrong for rescheduled overrides).
  delete body.recurringEventId;
  delete body.originalStartTime;

  const start = body.start as Record<string, unknown> | undefined;
  const end = body.end as Record<string, unknown> | undefined;

  if (event.allDay) {
    if (start && typeof start === 'object') {
      start.dateTime = null;
      start.timeZone = null;
    }
    if (end && typeof end === 'object') {
      end.dateTime = null;
      end.timeZone = null;
    }
  } else {
    if (start && typeof start === 'object') {
      start.date = null;
    }
    if (end && typeof end === 'object') {
      end.date = null;
    }
  }

  return body;
}
