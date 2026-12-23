/**
 * @jest-environment jsdom
 */
import { TFile } from 'obsidian';
import {
  appHasDailyNotesPluginLoaded,
  createDailyNote,
  DailyNotesFolderMissingError,
  getAllDailyNotes,
  getDailyNote,
  getDailyNoteSettings
} from 'obsidian-daily-notes-interface';
import type { DateLinkNoteSource } from '../../types/settings';
import { DailyNoteSourceError } from '../../providers/dailynote/DailyNoteSourceError';
import { getDailyNoteForDate, openDailyNoteForDate, type DateLinkSettings } from './openDailyNote';

jest.mock('obsidian', () => {
  const obsidianMock: typeof import('obsidian') = jest.requireActual('../../../__mocks__/obsidian');
  return {
    ...obsidianMock,
    moment: (day: string) => ({ format: () => day })
  };
});

jest.mock('obsidian-daily-notes-interface', () => ({
  appHasDailyNotesPluginLoaded: jest.fn(),
  createDailyNote: jest.fn(),
  getAllDailyNotes: jest.fn(),
  getDailyNote: jest.fn(),
  getDailyNoteSettings: jest.fn(),
  DailyNotesFolderMissingError: class DailyNotesFolderMissingError extends Error {}
}));

const hasDailyNotes = jest.mocked(appHasDailyNotesPluginLoaded);
const createDailyNoteMock = jest.mocked(createDailyNote);
const getAllDailyNotesMock = jest.mocked(getAllDailyNotes);
const getDailyNoteMock = jest.mocked(getDailyNote);
const getDailyNoteSettingsMock = jest.mocked(getDailyNoteSettings);

const settings = (dateLinkNoteSource: DateLinkNoteSource = { kind: 'auto' }): DateLinkSettings => ({
  calendarSources: [],
  dateLinkNoteSource
});

/** Resolves to the thrown error so its code, source and message can be checked. */
const caught = (promise: Promise<unknown>): Promise<DailyNoteSourceError> =>
  promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: DailyNoteSourceError) => error
  );

beforeEach(() => {
  jest.clearAllMocks();
  hasDailyNotes.mockReturnValue(true);
  getAllDailyNotesMock.mockReturnValue({});
  getDailyNoteSettingsMock.mockReturnValue({ format: 'YYYY-MM-DD', folder: 'Daily' });
});

describe('openDailyNoteForDate', () => {
  const openFile = jest.fn();
  const app = {
    workspace: {
      getLeaf: jest.fn().mockReturnValue({ openFile })
    }
  };

  it('opens an existing daily note', async () => {
    const file = new TFile();
    getDailyNoteMock.mockReturnValue(file);

    await openDailyNoteForDate(app as never, '2026-03-21', settings());

    expect(createDailyNoteMock).not.toHaveBeenCalled();
    expect(openFile).toHaveBeenCalledWith(file);
  });

  it('creates and opens a missing daily note', async () => {
    const file = new TFile();
    getDailyNoteMock.mockImplementation(() => null!);
    createDailyNoteMock.mockResolvedValue(file);

    await openDailyNoteForDate(app as never, '2026-03-21', settings());

    expect(createDailyNoteMock).toHaveBeenCalled();
    expect(openFile).toHaveBeenCalledWith(file);
  });

  it('looks the note up once before creating it, not again inside creation', async () => {
    getDailyNoteMock.mockImplementation(() => null!);
    createDailyNoteMock.mockResolvedValue(new TFile());

    await openDailyNoteForDate(app as never, '2026-03-21', settings());

    expect(getAllDailyNotesMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the current tab by default', undefined, false],
    ['a new tab when asked', 'tab' as const, 'tab']
  ])('opens the note in %s', async (_name, paneType, expected) => {
    getDailyNoteMock.mockReturnValue(new TFile());

    await openDailyNoteForDate(app as never, '2026-03-21', settings(), { paneType });

    expect(app.workspace.getLeaf).toHaveBeenLastCalledWith(expected);
  });

  it('treats a missing Daily Notes folder as "no notes yet" and creates the note', async () => {
    const file = new TFile();
    getAllDailyNotesMock.mockImplementation(() => {
      throw new DailyNotesFolderMissingError('Failed to find daily notes folder');
    });
    createDailyNoteMock.mockResolvedValue(file);

    await openDailyNoteForDate(app as never, '2026-03-21', settings());

    expect(openFile).toHaveBeenCalledWith(file);
  });

  it('names Daily Notes and the expected path when creation fails', async () => {
    getDailyNoteMock.mockImplementation(() => null!);
    createDailyNoteMock.mockResolvedValue(undefined);

    const error = await caught(openDailyNoteForDate(app as never, '2026-03-21', settings()));

    expect(error.code).toBe('dailyNotesCreateFailed');
    expect(error.source).toBe('daily-notes');
    expect(error.message).toMatch(/^Daily Notes: .*Daily\/2026-03-21\.md/);
    expect(openFile).not.toHaveBeenCalled();
  });

  it('explains that the Daily Notes settings could not be read', async () => {
    getDailyNoteSettingsMock.mockReturnValue(undefined as never);

    const error = await caught(openDailyNoteForDate(app as never, '2026-03-21', settings()));

    expect(error.code).toBe('dailyNotesSettingsUnavailable');
    expect(error.message).toMatch(/^Daily Notes: /);
    expect(createDailyNoteMock).not.toHaveBeenCalled();
  });

  it('reports that no note source is available instead of doing nothing', async () => {
    hasDailyNotes.mockReturnValue(false);

    const error = await caught(openDailyNoteForDate(app as never, '2026-03-21', settings()));

    expect(error.code).toBe('noSourceAvailable');
    expect(error.message).toMatch(/^Date links: /);
    expect(openFile).not.toHaveBeenCalled();
  });

  it('names Daily Notes when it is chosen explicitly but not enabled', async () => {
    hasDailyNotes.mockReturnValue(false);

    const error = await caught(
      openDailyNoteForDate(app as never, '2026-03-21', settings({ kind: 'daily-notes' }))
    );

    expect(error.code).toBe('dailyNotesUnavailable');
    expect(error.message).toMatch(/^Daily Notes: /);
  });
});

describe('getDailyNoteForDate', () => {
  it('returns an existing note without creating one', async () => {
    const file = new TFile();
    getDailyNoteMock.mockReturnValue(file);

    await expect(getDailyNoteForDate({} as never, '2026-03-21', settings())).resolves.toBe(file);
    expect(createDailyNoteMock).not.toHaveBeenCalled();
  });

  it('returns null when the note does not exist', async () => {
    getDailyNoteMock.mockImplementation(() => null!);

    await expect(getDailyNoteForDate({} as never, '2026-03-21', settings())).resolves.toBeNull();
    expect(createDailyNoteMock).not.toHaveBeenCalled();
  });

  it('rejects with a named error when no source is available, without touching the vault', async () => {
    hasDailyNotes.mockReturnValue(false);

    const error = await caught(getDailyNoteForDate({} as never, '2026-03-21', settings()));

    expect(error.code).toBe('noSourceAvailable');
    expect(getAllDailyNotesMock).not.toHaveBeenCalled();
  });
});
