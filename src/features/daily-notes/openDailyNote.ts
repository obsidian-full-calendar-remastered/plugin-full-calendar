import { App, moment as obsidianMoment, TFile } from 'obsidian';
import {
  appHasDailyNotesPluginLoaded,
  createDailyNote,
  getAllDailyNotes,
  getDailyNote,
  getDailyNoteSettings
} from 'obsidian-daily-notes-interface';
import { t } from '../i18n/i18n';
import { ConfirmModal } from '../../ui/modals/ConfirmModal';

type MomentFactory = typeof import('moment');
type Moment = ReturnType<MomentFactory>;
const moment = obsidianMoment as unknown as MomentFactory;

export interface OpenDailyNoteOptions {
  /** Ask for confirmation before creating a daily note that does not exist yet. */
  confirmBeforeCreate?: boolean;
}

/**
 * Resolve an existing daily note without creating one.
 *
 * Keeping this separate from {@link openDailyNoteForDate} is important for hover previews:
 * moving the pointer over a calendar date must never create a note as a side effect.
 */
export function getDailyNoteForDate(date: Date): TFile | null {
  if (!appHasDailyNotesPluginLoaded()) {
    return null;
  }

  return getDailyNote(moment(date), getAllDailyNotes()) ?? null;
}

function formatDailyNoteFileName(date: Date): string {
  const format = getDailyNoteSettings()?.format ?? 'YYYY-MM-DD';
  return moment(date).format(format);
}

async function createAndOpenDailyNote(app: App, day: Moment): Promise<void> {
  const file = await createDailyNote(day);
  if (file) {
    await app.workspace.getLeaf(false).openFile(file);
  }
}

function confirmAndCreateDailyNote(app: App, date: Date, day: Moment): void {
  new ConfirmModal(
    app,
    t('modals.newDailyNote.title'),
    t('modals.newDailyNote.message', { fileName: formatDailyNoteFileName(date) }),
    () => {
      void createAndOpenDailyNote(app, day);
    },
    t('modals.newDailyNote.createButton'),
    t('modals.newDailyNote.cancelButton'),
    false,
    { variant: 'plain', cancelFirst: true }
  ).open();
}

export async function openDailyNoteForDate(
  app: App,
  date: Date,
  options: OpenDailyNoteOptions = {}
): Promise<void> {
  if (!appHasDailyNotesPluginLoaded()) {
    return;
  }

  const day = moment(date);
  const existing = getDailyNote(day, getAllDailyNotes());
  if (existing) {
    await app.workspace.getLeaf(false).openFile(existing);
    return;
  }

  if (options.confirmBeforeCreate) {
    confirmAndCreateDailyNote(app, date, day);
    return;
  }

  await createAndOpenDailyNote(app, day);
}
