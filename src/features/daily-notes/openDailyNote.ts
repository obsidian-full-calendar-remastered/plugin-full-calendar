import { App, moment as obsidianMoment, TFile, type PaneType } from 'obsidian';
import { appHasDailyNotesPluginLoaded } from 'obsidian-daily-notes-interface';
import {
  createDailyNoteSourceAdapter,
  isJournalsNoteSource,
  ObsidianDailyNoteSourceAdapter,
  type DailyNoteSourceAdapter,
  type MissingNoteTarget
} from '../../providers/dailynote/DailyNoteSourceAdapter';
import { DailyNoteSourceError } from '../../providers/dailynote/DailyNoteSourceError';
import type { DailyNoteProviderConfig } from '../../providers/dailynote/typesDaily';
import type { FullCalendarSettings } from '../../types/settings';

type MomentFactory = typeof import('moment');
const moment = obsidianMoment as unknown as MomentFactory;

/** The settings that decide where date links look for and create notes. */
export type DateLinkSettings = Pick<FullCalendarSettings, 'calendarSources' | 'dateLinkNoteSource'>;

export interface OpenDailyNoteOptions {
  /**
   * Asked before creating a missing note, with what would be created; resolving to `false`
   * leaves the vault untouched.
   */
  confirm?: (target: MissingNoteTarget, day: string) => Promise<boolean>;
  /** Where to open the note: the active tab (default), or a new tab, split or window. */
  paneType?: PaneType | boolean;
}

/** The only configured journal, when there is exactly one and no Daily Note calendar. */
function findOnlyJournal(
  sources: DateLinkSettings['calendarSources']
): DailyNoteProviderConfig | null {
  const journals = new Map<string, DailyNoteProviderConfig>();
  let hasDailyNoteCalendar = false;
  for (const source of sources) {
    if (source.type !== 'dailynote' && source.type !== 'journals') continue;
    const config = source as DailyNoteProviderConfig;
    if (isJournalsNoteSource(config)) {
      if (config.journalId) journals.set(config.journalId, config);
    } else {
      hasDailyNoteCalendar = true;
    }
  }
  const [journal] = journals.values();
  return journal && journals.size === 1 && !hasDailyNoteCalendar ? journal : null;
}

function requireDailyNotes(): DailyNoteSourceAdapter {
  if (!appHasDailyNotesPluginLoaded()) {
    throw new DailyNoteSourceError('dailyNotesUnavailable');
  }
  return new ObsidianDailyNoteSourceAdapter();
}

/**
 * Where date links look for and create notes, following the `dateLinkNoteSource` setting.
 *
 * @throws {DailyNoteSourceError} When the chosen source is unavailable. The error names the
 *   source (Daily Notes, Journals, or date links when nothing is available).
 */
export function resolveDateLinkNoteSource(
  app: App,
  settings: DateLinkSettings
): DailyNoteSourceAdapter {
  const preference = settings.dateLinkNoteSource;
  switch (preference.kind) {
    case 'daily-notes':
      return requireDailyNotes();
    case 'journal':
      return createDailyNoteSourceAdapter(app, {
        id: 'date-links',
        heading: '',
        type: 'journals',
        journalId: preference.journalId
      });
    case 'auto': {
      const journal = findOnlyJournal(settings.calendarSources);
      if (journal) return createDailyNoteSourceAdapter(app, journal);
      if (appHasDailyNotesPluginLoaded()) return new ObsidianDailyNoteSourceAdapter();
      throw new DailyNoteSourceError('noSourceAvailable');
    }
  }
}

/**
 * Resolve an existing daily note without creating one.
 *
 * Keeping this separate from {@link openDailyNoteForDate} is important for hover previews:
 * moving the pointer over a calendar date must never create a note as a side effect.
 *
 * @param day Calendar day as `YYYY-MM-DD`, already resolved in the calendar's display timezone.
 * @throws {DailyNoteSourceError} When the note source is unavailable.
 */
export async function getDailyNoteForDate(
  app: App,
  day: string,
  settings: DateLinkSettings
): Promise<TFile | null> {
  return (
    (await resolveDateLinkNoteSource(app, settings).resolveExistingFileForDate(day, moment(day))) ??
    null
  );
}

/**
 * Open the daily note for a day, creating it when missing.
 *
 * @param day Calendar day as `YYYY-MM-DD`, already resolved in the calendar's display timezone.
 * @throws {DailyNoteSourceError} When the note source is unavailable or creation fails; other
 *   errors come from opening the file.
 */
export async function openDailyNoteForDate(
  app: App,
  day: string,
  settings: DateLinkSettings,
  { confirm, paneType = false }: OpenDailyNoteOptions = {}
): Promise<void> {
  const noteSource = resolveDateLinkNoteSource(app, settings);
  const date = moment(day);
  let file = await noteSource.resolveExistingFileForDate(day, date);
  if (!file) {
    if (confirm && !(await confirm(noteSource.describeMissingNote(day, date), day))) {
      return;
    }
    file = await noteSource.createFileForDate(day, date);
  }
  await app.workspace.getLeaf(paneType).openFile(file);
}
