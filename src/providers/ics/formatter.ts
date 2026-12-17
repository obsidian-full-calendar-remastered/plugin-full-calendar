import { OFCEvent } from '../../types';
import ical from 'ical.js';
import {
  addICalRecurrenceRule,
  createDateTimeProperty,
  createVCalendar,
  icalUtcNow,
  luxonZoneFor,
  serializeICalendar
} from '../utils/icalendar';
import { DateTime } from 'luxon';
import { constructTitle } from '../../features/category/categoryParser';
import { ICAL_DISPLAY_PROPERTY } from '../utils/displayProperty';
import { getRecurringEventRule } from '../utils/recurrenceRule';
import { normalizeTimeString } from '../../utils/eventTimeUtils';

/** Adds a DATE / DATE-TIME property via the shared iCalendar writer (single TZID emission point). */
function addTimeProperty(
  component: ical.Component,
  name: string,
  dt: DateTime,
  isAllDay: boolean,
  timezone?: string
): ical.Property {
  return component.addProperty(createDateTimeProperty(name, dt, isAllDay, timezone));
}

function addProviderAlarms(component: ical.Component, event: OFCEvent): void {
  for (const alarm of event.alarms || []) {
    const valarm = new ical.Component('valarm');
    valarm.addPropertyWithValue('action', alarm.action || 'DISPLAY');

    const trigger = new ical.Property('trigger');
    trigger.setValue(`-PT${alarm.minutesBefore}M`);
    valarm.addProperty(trigger);

    if ((alarm.action || 'DISPLAY') === 'DISPLAY') {
      valarm.addPropertyWithValue('description', event.title);
    }

    component.addSubcomponent(valarm);
  }
}

/**
 * Deduplicates and reconstructs the literal full title of an event (Category - Subcategory - Title)
 * to avoid double categories/subcategories if they are already present in the title string.
 */
function getLiteralFullTitle(event: OFCEvent): string {
  const category = event.category;
  const subCategory = event.subCategory;
  const title = event.title || '';

  if (!category && !subCategory) {
    return title;
  }

  const parts = title
    .split(' - ')
    .map(p => p.trim())
    .filter(Boolean);

  if (category && parts[0] === category) {
    parts.shift();
  }

  if (subCategory && parts[0] === subCategory) {
    parts.shift();
  }

  if (category && parts[0] === category) {
    parts.shift();
  }
  if (subCategory && parts[0] === subCategory) {
    parts.shift();
  }

  const cleanTitle = parts.join(' - ');
  return constructTitle(category, subCategory, cleanTitle);
}

/**
 * Helper to generate the VEVENT component structure.
 */
export function createVEventComponent(event: OFCEvent, isOverride = false): ical.Component {
  const vevent = new ical.Component('vevent');

  // UID
  if (event.uid) {
    vevent.addPropertyWithValue('uid', event.uid);
  } else {
    vevent.addPropertyWithValue('uid', window.crypto.randomUUID());
  }

  // Summary (Title)
  const fullTitle = getLiteralFullTitle(event);
  vevent.addPropertyWithValue('summary', fullTitle);

  // DTSTAMP (Required by RFC 5545)
  vevent.addPropertyWithValue('dtstamp', icalUtcNow());

  // START Date/Time extraction based on event type
  let datePart: string;
  if (event.type === 'single') {
    datePart = event.date;
  } else if (event.type === 'rrule') {
    datePart = event.startDate;
  } else {
    // 'recurring' type
    datePart =
      event.startRecur ||
      DateTime.now().setZone(luxonZoneFor(event.timezone)).toISODate() ||
      DateTime.utc().toISODate();
  }

  // DTSTART & DTEND
  let startDt: DateTime;
  let endDt: DateTime;

  if (event.allDay) {
    startDt = DateTime.fromISO(datePart, { zone: 'utc' });
    if (event.endDate) {
      endDt = DateTime.fromISO(event.endDate, { zone: 'utc' }).plus({ days: 1 });
    } else {
      // Default duration 1 day
      endDt = startDt.plus({ days: 1 });
    }
  } else {
    // Not all day
    const rawStartTime = (event as unknown as { startTime?: string }).startTime;
    const rawEndTime = (event as unknown as { endTime?: string | null }).endTime;
    const startTime = normalizeTimeString(rawStartTime || '00:00');
    const opts = { zone: luxonZoneFor(event.timezone) };

    startDt = DateTime.fromISO(`${datePart}T${startTime}`, opts);

    if (rawEndTime && rawEndTime.trim()) {
      const endTime = normalizeTimeString(rawEndTime);
      if (event.endDate && event.endDate !== datePart) {
        endDt = DateTime.fromISO(`${event.endDate}T${endTime}`, opts);
      } else {
        endDt = DateTime.fromISO(`${datePart}T${endTime}`, opts);
        if (endDt < startDt) {
          endDt = endDt.plus({ days: 1 });
        }
      }
    } else if (event.endDate && event.endDate !== datePart) {
      // Preserve multi-day span when endTime is omitted by anchoring DTEND at startTime on endDate.
      endDt = DateTime.fromISO(`${event.endDate}T${startTime}`, opts);
    } else {
      // Default to 1 hour when endTime is omitted rather than collapsing to 00:00.
      endDt = startDt.plus({ hours: 1 });
    }
  }

  addTimeProperty(vevent, 'dtstart', startDt, event.allDay, event.timezone);
  addTimeProperty(vevent, 'dtend', endDt, event.allDay, event.timezone);

  // Description
  if (event.description) {
    vevent.addPropertyWithValue('description', event.description);
  }
  if (event.location) {
    vevent.addPropertyWithValue('location', event.location);
  }

  addProviderAlarms(vevent, event);

  // iCalendar has no standard property for FullCalendar's display mode, so it travels as
  // an X- extension. The component is rewritten in full on every write, so an unset mode
  // simply omits the property.
  if (event.display) {
    vevent.addPropertyWithValue(ICAL_DISPLAY_PROPERTY, event.display);
  }

  // Recurrence (RRULE) - Only for master events, not overrides usually
  if (!isOverride && event.type === 'rrule' && event.rrule) {
    addICalRecurrenceRule(vevent, event.rrule, Boolean(event.allDay), event.timezone);
  } else if (!isOverride && event.type === 'recurring') {
    addICalRecurrenceRule(
      vevent,
      getRecurringEventRule(event),
      Boolean(event.allDay),
      event.timezone
    );
  }

  // EXDATE - Only for master events
  if (
    !isOverride &&
    (event.type === 'rrule' || event.type === 'recurring') &&
    event.skipDates &&
    event.skipDates.length > 0
  ) {
    const exZoneOpts = event.allDay ? { zone: 'utc' } : { zone: luxonZoneFor(event.timezone) };
    const exStartTime = event.allDay
      ? ''
      : normalizeTimeString((event as unknown as { startTime?: string }).startTime || '00:00');
    for (const skipDate of event.skipDates) {
      const exDt = event.allDay
        ? DateTime.fromISO(skipDate, exZoneOpts)
        : DateTime.fromISO(`${skipDate}T${exStartTime}`, exZoneOpts);
      addTimeProperty(vevent, 'exdate', exDt, event.allDay, event.timezone);
    }
  }

  return vevent;
}

/**
 * Converts an OFCEvent to an ICS string.
 */
export function eventToIcs(event: OFCEvent): string {
  const component = createVCalendar();

  const sub = event.recurrenceId
    ? createOverrideVEvent(event, event.recurrenceId)
    : createVEventComponent(event);
  component.addSubcomponent(sub);

  return serializeICalendar(component);
}

/**
 * Converts multiple OFCEvents into a single ICS string.
 */
export function eventsToIcs(events: OFCEvent[]): string {
  const component = createVCalendar();

  const clonedEvents = events.map(e => ({ ...e }));

  const getCleanIdentifier = (idStr: string | undefined): string | null => {
    if (!idStr) return null;
    return idStr.split('/').pop()?.replace(/\.md$/i, '') || null;
  };

  // First assign UID to masters if they don't have one, and build O(1) lookup indices.
  const masterByUid = new Map<string, OFCEvent>();
  const masterById = new Map<string, OFCEvent>();
  const masterByCleanId = new Map<string, OFCEvent>();
  for (const event of clonedEvents) {
    if (event.type !== 'recurring' && event.type !== 'rrule') continue;
    if (!event.uid) {
      event.uid = window.crypto.randomUUID();
    }
    if (!masterByUid.has(event.uid)) {
      masterByUid.set(event.uid, event);
    }
    const cleanUid = getCleanIdentifier(event.uid);
    if (cleanUid && !masterByCleanId.has(cleanUid)) {
      masterByCleanId.set(cleanUid, event);
    }
    if (event.id) {
      if (!masterById.has(event.id)) {
        masterById.set(event.id, event);
      }
      const cleanId = getCleanIdentifier(event.id);
      if (cleanId && !masterByCleanId.has(cleanId)) {
        masterByCleanId.set(cleanId, event);
      }
    }
  }

  const findMasterForOverride = (override: OFCEvent): OFCEvent | undefined => {
    if (override.uid) {
      const byDirectUid = masterByUid.get(override.uid);
      if (byDirectUid) return byDirectUid;
    }
    const parentId = override.recurringEventId || override.uid;
    if (!parentId) return undefined;
    const direct = masterByUid.get(parentId) ?? masterById.get(parentId);
    if (direct) return direct;
    const parentFile = getCleanIdentifier(parentId);
    return parentFile ? masterByCleanId.get(parentFile) : undefined;
  };

  // Then reconcile override UIDs with their masters and remember master timezones for RECURRENCE-ID.
  const masterByOverride = new Map<OFCEvent, OFCEvent>();
  for (const event of clonedEvents) {
    if (event.recurrenceId || event.recurringEventId) {
      const master = findMasterForOverride(event);
      if (master) {
        masterByOverride.set(event, master);
        if (master.uid) {
          event.uid = master.uid;
        }
      }
    }
  }

  for (const event of clonedEvents) {
    let sub: ical.Component;
    if (event.recurrenceId) {
      const matchedMaster = masterByOverride.get(event);
      sub = matchedMaster
        ? createOverrideVEvent(event, event.recurrenceId, matchedMaster.timezone)
        : createOverrideVEvent(event, event.recurrenceId);
    } else {
      sub = createVEventComponent(event);
    }
    component.addSubcomponent(sub);
  }

  return serializeICalendar(component);
}

/**
 * Creates a VEVENT component for an instance override.
 * @param event The new event data for the specific instance.
 * @param originalDate The original start date/time of the instance being modified.
 * @param masterTimezone Optional master series timezone (even `undefined` for a floating master)
 *   used for `RECURRENCE-ID` so overriding timezone or `allDay` never corrupts `RECURRENCE-ID`.
 */
export function createOverrideVEvent(
  event: OFCEvent,
  originalDate: string,
  masterTimezone?: string | null
): ical.Component {
  const hasExplicitMasterTz = arguments.length >= 3;
  // 1. Create the base VEVENT with new data
  const sub = createVEventComponent(event, true);

  // 2. Add RECURRENCE-ID
  const trimmedOriginal = originalDate.trim();
  const isDate = /^\d{4}-\d{2}-\d{2}$/.test(trimmedOriginal);

  if (isDate) {
    const recurIdDt = DateTime.fromISO(trimmedOriginal, { zone: 'utc' });
    addTimeProperty(sub, 'recurrence-id', recurIdDt, true);
    return sub;
  }

  const hasExplicitOffset = /(?:[zZ]|[+-]\d{2}(?::?\d{2})?)$/.test(trimmedOriginal);
  let recurrenceTz: string | undefined;
  if (hasExplicitMasterTz) {
    recurrenceTz = masterTimezone ?? undefined;
  } else if (event.timezone) {
    recurrenceTz = event.timezone;
  } else if (hasExplicitOffset) {
    const parsedOffset = DateTime.fromISO(trimmedOriginal, { setZone: true });
    recurrenceTz = parsedOffset.isValid ? parsedOffset.zoneName || 'UTC' : 'UTC';
  }

  const recurIdDt = hasExplicitOffset
    ? DateTime.fromISO(trimmedOriginal, { setZone: true })
    : DateTime.fromISO(trimmedOriginal, { zone: luxonZoneFor(recurrenceTz) });

  addTimeProperty(sub, 'recurrence-id', recurIdDt, false, recurrenceTz);

  return sub;
}
