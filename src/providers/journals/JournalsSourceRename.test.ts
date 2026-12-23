import type { Plugin } from 'obsidian';
import { parseCalendarInfo, type CalendarInfo } from '../../types/calendar_settings';
import type { DateLinkNoteSource } from '../../types/settings';
import {
  migrateJournalRename,
  watchJournalRenames,
  type JournalReferences
} from './JournalsSourceIdentity';

const source = (id: string, journalId: string, name: string): CalendarInfo =>
  parseCalendarInfo({
    type: 'journals',
    id,
    journalId,
    name,
    heading: 'Calendar',
    color: '#123456'
  });

const settings = (
  calendarSources: CalendarInfo[],
  dateLinkNoteSource: DateLinkNoteSource = { kind: 'auto' }
): JournalReferences => ({ calendarSources, dateLinkNoteSource });

describe('Journals rename migration', () => {
  it('updates every matching persisted journal name while preserving custom calendar names', () => {
    const refs = settings([
      source('journals_1', 'Work', 'Journals: Work'),
      source('journals_2', 'Work', 'Office schedule'),
      source('journals_3', 'Personal', 'Journals: Personal')
    ]);

    expect(migrateJournalRename(refs, 'Work', 'Office')).toBe(true);
    expect(refs.calendarSources).toEqual([
      expect.objectContaining({ journalId: 'Office', name: 'Journals: Office' }),
      expect.objectContaining({ journalId: 'Office', name: 'Office schedule' }),
      expect.objectContaining({ journalId: 'Personal', name: 'Journals: Personal' })
    ]);
  });

  it('moves the "Date links open" journal with the rename, even without a Journals calendar', () => {
    const refs = settings([], { kind: 'journal', journalId: 'Work' });

    expect(migrateJournalRename(refs, 'Work', 'Office')).toBe(true);
    expect(refs.dateLinkNoteSource).toEqual({ kind: 'journal', journalId: 'Office' });
  });

  it('leaves other date-link choices alone', () => {
    const other = settings([], { kind: 'journal', journalId: 'Personal' });
    const auto = settings([], { kind: 'auto' });

    expect(migrateJournalRename(other, 'Work', 'Office')).toBe(false);
    expect(migrateJournalRename(auto, 'Work', 'Office')).toBe(false);
    expect(other.dateLinkNoteSource).toEqual({ kind: 'journal', journalId: 'Personal' });
    expect(auto.dateLinkNoteSource).toEqual({ kind: 'auto' });
  });

  it('is idempotent after the rename has been applied', () => {
    const refs = settings([source('journals_1', 'Office', 'Journals: Office')], {
      kind: 'journal',
      journalId: 'Office'
    });
    expect(migrateJournalRename(refs, 'Work', 'Office')).toBe(false);
    expect(refs.calendarSources[0]).toEqual(
      expect.objectContaining({ journalId: 'Office', name: 'Journals: Office' })
    );
  });

  it('listens for renames for the whole plugin and stops when the plugin unloads', () => {
    let onRenamed: ((event: { from: string; to: string }) => void) | undefined;
    const dispose = jest.fn();
    const api = {
      apiVersion: 1,
      listJournals: jest.fn(),
      notesFor: jest.fn(),
      journalOf: jest.fn(),
      ensureNote: jest.fn(),
      on: jest.fn((event: string, handler: (event: { from: string; to: string }) => void) => {
        if (event === 'journalRenamed') onRenamed = handler;
        return dispose;
      })
    };
    const unloadCallbacks: (() => void)[] = [];
    const plugin = {
      app: { plugins: { plugins: { journals: { api } } } },
      register: (callback: () => void) => unloadCallbacks.push(callback)
    } as unknown as Plugin;
    const refs = settings([], { kind: 'journal', journalId: 'Work' });
    const save = jest.fn().mockResolvedValue(undefined);

    watchJournalRenames(plugin, { get: () => refs, save });
    onRenamed?.({ from: 'Work', to: 'Office' });
    onRenamed?.({ from: 'Work', to: 'Office' });

    expect(refs.dateLinkNoteSource).toEqual({ kind: 'journal', journalId: 'Office' });
    expect(save).toHaveBeenCalledTimes(1);
    unloadCallbacks.forEach(callback => callback());
    expect(dispose).toHaveBeenCalledTimes(1);
  });
});
