import { showNotice } from '../utils/showNotice';
import { PluginState } from '../core/PluginState';
import { deepClone } from '../core/SettingsPersistence';
import { TFile } from 'obsidian';
import {
  CalendarProvider,
  CalendarProviderCapabilities,
  ProviderLoadRetryPolicy,
  RelocateEventOptions,
  TaskBacklogProvider,
  isAuxiliaryFileProvider,
  isFileSyncableProvider,
  isInPlaceRelocatableProvider,
  isLinkedNoteCapableProvider
} from '../providers/Provider';
import { CalendarInfo, EventLocation, OFCEvent } from '../types';
import { EventHandle } from '../providers/typesProvider';
import EventCache from '../core/EventCache';
import FullCalendarPlugin from '../main';
import { ObsidianIO, ObsidianInterface } from '../ObsidianAdapter';
import { TaskBacklogManager } from '../features/task-backlogs/TaskBacklogManager';
import { t } from '../features/i18n/i18n';
import { IdentifierMapManager } from './IdentifierMapManager';
import { CoalescedRunner, KeyedCoalescedRunner, yieldToMainThread } from '../utils/async';
import { LoadDebugProfiler } from '../utils/LoadDebugProfiler';
import { normalizeFolderPrefix, normalizeVaultPath } from '../utils/vaultPathUtils';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const MILLICONDS_BETWEEN_REVALIDATIONS = 5 * MINUTE;

// Keep the constructor signature broad: each provider has its own config
// shape, but all concrete configs extend the validated CalendarInfo payload
// loaded from settings. Using CalendarInfo here preserves flexibility for
// dynamic imports without resorting to `any`.
export type CalendarProviderClass = new (
  config: CalendarInfo,
  plugin: FullCalendarPlugin,
  app?: ObsidianInterface
) => CalendarProvider<unknown>;

type ProviderLoader = () => Promise<Record<string, unknown>>;

export class ProviderRegistry {
  /**
   * Triggers a refresh of any open task backlog views.
   * This is called by providers when their backlog data changes.
   */
  public refreshBacklogViews(): void {
    this.taskBacklogManager.refreshViews();
  }

  private providers = new Map<string, ProviderLoader>();
  private instances = new Map<string, CalendarProvider<unknown>>();
  private sources: CalendarInfo[] = [];
  private providerRetryTimers = new Map<string, number>();
  private providerRetryAttempts = new Map<string, number>();
  private mutationRetryTimers = new Map<string, number>();
  private fileRetryTimers = new Map<string, number>();
  private fileDeleteEpoch = new Map<string, number>();
  private initGeneration = 0;
  private reloadCoalescer = new KeyedCoalescedRunner<string>();
  private fileUpdateCoalescer = new KeyedCoalescedRunner<string>();
  private sourcesChangedRunner = new CoalescedRunner();

  // Properties from IdentifierManager and for linking singletons
  private plugin: FullCalendarPlugin;
  private cache: EventCache | null = null;
  public identifierMapManager: IdentifierMapManager;

  // Task backlog manager for lifecycle management
  private taskBacklogManager: TaskBacklogManager;

  private resolveSessionIdFromStoreFallback(
    calendarId: string,
    persistentId: string,
    eventHint?: OFCEvent
  ): string | null {
    return this.identifierMapManager.resolveSessionIdFromStoreFallback(
      calendarId,
      persistentId,
      eventHint
    );
  }

  private repairMappingFromStore(calendarId: string, sessionId: string): void {
    this.identifierMapManager.repairMappingFromStore(calendarId, sessionId);
  }

  constructor(plugin: FullCalendarPlugin) {
    this.plugin = plugin;
    this.taskBacklogManager = new TaskBacklogManager(plugin);
    this.identifierMapManager = new IdentifierMapManager(
      () => this.cache,
      id => this.getInstance(id)
    );
    // initializeInstances is now called from main.ts after settings are loaded.
  }

  private clearMutationRetryTimers(): void {
    for (const timer of this.mutationRetryTimers.values()) {
      window.clearTimeout(timer);
    }
    this.mutationRetryTimers.clear();
  }

  private clearFileRetryTimers(): void {
    for (const timer of this.fileRetryTimers.values()) {
      window.clearTimeout(timer);
    }
    this.fileRetryTimers.clear();
  }

  private scheduleFileRetry(file: TFile, normalizedPath: string): void {
    const existing = this.fileRetryTimers.get(normalizedPath);
    if (existing !== undefined) {
      window.clearTimeout(existing);
    }
    const timer = window.setTimeout(() => {
      this.fileRetryTimers.delete(normalizedPath);
      void this.handleFileUpdate(file);
    }, 50);
    this.fileRetryTimers.set(normalizedPath, timer);
  }

  private scheduleMutationTaintReload(settingsId: string): void {
    const existing = this.mutationRetryTimers.get(settingsId);
    if (existing !== undefined) {
      window.clearTimeout(existing);
    }
    const timer = window.setTimeout(() => {
      this.mutationRetryTimers.delete(settingsId);
      this.reloadProviderNow(settingsId);
    }, 50);
    this.mutationRetryTimers.set(settingsId, timer);
  }

  private teardownInstance(settingsId: string, instance: CalendarProvider<unknown>): void {
    this.reloadCoalescer.cancel(settingsId);
    const mutationTimer = this.mutationRetryTimers.get(settingsId);
    if (mutationTimer !== undefined) {
      window.clearTimeout(mutationTimer);
      this.mutationRetryTimers.delete(settingsId);
    }
    if (typeof instance.teardown !== 'function') {
      return;
    }

    try {
      instance.teardown();
    } catch {
      // Ignore teardown errors during provider lifecycle transitions.
    }
  }

  private teardownAllInstances(): void {
    for (const [settingsId, instance] of this.instances.entries()) {
      this.teardownInstance(settingsId, instance);
    }
  }

  // Register all built-in providers in one call
  public registerBuiltInProviders(): void {
    this.register('local', () => import('./fullnote/FullNoteProvider'));
    this.register('dailynote', () => import('./dailynote/DailyNoteProvider'));
    this.register('journals', () => import('./journals/JournalsProvider'));
    this.register('ical', () => import('./ics/ICSProvider'));
    this.register('caldav', () => import('./caldav/CalDAVProvider'));
    this.register('caldavtasks', () => import('./caldav/CalDAVTaskProvider'));
    this.register('google', () => import('./google/GoogleProvider'));
    this.register('googletasks', () => import('./googletasks/GoogleTasksProvider'));
    this.register('outlook', () => import('./outlook/OutlookProvider'));
    this.register('tasks', () => import('./tasks/TasksPluginProvider'));
    this.register('tasknotes', () => import('./tasknotes/TaskNotesProvider'));
    this.register('bases', () => import('./bases/BasesProvider'));
    this.register('holidays', () => import('./holidays/HolidayProvider'));
  }

  public register(type: string, loader: ProviderLoader): void {
    if (this.providers.has(type)) {
      console.warn(`Provider loader for type "${type}" is already registered. Overwriting.`);
    }
    this.providers.set(type, loader);
  }

  // Method to link cache
  public getSessionIdSync(globalIdentifier: string): string | null {
    return this.identifierMapManager.getSessionIdSync(globalIdentifier);
  }

  public setCache(cache: EventCache): void {
    this.cache = cache;
  }

  public updateSources(newSources: CalendarInfo[]): void {
    this.sources = [...newSources];
    // Sync cosmetic name/color updates onto active provider instances without tearing them down
    for (const nextSource of newSources) {
      const instance = this.instances.get(nextSource.id);
      if (!instance) continue;
      const instRecord = instance as unknown as {
        config?: CalendarInfo;
        source?: CalendarInfo;
        updateSource?: (next: CalendarInfo) => void;
      };
      if (typeof instRecord.updateSource === 'function') {
        instRecord.updateSource(nextSource);
        continue;
      }
      if (instRecord.config && typeof instRecord.config === 'object') {
        if (instRecord.config.id === nextSource.id && instRecord.config.type === nextSource.type) {
          instRecord.config = nextSource;
        }
      }
      if (instRecord.source && typeof instRecord.source === 'object') {
        if (instRecord.source.id === nextSource.id && instRecord.source.type === nextSource.type) {
          instRecord.source = nextSource;
        }
      }
    }
  }

  public getSource(id: string): CalendarInfo | undefined {
    return this.sources.find(s => s.id === id);
  }

  public getAllSources(): CalendarInfo[] {
    return deepClone(this.sources);
  }

  public getSourcesReadonly(): readonly CalendarInfo[] {
    return this.sources;
  }

  public getConfig(id: string): Record<string, unknown> | undefined {
    const source = this.getSource(id);
    if (!source) return undefined;
    if ('config' in source) {
      const config = (source as Record<string, unknown>).config;
      return typeof config === 'object' && config !== null
        ? (config as Record<string, unknown>)
        : undefined;
    }
    return undefined;
  }

  public async getProviderForType(type: string): Promise<CalendarProviderClass | undefined> {
    const loader = this.providers.get(type);
    if (!loader) {
      console.error(`Full Calendar: No provider loader found for type "${type}".`);
      return undefined;
    }
    try {
      const module = await loader();
      const ProviderClass = Object.values(module).find(
        (exported: unknown): exported is CalendarProviderClass =>
          typeof exported === 'function' && (exported as { type?: string }).type === type
      );

      if (!ProviderClass) {
        console.error(
          `Full Calendar: Could not find a provider class with type "${type}" in the loaded module.`
        );
        return undefined;
      }
      return ProviderClass;
    } catch (err) {
      console.error(`Full Calendar: Error loading provider for type "${type}".`, err);
      return undefined;
    }
  }

  public async addInstance(source: CalendarInfo): Promise<void> {
    const settingsId = source.id;
    if (!settingsId || this.instances.has(settingsId)) {
      return; // Do nothing if ID is missing or instance already exists.
    }

    const gen = this.initGeneration;
    const ProviderClass = await this.getProviderForType(source.type);
    if (gen !== this.initGeneration || this.instances.has(settingsId)) {
      return;
    }
    if (ProviderClass) {
      const app = new ObsidianIO(this.plugin.app);
      const instance = new ProviderClass(source, this.plugin, app);
      this.instances.set(settingsId, instance);
      // Also update the internal sources list to keep it in sync.
      this.sources.push(source);

      // Call initialize() if provider supports it
      if (instance.initialize) {
        instance.initialize();
      }
    }
  }

  public async initializeInstances(): Promise<boolean> {
    const gen = ++this.initGeneration;
    for (const timer of this.providerRetryTimers.values()) {
      window.clearTimeout(timer);
    }
    this.providerRetryTimers.clear();
    this.providerRetryAttempts.clear();
    this.clearMutationRetryTimers();
    this.clearFileRetryTimers();
    this.reloadCoalescer.cancelAll();
    this.fileUpdateCoalescer.cancelAll();

    const sources = PluginState.getSettings().calendarSources;
    const newInstances = new Map<string, CalendarProvider<unknown>>();

    const loaded = await Promise.all(
      sources.map(async source => {
        const settingsId = source.id;
        if (!settingsId) {
          console.warn('Full Calendar: Calendar source is missing an ID.', source);
          return null;
        }
        const ProviderClass = await this.getProviderForType(source.type);
        if (!ProviderClass || gen !== this.initGeneration) {
          return null;
        }
        const app = new ObsidianIO(this.plugin.app);
        // Provider constructor accepts loosely typed config; pass source directly
        return [settingsId, new ProviderClass(source, this.plugin, app)] as const;
      })
    );

    if (gen !== this.initGeneration) {
      return false;
    }

    for (const entry of loaded) {
      if (entry) {
        newInstances.set(entry[0], entry[1]);
      }
    }

    // Safely teardown old instances and swap to the new ones in one synchronous block
    // after all asynchronous dynamic imports and instantiations have successfully completed.
    this.teardownAllInstances();
    this.instances.clear();
    for (const [key, val] of newInstances.entries()) {
      this.instances.set(key, val);
      // Call initialize() if provider supports it
      if (val.initialize) {
        val.initialize();
      }
    }

    // Re-read live SSOT so cosmetic name/color edits committed during async import are never clobbered
    this.updateSources(PluginState.getSettings().calendarSources);

    // Trigger workspace event to notify settings and other subscribers that instances are fully initialized
    this.plugin.app.workspace.trigger('full-calendar:instances-initialized');
    return true;
  }

  // Methods from IdentifierManager, delegated
  public generateId(): string {
    return this.identifierMapManager.generateId();
  }

  public async getSessionId(globalIdentifier: string): Promise<string | null> {
    return this.identifierMapManager.getSessionId(globalIdentifier);
  }

  public getGlobalIdentifier(event: OFCEvent, calendarId: string): string | null {
    return this.identifierMapManager.getGlobalIdentifier(event, calendarId);
  }

  public computeSyncKeyForEvent(event: OFCEvent, calendarId: string): string | null {
    return this.identifierMapManager.computeSyncKeyForEvent(event, calendarId);
  }

  public getCanonicalTitle(event: OFCEvent, calendarId: string): string {
    return this.identifierMapManager.getCanonicalTitle(event, calendarId);
  }

  public buildMap(store: {
    getAllEvents(): { event: OFCEvent; calendarId: string; id: string }[];
  }): void {
    this.identifierMapManager.buildMap(store);
  }

  public addMapping(event: OFCEvent, calendarId: string, sessionId: string): void {
    this.identifierMapManager.addMapping(event, calendarId, sessionId);
  }

  public removeMapping(sessionId: string): void {
    this.identifierMapManager.removeMapping(sessionId);
  }

  public clearIdentifierMap(): void {
    this.identifierMapManager.clear();
  }

  public async fetchAllEvents(): Promise<
    { calendarId: string; event: OFCEvent; location: EventLocation | null }[]
  > {
    if (!this.cache) {
      throw new Error('Cache not set on ProviderRegistry');
    }

    const results: { calendarId: string; event: OFCEvent; location: EventLocation | null }[] = [];
    const promises = [];

    for (const [settingsId, instance] of this.instances.entries()) {
      const promise = (async () => {
        try {
          if (!this.cache) {
            throw new Error('Cache not set on ProviderRegistry');
          }
          const cache = this.cache;
          const rawEvents = await instance.getEvents();
          rawEvents.forEach(([rawEvent, location]) => {
            const event = cache.enhancer.enhance(rawEvent);
            results.push({
              calendarId: settingsId,
              event,
              location
            });
          });
        } catch (e) {
          const source = this.getSource(settingsId);
          console.warn(`Full Calendar: Failed to load calendar source`, source, e);
          this.scheduleProviderReload(settingsId, instance, e);
        }
      })();
      promises.push(promise);
    }

    await Promise.allSettled(promises);
    return results;
  }

  /**
   * Fetch events from all providers using priority-based ordering.
   * Local providers (loadPriority < 100) load synchronously for immediate display.
   * Remote providers (loadPriority >= 100) load asynchronously and call onProviderComplete.
   */
  public async fetchAllByPriority(
    onProviderComplete?: (
      calendarId: string,
      events: [OFCEvent, EventLocation | null][]
    ) => void | Promise<void>,
    onAllComplete?: () => void | Promise<void>,
    shouldAbort?: () => boolean
  ): Promise<void> {
    if (!this.cache) {
      throw new Error('Cache not set on ProviderRegistry');
    }
    const isAborted = (): boolean => Boolean(shouldAbort?.());
    if (isAborted()) {
      return;
    }

    // Sort all providers by loadPriority (lower number = higher priority)
    const prioritizedProviders = Array.from(this.instances.entries()).sort(
      ([, a], [, b]) => a.loadPriority - b.loadPriority
    );

    // Split providers into local (!isRemote) and remote (isRemote)
    const localProviders = prioritizedProviders.filter(
      ([, provider]) => !provider.isRemote || provider.loadPriority < 100
    );
    const remoteProviders = prioritizedProviders.filter(
      ([, provider]) => provider.isRemote && provider.loadPriority >= 100
    );

    // --- STAGE 1: Critical Range Loading ---
    // Load events for +/- 3 months to make the calendar interactive quickly.
    const now = new Date();
    const stage1Range = {
      start: new Date(now.getFullYear(), now.getMonth() - 3, 1),
      end: new Date(now.getFullYear(), now.getMonth() + 4, 0, 23, 59, 59, 999)
    };

    // Helper to process results from a provider
    const processResults = async (
      settingsId: string,
      rawEvents: [OFCEvent, EventLocation | null][]
    ) => {
      if (onProviderComplete) {
        await onProviderComplete(settingsId, rawEvents);
      }
    };

    const getProviderName = (settingsId: string, instance: CalendarProvider<unknown>): string => {
      const source = this.getSource(settingsId);
      if (source && 'name' in source && typeof (source as { name?: string }).name === 'string') {
        return (source as { name: string }).name;
      }
      return instance.displayName || instance.type || settingsId;
    };

    // --- STAGE 1: Local Range Loading (+/- 3 months) ---
    const stage1LocalName = 'Stage 1 (Local - Range)';
    LoadDebugProfiler.startStage(stage1LocalName);

    const stage1LocalCounts = new Map<string, number>();
    const stage1LocalFailed = new Set<string>();

    const isMutationTainted = (settingsId: string, epochBefore: number): boolean => {
      if (!this.cache) return false;
      const hasActive = this.cache.hasActiveCalendarMutation?.(settingsId) ?? false;
      const epochAfter = this.cache.getCalendarMutationEpoch?.(settingsId) ?? 0;
      return hasActive || epochAfter !== epochBefore;
    };

    const stage1LocalPromise = Promise.allSettled(
      localProviders.map(async ([settingsId, instance]) => {
        const name = getProviderName(settingsId, instance);
        LoadDebugProfiler.startProvider(stage1LocalName, settingsId, name);
        try {
          if (isAborted()) {
            LoadDebugProfiler.endProvider(stage1LocalName, settingsId, 0, true);
            return;
          }
          const mutEpochBefore = this.cache?.getCalendarMutationEpoch?.(settingsId) ?? 0;
          const rawEvents = await instance.getEvents(stage1Range);
          if (isAborted() || this.instances.get(settingsId) !== instance) {
            LoadDebugProfiler.endProvider(stage1LocalName, settingsId, 0, true);
            return;
          }
          if (isMutationTainted(settingsId, mutEpochBefore)) {
            LoadDebugProfiler.endProvider(stage1LocalName, settingsId, 0, true);
            this.scheduleMutationTaintReload(settingsId);
            return;
          }
          stage1LocalCounts.set(settingsId, rawEvents.length);
          await processResults(settingsId, rawEvents);
          LoadDebugProfiler.endProvider(stage1LocalName, settingsId, rawEvents.length, true);
        } catch (e) {
          stage1LocalFailed.add(settingsId);
          const source = this.getSource(settingsId);
          console.warn(`Full Calendar: Failed to load local calendar source (Stage 1)`, source, e);
          const errorMsg = e instanceof Error ? e.message : String(e);
          LoadDebugProfiler.endProvider(stage1LocalName, settingsId, 0, false, errorMsg);
          if (!isAborted() && this.instances.get(settingsId) === instance) {
            this.scheduleProviderReload(settingsId, instance, e);
          }
        }
      })
    );

    // Allow fast local providers to paint within 150ms without blocking on slow warmups (e.g. Tasks).
    let fastPaintTimer: number | null = null;
    try {
      await Promise.race([
        stage1LocalPromise,
        new Promise<void>(resolve => {
          fastPaintTimer = window.setTimeout(resolve, 150);
        })
      ]);
    } finally {
      if (fastPaintTimer !== null) {
        window.clearTimeout(fastPaintTimer);
      }
    }

    // Call completion callback here so the calendar renders immediately with ready local data.
    if (onAllComplete && !isAborted()) {
      await onAllComplete();
    }

    // Ensure all Stage 1 local providers finish before moving to Stage 2.
    await stage1LocalPromise;
    LoadDebugProfiler.endStage(stage1LocalName);
    if (isAborted()) {
      return;
    }

    await yieldToMainThread();
    if (isAborted()) {
      return;
    }

    // --- STAGE 2: Local Full Loading ---
    if (localProviders.length > 0) {
      const stage2LocalName = 'Stage 2 (Local - Full)';
      LoadDebugProfiler.startStage(stage2LocalName);

      for (const [settingsId, instance] of localProviders) {
        if (isAborted()) {
          break;
        }
        const name = getProviderName(settingsId, instance);
        LoadDebugProfiler.startProvider(stage2LocalName, settingsId, name);
        try {
          if (this.instances.get(settingsId) !== instance) {
            LoadDebugProfiler.endProvider(stage2LocalName, settingsId, 0, true);
            continue;
          }
          // If the provider does not support two-stage loading, Stage 1 already scanned
          // 100% of its notes/tasks. Skip the redundant second full scan.
          if (!instance.supportsSecondStage) {
            const prevEventsCount = stage1LocalCounts.get(settingsId) ?? 0;
            LoadDebugProfiler.endProvider(stage2LocalName, settingsId, prevEventsCount, true);
            continue;
          }
          if (stage1LocalFailed.has(settingsId)) {
            LoadDebugProfiler.endProvider(
              stage2LocalName,
              settingsId,
              0,
              false,
              'Skipped after Stage 1 failure'
            );
            continue;
          }

          const mutEpochBefore = this.cache?.getCalendarMutationEpoch?.(settingsId) ?? 0;
          const rawEvents = await instance.getEvents();
          if (isAborted() || this.instances.get(settingsId) !== instance) {
            LoadDebugProfiler.endProvider(stage2LocalName, settingsId, 0, true);
            continue;
          }
          if (isMutationTainted(settingsId, mutEpochBefore)) {
            LoadDebugProfiler.endProvider(stage2LocalName, settingsId, 0, true);
            this.scheduleMutationTaintReload(settingsId);
            continue;
          }
          await processResults(settingsId, rawEvents);
          LoadDebugProfiler.endProvider(stage2LocalName, settingsId, rawEvents.length, true);
        } catch (e) {
          const errorMsg = e instanceof Error ? e.message : String(e);
          LoadDebugProfiler.endProvider(stage2LocalName, settingsId, 0, false, errorMsg);
          if (!isAborted() && this.instances.get(settingsId) === instance) {
            this.scheduleProviderReload(settingsId, instance, e);
          }
        }
        await yieldToMainThread();
      }

      LoadDebugProfiler.endStage(stage2LocalName);
    }

    if (isAborted()) {
      return;
    }
    await yieldToMainThread();
    if (isAborted()) {
      return;
    }

    if (remoteProviders.length > 0) {
      const MAX_REMOTE_CONCURRENCY = 6;
      const runWithConcurrency = async <T>(
        items: T[],
        limit: number,
        worker: (item: T) => Promise<void>
      ) => {
        let nextIndex = 0;
        const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
          while (nextIndex < items.length) {
            const current = items[nextIndex++];
            await worker(current);
          }
        });
        await Promise.allSettled(workers);
      };

      // --- STAGE 1: Remote Range Loading ---
      const stage1RemoteName = 'Stage 1 (Remote - Range)';
      LoadDebugProfiler.startStage(stage1RemoteName);

      const stage1RemoteEvents = new Map<string, [OFCEvent, EventLocation | null][]>();
      const stage1RemoteFailed = new Set<string>();

      await runWithConcurrency(
        remoteProviders,
        MAX_REMOTE_CONCURRENCY,
        async ([settingsId, instance]) => {
          const name = getProviderName(settingsId, instance);
          LoadDebugProfiler.startProvider(stage1RemoteName, settingsId, name);
          try {
            if (isAborted() || this.instances.get(settingsId) !== instance) {
              LoadDebugProfiler.endProvider(stage1RemoteName, settingsId, 0, true);
              return;
            }
            const mutEpochBefore = this.cache?.getCalendarMutationEpoch?.(settingsId) ?? 0;
            const rawEventsStage1 = await instance.getEvents(stage1Range);
            if (isAborted() || this.instances.get(settingsId) !== instance) {
              LoadDebugProfiler.endProvider(stage1RemoteName, settingsId, 0, true);
              return;
            }
            if (isMutationTainted(settingsId, mutEpochBefore)) {
              LoadDebugProfiler.endProvider(stage1RemoteName, settingsId, 0, true);
              this.scheduleMutationTaintReload(settingsId);
              return;
            }
            stage1RemoteEvents.set(settingsId, rawEventsStage1);
            await processResults(settingsId, rawEventsStage1);
            LoadDebugProfiler.endProvider(
              stage1RemoteName,
              settingsId,
              rawEventsStage1.length,
              true
            );
          } catch (e) {
            stage1RemoteFailed.add(settingsId);
            const source = this.getSource(settingsId);
            console.warn(
              `Full Calendar: Failed to load remote calendar source (Stage 1)`,
              source,
              e
            );
            const errorMsg = e instanceof Error ? e.message : String(e);
            LoadDebugProfiler.endProvider(stage1RemoteName, settingsId, 0, false, errorMsg);
            if (!isAborted() && this.instances.get(settingsId) === instance) {
              this.scheduleProviderReload(settingsId, instance, e);
            }
          }
        }
      );

      LoadDebugProfiler.endStage(stage1RemoteName);

      if (isAborted()) {
        return;
      }
      await yieldToMainThread();
      if (isAborted()) {
        return;
      }

      // --- STAGE 2: Remote Full Loading ---
      const stage2RemoteName = 'Stage 2 (Remote - Full)';
      LoadDebugProfiler.startStage(stage2RemoteName);

      await runWithConcurrency(
        remoteProviders,
        MAX_REMOTE_CONCURRENCY,
        async ([settingsId, instance]) => {
          const name = getProviderName(settingsId, instance);
          LoadDebugProfiler.startProvider(stage2RemoteName, settingsId, name);
          try {
            if (isAborted() || this.instances.get(settingsId) !== instance) {
              LoadDebugProfiler.endProvider(stage2RemoteName, settingsId, 0, true);
              return;
            }
            // Optimization: If the provider does not support two-stage loading (its Stage 1
            // getEvents(range) already retrieved the complete event set), skip the redundant
            // second network request. This also avoids the race where a Stage 2 partial result
            // wipes the Stage 1 populated cache via syncCalendar().
            if (!instance.supportsSecondStage) {
              const prevEvents = stage1RemoteEvents.get(settingsId) || [];
              LoadDebugProfiler.endProvider(stage2RemoteName, settingsId, prevEvents.length, true);
              if (!isAborted() && this.instances.get(settingsId) === instance) {
                await this.refreshProviderAuxiliaryData(settingsId, instance);
              }
              return;
            }
            if (stage1RemoteFailed.has(settingsId)) {
              LoadDebugProfiler.endProvider(
                stage2RemoteName,
                settingsId,
                0,
                false,
                'Skipped after Stage 1 failure'
              );
              return;
            }

            const mutEpochBefore = this.cache?.getCalendarMutationEpoch?.(settingsId) ?? 0;
            const rawEventsStage2 = await instance.getEvents();
            if (isAborted() || this.instances.get(settingsId) !== instance) {
              LoadDebugProfiler.endProvider(stage2RemoteName, settingsId, 0, true);
              return;
            }
            if (isMutationTainted(settingsId, mutEpochBefore)) {
              LoadDebugProfiler.endProvider(stage2RemoteName, settingsId, 0, true);
              this.scheduleMutationTaintReload(settingsId);
              return;
            }
            await processResults(settingsId, rawEventsStage2);
            if (!isAborted() && this.instances.get(settingsId) === instance) {
              await this.refreshProviderAuxiliaryData(settingsId, instance);
            }
            LoadDebugProfiler.endProvider(
              stage2RemoteName,
              settingsId,
              rawEventsStage2.length,
              true
            );
          } catch (e) {
            const source = this.getSource(settingsId);
            console.warn(
              `Full Calendar: Failed to load remote calendar source (Stage 2)`,
              source,
              e
            );
            const errorMsg = e instanceof Error ? e.message : String(e);
            LoadDebugProfiler.endProvider(stage2RemoteName, settingsId, 0, false, errorMsg);
            if (!isAborted() && this.instances.get(settingsId) === instance) {
              this.scheduleProviderReload(settingsId, instance, e);
            }
          }
        }
      );

      LoadDebugProfiler.endStage(stage2RemoteName);
      if (!isAborted()) {
        this.lastRevalidation = Date.now();
      }
    }

    if (!onAllComplete && !isAborted()) {
      this.cache?.resync();
    }
  }

  private getRetryPolicy(instance: CalendarProvider<unknown>): ProviderLoadRetryPolicy | null {
    return instance.getLoadRetryPolicy?.() ?? null;
  }

  private async refreshProviderAuxiliaryData(
    settingsId: string,
    instance: CalendarProvider<unknown>
  ): Promise<void> {
    const auxiliaryProvider = instance as unknown as {
      refreshTaskBacklogItems?: () => Promise<unknown>;
      refreshUndatedTasks?: () => Promise<unknown>;
    };

    const refresh =
      auxiliaryProvider.refreshTaskBacklogItems ?? auxiliaryProvider.refreshUndatedTasks;

    if (typeof refresh !== 'function') {
      return;
    }

    try {
      await refresh.call(auxiliaryProvider);
      this.refreshBacklogViews();
    } catch (e) {
      const source = this.getSource(settingsId);
      console.warn('Full Calendar: Failed to refresh provider auxiliary data', source, e);
    }
  }

  private scheduleProviderReload(
    settingsId: string,
    instance: CalendarProvider<unknown>,
    reason?: unknown
  ): void {
    const policy = this.getRetryPolicy(instance);
    if (!policy || !this.cache) {
      return;
    }

    if (this.providerRetryTimers.has(settingsId)) {
      return;
    }

    const attempts = this.providerRetryAttempts.get(settingsId) ?? 0;
    if (policy.maxAttempts !== undefined && attempts >= policy.maxAttempts) {
      console.warn(`Full Calendar: Provider "${settingsId}" exhausted reload attempts.`, reason);
      return;
    }

    const timer = window.setTimeout(() => {
      this.providerRetryTimers.delete(settingsId);
      this.providerRetryAttempts.set(settingsId, attempts + 1);
      void this.reloadProvider(settingsId);
    }, policy.retryDelayMs);

    this.providerRetryTimers.set(settingsId, timer);
  }

  private reloadProvider(settingsId: string): Promise<void> {
    if (!this.cache || (this.cache.initialized === false && !this.cache.isPopulating)) {
      return Promise.resolve();
    }

    return this.reloadCoalescer.run(settingsId, async () => {
      const instance = this.instances.get(settingsId);
      if (
        !instance ||
        !this.cache ||
        (this.cache.initialized === false && !this.cache.isPopulating)
      ) {
        return;
      }

      try {
        const mutEpochBefore = this.cache.getCalendarMutationEpoch?.(settingsId) ?? 0;
        const rawEvents = await instance.getEvents();
        if (!this.cache || this.instances.get(settingsId) !== instance) {
          return;
        }
        if (
          (this.cache.hasActiveCalendarMutation?.(settingsId) ?? false) ||
          (this.cache.getCalendarMutationEpoch?.(settingsId) ?? 0) !== mutEpochBefore
        ) {
          this.scheduleMutationTaintReload(settingsId);
          return;
        }
        await this.cache.syncCalendar(settingsId, rawEvents);
        await this.refreshProviderAuxiliaryData(settingsId, instance);
        this.providerRetryAttempts.delete(settingsId);
        this.refreshBacklogViews();
      } catch (e) {
        const source = this.getSource(settingsId);
        console.warn(`Full Calendar: Delayed provider reload failed`, source, e);
        this.scheduleProviderReload(settingsId, instance, e);
      }
    });
  }

  public reloadProviderNow(settingsId: string): void {
    const timer = this.providerRetryTimers.get(settingsId);
    if (timer) {
      window.clearTimeout(timer);
      this.providerRetryTimers.delete(settingsId);
    }
    this.providerRetryAttempts.delete(settingsId);
    void this.reloadProvider(settingsId);
  }

  public async createEventInProvider(
    settingsId: string,
    event: OFCEvent
  ): Promise<[OFCEvent, EventLocation | null]> {
    const instance = this.instances.get(settingsId);
    if (!instance) {
      throw new Error(`Provider instance with ID ${settingsId} not found.`);
    }
    return instance.createEvent(event);
  }

  private resolveHydratedHandle(
    instance: CalendarProvider<unknown>,
    event: OFCEvent,
    locationHint?: { path: string; lineNumber: number | undefined } | null
  ): EventHandle | null {
    const handle = instance.getEventHandle(event);
    if (handle && locationHint && !handle.location) {
      handle.location = locationHint;
    }
    return handle;
  }

  public async updateEventInProvider(
    sessionId: string,
    calendarId: string,
    oldEventData: OFCEvent,
    newEventData: OFCEvent
  ): Promise<EventLocation | null> {
    const instance = this.instances.get(calendarId);
    if (!instance) {
      throw new Error(`Provider instance with ID ${calendarId} not found.`);
    }
    const details = this.cache?.store.getEventDetails(sessionId);
    const handle = this.resolveHydratedHandle(instance, oldEventData, details?.location);
    if (!handle) {
      throw new Error(`Could not generate a persistent handle for the event being modified.`);
    }

    return instance.updateEvent(handle, oldEventData, newEventData);
  }

  public canRelocateBetweenProviders(sourceCalendarId: string, targetCalendarId: string): boolean {
    const sourceInstance = this.instances.get(sourceCalendarId);
    const targetInstance = this.instances.get(targetCalendarId);
    if (!sourceInstance || !targetInstance || !isInPlaceRelocatableProvider(targetInstance)) {
      return false;
    }
    return targetInstance.canRelocateFrom(sourceInstance);
  }

  public async relocateEventInProvider(
    sourceCalendarId: string,
    targetCalendarId: string,
    oldEventData: OFCEvent,
    newEventData: OFCEvent,
    sourceLocation?: { path: string; lineNumber: number | undefined } | null,
    options?: RelocateEventOptions
  ): Promise<[OFCEvent, EventLocation | null]> {
    const sourceInstance = this.instances.get(sourceCalendarId);
    if (!sourceInstance) {
      throw new Error(`Provider instance with ID ${sourceCalendarId} not found.`);
    }
    const targetInstance = this.instances.get(targetCalendarId);
    if (!targetInstance) {
      throw new Error(`Provider instance with ID ${targetCalendarId} not found.`);
    }
    if (
      !isInPlaceRelocatableProvider(targetInstance) ||
      !targetInstance.canRelocateFrom(sourceInstance)
    ) {
      throw new Error(
        `In-place relocation from "${sourceCalendarId}" to "${targetCalendarId}" is not supported.`
      );
    }

    const handle = this.resolveHydratedHandle(sourceInstance, oldEventData, sourceLocation);
    if (!handle) {
      throw new Error(`Could not generate a persistent handle for the event being relocated.`);
    }

    return targetInstance.relocateEventFrom(
      handle,
      oldEventData,
      newEventData,
      sourceInstance,
      options
    );
  }

  public async deleteEventInProvider(
    sessionId: string,
    event: OFCEvent,
    calendarId: string
  ): Promise<void> {
    const instance = this.instances.get(calendarId);
    if (!instance) {
      throw new Error(`Provider instance with ID ${calendarId} not found.`);
    }
    const details = this.cache?.store.getEventDetails(sessionId);
    const handle = this.resolveHydratedHandle(instance, event, details?.location);

    if (handle) {
      await instance.deleteEvent(handle);
    } else {
      console.warn(
        `Could not generate a persistent handle for the event being deleted. Proceeding with deletion from cache only.`
      );
    }
  }

  public handleAuxiliaryFileChange(pathOrFolder: string, isFolder = false): void {
    for (const [settingsId, instance] of this.instances.entries()) {
      if (!isAuxiliaryFileProvider(instance)) {
        continue;
      }
      const matches = isFolder
        ? Boolean(instance.watchesAuxiliaryFolder?.(pathOrFolder))
        : instance.watchesAuxiliaryFile(pathOrFolder);
      if (matches) {
        this.reloadProviderNow(settingsId);
      }
    }
  }

  // NOTE: Keep handleFileUpdate and handleFileDelete stubs for now.
  public async handleFileUpdate(file: TFile): Promise<void> {
    if (!this.cache || (this.cache.initialized === false && !this.cache.isPopulating)) return;
    const expectedPath = normalizeVaultPath(file.path);
    if (!expectedPath) return;

    return this.fileUpdateCoalescer.run(expectedPath, async () => {
      if (!this.cache || (this.cache.initialized === false && !this.cache.isPopulating)) return;
      if (normalizeVaultPath(file.path) !== expectedPath) return;
      const delEpochBefore = this.fileDeleteEpoch.get(expectedPath) ?? 0;

      const existingCalendarsInFile = new Set(
        (this.cache.store?.getEventsInFile?.(file) ?? []).map(
          (e: { calendarId: string }) => e.calendarId
        )
      );

      // Find all *local* provider instances that might be interested in this file.
      const interestedInstances: {
        instance: CalendarProvider<unknown> & {
          getEventsInFile: (f: TFile) => Promise<[OFCEvent, EventLocation | null][]>;
        };
        config: CalendarInfo;
        settingsId: string;
        mutEpochBefore: number;
      }[] = [];
      for (const [settingsId, instance] of this.instances.entries()) {
        if (isFileSyncableProvider(instance)) {
          const sourceInfo = this.getSource(settingsId);
          if (!sourceInfo) continue;

          // Include providers that already own events in this file (so removing date frontmatter
          // clears stale events) as well as providers that deem the file relevant.
          const isRelevant =
            existingCalendarsInFile.has(settingsId) ||
            (instance.isFileRelevant ? instance.isFileRelevant(file) : false);

          if (isRelevant) {
            interestedInstances.push({
              instance,
              config: sourceInfo,
              settingsId,
              mutEpochBefore: this.cache.getCalendarMutationEpoch?.(settingsId) ?? 0
            });
          }
        }
      }

      if (interestedInstances.length === 0) {
        return;
      }

      // Run interested providers concurrently with per-provider error & mutation-taint isolation.
      const results = await Promise.allSettled(
        interestedInstances.map(async item => ({
          item,
          events: await item.instance.getEventsInFile(file)
        }))
      );

      if (
        !this.cache ||
        normalizeVaultPath(file.path) !== expectedPath ||
        (this.fileDeleteEpoch.get(expectedPath) ?? 0) !== delEpochBefore
      ) {
        return;
      }

      const allNewEvents: {
        event: OFCEvent;
        location: EventLocation | null;
        calendarId: string;
      }[] = [];
      const managedCalendarIds: string[] = [];
      let needsRetry = false;

      for (const result of results) {
        if (result.status !== 'fulfilled') {
          console.warn(
            `Full Calendar: Provider failed during handleFileUpdate(${expectedPath})`,
            result.reason
          );
          continue;
        }
        const { item, events: eventsFromFile } = result.value;
        const { settingsId, mutEpochBefore, instance } = item;
        if (this.instances.get(settingsId) !== instance) {
          continue;
        }
        const hasActiveMut = this.cache.hasActiveCalendarMutation?.(settingsId) ?? false;
        const mutEpochAfter = this.cache.getCalendarMutationEpoch?.(settingsId) ?? 0;
        if (hasActiveMut || mutEpochAfter !== mutEpochBefore) {
          needsRetry = true;
          continue;
        }

        managedCalendarIds.push(settingsId);
        this.cache.bumpCalendarMutationEpoch?.(settingsId);
        for (const [event, location] of eventsFromFile) {
          allNewEvents.push({ event, location, calendarId: settingsId });
        }
      }

      if (managedCalendarIds.length > 0) {
        await this.cache.syncFile(file, allNewEvents, managedCalendarIds);
      }
      if (needsRetry) {
        this.scheduleFileRetry(file, expectedPath);
      }
    });
  }

  public async handleFileDelete(path: string): Promise<void> {
    if (!this.cache || (this.cache.initialized === false && !this.cache.isPopulating)) return;
    if (!normalizeFolderPrefix(path)) return;

    // Scope deletions to file-backed local providers so provider-driven caches (e.g. Tasks) are untouched.
    const managedCalendarIds: string[] = [];
    for (const [settingsId, instance] of this.instances.entries()) {
      if (isFileSyncableProvider(instance)) {
        managedCalendarIds.push(settingsId);
      }
    }
    if (managedCalendarIds.length === 0) return;

    const matchingPaths = this.cache.store?.getIndexedPathsMatchingPrefix?.(path);
    const targets = matchingPaths && matchingPaths.length > 0 ? matchingPaths : [path];
    for (const targetPath of targets) {
      const key = normalizeVaultPath(targetPath);
      if (!key) continue;
      this.fileDeleteEpoch.set(key, (this.fileDeleteEpoch.get(key) ?? 0) + 1);
      const retryTimer = this.fileRetryTimers.get(key);
      if (retryTimer !== undefined) {
        window.clearTimeout(retryTimer);
        this.fileRetryTimers.delete(key);
      }
      this.fileUpdateCoalescer.cancel(key);
      await this.fileUpdateCoalescer.run(key, async () => {
        if (!this.cache || (this.cache.initialized === false && !this.cache.isPopulating)) return;
        const vault = this.plugin?.app?.vault;
        if (
          typeof vault?.getAbstractFileByPath === 'function' &&
          vault.getAbstractFileByPath(targetPath) instanceof TFile
        ) {
          return;
        }
        const getEventsInFile = this.cache.store?.getEventsInFile?.bind(this.cache.store);
        const ownerIds = getEventsInFile
          ? new Set(getEventsInFile({ path: targetPath }).map(e => e.calendarId))
          : null;
        const fileName = targetPath.split('/').pop() || targetPath;
        const dotIdx = fileName.lastIndexOf('.');
        const probeCandidate: unknown = Object.assign(Object.create(TFile.prototype), {
          path: targetPath,
          name: fileName,
          extension: dotIdx > 0 ? fileName.slice(dotIdx + 1) : '',
          stat: { ctime: 0, mtime: 0, size: 0 }
        });
        const probeFile = probeCandidate instanceof TFile ? probeCandidate : null;
        if (probeFile && !('basename' in probeFile)) {
          Object.defineProperty(probeFile, 'basename', {
            value: dotIdx > 0 ? fileName.slice(0, dotIdx) : fileName,
            configurable: true
          });
        }
        for (const calId of managedCalendarIds) {
          const inst = this.instances.get(calId);
          let isFileRelevant = false;
          if (probeFile && inst && isFileSyncableProvider(inst)) {
            try {
              isFileRelevant = Boolean(inst.isFileRelevant?.(probeFile));
            } catch {
              isFileRelevant = true;
            }
          }
          const isRelevant = !ownerIds || ownerIds.has(calId) || isFileRelevant;
          if (isRelevant) {
            this.cache.bumpCalendarMutationEpoch?.(calId);
          }
        }
        await this.cache.syncFile({ path: targetPath }, [], managedCalendarIds);
      });
    }
  }

  // Add these properties for remote revalidation
  private revalidating = false;
  private lastRevalidation = 0;

  public revalidateRemoteCalendars(force = false): void {
    if (!this.cache) return;
    if (this.revalidating) {
      return;
    }
    const now = Date.now();

    if (!force && now - this.lastRevalidation < MILLICONDS_BETWEEN_REVALIDATIONS) {
      return;
    }

    const remoteInstances = Array.from(this.instances.entries()).filter(
      ([_, instance]) => instance.isRemote
    );

    if (remoteInstances.length === 0) {
      return;
    }

    this.revalidating = true;
    showNotice(t('notices.revalidatingRemotes'));

    const promises = remoteInstances.map(([settingsId, instance]) => {
      const mutEpochBefore = this.cache?.getCalendarMutationEpoch?.(settingsId) ?? 0;
      return Promise.all([
        instance.getEvents().then(async events => {
          if (!this.cache || this.instances.get(settingsId) !== instance) {
            return;
          }
          if (
            (this.cache.hasActiveCalendarMutation?.(settingsId) ?? false) ||
            (this.cache.getCalendarMutationEpoch?.(settingsId) ?? 0) !== mutEpochBefore
          ) {
            this.scheduleMutationTaintReload(settingsId);
            return;
          }
          await this.cache.syncCalendar(settingsId, events);
        }),
        this.refreshProviderAuxiliaryData(settingsId, instance)
      ]).catch((err: Error) => {
        const source = this.getSource(settingsId);
        const name = source && 'name' in source ? (source as { name: string }).name : instance.type;
        throw new Error(`Failed to revalidate calendar "${name}": ${err.message}`);
      });
    });

    void Promise.allSettled(promises).then(results => {
      this.revalidating = false;
      this.lastRevalidation = Date.now();
      const errors = results.flatMap(result =>
        result.status === 'rejected' ? [result.reason as Error] : []
      );
      if (errors.length > 0) {
        showNotice(t('notices.revalidationFailed'));
        errors.forEach(reason => {
          console.error(`Full Calendar: Revalidation failed.`, reason);
        });
      } else {
        showNotice(t('notices.revalidationSuccess'));
      }
    });
  }

  public getInstance(id: string): CalendarProvider<unknown> | undefined {
    return this.instances.get(id);
  }

  public getCapabilities(id: string): CalendarProviderCapabilities | null {
    const instance = this.instances.get(id);
    if (!instance) {
      return null;
    }
    return instance.getCapabilities();
  }

  public async createInstanceOverrideInProvider(
    calendarId: string,
    masterEvent: OFCEvent,
    instanceDate: string,
    newEventData: OFCEvent
  ): Promise<[OFCEvent, EventLocation | null]> {
    const instance = this.instances.get(calendarId);
    if (!instance) {
      throw new Error(`Provider instance with ID ${calendarId} not found.`);
    }
    return instance.createInstanceOverride(masterEvent, instanceDate, newEventData);
  }

  // Add pub/sub event bus logic for settings changes
  private onSourcesChanged = (): void => {
    this.sourcesChangedRunner.runDetached(async () => {
      if (!this.cache) return;

      // This is the "nuclear reset" logic moved from main.ts
      const isCurrent = await this.initializeInstances();
      if (!isCurrent || !this.cache) return;

      // Use the centralized backlog lifecycle management
      this.syncBacklogManagerLifecycle();

      this.cache.reset();
      await this.cache.populate();

      this.refreshBacklogViews();
    });
  };

  /**
   * Synchronizes the Task Backlog Manager lifecycle based on provider availability.
   * This method centralizes the logic for loading/unloading the backlog based on
   * whether any configured provider exposes the task backlog contract.
   */
  public syncBacklogManagerLifecycle(): void {
    if (this.getTaskBacklogProviders().length > 0) {
      if (!this.taskBacklogManager.getIsLoaded()) {
        this.taskBacklogManager.onload();
      }
    } else if (this.taskBacklogManager.getIsLoaded()) {
      this.taskBacklogManager.onunload();
    }
  }

  private onSettingsUpdated = (): void => {
    for (const instance of this.instances.values()) {
      if (isLinkedNoteCapableProvider(instance)) {
        instance.linkedNoteIndex?.syncWithSettings(true);
      }
    }
  };

  public listenForSourceChanges(): void {
    // Obsidian's Workspace interface doesn't declare custom events; cast only the event emitter portion
    const workspace = this.plugin.app.workspace as unknown as {
      on: (name: string, cb: () => void) => void;
    };
    workspace.on('full-calendar:sources-changed', this.onSourcesChanged);
    workspace.on('full-calendar:settings-updated', this.onSettingsUpdated);
  }

  public stopListening(): void {
    const workspace = this.plugin.app.workspace as unknown as {
      off: (name: string, cb: () => void) => void;
    };
    workspace.off('full-calendar:sources-changed', this.onSourcesChanged);
    workspace.off('full-calendar:settings-updated', this.onSettingsUpdated);

    this.initGeneration++;
    this.teardownAllInstances();

    for (const timer of this.providerRetryTimers.values()) {
      window.clearTimeout(timer);
    }
    this.providerRetryTimers.clear();
    this.providerRetryAttempts.clear();
    this.clearMutationRetryTimers();
    this.clearFileRetryTimers();
    this.sourcesChangedRunner.cancel();
    this.reloadCoalescer.cancelAll();
    this.fileUpdateCoalescer.cancelAll();
  }

  public async resolveSessionIdForUpdate(
    calendarId: string,
    persistentId: string,
    eventHint?: OFCEvent
  ): Promise<string | null> {
    const globalIdentifier = `${calendarId}::${persistentId}`;
    let sessionId = await this.getSessionId(globalIdentifier);
    if (!sessionId) {
      sessionId = this.resolveSessionIdFromStoreFallback(calendarId, persistentId, eventHint);
      if (sessionId) {
        this.repairMappingFromStore(calendarId, sessionId);
      }
    }
    return sessionId;
  }

  /**
   * The provider-facing entry point for syncing state.
   * Accepts a payload with persistent IDs, translates them to session IDs
   * inside CacheSyncHandler's serialized syncChain, and executes them.
   */
  public async processProviderUpdates(
    calendarId: string,
    updates: {
      additions: { event: OFCEvent; location: EventLocation | null }[];
      updates: { persistentId: string; event: OFCEvent; location: EventLocation | null }[];
      deletions: string[];
    }
  ): Promise<void> {
    if (!this.cache || (this.cache.initialized === false && !this.cache.isPopulating)) return;

    await this.cache.processProviderUpdates(calendarId, {
      additions: updates.additions,
      updates: updates.updates,
      deletions: [],
      persistentDeletions: updates.deletions
    });
  }

  public getActiveProviders(): CalendarProvider<unknown>[] {
    return Array.from(this.instances.values());
  }

  public getTaskBacklogProviders(): (CalendarProvider<unknown> & TaskBacklogProvider)[] {
    return this.getActiveProviders().filter(
      (provider): provider is CalendarProvider<unknown> & TaskBacklogProvider => {
        const maybeProvider = provider as Partial<TaskBacklogProvider>;
        return (
          typeof maybeProvider.getTaskBacklogInfo === 'function' &&
          typeof maybeProvider.getTaskBacklogItems === 'function'
        );
      }
    );
  }

  public getBacklogProviderForTask(
    taskId: string
  ): (CalendarProvider<unknown> & TaskBacklogProvider) | null {
    const providers = this.getTaskBacklogProviders();
    return providers.find(provider => provider.ownsTaskId(taskId)) ?? null;
  }
}
