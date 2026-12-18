/**
 * @file ObsidianAdapter.ts
 * @brief Defines an interface abstracting interactions with the Obsidian API.
 *
 * @description
 * This file implements the Adapter pattern to decouple the plugin's business
 * logic from the core Obsidian API (`app`). The `ObsidianInterface` defines a
 * contract for all interactions with the Vault and metadata cache, such as
 * reading, writing, and deleting files. The `ObsidianIO` class provides the
 * concrete implementation. This architecture is crucial for testability,
 * allowing the Obsidian API to be mocked in unit tests.
 *
 * @see FullNoteCalendar.ts
 * @see DailyNoteCalendar.ts
 *
 * @license See LICENSE.md
 */

import {
  App,
  CachedMetadata,
  EventRef,
  FileManager,
  MetadataCache,
  TAbstractFile,
  TFile,
  Vault
} from 'obsidian';

/**
 * A stripped-down interface into the Obsidian API that only exposes the necessary
 * functions that calendars will use. Factoring this out is useful for mocking the
 * Obsidian API in unit tests.
 */
export interface ObsidianInterface {
  /**
   * @param path path to get the file for.
   * Get a file/folder from the Vault. Returns null if file doesn't exist.
   */
  getAbstractFileByPath(path: string): TAbstractFile | null;

  /**
   * @param path path to get the file for.
   * Get a file from the Vault. Returns null if file doesn't exist or is a folder.
   */
  getFileByPath(path: string): TFile | null;

  /**
   * @param file file to get metadata for.
   * Get the Obsidian-parsed metadata for the given file.
   */
  getMetadata(file: TFile): CachedMetadata | null;

  /**
   * Return a promise that will listen for cache updates if no metadata
   * cache entry exists for a file yet.
   * @param file
   */
  waitForMetadata(file: TFile): Promise<CachedMetadata>;

  /**
   * Wait for metadata up to `timeoutMs` milliseconds, cleaning up listeners on timeout.
   */
  waitForMetadataWithTimeout?(file: TFile, timeoutMs: number): Promise<CachedMetadata | null>;

  /**
   * @param file file to read.
   * Read a file from the vault.
   */
  read(file: TFile): Promise<string>;

  process<T>(file: TFile, func: (text: string) => T): Promise<T>;

  /**
   * Create a new file at the given path with the given contents.
   *
   * @param path path to create the file at.
   * @param contents new contents of the file.
   */
  create(path: string, contents: string): Promise<TFile>;

  /**
   * Rewrite the given file. This API does not directly expose a "write" function
   * to ensure that a file is read from disk directly before it is written to.
   *
   * @param file file to rewrite
   * @param rewriteFunc callback function that performs the rewrite.
   */
  rewrite(file: TFile, rewriteFunc: (contents: string) => string): Promise<void>;
  rewrite(file: TFile, rewriteFunc: (contents: string) => Promise<string>): Promise<void>;
  /**
   * Rewrite the given file and return some auxilliary info to the caller.
   *
   * @param file file to rewrite
   * @param rewriteFunc callback function that performs the rewrite.
   */
  rewrite<T>(file: TFile, rewriteFunc: (contents: string) => [string, T]): Promise<T>;
  rewrite<T>(file: TFile, rewriteFunc: (contents: string) => Promise<[string, T]>): Promise<T>;

  /**
   * Rename a file.
   * @param file file to rename.
   * @param newPath new path for this file.
   */
  rename(file: TFile, newPath: string): Promise<void>;

  /**
   * Ensure a folder path (and any missing parent segments) exists in the vault.
   * @param folderPath vault-relative folder path.
   */
  ensureFolderExists?(folderPath: string): Promise<void>;

  /**
   * Delete a file.
   * @param file file to delete
   * @param system set to true to send to system trash, otherwise Vault trash.
   */
  delete(file: TFile): Promise<void>;
}

/**
 * "Production" implementation of the ObsidianInterface.
 * It takes in the Vault and MetadataCache from Plugin.app.
 */
export class ObsidianIO implements ObsidianInterface {
  vault: Vault;
  metadataCache: MetadataCache;
  fileManager: FileManager;
  systemTrash: boolean;

  constructor(app: App, systemTrash: boolean = true) {
    this.vault = app.vault;
    this.metadataCache = app.metadataCache;
    this.fileManager = app.fileManager;
    this.systemTrash = systemTrash;
  }

  async delete(file: TFile): Promise<void> {
    await this.fileManager.trashFile(file);
  }

  rename(file: TFile, newPath: string): Promise<void> {
    return this.fileManager.renameFile(file, newPath);
  }

  async ensureFolderExists(folderPath: string): Promise<void> {
    const normalized = folderPath
      .trim()
      .replace(/\\/g, '/')
      .replace(/^\/+|\/+$/g, '');
    if (!normalized || typeof this.vault.createFolder !== 'function') {
      return;
    }

    const parts = normalized.split('/').filter(Boolean);
    let current = '';
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      if (!this.vault.getAbstractFileByPath(current)) {
        try {
          await this.vault.createFolder(current);
        } catch {
          // Ignore already-exists race when folder metadata lags.
        }
      }
    }
  }

  async rewrite<T>(
    file: TFile,
    rewriteFunc: (contents: string) => string | [string, T] | Promise<string> | Promise<[string, T]>
  ): Promise<T | void> {
    const page = await this.vault.read(file);
    let result = rewriteFunc(page);

    if (result instanceof Promise) {
      result = await result;
    }

    if (Array.isArray(result)) {
      if (result[0] !== page) {
        await this.vault.modify(file, result[0]);
      }
      return result[1];
    }
    if (result !== page) {
      await this.vault.modify(file, result);
    }
    return;
  }

  create(path: string, contents: string): Promise<TFile> {
    return this.vault.create(path, contents);
  }

  getAbstractFileByPath(path: string): TAbstractFile | null {
    return this.vault.getAbstractFileByPath(path);
  }

  getFileByPath(path: string): TFile | null {
    const f = this.vault.getAbstractFileByPath(path);
    if (!f) {
      return null;
    }
    if (!(f instanceof TFile)) {
      return null;
    }
    return f;
  }

  getMetadata(file: TFile): CachedMetadata | null {
    return this.metadataCache.getFileCache(file);
  }

  waitForMetadata(file: TFile): Promise<CachedMetadata> {
    return this.waitForMetadataInternal(file) as Promise<CachedMetadata>;
  }

  waitForMetadataWithTimeout(file: TFile, timeoutMs: number): Promise<CachedMetadata | null> {
    return this.waitForMetadataInternal(file, timeoutMs);
  }

  private waitForMetadataInternal(file: TFile, timeoutMs?: number): Promise<CachedMetadata | null> {
    return new Promise((resolve, _reject) => {
      const cache = this.metadataCache.getFileCache(file);
      if (cache) {
        resolve(cache);
        return;
      }

      let changedRef: EventRef | null = null;
      let resolveRef: EventRef | null = null;
      let timeoutId: number | null = null;

      const cleanup = () => {
        if (timeoutId !== null) {
          window.clearTimeout(timeoutId);
          timeoutId = null;
        }
        if (changedRef) {
          this.metadataCache.offref(changedRef);
          changedRef = null;
        }
        if (resolveRef) {
          this.metadataCache.offref(resolveRef);
          resolveRef = null;
        }
      };

      changedRef = this.metadataCache.on('changed', (changedFile, _data, newCache) => {
        if (changedFile.path !== file.path) {
          return;
        }
        cleanup();
        resolve(newCache);
      });

      // Obsidian fires 'resolve' on file renames when metadata is resolved
      const extendedCache = this.metadataCache as unknown as {
        on: (name: string, cb: (resolvedFile: TFile) => void) => EventRef;
      };
      if (typeof extendedCache.on === 'function') {
        resolveRef = extendedCache.on('resolve', resolvedFile => {
          if (resolvedFile.path !== file.path) {
            return;
          }
          const resolvedCache = this.metadataCache.getFileCache(file);
          if (resolvedCache) {
            cleanup();
            resolve(resolvedCache);
          }
        });
      }

      if (typeof timeoutMs === 'number' && timeoutMs >= 0) {
        timeoutId = window.setTimeout(() => {
          cleanup();
          resolve(null);
        }, timeoutMs);
      }
    });
  }

  async read(file: TFile): Promise<string> {
    try {
      const content = await this.vault.cachedRead(file);
      if (content) {
        return content;
      }
    } catch {
      // If cachedRead fails (e.g. during a rename race), fall back to direct disk read
    }
    return this.vault.read(file);
  }

  async process<T>(file: TFile, func: (text: string) => T): Promise<T> {
    return func(await this.read(file));
  }
}
