import { App, TFile } from 'obsidian';
import {
  createDailyNote,
  DailyNotesFolderMissingError,
  getAllDailyNotes,
  getDailyNote,
  getDailyNoteSettings,
  getDateFromFile,
  type IPeriodicNoteSettings
} from 'obsidian-daily-notes-interface';

import type { Moment } from 'moment';
import { getDailyNoteSourceProvider, type DailyNoteProviderConfig } from './typesDaily';
import {
  DailyNoteSourceError,
  describeErrorDetail,
  isDailyNoteSourceError
} from './DailyNoteSourceError';
import {
  isMarkdownFile,
  isPathInFolder,
  normalizeFolderPrefix,
  normalizeVaultPath
} from '../../utils/vaultPathUtils';
import {
  getLegacyJournalsPlugin,
  isLegacyDayJournal,
  resolveJournalsBridge,
  type JournalsBridge,
  type JournalsDateRange,
  type JournalsNoteDescriptor,
  type LegacyDayJournal,
  type LegacyJournalsPluginApi,
  type MaybePromise
} from '../journals/JournalsBridge';

export type JournalsDayJournal = LegacyDayJournal;
export type JournalsPluginApi = LegacyJournalsPluginApi;

/** What a note that does not exist yet will be, so a confirmation can name it accurately. */
export type MissingNoteTarget =
  { source: 'daily-notes'; path: string } | { source: 'journals'; journal: string };

export type DailyNoteSourceAdapter = {
  getAllFiles(range?: JournalsDateRange): MaybePromise<TFile[]>;
  getExistingFileForDate(date: string, dateMoment: Moment): TFile | null;
  resolveExistingFileForDate(date: string, dateMoment: Moment): MaybePromise<TFile | null>;
  /** Rejects with a {@link DailyNoteSourceError} when creation was requested and failed. */
  getFileForDate(date: string, dateMoment: Moment, create: boolean): Promise<TFile | null>;
  /**
   * Create the note of a day the caller has just found missing, without looking it up again.
   * Rejects with a {@link DailyNoteSourceError} naming the source when creation fails.
   */
  createFileForDate(date: string, dateMoment: Moment): Promise<TFile>;
  describeMissingNote(date: string, dateMoment: Moment): MissingNoteTarget;
  getDateForFile(file: TFile): MaybePromise<string | null>;
  isFileRelevant(file: TFile): boolean;
};

export function getJournalsPlugin(app: App): JournalsPluginApi | null {
  return getLegacyJournalsPlugin(app);
}

export function getJournalsDayJournals(app: App): JournalsDayJournal[] {
  return getJournalsPlugin(app)?.journals.filter(isLegacyDayJournal) ?? [];
}

const getHeadingsFromTemplates = (app: App, templates: string[]): string[] => {
  const headings = templates.flatMap(template => {
    const path = template.endsWith('.md') ? template : `${template}.md`;
    const file = app.vault.getFileByPath(path);
    return file
      ? (app.metadataCache.getFileCache(file)?.headings?.map(item => item.heading) ?? [])
      : [];
  });
  return [...new Set(headings)];
};

export function getJournalsTemplateHeadings(app: App, journalId: string): string[] {
  const templates = getJournalsPlugin(app)?.getJournalConfig?.(journalId)?.templates;
  return Array.isArray(templates) ? getHeadingsFromTemplates(app, templates) : [];
}

export function getObsidianDailyNoteTemplateHeadings(app: App): string[] {
  const template = getDailyNoteSettingsOrNull()?.template;
  return template ? getHeadingsFromTemplates(app, [template]) : [];
}

/**
 * The Daily Notes (or Periodic Notes) settings, or `null` when Obsidian's settings cannot be read.
 * `obsidian-daily-notes-interface` returns `undefined` in that case although its type says
 * otherwise; every caller goes through here so none of them destructures `undefined`.
 */
export function getDailyNoteSettingsOrNull(): IPeriodicNoteSettings | null {
  const settings: IPeriodicNoteSettings | undefined = getDailyNoteSettings();
  return settings ?? null;
}

/**
 * The Daily Notes settings, or a {@link DailyNoteSourceError} when they cannot be read. Without
 * them the folder and file-name format are unknown, so no note can be found or created safely.
 */
function readDailyNoteSettings(): IPeriodicNoteSettings {
  const settings = getDailyNoteSettingsOrNull();
  if (!settings) {
    throw new DailyNoteSourceError('dailyNotesSettingsUnavailable');
  }
  return settings;
}

/**
 * The vault path `createDailyNote` writes for a day, built the way `obsidian-daily-notes-interface`
 * builds it (`.md` added once, path normalized), so the confirmation names the real file.
 */
function getDailyNotePath(dateMoment: Moment): string {
  const { folder, format } = readDailyNoteSettings();
  const name = dateMoment.format(format);
  const fileName = name.endsWith('.md') ? name : `${name}.md`;
  return normalizeVaultPath(folder ? `${folder}/${fileName}` : fileName);
}

/** Every daily note by date key; none while the Daily Notes folder does not exist yet. */
function getAllDailyNotesOrNone(): Record<string, TFile> {
  try {
    return getAllDailyNotes();
  } catch (error) {
    // No folder means no daily notes yet; `createDailyNote` creates the folder.
    if (error instanceof DailyNotesFolderMissingError) return {};
    throw error;
  }
}

export class ObsidianDailyNoteSourceAdapter implements DailyNoteSourceAdapter {
  getAllFiles(): TFile[] {
    return Object.values(getAllDailyNotesOrNone());
  }

  getExistingFileForDate(_date: string, dateMoment: Moment): TFile | null {
    readDailyNoteSettings();
    return getDailyNote(dateMoment, getAllDailyNotesOrNone()) ?? null;
  }

  resolveExistingFileForDate(date: string, dateMoment: Moment): TFile | null {
    return this.getExistingFileForDate(date, dateMoment);
  }

  async getFileForDate(date: string, dateMoment: Moment, create: boolean): Promise<TFile | null> {
    const existing = this.getExistingFileForDate(date, dateMoment);
    if (existing || !create) return existing;
    return this.createFileForDate(date, dateMoment);
  }

  async createFileForDate(_date: string, dateMoment: Moment): Promise<TFile> {
    const path = getDailyNotePath(dateMoment);
    let created: TFile | undefined;
    try {
      created = await createDailyNote(dateMoment);
    } catch (error) {
      // Creating the folder happens outside the library's own error handling.
      throw new DailyNoteSourceError(
        'dailyNotesCreateFailedWithReason',
        { path, detail: describeErrorDetail(error) },
        { cause: error }
      );
    }
    if (!created) {
      throw new DailyNoteSourceError('dailyNotesCreateFailed', { path });
    }
    return created;
  }

  describeMissingNote(_date: string, dateMoment: Moment): MissingNoteTarget {
    return { source: 'daily-notes', path: getDailyNotePath(dateMoment) };
  }

  getDateForFile(file: TFile): string | null {
    return getDateFromFile(file, 'day')?.format('YYYY-MM-DD') ?? null;
  }

  isFileRelevant(file: TFile): boolean {
    if (!isMarkdownFile(file)) {
      return false;
    }
    const settings = getDailyNoteSettingsOrNull();
    if (!settings) {
      return false;
    }
    const { folder, format } = settings;
    const normalizedFolder = normalizeFolderPrefix(folder || '');
    if (normalizedFolder) {
      if (!isPathInFolder(file.path, normalizedFolder)) {
        return false;
      }
    } else if (!format?.includes('/') && normalizeVaultPath(file.path).includes('/')) {
      return false;
    }
    try {
      return getDateFromFile(file, 'day') !== null;
    } catch {
      return false;
    }
  }
}

export class JournalsDailyNoteSourceAdapter implements DailyNoteSourceAdapter {
  private journalId: string | undefined;
  private readonly filesByDate = new Map<string, TFile>();
  private readonly datesByPath = new Map<string, string>();
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly app: App,
    config: DailyNoteProviderConfig
  ) {
    this.journalId = config.journalId;
  }

  private getJournalId(): string {
    if (!this.journalId) {
      throw new DailyNoteSourceError('journalNotSelected');
    }
    return this.journalId;
  }

  private getBridge(): JournalsBridge {
    const resolution = resolveJournalsBridge(this.app);
    if (resolution.state === 'available') return resolution.bridge;
    if (resolution.state === 'missing') {
      throw new DailyNoteSourceError('journalsMissing');
    }
    throw new DailyNoteSourceError('journalsUnsupported');
  }

  /** Name errors raised by the Journals plugin itself, so notices say where they came from. */
  private toJournalsError(error: unknown): DailyNoteSourceError {
    if (isDailyNoteSourceError(error)) return error;
    return new DailyNoteSourceError(
      'journalsRequestFailed',
      {
        journal: this.journalId ?? '',
        detail: describeErrorDetail(error)
      },
      { cause: error }
    );
  }

  private remember(note: JournalsNoteDescriptor): TFile | null {
    if (note.journal !== this.getJournalId() || !note.file) return null;
    this.filesByDate.set(note.date, note.file);
    this.datesByPath.set(note.file.path, note.date);
    return note.file;
  }

  private forget(path: string, date?: string): void {
    const knownDate = date ?? this.datesByPath.get(path);
    this.datesByPath.delete(path);
    if (knownDate && this.filesByDate.get(knownDate)?.path === path) {
      this.filesByDate.delete(knownDate);
    }
  }

  private rememberNotes(notes: readonly JournalsNoteDescriptor[]): TFile[] {
    return notes.flatMap(note => {
      const file = this.remember(note);
      return file ? [file] : [];
    });
  }

  private mapMaybePromise<T, U>(value: MaybePromise<T>, map: (item: T) => U): MaybePromise<U> {
    return value instanceof Promise ? value.then(map) : map(value);
  }

  initialize(events: {
    noteAdded?: (path: string) => void;
    noteRemoved?: (path: string) => void;
    journalRenamed?: (from: string, to: string) => void;
  }): void {
    this.teardown();
    const resolution = resolveJournalsBridge(this.app);
    if (resolution.state !== 'available' || resolution.bridge.kind !== 'official') return;
    this.unsubscribe = resolution.bridge.subscribe({
      noteAdded: note => {
        if (note.journal !== this.journalId) return;
        const file = this.app.vault.getFileByPath(note.path);
        if (file instanceof TFile) this.remember({ ...note, file });
        events.noteAdded?.(note.path);
      },
      noteRemoved: note => {
        if (note.journal !== this.journalId) return;
        this.forget(note.path, note.date);
        events.noteRemoved?.(note.path);
      },
      journalRenamed: ({ from, to }) => {
        if (from !== this.journalId) return;
        this.journalId = to;
        events.journalRenamed?.(from, to);
      }
    });
  }

  teardown(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  getAllFiles(range?: JournalsDateRange): MaybePromise<TFile[]> {
    const notes = this.getBridge().getNotes(this.getJournalId(), range);
    return this.mapMaybePromise(notes, value => this.rememberNotes(value));
  }

  resolveExistingFileForDate(date: string, _dateMoment: Moment): MaybePromise<TFile | null> {
    try {
      const note = this.getBridge().getNoteForDate(this.getJournalId(), date);
      const file = this.mapMaybePromise(note, value => (value ? this.remember(value) : null));
      return file instanceof Promise
        ? file.catch((error: unknown) => {
            throw this.toJournalsError(error);
          })
        : file;
    } catch (error) {
      throw this.toJournalsError(error);
    }
  }

  getExistingFileForDate(date: string, _dateMoment: Moment): TFile | null {
    const bridge = this.getBridge();
    if (bridge.kind === 'legacy') {
      const note = bridge.getNoteForDate(this.getJournalId(), date);
      if (!(note instanceof Promise)) return note ? this.remember(note) : null;
    }
    return this.filesByDate.get(date) ?? null;
  }

  async getFileForDate(date: string, _dateMoment: Moment, create: boolean): Promise<TFile | null> {
    const existing = await this.resolveExistingFileForDate(date, _dateMoment);
    if (existing || !create) return existing;
    return this.createFileForDate(date, _dateMoment);
  }

  async createFileForDate(date: string, _dateMoment: Moment): Promise<TFile> {
    const journal = this.getJournalId();
    let note: JournalsNoteDescriptor;
    try {
      note = await this.getBridge().ensureNote(journal, date);
    } catch (error) {
      throw this.toJournalsError(error);
    }
    const created = this.remember(note);
    if (!created) {
      throw new DailyNoteSourceError('journalCreateFailed', { journal, date });
    }
    return created;
  }

  describeMissingNote(_date: string, _dateMoment: Moment): MissingNoteTarget {
    return { source: 'journals', journal: this.getJournalId() };
  }

  getDateForFile(file: TFile): MaybePromise<string | null> {
    const known = this.datesByPath.get(file.path);
    if (known) return known;
    const note = this.getBridge().journalOf(file);
    return this.mapMaybePromise(note, value => {
      if (!value || value.journal !== this.getJournalId()) return null;
      this.remember(value);
      return value.date;
    });
  }

  isFileRelevant(file: TFile): boolean {
    if (this.datesByPath.has(file.path)) {
      return true;
    }
    if (!isMarkdownFile(file)) {
      return false;
    }
    try {
      const resolution = resolveJournalsBridge(this.app);
      if (resolution.state !== 'available') {
        return false;
      }
      const note = resolution.bridge.journalOf(file);
      if (note instanceof Promise) {
        return true;
      }
      return Boolean(note && note.journal === this.journalId && this.remember(note));
    } catch {
      return false;
    }
  }
}

/** Whether a daily-note calendar reads its notes from Journals instead of core Daily Notes. */
export function isJournalsNoteSource(
  config: Pick<DailyNoteProviderConfig, 'type' | 'provider'>
): boolean {
  return config.type === 'journals' || getDailyNoteSourceProvider(config) === 'journals';
}

/** The note source a daily-note calendar reads from and creates notes in. */
export function createDailyNoteSourceAdapter(
  app: App,
  config: DailyNoteProviderConfig
): DailyNoteSourceAdapter {
  return isJournalsNoteSource(config)
    ? new JournalsDailyNoteSourceAdapter(app, config)
    : new ObsidianDailyNoteSourceAdapter();
}
