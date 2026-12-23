import { App, moment as obsidianMoment, TFile } from 'obsidian';
import { appHasDailyNotesPluginLoaded } from 'obsidian-daily-notes-interface';
import {
  JournalsDailyNoteSourceAdapter,
  ObsidianDailyNoteSourceAdapter,
  type DailyNoteSourceAdapter
} from '../../providers/dailynote/DailyNoteSourceAdapter';
import {
  getDailyNoteSourceProvider,
  type DailyNoteProviderConfig
} from '../../providers/dailynote/typesDaily';
import type { CalendarInfo } from '../../types';

type MomentFactory = typeof import('moment');
const moment = obsidianMoment as unknown as MomentFactory;

export interface OpenDailyNoteOptions {
  /** Asked before creating a missing note; resolving to `false` leaves the vault untouched. */
  confirm?: (fileName: string) => Promise<boolean>;
}

/**
 * Pick where date links look for notes, or `null` when no integration is available.
 *
 * A date link belongs to no calendar, so Journals is used only when it is unambiguous: a single
 * journal is configured and there is no Daily Note calendar.
 */
function resolveNoteSource(
  app: App,
  sources: readonly CalendarInfo[]
): DailyNoteSourceAdapter | null {
  const journals = new Map<string, DailyNoteProviderConfig>();
  let hasDailyNoteCalendar = false;
  for (const source of sources) {
    if (source.type !== 'dailynote' && source.type !== 'journals') continue;
    const config = source as DailyNoteProviderConfig;
    if (config.type === 'journals' || getDailyNoteSourceProvider(config) === 'journals') {
      if (config.journalId) journals.set(config.journalId, config);
    } else {
      hasDailyNoteCalendar = true;
    }
  }
  const [journal] = journals.values();
  if (journal && journals.size === 1 && !hasDailyNoteCalendar) {
    return new JournalsDailyNoteSourceAdapter(app, journal);
  }
  return appHasDailyNotesPluginLoaded() ? new ObsidianDailyNoteSourceAdapter() : null;
}

/**
 * Resolve an existing daily note without creating one.
 *
 * Keeping this separate from {@link openDailyNoteForDate} is important for hover previews:
 * moving the pointer over a calendar date must never create a note as a side effect.
 *
 * @param day Calendar day as `YYYY-MM-DD`, already resolved in the calendar's display timezone.
 */
export async function getDailyNoteForDate(
  app: App,
  day: string,
  sources: readonly CalendarInfo[]
): Promise<TFile | null> {
  return (
    (await resolveNoteSource(app, sources)?.resolveExistingFileForDate(day, moment(day))) ?? null
  );
}

/**
 * Open the daily note for a day, creating it when missing. Rejects if creation or opening fails.
 *
 * @param day Calendar day as `YYYY-MM-DD`, already resolved in the calendar's display timezone.
 */
export async function openDailyNoteForDate(
  app: App,
  day: string,
  sources: readonly CalendarInfo[],
  { confirm }: OpenDailyNoteOptions = {}
): Promise<void> {
  const noteSource = resolveNoteSource(app, sources);
  if (!noteSource) {
    return;
  }

  const date = moment(day);
  let file = await noteSource.resolveExistingFileForDate(day, date);
  if (!file) {
    if (confirm && !(await confirm(noteSource.getDisplayNameForDate(day, date)))) {
      return;
    }
    file = await noteSource.getFileForDate(day, date, true);
  }
  if (file) {
    await app.workspace.getLeaf(false).openFile(file);
  }
}
