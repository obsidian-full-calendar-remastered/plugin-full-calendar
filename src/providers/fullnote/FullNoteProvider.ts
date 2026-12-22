import { PluginState } from '../../core/PluginState';
import { TFile, TFolder, normalizePath } from 'obsidian';
import * as React from 'react';
import { DateTime } from 'luxon';

import { OFCEvent, EventLocation, validateEvent } from '../../types';
import FullCalendarPlugin from '../../main';
import {
  newFrontmatter,
  modifyFrontmatterString,
  replaceFrontmatter,
  parseFrontmatterWithFallback
} from './frontmatter';
import {
  CalendarProvider,
  CalendarProviderCapabilities,
  InPlaceRelocatableProvider,
  RelocateEventOptions,
  RelocationRollbackFailedError,
  SyncKeyProvider
} from '../Provider';
import { EventHandle, FCReactComponent, ProviderConfigContext } from '../typesProvider';
import { FullNoteProviderConfig } from './typesLocal';
import { ObsidianInterface } from '../../ObsidianAdapter';
import { FullNoteConfigComponent } from './FullNoteConfigComponent';
import {
  basenameFromEvent,
  extractCleanTitleFromBasename,
  filenameForEvent,
  findUniquePath,
  normalizeLinkedNotesDirectory,
  stripUniqueSuffix,
  waitForFileAtPath,
  waitForMetadataWithTimeout
} from '../utils/noteUtils';
import { FrontmatterCardDecorator } from './codemirror/FrontmatterCardDecorator';
import { LivePreviewDecorator } from '../../features/livepreview/LivePreviewDecorator';
import { TemplateEngine } from '../../features/linked-notes/TemplateEngine';
import { yieldToMainThread } from '../../utils/async';
import {
  collectMarkdownFilesInFolder,
  isMarkdownFile,
  isPathInFolder,
  normalizeFolderPrefix,
  normalizeVaultPath
} from '../../utils/vaultPathUtils';
import { LoadDebugProfiler } from '../../utils/LoadDebugProfiler';

export type EditableEventResponse = [OFCEvent, EventLocation | null];

// Settings row component for Full Note Provider
const FullNoteDirectorySetting: React.FC<{
  source: Partial<import('../../types').CalendarInfo>;
}> = ({ source }) => {
  // Handle both flat and nested config structures for directory
  const getDirectory = (): string => {
    const flat = (source as { directory?: unknown }).directory;
    const nested = (source as { config?: { directory?: unknown } }).config?.directory;
    return typeof flat === 'string' ? flat : typeof nested === 'string' ? nested : '';
  };

  return React.createElement(
    'div',
    { className: 'setting-item-control' },
    React.createElement('input', {
      disabled: true,
      type: 'text',
      value: getDirectory(),
      className: 'ofc-setting-input'
    })
  );
};

// Helper Functions
// =================================================================================================

const areFieldValuesEqual = (a: unknown, b: unknown): boolean => {
  if (a === b) {
    return true;
  }

  if ((a === null || a === undefined) && (b === null || b === undefined)) {
    return true;
  }

  if (a === null || b === null || a === undefined || b === undefined) {
    return false;
  }

  if (typeof a === 'object' && typeof b === 'object') {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }

  return false;
};

const IGNORED_FRONTMATTER_DIFF_KEYS = new Set<keyof OFCEvent>([
  'uid',
  'id',
  'caldavHref',
  'etag',
  'attendees',
  'eventColor'
]);

const isEffectiveEventTask = (event: OFCEvent): boolean =>
  event.type === 'single'
    ? Boolean(event.isTask || (event.completed !== undefined && event.completed !== null))
    : Boolean(event.isTask);

const getChangedFrontmatterFields = (
  oldEventData: OFCEvent,
  newEventData: OFCEvent
): Partial<OFCEvent> => {
  const changed: Record<string, unknown> = {};
  const oldWasTask = isEffectiveEventTask(oldEventData);
  const newIsTask = isEffectiveEventTask(newEventData);
  const keys = new Set<keyof OFCEvent>([
    ...(Object.keys(oldEventData) as (keyof OFCEvent)[]),
    ...(Object.keys(newEventData) as (keyof OFCEvent)[])
  ]);

  keys.forEach(key => {
    if (IGNORED_FRONTMATTER_DIFF_KEYS.has(key)) {
      return;
    }

    if (key === 'isTask') {
      if (!newIsTask) {
        if (oldWasTask) {
          changed.isTask = undefined;
        }
        return;
      }
      if (newEventData.type === 'single') {
        if (!oldWasTask) {
          changed.isTask = undefined;
        }
        return;
      }
      if (!oldWasTask || oldEventData.type === 'single') {
        changed.isTask = true;
      }
      return;
    }

    if (
      (key as string) === 'completed' &&
      oldEventData.type === 'single' &&
      newEventData.type === 'single' &&
      oldWasTask &&
      newIsTask &&
      oldEventData.completed === undefined &&
      newEventData.completed === false
    ) {
      return;
    }

    if (
      key === 'endDate' &&
      oldEventData.type === 'single' &&
      newEventData.type === 'single' &&
      oldEventData.endDate === oldEventData.date &&
      !newEventData.endDate &&
      oldEventData.date === newEventData.date
    ) {
      return;
    }

    const oldValue = oldEventData[key];
    const newValue = newEventData[key];
    if (!areFieldValuesEqual(oldValue, newValue)) {
      changed[key as string] = key === 'type' && newValue === 'single' ? undefined : newValue;
    }
  });

  if (PluginState.getSettings().enableAdvancedCategorization && 'title' in changed) {
    if (newEventData.category === undefined) {
      changed.category = undefined;
    }
    if (newEventData.subCategory === undefined) {
      changed.subCategory = undefined;
    }
  }

  return changed;
};

type FullNoteConfigProps = {
  plugin: FullCalendarPlugin;
  config: Partial<FullNoteProviderConfig>;
  onConfigChange: (newConfig: Partial<FullNoteProviderConfig>) => void;
  context: ProviderConfigContext;
  onSave: (finalConfig: FullNoteProviderConfig | FullNoteProviderConfig[]) => void;
  onClose: () => void;
};

const FullNoteConfigWrapper: React.FC<FullNoteConfigProps> = props => {
  const { onSave, ...rest } = props;
  const handleSave = (finalConfig: FullNoteProviderConfig) => onSave(finalConfig);

  return React.createElement(FullNoteConfigComponent, {
    ...rest,
    onSave: handleSave
  });
};

// Provider Implementation
// =================================================================================================

export class FullNoteProvider
  implements CalendarProvider<FullNoteProviderConfig>, SyncKeyProvider, InPlaceRelocatableProvider
{
  // Static metadata for registry
  static readonly type = 'local';
  static readonly displayName = 'Local Notes';

  static getConfigurationComponent(): FCReactComponent<FullNoteConfigProps> {
    return FullNoteConfigWrapper;
  }

  private static pendingDiskReadPaths = new Set<string>();
  private app: ObsidianInterface;
  private plugin: FullCalendarPlugin;
  private source: FullNoteProviderConfig;

  readonly type = 'local';
  readonly displayName = 'Local Notes';
  readonly isRemote = false;
  readonly loadPriority = 10;
  readonly supportsSecondStage = false;

  constructor(source: FullNoteProviderConfig, plugin: FullCalendarPlugin, app?: ObsidianInterface) {
    if (!app) {
      throw new Error('FullNoteProvider requires an Obsidian app interface.');
    }
    this.app = app;
    this.plugin = plugin;
    this.source = source;
  }

  get taskCompletionStyle(): 'datetime' | 'boolean' {
    return this.source.taskCompletionStyle || 'datetime';
  }

  async toggleComplete(eventId: string, isDone: boolean): Promise<boolean> {
    const event = PluginState.getCache().getEventById(eventId);
    if (!event || event.type !== 'single') return false;

    let completed: string | boolean;
    if (isDone) {
      completed = this.taskCompletionStyle === 'boolean' ? true : (DateTime.now().toISO() ?? '');
    } else {
      completed = false;
    }

    const updatedEvent: OFCEvent = {
      ...event,
      completed
    };

    await PluginState.getCache().updateEventWithId(eventId, updatedEvent);
    return true;
  }

  getCapabilities(): CalendarProviderCapabilities {
    return {
      canCreate: true,
      canEdit: true,
      canDelete: true,
      supportsMultiDay: true,
      taskSupport: 'optional'
    };
  }

  getEventHandle(event: OFCEvent): EventHandle | null {
    // Prioritize the UID if it exists. This is the new, robust path.
    if (event.uid) {
      return { persistentId: event.uid };
    }

    // Fallback for legacy events or events created in-memory that haven't been saved yet.
    const filename = filenameForEvent(event, PluginState.getSettings());
    const dir = normalizeFolderPrefix(this.source.directory || '');
    const path = normalizePath(dir ? `${dir}/${filename}` : filename);
    return { persistentId: path };
  }

  computeSyncKey(event: OFCEvent): string {
    if (event.uid) return event.uid;
    const filename = filenameForEvent(event, PluginState.getSettings());
    const dir = normalizeFolderPrefix(this.source.directory || '');
    return normalizePath(dir ? `${dir}/${filename}` : filename);
  }

  public isFileRelevant(file: TFile): boolean {
    if (!isMarkdownFile(file)) {
      return false;
    }
    return isPathInFolder(file.path, this.source.directory || '');
  }

  public async getEventsInFile(file: TFile): Promise<EditableEventResponse[]> {
    const metadata = await waitForMetadataWithTimeout(this.app, file);
    let frontmatter: Record<string, unknown> | null =
      (metadata?.frontmatter as Record<string, unknown>) || null;
    const normalizedFilePath = normalizeVaultPath(file.path);
    const mustReadDisk = Boolean(
      normalizedFilePath && FullNoteProvider.pendingDiskReadPaths.has(normalizedFilePath)
    );

    if (
      mustReadDisk ||
      !frontmatter ||
      !frontmatter.title ||
      (!frontmatter.date &&
        !frontmatter.due &&
        !frontmatter.scheduled &&
        !frontmatter.start &&
        !frontmatter.startDate)
    ) {
      try {
        const page = await this.app.read(file);
        const fallbackFm = parseFrontmatterWithFallback(page);
        if (fallbackFm) {
          if (mustReadDisk) {
            const cacheMatchesDisk =
              Boolean(frontmatter) &&
              Object.entries(fallbackFm).every(([k, v]) =>
                areFieldValuesEqual(frontmatter?.[k], v)
              ) &&
              Object.keys(frontmatter || {})
                .filter(k => k !== 'position')
                .every(
                  k => k in fallbackFm && areFieldValuesEqual(frontmatter?.[k], fallbackFm[k])
                );
            if (cacheMatchesDisk) {
              FullNoteProvider.pendingDiskReadPaths.delete(normalizedFilePath);
            }
            frontmatter = fallbackFm;
          } else {
            frontmatter = {
              ...(frontmatter || {}),
              ...fallbackFm
            };
          }
        } else if (mustReadDisk) {
          FullNoteProvider.pendingDiskReadPaths.delete(normalizedFilePath);
          frontmatter = null;
        }
      } catch (err) {
        console.warn(
          `Full Calendar: Failed to read page for fallback frontmatter: ${file.path}`,
          err
        );
      }
    }

    if (!frontmatter) {
      return [];
    }
    const frontmatterType = frontmatter.type;
    const eventType =
      frontmatterType === 'recurring' || frontmatterType === 'rrule' ? frontmatterType : 'single';

    const frontmatterTitle =
      typeof frontmatter.title === 'string' && frontmatter.title.trim() !== ''
        ? frontmatter.title.trim()
        : null;

    const fallbackBasename = file.basename || (file.name ? file.name.replace(/\.[^/.]+$/, '') : '');

    const dateValue =
      frontmatter.date ??
      frontmatter.due ??
      frontmatter.scheduled ??
      frontmatter.start ??
      frontmatter.startDate;

    const formatFrontmatterDate = (val: unknown): string => {
      if (typeof val === 'string') return val.trim();
      if (typeof val === 'number' || typeof val === 'boolean') return `${val}`.trim();
      if (val instanceof Date && !Number.isNaN(val.getTime())) {
        return val.toISOString().slice(0, 10);
      }
      return '';
    };

    const dateStr =
      dateValue !== undefined && dateValue !== null ? formatFrontmatterDate(dateValue) : '';

    const isTaskInferred =
      Boolean(frontmatter.isTask) ||
      Boolean(frontmatter.task) ||
      (frontmatter.completed !== undefined && frontmatter.completed !== null) ||
      frontmatter.due !== undefined ||
      frontmatter.scheduled !== undefined;

    const rawEventData = {
      ...frontmatter,
      type: eventType,
      title: frontmatterTitle ?? extractCleanTitleFromBasename(fallbackBasename),
      ...(dateStr ? { date: dateStr } : {}),
      ...(isTaskInferred ? { isTask: true } : {})
    } as Record<string, unknown>;

    const event = validateEvent(rawEventData);
    if (!event) {
      return [];
    }

    // Populate UID from the file path.
    event.uid = file.path;

    // The raw event is returned as-is. The EventEnhancer will handle timezone conversion.
    return [[event, { file, lineNumber: undefined }]];
  }

  async getEvents(_range?: { start: Date; end: Date }): Promise<EditableEventResponse[]> {
    return LoadDebugProfiler.withContext('Full Note Sync', async () => {
      const normalizedDir = normalizeFolderPrefix(this.source.directory || '');
      const lookupDir = normalizedDir || '/';
      const eventFolder = this.app.getAbstractFileByPath(lookupDir);
      if (!eventFolder || !(eventFolder instanceof TFolder)) {
        return [];
      }

      const events: EditableEventResponse[] = [];
      const files = collectMarkdownFilesInFolder(eventFolder);
      const BATCH_SIZE = 15;

      for (let i = 0; i < files.length; i += BATCH_SIZE) {
        const batchName = `Full Notes Batch (${i + 1}-${Math.min(i + BATCH_SIZE, files.length)}/${files.length})`;
        await LoadDebugProfiler.withContext(batchName, async () => {
          const startTime = performance.now();
          const batch = files.slice(i, i + BATCH_SIZE);
          const batchResults = await Promise.all(batch.map(file => this.getEventsInFile(file)));
          for (const res of batchResults) {
            events.push(...res);
          }
          const duration = performance.now() - startTime;
          if (duration >= 50) {
            LoadDebugProfiler.recordFreeze(batchName, duration);
          }
        });
        if (i + BATCH_SIZE < files.length) {
          await yieldToMainThread();
        }
      }
      return events;
    });
  }

  async createEvent(event: OFCEvent): Promise<[OFCEvent, EventLocation]> {
    const normalizedDir = normalizeLinkedNotesDirectory(this.source.directory);
    if (normalizedDir && normalizedDir !== '/' && !this.app.getAbstractFileByPath(normalizedDir)) {
      await this.app.ensureFolderExists?.(normalizedDir);
    }
    const baseFilename = basenameFromEvent(event, PluginState.getSettings());
    const path = findUniquePath(this.app, this.source.directory, baseFilename);

    // Render event body using template if defined, otherwise empty body
    const template = this.source.template || '';
    const bodyContent = template
      ? TemplateEngine.render(template, event, this.source.name || this.displayName)
      : '';

    // The frontmatter is generated from the clean `event` object, so the title remains unsuffixed.
    const newPage = replaceFrontmatter(bodyContent, newFrontmatter(event));
    const file = await this.app.create(path, newPage);

    // The authoritative event object returned to the cache must contain the
    // unique path as its UID for future updates and deletions.
    const finalEvent = { ...event, uid: file.path };
    return [finalEvent, { file, lineNumber: undefined }];
  }

  canRelocateFrom(sourceProvider: CalendarProvider<unknown>): boolean {
    return sourceProvider instanceof FullNoteProvider;
  }

  onCacheReset(): void {
    FullNoteProvider.pendingDiskReadPaths.clear();
  }

  private markPendingDiskRead(filePath: string): void {
    const normalized = normalizeVaultPath(filePath);
    if (!normalized) {
      return;
    }
    if (FullNoteProvider.pendingDiskReadPaths.size >= 256) {
      const oldest = FullNoteProvider.pendingDiskReadPaths.values().next().value;
      if (oldest) {
        FullNoteProvider.pendingDiskReadPaths.delete(oldest);
      }
    }
    FullNoteProvider.pendingDiskReadPaths.add(normalized);
  }

  private async applyFileMoveAndFrontmatterDiff(
    handle: EventHandle,
    oldEventData: OFCEvent,
    newEventData: OFCEvent,
    forceTargetDirectory: boolean,
    sourceProvider?: CalendarProvider<unknown>,
    options?: RelocateEventOptions
  ): Promise<EventLocation> {
    const originalFile =
      this.app.getFileByPath(handle.persistentId) ??
      (handle.location?.path ? this.app.getFileByPath(handle.location.path) : null);
    if (!originalFile) {
      throw new Error(`File ${handle.persistentId} not found.`);
    }

    const resolvedOldPath = originalFile.path || handle.persistentId;

    // Determine if the event's core identifiers (which make up the filename) have changed.
    const oldBaseFilename = basenameFromEvent(oldEventData, PluginState.getSettings());
    const newBaseFilename = basenameFromEvent(newEventData, PluginState.getSettings());
    const basenameChanged = oldBaseFilename !== newBaseFilename;

    const normalizedOldPath = normalizePath(resolvedOldPath);
    const lastSlash = normalizedOldPath.lastIndexOf('/');
    const currentDir = lastSlash >= 0 ? normalizedOldPath.slice(0, lastSlash) : '';

    let finalPath = resolvedOldPath;
    let fileToRewrite = originalFile;

    if (options?.exactTargetPersistentId) {
      const exactPath = normalizePath(options.exactTargetPersistentId);
      const exactSlash = exactPath.lastIndexOf('/');
      const exactDir = exactSlash >= 0 ? exactPath.slice(0, exactSlash) : '';
      if (exactPath !== normalizedOldPath) {
        if (exactDir && !this.app.getAbstractFileByPath(exactDir)) {
          await this.app.ensureFolderExists?.(exactDir);
        }
        const exactBasename = stripUniqueSuffix(
          (exactPath.split('/').pop() || '').replace(/\.md$/i, '')
        );
        finalPath = !this.app.getAbstractFileByPath(exactPath)
          ? exactPath
          : findUniquePath(this.app, exactDir, exactBasename || newBaseFilename);
      }
    } else {
      const rawTargetDir = normalizeLinkedNotesDirectory(this.source.directory);
      const normalizedTargetDir = !rawTargetDir || rawTargetDir === '/' ? '' : rawTargetDir;
      const rawSourceDir =
        sourceProvider instanceof FullNoteProvider
          ? normalizeLinkedNotesDirectory(sourceProvider.source.directory)
          : '';
      const normalizedSourceDir = !rawSourceDir || rawSourceDir === '/' ? '' : rawSourceDir;
      const isSharedConfiguredDir =
        forceTargetDirectory &&
        sourceProvider instanceof FullNoteProvider &&
        normalizedSourceDir === normalizedTargetDir;
      const effectiveTargetDir =
        !forceTargetDirectory || isSharedConfiguredDir ? currentDir : normalizedTargetDir;
      const isMovingAcrossDirectories = effectiveTargetDir !== currentDir;

      if (basenameChanged || isMovingAcrossDirectories) {
        const cleanOriginalBasename = isMovingAcrossDirectories
          ? stripUniqueSuffix(originalFile.basename)
          : originalFile.basename;
        const targetBaseFilename = basenameChanged
          ? newBaseFilename
          : cleanOriginalBasename || newBaseFilename;
        const prefix = effectiveTargetDir ? `${effectiveTargetDir}/` : '';
        const directCandidatePath = normalizePath(`${prefix}${targetBaseFilename}.md`);

        if (normalizedOldPath !== directCandidatePath) {
          if (effectiveTargetDir && !this.app.getAbstractFileByPath(effectiveTargetDir)) {
            await this.app.ensureFolderExists?.(effectiveTargetDir);
          }
          finalPath = findUniquePath(this.app, effectiveTargetDir, targetBaseFilename);
        }
      }
    }

    const oldWasTask = isEffectiveEventTask(oldEventData);
    const newIsTask = isEffectiveEventTask(newEventData);
    const taskCleared = oldWasTask && !newIsTask;
    const changedFields = getChangedFrontmatterFields(oldEventData, newEventData);
    const needsRewrite = Object.keys(changedFields).length > 0 || taskCleared;

    if (finalPath !== resolvedOldPath) {
      await this.app.rename(originalFile, finalPath);
    }

    try {
      if (finalPath !== resolvedOldPath) {
        const renamedFile =
          normalizePath(originalFile.path) === normalizePath(finalPath)
            ? originalFile
            : await waitForFileAtPath(this.app, finalPath);
        if (!renamedFile) {
          throw new Error(`File ${finalPath} not found after rename.`);
        }
        fileToRewrite = renamedFile;
      }

      if (needsRewrite) {
        this.markPendingDiskRead(finalPath);
        await this.app.rewrite(fileToRewrite, page => {
          const effectiveChanges: Record<string, unknown> = { ...changedFields };
          const rawFm = parseFrontmatterWithFallback(page);

          if (taskCleared) {
            effectiveChanges.isTask = undefined;
            effectiveChanges.completed = undefined;
            effectiveChanges.task = undefined;
            if (rawFm && (rawFm.due !== undefined || rawFm.scheduled !== undefined)) {
              if (rawFm.date === undefined && newEventData.type === 'single' && newEventData.date) {
                effectiveChanges.date = newEventData.date;
              }
              effectiveChanges.due = undefined;
              effectiveChanges.scheduled = undefined;
            }
          }

          if (
            'date' in effectiveChanges &&
            effectiveChanges.date !== undefined &&
            rawFm &&
            rawFm.date === undefined
          ) {
            const clearingTaskAlias = rawFm.due !== undefined || rawFm.scheduled !== undefined;
            for (const alias of ['due', 'scheduled', 'start', 'startDate']) {
              if (rawFm[alias] !== undefined) {
                effectiveChanges[alias] = undefined;
              }
            }
            if (
              clearingTaskAlias &&
              newIsTask &&
              !taskCleared &&
              rawFm.completed === undefined &&
              !rawFm.isTask &&
              !rawFm.task
            ) {
              if (newEventData.type === 'single') {
                effectiveChanges.completed = newEventData.completed ?? false;
              } else {
                effectiveChanges.isTask = true;
              }
            }
          }

          return modifyFrontmatterString(page, effectiveChanges);
        });
      }
    } catch (err) {
      FullNoteProvider.pendingDiskReadPaths.delete(normalizeVaultPath(finalPath));
      if (finalPath !== resolvedOldPath) {
        try {
          await this.app.rename(fileToRewrite, resolvedOldPath);
        } catch {
          if (
            this.app.getFileByPath(finalPath) === fileToRewrite ||
            normalizePath(fileToRewrite.path) === normalizePath(finalPath) ||
            !this.app.getFileByPath(resolvedOldPath)
          ) {
            throw new RelocationRollbackFailedError(
              err,
              { ...oldEventData, uid: finalPath },
              { file: { path: finalPath }, lineNumber: undefined }
            );
          }
        }
      }
      throw err;
    }

    // The location returned must have the final, potentially new, path.
    return { file: { path: finalPath }, lineNumber: undefined };
  }

  async updateEvent(
    handle: EventHandle,
    oldEventData: OFCEvent,
    newEventData: OFCEvent
  ): Promise<EventLocation | null> {
    return this.applyFileMoveAndFrontmatterDiff(handle, oldEventData, newEventData, false);
  }

  async relocateEventFrom(
    sourceHandle: EventHandle,
    oldEventData: OFCEvent,
    newEventData: OFCEvent,
    sourceProvider?: CalendarProvider<unknown>,
    options?: RelocateEventOptions
  ): Promise<[OFCEvent, EventLocation | null]> {
    const location = await this.applyFileMoveAndFrontmatterDiff(
      sourceHandle,
      oldEventData,
      newEventData,
      true,
      sourceProvider,
      options
    );
    const finalEvent: OFCEvent = {
      ...newEventData,
      ...(oldEventData.id !== undefined && newEventData.id === undefined
        ? { id: oldEventData.id }
        : {}),
      ...(isEffectiveEventTask(newEventData) ? { isTask: true } : {}),
      uid: location.file.path
    };
    if (!isEffectiveEventTask(finalEvent)) {
      delete finalEvent.isTask;
      if (finalEvent.type === 'single' && finalEvent.completed === null) {
        delete finalEvent.completed;
      }
    }
    return [finalEvent, location];
  }

  async deleteEvent(handle: EventHandle): Promise<void> {
    const path = handle.persistentId;
    const file = this.app.getFileByPath(path);
    if (!file) {
      throw new Error(`File ${path} not found.`);
    }
    return this.app.delete(file);
  }

  createInstanceOverride(
    masterEvent: OFCEvent,
    _instanceDate: string,
    newEventData: OFCEvent
  ): Promise<[OFCEvent, EventLocation | null]> {
    const masterLocalId = this.getEventHandle(masterEvent)?.persistentId;
    if (!masterLocalId) {
      throw new Error('Could not get persistent ID for master event.');
    }

    const masterFilename = masterLocalId.split('/').pop();
    if (!masterFilename) {
      throw new Error(`Could not extract filename from master event path: ${masterLocalId}`);
    }

    const overrideEventData: OFCEvent = {
      ...newEventData,
      recurringEventId: masterFilename
    };

    // Use the existing createEvent logic to handle file creation and timezone conversion
    return this.createEvent(overrideEventData);
  }

  getConfigurationComponent(): FCReactComponent<FullNoteConfigProps> {
    return FullNoteConfigWrapper;
  }

  getSettingsRowComponent(): FCReactComponent<{
    source: Partial<import('../../types').CalendarInfo>;
  }> {
    return FullNoteDirectorySetting;
  }

  #editorDecorator: FrontmatterCardDecorator | null = null;

  getEditorDecorator(): LivePreviewDecorator {
    if (!this.#editorDecorator) {
      this.#editorDecorator = new FrontmatterCardDecorator();
    }
    return this.#editorDecorator;
  }
}
