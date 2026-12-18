import { TFile } from 'obsidian';
import { OFCEvent, EventLocation } from '../../types';
import EventStore, { StoredEvent } from '../EventStore';
import { EventEnhancer } from '../EventEnhancer';
import { TimeEngine } from '../TimeEngine';
import { CacheEntry } from './types';
import { LoadDebugProfiler } from '../../utils/LoadDebugProfiler';
import { areEventsEqual } from './areEventsEqual';
import { yieldIfFrameBudgetExceeded } from '../../utils/async';

export interface CacheContext {
  store: EventStore;
  enhancer: EventEnhancer;
  timeEngine: TimeEngine;
  isBulkUpdating: () => boolean;
  setBulkUpdating: (val: boolean) => void;
  beginBulkUpdate?: () => (() => void) | void;
  endBulkUpdate?: () => void;
  getResetGeneration?: () => number;
  flushUpdateQueue: (toRemove: string[], toAdd: CacheEntry[], affectedCalendars?: string[]) => void;
  generateId: () => string;
  computeSyncKey: (event: OFCEvent, calendarId: string) => string | null;
  getSessionIdSync?: (globalIdentifier: string) => string | null;
  fileExists?: (path: string) => boolean;
  resolveSessionId?: (
    calendarId: string,
    persistentId: string,
    eventHint?: OFCEvent
  ) => Promise<string | null>;
  putStoredEvent: (params: {
    id: string;
    calendarId: string;
    event: OFCEvent;
    location: EventLocation | null;
    skipMapping?: boolean;
  }) => void;
  deleteStoredEvent: (id: string) => boolean;
  reassertMapping: (event: OFCEvent, calendarId: string, id: string) => void;
  updateQueue: { toRemove: Set<string>; toAdd: Map<string, CacheEntry> };
}

function normalizeLocationForCompare(
  loc: { path?: string; file?: { path: string }; lineNumber?: number } | null | undefined
): { path: string; lineNumber: number | undefined } | null {
  if (!loc) return null;
  const rawPath = loc.file?.path ?? loc.path;
  if (!rawPath) return null;
  return { path: rawPath.replace(/\\/g, '/'), lineNumber: loc.lineNumber };
}

export function areLocationsEqual(
  a: { path?: string; file?: { path: string }; lineNumber?: number } | null | undefined,
  b: { path?: string; file?: { path: string }; lineNumber?: number } | null | undefined
): boolean {
  const normA = normalizeLocationForCompare(a);
  const normB = normalizeLocationForCompare(b);
  if (!normA && !normB) return true;
  if (!normA || !normB) return false;
  return normA.path === normB.path && normA.lineNumber === normB.lineNumber;
}

export class CacheSyncHandler {
  private syncChain: Promise<void> = Promise.resolve();
  private generation = 0;

  constructor(private ctx: CacheContext) {}

  public reset(): void {
    this.generation++;
  }

  public whenIdle(): Promise<void> {
    return this.syncChain;
  }

  private enqueueSync(task: () => Promise<void>): Promise<void> {
    const run = this.syncChain.then(task);
    this.syncChain = run.catch(() => {});
    return run;
  }

  private reconcileKeyedEvents(
    oldEvents: StoredEvent[],
    newEnhancedEvents: { event: OFCEvent; location: EventLocation | null; calendarId: string }[],
    explicitAffectedCalendars?: string[]
  ): void {
    const idsToRemove: string[] = [];
    const eventsToAdd: {
      event: OFCEvent;
      id: string;
      location: EventLocation | null;
      calendarId: string;
    }[] = [];
    let hasChanges = false;

    const allocateKey = <
      T extends {
        event: OFCEvent;
        location: { path?: string; lineNumber?: number } | null;
        calendarId: string;
        id?: string;
      }
    >(
      map: Map<string, T>,
      item: T,
      dedupeSameLocation: boolean
    ): { key: string; duplicateOf?: T } => {
      const baseKey = this.ctx.computeSyncKey(item.event, item.calendarId);
      const normLoc = normalizeLocationForCompare(item.location);
      if (!baseKey) {
        const unkeyedBase = `__unkeyed__::${item.calendarId}::${normLoc?.path ?? ''}::${normLoc?.lineNumber ?? ''}::${item.event.title}`;
        let candidate = unkeyedBase;
        let ord = 2;
        while (map.has(candidate)) {
          candidate = `${unkeyedBase}#${ord++}`;
        }
        return { key: candidate };
      }

      const existing = map.get(baseKey);
      if (!existing) {
        return { key: baseKey };
      }
      if (dedupeSameLocation && areLocationsEqual(existing.location, item.location)) {
        return { key: baseKey, duplicateOf: existing };
      }

      const locBase = `${baseKey}@@loc:${normLoc?.path ?? ''}:${normLoc?.lineNumber ?? ''}`;
      let candidate = locBase;
      let ord = 2;
      let collision = map.get(candidate);
      while (collision) {
        if (dedupeSameLocation && areLocationsEqual(collision.location, item.location)) {
          return { key: candidate, duplicateOf: collision };
        }
        candidate = `${locBase}#${ord++}`;
        collision = map.get(candidate);
      }
      return { key: candidate };
    };

    const oldByKey = new Map<string, StoredEvent>();
    for (const oldEvent of oldEvents) {
      const { key, duplicateOf } = allocateKey(oldByKey, oldEvent, true);
      if (duplicateOf) {
        // Clean up any pre-existing duplicate in store and re-assert mapping for survivor.
        idsToRemove.push(oldEvent.id);
        this.ctx.deleteStoredEvent(oldEvent.id);
        if (duplicateOf.id) {
          this.ctx.reassertMapping(duplicateOf.event, duplicateOf.calendarId, duplicateOf.id);
        }
        hasChanges = true;
      } else {
        oldByKey.set(key, oldEvent);
      }
    }

    const newByKey = new Map<
      string,
      { event: OFCEvent; location: EventLocation | null; calendarId: string }
    >();
    for (const newEvent of newEnhancedEvents) {
      const { key } = allocateKey(newByKey, newEvent, false);
      newByKey.set(key, newEvent);
    }

    // 4a. Removed events: old keys not present in new set.
    for (const [key, oldEvent] of oldByKey) {
      if (!newByKey.has(key)) {
        idsToRemove.push(oldEvent.id);
        this.ctx.deleteStoredEvent(oldEvent.id);
        hasChanges = true;
      }
    }

    // 4b. Added events: new keys not present in old set.
    for (const [key, newEvent] of newByKey) {
      if (!oldByKey.has(key)) {
        const newSessionId = this.ctx.generateId();
        this.ctx.putStoredEvent({
          calendarId: newEvent.calendarId,
          location: newEvent.location,
          id: newSessionId,
          event: newEvent.event
        });
        eventsToAdd.push({
          event: newEvent.event,
          location: newEvent.location,
          calendarId: newEvent.calendarId,
          id: newSessionId
        });
        hasChanges = true;
      }
    }

    // 4c. Unchanged keys: reuse session IDs, check for data/location changes.
    for (const [key, oldEvent] of oldByKey) {
      const newEvent = newByKey.get(key);
      if (
        newEvent &&
        (!areEventsEqual(oldEvent.event, newEvent.event) ||
          (oldEvent.event.uid ?? undefined) !== (newEvent.event.uid ?? undefined) ||
          !areLocationsEqual(oldEvent.location, newEvent.location))
      ) {
        this.ctx.putStoredEvent({
          calendarId: newEvent.calendarId,
          location: newEvent.location,
          id: oldEvent.id,
          event: newEvent.event
        });
        idsToRemove.push(oldEvent.id);
        eventsToAdd.push({
          event: newEvent.event,
          location: newEvent.location,
          calendarId: newEvent.calendarId,
          id: oldEvent.id
        });
        hasChanges = true;
      }
    }

    if (!hasChanges) {
      return;
    }

    const affectedCalendars = new Set<string>(explicitAffectedCalendars);
    if (!explicitAffectedCalendars) {
      for (const oldEvent of oldEvents) {
        affectedCalendars.add(oldEvent.calendarId);
      }
      for (const newEvent of newEnhancedEvents) {
        affectedCalendars.add(newEvent.calendarId);
      }
    }

    const cacheEntriesToAdd = eventsToAdd.map(({ event, id, calendarId }) => ({
      event,
      id,
      calendarId
    }));
    this.ctx.flushUpdateQueue(idsToRemove, cacheEntriesToAdd, Array.from(affectedCalendars));
    this.ctx.timeEngine.scheduleCacheRebuild();
  }

  public syncCalendar(
    calendarId: string,
    newRawEvents: [OFCEvent, EventLocation | null][]
  ): Promise<void> {
    const opGeneration = this.generation;
    return this.enqueueSync(async () => {
      if (opGeneration !== this.generation) {
        return;
      }
      LoadDebugProfiler.startPhase('Cache Delta Sync & Indexing');
      try {
        const newEnhancedEvents: {
          event: OFCEvent;
          location: EventLocation | null;
          calendarId: string;
        }[] = [];

        let frameStart = performance.now();
        for (const [rawEvent, location] of newRawEvents) {
          newEnhancedEvents.push({
            event: this.ctx.enhancer.enhance(rawEvent),
            location,
            calendarId
          });
          if (performance.now() - frameStart >= 6) {
            frameStart = await yieldIfFrameBudgetExceeded(frameStart, 6);
            if (opGeneration !== this.generation) {
              return;
            }
          }
        }

        const oldEventsInCalendar = this.ctx.store.getEventsInCalendar(calendarId);
        this.reconcileKeyedEvents(oldEventsInCalendar, newEnhancedEvents, [calendarId]);
      } finally {
        LoadDebugProfiler.endPhase('Cache Delta Sync & Indexing');
      }
    });
  }

  public processProviderUpdates(
    calendarId: string,
    updates: {
      additions: { event: OFCEvent; location: EventLocation | null }[];
      updates: {
        sessionId?: string;
        persistentId?: string;
        event: OFCEvent;
        location: EventLocation | null;
      }[];
      deletions: string[];
      persistentDeletions?: string[];
    }
  ): Promise<void> {
    const opGeneration = this.generation;
    return this.enqueueSync(async () => {
      if (opGeneration !== this.generation) {
        return;
      }
      const { additions, updates: updateArr, deletions, persistentDeletions = [] } = updates;

      if (
        additions.length === 0 &&
        updateArr.length === 0 &&
        deletions.length === 0 &&
        persistentDeletions.length === 0
      ) {
        return;
      }

      if (this.ctx.beginBulkUpdate) {
        this.ctx.beginBulkUpdate();
      } else {
        this.ctx.setBulkUpdating(true);
      }
      let hasChanges = false;
      try {
        // 1. Handle Deletions (including persistent deletions resolved inside syncChain)
        const allSessionDeletions = [...deletions];
        if (persistentDeletions.length > 0 && this.ctx.resolveSessionId) {
          for (const persistentId of persistentDeletions) {
            const resolvedId = await this.ctx.resolveSessionId(calendarId, persistentId);
            if (opGeneration !== this.generation) {
              return;
            }
            if (resolvedId) {
              allSessionDeletions.push(resolvedId);
            }
          }
        }
        for (const sessionId of allSessionDeletions) {
          if (this.ctx.deleteStoredEvent(sessionId)) {
            this.ctx.updateQueue.toRemove.add(sessionId);
            hasChanges = true;
          }
        }

        // Build lookup of existing events by sync key for idempotent additions and fallback updates.
        const existingByKey = new Map<
          string,
          {
            event: OFCEvent;
            id: string;
            location: { path?: string; file?: { path: string }; lineNumber?: number } | null;
          }
        >();
        if (additions.length > 0 || updateArr.length > 0) {
          for (const existing of this.ctx.store.getEventsInCalendar(calendarId)) {
            const key = this.ctx.computeSyncKey(existing.event, calendarId);
            if (key && !existingByKey.has(key)) {
              existingByKey.set(key, existing);
            }
          }
        }

        // 2. Handle Additions (idempotent upsert by sync key)
        for (const { event: rawEvent, location } of additions) {
          const event = this.ctx.enhancer.enhance(rawEvent);
          const key = this.ctx.computeSyncKey(event, calendarId);
          const existing = key ? existingByKey.get(key) : undefined;
          if (existing) {
            if (
              !areEventsEqual(existing.event, event) ||
              (existing.event.uid ?? undefined) !== (event.uid ?? undefined) ||
              !areLocationsEqual(existing.location, location)
            ) {
              this.ctx.putStoredEvent({ calendarId, location, id: existing.id, event });
              if (key) {
                existingByKey.set(key, { event, id: existing.id, location });
              }
              this.ctx.updateQueue.toRemove.add(existing.id);
              this.ctx.updateQueue.toAdd.set(existing.id, {
                event,
                id: existing.id,
                calendarId
              });
              hasChanges = true;
            }
            continue;
          }

          const newSessionId = this.ctx.generateId();
          this.ctx.putStoredEvent({ calendarId, location, id: newSessionId, event });
          this.ctx.updateQueue.toAdd.set(newSessionId, { event, id: newSessionId, calendarId });
          hasChanges = true;
        }

        // 3. Handle Updates (resolve all persistentIds BEFORE mutating store/map so intra-batch key shifts never collide)
        const resolvedUpdates: {
          targetId: string;
          event: OFCEvent;
          location: EventLocation | null;
        }[] = [];
        const claimedTargetIds = new Set<string>();
        for (const { sessionId, persistentId, event: rawEvent, location } of updateArr) {
          let resolvedSessionId = sessionId;
          if (!resolvedSessionId && persistentId && this.ctx.resolveSessionId) {
            resolvedSessionId =
              (await this.ctx.resolveSessionId(calendarId, persistentId, rawEvent)) ?? undefined;
            if (opGeneration !== this.generation) {
              return;
            }
          }
          const event = this.ctx.enhancer.enhance(rawEvent);
          let targetId: string | null =
            resolvedSessionId &&
            this.ctx.store.getEventById(resolvedSessionId) &&
            !claimedTargetIds.has(resolvedSessionId)
              ? resolvedSessionId
              : null;
          if (!targetId) {
            const key = this.ctx.computeSyncKey(event, calendarId);
            const fallback = key ? existingByKey.get(key) : undefined;
            if (fallback && !claimedTargetIds.has(fallback.id)) {
              targetId = fallback.id;
            }
          }
          if (!targetId) {
            continue;
          }
          claimedTargetIds.add(targetId);
          resolvedUpdates.push({ targetId, event, location });
        }
        for (const { targetId, event, location } of resolvedUpdates) {
          this.ctx.putStoredEvent({ calendarId, location, id: targetId, event });
          this.ctx.updateQueue.toRemove.add(targetId);
          this.ctx.updateQueue.toAdd.set(targetId, { event, id: targetId, calendarId });
          hasChanges = true;
        }
      } finally {
        if (opGeneration === this.generation) {
          if (this.ctx.endBulkUpdate) {
            this.ctx.endBulkUpdate();
          } else {
            this.ctx.setBulkUpdating(false);
          }
          if (hasChanges) {
            this.ctx.flushUpdateQueue([], [], [calendarId]);
            this.ctx.timeEngine.scheduleCacheRebuild();
          }
        }
      }
    });
  }

  public syncFile(
    file: { path: string },
    newEventsWithDetails: { event: OFCEvent; location: EventLocation | null; calendarId: string }[],
    managedCalendarIds?: string[]
  ): Promise<void> {
    const opGeneration = this.generation;
    return this.enqueueSync(async () => {
      if (opGeneration !== this.generation) {
        return;
      }

      if (
        !(file instanceof TFile) &&
        newEventsWithDetails.length === 0 &&
        this.ctx.fileExists?.(file.path)
      ) {
        return;
      }

      const managedSet = managedCalendarIds ? new Set(managedCalendarIds) : null;
      const oldEventsInFile = this.ctx.store
        .getEventsInFile(file)
        .filter(e => !managedSet || managedSet.has(e.calendarId));

      if (oldEventsInFile.length === 0 && newEventsWithDetails.length === 0) {
        return;
      }

      const newEnhancedEvents = newEventsWithDetails.map(({ event, location, calendarId }) => ({
        event: this.ctx.enhancer.enhance(event),
        location,
        calendarId
      }));

      this.reconcileKeyedEvents(oldEventsInFile, newEnhancedEvents);
    });
  }
}
