import type { Plugin } from 'obsidian';
import type { CalendarInfo } from '../../types/calendar_settings';
import type { DateLinkNoteSource } from '../../types/settings';
import { resolveJournalsBridge } from './JournalsBridge';

/** Every persisted setting that names a journal. */
export interface JournalReferences {
  calendarSources: CalendarInfo[];
  dateLinkNoteSource: DateLinkNoteSource;
}

/**
 * The Journals public API defines a journal name as its identity. Rename notifications are
 * therefore the only supported opportunity to migrate persisted third-party references, and this
 * is the one place that knows all of them: Journals calendars and the "Date links open" journal.
 *
 * Idempotent, so several listeners may report the same rename.
 *
 * @returns Whether anything changed and settings need saving.
 */
export const migrateJournalRename = (
  settings: JournalReferences,
  from: string,
  to: string
): boolean => {
  let changed = false;
  for (const source of settings.calendarSources) {
    if (source.type !== 'journals' || source.journalId !== from) continue;
    source.journalId = to;
    if (source.name === `Journals: ${from}`) source.name = `Journals: ${to}`;
    changed = true;
  }
  const dateLinks = settings.dateLinkNoteSource;
  if (dateLinks.kind === 'journal' && dateLinks.journalId === from) {
    settings.dateLinkNoteSource = { kind: 'journal', journalId: to };
    changed = true;
  }
  return changed;
};

/**
 * Keep journal references current for the whole plugin, including the "Date links open" journal
 * when no Journals calendar exists (Journals calendars also listen through their provider).
 */
export function watchJournalRenames(
  plugin: Plugin,
  settings: { get(): JournalReferences; save(): Promise<void> }
): void {
  const resolution = resolveJournalsBridge(plugin.app);
  if (resolution.state !== 'available') return;
  plugin.register(
    resolution.bridge.subscribe({
      journalRenamed: ({ from, to }) => {
        if (migrateJournalRename(settings.get(), from, to)) {
          void settings.save();
        }
      }
    })
  );
}
