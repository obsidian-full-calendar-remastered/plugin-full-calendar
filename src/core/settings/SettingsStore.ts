/**
 * @file SettingsStore.ts
 * @brief Single Source of Truth for in-memory settings state and surgical persistence.
 *
 * Guarantees:
 * - In-memory state is structurally frozen (`deepFreezeState`) to catch in-place mutations immediately.
 * - Every mutation is applied synchronously in memory via structural sharing (copy-on-write).
 * - Disk writes are coalesced and queued as surgical `SettingsOperation`s via `SettingsPersistence.patch()`.
 * - Silent saves use a separate non-resetting timer so API reads never starve debounced UI broadcasts.
 * - Pending disk ops are flushed on plugin unload (`flushOnUnload`) and restored on transient I/O errors.
 * - Side effects (`showNotice`, `secretStorage` writes) execute strictly after state commit succeeds.
 * - Audit callbacks fire STRICTLY for `source === 'agent'` mutations (never for manual UI clicks).
 *
 * @license See LICENSE.md
 */

import { showNotice } from '../../utils/showNotice';
import { DEFAULT_SETTINGS, type FullCalendarSettings } from '../../types/settings';
import {
  CredentialStore,
  type SecretWriteIntent
} from '../../features/credentials/CredentialStore';
import { migrateAndSanitizeSettings } from '../../ui/settings/utilsSettings';
import { SettingsPersistence, deepClone, type SettingsLoadResult } from '../SettingsPersistence';
import {
  applySurgicalInvariants,
  classifySettingsImpact,
  computeExternalSyncOps,
  computeMigrationDiskOps,
  redactSensitiveDiffs,
  type SettingsImpactClassification
} from './SettingsInvariants';
import {
  applySettingsOperations,
  formatSettingsPath,
  normalizeSettingsPath,
  type SettingsDiffEntry,
  type SettingsMutationSource,
  type SettingsOperation
} from './SettingsOperations';

export interface AgentAuditContext {
  readonly toolName?: string;
  readonly sessionId?: string;
  readonly reason?: string;
}

export interface PatchSettingsOptions {
  /** Whether to flush disk persistence immediately (default `true`). False debounces by 500ms. */
  readonly immediate?: boolean;
  /**
   * - `'normal'`: persist to disk and broadcast workspace events (default).
   * - `'silent'`: persist to disk without broadcasting workspace events.
   * - `'none'`: update in memory (and broadcast if non-silent) without writing to disk.
   */
  readonly persist?: 'normal' | 'silent' | 'none';
  /** Origin of the mutation. Only `'agent'` triggers `onAgentMutationCommitted`. */
  readonly source?: SettingsMutationSource;
  /** Optional metadata attached to `onAgentMutationCommitted` audit entries. */
  readonly auditContext?: AgentAuditContext;
}

export interface SettingsStoreCallbacks {
  onStateCommitted?: (state: FullCalendarSettings) => void;
  onBroadcastUpdate?: (
    state: FullCalendarSettings,
    impact: SettingsImpactClassification,
    diffs: readonly SettingsDiffEntry[]
  ) => void | Promise<void>;
  /** Invoked strictly for `source === 'agent'` mutations with secret fields redacted. */
  onAgentMutationCommitted?: (
    diffs: readonly SettingsDiffEntry[],
    context?: AgentAuditContext
  ) => void;
}

export type SettingsListener = (
  state: FullCalendarSettings,
  diffs: readonly SettingsDiffEntry[]
) => void;

const DEBOUNCE_MS = 500;

/**
 * Recursively freezes a copy-on-write state tree.
 * Already-frozen untouched subtrees return in O(1), keeping runtime cost O(changed spine).
 */
function deepFreezeState<T>(value: T): T {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) {
    return value;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      deepFreezeState(value[i]);
    }
    return Object.freeze(value);
  }
  for (const key of Object.keys(value)) {
    deepFreezeState((value as Record<string, unknown>)[key]);
  }
  return Object.freeze(value);
}

function getCoalesceKey(op: SettingsOperation): string | null {
  if (op.kind !== 'set' && op.kind !== 'unset') {
    return null;
  }
  return formatSettingsPath(normalizeSettingsPath(op.path));
}

export class SettingsStore {
  #persistence: SettingsPersistence;
  #callbacks: SettingsStoreCallbacks;
  #state: FullCalendarSettings = deepFreezeState(deepClone(DEFAULT_SETTINGS));
  #pendingDiskOps: SettingsOperation[] = [];
  #pendingPostPersistSecretClears: SecretWriteIntent[] = [];
  #pendingBroadcastDiffs: SettingsDiffEntry[] = [];
  #pendingBroadcastPrevState: FullCalendarSettings | null = null;
  #flushChain: Promise<void> = Promise.resolve();
  #commitSeq = 0;
  #debounceTimer: number | null = null;
  #silentDebounceTimer: number | null = null;
  #pendingDebouncePromise: Promise<void> | null = null;
  #pendingDebounceResolvers: (() => void)[] = [];
  #listeners = new Set<SettingsListener>();

  constructor(persistence: SettingsPersistence, callbacks: SettingsStoreCallbacks = {}) {
    this.#persistence = persistence;
    this.#callbacks = callbacks;
  }

  public getSettings(): FullCalendarSettings {
    return this.#state;
  }

  public replaceInitialState(state: FullCalendarSettings): void {
    this.#state = deepFreezeState(state);
    this.#callbacks.onStateCommitted?.(this.#state);
  }

  public subscribe(listener: SettingsListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  public async load(): Promise<{
    status: SettingsLoadResult['status'];
    migratedSettings: FullCalendarSettings;
    needsSave: boolean;
  }> {
    const loadResult = await this.#persistence.load();
    if (loadResult.status === 'corrupt') {
      this.#state = deepFreezeState(deepClone(DEFAULT_SETTINGS));
      this.#callbacks.onStateCommitted?.(this.#state);
      return { status: 'corrupt', migratedSettings: this.#state, needsSave: false };
    }

    const {
      settings: migratedSettings,
      needsSave,
      secretWrites,
      notices
    } = migrateAndSanitizeSettings(loadResult.data ?? {}, { deferSideEffects: true });
    const { prePersistWrites, postPersistClears } =
      CredentialStore.splitSecretWriteIntents(secretWrites);
    CredentialStore.applySecretWrites(prePersistWrites);

    this.#state = deepFreezeState(migratedSettings);
    this.#callbacks.onStateCommitted?.(this.#state);

    let diskSynced = true;
    if (needsSave) {
      if (loadResult.status === 'fresh' || !loadResult.data) {
        diskSynced = await this.#persistence.save(this.#state);
      } else {
        const migrationOps = computeMigrationDiskOps(loadResult.data, this.#state);
        if (migrationOps.length > 0) {
          diskSynced = await this.#persistence.patch(
            migrationOps,
            () => this.#state as unknown as Record<string, unknown>,
            DEFAULT_SETTINGS as unknown as Record<string, unknown>
          );
        }
      }
    }

    if (diskSynced) {
      CredentialStore.applySecretWrites(postPersistClears);
    }
    for (const notice of notices) {
      showNotice(notice, 5000);
    }

    return { status: loadResult.status, migratedSettings: this.#state, needsSave };
  }

  /**
   * Reloads `data.json` after an external change (Obsidian Sync, Git pull, manual edit)
   * and applies only the differing surgical ops in memory. If synced data contained plaintext
   * secrets that were migrated into `app.secretStorage`, scrubs them back out on disk.
   */
  public async reloadFromExternal(): Promise<boolean> {
    await this.flushDebouncedSave();
    await this.#flushChain;

    let loadResult: SettingsLoadResult | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const seqBefore = this.#commitSeq;
      loadResult = await this.#persistence.load();
      if (this.#commitSeq === seqBefore) {
        break;
      }
      await this.flushDebouncedSave();
      await this.#flushChain;
    }

    if (!loadResult || loadResult.status !== 'loaded' || !loadResult.data) {
      return false;
    }

    const {
      settings: externalMigrated,
      needsSave,
      secretWrites,
      notices
    } = migrateAndSanitizeSettings(loadResult.data, { deferSideEffects: true });
    const { prePersistWrites, postPersistClears } =
      CredentialStore.splitSecretWriteIntents(secretWrites);
    CredentialStore.applySecretWrites(prePersistWrites);

    let diskSynced = true;
    if (needsSave) {
      const scrubOps = computeMigrationDiskOps(loadResult.data, externalMigrated);
      if (scrubOps.length > 0) {
        diskSynced = await this.#persistence.patch(
          scrubOps,
          () => externalMigrated as unknown as Record<string, unknown>,
          DEFAULT_SETTINGS as unknown as Record<string, unknown>
        );
      }
    }

    if (diskSynced) {
      CredentialStore.applySecretWrites(postPersistClears);
    }
    for (const notice of notices) {
      showNotice(notice, 5000);
    }

    const syncOps = computeExternalSyncOps(this.#state, externalMigrated);
    if (syncOps.length === 0) {
      return false;
    }

    return this.patch(syncOps, { immediate: true, persist: 'none', source: 'external' });
  }

  /**
   * Synchronously stages a surgical operation in memory and queues it for the next disk flush.
   * Used by synchronous credential setters (`CredentialStore`) in legacy plaintext mode.
   */
  public stageOp(op: SettingsOperation, options?: { silent?: boolean }): boolean {
    const prevState = this.#state;
    const candidate = applySettingsOperations(prevState, [op]);
    const resolved = applySurgicalInvariants(prevState, candidate, [op]);
    if (!resolved.changed) {
      return false;
    }

    const { prePersistWrites, postPersistClears } = CredentialStore.splitSecretWriteIntents(
      resolved.secretWrites
    );
    CredentialStore.applySecretWrites(prePersistWrites);

    this.#commitSeq++;
    this.#state = deepFreezeState(resolved.state);
    this.#enqueueDiskOps(resolved.ops);
    if (postPersistClears.length > 0) {
      this.#pendingPostPersistSecretClears.push(...postPersistClears);
    }

    if (!options?.silent) {
      const stepImpact = classifySettingsImpact(prevState, this.#state, resolved.diffs);
      if (!stepImpact.isSilentOnly) {
        if (!this.#pendingBroadcastPrevState) {
          this.#pendingBroadcastPrevState = prevState;
        }
        this.#pendingBroadcastDiffs.push(...resolved.diffs);
      }
    }

    this.#callbacks.onStateCommitted?.(this.#state);
    this.#notifyListeners(resolved.diffs);
    for (const notice of resolved.notices) {
      showNotice(notice, 5000);
    }
    this.#scheduleSilentDiskFlush();
    return true;
  }

  /**
   * Applies surgical operations through the SSOT pipeline:
   * validate & apply invariants -> pre-persist Keychain writes -> atomic frozen commit ->
   * notify listeners -> (if source === 'agent') emit redacted audit diffs -> persist ->
   * post-persist Keychain clears & broadcast.
   */
  public async patch(
    ops: readonly SettingsOperation[],
    options?: PatchSettingsOptions
  ): Promise<boolean> {
    const immediate = options?.immediate ?? true;
    const persist = options?.persist ?? 'normal';
    const source = options?.source ?? 'ui';

    const prevState = this.#state;
    const candidate = applySettingsOperations(prevState, ops);
    const resolved = applySurgicalInvariants(prevState, candidate, ops);

    if (!resolved.changed) {
      if (persist !== 'none' && this.#pendingDiskOps.length > 0) {
        if (immediate) {
          await this.flushPending({ immediate: true, silent: persist === 'silent' });
        } else if (persist === 'silent') {
          this.#scheduleSilentDiskFlush();
        } else {
          await this.#scheduleDebouncedFlush();
        }
      }
      return false;
    }

    const { prePersistWrites, postPersistClears } = CredentialStore.splitSecretWriteIntents(
      resolved.secretWrites
    );
    // Write new secrets to OS Keychain BEFORE mutating in-memory state so a locked keychain
    // failure never leaves memory scrubbed of plaintext secrets.
    CredentialStore.applySecretWrites(prePersistWrites);

    // Synchronous atomic immutable in-memory commit
    this.#commitSeq++;
    this.#state = deepFreezeState(resolved.state);
    this.#callbacks.onStateCommitted?.(this.#state);
    this.#notifyListeners(resolved.diffs);
    for (const notice of resolved.notices) {
      showNotice(notice, 5000);
    }

    // Chatbot-only audit log hook (manual UI / background / API edits are excluded)
    if (source === 'agent' && resolved.diffs.length > 0) {
      this.#callbacks.onAgentMutationCommitted?.(
        redactSensitiveDiffs(resolved.diffs),
        options?.auditContext
      );
    }

    const stepImpact = classifySettingsImpact(prevState, this.#state, resolved.diffs);

    if (persist === 'none') {
      if (!stepImpact.isSilentOnly) {
        await this.#callbacks.onBroadcastUpdate?.(this.#state, stepImpact, resolved.diffs);
      }
      return true;
    }

    this.#enqueueDiskOps(resolved.ops);
    if (postPersistClears.length > 0) {
      this.#pendingPostPersistSecretClears.push(...postPersistClears);
    }

    if (persist === 'normal' && !stepImpact.isSilentOnly) {
      if (!this.#pendingBroadcastPrevState) {
        this.#pendingBroadcastPrevState = prevState;
      }
      this.#pendingBroadcastDiffs.push(...resolved.diffs);
    }

    const isSilentFlush = persist === 'silent' || stepImpact.isSilentOnly;
    if (isSilentFlush) {
      if (immediate) {
        await this.#flushDiskOnly();
      } else {
        this.#scheduleSilentDiskFlush();
      }
      return true;
    }

    if (immediate) {
      await this.flushPending({ immediate: true, silent: false });
      return true;
    }

    await this.#scheduleDebouncedFlush();
    return true;
  }

  public flushPending(options?: { immediate?: boolean; silent?: boolean }): Promise<void> {
    const immediate = options?.immediate ?? true;
    const silent = options?.silent ?? false;

    if (!immediate) {
      return this.#scheduleDebouncedFlush();
    }

    if (this.#debounceTimer !== null) {
      window.clearTimeout(this.#debounceTimer);
      this.#debounceTimer = null;
    }
    if (this.#silentDebounceTimer !== null) {
      window.clearTimeout(this.#silentDebounceTimer);
      this.#silentDebounceTimer = null;
    }

    const resolvers = this.#pendingDebounceResolvers.splice(0);
    this.#pendingDebouncePromise = null;

    const promise: Promise<void> = silent
      ? this.#flushDiskOnly().then(() => undefined)
      : this.#flushDiskAndBroadcast();
    void promise
      .finally(() => {
        for (const resolve of resolvers) {
          resolve();
        }
      })
      .catch(() => {});
    return promise;
  }

  public async flushDebouncedSave(): Promise<void> {
    if (
      this.#debounceTimer !== null ||
      this.#silentDebounceTimer !== null ||
      this.#pendingDiskOps.length > 0
    ) {
      await this.flushPending({ immediate: true, silent: false });
    }
  }

  /** Flushes any pending disk operations synchronously into the persistence queue during unload. */
  public flushOnUnload(): Promise<boolean> {
    if (this.#debounceTimer !== null) {
      window.clearTimeout(this.#debounceTimer);
      this.#debounceTimer = null;
    }
    if (this.#silentDebounceTimer !== null) {
      window.clearTimeout(this.#silentDebounceTimer);
      this.#silentDebounceTimer = null;
    }
    this.#pendingBroadcastDiffs.splice(0);
    this.#pendingBroadcastPrevState = null;

    const resolvers = this.#pendingDebounceResolvers.splice(0);
    this.#pendingDebouncePromise = null;

    if (this.#pendingDiskOps.length === 0) {
      for (const resolve of resolvers) {
        resolve();
      }
      return Promise.resolve(true);
    }
    return this.#flushDiskOnly()
      .catch(err => {
        console.error('[SettingsStore] Failed to flush pending settings on unload:', err);
        return false;
      })
      .finally(() => {
        for (const resolve of resolvers) {
          resolve();
        }
      });
  }

  public destroy(): void {
    if (this.#pendingDiskOps.length > 0) {
      void this.flushOnUnload();
    } else {
      if (this.#debounceTimer !== null) {
        window.clearTimeout(this.#debounceTimer);
        this.#debounceTimer = null;
      }
      if (this.#silentDebounceTimer !== null) {
        window.clearTimeout(this.#silentDebounceTimer);
        this.#silentDebounceTimer = null;
      }
      const resolvers = this.#pendingDebounceResolvers.splice(0);
      this.#pendingDebouncePromise = null;
      for (const resolve of resolvers) {
        resolve();
      }
    }
    this.#listeners.clear();
  }

  #enqueueDiskOps(ops: readonly SettingsOperation[]): void {
    for (const op of ops) {
      const key = getCoalesceKey(op);
      if (key !== null && this.#pendingDiskOps.length > 0) {
        const lastIdx = this.#pendingDiskOps.length - 1;
        if (getCoalesceKey(this.#pendingDiskOps[lastIdx]) === key) {
          this.#pendingDiskOps[lastIdx] = op;
          continue;
        }
      }
      this.#pendingDiskOps.push(op);
    }
  }

  #notifyListeners(diffs: readonly SettingsDiffEntry[]): void {
    for (const listener of Array.from(this.#listeners)) {
      try {
        listener(this.#state, diffs);
      } catch (err) {
        console.error('[SettingsStore] Listener error:', err);
      }
    }
  }

  /**
   * Non-resetting silent timer so bursty background/API silent patches (e.g. `lastUsedAt`)
   * never starve or delay a pending UI debounce flush.
   */
  #scheduleSilentDiskFlush(): void {
    if (this.#silentDebounceTimer !== null || this.#debounceTimer !== null) {
      return;
    }
    this.#silentDebounceTimer = window.setTimeout(() => {
      this.#silentDebounceTimer = null;
      void this.#flushDiskOnly().catch(err => {
        console.error('[SettingsStore] Silent disk flush failed:', err);
      });
    }, DEBOUNCE_MS);
  }

  #scheduleDebouncedFlush(): Promise<void> {
    if (this.#silentDebounceTimer !== null) {
      window.clearTimeout(this.#silentDebounceTimer);
      this.#silentDebounceTimer = null;
    }
    if (this.#debounceTimer !== null) {
      window.clearTimeout(this.#debounceTimer);
    }
    if (!this.#pendingDebouncePromise) {
      this.#pendingDebouncePromise = new Promise<void>(resolve => {
        this.#pendingDebounceResolvers.push(resolve);
      });
    }
    this.#debounceTimer = window.setTimeout(() => {
      this.#debounceTimer = null;
      const resolvers = this.#pendingDebounceResolvers.splice(0);
      this.#pendingDebouncePromise = null;
      void this.#flushDiskAndBroadcast()
        .finally(() => {
          for (const resolve of resolvers) {
            resolve();
          }
        })
        .catch(() => {});
    }, DEBOUNCE_MS);
    return this.#pendingDebouncePromise;
  }

  #flushDiskOnly(): Promise<boolean> {
    const run = async (): Promise<boolean> => {
      if (this.#pendingDiskOps.length === 0) {
        return true;
      }
      const opsToFlush = this.#pendingDiskOps.splice(0);
      const clearsToRun = this.#pendingPostPersistSecretClears.splice(0);
      try {
        const ok = await this.#persistence.patch(
          opsToFlush,
          () => this.#state as unknown as Record<string, unknown>,
          DEFAULT_SETTINGS as unknown as Record<string, unknown>
        );
        if (ok && clearsToRun.length > 0) {
          CredentialStore.applySecretWrites(clearsToRun);
        } else if (!ok && clearsToRun.length > 0) {
          this.#pendingPostPersistSecretClears.unshift(...clearsToRun);
        }
        return ok;
      } catch (err) {
        // Restore ops and secret clears so transient I/O errors do not lose data
        this.#pendingDiskOps.unshift(...opsToFlush);
        if (clearsToRun.length > 0) {
          this.#pendingPostPersistSecretClears.unshift(...clearsToRun);
        }
        throw err;
      }
    };
    const next = this.#flushChain.then(run, run);
    this.#flushChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  #flushDiskAndBroadcast(): Promise<void> {
    const run = async (): Promise<void> => {
      // Snapshot disk ops, secret clears, and broadcast diffs atomically inside the flush mutex
      const opsToFlush = this.#pendingDiskOps.splice(0);
      const clearsToRun = this.#pendingPostPersistSecretClears.splice(0);
      const broadcastDiffs = this.#pendingBroadcastDiffs.splice(0);
      const broadcastPrev = this.#pendingBroadcastPrevState ?? this.#state;
      this.#pendingBroadcastPrevState = null;

      if (opsToFlush.length > 0) {
        let ok: boolean;
        try {
          ok = await this.#persistence.patch(
            opsToFlush,
            () => this.#state as unknown as Record<string, unknown>,
            DEFAULT_SETTINGS as unknown as Record<string, unknown>
          );
        } catch (err) {
          this.#pendingDiskOps.unshift(...opsToFlush);
          if (clearsToRun.length > 0) {
            this.#pendingPostPersistSecretClears.unshift(...clearsToRun);
          }
          if (broadcastDiffs.length > 0) {
            this.#pendingBroadcastDiffs.unshift(...broadcastDiffs);
            this.#pendingBroadcastPrevState = broadcastPrev;
          }
          throw err;
        }
        if (!ok) {
          if (clearsToRun.length > 0) {
            this.#pendingPostPersistSecretClears.unshift(...clearsToRun);
          }
          return;
        }
        if (clearsToRun.length > 0) {
          CredentialStore.applySecretWrites(clearsToRun);
        }
      }

      if (broadcastDiffs.length === 0) {
        return;
      }

      const combinedImpact = classifySettingsImpact(broadcastPrev, this.#state, broadcastDiffs);
      if (!combinedImpact.isSilentOnly) {
        await this.#callbacks.onBroadcastUpdate?.(this.#state, combinedImpact, broadcastDiffs);
      }
    };
    const next = this.#flushChain.then(run, run);
    this.#flushChain = next.catch(() => {});
    return next;
  }
}
