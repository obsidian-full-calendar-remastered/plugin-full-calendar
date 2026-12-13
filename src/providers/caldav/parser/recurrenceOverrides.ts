import ical from 'ical.js';
import { DateTime } from 'luxon';
import { OFCEvent } from '../../../types';
import { createOverrideVEvent, createVEventComponent, eventToIcs } from '../../ics/formatter';
import { parseTimezoneAwareString } from '../../../features/timezone/Timezone';
import { recurrenceIdToMasterDate } from '../../../utils/eventTimeUtils';
import { getTextProperty } from './taskParser';

export function getComponentUid(component: ical.Component): string {
  return getTextProperty(component, 'uid').trim();
}

export function normalizeRecurrenceIdString(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;

  const hasExplicitZone = /(?:[zZ]|[+-]\d{2}(?::?\d{2})?)$/.test(trimmed);
  if (!hasExplicitZone) {
    const floatingDt = DateTime.fromISO(trimmed, { zone: 'utc' });
    if (!floatingDt.isValid) return trimmed;
    return floatingDt.toISO({ includeOffset: false, suppressMilliseconds: true });
  }

  const dt = DateTime.fromISO(trimmed, { setZone: true });
  if (!dt.isValid) return trimmed;
  return dt.toISO({ suppressMilliseconds: true });
}

export function getComponentRecurrenceId(component: ical.Component): string | null {
  const prop = component.getFirstProperty('recurrence-id');
  if (!prop) return null;

  const value = prop.getFirstValue();
  if (!(value instanceof ical.Time)) {
    return normalizeRecurrenceIdString(String(value));
  }

  if (value.isDate) {
    return parseTimezoneAwareString(value).toISODate();
  }

  const recurrenceProperty = prop as unknown as {
    getParameter(name: string): string | undefined;
  };
  const parameterTimezone =
    recurrenceProperty.getParameter('tzid') || recurrenceProperty.getParameter('TZID');
  if (parameterTimezone) {
    const zoned = DateTime.fromObject(
      {
        year: value.year,
        month: value.month,
        day: value.day,
        hour: value.hour,
        minute: value.minute,
        second: value.second || 0
      },
      { zone: parameterTimezone }
    );
    if (zoned.isValid) {
      return zoned.toISO({ suppressMilliseconds: true });
    }
  }

  const dt = parseTimezoneAwareString(value);
  const isExplicitUtc = value.zone === ical.Timezone.utcTimezone;
  return isExplicitUtc
    ? dt.toISO({ suppressMilliseconds: true })
    : dt.toISO({ includeOffset: false, suppressMilliseconds: true });
}

export function findVEventOverride(
  vcalendar: ical.Component,
  uid: string,
  recurrenceId: string
): ical.Component | null {
  const normalizedRecurrenceId = normalizeRecurrenceIdString(recurrenceId);
  if (!normalizedRecurrenceId) return null;

  return (
    vcalendar
      .getAllSubcomponents('vevent')
      .find(
        vevent =>
          getComponentUid(vevent) === uid &&
          getComponentRecurrenceId(vevent) === normalizedRecurrenceId
      ) ?? null
  );
}

export function removeSubcomponent(vcalendar: ical.Component, subcomponent: ical.Component): void {
  (
    vcalendar as unknown as { removeSubcomponent(component: ical.Component): void }
  ).removeSubcomponent(subcomponent);
}

export function buildOverrideEventData(
  masterEvent: OFCEvent,
  instanceDate: string,
  newEventData: OFCEvent
): { overrideEventData: OFCEvent; originalInstanceStart: string; overrideVEvent: ical.Component } {
  const originalInstanceStart =
    masterEvent.allDay || !('startTime' in masterEvent)
      ? instanceDate
      : `${instanceDate}T${masterEvent.startTime}`;
  const overrideEventData: OFCEvent = {
    ...newEventData,
    uid: masterEvent.uid,
    ...(masterEvent.caldavHref ? { caldavHref: masterEvent.caldavHref } : {}),
    ...(masterEvent.etag ? { etag: masterEvent.etag } : {}),
    timezone: newEventData.timezone || masterEvent.timezone,
    recurrenceId: originalInstanceStart,
    notify: newEventData.notify !== undefined ? newEventData.notify : masterEvent.notify,
    alarms: newEventData.alarms !== undefined ? newEventData.alarms : masterEvent.alarms
  };
  const overrideVEvent = createOverrideVEvent(overrideEventData, originalInstanceStart);
  const persistedRecurrenceId = getComponentRecurrenceId(overrideVEvent);
  if (persistedRecurrenceId) {
    overrideEventData.recurrenceId = persistedRecurrenceId;
  }
  return { overrideEventData, originalInstanceStart, overrideVEvent };
}

export function updateRecurrenceOverrideInVCalendar(
  vcalendar: ical.Component,
  oldEvent: OFCEvent,
  newEvent: OFCEvent
): void {
  if (!oldEvent.uid || !oldEvent.recurrenceId) {
    throw new Error('Cannot update CalDAV recurrence override without UID and RECURRENCE-ID.');
  }

  const existingOverride = findVEventOverride(vcalendar, oldEvent.uid, oldEvent.recurrenceId);
  if (!existingOverride) {
    throw new Error('Could not find CalDAV recurrence override to update.');
  }

  removeSubcomponent(vcalendar, existingOverride);
  const overrideEventData: OFCEvent = {
    ...newEvent,
    uid: oldEvent.uid,
    recurrenceId: oldEvent.recurrenceId,
    timezone: newEvent.timezone || oldEvent.timezone
  };
  vcalendar.addSubcomponent(createOverrideVEvent(overrideEventData, oldEvent.recurrenceId));
}

export function deleteRecurrenceOverrideInVCalendar(
  vcalendar: ical.Component,
  uid: string,
  recurrenceId: string
): void {
  const existingOverride = findVEventOverride(vcalendar, uid, recurrenceId);
  if (!existingOverride) {
    throw new Error('Could not find CalDAV recurrence override to delete.');
  }

  removeSubcomponent(vcalendar, existingOverride);
}

/**
 * Updates the master VEVENT inside an existing CalDAV VCALENDAR resource while
 * preserving any sibling `RECURRENCE-ID` instance override VEVENTs (and VTIMEZONEs),
 * and omitting active override dates from master `EXDATE` properties per RFC 5545 §3.8.5.1.
 */
export function updateRecurringMasterInVCalendar(
  originalIcs: string,
  oldEvent: OFCEvent,
  newEvent: OFCEvent
): string {
  if (!originalIcs || !originalIcs.includes('BEGIN:VCALENDAR')) {
    return eventToIcs(newEvent);
  }

  const vcalendar = new ical.Component(ical.parse(originalIcs));
  const targetUid = (newEvent.uid || oldEvent.uid || '').trim();
  const vevents = vcalendar.getAllSubcomponents('vevent');

  const masterTimezone = newEvent.timezone || oldEvent.timezone;
  const overrideComponents: ical.Component[] = [];
  const activeOverrideDates = new Set<string>();
  const masterComponentsToRemove: ical.Component[] = [];

  for (const vevent of vevents) {
    const componentUid = getComponentUid(vevent);
    if (targetUid && componentUid && componentUid !== targetUid) {
      continue;
    }
    const recId = getComponentRecurrenceId(vevent);
    if (recId !== null) {
      overrideComponents.push(vevent);
      const status = getTextProperty(vevent, 'status').trim().toUpperCase();
      if (status !== 'CANCELLED') {
        const masterDate = recurrenceIdToMasterDate(recId, masterTimezone);
        if (masterDate) {
          activeOverrideDates.add(masterDate);
        }
      }
    } else {
      masterComponentsToRemove.push(vevent);
    }
  }

  const masterForIcs: OFCEvent =
    (newEvent.type === 'rrule' || newEvent.type === 'recurring') && activeOverrideDates.size > 0
      ? {
          ...newEvent,
          uid: targetUid || newEvent.uid,
          skipDates: (newEvent.skipDates || []).filter(d => !activeOverrideDates.has(d))
        }
      : {
          ...newEvent,
          uid: targetUid || newEvent.uid
        };

  for (const masterComp of masterComponentsToRemove) {
    removeSubcomponent(vcalendar, masterComp);
  }
  for (const overrideComp of overrideComponents) {
    removeSubcomponent(vcalendar, overrideComp);
  }

  vcalendar.addSubcomponent(createVEventComponent(masterForIcs));
  for (const overrideComp of overrideComponents) {
    vcalendar.addSubcomponent(overrideComp);
  }

  return (vcalendar as unknown as { toString(): string }).toString();
}
