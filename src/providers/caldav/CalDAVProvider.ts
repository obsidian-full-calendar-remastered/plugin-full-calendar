import ical from 'ical.js';
import { TFile } from 'obsidian';
import { OFCEvent, EventLocation } from '../../types';
import { getEventsFromICS } from '../ics/ics';
import { eventToIcs } from '../ics/formatter';
import {
  CalendarProvider,
  CalendarProviderCapabilities,
  SyncKeyProvider,
  TaskBacklogInfo,
  TaskBacklogItem,
  TaskBacklogProvider
} from '../Provider';
import { EventHandle, FCReactComponent } from '../typesProvider';
import {
  CalDAVProviderConfig,
  CalDAVTaskCalendarInfo,
  CalDAVTaskInboxItem
} from './types/typesCalDAV';
import FullCalendarPlugin from '../../main';
import { PluginState } from '../../core/PluginState';
import { createBasicAuthHeader } from './auth/auth_caldav';
import { LinkedNoteIndex } from '../utils/LinkedNoteIndex';
import { CredentialStore } from '../../features/credentials/CredentialStore';
import { createLinkedNoteForProvider } from '../../features/linked-notes/linkedNotes';
import { isTask } from '../../types/tasks';
import { canonCollection, fetchCalendarInfo } from './client/helper_caldav';
import {
  doRequest,
  fetchAllVTodoObjects,
  fetchCalendarObjects,
  fetchVCalendar,
  getUidFromHref,
  putVCalendar,
  resolveEventObjectUrl
} from './client/caldavClient';
import { obsidianFetch } from './obsidian-fetch_caldav';
import {
  createRandomUid,
  encodeCalDAVTaskId,
  parseCalDAVTaskId,
  taskToLinkedNoteEvent
} from './parser/taskParser';
import {
  buildOverrideEventData,
  deleteRecurrenceOverrideInVCalendar,
  updateRecurrenceOverrideInVCalendar,
  updateRecurringMasterInVCalendar
} from './parser/recurrenceOverrides';
import { updateLinkedTaskNoteDates } from './services/caldavLinkedNoteService';
import { CalDAVTaskService } from './services/CalDAVTaskService';
import { CalDAVConfigProps, CalDAVConfigWrapper, CalDAVSettingRow } from './ui/CalDAVSettingRow';
import { createVTodoCalendar, updateVTodoCalendar } from './vtodo';

export {
  canonCollection,
  createRandomUid,
  encodeCalDAVTaskId,
  fetchAllVTodoObjects,
  parseCalDAVTaskId
};
export type { CalDAVTaskCalendarInfo, CalDAVTaskInboxItem };

export class CalDAVProvider
  implements CalendarProvider<CalDAVProviderConfig>, SyncKeyProvider, TaskBacklogProvider
{
  static readonly type: string = 'caldav';
  static readonly displayName: string = 'CalDAV';

  static getConfigurationComponent(): FCReactComponent<CalDAVConfigProps> {
    return CalDAVConfigWrapper;
  }

  private plugin: FullCalendarPlugin;
  protected source: CalDAVProviderConfig;
  public readonly linkedNoteIndex: LinkedNoteIndex;
  private taskService: CalDAVTaskService;
  private supportsVTodo = true;

  readonly type: string = 'caldav';
  readonly displayName: string = 'CalDAV';
  readonly isRemote = true;
  readonly loadPriority: number = 110;
  readonly supportsSecondStage: boolean = true;

  constructor(source: CalDAVProviderConfig, plugin: FullCalendarPlugin) {
    this.plugin = plugin;
    this.source = source;
    this.linkedNoteIndex = new LinkedNoteIndex(plugin.app, source.id);
    this.taskService = new CalDAVTaskService(source, plugin, this.linkedNoteIndex, () =>
      this.getPassword()
    );
  }

  protected getPassword(): string | null {
    return CredentialStore.getCalDAVPassword(this.source.id);
  }

  initialize(): void {
    this.linkedNoteIndex.initialize();
  }

  teardown(): void {
    this.linkedNoteIndex.destroy();
  }

  async createLinkedNote(
    event: OFCEvent,
    instanceDate?: string,
    templateContentOverride?: string
  ): Promise<TFile | null> {
    const file = await createLinkedNoteForProvider({
      app: this.plugin.app,
      event,
      calendarId: this.source.id,
      calendarName: this.source.name,
      linkedNoteIndex: this.linkedNoteIndex,
      instanceDate,
      templateContentOverride
    });
    if (file && isTask(event)) {
      await updateLinkedTaskNoteDates(this.plugin.app, this.linkedNoteIndex, event, file);
    }
    return file;
  }

  async createLinkedNoteForTask(task: CalDAVTaskInboxItem): Promise<TFile | null> {
    return this.createLinkedNote(taskToLinkedNoteEvent(task));
  }

  getTaskInboxCalendarInfo(): CalDAVTaskCalendarInfo {
    return this.taskService.getTaskInboxCalendarInfo();
  }

  getTaskBacklogInfo(): TaskBacklogInfo {
    return this.taskService.getTaskBacklogInfo();
  }

  getCapabilities(): CalendarProviderCapabilities {
    return {
      canCreate: true,
      canEdit: true,
      canDelete: true,
      supportsAlarms: true,
      supportsMultiDay: true,
      supportsTaskMultiDay: false,
      supportsRecurrence: true,
      supportsRecurringTasks: false,
      ownsRecurringInstanceOverrides: true,
      taskSupport: this.supportsVTodo ? 'optional' : 'none'
    };
  }

  getEventHandle(event: OFCEvent): EventHandle | null {
    const context = {
      uid: event.uid,
      recurrenceId: event.recurrenceId
    };
    if (event.caldavHref) {
      return { persistentId: event.caldavHref, ...context };
    }
    return event.uid ? { persistentId: event.uid, ...context } : null;
  }

  computeSyncKey(event: OFCEvent): string {
    if (event.type === 'rrule' && event.id) {
      return event.id;
    }
    if (event.uid && event.recurrenceId) {
      return `${event.uid}::${event.recurrenceId}`;
    }
    return event.uid || JSON.stringify(event);
  }

  async getEvents(range?: { start: Date; end: Date }): Promise<[OFCEvent, EventLocation | null][]> {
    // Validate collection URL using PROPFIND instead of regex
    const { isCalendar: isValid, supportedComponents } = await fetchCalendarInfo(
      this.source.homeUrl,
      {
        username: this.source.username,
        password: this.getPassword() ?? undefined
      }
    );

    if (!isValid) {
      const message = `[CalDAVProvider] Invalid collection URL or not a calendar: ${this.source.homeUrl}`;
      console.error(message);
      throw new Error(message);
    }

    // Per RFC 4791 §5.2.3, omitting supported-calendar-component-set means all components are supported.
    this.supportsVTodo =
      !supportedComponents ||
      supportedComponents.length === 0 ||
      supportedComponents.includes('VTODO');

    let start: Date;
    let end: Date;

    if (range && range.start && range.end) {
      start = new Date(range.start);
      end = new Date(range.end);
    } else {
      const now = new Date();
      start = new Date(now);
      start.setFullYear(now.getFullYear() - 1);
      end = new Date(now);
      end.setFullYear(now.getFullYear() + 1);
    }

    try {
      const icsList = await fetchCalendarObjects(
        this.source.homeUrl,
        start,
        end,
        this.source.username,
        this.getPassword() ?? undefined
      );
      const parsedEvents: OFCEvent[] = [];
      let parseFailures = 0;

      for (const { ics, etag, href } of icsList) {
        try {
          const events = getEventsFromICS(ics).map(ev => {
            if (etag) ev.etag = etag.replace(/"/g, ''); // standard ETag usually has quotes
            if (href) {
              ev.caldavHref = href;
            }
            return ev;
          });
          parsedEvents.push(...events);
        } catch {
          parseFailures += 1;
        }
      }

      if (parseFailures > 0) {
        console.warn(`[CalDAVProvider] Skipped ${parseFailures} malformed ICS payload(s).`);
      }

      await Promise.all(
        parsedEvents
          .filter(isTask)
          .map(event => updateLinkedTaskNoteDates(this.plugin.app, this.linkedNoteIndex, event))
      );

      return parsedEvents.map(ev => {
        const linkedFile = this.linkedNoteIndex.resolveLinkedFile(ev);
        const location = linkedFile
          ? { file: { path: linkedFile.path }, lineNumber: undefined }
          : null;
        return [ev, location];
      });
    } catch (err) {
      console.error('[CalDAVProvider] Failed to fetch events.', err);
      const errorMessage = err instanceof Error ? err.message : String(err);
      throw new Error(`Failed to fetch events from CalDAV server: ${errorMessage}`, { cause: err });
    }
  }

  async refreshUndatedTasks(): Promise<CalDAVTaskInboxItem[]> {
    return this.taskService.refreshUndatedTasks();
  }

  async refreshTaskBacklogItems(): Promise<TaskBacklogItem[]> {
    return this.taskService.refreshTaskBacklogItems();
  }

  async getUndatedTasks(): Promise<CalDAVTaskInboxItem[]> {
    return this.taskService.getUndatedTasks();
  }

  async getTaskBacklogItems(): Promise<TaskBacklogItem[]> {
    return this.taskService.getTaskBacklogItems();
  }

  async createTaskBacklogItem(title: string): Promise<TaskBacklogItem> {
    return this.taskService.createTaskBacklogItem(title);
  }

  async deleteTaskBacklogItem(taskId: string): Promise<void> {
    return this.taskService.deleteTaskBacklogItem(taskId);
  }

  async setTaskBacklogItemComplete(taskId: string, isDone: boolean): Promise<boolean> {
    return this.taskService.setTaskBacklogItemComplete(taskId, isDone);
  }

  async openTaskBacklogItem(taskId: string): Promise<void> {
    return this.taskService.openTaskBacklogItem(taskId);
  }

  async createTask(title: string): Promise<CalDAVTaskInboxItem> {
    return this.taskService.createTask(title);
  }

  async createEvent(event: OFCEvent): Promise<[OFCEvent, EventLocation | null]> {
    if (isTask(event)) {
      if (!this.supportsVTodo) {
        throw new Error('This CalDAV calendar does not support tasks (VTODO).');
      }
      if (event.type === 'recurring' || event.type === 'rrule') {
        throw new Error('Recurring CalDAV tasks are not supported on event calendars.');
      }
    }

    // 1. Ensure event has a UID
    if (!event.uid) {
      event.uid = createRandomUid();
    }
    const uid = event.uid;

    // 2. Convert to ICS
    const icsContent = isTask(event) ? createVTodoCalendar(event, uid) : eventToIcs(event);

    // 3. PUT to server
    const url = `${canonCollection(this.source.homeUrl)}${uid}.ics`;

    await this.doRequest(url, {
      method: 'PUT',
      headers: {
        'Content-Type': 'text/calendar; charset=utf-8',
        'If-None-Match': '*' // Prevent overwriting if it somehow exists
      },
      body: icsContent
    });

    return [event, null];
  }

  async updateEvent(
    handle: EventHandle,
    oldEvent: OFCEvent,
    newEvent: OFCEvent
  ): Promise<EventLocation | null> {
    const href = handle.persistentId;
    if (!newEvent.uid) {
      newEvent.uid = oldEvent.uid || getUidFromHref(href);
    }

    const url = this.resolveEventObjectUrl(href);
    if (oldEvent.recurrenceId && oldEvent.uid) {
      if (isTask(newEvent) || isTask(oldEvent)) {
        throw new Error(
          'Converting or updating a single recurring CalDAV instance as a task is not supported.'
        );
      }
      const vcalendar = await fetchVCalendar(
        url,
        this.source.username,
        this.getPassword() ?? undefined
      );
      updateRecurrenceOverrideInVCalendar(vcalendar, oldEvent, newEvent);
      await putVCalendar(url, vcalendar, this.source.username, this.getPassword() ?? undefined);
      delete newEvent.etag;
      this.invalidateSiblingEtags(oldEvent.uid);
      return null;
    }

    const extractFreshEtag = (response: Response | undefined): string | undefined => {
      const rawEtag = response?.headers?.get?.('etag') || response?.headers?.get?.('ETag');
      if (!rawEtag) return undefined;
      const trimmed = rawEtag.trim();
      // RFC 9110 §13.1.1: If-Match requires strong comparison; weak ETags (W/"...") fail with 412.
      if (/^W\//i.test(trimmed)) return undefined;
      const unquoted = trimmed.replace(/^"+|"+$/g, '');
      return unquoted || undefined;
    };

    // Preserve the component type of imported tasks. The generic event formatter emits
    // VEVENT even for tasks, which caused an edited VTODO to become an all-day event.
    let icsContent: string;
    let effectiveEtag: string | undefined = oldEvent.etag;
    if (isTask(newEvent)) {
      if (!this.supportsVTodo) {
        throw new Error('This CalDAV calendar does not support tasks (VTODO).');
      }
      if (isTask(oldEvent)) {
        const response = await this.doRequest(url, { method: 'GET' });
        effectiveEtag = extractFreshEtag(response);
        const originalIcs = await response.text();
        icsContent = updateVTodoCalendar(originalIcs, newEvent.uid, oldEvent, newEvent);
      } else {
        if (
          oldEvent.type === 'recurring' ||
          oldEvent.type === 'rrule' ||
          newEvent.type === 'recurring' ||
          newEvent.type === 'rrule'
        ) {
          throw new Error('Converting a recurring CalDAV event into a task is not supported.');
        }
        // This is an explicit VEVENT → VTODO conversion, so there is no VTODO in
        // the original resource for updateVTodoCalendar() to patch.
        icsContent = createVTodoCalendar(newEvent, newEvent.uid);
      }
    } else if (
      (oldEvent.type === 'rrule' || oldEvent.type === 'recurring') &&
      (newEvent.type === 'rrule' || newEvent.type === 'recurring')
    ) {
      const response = await this.doRequest(url, { method: 'GET' });
      effectiveEtag = extractFreshEtag(response);
      const originalIcs = await response.text();
      icsContent = updateRecurringMasterInVCalendar(originalIcs, oldEvent, newEvent);
    } else {
      icsContent = eventToIcs(newEvent);
    }

    // PUT to update; refresh or clear cached ETag so consecutive edits never send a stale If-Match.
    const putResponse = await this.doRequest(url, {
      method: 'PUT',
      headers: {
        'Content-Type': 'text/calendar; charset=utf-8',
        ...(effectiveEtag ? { 'If-Match': `"${effectiveEtag}"` } : {})
      },
      body: icsContent
    });
    const updatedEtag = extractFreshEtag(putResponse);
    if (updatedEtag) {
      newEvent.etag = updatedEtag;
    } else {
      delete newEvent.etag;
      this.invalidateSiblingEtags(newEvent.uid);
    }

    if (isTask(newEvent)) {
      await updateLinkedTaskNoteDates(this.plugin.app, this.linkedNoteIndex, newEvent);
    }

    return null;
  }

  async deleteEvent(handle: EventHandle): Promise<void> {
    const url = this.resolveEventObjectUrl(handle.persistentId);

    if (handle.uid && handle.recurrenceId) {
      const vcalendar = await fetchVCalendar(
        url,
        this.source.username,
        this.getPassword() ?? undefined
      );
      deleteRecurrenceOverrideInVCalendar(vcalendar, handle.uid, handle.recurrenceId);
      await putVCalendar(url, vcalendar, this.source.username, this.getPassword() ?? undefined);
      this.invalidateSiblingEtags(handle.uid);
      return;
    }

    await this.doRequest(url, {
      method: 'DELETE'
    });
  }

  public ownsTaskId(taskId: string): boolean {
    return this.taskService.ownsTaskId(taskId);
  }

  async validateTaskSchedule(
    taskId: string,
    date: Date
  ): Promise<{ isValid: boolean; reason?: string }> {
    const provider = this as CalendarProvider<CalDAVProviderConfig>;
    return this.taskService.validateTaskSchedule(
      taskId,
      date,
      provider.canBeScheduledAt?.bind(this)
    );
  }

  async scheduleTask(taskId: string, date: Date, allDay = true): Promise<void> {
    return this.taskService.scheduleTask(taskId, date, allDay);
  }

  async unscheduleTask(taskId: string): Promise<void> {
    return this.taskService.unscheduleTask(taskId);
  }

  async createInstanceOverride(
    masterEvent: OFCEvent,
    instanceDate: string,
    newEventData: OFCEvent
  ): Promise<[OFCEvent, EventLocation | null]> {
    if (isTask(masterEvent) || isTask(newEventData)) {
      // RFC 4791 §4.1 forbids mixing VEVENT overrides into a VTODO calendar object resource.
      throw new Error('Single-instance overrides for recurring CalDAV tasks are not supported.');
    }
    if (!masterEvent.uid) {
      throw new Error('Cannot create override: Master event has no UID.');
    }
    const handle = this.getEventHandle(masterEvent);
    if (!handle) {
      throw new Error('Cannot create override: Master event has no CalDAV object reference.');
    }
    const url = this.resolveEventObjectUrl(handle.persistentId);

    const headers: Record<string, string> = {};
    const authHeader = createBasicAuthHeader(this.source.username, this.getPassword() ?? undefined);
    if (authHeader) {
      headers['Authorization'] = authHeader;
    }

    const res = await obsidianFetch(url, { method: 'GET', headers });
    if (res.status >= 300) {
      throw new Error(`Failed to fetch original event for override: ${res.status}`);
    }
    const originalIcs = await res.text();

    const jcal = ical.parse(originalIcs);
    const vcalendar = new ical.Component(jcal);

    const { overrideEventData, overrideVEvent } = buildOverrideEventData(
      masterEvent,
      instanceDate,
      newEventData
    );

    vcalendar.addSubcomponent(overrideVEvent);

    const newIcsContent = (vcalendar as unknown as { toString(): string }).toString();

    const putResponse = await this.doRequest(url, {
      method: 'PUT',
      headers: {
        'Content-Type': 'text/calendar; charset=utf-8'
      },
      body: newIcsContent
    });
    const rawPutEtag = putResponse?.headers?.get?.('etag') || putResponse?.headers?.get?.('ETag');
    if (rawPutEtag && !/^W\//i.test(rawPutEtag.trim())) {
      overrideEventData.etag = rawPutEtag.trim().replace(/^"+|"+$/g, '') || overrideEventData.etag;
    }
    this.invalidateSiblingEtags(masterEvent.uid);

    return [overrideEventData, null];
  }

  private invalidateSiblingEtags(uid: string | undefined): void {
    if (!uid) return;
    try {
      const entries = PluginState.getCache()?.store?.getAllEvents?.() ?? [];
      for (const entry of entries) {
        if (entry.calendarId === this.source.id && entry.event.uid === uid && entry.event.etag) {
          delete entry.event.etag;
        }
      }
    } catch {
      // Cache may not be initialized in standalone provider unit tests.
    }
  }

  protected async doRequest(url: string, options: RequestInit): Promise<Response> {
    return doRequest(url, options, this.source.username, this.getPassword() ?? undefined);
  }

  protected resolveEventObjectUrl(persistentId: string): string {
    return resolveEventObjectUrl(this.source.homeUrl, persistentId);
  }

  // Boilerplate methods for the provider interface.
  revalidate(): Promise<void> {
    return Promise.resolve();
  }

  getConfigurationComponent(): FCReactComponent<CalDAVConfigProps> {
    return CalDAVConfigWrapper;
  }
  getSettingsRowComponent(): FCReactComponent<{
    source: Partial<import('../../types').CalendarInfo>;
  }> {
    return CalDAVSettingRow;
  }
}
