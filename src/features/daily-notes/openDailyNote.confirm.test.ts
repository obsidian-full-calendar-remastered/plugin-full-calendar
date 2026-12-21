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

const mockDailyNoteFileName = '2026-12-01';

// Obsidian augments HTMLElement with addClass/createEl/empty; jsdom does not.
const htmlProto = HTMLElement.prototype as unknown as Record<string, unknown>;
if (!htmlProto.addClass) {
  htmlProto.addClass = function (this: HTMLElement, cls: string) {
    this.classList.add(cls);
  };
}
if (!htmlProto.empty) {
  htmlProto.empty = function (this: HTMLElement) {
    this.innerHTML = '';
  };
}
if (!htmlProto.createEl) {
  htmlProto.createEl = function (
    this: HTMLElement,
    tag: string,
    options?: { text?: string; cls?: string }
  ) {
    const el = document.createElement(tag);
    if (options?.text) el.textContent = options.text;
    if (options?.cls) el.className = options.cls;
    this.appendChild(el);
    return el;
  };
}

jest.mock('obsidian', () => {
  const actual: typeof import('obsidian') = jest.requireActual('../../../__mocks__/obsidian');

  class MockButton {
    btnEl: HTMLButtonElement;
    constructor(containerEl: HTMLElement) {
      this.btnEl = document.createElement('button');
      containerEl.appendChild(this.btnEl);
    }
    setButtonText(text: string): this {
      this.btnEl.textContent = text;
      return this;
    }
    setCta(): this {
      this.btnEl.classList.add('mod-cta');
      return this;
    }
    onClick(callback: () => void): this {
      this.btnEl.onclick = callback;
      return this;
    }
  }

  class MockSetting {
    constructor(private readonly containerEl: HTMLElement) {}
    addButton(callback: (btn: MockButton) => void): this {
      const btn = new MockButton(this.containerEl);
      callback(btn);
      return this;
    }
  }

  class MockModal {
    app: unknown;
    contentEl: HTMLElement;
    modalEl: HTMLElement;
    constructor(app: unknown) {
      this.app = app;
      this.contentEl = document.createElement('div');
      this.modalEl = document.createElement('div');
    }
    open(): void {
      document.body.appendChild(this.contentEl);
      (this as unknown as { onOpen: () => void }).onOpen();
    }
    close(): void {
      (this as unknown as { onClose: () => void }).onClose();
    }
  }

  return {
    ...actual,
    Modal: MockModal,
    Setting: MockSetting,
    moment: (date: Date) => ({
      toDate: () => date,
      format: () => '2026-12-01'
    })
  };
});

jest.mock('obsidian-daily-notes-interface', () => ({
  appHasDailyNotesPluginLoaded: jest.fn(),
  createDailyNote: jest.fn(),
  getAllDailyNotes: jest.fn(),
  getDailyNote: jest.fn(),
  getDailyNoteSettings: jest.fn()
}));

const hasDailyNotes = appHasDailyNotesPluginLoaded as jest.MockedFunction<
  typeof appHasDailyNotesPluginLoaded
>;
const createDailyNoteMock = createDailyNote as jest.MockedFunction<typeof createDailyNote>;
const getAllDailyNotesMock = getAllDailyNotes as jest.MockedFunction<typeof getAllDailyNotes>;
const getDailyNoteMock = getDailyNote as jest.MockedFunction<typeof getDailyNote>;
const getDailyNoteSettingsMock = getDailyNoteSettings as jest.MockedFunction<
  typeof getDailyNoteSettings
>;

function makeDailyNoteFile(): TFile {
  const file = new TFile();
  file.name = `${mockDailyNoteFileName}.md`;
  return file;
}

function getButton(label: string): HTMLButtonElement {
  const button = Array.from(document.body.querySelectorAll('button')).find(
    btn => btn.textContent === label
  );
  if (!button) {
    throw new Error(`Button not found: ${label}`);
  }
  return button;
}

describe('openDailyNoteForDate confirmation', () => {
  const openFile = jest.fn();
  const app = {
    workspace: {
      getLeaf: jest.fn().mockReturnValue({ openFile })
    }
  };

  beforeEach(() => {
    jest.clearAllMocks();
    document.body.innerHTML = '';
    hasDailyNotes.mockReturnValue(true);
    getAllDailyNotesMock.mockReturnValue({});
    getDailyNoteSettingsMock.mockReturnValue({
      format: 'YYYY-MM-DD',
      folder: '01 Daily Notes',
      template: '00 Templates/Daily Template.md'
    });
  });

  it('asks for confirmation before creating a missing daily note', async () => {
    getDailyNoteMock.mockReturnValue(null!);

    await openDailyNoteForDate(app as never, new Date(2026, 11, 1), {
      confirmBeforeCreate: true
    });

    expect(document.body.querySelector('h2')?.textContent).toBe('New Daily Note');
    expect(document.body.querySelector('p')?.textContent).toBe(
      `File ${mockDailyNoteFileName} does not exist. Would you like to create it?`
    );
    expect(getButton('Create').classList.contains('mod-cta')).toBe(true);
    expect(getButton('Never mind')).toBeTruthy();
    expect(createDailyNoteMock).not.toHaveBeenCalled();
    expect(openFile).not.toHaveBeenCalled();
  });

  it('creates and opens the daily note after the user confirms', async () => {
    const file = makeDailyNoteFile();
    getDailyNoteMock.mockReturnValue(null!);
    createDailyNoteMock.mockResolvedValue(file);

    await openDailyNoteForDate(app as never, new Date(2026, 11, 1), {
      confirmBeforeCreate: true
    });
    getButton('Create').click();

    expect(createDailyNoteMock).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(openFile).toHaveBeenCalledWith(file);
  });

  it('does not create anything when the user dismisses the dialog', async () => {
    getDailyNoteMock.mockReturnValue(null!);

    await openDailyNoteForDate(app as never, new Date(2026, 11, 1), {
      confirmBeforeCreate: true
    });
    getButton('Never mind').click();

    expect(createDailyNoteMock).not.toHaveBeenCalled();
    expect(openFile).not.toHaveBeenCalled();
  });

  it('creates the daily note directly when confirmation is disabled', async () => {
    const file = makeDailyNoteFile();
    getDailyNoteMock.mockReturnValue(null!);
    createDailyNoteMock.mockResolvedValue(file);

    await openDailyNoteForDate(app as never, new Date(2026, 11, 1), {
      confirmBeforeCreate: false
    });

    expect(document.body.querySelector('h2')).toBeNull();
    expect(createDailyNoteMock).toHaveBeenCalledTimes(1);
    expect(openFile).toHaveBeenCalledWith(file);
  });

  it('opens an existing daily note without asking for confirmation', async () => {
    const file = makeDailyNoteFile();
    getDailyNoteMock.mockReturnValue(file);

    await openDailyNoteForDate(app as never, new Date(2026, 11, 1), {
      confirmBeforeCreate: true
    });

    expect(document.body.querySelector('h2')).toBeNull();
    expect(createDailyNoteMock).not.toHaveBeenCalled();
    expect(openFile).toHaveBeenCalledWith(file);
  });
});
