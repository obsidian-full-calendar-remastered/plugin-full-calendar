/**
 * @file SettingsPersistence.ts
 * @brief Single source of truth for reading, validating, backing up, and writing `data.json`.
 *
 * Ensures that:
 * - No write to `data.json` can occur before initial load completes.
 * - Corrupt, truncated (including 0-byte), or unreadable existing `data.json` files
 *   fail closed instead of silently falling back to defaults and overwriting user data.
 * - All disk writes are strictly serialized via a FIFO promise queue using deep-cloned snapshots.
 *
 * @license See LICENSE.md
 */

import {
  ATOMIC_OBJECT_TOP_KEYS,
  RECORD_MAP_PATHS,
  applySettingsOperationsToRawRecord,
  normalizeSettingsPath,
  type SettingsOperation
} from './settings/SettingsOperations';

export interface SettingsPersistenceAdapter {
  dataJsonPath: string;
  backupPath: string;
  loadRawData: () => Promise<unknown>;
  saveRawData: (data: unknown) => Promise<void>;
  fileExists: (path: string) => Promise<boolean>;
  readRawFile: (path: string) => Promise<string>;
  writeRawFile: (path: string, content: string) => Promise<void>;
  onCorruptData?: (reason: string) => void;
}

export type SettingsLoadResult =
  | { status: 'loaded'; data: Record<string, unknown> }
  | { status: 'fresh'; data: null }
  | { status: 'corrupt'; data: null; reason: string };

/**
 * Deep-clones plain settings data using `structuredClone` when available,
 * falling back to JSON round-tripping for older WebViews/environments.
 */
export function deepClone<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (typeof structuredClone === 'function') {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Serializes all `data.json` reads and writes behind a load-state gate and corruption guard.
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

/**
 * Recursively hydrates missing default baselines along targeted operation paths
 * inside a sparse `data.json` record so relative ops (`list-add`, `list-remove`,
 * nested `set`) preserve sibling default keys/items on disk.
 */
function hydrateMissingDefaultsForOps(
  baseRecord: Record<string, unknown>,
  ops: readonly SettingsOperation[],
  defaultBase: Record<string, unknown>
): boolean {
  let hydrated = false;
  const fillMissing = (
    target: Record<string, unknown>,
    defaults: Record<string, unknown>,
    pathSoFar: string[]
  ): void => {
    const joined = pathSoFar.join('.');
    if (RECORD_MAP_PATHS.has(joined)) {
      return;
    }
    for (const [key, defVal] of Object.entries(defaults)) {
      if (!Object.prototype.hasOwnProperty.call(target, key) || target[key] === undefined) {
        if (defVal !== undefined) {
          target[key] = deepClone(defVal);
          hydrated = true;
        }
      } else if (
        isPlainObject(target[key]) &&
        isPlainObject(defVal) &&
        !(pathSoFar.length === 0 && ATOMIC_OBJECT_TOP_KEYS.has(key))
      ) {
        fillMissing(target[key], defVal, [...pathSoFar, key]);
      }
    }
  };

  const hydratedTopKeys = new Set<string>();
  for (const op of ops) {
    const segs = normalizeSettingsPath(op.path);
    const topKey = segs[0];
    if (hydratedTopKeys.has(topKey)) {
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(defaultBase, topKey)) {
      continue;
    }
    const defTop = defaultBase[topKey];
    const isRelativeOrNested =
      op.kind === 'list-add' ||
      op.kind === 'list-remove' ||
      op.kind === 'record-patch' ||
      op.kind.startsWith('collection-') ||
      segs.length > 1;
    if (!isRelativeOrNested) {
      continue;
    }
    hydratedTopKeys.add(topKey);
    const hasTop = Object.prototype.hasOwnProperty.call(baseRecord, topKey);
    if (!hasTop || baseRecord[topKey] === undefined) {
      if (defTop !== undefined) {
        baseRecord[topKey] = deepClone(defTop);
        hydrated = true;
      }
    } else if (isPlainObject(baseRecord[topKey]) && isPlainObject(defTop)) {
      if (!ATOMIC_OBJECT_TOP_KEYS.has(topKey)) {
        fillMissing(baseRecord[topKey], defTop, [topKey]);
      }
    }
  }
  return hydrated;
}

export class SettingsPersistence {
  #adapter: SettingsPersistenceAdapter;
  #loaded = false;
  #saveBlocked = false;
  #lastKnownPersisted: Record<string, unknown> | null = null;
  #saveQueue: Promise<void> = Promise.resolve();

  constructor(adapter: SettingsPersistenceAdapter) {
    this.#adapter = adapter;
  }

  public get isLoaded(): boolean {
    return this.#loaded;
  }

  public get isSaveBlocked(): boolean {
    return this.#saveBlocked;
  }

  public async load(): Promise<SettingsLoadResult> {
    // Wait for any in-flight save/patch so external reloads never read stale disk bytes
    await this.#saveQueue;

    let persisted: unknown;
    try {
      persisted = await this.#adapter.loadRawData();
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await this.#handleCorruptLoad(reason);
      return { status: 'corrupt', data: null, reason };
    }

    if (isPlainRecord(persisted)) {
      this.#loaded = true;
      this.#saveBlocked = false;
      this.#lastKnownPersisted = deepClone(persisted);
      return { status: 'loaded', data: persisted };
    }

    let exists: boolean;
    try {
      exists = await this.#adapter.fileExists(this.#adapter.dataJsonPath);
    } catch (error) {
      const reason = `Failed to verify data.json existence: ${error instanceof Error ? error.message : String(error)}`;
      await this.#handleCorruptLoad(reason);
      return { status: 'corrupt', data: null, reason };
    }

    if (!exists && (persisted === null || persisted === undefined)) {
      this.#loaded = true;
      this.#saveBlocked = false;
      this.#lastKnownPersisted = null;
      return { status: 'fresh', data: null };
    }

    const reason = exists
      ? 'data.json exists on disk but could not be parsed as a valid settings object'
      : `Unexpected non-object settings payload (${typeof persisted})`;
    await this.#handleCorruptLoad(reason);
    return { status: 'corrupt', data: null, reason };
  }

  public save(data: unknown): Promise<boolean> {
    if (!this.#loaded || this.#saveBlocked) {
      console.warn(
        '[Full Calendar] Blocked data.json save because settings are not safely loaded.'
      );
      return Promise.resolve(false);
    }

    const snapshot = deepClone(data);
    let wrote = false;

    const run = async (): Promise<void> => {
      if (!this.#loaded || this.#saveBlocked) {
        console.warn('[Full Calendar] Blocked queued data.json save.');
        return;
      }
      await this.#adapter.saveRawData(snapshot);
      if (isPlainRecord(snapshot)) {
        this.#lastKnownPersisted = deepClone(snapshot);
      }
      wrote = true;
    };

    const next = this.#saveQueue.then(run, run);
    this.#saveQueue = next.catch(() => {});
    return next.then(() => wrote);
  }

  /**
   * Surgically patches `data.json` by reading the latest disk object, applying only
   * the queued operations, and writing back while preserving all untouched/external keys.
   * Fails closed if `data.json` exists on disk as corrupt/0-byte content.
   */
  public patch(
    ops: readonly SettingsOperation[],
    fallbackBase?: () => Record<string, unknown>,
    defaultBase?: Record<string, unknown>
  ): Promise<boolean> {
    if (!this.#loaded || this.#saveBlocked) {
      console.warn(
        '[Full Calendar] Blocked data.json patch because settings are not safely loaded.'
      );
      return Promise.resolve(false);
    }
    if (ops.length === 0) {
      return Promise.resolve(true);
    }

    const queuedOps = deepClone(ops);
    let ok = false;

    const run = async (): Promise<void> => {
      if (!this.#loaded || this.#saveBlocked) {
        console.warn('[Full Calendar] Blocked queued data.json patch.');
        return;
      }

      let rawDisk: unknown;
      try {
        rawDisk = await this.#adapter.loadRawData();
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        await this.#handleCorruptLoad(reason);
        return;
      }

      let baseRecord: Record<string, unknown>;
      const diskIsPlainObject = isPlainRecord(rawDisk);
      if (isPlainRecord(rawDisk)) {
        baseRecord = rawDisk;
      } else if (rawDisk === null || rawDisk === undefined) {
        let exists: boolean;
        try {
          exists = await this.#adapter.fileExists(this.#adapter.dataJsonPath);
        } catch (error) {
          const reason = `Failed to verify data.json existence: ${error instanceof Error ? error.message : String(error)}`;
          await this.#handleCorruptLoad(reason);
          return;
        }
        if (exists) {
          await this.#handleCorruptLoad(
            'data.json exists on disk but could not be parsed as a valid settings object'
          );
          return;
        }
        baseRecord = this.#lastKnownPersisted
          ? deepClone(this.#lastKnownPersisted)
          : fallbackBase
            ? deepClone(fallbackBase())
            : {};
      } else {
        await this.#handleCorruptLoad(`Unexpected non-object settings payload (${typeof rawDisk})`);
        return;
      }

      const hydrated =
        defaultBase && diskIsPlainObject
          ? hydrateMissingDefaultsForOps(baseRecord, queuedOps, defaultBase)
          : false;

      const { record: patchedRecord, changed } = applySettingsOperationsToRawRecord(
        baseRecord,
        queuedOps
      );
      if (changed || hydrated || !diskIsPlainObject) {
        await this.#adapter.saveRawData(patchedRecord);
        this.#lastKnownPersisted = patchedRecord;
      }
      // Returns true when disk is healthy & synchronized (even if no write was needed)
      ok = true;
    };

    const next = this.#saveQueue.then(run, run);
    this.#saveQueue = next.catch(() => {});
    return next.then(() => ok);
  }

  async #handleCorruptLoad(reason: string): Promise<void> {
    this.#loaded = false;
    this.#saveBlocked = true;

    try {
      const raw = await this.#adapter.readRawFile(this.#adapter.dataJsonPath);
      if (raw.length > 0) {
        let shouldWriteBackup = true;
        try {
          const backupExists = await this.#adapter.fileExists(this.#adapter.backupPath);
          if (backupExists) {
            const existingBackup = await this.#adapter.readRawFile(this.#adapter.backupPath);
            if (existingBackup === raw) {
              shouldWriteBackup = false;
            }
          }
        } catch {
          shouldWriteBackup = true;
        }

        if (shouldWriteBackup) {
          await this.#adapter.writeRawFile(this.#adapter.backupPath, raw);
        }
      }
    } catch (backupErr) {
      console.error('[Full Calendar] Failed to back up corrupt data.json:', backupErr);
    }

    this.#adapter.onCorruptData?.(reason);
  }
}
