/**
 * @file LinkedNoteIndex.lateDirectory.test.ts
 * @brief The index must keep tracking linked notes when the plugin starts before a linked-notes
 * directory is configured (first session after installation).
 */

import { LinkedNoteIndex } from './LinkedNoteIndex';
import { PluginState } from '../../core/PluginState';
import { App, TFile, EventRef } from 'obsidian';

jest.mock(
  'obsidian',
  () => {
    class TAbstractFile {
      path: string = '';
      name: string = '';
    }
    class TFile extends TAbstractFile {}
    return {
      TFile,
      TAbstractFile
    };
  },
  { virtual: true }
);

describe('LinkedNoteIndex with the directory configured after initialize()', () => {
  const calendarId = 'cal-123';
  let settings: { linkedNotesDirectory: string; linkedNoteTemplate: string };
  let registeredEvents: Record<string, ((...args: unknown[]) => void)[]>;
  let getFileCache: jest.Mock;
  let app: App;

  const register = (name: string, callback: (...args: unknown[]) => void): EventRef => {
    (registeredEvents[name] ||= []).push(callback);
    return {};
  };

  const createFile = (path: string): TFile => {
    const file = new TFile();
    file.path = path;
    file.name = path.split('/').pop() || '';
    return file;
  };

  beforeEach(() => {
    registeredEvents = {};
    settings = { linkedNotesDirectory: '', linkedNoteTemplate: '' };
    getFileCache = jest.fn();
    app = {
      metadataCache: { getFileCache, on: jest.fn(register), offref: jest.fn() },
      vault: {
        getMarkdownFiles: jest.fn().mockReturnValue([]),
        on: jest.fn(register),
        offref: jest.fn()
      },
      workspace: { onLayoutReady: jest.fn((callback: () => void) => callback()) }
    } as unknown as App;

    PluginState.getSettings = jest.fn().mockImplementation(() => settings);
    PluginState.getProviderRegistry = jest.fn().mockReturnValue({ reloadProviderNow: jest.fn() });
  });

  it('indexes a note created after the directory is chosen', () => {
    const index = new LinkedNoteIndex(app, calendarId);
    index.initialize();

    settings.linkedNotesDirectory = 'events';
    const file = createFile('events/Test A.md');
    getFileCache.mockReturnValue({
      frontmatter: { 'fc-calendar-id': calendarId, 'fc-event-uid': 'uid-1' }
    });
    (registeredEvents['changed'] || []).forEach(callback => callback(file));

    expect(index.resolveLinkedFile({ uid: 'uid-1' } as never)).toBe(file);
  });
});
