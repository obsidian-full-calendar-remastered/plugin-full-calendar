/**
 * @jest-environment jsdom
 */
import { TFile } from 'obsidian';
import {
  appHasDailyNotesPluginLoaded,
  createDailyNote,
  getAllDailyNotes,
  getDailyNote,
  getDailyNoteSettings
} from 'obsidian-daily-notes-interface';
import type { CalendarInfo } from '../../types';
import type { DateLinkNoteSource } from '../../types/settings';
import type { DailyNoteSourceError } from '../../providers/dailynote/DailyNoteSourceError';
import { getDailyNoteForDate, openDailyNoteForDate, type DateLinkSettings } from './openDailyNote';

jest.mock('obsidian-daily-notes-interface', () => ({
  appHasDailyNotesPluginLoaded: jest.fn(),
  createDailyNote: jest.fn(),
  getAllDailyNotes: jest.fn(),
  getDailyNote: jest.fn(),
  getDailyNoteSettings: jest.fn(),
  DailyNotesFolderMissingError: class DailyNotesFolderMissingError extends Error {}
}));

const linkSettings = (
  calendarSources: CalendarInfo[],
  dateLinkNoteSource: DateLinkNoteSource = { kind: 'auto' }
): DateLinkSettings => ({ calendarSources, dateLinkNoteSource });

const DAY = '2026-12-01';
const makeFile = (path: string): TFile =>
  Object.defineProperty(new TFile(), 'path', { value: path });
const journal = (journalId: string, id = journalId) =>
  ({ type: 'journals', id, heading: 'Agenda', color: '#fff', journalId }) as CalendarInfo;
const legacyJournal = {
  ...journal('Work'),
  type: 'dailynote',
  provider: 'journals'
} as CalendarInfo;
const dailyNote = {
  type: 'dailynote',
  id: 'dailynote_1',
  heading: 'Agenda',
  color: '#fff'
} as CalendarInfo;

describe('date links with Journals calendars', () => {
  const openFile = jest.fn<void, [TFile]>();
  const files = new Map<string, TFile>();
  const coreNote = makeFile('Daily/2026-12-01.md');

  /** Minimal Journals 2.x runtime: opening an entry creates its file. */
  const makeJournal = (name: string) => {
    const entry: { date: string; journal: string; path?: string } = { date: DAY, journal: name };
    const pathOf = () => `Journal/${name}/${DAY}.md`;
    return {
      name,
      type: 'day',
      get: () => entry,
      getNotePath: pathOf,
      open: jest.fn(() => {
        const file = makeFile(pathOf());
        files.set(file.path, file);
        entry.path = file.path;
        return Promise.resolve();
      })
    };
  };
  const makeApp = () => {
    const journals = [makeJournal('Work'), makeJournal('Music')];
    const plugin = {
      journals,
      getJournal: (name: string) => journals.find(item => item.name === name),
      index: { getAllPaths: () => [], getForPath: () => null }
    };
    return {
      vault: { getFileByPath: (path: string) => files.get(path) ?? null },
      plugins: { getPlugin: (id: string) => (id === 'journals' ? plugin : null) },
      workspace: { getLeaf: () => ({ openFile }) }
    } as never;
  };
  const openedPath = () => openFile.mock.calls[0][0].path;

  beforeEach(() => {
    jest.clearAllMocks();
    files.clear();
    jest.mocked(appHasDailyNotesPluginLoaded).mockReturnValue(true);
    jest.mocked(getAllDailyNotes).mockReturnValue({});
    jest.mocked(getDailyNote).mockReturnValue(coreNote);
    jest.mocked(getDailyNoteSettings).mockReturnValue({ format: 'YYYY-MM-DD', folder: 'Daily' });
  });

  it.each([
    ['a Journals calendar', [journal('Work')]],
    ['a legacy Journals calendar', [legacyJournal]],
    ['two calendars on the same journal', [journal('Work', 'a'), journal('Work', 'b')]]
  ])('creates and opens the entry of the only journal with %s', async (_name, sources) => {
    const confirm = jest.fn().mockResolvedValue(true);

    await openDailyNoteForDate(makeApp(), DAY, linkSettings(sources), { confirm });

    expect(confirm).toHaveBeenCalledWith({ source: 'journals', journal: 'Work' }, DAY);
    expect(openedPath()).toBe('Journal/Work/2026-12-01.md');
    expect(createDailyNote).not.toHaveBeenCalled();
  });

  it('works without the core Daily Notes plugin', async () => {
    jest.mocked(appHasDailyNotesPluginLoaded).mockReturnValue(false);

    await openDailyNoteForDate(makeApp(), DAY, linkSettings([journal('Work')]));

    expect(openedPath()).toBe('Journal/Work/2026-12-01.md');
  });

  it.each([
    ['several journals are configured', [journal('Work'), journal('Music')]],
    ['a Daily Note calendar is configured', [journal('Work'), dailyNote]]
  ])('keeps using Daily Notes when %s', async (_name, sources) => {
    await openDailyNoteForDate(makeApp(), DAY, linkSettings(sources));

    expect(openedPath()).toBe('Daily/2026-12-01.md');
  });

  it('never creates an entry while resolving a hover preview', async () => {
    await expect(
      getDailyNoteForDate(makeApp(), DAY, linkSettings([journal('Work')]))
    ).resolves.toBeNull();

    expect(files.size).toBe(0);
  });

  it('uses the chosen journal even when the automatic rule would pick Daily Notes', async () => {
    await openDailyNoteForDate(
      makeApp(),
      DAY,
      linkSettings([journal('Work'), dailyNote], { kind: 'journal', journalId: 'Music' })
    );

    expect(openedPath()).toBe('Journal/Music/2026-12-01.md');
  });

  it('uses Daily Notes when chosen, even with a single journal configured', async () => {
    await openDailyNoteForDate(
      makeApp(),
      DAY,
      linkSettings([journal('Work')], { kind: 'daily-notes' })
    );

    expect(openedPath()).toBe('Daily/2026-12-01.md');
  });

  it('names Journals when the chosen journal no longer exists', async () => {
    const error = await openDailyNoteForDate(
      makeApp(),
      DAY,
      linkSettings([], { kind: 'journal', journalId: 'Gone' })
    ).catch((caught: DailyNoteSourceError) => caught);

    expect(error).toMatchObject({ code: 'journalUnavailable', source: 'journals' });
    expect((error as DailyNoteSourceError).message).toMatch(/^Journals: .*"Gone"/);
  });

  it('names Journals when the Journals plugin is not installed', async () => {
    const app = {
      vault: { getFileByPath: () => null },
      plugins: { getPlugin: () => null },
      workspace: { getLeaf: () => ({ openFile }) }
    } as never;

    const error = await openDailyNoteForDate(
      app,
      DAY,
      linkSettings([], { kind: 'journal', journalId: 'Work' })
    ).catch((caught: DailyNoteSourceError) => caught);

    expect(error).toMatchObject({ code: 'journalsMissing', source: 'journals' });
    expect((error as DailyNoteSourceError).message).toMatch(/^Journals: /);
  });
});
