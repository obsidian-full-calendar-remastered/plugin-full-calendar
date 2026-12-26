import type { Plugin } from 'obsidian';
import type { CalendarInfo } from '../../types/calendar_settings';
import type { DateLinkNoteSource } from '../../types/settings';
import { SettingsOps, type SettingsOperation } from '../../core/settings';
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
 * Legacy in-place helper; prefer `buildJournalRenameSettingsOps` with surgical `patch` instead.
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
 * Builds surgical settings operations to migrate all persisted journal references
 * when a journal is renamed. Idempotent across multiple listeners.
 */
export const buildJournalRenameSettingsOps = (
  settings: JournalReferences,
  from: string,
  to: string
): SettingsOperation[] => {
  const ops: SettingsOperation[] = [];
  for (const source of settings.calendarSources) {
    if (source.type !== 'journals' || source.journalId !== from) continue;
    const patch: { journalId: string; name?: string } = { journalId: to };
    if (source.name === `Journals: ${from}`) {
      patch.name = `Journals: ${to}`;
    }
    ops.push(SettingsOps.patchById('calendarSources', source.id, patch));
  }
  const dateLinks = settings.dateLinkNoteSource;
  if (dateLinks.kind === 'journal' && dateLinks.journalId === from) {
    ops.push(SettingsOps.set('dateLinkNoteSource', { kind: 'journal', journalId: to }));
  }
  return ops;
};

/**
 * Keep journal references current for the whole plugin, including the "Date links open" journal
 * when no Journals calendar exists (Journals calendars also listen through their provider).
 */
export function watchJournalRenames(
  plugin: Plugin,
  settings: {
    get(): JournalReferences;
    save(): Promise<void>;
    patch?: (ops: SettingsOperation[]) => Promise<boolean>;
  }
): void {
  const resolution = resolveJournalsBridge(plugin.app);
  if (resolution.state !== 'available') return;
  plugin.register(
    resolution.bridge.subscribe({
      journalRenamed: ({ from, to }) => {
        if (settings.patch) {
          const ops = buildJournalRenameSettingsOps(settings.get(), from, to);
          if (ops.length > 0) {
            void settings.patch(ops);
          }
          return;
        }
        const current = settings.get();
        if (Object.isFrozen(current)) {
          console.warn(
            '[JournalsSourceIdentity] Cannot mutate frozen settings without surgical patch callback.'
          );
          return;
        }
        if (migrateJournalRename(current, from, to)) {
          void settings.save();
        }
      }
    })
  );
}
