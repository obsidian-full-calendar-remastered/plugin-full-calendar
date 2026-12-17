import { App, TFile, EventRef } from 'obsidian';
import { PluginState } from '../../core/PluginState';
import { OFCEvent, isRecurringEvent } from '../../types';
import {
  parseUniqueSuffixNumber,
  normalizeLinkedNotesDirectory,
  waitForMetadataWithTimeout
} from './noteUtils';
import {
  collectMarkdownFilesInFolder,
  isPathInFolder,
  normalizeFolderPrefix,
  normalizeVaultPath
} from '../../utils/vaultPathUtils';
import { ObsidianIO } from '../../ObsidianAdapter';

export class LinkedNoteIndex {
  private app: App;
  private calendarId: string;
  private index = new Map<string, TFile>(); // compoundKey -> winning TFile
  private filesByUid = new Map<string, Map<string, TFile>>(); // eventUid -> (recurrenceKey -> winning TFile)
  private candidatesByKey = new Map<string, Map<string, TFile>>(); // compoundKey -> (file.path -> TFile)
  private keyByPath = new Map<string, string>(); // file.path -> compoundKey
  private eventRefs: EventRef[] = [];
  private hydrationWaiters: (() => void)[] = [];
  private revision = 0;
  private startupHydrationPending = false;
  private isInitialized = false;
  private activeDirectory: string | null = null;

  constructor(app: App, calendarId: string) {
    this.app = app;
    this.calendarId = calendarId;
  }

  private scanDirectory(): TFile[] {
    const dir = this.getNormalizedDirectory();
    if (!dir) {
      return [];
    }

    const unresolvedFiles: TFile[] = [];
    let files: TFile[];
    const hasGetRoot = typeof this.app.vault.getRoot === 'function';
    if (dir === '/') {
      files = this.app.vault.getMarkdownFiles();
    } else {
      const folder =
        typeof this.app.vault.getAbstractFileByPath === 'function'
          ? this.app.vault.getAbstractFileByPath(dir)
          : null;
      if (folder && 'children' in folder) {
        files = collectMarkdownFilesInFolder(folder as unknown as { children?: unknown[] });
      } else if (hasGetRoot) {
        // Real Vault API where configured folder does not exist yet: avoid full-vault scan.
        return [];
      } else {
        files = this.app.vault.getMarkdownFiles();
      }
    }

    for (const file of files) {
      if (this.isFileInDirectory(file)) {
        if (!this.app.metadataCache.getFileCache(file)) {
          unresolvedFiles.push(file);
        } else {
          this.processFile(file, false);
        }
      }
    }

    return unresolvedFiles;
  }

  private beginStartupHydration(revision: number): void {
    this.startupHydrationPending = true;

    const resolvedRef = this.app.metadataCache.on('resolved', () => {
      if (!this.startupHydrationPending || revision !== this.revision) {
        return;
      }

      this.reconcileStartupHydration(revision);
    });
    this.eventRefs.push(resolvedRef);
  }

  private reconcileStartupHydration(revision: number): void {
    if (revision !== this.revision) {
      return;
    }

    const unresolvedFiles = this.scanDirectory();
    if (unresolvedFiles.length > 0) {
      void this.backfillUnresolvedFiles(unresolvedFiles, revision);
      return;
    }

    this.completeStartupHydration(revision);
  }

  private completeStartupHydration(revision: number): void {
    if (revision !== this.revision) {
      return;
    }

    this.startupHydrationPending = false;
    this.resolveHydrationWaiters();
  }

  private scheduleLayoutReadyRescan(revision: number): void {
    this.app.workspace.onLayoutReady(() => {
      if (revision !== this.revision) {
        return;
      }

      this.reconcileStartupHydration(revision);
    });
  }

  public getFileForEvent(eventUid: string, recurrenceId?: string): TFile | null {
    this.syncWithSettings(false);
    if (!eventUid || !eventUid.trim()) {
      return null;
    }
    const cleanUid = eventUid.trim();
    if (recurrenceId && recurrenceId.trim()) {
      const instanceKey = `${cleanUid}::${recurrenceId.trim()}`;
      const instanceFile = this.index.get(instanceKey);
      if (instanceFile) {
        return instanceFile;
      }
    }
    return this.index.get(cleanUid) || null;
  }

  /**
   * Recovers any file associated with this event UID (master note or legacy instance note) in O(1).
   * Useful for single events where a legacy note was erroneously indexed with a recurrence ID.
   */
  public getAnyFileForEvent(eventUid: string): TFile | null {
    this.syncWithSettings(false);
    if (!eventUid || !eventUid.trim()) {
      return null;
    }
    const cleanUid = eventUid.trim();
    const mapForUid = this.filesByUid.get(cleanUid);
    if (!mapForUid || mapForUid.size === 0) {
      return null;
    }
    const master = mapForUid.get('');
    if (master) {
      return master;
    }
    return this.selectPreferredFile(mapForUid);
  }

  private isNameStrategy(): boolean {
    try {
      return PluginState.getSettings()?.linkedNoteLinkStrategy === 'name';
    } catch {
      return false;
    }
  }

  /**
   * Encapsulated, unified resolution of linked note files for any OFCEvent.
   * Adheres to SRP & DRY so individual calendar providers and UI callers do not
   * need to duplicate recurrence/fallback heuristics.
   */
  public resolveLinkedFile(event: OFCEvent, instanceDate?: string): TFile | null {
    this.syncWithSettings(false);
    const uid = (event.uid || event.id || '').trim();
    if (!uid) {
      return null;
    }

    const isRecurring = isRecurringEvent(event);
    const effectiveRecurrenceId = this.isNameStrategy()
      ? undefined
      : instanceDate || event.recurrenceId;

    // 1. If an explicit recurrence ID or instance date is present, check instance-specific key
    if (effectiveRecurrenceId) {
      const instanceFile = this.getFileForEvent(uid, effectiveRecurrenceId);
      if (instanceFile) {
        return instanceFile;
      }
    }

    // 2. Direct lookup for UID (master series note or standard single event)
    const directFile = this.getFileForEvent(uid);
    if (directFile) {
      return directFile;
    }

    // 3. For recurrence exceptions with a parent series (e.g. Google Calendar recurringEventId)
    if (event.recurringEventId && event.recurringEventId.trim() && event.recurringEventId !== uid) {
      const parentUid = event.recurringEventId.trim();
      if (effectiveRecurrenceId) {
        const parentInstanceFile = this.getFileForEvent(parentUid, effectiveRecurrenceId);
        if (parentInstanceFile) {
          return parentInstanceFile;
        }
      }
      const parentMasterFile = this.getFileForEvent(parentUid);
      if (parentMasterFile) {
        return parentMasterFile;
      }
    }

    // 4. For non-recurring single events, fallback to any file indexed under this UID (self-heals legacy notes)
    if (!isRecurring) {
      return this.getAnyFileForEvent(uid);
    }

    return null;
  }

  public async resolveLinkedFileAfterHydration(
    event: OFCEvent,
    instanceDate?: string
  ): Promise<TFile | null> {
    this.syncWithSettings(false);
    const uid = (event.uid || event.id || '').trim();
    if (!uid) {
      return null;
    }

    const isRecurring = isRecurringEvent(event);
    const effectiveRecurrenceId = this.isNameStrategy()
      ? undefined
      : instanceDate || event.recurrenceId;

    // 1. If an explicit recurrence ID or instance date is present, check instance-specific key
    if (effectiveRecurrenceId) {
      const instanceFile = await this.getFileForEventAfterHydration(uid, effectiveRecurrenceId);
      if (instanceFile) {
        return instanceFile;
      }
    }

    // 2. Direct lookup for UID (master series note or standard single event)
    const directFile = await this.getFileForEventAfterHydration(uid, undefined);
    if (directFile) {
      return directFile;
    }

    // 3. For recurrence exceptions with a parent series (e.g. Google Calendar recurringEventId)
    if (event.recurringEventId && event.recurringEventId.trim() && event.recurringEventId !== uid) {
      const parentUid = event.recurringEventId.trim();
      if (effectiveRecurrenceId) {
        const parentInstanceFile = await this.getFileForEventAfterHydration(
          parentUid,
          effectiveRecurrenceId
        );
        if (parentInstanceFile) {
          return parentInstanceFile;
        }
      }
      const parentMasterFile = await this.getFileForEventAfterHydration(parentUid);
      if (parentMasterFile) {
        return parentMasterFile;
      }
    }

    // 4. For non-recurring single events, fallback to any file indexed under this UID (self-heals legacy notes)
    if (!isRecurring) {
      return this.getAnyFileForEvent(uid);
    }

    return null;
  }

  public async getFileForEventAfterHydration(
    eventUid: string,
    recurrenceId?: string
  ): Promise<TFile | null> {
    const existingFile = this.getFileForEvent(eventUid, recurrenceId);
    if (existingFile) {
      return existingFile;
    }

    await this.waitForStartupHydration();
    return this.getFileForEvent(eventUid, recurrenceId);
  }

  public async waitForStartupHydration(timeoutMs = 1500): Promise<void> {
    if (!this.startupHydrationPending) {
      return;
    }

    const revision = this.revision;
    this.reconcileStartupHydration(revision);
    if (!this.startupHydrationPending || revision !== this.revision) {
      return;
    }

    await new Promise<void>(resolve => {
      const resolveOnce = () => {
        window.clearTimeout(timeout);
        resolve();
      };
      const timeout = window.setTimeout(() => {
        this.hydrationWaiters = this.hydrationWaiters.filter(waiter => waiter !== resolveOnce);
        resolve();
      }, timeoutMs);

      this.hydrationWaiters.push(resolveOnce);
    });
  }

  private getDirectory(): string {
    try {
      return PluginState.getSettings()?.linkedNotesDirectory || '';
    } catch {
      return '';
    }
  }

  private getNormalizedDirectory(): string {
    return normalizeLinkedNotesDirectory(this.getDirectory());
  }

  private frontmatterString(value: unknown): string | null {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed ? trimmed : null;
    }
    if (typeof value === 'number' || typeof value === 'bigint') {
      return value.toString();
    }
    return null;
  }

  private isFileInDirectory(file: TFile): boolean {
    const normalizedDir = this.getNormalizedDirectory();
    if (!normalizedDir) return false;
    return isPathInFolder(file.path, normalizedDir);
  }

  public initialize(): void {
    this.resetRuntimeState();
    this.isInitialized = true;
    const dir = this.getNormalizedDirectory();
    this.activeDirectory = dir;
    if (!dir) {
      return;
    }

    const activeRevision = this.revision;
    const unresolvedFiles = this.scanDirectory();

    this.registerWatchers();
    this.beginStartupHydration(activeRevision);
    this.scheduleLayoutReadyRescan(activeRevision);

    if (unresolvedFiles.length > 0) {
      void this.backfillUnresolvedFiles(unresolvedFiles, activeRevision);
    } else if (this.index.size > 0) {
      this.completeStartupHydration(activeRevision);
    }
  }

  /**
   * Re-initializes the index if `linkedNotesDirectory` changed since `initialize()`.
   * Returns true if a re-initialization occurred.
   */
  public syncWithSettings(triggerReloadOnChange = false): boolean {
    if (!this.isInitialized) {
      return false;
    }
    const currentDir = this.getNormalizedDirectory();
    if (currentDir === this.activeDirectory) {
      return false;
    }

    this.initialize();
    if (triggerReloadOnChange) {
      this.triggerReload();
    }
    return true;
  }

  /**
   * Optimistically registers a newly created or linked note file before
   * Obsidian's metadataCache finishes parsing its frontmatter.
   */
  public registerLinkedFile(file: TFile, eventUid: string, recurrenceId?: string): boolean {
    this.syncWithSettings(false);
    const cleanUid = eventUid?.trim();
    if (!cleanUid || !this.isFileInDirectory(file)) {
      return false;
    }
    const cleanRecurrenceId = recurrenceId?.trim() || undefined;
    return this.upsertFileMapping(file, cleanUid, cleanRecurrenceId, true);
  }

  private async backfillUnresolvedFiles(files: TFile[], revision: number): Promise<void> {
    const appWithMetadata = this.app as App & {
      waitForMetadata?: (file: TFile) => Promise<unknown>;
    };
    const fallbackIo =
      typeof appWithMetadata.waitForMetadata !== 'function' ? new ObsidianIO(this.app) : null;

    let changed = false;

    for (const file of files) {
      try {
        if (typeof appWithMetadata.waitForMetadata === 'function') {
          await appWithMetadata.waitForMetadata(file);
        } else if (fallbackIo) {
          await waitForMetadataWithTimeout(fallbackIo, file, 1500);
        }
      } catch {
        continue;
      }

      if (revision !== this.revision || !this.isFileInDirectory(file)) {
        return;
      }

      changed = this.processFile(file, false) || changed;
    }

    if (changed && revision === this.revision) {
      this.triggerReload();
    }

    if (revision === this.revision) {
      this.reconcileStartupHydration(revision);
    }
  }

  private getFileBasename(file: TFile): string {
    if (file.basename) {
      return file.basename;
    }
    const filename = file.name || file.path.split('/').pop() || '';
    return filename.replace(/\.md$/i, '');
  }

  private selectPreferredFile(candidates: Map<string, TFile>): TFile | null {
    let best: TFile | null = null;
    let bestSuffix: number | null = null;

    for (const candidate of candidates.values()) {
      const candidateSuffix = parseUniqueSuffixNumber(this.getFileBasename(candidate));
      if (!best) {
        best = candidate;
        bestSuffix = candidateSuffix;
        continue;
      }

      if (candidateSuffix === null && bestSuffix !== null) {
        best = candidate;
        bestSuffix = null;
      } else if (candidateSuffix !== null && bestSuffix === null) {
        continue;
      } else if (
        candidateSuffix !== null &&
        bestSuffix !== null &&
        candidateSuffix !== bestSuffix
      ) {
        if (candidateSuffix < bestSuffix) {
          best = candidate;
          bestSuffix = candidateSuffix;
        }
      } else if (candidate.path.localeCompare(best.path) < 0) {
        best = candidate;
        bestSuffix = candidateSuffix;
      }
    }

    return best;
  }

  private parseCompoundKey(key: string): { uid: string; recId: string } {
    const sep = key.indexOf('::');
    return {
      uid: sep === -1 ? key : key.slice(0, sep),
      recId: sep === -1 ? '' : key.slice(sep + 2)
    };
  }

  private recomputeWinnerForKey(key: string): boolean {
    const { uid, recId } = this.parseCompoundKey(key);

    const candidates = this.candidatesByKey.get(key);
    const winner = candidates && candidates.size > 0 ? this.selectPreferredFile(candidates) : null;
    const prevWinner = this.index.get(key);

    if (winner) {
      this.index.set(key, winner);
      let mapForUid = this.filesByUid.get(uid);
      if (!mapForUid) {
        mapForUid = new Map<string, TFile>();
        this.filesByUid.set(uid, mapForUid);
      }
      mapForUid.set(recId, winner);
    } else {
      this.candidatesByKey.delete(key);
      this.index.delete(key);
      const mapForUid = this.filesByUid.get(uid);
      if (mapForUid) {
        mapForUid.delete(recId);
        if (mapForUid.size === 0) {
          this.filesByUid.delete(uid);
        }
      }
    }

    return prevWinner?.path !== winner?.path;
  }

  private upsertFileMapping(
    file: TFile,
    eventUid: string,
    recurrenceId: string | undefined,
    triggerReload: boolean
  ): boolean {
    const recurrenceSuffix = recurrenceId ? `::${recurrenceId}` : '';
    const key = `${eventUid}${recurrenceSuffix}`;

    let changed = false;
    const oldKey = this.keyByPath.get(file.path);
    if (oldKey && oldKey !== key) {
      this.candidatesByKey.get(oldKey)?.delete(file.path);
      if (this.recomputeWinnerForKey(oldKey)) {
        changed = true;
      }
    }

    let candidates = this.candidatesByKey.get(key);
    if (!candidates) {
      candidates = new Map<string, TFile>();
      this.candidatesByKey.set(key, candidates);
    }
    candidates.set(file.path, file);
    this.keyByPath.set(file.path, key);

    if (this.recomputeWinnerForKey(key)) {
      changed = true;
    }

    if (changed && triggerReload) {
      this.triggerReload();
    }

    return changed;
  }

  private processFile(file: TFile, triggerReload = true): boolean {
    const cache = this.app.metadataCache.getFileCache(file);
    const frontmatter = cache?.frontmatter;

    if (!frontmatter) {
      // Remove any existing mapping for this file
      return this.removePathFromIndex(file.path, triggerReload);
    }

    const calId = this.frontmatterString(frontmatter['fc-calendar-id']);
    const eventUid = this.frontmatterString(frontmatter['fc-event-uid']);
    const recurrenceId = this.frontmatterString(frontmatter['fc-event-recurrence-id']);

    if (calId === this.calendarId && eventUid) {
      return this.upsertFileMapping(file, eventUid, recurrenceId ?? undefined, triggerReload);
    }
    return this.removePathFromIndex(file.path, triggerReload);
  }

  private removePathFromIndex(path: string, triggerReload = true): boolean {
    const key = this.keyByPath.get(path);
    if (!key) {
      return false;
    }

    this.keyByPath.delete(path);
    this.candidatesByKey.get(key)?.delete(path);
    const winnerChanged = this.recomputeWinnerForKey(key);

    if (winnerChanged && triggerReload) {
      this.triggerReload();
    }
    return winnerChanged;
  }

  private triggerReload(): void {
    try {
      PluginState.getProviderRegistry().reloadProviderNow(this.calendarId);
    } catch (e) {
      console.warn(
        `Failed to reload calendar provider ${this.calendarId} after linked note change`,
        e
      );
    }
  }

  private registerWatchers(): void {
    const changedRef = this.app.metadataCache.on('changed', file => {
      if (file instanceof TFile) {
        if (this.isFileInDirectory(file)) {
          this.processFile(file);
        } else {
          // If the file was in our index but is now moved out of directory, remove it
          this.removePathFromIndex(file.path);
        }
      }
    });
    this.eventRefs.push(changedRef);

    const resolveMetaRef = (
      this.app.metadataCache as unknown as {
        on?: (name: string, cb: (file: TFile) => void) => EventRef;
      }
    ).on?.('resolve', file => {
      if (file instanceof TFile && this.isFileInDirectory(file)) {
        this.processFile(file);
      }
    });
    if (resolveMetaRef) {
      this.eventRefs.push(resolveMetaRef);
    }

    const createRef = this.app.vault.on('create', file => {
      if (
        file instanceof TFile &&
        this.isFileInDirectory(file) &&
        this.app.metadataCache.getFileCache(file)
      ) {
        this.processFile(file);
      }
    });
    this.eventRefs.push(createRef);

    const deleteRef = this.app.vault.on('delete', file => {
      if (file instanceof TFile) {
        this.removePathFromIndex(file.path);
      } else if (file && typeof file.path === 'string' && normalizeFolderPrefix(file.path)) {
        let anyRemoved = false;
        for (const p of Array.from(this.keyByPath.keys())) {
          if (isPathInFolder(p, file.path)) {
            if (this.removePathFromIndex(p, false)) {
              anyRemoved = true;
            }
          }
        }
        if (anyRemoved) {
          this.triggerReload();
        }
      }
    });
    this.eventRefs.push(deleteRef);

    const renameRef = this.app.vault.on('rename', (file, oldPath) => {
      if (file instanceof TFile) {
        const oldKey = this.keyByPath.get(oldPath);
        const removed = this.removePathFromIndex(oldPath, false);

        if (this.isFileInDirectory(file)) {
          if (this.app.metadataCache.getFileCache(file)) {
            const updated = this.processFile(file, false);
            if (removed || updated) {
              this.triggerReload();
            }
          } else if (oldKey) {
            const { uid, recId } = this.parseCompoundKey(oldKey);
            const migrated = this.upsertFileMapping(file, uid, recId || undefined, false);
            if (removed || migrated) {
              this.triggerReload();
            }
          } else if (removed) {
            this.triggerReload();
          }
        } else if (removed) {
          this.triggerReload();
        }
      } else if (
        file &&
        'children' in file &&
        typeof file.path === 'string' &&
        normalizeFolderPrefix(oldPath)
      ) {
        let changed = false;
        const oldKeysSnapshot = new Map<string, string>();
        for (const indexedPath of Array.from(this.keyByPath.keys())) {
          if (isPathInFolder(indexedPath, oldPath)) {
            const oldKey = this.keyByPath.get(indexedPath);
            if (oldKey) {
              oldKeysSnapshot.set(normalizeVaultPath(indexedPath), oldKey);
            }
            if (this.removePathFromIndex(indexedPath, false)) {
              changed = true;
            }
          }
        }
        const normOldPrefix = normalizeFolderPrefix(oldPath);
        const normNewPrefix = normalizeFolderPrefix(file.path);
        const mdFiles = collectMarkdownFilesInFolder(file as unknown as { children?: unknown[] });
        for (const mdFile of mdFiles) {
          if (!this.isFileInDirectory(mdFile)) continue;
          if (this.app.metadataCache.getFileCache(mdFile)) {
            if (this.processFile(mdFile, false)) {
              changed = true;
            }
          } else {
            const normNewPath = normalizeVaultPath(mdFile.path);
            const rel = normNewPath.startsWith(`${normNewPrefix}/`)
              ? normNewPath.slice(normNewPrefix.length + 1)
              : mdFile.name;
            const candidateOldPath = normOldPrefix ? `${normOldPrefix}/${rel}` : rel;
            const oldKey = oldKeysSnapshot.get(candidateOldPath);
            if (oldKey) {
              const { uid, recId } = this.parseCompoundKey(oldKey);
              if (this.upsertFileMapping(mdFile, uid, recId || undefined, false)) {
                changed = true;
              }
            }
          }
        }
        if (changed) {
          this.triggerReload();
        }
      }
    });
    this.eventRefs.push(renameRef);
  }

  private resetRuntimeState(): void {
    this.revision += 1;
    this.startupHydrationPending = false;
    this.resolveHydrationWaiters();
    for (const ref of this.eventRefs) {
      // metadataCache and vault can offref their listeners
      this.app.metadataCache.offref(ref);
      this.app.vault.offref(ref);
    }
    this.eventRefs = [];
    this.index.clear();
    this.filesByUid.clear();
    this.candidatesByKey.clear();
    this.keyByPath.clear();
  }

  public destroy(): void {
    this.isInitialized = false;
    this.activeDirectory = null;
    this.resetRuntimeState();
  }

  private resolveHydrationWaiters(): void {
    const waiters = this.hydrationWaiters;
    this.hydrationWaiters = [];
    for (const resolve of waiters) {
      resolve();
    }
  }
}
