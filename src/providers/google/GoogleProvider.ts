import { PluginState } from '../../core/PluginState';
import { DateTime } from 'luxon';
import { OFCEvent, EventLocation, validateEvent } from '../../types';
import FullCalendarPlugin from '../../main';
import {
  fromGoogleEvent,
  toGoogleEvent,
  formatGoogleDateTime,
  GoogleEventLike
} from './parser/parser_gcal';
import { makeAuthenticatedRequest, GoogleApiError } from './auth/request';
import {
  hasGoogleExtendedPropertiesChanged,
  mergeGooglePrivatePropertiesForPatch
} from './parser/googleExtendedProperties';

import { CalendarProvider, CalendarProviderCapabilities, SyncKeyProvider } from '../Provider';
import { EventHandle, FCReactComponent, ProviderConfigContext } from '../typesProvider';
import { GoogleProviderConfig } from './typesGCal';

import { GoogleConfigComponent } from './ui/GoogleConfigComponent';
import * as React from 'react';
import { ObsidianInterface } from '../../ObsidianAdapter';
import { GoogleAuthManager } from './auth/GoogleAuthManager';
import { LinkedNoteIndex } from '../utils/LinkedNoteIndex';
import { TFile } from 'obsidian';
import { createLinkedNoteForProvider } from '../../features/linked-notes/linkedNotes';

// Settings row component for Google Provider
const GoogleNameSetting: React.FC<{ source: Partial<import('../../types').CalendarInfo> }> = ({
  source
}) => {
  const calendarId = (source as unknown as { calendarId?: string })?.calendarId || '';

  return React.createElement(
    'div',
    { className: 'setting-item-control' },
    React.createElement('input', {
      disabled: true,
      type: 'text',
      value: calendarId,
      className: 'ofc-setting-input'
    })
  );
};

type GoogleConfigProps = {
  plugin: FullCalendarPlugin;
  config: Partial<GoogleProviderConfig>;
  onConfigChange: (newConfig: Partial<GoogleProviderConfig>) => void;
  context: ProviderConfigContext;
  onSave: (finalConfig: GoogleProviderConfig | GoogleProviderConfig[], accountId?: string) => void;
  onClose: () => void;
};

const createGoogleConfigWrapper = (
  pluginFromInstance?: FullCalendarPlugin
): React.FC<GoogleConfigProps> => {
  return props => {
    const plugin =
      pluginFromInstance || (props as GoogleConfigProps & { plugin?: FullCalendarPlugin }).plugin;

    const forwardOnSave = props.onSave;

    const handleSave = (
      selectedConfigs: { id: string; name: string; color: string }[],
      accountId: string
    ) => {
      forwardOnSave(selectedConfigs as unknown as GoogleProviderConfig[], accountId);
    };

    if (!plugin) {
      throw new Error('Google configuration requires plugin context.');
    }

    return React.createElement(GoogleConfigComponent, {
      plugin,
      onSave: handleSave,
      onClose: props.onClose
    });
  };
};

export class GoogleProvider implements CalendarProvider<GoogleProviderConfig>, SyncKeyProvider {
  // Static metadata for registry
  static readonly type = 'google';
  static readonly displayName = 'Google Calendar';

  static getConfigurationComponent(): FCReactComponent<GoogleConfigProps> {
    return createGoogleConfigWrapper();
  }

  private plugin: FullCalendarPlugin;
  private source: GoogleProviderConfig;
  private authManager: GoogleAuthManager;
  public readonly linkedNoteIndex: LinkedNoteIndex;

  // Instance properties remain
  readonly type = 'google';
  readonly displayName = 'Google Calendar';
  readonly isRemote = true;
  readonly loadPriority = 120;
  readonly supportsSecondStage = false;

  constructor(source: GoogleProviderConfig, plugin: FullCalendarPlugin, _app?: ObsidianInterface) {
    this.plugin = plugin;
    this.source = source;
    this.authManager = new GoogleAuthManager(plugin);
    this.linkedNoteIndex = new LinkedNoteIndex(plugin.app, source.id);
  }

  initialize(): void {
    this.linkedNoteIndex.initialize();
  }

  teardown(): void {
    this.linkedNoteIndex.destroy();
  }

  getCapabilities(): CalendarProviderCapabilities {
    return {
      canCreate: true,
      canEdit: true,
      canDelete: true,
      supportsAlarms: true,
      ownsRecurringInstanceOverrides: true,
      taskSupport: 'optional'
    };
  }

  getEventHandle(event: OFCEvent): EventHandle | null {
    if (event.uid) {
      return { persistentId: event.uid };
    }
    return null;
  }

  computeSyncKey(event: OFCEvent): string {
    return event.uid || JSON.stringify(event);
  }

  async getEvents(range?: { start: Date; end: Date }): Promise<[OFCEvent, EventLocation | null][]> {
    const token = await this.authManager.getTokenForSource({
      type: 'google',
      id: this.source.id,
      name: this.source.name,
      calendarId: this.source.calendarId,
      googleAccountId: this.source.googleAccountId,
      color: ''
    });
    if (!token) {
      // Not authenticated — do not wipe existing cache, propagate to caller.
      throw new GoogleApiError(`Google Calendar "${this.source.name}": no access token available.`);
    }

    const displayTimezone = PluginState.getSettings().displayTimezone;
    if (!displayTimezone) {
      throw new GoogleApiError(
        `Google Calendar "${this.source.name}": displayTimezone is not configured.`
      );
    }

    // Collect all pages of items.
    const allItems: GoogleEventLike[] = [];
    const MAX_PAGES = 10;
    let pageToken: string | undefined;

    for (let page = 0; page < MAX_PAGES; page++) {
      const url = new URL(
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(this.source.calendarId)}/events`
      );

      if (range && range.start && range.end) {
        // Stage 1 scoped fetch: use a time window to get a quick response.
        // NOTE: When singleEvents=false, Google filters on the master event's start
        // date. Only include timeMin/timeMax here since we are fetching expanded
        // instances anyway (singleEvents=true would be appropriate for a range
        // query but we process recurrences ourselves).
        url.searchParams.set('timeMin', range.start.toISOString());
        url.searchParams.set('timeMax', range.end.toISOString());
      }
      // For the full (Stage 2) fetch: DO NOT set timeMin/timeMax.
      // The Google Calendar API, when singleEvents=false, filters timeMin against the
      // master event's own start date (first occurrence). Any recurring series whose
      // first occurrence precedes timeMin is omitted, causing those events to be wiped
      // from the cache on the next syncCalendar() call.

      url.searchParams.set('singleEvents', 'false');
      url.searchParams.set('showDeleted', 'true');
      url.searchParams.set('maxResults', '2500');
      url.searchParams.set('conferenceDataVersion', '1');

      if (pageToken) {
        url.searchParams.set('pageToken', pageToken);
      }

      const data = await makeAuthenticatedRequest<{
        items?: GoogleEventLike[];
        nextPageToken?: string;
      }>(token, url.toString());

      if (!Array.isArray(data.items)) {
        // Unexpected response shape — treat as an error so existing cache is not wiped.
        throw new GoogleApiError(
          `Google Calendar "${this.source.name}": API returned unexpected response (no items array).`
        );
      }

      allItems.push(...data.items);

      if (data.nextPageToken) {
        pageToken = data.nextPageToken;
      } else {
        break;
      }
    }

    const masterTimeZoneMap = new Map<string, string>();
    for (const gEvent of allItems) {
      if (gEvent.id && Array.isArray(gEvent.recurrence) && gEvent.start?.timeZone) {
        masterTimeZoneMap.set(gEvent.id, gEvent.start.timeZone);
      }
    }

    const skipDatesMap = new Map<string, Set<string>>();
    for (const gEvent of allItems) {
      if (
        gEvent.recurringEventId &&
        gEvent.originalStartTime &&
        (gEvent.originalStartTime.dateTime || gEvent.originalStartTime.date)
      ) {
        const parentId = gEvent.recurringEventId;
        if (!skipDatesMap.has(parentId)) {
          skipDatesMap.set(parentId, new Set());
        }
        let skipDate: string | null = null;
        if (gEvent.originalStartTime.dateTime) {
          const explicitZone = gEvent.originalStartTime.timeZone;
          const parsedOriginal = DateTime.fromISO(gEvent.originalStartTime.dateTime, {
            setZone: true
          });
          if (explicitZone) {
            skipDate = parsedOriginal.setZone(explicitZone).toISODate();
          } else {
            const masterZone = masterTimeZoneMap.get(parentId);
            const isUtcLiteral = /(?:Z|[+-]00:?00)$/i.test(gEvent.originalStartTime.dateTime);
            skipDate =
              isUtcLiteral && masterZone
                ? parsedOriginal.setZone(masterZone).toISODate()
                : parsedOriginal.toISODate();
          }
        } else if (gEvent.originalStartTime.date) {
          skipDate = gEvent.originalStartTime.date;
        }
        if (skipDate) {
          const parentSkipDates = skipDatesMap.get(parentId);
          if (parentSkipDates) {
            parentSkipDates.add(skipDate);
          }
        }
      }
    }

    // Remove convertEvent logic; just validate and return events
    const tuples: ([OFCEvent, EventLocation | null] | null)[] = allItems.map(
      (gEvent: GoogleEventLike) => {
        const rawEvent = fromGoogleEvent(gEvent);
        if (!rawEvent) return null;

        if (
          (rawEvent.type === 'rrule' || rawEvent.type === 'recurring') &&
          rawEvent.uid &&
          skipDatesMap.has(rawEvent.uid)
        ) {
          const datesToSkip = skipDatesMap.get(rawEvent.uid);
          if (!datesToSkip) {
            return null;
          }
          rawEvent.skipDates = [...new Set([...(rawEvent.skipDates || []), ...datesToSkip])];
        }

        const validated = validateEvent(rawEvent);
        if (!validated) return null;

        const linkedFile = this.linkedNoteIndex.resolveLinkedFile(validated);
        const location = linkedFile
          ? { file: { path: linkedFile.path }, lineNumber: undefined }
          : null;
        return [validated, location];
      }
    );
    return tuples.filter((e): e is [OFCEvent, EventLocation | null] => e !== null);
  }

  async createEvent(event: OFCEvent): Promise<[OFCEvent, EventLocation | null]> {
    const token = await this.authManager.getTokenForSource({
      type: 'google',
      id: this.source.id,
      name: this.source.name,
      calendarId: this.source.calendarId,
      googleAccountId: this.source.googleAccountId,
      color: ''
    });
    if (!token) throw new GoogleApiError('Cannot create event: not authenticated.');

    const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(
      this.source.calendarId
    )}/events?conferenceDataVersion=1`;
    const body = toGoogleEvent(event);
    const createdGEvent = await makeAuthenticatedRequest<GoogleEventLike>(token, url, 'POST', body);

    const rawEvent = fromGoogleEvent(createdGEvent);
    if (!rawEvent) throw new Error('Could not parse event from Google API after creation.');

    return [rawEvent, null];
  }

  async updateEvent(
    handle: EventHandle,
    oldEventData: OFCEvent,
    newEventData: OFCEvent
  ): Promise<EventLocation | null> {
    const token = await this.authManager.getTokenForSource({
      type: 'google',
      id: this.source.id,
      name: this.source.name,
      calendarId: this.source.calendarId,
      googleAccountId: this.source.googleAccountId,
      color: ''
    });
    if (!token) throw new GoogleApiError('Cannot update event: not authenticated.');

    const newSkipDates = new Set(
      newEventData.type === 'rrule' || newEventData.type === 'recurring'
        ? newEventData.skipDates
        : []
    );
    const oldSkipDates = new Set(
      oldEventData.type === 'rrule' || oldEventData.type === 'recurring'
        ? oldEventData.skipDates
        : []
    );
    let cancelledDate: string | undefined;
    if (newSkipDates.size > oldSkipDates.size) {
      for (const date of newSkipDates) {
        if (!oldSkipDates.has(date)) {
          cancelledDate = date;
          break;
        }
      }
    }

    if (cancelledDate) {
      await this.cancelInstance(oldEventData, cancelledDate);
    } else {
      const eventId = handle.persistentId;
      const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(
        this.source.calendarId
      )}/events/${encodeURIComponent(eventId)}`;
      const body = toGoogleEvent(newEventData) as Record<string, unknown>;

      // Never resend recurrence linkage fields on PATCH of an existing event/exception:
      // `originalStartTime` is immutable once an exception exists, and `toGoogleEvent`
      // derives it from the current date/time (which would be wrong for rescheduled overrides).
      delete body.recurringEventId;
      delete body.originalStartTime;

      // PUT replaces the whole event resource (attendees, conferencing, colorId, other
      // integrations' extended properties). Use PATCH and only send fields we mean to change.
      if (!hasGoogleExtendedPropertiesChanged(oldEventData, newEventData)) {
        delete body.extendedProperties;
      } else {
        // Read the current private map and merge only our changed keys so other
        // integrations' private properties survive intact.
        const current = await makeAuthenticatedRequest<GoogleEventLike>(token, url, 'GET');
        const mergedPrivate = mergeGooglePrivatePropertiesForPatch(
          current.extendedProperties?.private,
          oldEventData,
          newEventData
        );
        if (mergedPrivate) {
          body.extendedProperties = { private: mergedPrivate };
        } else {
          delete body.extendedProperties;
        }
      }

      await makeAuthenticatedRequest(token, url, 'PATCH', body);
    }
    return null;
  }

  async deleteEvent(handle: EventHandle): Promise<void> {
    const token = await this.authManager.getTokenForSource({
      type: 'google',
      id: this.source.id,
      name: this.source.name,
      calendarId: this.source.calendarId,
      googleAccountId: this.source.googleAccountId,
      color: ''
    });
    if (!token) throw new GoogleApiError('Cannot delete event: not authenticated.');

    const eventId = handle.persistentId;
    const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(
      this.source.calendarId
    )}/events/${encodeURIComponent(eventId)}`;
    await makeAuthenticatedRequest(token, url, 'DELETE');
  }

  private async cancelInstance(parentEvent: OFCEvent, instanceDate: string): Promise<void> {
    const token = await this.authManager.getTokenForSource({
      type: 'google',
      id: this.source.id,
      name: this.source.name,
      calendarId: this.source.calendarId,
      googleAccountId: this.source.googleAccountId,
      color: ''
    });
    if (!token) throw new GoogleApiError('Cannot cancel instance: not authenticated.');

    if (!parentEvent.uid) {
      throw new Error('Cannot cancel an instance of a recurring event that has no master UID.');
    }
    const body: Record<string, unknown> = {
      recurringEventId: parentEvent.uid,
      status: 'cancelled'
    };
    // Google API expects either a date (all-day) or dateTime/timeZone pair.
    // `toISO()` can theoretically return null, so allow null and guard.
    let startTimeObject: { date?: string; dateTime?: string; timeZone?: string };
    if (parentEvent.allDay) {
      startTimeObject = { date: instanceDate };
    } else {
      const timeZone = parentEvent.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
      const startTime =
        !parentEvent.allDay && 'startTime' in parentEvent ? parentEvent.startTime : '00:00';
      const isoDateTime = DateTime.fromISO(`${instanceDate}T${startTime}`, {
        zone: timeZone
      }).toISO();
      startTimeObject = isoDateTime
        ? { dateTime: isoDateTime, timeZone: timeZone }
        : { date: instanceDate };
    }
    body.originalStartTime = startTimeObject;
    body.start = startTimeObject;
    body.end = startTimeObject;

    const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(
      this.source.calendarId
    )}/events`;
    await makeAuthenticatedRequest(token, url, 'POST', body);
  }

  async createInstanceOverride(
    masterEvent: OFCEvent,
    instanceDate: string,
    newEventData: OFCEvent
  ): Promise<[OFCEvent, EventLocation | null]> {
    const token = await this.authManager.getTokenForSource({
      type: 'google',
      id: this.source.id,
      name: this.source.name,
      calendarId: this.source.calendarId,
      googleAccountId: this.source.googleAccountId,
      color: ''
    });
    if (!token) throw new GoogleApiError('Cannot create instance override: not authenticated.');

    if (!masterEvent.uid) {
      throw new Error('Cannot create instance override: Master event has no UID.');
    }

    // Per Google Calendar API v3, `recurringEventId` is read-only on `events.insert`.
    // The official protocol to modify a single occurrence is:
    //   1. GET /events/{masterId}/instances to resolve the concrete instance ID and existing properties
    //   2. PATCH /events/{instanceId} so attendees, conferenceData, colorId, and third-party
    //      extendedProperties are preserved intact.
    const instancesUrl = new URL(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(this.source.calendarId)}/events/${encodeURIComponent(masterEvent.uid)}/instances`
    );

    let expectedTimedOriginalIso: string | null = null;
    if (masterEvent.allDay) {
      const windowStart = DateTime.fromISO(instanceDate, { zone: 'utc' })
        .minus({ days: 1 })
        .toISO();
      const windowEnd = DateTime.fromISO(instanceDate, { zone: 'utc' }).plus({ days: 2 }).toISO();
      if (windowStart) instancesUrl.searchParams.set('timeMin', windowStart);
      if (windowEnd) instancesUrl.searchParams.set('timeMax', windowEnd);
    } else {
      const formattedOriginal = formatGoogleDateTime(
        instanceDate,
        masterEvent.startTime,
        masterEvent.timezone
      );
      expectedTimedOriginalIso = formattedOriginal.dateTime;
      instancesUrl.searchParams.set('originalStart', formattedOriginal.dateTime);
    }

    const instancesResponse = await makeAuthenticatedRequest<{ items?: GoogleEventLike[] }>(
      token,
      instancesUrl.toString(),
      'GET'
    );
    const items = Array.isArray(instancesResponse?.items) ? instancesResponse.items : [];
    const targetInstance = masterEvent.allDay
      ? items.find(
          item => item.originalStartTime?.date === instanceDate || item.start?.date === instanceDate
        )
      : (items.find(item => {
          if (!item.originalStartTime?.dateTime || !expectedTimedOriginalIso) return false;
          const itemMillis = DateTime.fromISO(item.originalStartTime.dateTime).toMillis();
          const expectedMillis = DateTime.fromISO(expectedTimedOriginalIso).toMillis();
          return Number.isFinite(itemMillis) && itemMillis === expectedMillis;
        }) ?? items[0]);

    if (!targetInstance?.id) {
      throw new Error(
        `Could not locate Google Calendar recurring instance for "${masterEvent.title}" on ${instanceDate}.`
      );
    }

    const body = toGoogleEvent(newEventData) as Record<string, unknown>;
    delete body.recurringEventId;
    delete body.originalStartTime;
    delete body.recurrence;

    // When transitioning an instance between all-day and timed, Google Calendar API v3 requires
    // explicitly nullifying the previous `date` or `dateTime`/`timeZone` keys on PATCH.
    const instanceWasAllDay = Boolean(targetInstance.start?.date);
    if (instanceWasAllDay && !newEventData.allDay) {
      if (body.start && typeof body.start === 'object') {
        (body.start as Record<string, unknown>).date = null;
      }
      if (body.end && typeof body.end === 'object') {
        (body.end as Record<string, unknown>).date = null;
      }
    } else if (!instanceWasAllDay && newEventData.allDay) {
      if (body.start && typeof body.start === 'object') {
        (body.start as Record<string, unknown>).dateTime = null;
        (body.start as Record<string, unknown>).timeZone = null;
      }
      if (body.end && typeof body.end === 'object') {
        (body.end as Record<string, unknown>).dateTime = null;
        (body.end as Record<string, unknown>).timeZone = null;
      }
    }

    const mergedPrivate = mergeGooglePrivatePropertiesForPatch(
      targetInstance.extendedProperties?.private,
      masterEvent,
      newEventData
    );
    if (mergedPrivate) {
      body.extendedProperties = { private: mergedPrivate };
    } else {
      delete body.extendedProperties;
    }

    const updatedGEvent = await makeAuthenticatedRequest<GoogleEventLike>(
      token,
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(this.source.calendarId)}/events/${encodeURIComponent(targetInstance.id)}?conferenceDataVersion=1`,
      'PATCH',
      body
    );

    const rawEvent = fromGoogleEvent(updatedGEvent);
    if (!rawEvent) {
      throw new Error('Could not parse Google API response after creating instance override.');
    }
    return [rawEvent, null];
  }

  getConfigurationComponent(): FCReactComponent<GoogleConfigProps> {
    return createGoogleConfigWrapper(this.plugin);
  }

  getSettingsRowComponent(): FCReactComponent<{
    source: Partial<import('../../types').CalendarInfo>;
  }> {
    return GoogleNameSetting;
  }

  revalidate(): Promise<void> {
    // This method's existence signals to the adapter that this is a remote-style provider.
    // The actual fetching is always done in getEvents.
    return Promise.resolve();
  }

  async createLinkedNote(
    event: OFCEvent,
    instanceDate?: string,
    templateContentOverride?: string
  ): Promise<TFile | null> {
    return createLinkedNoteForProvider({
      app: this.plugin.app,
      event,
      calendarId: this.source.id,
      calendarName: this.source.name,
      linkedNoteIndex: this.linkedNoteIndex,
      instanceDate,
      templateContentOverride
    });
  }
}
