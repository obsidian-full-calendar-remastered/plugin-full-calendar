import { CalendarProvider, isCanonicalTitleProvider, isSyncKeyProvider } from './Provider';
import { OFCEvent } from '../types';
import EventCache from '../core/EventCache';

export class IdentifierMapManager {
  private pkCounter = 0;
  private identifierToSessionIdMap = new Map<string, string>();
  private sessionIdToIdentifierMap = new Map<string, string>();

  constructor(
    private getCache: () => EventCache | null,
    private getInstance: (id: string) => CalendarProvider<unknown> | undefined
  ) {}

  public normalizePersistentId(id: string): string {
    return id.replace(/\\/g, '/');
  }

  public resolveSessionIdFromStoreFallback(
    calendarId: string,
    persistentId: string,
    eventHint?: OFCEvent
  ): string | null {
    const cache = this.getCache();
    if (!cache) {
      return null;
    }

    const normalizedPersistentId = this.normalizePersistentId(persistentId);
    const normalizedEventUid = eventHint?.uid ? this.normalizePersistentId(eventHint.uid) : null;

    const eventsInCalendar = cache.store.getEventsInCalendar(calendarId);

    const matchesPersistentId = (stored: {
      event: OFCEvent;
      location: { path: string; lineNumber: number | undefined } | null;
    }) => {
      const uid = stored.event.uid ? this.normalizePersistentId(stored.event.uid) : null;
      const caldavHref = stored.event.caldavHref
        ? this.normalizePersistentId(stored.event.caldavHref)
        : null;
      const locationPath =
        stored.location?.path && stored.location.lineNumber === undefined
          ? this.normalizePersistentId(stored.location.path)
          : null;
      return (
        uid === normalizedPersistentId ||
        caldavHref === normalizedPersistentId ||
        locationPath === normalizedPersistentId
      );
    };

    const matchesHintShape = (stored: { event: OFCEvent }) => {
      if (!eventHint) return true;
      const hintRecurrenceId = eventHint.recurrenceId ?? undefined;
      const storedRecurrenceId = stored.event.recurrenceId ?? undefined;
      const hintIsMaster = eventHint.type === 'rrule' || eventHint.type === 'recurring';
      const storedIsMaster = stored.event.type === 'rrule' || stored.event.type === 'recurring';
      return hintRecurrenceId === storedRecurrenceId && hintIsMaster === storedIsMaster;
    };

    const byPersistentId =
      eventsInCalendar.find(stored => matchesPersistentId(stored) && matchesHintShape(stored)) ??
      eventsInCalendar.find(stored => matchesPersistentId(stored));

    if (byPersistentId) {
      return byPersistentId.id;
    }

    if (normalizedEventUid) {
      const matchesUid = (stored: { event: OFCEvent }) => {
        const uid = stored.event.uid ? this.normalizePersistentId(stored.event.uid) : null;
        return uid === normalizedEventUid;
      };
      const byEventUid =
        eventsInCalendar.find(stored => matchesUid(stored) && matchesHintShape(stored)) ??
        eventsInCalendar.find(stored => matchesUid(stored));
      if (byEventUid) {
        return byEventUid.id;
      }
    }

    return null;
  }

  public repairMappingFromStore(calendarId: string, sessionId: string): void {
    const cache = this.getCache();
    if (!cache) {
      return;
    }

    const details = cache.store.getEventDetails(sessionId);
    if (!details) {
      return;
    }

    this.addMapping(details.event, calendarId, sessionId);
  }

  public generateId(): string {
    return `${this.pkCounter++}`;
  }

  public getSessionIdSync(globalIdentifier: string): string | null {
    return this.identifierToSessionIdMap.get(globalIdentifier) || null;
  }

  public getSessionId(globalIdentifier: string): Promise<string | null> {
    return Promise.resolve(this.getSessionIdSync(globalIdentifier));
  }

  public getGlobalIdentifier(event: OFCEvent, calendarId: string): string | null {
    const instance = this.getInstance(calendarId);
    if (!instance) {
      console.warn(`Could not find provider instance for calendar ID ${calendarId}`);
      return null;
    }

    if (isSyncKeyProvider(instance)) {
      const key = instance.computeSyncKey(event);
      if (key) {
        return `${calendarId}::${key}`;
      }
    }

    const handle = instance.getEventHandle(event);
    if (!handle) {
      return null;
    }
    return `${calendarId}::${handle.persistentId}`;
  }

  public computeSyncKeyForEvent(event: OFCEvent, calendarId: string): string | null {
    return this.getGlobalIdentifier(event, calendarId);
  }

  public getCanonicalTitle(event: OFCEvent, calendarId: string): string {
    const instance = this.getInstance(calendarId);
    if (instance && isCanonicalTitleProvider(instance)) {
      return instance.getCanonicalTitle(event);
    }

    return event.title;
  }

  public buildMap(store: {
    getAllEvents(): { event: OFCEvent; calendarId: string; id: string }[];
  }): void {
    const cache = this.getCache();
    if (!cache) return;
    this.identifierToSessionIdMap.clear();
    this.sessionIdToIdentifierMap.clear();
    const allEvents = store.getAllEvents();
    for (const storedEvent of allEvents) {
      this.addMapping(storedEvent.event, storedEvent.calendarId, storedEvent.id);
    }
  }

  public addMapping(event: OFCEvent, calendarId: string, sessionId: string): void {
    const globalIdentifier = this.getGlobalIdentifier(event, calendarId);
    if (!globalIdentifier) {
      this.removeMapping(sessionId);
      return;
    }

    const existingGlobalId = this.sessionIdToIdentifierMap.get(sessionId);
    if (
      existingGlobalId &&
      existingGlobalId !== globalIdentifier &&
      this.identifierToSessionIdMap.get(existingGlobalId) === sessionId
    ) {
      this.identifierToSessionIdMap.delete(existingGlobalId);
    }

    const prevSessionOwner = this.identifierToSessionIdMap.get(globalIdentifier);
    if (prevSessionOwner && prevSessionOwner !== sessionId) {
      this.sessionIdToIdentifierMap.delete(prevSessionOwner);
    }

    this.identifierToSessionIdMap.set(globalIdentifier, sessionId);
    this.sessionIdToIdentifierMap.set(sessionId, globalIdentifier);
  }

  public removeMapping(sessionId: string): void {
    const globalIdentifier = this.sessionIdToIdentifierMap.get(sessionId);
    if (globalIdentifier) {
      if (this.identifierToSessionIdMap.get(globalIdentifier) === sessionId) {
        this.identifierToSessionIdMap.delete(globalIdentifier);
      }
      this.sessionIdToIdentifierMap.delete(sessionId);
    }
  }

  public clear(): void {
    this.identifierToSessionIdMap.clear();
    this.sessionIdToIdentifierMap.clear();
  }
}
