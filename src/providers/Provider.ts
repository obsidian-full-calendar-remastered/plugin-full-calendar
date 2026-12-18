import { OFCEvent, EventLocation } from '../types';
import {
  EventHandle,
  ProviderConfigContext,
  FCReactComponent,
  ProviderSettingsRowProps
} from './typesProvider';
import type FullCalendarPlugin from '../main';
import { LivePreviewDecorator } from '../features/livepreview/LivePreviewDecorator';
import type { TFile } from 'obsidian';
import type { LinkedNoteIndex } from './utils/LinkedNoteIndex';

/**
 * Declares how a calendar provider persists task state (`isTask` / `completed`).
 *
 * - `'none'`: Plain events only; task fields cannot be persisted.
 * - `'optional'`: Events can be toggled between plain events and tasks.
 * - `'task-only'`: Every item is natively a task and cannot have its checkbox removed.
 */
export type ProviderTaskSupport = 'none' | 'optional' | 'task-only';

export interface CalendarProviderCapabilities {
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  hasCustomEditUI?: boolean; // This is the new capability
  supportsAlarms?: boolean;
  supportsMultiDay?: boolean;
  supportsTimedEvents?: boolean;
  supportsRecurrence?: boolean;
  supportsRecurringTasks?: boolean;
  /**
   * Optional override for providers where plain events support multi-day spans
   * (`supportsMultiDay: true`) but tasks do not (e.g., CalDAV VTODOs).
   */
  supportsTaskMultiDay?: boolean;
  ownsRecurringInstanceOverrides?: boolean;
  taskSupport?: ProviderTaskSupport;
  contextMenu?: {
    allowGenericTaskActions?: boolean;
    allowDisplayActions?: boolean;
    providesNativeTaskSemantics?: boolean;
  };
}

/**
 * Resolves the effective task support mode from a provider's capabilities,
 * preserving backwards-compatible defaults when `taskSupport` is omitted.
 */
export function resolveProviderTaskSupport(
  capabilities?: CalendarProviderCapabilities | null
): ProviderTaskSupport {
  if (!capabilities) {
    return 'none';
  }
  if (capabilities.taskSupport) {
    return capabilities.taskSupport;
  }
  if (capabilities.contextMenu?.providesNativeTaskSemantics) {
    return 'task-only';
  }
  if (!capabilities.canEdit && !capabilities.canCreate) {
    return 'none';
  }
  return 'optional';
}

/**
 * Resolves whether a provider can persist multi-day event spans (`endDate` distinct from start date),
 * preserving backwards-compatible defaults when `supportsMultiDay` is omitted.
 */
export function resolveProviderSupportsMultiDay(
  capabilities?: CalendarProviderCapabilities | null,
  isTaskItem = false
): boolean {
  if (!capabilities) {
    return false;
  }
  if (isTaskItem && capabilities.supportsTaskMultiDay !== undefined) {
    return capabilities.supportsTaskMultiDay;
  }
  if (capabilities.supportsMultiDay !== undefined) {
    return capabilities.supportsMultiDay;
  }
  return resolveProviderTaskSupport(capabilities) !== 'task-only';
}

/**
 * Resolves whether a provider can persist start/end times (`allDay: false`),
 * defaulting to `true` when omitted.
 */
export function resolveProviderSupportsTimedEvents(
  capabilities?: CalendarProviderCapabilities | null
): boolean {
  return capabilities?.supportsTimedEvents ?? true;
}

/**
 * Resolves whether a provider supports recurring series (with an optional override
 * for task items, e.g. CalDAV VEVENTs vs VTODOs).
 */
export function resolveProviderSupportsRecurrence(
  capabilities?: CalendarProviderCapabilities | null,
  isTaskItem = false
): boolean {
  if (!capabilities) {
    return true;
  }
  if (isTaskItem && capabilities.supportsRecurringTasks !== undefined) {
    return capabilities.supportsRecurringTasks;
  }
  if (capabilities.supportsRecurrence !== undefined) {
    return capabilities.supportsRecurrence;
  }
  return resolveProviderTaskSupport(capabilities) !== 'task-only';
}

export interface TaskBacklogInfo {
  id: string;
  name: string;
  title?: string;
  supportsCreate?: boolean;
}

export interface TaskBacklogItem {
  id: string;
  title: string;
  completed: boolean;
  subtitle?: string;
  sourceId?: string;
}

export interface TaskBacklogProvider {
  getTaskBacklogInfo(): TaskBacklogInfo;
  getTaskBacklogItems(): Promise<TaskBacklogItem[]>;
  createTaskBacklogItem?(title: string): Promise<TaskBacklogItem>;
  setTaskBacklogItemComplete?(taskId: string, isDone: boolean): Promise<boolean>;
  openTaskBacklogItem?(taskId: string): Promise<void>;
  deleteTaskBacklogItem?(taskId: string): Promise<void>;
  refreshTaskBacklogItems?(): Promise<TaskBacklogItem[]>;
  ownsTaskId(taskId: string): boolean;
  scheduleTask(taskId: string, date: Date, allDay?: boolean): Promise<void>;
  unscheduleTask?(taskId: string): Promise<void>;
  validateTaskSchedule?(taskId: string, date: Date): Promise<{ isValid: boolean; reason?: string }>;
}

export interface LinkedNoteCapableProvider {
  linkedNoteIndex?: LinkedNoteIndex;
  createLinkedNote?: (
    event: OFCEvent,
    instanceDate?: string,
    templateContentOverride?: string
  ) => Promise<TFile | null>;
}

export function isLinkedNoteCapableProvider(
  provider: unknown
): provider is LinkedNoteCapableProvider {
  if (!provider || typeof provider !== 'object') {
    return false;
  }
  const candidate = provider as LinkedNoteCapableProvider;
  return (
    candidate.linkedNoteIndex !== undefined || typeof candidate.createLinkedNote === 'function'
  );
}

export class RecoverableProviderLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecoverableProviderLoadError';
  }
}

export class DelegatedProviderActionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DelegatedProviderActionError';
  }
}

export interface ProviderLoadRetryPolicy {
  retryDelayMs: number;
  maxAttempts?: number;
}

export interface ProviderEventContext {
  eventId: string;
  event: OFCEvent;
  calendarId: string;
  location: { path: string; lineNumber: number | undefined } | null;
  display?: string;
  title: string;
  start?: Date | null;
  startStr?: string | null;
  plugin: FullCalendarPlugin;
}

export interface EventContextAction {
  id: string;
  title: string;
  icon?: string;
  disabled?: boolean;
  visible?: boolean;
  run(): Promise<void> | void;
}

export interface RecurringInstanceState {
  completed: boolean;
  skipped: boolean;
}

export interface CalendarProvider<TConfig> {
  readonly type: string;
  readonly displayName: string;
  readonly isRemote: boolean;
  readonly loadPriority: number;

  /**
   * Whether this provider supports two-stage loading (range-limited first stage,
   * followed by a full background fetch in the second stage).
   *
   * Providers that do not filter by date range (e.g. local notes, tasks, bases, ICS)
   * return all their events in stage 1, so running stage 2 is redundant and should be skipped.
   *
   * Defaults to `false`. Set to `true` on range-aware providers (e.g. DailyNoteProvider, CalDAVProvider).
   */
  readonly supportsSecondStage?: boolean;

  /**
   * Optional initialization hook called after provider instance is created.
   * Use this to subscribe to external events or set up live watchers.
   */
  initialize?(): void;

  /**
   * Optional teardown hook called before a provider instance is replaced or unloaded.
   * Use this to detach workspace listeners, cancel timers, and abort in-flight syncs.
   */
  teardown?(): void;

  /**
   * Optional hook called when EventCache.reset() clears cached events while keeping
   * existing provider instances alive (e.g. "Reset cache" command).
   */
  onCacheReset?(): void;

  /**
   * Optional retry policy for providers that may be temporarily unavailable during
   * Obsidian startup. The registry owns the delayed retry loop so views can render
   * while provider data catches up in the background.
   */
  getLoadRetryPolicy?(): ProviderLoadRetryPolicy | null;

  getCapabilities(): CalendarProviderCapabilities;

  getEventHandle(event: OFCEvent): EventHandle | null;

  getEvents(range?: { start: Date; end: Date }): Promise<[OFCEvent, EventLocation | null][]>;
  getEventsInFile?(file: import('obsidian').TFile): Promise<[OFCEvent, EventLocation | null][]>;
  isFileRelevant?(file: import('obsidian').TFile): boolean;

  createEvent(event: OFCEvent): Promise<[OFCEvent, EventLocation | null]>;
  updateEvent(
    handle: EventHandle,
    oldEventData: OFCEvent,
    newEventData: OFCEvent
  ): Promise<EventLocation | null>;
  deleteEvent(handle: EventHandle): Promise<void>;

  createInstanceOverride(
    masterEvent: OFCEvent,
    instanceDate: string,
    newEventData: OFCEvent
  ): Promise<[OFCEvent, EventLocation | null]>;

  /**
   * Optional: A provider-specific method for toggling the completion status of a task.
   * If implemented, this will be called instead of the default behavior when a task checkbox
   * in the UI is toggled. The provider is responsible for persisting the change and triggering
   * any necessary cache updates.
   * @param eventId The session ID of the event to toggle.
   * @param isDone The desired completion state.
   * @returns A promise that resolves to `true` on success and `false` on failure.
   */
  toggleComplete?(eventId: string, isDone: boolean): Promise<boolean>;

  /**
   * Optional: Called before a drag-and-drop scheduling action is committed.
   * The provider can implement this to enforce rules, like preventing a task
   * from being scheduled after its due date.
   * @param event The event being scheduled. For undated tasks, this may be a stub.
   * @param date The date the event is being dropped on.
   * @returns An object indicating if the action is valid and an optional reason for the user.
   */
  canBeScheduledAt?(event: OFCEvent, date: Date): Promise<{ isValid: boolean; reason?: string }>;

  /**
   * Optional provider-specific event context actions. Generic actions are
   * contributed by the UI menu builder based on capabilities; providers can add
   * actions here when their source has native semantics the UI should not guess.
   */
  getEventContextActions?(
    context: ProviderEventContext
  ): EventContextAction[] | Promise<EventContextAction[]>;

  getConfigurationComponent(): FCReactComponent<{
    plugin: FullCalendarPlugin;
    config: Partial<TConfig>;
    onConfigChange: (newConfig: Partial<TConfig>) => void;
    context: ProviderConfigContext;
    onSave: (finalConfig: TConfig | TConfig[]) => void;
    onClose: () => void;
  }>;

  getSettingsRowComponent(): FCReactComponent<ProviderSettingsRowProps>;

  getEditorDecorator?(): LivePreviewDecorator;
}

/**
 * Optional interface for providers that can produce a cheap, deterministic
 * sync key for events. Used by EventCache.syncCalendar() and syncFile()
 * to perform efficient keyed-identity diffing instead of nuke-and-rebuild.
 *
 * This is a separate interface following the Interface Segregation Principle:
 * providers that don't implement it will fall back to a default key derivation.
 *
 * IMPORTANT: The sync key MUST be deterministic — the same event data must
 * always produce the same key string. It must also be unique within a calendar
 * (no two different events in the same calendar should produce the same key).
 */
export interface SyncKeyProvider {
  /**
   * Computes a lightweight, deterministic key that uniquely identifies an event
   * within this calendar. This MUST be a pure function with no I/O — no vault
   * scans, no network calls, no file reads. String operations only.
   *
   * The key is used for set-diffing during sync: events with the same key in
   * old and new sets are considered "the same event" and their session IDs
   * are reused, avoiding unnecessary UI churn and mapping work.
   */
  computeSyncKey(event: OFCEvent): string;
}

export interface CanonicalTitleProvider {
  getCanonicalTitle(event: OFCEvent): string;
}

/**
 * Optional interface for providers that own recurring-instance semantics.
 *
 * This keeps provider-specific recurrence state (for example, arrays of completed
 * or skipped dates) encapsulated inside each provider and exposes only a generic,
 * provider-agnostic contract to core/UI layers.
 */
export interface RecurringInstanceStateProvider {
  getRecurringInstanceState(
    event: OFCEvent,
    instanceDate: string
  ): Promise<RecurringInstanceState | null>;

  setRecurringInstanceState(
    event: OFCEvent,
    instanceDate: string,
    nextState: RecurringInstanceState
  ): Promise<boolean>;
}

/**
 * Optional interface for providers backed by an auxiliary vault file (e.g. a `.base`
 * definition or a local `.ics` file) so modifications/renames/deletes of that file
 * trigger a provider reload without hardcoding provider types in main.ts.
 */
export interface AuxiliaryFileProvider {
  watchesAuxiliaryFile(filePath: string): boolean;
  watchesAuxiliaryFolder?(folderPath: string): boolean;
}

export interface RelocateEventOptions {
  /**
   * Exact destination storage identifier/path requested during deterministic rollback
   * so custom filenames and non-contiguous collision suffixes are restored verbatim.
   */
  exactTargetPersistentId?: string;
}

export class RelocationRollbackFailedError extends Error {
  readonly strandedEvent: OFCEvent;
  readonly strandedLocation: EventLocation;

  constructor(cause: unknown, strandedEvent: OFCEvent, strandedLocation: EventLocation) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'RelocationRollbackFailedError';
    this.strandedEvent = strandedEvent;
    this.strandedLocation = strandedLocation;
  }
}

/**
 * Optional interface for providers backed by a discrete, movable storage artifact
 * (e.g. a dedicated vault note file) that can relocate an existing event in-place
 * from a compatible source provider without destructive recreate-and-delete.
 */
export interface InPlaceRelocatableProvider {
  canRelocateFrom(sourceProvider: CalendarProvider<unknown>): boolean;
  relocateEventFrom(
    sourceHandle: EventHandle,
    oldEventData: OFCEvent,
    newEventData: OFCEvent,
    sourceProvider?: CalendarProvider<unknown>,
    options?: RelocateEventOptions
  ): Promise<[OFCEvent, EventLocation | null]>;
}

export function isInPlaceRelocatableProvider(
  p: unknown
): p is CalendarProvider<unknown> & InPlaceRelocatableProvider {
  return (
    typeof p === 'object' &&
    p !== null &&
    'canRelocateFrom' in p &&
    typeof (p as InPlaceRelocatableProvider).canRelocateFrom === 'function' &&
    'relocateEventFrom' in p &&
    typeof (p as InPlaceRelocatableProvider).relocateEventFrom === 'function'
  );
}

export function isAuxiliaryFileProvider(p: unknown): p is AuxiliaryFileProvider {
  return (
    typeof p === 'object' &&
    p !== null &&
    'watchesAuxiliaryFile' in p &&
    typeof (p as AuxiliaryFileProvider).watchesAuxiliaryFile === 'function'
  );
}

export function isSyncKeyProvider(p: unknown): p is SyncKeyProvider {
  return (
    typeof p === 'object' &&
    p !== null &&
    'computeSyncKey' in p &&
    typeof (p as SyncKeyProvider).computeSyncKey === 'function'
  );
}

export function isCanonicalTitleProvider(p: unknown): p is CanonicalTitleProvider {
  return (
    typeof p === 'object' &&
    p !== null &&
    'getCanonicalTitle' in p &&
    typeof (p as CanonicalTitleProvider).getCanonicalTitle === 'function'
  );
}

export function isFileSyncableProvider<T>(
  p: CalendarProvider<T>
): p is CalendarProvider<T> & Required<Pick<CalendarProvider<T>, 'getEventsInFile'>> {
  return !p.isRemote && typeof p.getEventsInFile === 'function';
}
