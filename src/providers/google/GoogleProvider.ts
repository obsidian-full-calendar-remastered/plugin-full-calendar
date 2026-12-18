import { PluginState } from '../../core/PluginState';
import { DateTime } from 'luxon';
import { OFCEvent, EventLocation, validateEvent } from '../../types';
import FullCalendarPlugin from '../../main';
import {
  fromGoogleEvent,
  toGoogleEvent,
  toGoogleEventPatch,
  toGoogleRecurrence,
  carryOverGoogleRecurrenceLines,
  hasGoogleSeriesTimingChanged,
  formatGoogleDateTime,
  isValidHexColor,
  GoogleEventLike
} from './parser/parser_gcal';
import { makeAuthenticatedRequest, GoogleApiError } from './auth/request';
import {
  hasGoogleExtendedPropertiesChanged,
  mergeGooglePrivatePropertiesForPatch
} from './parser/googleExtendedProperties';

import { CalendarProvider, CalendarProviderCapabilities, SyncKeyProvider } from '../Provider';
import {
  EventHandle,
  FCReactComponent,
  ProviderConfigContext,
  ProviderSettingsRowProps
} from '../typesProvider';
import { GoogleProviderConfig } from './typesGCal';
import { t } from '../../features/i18n/i18n';

import { GoogleConfigComponent } from './ui/GoogleConfigComponent';
import * as React from 'react';
import { ObsidianInterface } from '../../ObsidianAdapter';
import { GoogleAuthManager } from './auth/GoogleAuthManager';
import { LinkedNoteIndex } from '../utils/LinkedNoteIndex';
import { TFile } from 'obsidian';
import { createLinkedNoteForProvider } from '../../features/linked-notes/linkedNotes';
import { toSeriesLocalDate } from '../../utils/eventTimeUtils';

// Settings row component for Google Provider
const GoogleNameSetting: React.FC<ProviderSettingsRowProps> = ({ source, onSourceChange }) => {
  const gSource = source as Partial<GoogleProviderConfig>;
  const calendarId = gSource?.calendarId || '';
  const useEventColors = Boolean(gSource?.useEventColors);

  return React.createElement(
    'div',
    { className: 'setting-item-control ofc-gcal-setting-row' },
    React.createElement('input', {
      disabled: true,
      type: 'text',
      value: calendarId,
      className: 'ofc-setting-input'
    }),
    onSourceChange &&
      React.createElement(
        'label',
        {
          className: 'ofc-gcal-color-toggle',
          title: t('google.settings.useEventColors.tooltip')
        },
        React.createElement('input', {
          type: 'checkbox',
          checked: useEventColors,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
            onSourceChange({ useEventColors: e.target.checked })
        }),
        React.createElement('span', {}, t('google.settings.useEventColors.label'))
      )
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
  private cachedLabelColors: Map<string, string> = new Map();
  public readonly linkedNoteIndex: LinkedNoteIndex;

  // Instance properties remain
  readonly type = 'google';
  readonly displayName = 'Google Calendar';
  readonly isRemote = true;
  readonly loadPriority = 120;
  readonly supportsSecondStage = true;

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

  onCacheReset(): void {
    this.cachedLabelColors.clear();
  }

  getCapabilities(): CalendarProviderCapabilities {
    return {
      canCreate: true,
      canEdit: true,
      canDelete: true,
      supportsAlarms: true,
      supportsMultiDay: true,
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
          // `originalStartTime.dateTime` is an absolute instant; take its date in the master's
          // series zone (which `interop.ts` expands in), falling back to the instance's zone.
          const explicitZone = gEvent.originalStartTime.timeZone;
          const parsedOriginal = DateTime.fromISO(gEvent.originalStartTime.dateTime, {
            setZone: true
          });
          const ownZoned = explicitZone ? parsedOriginal.setZone(explicitZone) : parsedOriginal;
          skipDate = toSeriesLocalDate(
            ownZoned.isValid ? ownZoned : parsedOriginal,
            masterTimeZoneMap.get(parentId) ?? explicitZone
          );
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

    const useEventColors = Boolean(this.source.useEventColors);
    let labelColors = new Map(this.cachedLabelColors);
    const hasUncachedLabel =
      useEventColors &&
      allItems.some(item => Boolean(item.eventLabelId && !labelColors.has(item.eventLabelId)));
    if (hasUncachedLabel) {
      try {
        const calData = await makeAuthenticatedRequest<{
          labelProperties?: {
            eventLabels?: { id?: string; backgroundColor?: string }[];
          };
        }>(
          token,
          `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(this.source.calendarId)}`
        );
        const fetchedColors = new Map<string, string>();
        for (const label of calData?.labelProperties?.eventLabels ?? []) {
          if (label.id && isValidHexColor(label.backgroundColor)) {
            fetchedColors.set(label.id, label.backgroundColor.trim());
          }
        }
        this.cachedLabelColors = fetchedColors;
        labelColors = fetchedColors;
      } catch {
        // Custom labels are optional; keep previously cached labelColors on transient error
      }
    }

    // Remove convertEvent logic; just validate and return events
    const tuples: ([OFCEvent, EventLocation | null] | null)[] = allItems.map(
      (gEvent: GoogleEventLike) => {
        const rawEvent = fromGoogleEvent(gEvent, { useEventColors, labelColors });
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

    const rawEvent = fromGoogleEvent(createdGEvent, {
      useEventColors: Boolean(this.source.useEventColors),
      labelColors: this.cachedLabelColors
    });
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
      const body = toGoogleEventPatch(newEventData, oldEventData.timezone);

      let currentEvent: GoogleEventLike | undefined;
      const getCurrentEvent = async (): Promise<GoogleEventLike> =>
        (currentEvent ??= await makeAuthenticatedRequest<GoogleEventLike>(token, url, 'GET'));

      // PUT replaces the whole event resource (attendees, conferencing, colorId, other
      // integrations' extended properties). Use PATCH and only send fields we mean to change.
      if (!hasGoogleExtendedPropertiesChanged(oldEventData, newEventData)) {
        delete body.extendedProperties;
      } else {
        // Read the current private map and merge only our changed keys so other
        // integrations' private properties survive intact.
        const current = await getCurrentEvent();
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

      // `recurrence` is replaced wholesale on PATCH, and we only serialize the RRULE. Never let a
      // series edit wipe server-side EXDATE/RDATE lines (e.g. occurrences deleted from a PIM
      // client or the Google web UI, #462): omit `recurrence` when neither the rule nor the
      // occurrence timing changed, otherwise carry the server lines over (re-anchoring EXDATEs).
      // Note: `oldRecurrence` uses the same UNTIL reference zone as `toGoogleEventPatch`, so a
      // zone-only change on an UNTIL rule registers as a rule change (harmless: carry path).
      if (Array.isArray(body.recurrence)) {
        const newRecurrence = body.recurrence as string[];
        const oldRecurrence = toGoogleRecurrence(oldEventData, oldEventData.timezone);
        const ruleUnchanged =
          oldRecurrence.length === newRecurrence.length &&
          oldRecurrence.every((line, i) => line === newRecurrence[i]);
        if (ruleUnchanged && !hasGoogleSeriesTimingChanged(oldEventData, newEventData)) {
          delete body.recurrence;
        } else {
          body.recurrence = [
            ...newRecurrence,
            ...carryOverGoogleRecurrenceLines(
              (await getCurrentEvent()).recurrence ?? [],
              oldEventData,
              newEventData
            )
          ];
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

  /**
   * Cancels one occurrence of a Google recurring series.
   *
   * Per Google Calendar API v3, `recurringEventId` is read-only on `events.insert`, so the
   * occurrence is resolved via `GET /events/{masterId}/instances` and removed with
   * `DELETE /events/{instanceId}` (Google then stores the cancelled exception itself).
   * An occurrence that no longer exists (already cancelled or excluded via `EXDATE`, e.g. by
   * a PIM client) is treated as successfully cancelled, so the delete is idempotent.
   */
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

    const targetInstance = await this.findRecurringInstance(token, parentEvent, instanceDate);
    if (!targetInstance?.id) {
      // Already cancelled or excluded server-side (e.g. EXDATE written by a PIM client).
      console.warn(
        `Full Calendar: No live Google instance of "${parentEvent.title}" on ${instanceDate}; treating it as already cancelled.`
      );
      return;
    }

    try {
      await makeAuthenticatedRequest(
        token,
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(this.source.calendarId)}/events/${encodeURIComponent(targetInstance.id)}`,
        'DELETE'
      );
    } catch (e) {
      // 404/410: deleted concurrently (e.g. from another client) - the goal state is reached.
      if (e instanceof GoogleApiError && (e.status === 404 || e.status === 410)) {
        return;
      }
      throw e;
    }
  }

  /**
   * Resolves the concrete (non-cancelled) Google instance of `masterEvent` whose ORIGINAL slot
   * is `instanceDate`, via `GET /events/{masterId}/instances`. Matching is strict because the
   * result drives destructive calls (`DELETE`/`PATCH`): an exception moved onto `instanceDate`
   * from another slot, or an instance of a different day, is never returned.
   */
  private async findRecurringInstance(
    token: string,
    masterEvent: OFCEvent,
    instanceDate: string
  ): Promise<GoogleEventLike | undefined> {
    if (!masterEvent.uid) {
      return undefined;
    }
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
    if (masterEvent.allDay) {
      return items.find(item => item.originalStartTime?.date === instanceDate);
    }

    // Prefer the exact original instant; otherwise accept only an unambiguous instance whose
    // original slot falls on `instanceDate` in the series zone (tolerates a server-side time
    // shift of the whole series, never a different day).
    const expectedMillis = expectedTimedOriginalIso
      ? DateTime.fromISO(expectedTimedOriginalIso).toMillis()
      : NaN;
    const sameDay = items.filter(item => {
      const original = item.originalStartTime?.dateTime;
      if (!original) return false;
      const parsed = DateTime.fromISO(original, { setZone: true });
      return toSeriesLocalDate(parsed, masterEvent.timezone) === instanceDate;
    });
    return (
      sameDay.find(
        item =>
          DateTime.fromISO(item.originalStartTime?.dateTime ?? '').toMillis() === expectedMillis
      ) ?? (sameDay.length === 1 ? sameDay[0] : undefined)
    );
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
    const targetInstance = await this.findRecurringInstance(token, masterEvent, instanceDate);

    if (!targetInstance?.id) {
      throw new Error(
        `Could not locate Google Calendar recurring instance for "${masterEvent.title}" on ${instanceDate}.`
      );
    }

    const body = toGoogleEventPatch(newEventData);
    delete body.recurrence;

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

    const rawEvent = fromGoogleEvent(updatedGEvent, {
      useEventColors: Boolean(this.source.useEventColors),
      labelColors: this.cachedLabelColors
    });
    if (!rawEvent) {
      throw new Error('Could not parse Google API response after creating instance override.');
    }
    if (
      Boolean(this.source.useEventColors) &&
      !rawEvent.eventColor &&
      !updatedGEvent.colorId &&
      !updatedGEvent.eventLabelId &&
      masterEvent.eventColor
    ) {
      rawEvent.eventColor = masterEvent.eventColor;
    }
    return [rawEvent, null];
  }

  getConfigurationComponent(): FCReactComponent<GoogleConfigProps> {
    return createGoogleConfigWrapper(this.plugin);
  }

  getSettingsRowComponent(): FCReactComponent<ProviderSettingsRowProps> {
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
