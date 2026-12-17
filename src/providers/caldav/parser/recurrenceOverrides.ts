import ical from 'ical.js';
import { DateTime } from 'luxon';
import { OFCEvent } from '../../../types';
import { createOverrideVEvent, createVEventComponent, eventToIcs } from '../../ics/formatter';
import { parseTimezoneAwareString } from '../../../features/timezone/Timezone';
import { recurrenceIdToMasterDate } from '../../../utils/eventTimeUtils';
import { classifyTimezone } from '../../../utils/timezoneUtils';
import {
  extractICalPropertyTimezone,
  getTzidParameter,
  normalizeRecurrenceIdString,
  parseVCalendar,
  readICalRecurrenceId,
  serializeICalendar
} from '../../utils/icalendar';
import { getTextProperty } from './taskParser';

export { normalizeRecurrenceIdString, readICalRecurrenceId as getComponentRecurrenceId };

export function getComponentUid(component: ical.Component): string {
  return getTextProperty(component, 'uid').trim();
}

const EXPLICIT_OFFSET_RE = /(?:[zZ]|[+-]\d{2}(?::?\d{2})?)$/;

export function findVEventOverride(
  vcalendar: ical.Component,
  uid: string,
  recurrenceId: string
): ical.Component | null {
  const normalizedRecurrenceId = normalizeRecurrenceIdString(recurrenceId);
  if (!normalizedRecurrenceId) return null;

  const targetHasOffset = EXPLICIT_OFFSET_RE.test(normalizedRecurrenceId);
  const targetMillis = targetHasOffset
    ? DateTime.fromISO(normalizedRecurrenceId, { setZone: true }).toMillis()
    : NaN;

  return (
    vcalendar.getAllSubcomponents('vevent').find(vevent => {
      if (getComponentUid(vevent) !== uid) return false;
      const compRecId = readICalRecurrenceId(vevent);
      if (!compRecId) return false;
      if (compRecId === normalizedRecurrenceId) return true;
      if (targetHasOffset && EXPLICIT_OFFSET_RE.test(compRecId)) {
        const compMillis = DateTime.fromISO(compRecId, { setZone: true }).toMillis();
        return Number.isFinite(compMillis) && compMillis === targetMillis;
      }
      return false;
    }) ?? null
  );
}

export function removeSubcomponent(vcalendar: ical.Component, subcomponent: ical.Component): void {
  vcalendar.removeSubcomponent(subcomponent);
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
  const overrideVEvent = createOverrideVEvent(
    overrideEventData,
    originalInstanceStart,
    masterEvent.timezone
  );
  const persistedRecurrenceId = readICalRecurrenceId(overrideVEvent);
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

  const masterVEvent = vcalendar
    .getAllSubcomponents('vevent')
    .find(
      vevent => getComponentUid(vevent) === oldEvent.uid && readICalRecurrenceId(vevent) === null
    );
  const masterDtstartProp = masterVEvent?.getFirstProperty('dtstart');
  const masterDtstartVal = masterDtstartProp?.getFirstValue();
  const hasMasterDtstart = masterDtstartVal instanceof ical.Time;
  const masterTimezone = hasMasterDtstart
    ? extractICalPropertyTimezone(
        masterDtstartProp,
        masterDtstartVal,
        parseTimezoneAwareString(masterDtstartVal)
      )
    : undefined;

  removeSubcomponent(vcalendar, existingOverride);
  const overrideEventData: OFCEvent = {
    ...newEvent,
    uid: oldEvent.uid,
    recurrenceId: oldEvent.recurrenceId,
    timezone: newEvent.timezone || oldEvent.timezone
  };
  const overrideVEvent = hasMasterDtstart
    ? createOverrideVEvent(overrideEventData, oldEvent.recurrenceId, masterTimezone)
    : createOverrideVEvent(overrideEventData, oldEvent.recurrenceId);
  vcalendar.addSubcomponent(overrideVEvent);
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

  const vcalendar = parseVCalendar(originalIcs);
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
    const recId = readICalRecurrenceId(vevent);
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
    // Keep sibling RECURRENCE-ID Windows TZIDs aligned with the normalized master DTSTART TZID.
    const recProp = overrideComp.getFirstProperty('recurrence-id');
    const recTzid = getTzidParameter(recProp);
    if (recProp && recTzid) {
      const classified = classifyTimezone(recTzid);
      if (classified.kind === 'iana' && classified.tzid !== recTzid) {
        recProp.setParameter('tzid', classified.tzid);
      }
    }
    vcalendar.addSubcomponent(overrideComp);
  }

  return serializeICalendar(vcalendar);
}
