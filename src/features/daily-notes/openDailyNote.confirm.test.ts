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
import { openDailyNoteForDate } from './openDailyNote';

jest.mock('obsidian-daily-notes-interface', () => ({
  appHasDailyNotesPluginLoaded: jest.fn(),
  createDailyNote: jest.fn(),
  getAllDailyNotes: jest.fn(),
  getDailyNote: jest.fn(),
  getDailyNoteSettings: jest.fn()
}));

describe('openDailyNoteForDate confirmation', () => {
  const openFile = jest.fn();
  const app = { workspace: { getLeaf: () => ({ openFile }) } } as never;
  const file = new TFile();

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(appHasDailyNotesPluginLoaded).mockReturnValue(true);
    jest.mocked(getAllDailyNotes).mockReturnValue({});
    jest.mocked(getDailyNote).mockReturnValue(null!);
    jest.mocked(getDailyNoteSettings).mockReturnValue({ format: 'DD.MM.YYYY' });
    jest.mocked(createDailyNote).mockResolvedValue(file);
  });

  it('names the file using the configured format, then creates and opens it once confirmed', async () => {
    const confirm = jest.fn().mockResolvedValue(true);

    await openDailyNoteForDate(app, '2026-12-01', [], { confirm });

    expect(confirm).toHaveBeenCalledWith('01.12.2026');
    expect(createDailyNote).toHaveBeenCalledTimes(1);
    expect(openFile).toHaveBeenCalledWith(file);
  });

  it('leaves the vault untouched when declined', async () => {
    await openDailyNoteForDate(app, '2026-12-01', [], { confirm: () => Promise.resolve(false) });

    expect(createDailyNote).not.toHaveBeenCalled();
    expect(openFile).not.toHaveBeenCalled();
  });

  it('does not ask when the note already exists', async () => {
    jest.mocked(getDailyNote).mockReturnValue(file);
    const confirm = jest.fn();

    await openDailyNoteForDate(app, '2026-12-01', [], { confirm });

    expect(confirm).not.toHaveBeenCalled();
    expect(openFile).toHaveBeenCalledWith(file);
  });

  it('reports creation failures to the caller', async () => {
    jest.mocked(createDailyNote).mockRejectedValue(new Error('disk full'));

    await expect(
      openDailyNoteForDate(app, '2026-12-01', [], { confirm: () => Promise.resolve(true) })
    ).rejects.toThrow('disk full');
  });
});
