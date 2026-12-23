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
import { openDailyNoteForDate, type DateLinkSettings } from './openDailyNote';

jest.mock('obsidian-daily-notes-interface', () => ({
  appHasDailyNotesPluginLoaded: jest.fn(),
  createDailyNote: jest.fn(),
  getAllDailyNotes: jest.fn(),
  getDailyNote: jest.fn(),
  getDailyNoteSettings: jest.fn(),
  DailyNotesFolderMissingError: class DailyNotesFolderMissingError extends Error {}
}));

const settings: DateLinkSettings = { calendarSources: [], dateLinkNoteSource: { kind: 'auto' } };

describe('openDailyNoteForDate confirmation', () => {
  const openFile = jest.fn();
  const app = { workspace: { getLeaf: () => ({ openFile }) } } as never;
  const file = new TFile();

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(appHasDailyNotesPluginLoaded).mockReturnValue(true);
    jest.mocked(getAllDailyNotes).mockReturnValue({});
    jest.mocked(getDailyNote).mockReturnValue(null!);
    jest.mocked(getDailyNoteSettings).mockReturnValue({ format: 'DD.MM.YYYY', folder: 'Journal' });
    jest.mocked(createDailyNote).mockResolvedValue(file);
  });

  it('describes the Daily Notes path from the configured folder and format, then creates once confirmed', async () => {
    const confirm = jest.fn().mockResolvedValue(true);

    await openDailyNoteForDate(app, '2026-12-01', settings, { confirm });

    expect(confirm).toHaveBeenCalledWith(
      { source: 'daily-notes', path: 'Journal/01.12.2026.md' },
      '2026-12-01'
    );
    expect(createDailyNote).toHaveBeenCalledTimes(1);
    expect(openFile).toHaveBeenCalledWith(file);
  });

  it('leaves the vault untouched when declined', async () => {
    await openDailyNoteForDate(app, '2026-12-01', settings, {
      confirm: () => Promise.resolve(false)
    });

    expect(createDailyNote).not.toHaveBeenCalled();
    expect(openFile).not.toHaveBeenCalled();
  });

  it('does not ask when the note already exists', async () => {
    jest.mocked(getDailyNote).mockReturnValue(file);
    const confirm = jest.fn();

    await openDailyNoteForDate(app, '2026-12-01', settings, { confirm });

    expect(confirm).not.toHaveBeenCalled();
    expect(openFile).toHaveBeenCalledWith(file);
  });

  it('reports creation failures to the caller', async () => {
    jest.mocked(createDailyNote).mockRejectedValue(new Error('disk full'));

    await expect(
      openDailyNoteForDate(app, '2026-12-01', settings, { confirm: () => Promise.resolve(true) })
    ).rejects.toThrow('disk full');
  });
});
