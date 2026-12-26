import { TFile, parseYaml, normalizePath } from 'obsidian';
import {
  AuxiliaryFileProvider,
  CalendarProvider,
  CalendarProviderCapabilities,
  SyncKeyProvider
} from '../Provider';
import { OFCEvent, EventLocation, CalendarInfo, validateEvent } from '../../types';
import { FCReactComponent, EventHandle } from '../typesProvider';
import FullCalendarPlugin from '../../main';
import { ObsidianInterface } from '../../ObsidianAdapter';
import { extractCleanTitleFromBasename, waitForMetadataWithTimeout } from '../utils/noteUtils';
import { parseFlexibleTime } from '../../utils/eventTimeUtils';
import { isMarkdownFile, isPathInFolder } from '../../utils/vaultPathUtils';
import { yieldIfFrameBudgetExceeded } from '../../utils/async';
import {
  BaseFilter,
  evaluateBaseFilter,
  evaluateBaseFilterString
} from '../../features/workspaces/bases/BasesFilterEvaluator';
import { parseFrontmatterWithFallback } from '../fullnote/frontmatter';
import { BasesConfigComponent, BasesConfigComponentProps } from './BasesConfigComponent';

const BasesSettingsRow: FCReactComponent<{ source: Partial<CalendarInfo> }> = ({ source }) => (
  <div className="setting-item-control">
    <span>
      {source.name} ({source.type})
    </span>
    <span className="ofc-setting-desc">{(source as Partial<BasesProviderConfig>).basePath}</span>
  </div>
);

export interface BasesProviderConfig {
  type: 'bases';
  basePath: string;
  color: string;
  name: string;
}

interface BaseFile {
  filters?: BaseFilter | string | (BaseFilter | string)[];
  views?: unknown[];
  properties?: unknown;
}

export class BasesProvider
  implements CalendarProvider<BasesProviderConfig>, SyncKeyProvider, AuxiliaryFileProvider
{
  static type = 'bases';
  static displayName = 'Obsidian Bases';
  static getConfigurationComponent(): FCReactComponent<BasesConfigComponentProps> {
    return BasesConfigComponent;
  }

  type = 'bases';
  displayName = 'Obsidian Bases';
  isRemote = false;
  loadPriority = 10; // Local priority
  supportsSecondStage = false;

  config: BasesProviderConfig;
  plugin: FullCalendarPlugin;
  app: ObsidianInterface;

  constructor(config: BasesProviderConfig, plugin: FullCalendarPlugin, app?: ObsidianInterface) {
    if (!app) {
      throw new Error('BasesProvider requires an Obsidian app interface.');
    }
    this.config = config;
    this.plugin = plugin;
    this.app = app;
  }

  getCapabilities(): CalendarProviderCapabilities {
    return {
      canCreate: false, // Read-only for now
      canEdit: false,
      canDelete: false,
      supportsMultiDay: true,
      taskSupport: 'none'
    };
  }

  public watchesAuxiliaryFile(filePath: string): boolean {
    return Boolean(
      this.config.basePath && normalizePath(this.config.basePath) === normalizePath(filePath)
    );
  }

  public watchesAuxiliaryFolder(folderPath: string): boolean {
    return Boolean(this.config.basePath && isPathInFolder(this.config.basePath, folderPath));
  }

  private async loadActiveBaseData(): Promise<BaseFile | null> {
    const app = this.plugin.app as unknown as {
      internalPlugins?: { getPluginById?: (id: string) => unknown };
      plugins?: { getPlugin?: (id: string) => unknown };
    };
    if (app.internalPlugins || app.plugins) {
      const basesPlugin =
        app.internalPlugins?.getPluginById?.('bases') || app.plugins?.getPlugin?.('bases');
      if (!basesPlugin) {
        console.warn('Bases plugin not found or disabled.');
        return null;
      }
    }

    const normalizedPath = normalizePath(this.config.basePath || '');
    if (!normalizedPath) {
      return null;
    }

    const baseFile = this.plugin.app.vault.getAbstractFileByPath(normalizedPath);
    if (!(baseFile instanceof TFile)) {
      return null;
    }

    try {
      return await this.getBaseData(baseFile);
    } catch (e) {
      console.warn('Failed to parse Base file as YAML', e);
      return null;
    }
  }

  // --- Filter Evaluation Logic ---
  private cachedBaseData: { path: string; mtime: number; size: number; data: BaseFile } | null =
    null;

  private async getBaseData(baseFile: TFile): Promise<BaseFile> {
    const mtime = baseFile.stat?.mtime ?? 0;
    const size = baseFile.stat?.size ?? -1;
    if (
      typeof mtime === 'number' &&
      mtime > 0 &&
      this.cachedBaseData &&
      this.cachedBaseData.path === baseFile.path &&
      this.cachedBaseData.mtime === mtime &&
      this.cachedBaseData.size === size
    ) {
      return this.cachedBaseData.data;
    }
    const content = await this.plugin.app.vault.read(baseFile);
    const data = parseYaml(content) as BaseFile;
    if (typeof mtime === 'number' && mtime > 0) {
      this.cachedBaseData = { path: baseFile.path, mtime, size, data };
    }
    return data;
  }

  evaluateFilter(filter: BaseFilter | string | (BaseFilter | string)[], file: TFile): boolean {
    return evaluateBaseFilter(filter, file, this.plugin.app.metadataCache);
  }

  evaluateFilterString(statement: string, file: TFile): boolean {
    return evaluateBaseFilterString(statement, file, this.plugin.app.metadataCache);
  }

  // --- Event Extraction Logic ---

  async getEvents(_range?: {
    start: Date;
    end: Date;
  }): Promise<[OFCEvent, EventLocation | null][]> {
    const events: [OFCEvent, EventLocation | null][] = [];

    const baseData = await this.loadActiveBaseData();
    if (!baseData) {
      return [];
    }

    try {
      const allFiles =
        typeof this.plugin.app.vault.getMarkdownFiles === 'function'
          ? this.plugin.app.vault.getMarkdownFiles()
          : this.plugin.app.vault.getFiles().filter(f => isMarkdownFile(f));
      let frameStart = performance.now();

      for (const file of allFiles) {
        if (!baseData.filters || this.evaluateFilter(baseData.filters, file)) {
          const eventData = this.getEventFromFile(file);
          if (eventData) {
            events.push(eventData);
          }
        }
        frameStart = await yieldIfFrameBudgetExceeded(frameStart, 6);
      }
    } catch (e) {
      console.error('Error processing Base file', e);
    }

    return events;
  }

  getEventFromFile(
    file: TFile,
    fallbackFrontmatter?: Record<string, unknown> | null
  ): [OFCEvent, EventLocation | null] | null {
    const metadata =
      this.plugin.app.metadataCache.getFileCache(file)?.frontmatter ?? fallbackFrontmatter;
    if (!metadata) return null;

    const metadataType = typeof metadata.type === 'string' ? metadata.type : 'single';
    const rawDateValue: unknown =
      metadata.date ??
      metadata.start ??
      metadata.startDate ??
      metadata.startRecur ??
      metadata.due ??
      metadata.scheduled ??
      (metadataType === 'single' ? metadata.startTime : undefined);
    const formatDateField = (val: unknown): string | undefined => {
      if (typeof val === 'string') return val.trim() || undefined;
      if (val instanceof Date && !Number.isNaN(val.getTime())) {
        return val.toISOString().slice(0, 10);
      }
      return undefined;
    };
    const dateStr = formatDateField(rawDateValue);
    if (!dateStr && metadataType === 'single') return null;

    const title: string =
      typeof metadata.title === 'string' && metadata.title.trim() !== ''
        ? metadata.title.trim()
        : extractCleanTitleFromBasename(file.basename);
    const category: string | undefined =
      typeof metadata.category === 'string'
        ? metadata.category
        : typeof metadata.Category === 'string'
          ? metadata.Category
          : undefined;
    const subCategory: string | undefined =
      typeof metadata['sub category'] === 'string'
        ? metadata['sub category']
        : typeof metadata.SubCategory === 'string'
          ? metadata.SubCategory
          : typeof metadata.subCategory === 'string'
            ? metadata.subCategory
            : undefined;

    let finalTitle: string = title;
    const catPrefix =
      category && subCategory ? `${category} - ${subCategory}` : category || subCategory;
    if (catPrefix && !title.startsWith(`${catPrefix} - `)) {
      finalTitle = `${catPrefix} - ${title}`;
    }

    // Construct a raw object to pass to validateEvent for standard processing
    const hasStartTime =
      typeof metadata.startTime === 'string' && parseFlexibleTime(metadata.startTime) !== null;
    const metadataAllDay = typeof metadata.allDay === 'boolean' ? metadata.allDay : !hasStartTime;
    const rawEvent: Record<string, unknown> = {
      ...metadata,
      title: finalTitle,
      ...(dateStr ? { date: dateStr } : {}),
      type: metadataType, // Default to single if not specified
      allDay: metadataAllDay, // Default to all day
      category: category,
      subCategory: subCategory
    };

    const validatedEvent = validateEvent(rawEvent);
    if (!validatedEvent) return null;

    // Ensure UID is set to file path for navigation/identification
    validatedEvent.uid = file.path;

    return [validatedEvent, { file: { path: file.path }, lineNumber: undefined }];
  }

  public isFileRelevant(file: TFile): boolean {
    if (!isMarkdownFile(file)) {
      return false;
    }
    const fileCache = this.plugin.app.metadataCache.getFileCache(file);
    if (!fileCache) {
      // Avoid 500ms metadata waits on unrelated folder renames if cached filter already excludes path.
      const cachedFilters = this.cachedBaseData?.data?.filters;
      if (
        typeof cachedFilters === 'string' &&
        cachedFilters.includes('file.inFolder') &&
        !this.evaluateFilterString(cachedFilters, file)
      ) {
        return false;
      }
      // Allow post-rename files whose metadata has not yet resolved to enter getEventsInFile.
      return true;
    }
    const metadata = fileCache.frontmatter;
    if (!metadata) return false;
    const date: unknown =
      metadata.date ||
      metadata.start ||
      metadata.startDate ||
      metadata.startRecur ||
      metadata.startTime ||
      metadata.due ||
      metadata.scheduled;
    return !!date;
  }

  public async getEventsInFile(file: TFile): Promise<[OFCEvent, EventLocation | null][]> {
    try {
      if (!this.plugin.app.metadataCache.getFileCache(file) && this.app) {
        await waitForMetadataWithTimeout(this.app, file, 500);
      }
      const baseData = await this.loadActiveBaseData();
      if (!baseData) {
        return [];
      }
      if (baseData.filters && !this.evaluateFilter(baseData.filters, file)) {
        return [];
      }
      let fallbackFrontmatter: Record<string, unknown> | null = null;
      if (!this.plugin.app.metadataCache.getFileCache(file)?.frontmatter) {
        try {
          const content = await this.plugin.app.vault.read(file);
          fallbackFrontmatter = parseFrontmatterWithFallback(content);
        } catch {
          // Ignore read failures on transient files
        }
      }
      const eventData = this.getEventFromFile(file, fallbackFrontmatter);
      return eventData ? [eventData] : [];
    } catch (e) {
      console.warn(`BasesProvider: Error reading file ${file.path}`, e);
      return [];
    }
  }

  getEventHandle(event: OFCEvent): EventHandle | null {
    // Return the file path as the persistent ID so we can navigate to it
    if (event.uid) {
      return { persistentId: event.uid };
    }
    return null;
  }

  computeSyncKey(event: OFCEvent): string {
    return event.uid || JSON.stringify(event);
  }

  createEvent(_event: OFCEvent): Promise<[OFCEvent, EventLocation | null]> {
    return Promise.reject(new Error('Not implemented'));
  }

  updateEvent(
    _handle: EventHandle,
    _oldEvent: OFCEvent,
    _newEvent: OFCEvent
  ): Promise<EventLocation | null> {
    return Promise.reject(new Error('Not implemented'));
  }

  deleteEvent(_handle: EventHandle): Promise<void> {
    return Promise.reject(new Error('Not implemented'));
  }

  createInstanceOverride(
    _masterEvent: OFCEvent,
    _instanceDate: string,
    _newEventData: OFCEvent
  ): Promise<[OFCEvent, EventLocation | null]> {
    return Promise.reject(new Error('Not implemented'));
  }

  getConfigurationComponent(): FCReactComponent<BasesConfigComponentProps> {
    return BasesConfigComponent;
  }

  getSettingsRowComponent(): FCReactComponent<{ source: Partial<CalendarInfo> }> {
    return BasesSettingsRow;
  }
}
