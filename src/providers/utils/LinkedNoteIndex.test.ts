/**
 * @file LinkedNoteIndex.test.ts
 * @brief Tests for the reactive LinkedNoteIndex.
 */

import { LinkedNoteIndex } from './LinkedNoteIndex';
import { PluginState } from '../../core/PluginState';
import { App, TFile, EventRef } from 'obsidian';
import { OFCEvent } from '../../types';

// Mock Obsidian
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

describe('LinkedNoteIndex', () => {
  let mockApp: App;
  let mockMetadataCache: {
    getFileCache: jest.Mock;
    on: jest.Mock;
    offref: jest.Mock;
  };
  let mockWaitForMetadata: jest.Mock;
  let mockVault: {
    getMarkdownFiles: jest.Mock;
    on: jest.Mock;
    offref: jest.Mock;
  };
  let mockWorkspace: {
    onLayoutReady: jest.Mock;
  };
  let mockRegistry: {
    reloadProviderNow: jest.Mock;
  };
  const calendarId = 'cal-123';

  // Keep track of registered callbacks
  let registeredEvents: Record<string, ((...args: unknown[]) => void)[]> = {};

  const triggerEvent = (name: string, ...args: unknown[]): void => {
    const callbacks = registeredEvents[name] || [];
    for (const callback of callbacks) {
      switch (name) {
        case 'resolved':
          callback();
          break;
        default:
          callback(...args);
          break;
      }
    }
  };

  beforeEach(() => {
    registeredEvents = {};
    mockWaitForMetadata = jest.fn().mockResolvedValue({ frontmatter: {} });

    mockMetadataCache = {
      getFileCache: jest.fn(),
      on: jest.fn().mockImplementation((name: string, callback: (...args: unknown[]) => void) => {
        if (!registeredEvents[name]) registeredEvents[name] = [];
        registeredEvents[name].push(callback);
        return { name } as EventRef;
      }),
      offref: jest.fn()
    };

    mockVault = {
      getMarkdownFiles: jest.fn().mockReturnValue([]),
      on: jest.fn().mockImplementation((name: string, callback: (...args: unknown[]) => void) => {
        if (!registeredEvents[name]) registeredEvents[name] = [];
        registeredEvents[name].push(callback);
        return { name } as EventRef;
      }),
      offref: jest.fn()
    };

    mockWorkspace = {
      onLayoutReady: jest.fn().mockImplementation((callback: () => void) => {
        callback();
      })
    };

    mockApp = {
      metadataCache: mockMetadataCache,
      vault: mockVault,
      workspace: mockWorkspace,
      waitForMetadata: mockWaitForMetadata
    } as unknown as App;

    mockRegistry = {
      reloadProviderNow: jest.fn()
    };

    // Mock PluginState
    PluginState.getSettings = jest.fn().mockReturnValue({
      linkedNotesDirectory: 'events',
      linkedNoteTemplate: ''
    });
    PluginState.getProviderRegistry = jest.fn().mockReturnValue(mockRegistry);
  });

  const createMockFile = (path: string): TFile => {
    const file = new TFile();
    file.path = path;
    file.name = path.split('/').pop() || '';
    return file;
  };

  it('should initialize and map matching files in the configured directory', () => {
    const file1 = createMockFile('events/note1.md');
    const file2 = createMockFile('events/note2.md');
    const fileOutside = createMockFile('other/note3.md');

    mockVault.getMarkdownFiles.mockReturnValue([file1, file2, fileOutside]);

    mockMetadataCache.getFileCache.mockImplementation((file: TFile) => {
      if (file.path === 'events/note1.md') {
        return {
          frontmatter: {
            'fc-calendar-id': calendarId,
            'fc-event-uid': 'uid-1'
          }
        };
      }
      if (file.path === 'events/note2.md') {
        return {
          frontmatter: {
            'fc-calendar-id': 'different-cal',
            'fc-event-uid': 'uid-2'
          }
        };
      }
      return null;
    });

    const index = new LinkedNoteIndex(mockApp, calendarId);
    index.initialize();

    expect(index.getFileForEvent('uid-1')).toBe(file1);
    expect(index.getFileForEvent('uid-2')).toBeNull(); // Different calendar ID
  });

  it('recovers links after startup when frontmatter becomes available asynchronously', async () => {
    const file = createMockFile('events/startup-note.md');

    mockWorkspace.onLayoutReady.mockImplementation(() => undefined);

    mockVault.getMarkdownFiles.mockReturnValue([file]);
    mockMetadataCache.getFileCache.mockReturnValueOnce(null).mockReturnValue({
      frontmatter: {
        'fc-calendar-id': calendarId,
        'fc-event-uid': 'uid-startup'
      }
    });

    const index = new LinkedNoteIndex(mockApp, calendarId);
    index.initialize();

    await Promise.resolve();
    await Promise.resolve();

    expect(mockWaitForMetadata).toHaveBeenCalledWith(file);
    expect(index.getFileForEvent('uid-startup')).toBe(file);
    expect(mockRegistry.reloadProviderNow).toHaveBeenCalledWith(calendarId);
  });

  it('rescans on layout ready when the initial vault scan is empty during startup', () => {
    const file = createMockFile('events/layout-ready-note.md');

    mockVault.getMarkdownFiles.mockReturnValueOnce([]).mockReturnValue([file]);

    mockMetadataCache.getFileCache.mockReturnValue({
      frontmatter: {
        'fc-calendar-id': calendarId,
        'fc-event-uid': 'uid-layout-ready'
      }
    });

    const index = new LinkedNoteIndex(mockApp, calendarId);
    index.initialize();

    expect(mockWorkspace.onLayoutReady).toHaveBeenCalled();
    expect(index.getFileForEvent('uid-layout-ready')).toBe(file);
  });

  it('rescans on metadata resolved when startup scans still miss linked-note files', () => {
    const file = createMockFile('events/resolved-note.md');

    mockWorkspace.onLayoutReady.mockImplementation(() => undefined);
    mockWaitForMetadata.mockImplementation(() => new Promise(() => undefined));
    mockVault.getMarkdownFiles.mockReturnValueOnce([]).mockReturnValue([file]);

    mockMetadataCache.getFileCache.mockReturnValue({
      frontmatter: {
        'fc-calendar-id': calendarId,
        'fc-event-uid': 'uid-resolved'
      }
    });

    const index = new LinkedNoteIndex(mockApp, calendarId);
    index.initialize();

    expect(index.getFileForEvent('uid-resolved')).toBeNull();

    triggerEvent('resolved');

    expect(index.getFileForEvent('uid-resolved')).toBe(file);
  });

  it('waits for startup hydration before resolving a linked note file', async () => {
    const file = createMockFile('events/async-resolved-note.md');
    let metadataReady = false;

    mockWorkspace.onLayoutReady.mockImplementation(() => undefined);
    mockWaitForMetadata.mockImplementation(() => new Promise(() => undefined));
    mockVault.getMarkdownFiles.mockReturnValue([file]);

    mockMetadataCache.getFileCache.mockImplementation(() => {
      if (!metadataReady) {
        return null;
      }
      return {
        frontmatter: {
          'fc-calendar-id': calendarId,
          'fc-event-uid': 'uid-async-resolved'
        }
      };
    });

    const index = new LinkedNoteIndex(mockApp, calendarId);
    index.initialize();

    let resolved = false;
    const filePromise = index.getFileForEventAfterHydration('uid-async-resolved').then(result => {
      resolved = true;
      return result;
    });
    await Promise.resolve();

    expect(resolved).toBe(false);

    metadataReady = true;
    triggerEvent('resolved');

    await expect(filePromise).resolves.toBe(file);
    expect(resolved).toBe(true);
  });

  it('does not treat the index as hydrated while any linked-note files are unresolved', async () => {
    const indexedFile = createMockFile('events/indexed-note.md');
    const delayedFile = createMockFile('events/delayed-note.md');
    let delayedMetadataReady = false;

    mockWorkspace.onLayoutReady.mockImplementation(() => undefined);
    mockWaitForMetadata.mockImplementation(() => new Promise(() => undefined));
    mockVault.getMarkdownFiles.mockReturnValue([indexedFile, delayedFile]);
    mockMetadataCache.getFileCache.mockImplementation((file: TFile) => {
      if (file.path === indexedFile.path) {
        return {
          frontmatter: {
            'fc-calendar-id': calendarId,
            'fc-event-uid': 'uid-indexed'
          }
        };
      }
      if (file.path === delayedFile.path && delayedMetadataReady) {
        return {
          frontmatter: {
            'fc-calendar-id': calendarId,
            'fc-event-uid': 'uid-delayed'
          }
        };
      }
      return null;
    });

    const index = new LinkedNoteIndex(mockApp, calendarId);
    index.initialize();

    let resolved = false;
    const filePromise = index.getFileForEventAfterHydration('uid-delayed').then(result => {
      resolved = true;
      return result;
    });
    await Promise.resolve();

    expect(index.getFileForEvent('uid-indexed')).toBe(indexedFile);
    expect(resolved).toBe(false);

    delayedMetadataReady = true;
    triggerEvent('resolved');

    await expect(filePromise).resolves.toBe(delayedFile);
    expect(resolved).toBe(true);
  });

  it('indexes linked-note files created in the watched directory', () => {
    const index = new LinkedNoteIndex(mockApp, calendarId);
    index.initialize();

    const file = createMockFile('events/created-note.md');
    mockMetadataCache.getFileCache.mockReturnValue({
      frontmatter: {
        'fc-calendar-id': calendarId,
        'fc-event-uid': 'uid-created'
      }
    });

    triggerEvent('create', file);

    expect(index.getFileForEvent('uid-created')).toBe(file);
    expect(mockRegistry.reloadProviderNow).toHaveBeenCalledWith(calendarId);
  });

  it('should trigger reload on changed metadata when a new linked note is added reactively', () => {
    const index = new LinkedNoteIndex(mockApp, calendarId);
    index.initialize();

    const file = createMockFile('events/new-note.md');
    mockMetadataCache.getFileCache.mockReturnValue({
      frontmatter: {
        'fc-calendar-id': calendarId,
        'fc-event-uid': 'uid-reactive'
      }
    });

    // Trigger metadata changed event
    const changedCallbacks = registeredEvents['changed'] || [];
    expect(changedCallbacks.length).toBeGreaterThan(0);

    // Call changed listener
    changedCallbacks[0](file);

    expect(index.getFileForEvent('uid-reactive')).toBe(file);
    expect(mockRegistry.reloadProviderNow).toHaveBeenCalledWith(calendarId);
  });

  it('should remove key mapping and trigger reload when file is deleted reactively', () => {
    const file1 = createMockFile('events/note1.md');
    mockVault.getMarkdownFiles.mockReturnValue([file1]);
    mockMetadataCache.getFileCache.mockReturnValue({
      frontmatter: {
        'fc-calendar-id': calendarId,
        'fc-event-uid': 'uid-1'
      }
    });

    const index = new LinkedNoteIndex(mockApp, calendarId);
    index.initialize();

    expect(index.getFileForEvent('uid-1')).toBe(file1);

    // Trigger delete event
    const deleteCallbacks = registeredEvents['delete'] || [];
    expect(deleteCallbacks.length).toBeGreaterThan(0);
    deleteCallbacks[0](file1);

    expect(index.getFileForEvent('uid-1')).toBeNull();
    expect(mockRegistry.reloadProviderNow).toHaveBeenCalledWith(calendarId);
  });

  it('should support compound key mapping for recurring event instances', () => {
    const fileMaster = createMockFile('events/master.md');
    const fileInstance = createMockFile('events/instance.md');

    mockVault.getMarkdownFiles.mockReturnValue([fileMaster, fileInstance]);

    mockMetadataCache.getFileCache.mockImplementation((file: TFile) => {
      if (file.path === 'events/master.md') {
        return {
          frontmatter: {
            'fc-calendar-id': calendarId,
            'fc-event-uid': 'uid-recur'
          }
        };
      }
      if (file.path === 'events/instance.md') {
        return {
          frontmatter: {
            'fc-calendar-id': calendarId,
            'fc-event-uid': 'uid-recur',
            'fc-event-recurrence-id': '2026-05-20'
          }
        };
      }
      return null;
    });

    const index = new LinkedNoteIndex(mockApp, calendarId);
    index.initialize();

    // specific instance query should match the instance-specific file
    expect(index.getFileForEvent('uid-recur', '2026-05-20')).toBe(fileInstance);
    // query for a different instance should fall back to the master note
    expect(index.getFileForEvent('uid-recur', '2026-05-21')).toBe(fileMaster);
    // query with no instance should match the master note
    expect(index.getFileForEvent('uid-recur')).toBe(fileMaster);
  });

  it('indexes existing linked notes whose UID frontmatter was parsed as a number', () => {
    const file = createMockFile('events/numeric-uid.md');

    mockVault.getMarkdownFiles.mockReturnValue([file]);
    mockMetadataCache.getFileCache.mockReturnValue({
      frontmatter: {
        'fc-calendar-id': calendarId,
        'fc-event-uid': 1234567890
      }
    });

    const index = new LinkedNoteIndex(mockApp, calendarId);
    index.initialize();

    expect(index.getFileForEvent('1234567890')).toBe(file);
  });

  it('should scrub stale mappings pointing to the same path but a different key during reactive updates', () => {
    const index = new LinkedNoteIndex(mockApp, calendarId);
    index.initialize();

    const file = createMockFile('events/note.md');

    // First, file is mapped to master key 'uid-stale'
    mockMetadataCache.getFileCache.mockReturnValue({
      frontmatter: {
        'fc-calendar-id': calendarId,
        'fc-event-uid': 'uid-stale'
      }
    });

    const changedCallbacks = registeredEvents['changed'] || [];
    changedCallbacks[0](file);

    expect(index.getFileForEvent('uid-stale')).toBe(file);

    // Second, file frontmatter is edited reactively to have recurrence ID
    mockMetadataCache.getFileCache.mockReturnValue({
      frontmatter: {
        'fc-calendar-id': calendarId,
        'fc-event-uid': 'uid-stale',
        'fc-event-recurrence-id': '2026-05-20'
      }
    });

    changedCallbacks[0](file);

    // Compound key should map to the file
    expect(index.getFileForEvent('uid-stale', '2026-05-20')).toBe(file);
    // Old master key should be scrubbed!
    expect(index.getFileForEvent('uid-stale')).toBeNull();
  });

  it('should unregister all listeners during teardown', () => {
    const index = new LinkedNoteIndex(mockApp, calendarId);
    index.initialize();

    index.destroy();

    expect(mockMetadataCache.offref).toHaveBeenCalled();
    expect(mockVault.offref).toHaveBeenCalled();
  });

  it('recovers legacy instance note via getAnyFileForEvent when only a compound key exists', () => {
    const file = createMockFile('events/legacy-single.md');
    mockVault.getMarkdownFiles.mockReturnValue([file]);
    mockMetadataCache.getFileCache.mockReturnValue({
      frontmatter: {
        'fc-calendar-id': calendarId,
        'fc-event-uid': 'single-uid-1',
        'fc-event-recurrence-id': '2026-09-19'
      }
    });

    const index = new LinkedNoteIndex(mockApp, calendarId);
    index.initialize();

    // Standard getFileForEvent without recurrenceId returns null
    expect(index.getFileForEvent('single-uid-1')).toBeNull();
    // getAnyFileForEvent recovers the note
    expect(index.getAnyFileForEvent('single-uid-1')).toBe(file);
  });

  describe('resolveLinkedFile', () => {
    it('resolves CalDAV recurrence exception using event.recurrenceId', () => {
      const exceptionFile = createMockFile('events/standup-2026-09-21.md');
      mockVault.getMarkdownFiles.mockReturnValue([exceptionFile]);
      mockMetadataCache.getFileCache.mockReturnValue({
        frontmatter: {
          'fc-calendar-id': calendarId,
          'fc-event-uid': 'caldav-series-1',
          'fc-event-recurrence-id': '2026-09-21'
        }
      });

      const index = new LinkedNoteIndex(mockApp, calendarId);
      index.initialize();

      const caldavExceptionEvent: OFCEvent = {
        title: 'Weekly Standup',
        type: 'single',
        date: '2026-09-21',
        endDate: null,
        allDay: true,
        uid: 'caldav-series-1',
        recurrenceId: '2026-09-21'
      };

      const resolved = index.resolveLinkedFile(caldavExceptionEvent);
      expect(resolved).toBe(exceptionFile);
    });

    it('resolves Google recurrence exception via recurringEventId when series note exists', () => {
      const seriesFile = createMockFile('events/team-meeting-series.md');
      mockVault.getMarkdownFiles.mockReturnValue([seriesFile]);
      mockMetadataCache.getFileCache.mockReturnValue({
        frontmatter: {
          'fc-calendar-id': calendarId,
          'fc-event-uid': 'google-parent-series-uid'
        }
      });

      const index = new LinkedNoteIndex(mockApp, calendarId);
      index.initialize();

      const googleExceptionEvent: OFCEvent = {
        title: 'Team Meeting (Rescheduled)',
        type: 'single',
        date: '2026-09-22',
        endDate: null,
        allDay: true,
        uid: 'google-parent-series-uid_20260922',
        recurringEventId: 'google-parent-series-uid'
      };

      const resolved = index.resolveLinkedFile(googleExceptionEvent);
      expect(resolved).toBe(seriesFile);
    });

    it('returns null safely for empty or non-existent UIDs without performance overhead', () => {
      const index = new LinkedNoteIndex(mockApp, calendarId);
      index.initialize();

      expect(index.getAnyFileForEvent('')).toBeNull();
      expect(index.getAnyFileForEvent('   ')).toBeNull();
      expect(index.getFileForEvent('')).toBeNull();

      const dummyEvent: OFCEvent = {
        title: 'Empty UID',
        type: 'single',
        date: '2026-09-22',
        endDate: null,
        allDay: true
      };
      expect(index.resolveLinkedFile(dummyEvent)).toBeNull();
    });
  });

  describe('first-session directory transitions, canonical preference & optimistic registration', () => {
    it('syncs when linkedNotesDirectory transitions from empty string to configured directory', () => {
      const settings = { linkedNotesDirectory: '', linkedNoteTemplate: '' };
      PluginState.getSettings = jest.fn().mockImplementation(() => settings);

      const noteFile = createMockFile('FullCalendarR/Linked Notes/Test A.md');
      mockVault.getMarkdownFiles.mockReturnValue([noteFile]);
      mockMetadataCache.getFileCache.mockImplementation((file: TFile) =>
        file.path === noteFile.path
          ? { frontmatter: { 'fc-calendar-id': calendarId, 'fc-event-uid': 'uid-first' } }
          : null
      );

      const index = new LinkedNoteIndex(mockApp, calendarId);
      index.initialize();

      // Initially empty -> no watchers registered, lookup returns null
      expect(index.getFileForEvent('uid-first')).toBeNull();
      expect(mockVault.on).not.toHaveBeenCalled();

      // User configures directory in settings
      settings.linkedNotesDirectory = 'FullCalendarR/Linked Notes';
      const synced = index.syncWithSettings(true);

      expect(synced).toBe(true);
      expect(mockVault.on).toHaveBeenCalled();
      expect(index.getFileForEvent('uid-first')).toBe(noteFile);
      expect(mockRegistry.reloadProviderNow).toHaveBeenCalledWith(calendarId);
    });

    it('re-indexes on mid-session directory change and clears watchers when cleared', () => {
      const settings = { linkedNotesDirectory: 'DirA', linkedNoteTemplate: '' };
      PluginState.getSettings = jest.fn().mockImplementation(() => settings);

      const fileA = createMockFile('DirA/a.md');
      const fileB = createMockFile('DirB/b.md');
      mockVault.getMarkdownFiles.mockReturnValue([fileA, fileB]);
      mockMetadataCache.getFileCache.mockImplementation((file: TFile) => {
        if (file.path === fileA.path) {
          return { frontmatter: { 'fc-calendar-id': calendarId, 'fc-event-uid': 'uid-a' } };
        }
        if (file.path === fileB.path) {
          return { frontmatter: { 'fc-calendar-id': calendarId, 'fc-event-uid': 'uid-b' } };
        }
        return null;
      });

      const index = new LinkedNoteIndex(mockApp, calendarId);
      index.initialize();
      expect(index.getFileForEvent('uid-a')).toBe(fileA);
      expect(index.getFileForEvent('uid-b')).toBeNull();

      settings.linkedNotesDirectory = 'DirB';
      expect(index.syncWithSettings(true)).toBe(true);
      expect(index.getFileForEvent('uid-a')).toBeNull();
      expect(index.getFileForEvent('uid-b')).toBe(fileB);

      settings.linkedNotesDirectory = '';
      expect(index.syncWithSettings(true)).toBe(true);
      expect(index.getFileForEvent('uid-b')).toBeNull();
    });

    it('prefers unsuffixed canonical note over suffixed duplicates and promotes fallback on delete', () => {
      const canonical = createMockFile('events/Test A.md');
      const dup2 = createMockFile('events/Test A-_-_-2.md');
      const dup10 = createMockFile('events/Test A-_-_-10.md');
      // Deliberately list suffixed duplicates before canonical
      mockVault.getMarkdownFiles.mockReturnValue([dup10, dup2, canonical]);
      mockMetadataCache.getFileCache.mockReturnValue({
        frontmatter: { 'fc-calendar-id': calendarId, 'fc-event-uid': 'uid-dup' }
      });

      const index = new LinkedNoteIndex(mockApp, calendarId);
      index.initialize();

      expect(index.getFileForEvent('uid-dup')).toBe(canonical);

      // Deleting non-winning duplicate keeps canonical and does not trigger reload
      mockRegistry.reloadProviderNow.mockClear();
      const deleteCallbacks = registeredEvents['delete'] || [];
      deleteCallbacks[0](dup10);
      expect(index.getFileForEvent('uid-dup')).toBe(canonical);
      expect(mockRegistry.reloadProviderNow).not.toHaveBeenCalled();

      // Deleting canonical promotes lowest numeric suffix (2 < 10) instead of orphaning
      deleteCallbacks[0](canonical);
      expect(index.getFileForEvent('uid-dup')).toBe(dup2);
      expect(mockRegistry.reloadProviderNow).toHaveBeenCalledWith(calendarId);
    });

    it('preserves optimistic registerLinkedFile across unparsed vault.on(create) and avoids double reload', () => {
      const index = new LinkedNoteIndex(mockApp, calendarId);
      index.initialize();
      mockRegistry.reloadProviderNow.mockClear();

      const newFile = createMockFile('events/Fresh Note.md');
      // metadataCache has NOT parsed frontmatter yet
      mockMetadataCache.getFileCache.mockReturnValue(null);

      expect(index.registerLinkedFile(newFile, 'uid-fresh')).toBe(true);
      expect(index.getFileForEvent('uid-fresh')).toBe(newFile);
      expect(mockRegistry.reloadProviderNow).toHaveBeenCalledTimes(1);

      // Unparsed vault.on('create') fires: must NOT wipe the optimistic entry
      const createCallbacks = registeredEvents['create'] || [];
      createCallbacks[0](newFile);
      expect(index.getFileForEvent('uid-fresh')).toBe(newFile);

      // Later metadataCache.on('changed') fires with matching frontmatter: no duplicate reload
      mockMetadataCache.getFileCache.mockReturnValue({
        frontmatter: { 'fc-calendar-id': calendarId, 'fc-event-uid': 'uid-fresh' }
      });
      const changedCallbacks = registeredEvents['changed'] || [];
      changedCallbacks[0](newFile);
      expect(index.getFileForEvent('uid-fresh')).toBe(newFile);
      expect(mockRegistry.reloadProviderNow).toHaveBeenCalledTimes(1);
    });

    it('triggers reload when winning duplicate is renamed to a higher suffix within directory', () => {
      const canonical = createMockFile('events/A.md');
      const dup2 = createMockFile('events/A-_-_-2.md');
      mockVault.getMarkdownFiles.mockReturnValue([canonical, dup2]);
      mockMetadataCache.getFileCache.mockReturnValue({
        frontmatter: { 'fc-calendar-id': calendarId, 'fc-event-uid': 'uid-rename-winner' }
      });

      const index = new LinkedNoteIndex(mockApp, calendarId);
      index.initialize();
      mockRegistry.reloadProviderNow.mockClear();

      // Rename winning A.md -> A-_-_-3.md (still inside events/)
      const renamedFile = createMockFile('events/A-_-_-3.md');
      const renameCallbacks = registeredEvents['rename'] || [];
      renameCallbacks[0](renamedFile, 'events/A.md');

      expect(index.getFileForEvent('uid-rename-winner')).toBe(dup2);
      expect(mockRegistry.reloadProviderNow).toHaveBeenCalledWith(calendarId);
    });

    it('preserves optimistic registration across rename when metadataCache has not parsed the file yet', () => {
      const index = new LinkedNoteIndex(mockApp, calendarId);
      index.initialize();
      mockRegistry.reloadProviderNow.mockClear();

      const originalFile = createMockFile('events/Draft.md');
      mockMetadataCache.getFileCache.mockReturnValue(null);
      expect(index.registerLinkedFile(originalFile, 'uid-opt-rename')).toBe(true);
      mockRegistry.reloadProviderNow.mockClear();

      const renamedFile = createMockFile('events/Draft Renamed.md');
      const renameCallbacks = registeredEvents['rename'] || [];
      renameCallbacks[0](renamedFile, 'events/Draft.md');

      expect(index.getFileForEvent('uid-opt-rename')).toBe(renamedFile);
      expect(mockRegistry.reloadProviderNow).toHaveBeenCalledWith(calendarId);
    });

    it('supports vault root "/" and normalizes leading slashes and backslashes', () => {
      const settings = { linkedNotesDirectory: '/', linkedNoteTemplate: '' };
      PluginState.getSettings = jest.fn().mockImplementation(() => settings);

      const rootFile = createMockFile('Test A.md');
      mockVault.getMarkdownFiles.mockReturnValue([rootFile]);
      mockMetadataCache.getFileCache.mockReturnValue({
        frontmatter: { 'fc-calendar-id': calendarId, 'fc-event-uid': 'uid-root' }
      });

      const index = new LinkedNoteIndex(mockApp, calendarId);
      index.initialize();
      expect(index.getFileForEvent('uid-root')).toBe(rootFile);

      settings.linkedNotesDirectory = '\\FullCalendarR\\Linked Notes\\';
      const nestedFile = createMockFile('FullCalendarR/Linked Notes/Nested.md');
      mockVault.getMarkdownFiles.mockReturnValue([nestedFile]);
      mockMetadataCache.getFileCache.mockReturnValue({
        frontmatter: { 'fc-calendar-id': calendarId, 'fc-event-uid': 'uid-nested' }
      });
      expect(index.syncWithSettings(true)).toBe(true);
      expect(index.getFileForEvent('uid-nested')).toBe(nestedFile);
    });

    it('prefers unsuffixed instance note in getAnyFileForEvent regardless of insertion order', () => {
      const suffixed = createMockFile('events/Test-_-_-1.md');
      const unsuffixed = createMockFile('events/Test.md');
      mockVault.getMarkdownFiles.mockReturnValue([suffixed, unsuffixed]);
      mockMetadataCache.getFileCache.mockImplementation((file: TFile) => {
        if (file.path === suffixed.path) {
          return {
            frontmatter: {
              'fc-calendar-id': calendarId,
              'fc-event-uid': 'uid-legacy-multi',
              'fc-event-recurrence-id': '2026-01-01'
            }
          };
        }
        return {
          frontmatter: {
            'fc-calendar-id': calendarId,
            'fc-event-uid': 'uid-legacy-multi',
            'fc-event-recurrence-id': '2026-01-02'
          }
        };
      });

      const index = new LinkedNoteIndex(mockApp, calendarId);
      index.initialize();
      expect(index.getAnyFileForEvent('uid-legacy-multi')).toBe(unsuffixed);
    });
  });
});
