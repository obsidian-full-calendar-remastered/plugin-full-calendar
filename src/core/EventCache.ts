/**
 * @file EventCache.ts
 * @brief Centralized state management for all calendar event data.
 *
 * @description
 * The `EventCache` serves as the authoritative source for all calendar events within the plugin.
 * It is responsible for orchestrating the fetching, parsing, storing, and updating of event data
 * from all configured calendar sources (local and remote).
 *
 * @details
 * - Acts as an orchestrator for mutation, synchronization, and subscription management.
 * - Delegates core logic to CacheMutationHandler, CacheSyncHandler, and CacheSubscriptionManager.
 * - Maintains central state for the EventStore, EventEnhancer, and TimeEngine.
 *
 * @license See LICENSE.md
 */

import { TFile } from 'obsidian';
import { PluginState } from './PluginState';
import { FullCalendarSettings } from '../types/settings';

import FullCalendarPlugin from '../main';
import EventStore, { StoredEvent } from './EventStore';
import { OFCEvent, EventLocation } from '../types';
import { CalendarProvider } from '../providers/Provider';
import { EventEnhancer } from './EventEnhancer';
import { TimeEngine, TimeState, EnrichedOFCEvent } from './TimeEngine';
import {
  EventFilterSortEngine,
  EventFilterCriteria,
  EventSortCriteria
} from './EventFilterSortEngine';

// Import refactored handlers
import { CacheSubscriptionManager } from './cache/CacheSubscriptionManager';
import { CacheSyncHandler, CacheContext } from './cache/CacheSyncHandler';
import { CacheMutationHandler, MutationContext } from './cache/CacheMutationHandler';
import { CacheEntry, UpdateViewCallback, OFCEventSource, CachedEvent } from './cache/types';
import type { MilestoneRecordOptions } from '../features/milestones/milestones';
import { LoadDebugProfiler } from '../utils/LoadDebugProfiler';

// Re-export types for backward compatibility with external modules
export type { CacheEntry, UpdateViewCallback, OFCEventSource, CachedEvent };

export default class EventCache {
  private _plugin: FullCalendarPlugin;
  private _store = new EventStore();
  private recurringEventManager:
    import('../features/recur_events/RecurringEventManager').RecurringEventManager | null = null;
  private timeEngine: TimeEngine;

  private viewConfigListener: (() => void) | null = null;
  private workspaceEmitter: import('obsidian').Workspace | null = null;

  calendars = new Map<string, CalendarProvider<unknown>>();
  initialized = false;
  private manualBulkUpdating = false;
  private activeBulkUpdateCount = 0;
  public enhancer: EventEnhancer;

  public get isBulkUpdating(): boolean {
    return this.manualBulkUpdating || this.activeBulkUpdateCount > 0;
  }

  public set isBulkUpdating(val: boolean) {
    this.manualBulkUpdating = val;
  }

  // Internal Handlers
  private subscriptionManager: CacheSubscriptionManager;
  private syncHandler: CacheSyncHandler;
  private mutationHandler: CacheMutationHandler;
  private activeCalendarMutations = new Map<string, number>();
  private calendarMutationEpoch = new Map<string, number>();

  private lastHiddenTitlePatternsSignature: string;

  constructor(plugin: FullCalendarPlugin) {
    this._plugin = plugin;
    const initialSettings = PluginState.getSettings();
    this.enhancer = new EventEnhancer(initialSettings);
    this.lastHiddenTitlePatternsSignature = (initialSettings.hiddenEventTitlePatterns ?? []).join(
      '\n'
    );
    this.timeEngine = new TimeEngine(this);

    // Initialize Handlers
    this.subscriptionManager = new CacheSubscriptionManager();

    const context: CacheContext = {
      store: this._store,
      enhancer: this.enhancer,
      timeEngine: this.timeEngine,
      isBulkUpdating: () => this.isBulkUpdating,
      setBulkUpdating: (val: boolean) => (this.manualBulkUpdating = val),
      beginBulkUpdate: this.beginBulkUpdate.bind(this),
      endBulkUpdate: this.endBulkUpdate.bind(this),
      flushUpdateQueue: this.flushUpdateQueue.bind(this),
      generateId: this.generateId.bind(this),
      computeSyncKey: (event, calendarId) =>
        PluginState.getProviderRegistry().computeSyncKeyForEvent(event, calendarId),
      getSessionIdSync: globalIdentifier =>
        PluginState.getProviderRegistry().getSessionIdSync?.(globalIdentifier) ?? null,
      fileExists: targetPath => {
        const vault = this._plugin?.app?.vault;
        return (
          typeof vault?.getAbstractFileByPath === 'function' &&
          vault.getAbstractFileByPath(targetPath) instanceof TFile
        );
      },
      resolveSessionId: async (calendarId, persistentId, eventHint) => {
        const registry = PluginState.getProviderRegistry();
        if (typeof registry.resolveSessionIdForUpdate === 'function') {
          return registry.resolveSessionIdForUpdate(calendarId, persistentId, eventHint);
        }
        if (typeof registry.getSessionId === 'function') {
          return registry.getSessionId(`${calendarId}::${persistentId}`);
        }
        return null;
      },
      putStoredEvent: ({ id, calendarId, event, location, skipMapping }) => {
        const registry = PluginState.getProviderRegistry();
        if (this._store.getEventById(id)) {
          registry.removeMapping(id);
          this._store.delete(id);
        }
        this._store.add({ calendarId, location, id, event });
        if (!skipMapping) {
          registry.addMapping(event, calendarId, id);
        }
      },
      deleteStoredEvent: (id: string) => {
        PluginState.getProviderRegistry().removeMapping(id);
        return this._store.delete(id) !== null;
      },
      reassertMapping: (event, calendarId, id) => {
        PluginState.getProviderRegistry().addMapping(event, calendarId, id);
      },
      updateQueue: this.subscriptionManager.updateQueue
    };

    this.syncHandler = new CacheSyncHandler(context);

    const mutationContext: MutationContext = {
      ...context,
      calendars: this.calendars,
      getRecurringEventManager: this.getRecurringEventManager.bind(this),
      getProviderForEvent: this.getProviderForEvent.bind(this),
      beginCalendarMutation: this.beginCalendarMutation.bind(this),
      endCalendarMutation: this.endCalendarMutation.bind(this),
      getResetGeneration: () => this.populateGeneration
    };
    this.mutationHandler = new CacheMutationHandler(mutationContext);
  }

  // ====================================================================
  //                         LIFECYCLE & SETTINGS
  // ====================================================================

  public listenForSettingsChanges(workspace: import('obsidian').Workspace): void {
    this.workspaceEmitter = workspace;
    const emitter = workspace as unknown as {
      on: (name: string, cb: () => void) => void;
    };
    this.viewConfigListener = () => {
      void this.onSettingsChanged();
    };
    emitter.on('full-calendar:view-config-changed', this.viewConfigListener);
  }

  public stopListening(): void {
    if (this.viewConfigListener && this.workspaceEmitter) {
      const emitter = this.workspaceEmitter as unknown as {
        off: (name: string, cb: () => void) => void;
      };
      emitter.off('full-calendar:view-config-changed', this.viewConfigListener);
      this.viewConfigListener = null;
      this.workspaceEmitter = null;
    }
  }

  private async onSettingsChanged(): Promise<void> {
    if (this.isPopulating) {
      this.reset();
    }
    await this.populate();
    this.resync();
  }

  public updateSettings(newSettings: FullCalendarSettings): void {
    this.enhancer.updateSettings(newSettings);
    const nextSignature = (newSettings.hiddenEventTitlePatterns ?? []).join('\n');
    if (nextSignature !== this.lastHiddenTitlePatternsSignature) {
      this.lastHiddenTitlePatternsSignature = nextSignature;
      if (this.initialized) {
        void this.timeEngine.start();
        this.resync();
      }
    }
  }

  // ====================================================================
  //                         CACHE INITIALIZATION
  // ====================================================================

  reset(): void {
    this.initialized = false;
    this.populateGeneration++;
    this.timeEngine.stop();
    const registry = PluginState.getProviderRegistry();
    const infos = registry.getAllSources();
    this.calendars.clear();
    this._store.clear();
    this.syncHandler.reset();
    this.manualBulkUpdating = false;
    this.activeBulkUpdateCount = 0;
    this.activeCalendarMutations.clear();
    this.calendarMutationEpoch.clear();
    registry.clearIdentifierMap?.();
    this.subscriptionManager.clearUpdateQueue();
    this.populatePromise = null;

    infos.forEach(info => {
      const settingsId = info.id;
      if (!settingsId) {
        console.warn('Full Calendar: Calendar source is missing an ID.', info);
        return;
      }
      // CORRECTED: Get the pre-initialized INSTANCE for this source ID.
      const instance = PluginState.getProviderRegistry().getInstance(settingsId);
      if (instance) {
        instance.onCacheReset?.();
        this.calendars.set(settingsId, instance);
      } else {
        console.warn(
          `Full Calendar: Provider instance for source ID "${settingsId}" not found during cache reset.`
        );
      }
    });

    this.subscriptionManager.resync();
  }

  public getResetGeneration(): number {
    return this.populateGeneration;
  }

  public beginBulkUpdate(): () => void {
    this.activeBulkUpdateCount++;
    const gen = this.populateGeneration;
    let released = false;
    return () => {
      if (!released && this.populateGeneration === gen) {
        released = true;
        this.endBulkUpdate();
      }
    };
  }

  public endBulkUpdate(): void {
    this.activeBulkUpdateCount = Math.max(0, this.activeBulkUpdateCount - 1);
  }

  public beginCalendarMutation(calendarId: string): () => void {
    this.activeCalendarMutations.set(
      calendarId,
      (this.activeCalendarMutations.get(calendarId) ?? 0) + 1
    );
    this.calendarMutationEpoch.set(
      calendarId,
      (this.calendarMutationEpoch.get(calendarId) ?? 0) + 1
    );
    const gen = this.populateGeneration;
    let released = false;
    return () => {
      if (!released && this.populateGeneration === gen) {
        released = true;
        this.endCalendarMutation(calendarId);
      }
    };
  }

  public endCalendarMutation(calendarId: string): void {
    const next = (this.activeCalendarMutations.get(calendarId) ?? 0) - 1;
    if (next <= 0) {
      this.activeCalendarMutations.delete(calendarId);
    } else {
      this.activeCalendarMutations.set(calendarId, next);
    }
  }

  public hasActiveCalendarMutation(calendarId: string): boolean {
    return (this.activeCalendarMutations.get(calendarId) ?? 0) > 0;
  }

  public getCalendarMutationEpoch(calendarId: string): number {
    return this.calendarMutationEpoch.get(calendarId) ?? 0;
  }

  public bumpCalendarMutationEpoch(calendarId: string): void {
    this.calendarMutationEpoch.set(
      calendarId,
      (this.calendarMutationEpoch.get(calendarId) ?? 0) + 1
    );
  }

  private populatePromise: Promise<void> | null = null;
  private populateGeneration = 0;

  public get isPopulating(): boolean {
    return this.populatePromise !== null;
  }

  public get storeRevision(): number {
    return this._store.revision;
  }

  /**
   * Populate the cache with events from all sources.
   */
  async populate(): Promise<void> {
    if (this.populatePromise) {
      return this.populatePromise;
    }
    const gen = this.populateGeneration;
    this.populatePromise = (async () => {
      LoadDebugProfiler.startPopulate();
      try {
        await PluginState.getProviderRegistry().fetchAllByPriority(
          async (calendarId, eventsForSync) => {
            if (gen !== this.populateGeneration) return;
            await this.syncCalendar(calendarId, eventsForSync);
          },
          async () => {
            await this.syncHandler.whenIdle();
            if (gen !== this.populateGeneration) return;
            // This callback runs when STAGE 1 is complete.
            // Trigger initial sync/render and map building.
            LoadDebugProfiler.startPhase('TimeEngine Setup & Map Building');
            try {
              this.subscriptionManager.clearUpdateQueue();
              this.initialized = true;
              this.resync();
              await this.timeEngine.start();
            } finally {
              LoadDebugProfiler.endPhase('TimeEngine Setup & Map Building');
            }
          },
          () => gen !== this.populateGeneration
        );
        if (gen === this.populateGeneration) {
          await this.syncHandler.whenIdle();
        }
      } finally {
        if (gen === this.populateGeneration) {
          LoadDebugProfiler.endPopulate();
          this.populatePromise = null;
        }
      }
    })();
    return this.populatePromise;
  }

  // ====================================================================
  //                         IDENTIFIER MANAGEMENT
  // ====================================================================

  generateId(): string {
    return PluginState.getProviderRegistry().generateId();
  }

  public getGlobalIdentifier(event: OFCEvent, calendarId: string): string | null {
    return PluginState.getProviderRegistry().getGlobalIdentifier(event, calendarId);
  }

  public async getSessionId(globalIdentifier: string): Promise<string | null> {
    return PluginState.getProviderRegistry().getSessionId?.(globalIdentifier) ?? null;
  }

  // ====================================================================
  //                         PUBLIC API - EVENT QUERIES
  // ====================================================================

  /**
   * Scans the event store and returns a list of all unique category names.
   * This is used to populate autocomplete suggestions in the UI.
   */
  getAllCategories(): string[] {
    const categories = new Set<string>();
    // Note: We need a way to iterate all events in the store.
    // Let's add a simple iterator to EventStore for this.
    for (const storedEvent of this._store.getAllEvents()) {
      if (storedEvent.event.category) {
        categories.add(storedEvent.event.category);
      }
    }
    return Array.from(categories).sort();
  }

  /**
   * Get all events from the cache in a FullCalendar-friendly format.
   * @returns EventSourceInputs for FullCalendar.
   */
  getAllEvents(): OFCEventSource[] {
    return this.getEventsForCalendars(Array.from(this.calendars.keys()));
  }

  getEventsForCalendars(calendarIds: string[]): OFCEventSource[] {
    const result: OFCEventSource[] = [];
    for (const calId of calendarIds) {
      const provider = this.calendars.get(calId);
      if (!provider) continue;
      const events = this._store.getEventsInCalendar(calId) || [];
      const calendarInfo = PluginState.getProviderRegistry().getSource(calId);
      if (!calendarInfo) continue;
      const capabilities = provider.getCapabilities();
      const editable = capabilities.canCreate || capabilities.canEdit || capabilities.canDelete;
      result.push({
        editable,
        events: events.map(({ event, id }) => ({ event, id })),
        color: calendarInfo.color,
        id: calId
      });
    }
    return result;
  }

  /**
   * Check if an event is part of an editable calendar.
   * @param id ID of event to check
   * @returns
   */
  isEventEditable(id: string): boolean {
    const details = this._store.getEventDetails(id);
    if (!details) return false;
    const provider = this.calendars.get(details.calendarId);
    if (!provider) return false;
    const calendarInfo = PluginState.getProviderRegistry().getSource(details.calendarId);
    if (!calendarInfo) return false;
    const capabilities = provider.getCapabilities();
    return capabilities.canCreate || capabilities.canEdit || capabilities.canDelete;
  }

  getEventById(s: string): OFCEvent | null {
    return this._store.getEventById(s);
  }

  getCalendarById(c: string): CalendarProvider<unknown> | undefined {
    return this.calendars.get(c);
  }

  // ====================================================================
  //                         PUBLIC API - EVENT MUTATIONS
  // ====================================================================

  /**
   * Add an event to a given calendar.
   * @param calendarId ID of calendar to add event to.
   * @param event Event details
   * @returns Returns true if successful, false otherwise.
   */
  addEvent(
    calendarId: string,
    event: OFCEvent,
    options?: import('./cache/CacheMutationHandler').AddEventOptions
  ): Promise<boolean> {
    return this.mutationHandler.addEvent(calendarId, event, options);
  }

  addEventWithId(
    calendarId: string,
    event: OFCEvent,
    options?: import('./cache/CacheMutationHandler').AddEventOptions
  ): Promise<string | null> {
    return this.mutationHandler.addEventWithId(calendarId, event, options);
  }

  deleteEvent(
    eventId: string,
    options?: MilestoneRecordOptions & { instanceDate?: string }
  ): Promise<void> {
    return this.mutationHandler.deleteEvent(eventId, options);
  }

  updateEventWithId(
    eventId: string,
    newEvent: OFCEvent,
    options?: MilestoneRecordOptions
  ): Promise<boolean> {
    return this.mutationHandler.updateEventWithId(eventId, newEvent, options);
  }

  processEvent(
    id: string,
    process: (e: OFCEvent) => OFCEvent,
    options?: { silent: boolean }
  ): Promise<boolean> {
    const event = this._store.getEventById(id);
    if (!event) throw new Error('Event does not exist');
    return this.updateEventWithId(id, process(event), options);
  }

  toggleRecurringInstance(eventId: string, instanceDate: string, isDone: boolean): Promise<void> {
    return this.mutationHandler.toggleRecurringInstance(eventId, instanceDate, isDone);
  }

  modifyRecurringInstance(
    masterEventId: string,
    instanceDate: string,
    newEventData: OFCEvent
  ): Promise<void> {
    return this.mutationHandler.modifyRecurringInstance(masterEventId, instanceDate, newEventData);
  }

  moveEventToCalendar(
    eventId: string,
    newCalendarId: string,
    newEventData?: OFCEvent
  ): Promise<void> {
    return this.mutationHandler.moveEventToCalendar(eventId, newCalendarId, newEventData);
  }

  relocateEventWithId(
    eventId: string,
    newCalendarId: string,
    newEventData?: OFCEvent,
    options?: MilestoneRecordOptions & import('../providers/Provider').RelocateEventOptions
  ): Promise<string | null> {
    return this.mutationHandler.relocateEventWithId(eventId, newCalendarId, newEventData, options);
  }

  scheduleTask(taskId: string, date: Date, allDay = true): Promise<void> {
    return this.mutationHandler.scheduleTask(taskId, date, allDay);
  }

  unscheduleTaskEvent(eventId: string): Promise<void> {
    return this.mutationHandler.unscheduleTaskEvent(eventId);
  }

  validateTaskSchedule(taskId: string, date: Date): Promise<{ isValid: boolean; reason?: string }> {
    return this.mutationHandler.validateTaskSchedule(taskId, date);
  }

  // ====================================================================
  //                         VIEW SYNCHRONIZATION
  // ====================================================================

  /**
   * Register a callback.
   * Added overloads for better type inference (update vs time-tick).
   */
  on(eventType: 'update', callback: UpdateViewCallback): UpdateViewCallback;
  on(eventType: 'time-tick', callback: (state: TimeState) => void): (state: TimeState) => void;
  on(
    eventType: 'update' | 'time-tick',
    callback: UpdateViewCallback | ((state: TimeState) => void)
  ): UpdateViewCallback | ((state: TimeState) => void) {
    if (eventType === 'update') {
      return this.subscriptionManager.on(eventType, callback as UpdateViewCallback);
    }
    return this.subscriptionManager.on(eventType, callback as (state: TimeState) => void);
  }

  off(eventType: 'update', callback: UpdateViewCallback): void;
  off(eventType: 'time-tick', callback: (state: TimeState) => void): void;
  off(
    eventType: 'update' | 'time-tick',
    callback: UpdateViewCallback | ((state: TimeState) => void)
  ): void {
    if (eventType === 'update') {
      this.subscriptionManager.off(eventType, callback as UpdateViewCallback);
    } else {
      this.subscriptionManager.off(eventType, callback as (state: TimeState) => void);
    }
  }

  resync(): void {
    this.subscriptionManager.resync();
  }

  /**
   * Broadcast TimeEngine state to subscribers.
   */
  public broadcastTimeTick(state: TimeState): void {
    this.subscriptionManager.broadcastTimeTick(state);
  }

  public flushUpdateQueue(
    toRemove: string[],
    toAdd: CacheEntry[],
    affectedCalendars: string[] = []
  ): void {
    if (!this.initialized) {
      this.subscriptionManager.clearUpdateQueue();
      return;
    }
    this.subscriptionManager.flushUpdateQueue(toRemove, toAdd, affectedCalendars);
  }

  // VIEW SYNCHRONIZATION
  public updateCalendar(calendar: OFCEventSource): void {
    this.subscriptionManager.updateCalendar(calendar);
  }

  // ====================================================================
  //                         FILESYSTEM & REMOTE HOOKS
  // ====================================================================

  public async syncCalendar(
    calendarId: string,
    newRawEvents: [OFCEvent, EventLocation | null][]
  ): Promise<void> {
    await this.syncHandler.syncCalendar(calendarId, newRawEvents);
  }

  /**
   * Processes a pre-computed set of updates from a provider.
   * This is the primary method for providers to sync their state with the cache
   * in a granular, flicker-free way.
   * @param calendarId The ID of the calendar source these updates belong to.
   * @param updates A payload containing arrays of additions, updates, and deletions.
   */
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
    return this.syncHandler.processProviderUpdates(calendarId, updates);
  }

  public syncFile(
    file: { path: string },
    newEventsWithDetails: { event: OFCEvent; location: EventLocation | null; calendarId: string }[],
    managedCalendarIds?: string[]
  ): Promise<void> {
    return this.syncHandler.syncFile(file, newEventsWithDetails, managedCalendarIds);
  }

  // ====================================================================
  //                         INTERNAL HELPERS
  // ====================================================================

  private async getRecurringEventManager(): Promise<
    import('../features/recur_events/RecurringEventManager').RecurringEventManager
  > {
    if (!this.recurringEventManager) {
      const { RecurringEventManager } =
        await import('../features/recur_events/RecurringEventManager');
      this.recurringEventManager = new RecurringEventManager(this, this._plugin);
    }
    return this.recurringEventManager;
  }

  private getProviderForEvent(eventId: string) {
    const details = this._store.getEventDetails(eventId);
    if (!details) throw new Error(`Event ID ${eventId} not present in event store.`);
    const { calendarId, location, event } = details;
    const provider = this.calendars.get(calendarId);
    if (!provider) {
      throw new Error(`Provider for calendar ID ${calendarId} not found in cache map.`);
    }
    const calendarInfo = PluginState.getProviderRegistry().getSource(calendarId);
    if (!calendarInfo) throw new Error(`CalendarInfo for calendar ID ${calendarId} not found.`);
    return { provider, location, event };
  }

  // ====================================================================
  //                         GETTERS & SETTERS
  // ====================================================================

  private withGlobalHiddenTitlePatterns(criteria: EventFilterCriteria): EventFilterCriteria {
    let globalHiddenPatterns: string[] | undefined;
    try {
      globalHiddenPatterns = PluginState.getSettings()?.hiddenEventTitlePatterns;
    } catch {
      // PluginState may be uninitialized in isolated unit tests
    }
    if (!globalHiddenPatterns || globalHiddenPatterns.length === 0) {
      return criteria;
    }
    return {
      ...criteria,
      excludeTitlePatterns: [
        ...new Set([...(criteria.excludeTitlePatterns ?? []), ...globalHiddenPatterns])
      ]
    };
  }

  /**
   * Centralized filtering and sorting of stored events.
   */
  public queryEvents(criteria: EventFilterCriteria, sorts?: EventSortCriteria[]): StoredEvent[] {
    const allStored = this._store.getAllEvents();
    const storeById = new Map(allStored.map(s => [s.id, s]));
    const allQueryable = allStored.map(stored =>
      EventFilterSortEngine.fromStoredEvent(stored, calId => {
        const source = PluginState.getProviderRegistry().getSource(calId);
        return source?.name || '';
      })
    );
    const queryResults = EventFilterSortEngine.query(
      allQueryable,
      this.withGlobalHiddenTitlePatterns(criteria),
      sorts
    );
    return queryResults
      .map(q => storeById.get(q.id))
      .filter((stored): stored is StoredEvent => stored !== undefined);
  }

  /**
   * Centralized filtering and sorting of event occurrences.
   */
  public queryOccurrences(
    criteria: EventFilterCriteria,
    sorts?: EventSortCriteria[]
  ): EnrichedOFCEvent[] {
    const occurrences = this.getOccurrenceCache();
    const allQueryable = occurrences.map(occ => {
      const q = EventFilterSortEngine.fromEnrichedEvent(occ, calId => {
        const source = PluginState.getProviderRegistry().getSource(calId);
        return source?.name || '';
      });
      q.rawEvent = occ;
      return q;
    });
    const queryResults = EventFilterSortEngine.query(
      allQueryable,
      this.withGlobalHiddenTitlePatterns(criteria),
      sorts
    );
    return queryResults
      .map(q => q.rawEvent as EnrichedOFCEvent | undefined)
      .filter((occ): occ is EnrichedOFCEvent => occ !== undefined);
  }

  public getOccurrenceCache(): EnrichedOFCEvent[] {
    return this.timeEngine.getOccurrenceCache();
  }

  get plugin(): FullCalendarPlugin {
    return this._plugin;
  }

  get store(): EventStore {
    return this._store;
  }

  get updateQueue() {
    return this.subscriptionManager.updateQueue;
  }

  set updateQueue(val) {
    this.subscriptionManager.updateQueue = val;
  }

  get _storeForTest() {
    return this._store;
  }
}
