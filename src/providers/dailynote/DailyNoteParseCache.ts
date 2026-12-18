/**
 * @file DailyNoteParseCache.ts
 * @brief High-performance, reactive in-memory parse cache for daily note events.
 *
 * Stores parsed OFCEvent arrays keyed by file path, stat.mtime, and stat.size.
 * Automatically invalidates entries when Obsidian Vault triggers modify, delete, or rename events.
 */

import { EventRef, TFile, Vault } from 'obsidian';
import { OFCEvent, EventLocation } from '../../types';
import { isPathInFolder, normalizeFolderPrefix } from '../../utils/vaultPathUtils';

export type EditableEventResponse = [OFCEvent, EventLocation | null];

interface CachedEntry {
  mtime: number;
  size: number;
  events: EditableEventResponse[];
}

export interface ParseCacheStamp {
  path: string;
  mtime: number;
  size: number;
  epoch: number;
}

export class DailyNoteParseCache {
  private cache = new Map<string, CachedEntry>();
  private vault?: Vault;
  private eventRefs: EventRef[] = [];
  private mutationEpoch = 0;

  constructor(vault?: Vault) {
    this.vault = vault;
    if (vault && typeof vault.on === 'function') {
      const modifyRef = vault.on('modify', file => {
        if (file instanceof TFile) {
          this.invalidate(file.path);
        }
      });
      const deleteRef = vault.on('delete', file => {
        if (file instanceof TFile) {
          this.invalidate(file.path);
        } else if (file && typeof file.path === 'string') {
          this.invalidateFolder(file.path);
        }
      });
      const renameRef = vault.on('rename', (file, oldPath) => {
        if (file instanceof TFile) {
          this.invalidate(oldPath);
        } else if (file && typeof oldPath === 'string') {
          this.invalidateFolder(oldPath);
        }
      });
      if (modifyRef) this.eventRefs.push(modifyRef);
      if (deleteRef) this.eventRefs.push(deleteRef);
      if (renameRef) this.eventRefs.push(renameRef);
    }
  }

  public captureStamp(file: TFile): ParseCacheStamp {
    return {
      path: file.path,
      mtime: file.stat?.mtime ?? 0,
      size: file.stat?.size ?? 0,
      epoch: this.mutationEpoch
    };
  }

  public setIfCurrent(file: TFile, stamp: ParseCacheStamp, events: EditableEventResponse[]): void {
    if (!file || file.path !== stamp.path) return;
    if (this.mutationEpoch !== stamp.epoch) return;
    const mtime = file.stat?.mtime ?? 0;
    const size = file.stat?.size ?? 0;
    if (mtime !== stamp.mtime || size !== stamp.size) {
      return;
    }
    this.cache.set(file.path, { mtime, size, events });
  }

  private invalidateFolder(folderPath: string): void {
    if (!normalizeFolderPrefix(folderPath)) return;
    this.mutationEpoch++;
    for (const key of Array.from(this.cache.keys())) {
      if (isPathInFolder(key, folderPath)) {
        this.cache.delete(key);
      }
    }
  }

  public destroy(): void {
    if (this.vault && typeof this.vault.offref === 'function') {
      for (const ref of this.eventRefs) {
        this.vault.offref(ref);
      }
    }
    this.eventRefs = [];
    this.cache.clear();
  }

  public get(file: TFile): EditableEventResponse[] | null {
    if (!file || !file.stat) return null;
    const entry = this.cache.get(file.path);
    if (entry && entry.mtime === file.stat.mtime && entry.size === file.stat.size) {
      return entry.events;
    }
    return null;
  }

  public set(file: TFile, events: EditableEventResponse[]): void {
    if (!file) return;
    const mtime = file.stat?.mtime ?? 0;
    const size = file.stat?.size ?? 0;
    this.cache.set(file.path, {
      mtime,
      size,
      events
    });
  }

  public invalidate(file: TFile | string): void {
    const path = typeof file === 'string' ? file : file.path;
    this.mutationEpoch++;
    this.cache.delete(path);
  }

  public clear(): void {
    this.mutationEpoch++;
    this.cache.clear();
  }

  public size(): number {
    return this.cache.size;
  }
}
