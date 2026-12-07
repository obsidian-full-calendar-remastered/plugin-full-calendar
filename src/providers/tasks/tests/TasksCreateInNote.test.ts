import {
  appendTaskLineToContent,
  normalizeMarkdownNotePath,
  TasksPluginProvider
} from '../TasksPluginProvider';
import { PluginState } from '../../../core/PluginState';
import { DEFAULT_SETTINGS, type FullCalendarSettings } from '../../../types/settings';
import type { ObsidianInterface } from '../../../ObsidianAdapter';
import type FullCalendarPlugin from '../../../main';
import type { ProviderRegistry } from '../../ProviderRegistry';
import type EventCache from '../../../core/EventCache';
import { TFile, TFolder } from 'obsidian';

describe('TasksPluginProvider task creation and note binding', () => {
  beforeEach(() => {
    PluginState.clear();
  });

  it('appends task lines cleanly to empty, single-line, and trailing-newline notes', () => {
    expect(appendTaskLineToContent('', '- [ ] First 📅 2026-12-04')).toEqual({
      nextContent: '- [ ] First 📅 2026-12-04\n',
      zeroBasedLineNumber: 0
    });

    expect(appendTaskLineToContent('# Inbox\n- [ ] Old', '- [ ] New 📅 2026-12-05')).toEqual({
      nextContent: '# Inbox\n- [ ] Old\n- [ ] New 📅 2026-12-05\n',
      zeroBasedLineNumber: 2
    });

    expect(appendTaskLineToContent('# Inbox\n- [ ] Old\n\n', '- [ ] New 📅 2026-12-05')).toEqual({
      nextContent: '# Inbox\n- [ ] Old\n- [ ] New 📅 2026-12-05\n',
      zeroBasedLineNumber: 2
    });
  });

  it('normalizes note paths and adds .md extension if omitted', () => {
    expect(normalizeMarkdownNotePath('Tasks/Задачи')).toBe('Tasks/Задачи.md');
    expect(normalizeMarkdownNotePath('Tasks/Задачи.md')).toBe('Tasks/Задачи.md');
    expect(normalizeMarkdownNotePath('   ')).toBe('');
  });

  it('creates a dated task in an existing target note and updates ProviderRegistry', async () => {
    const mockSettings: FullCalendarSettings = {
      ...DEFAULT_SETTINGS,
      timeFormat24h: true,
      tasksIntegration: {
        ...DEFAULT_SETTINGS.tasksIntegration,
        calendarDisplayDateTarget: 'dueDate',
        defaultTaskNotePath: 'Tasks/Задачи.md'
      }
    };

    const tasksFolder = new TFolder();
    tasksFolder.name = 'Tasks';
    const existingFile = new TFile();
    existingFile.name = 'Задачи.md';
    existingFile.parent = tasksFolder;

    let fileContent = '# Tasks\n- [ ] Existing 📅 2026-12-01\n';
    const mockApp = {
      getFileByPath: jest
        .fn()
        .mockImplementation((p: string) => (p === 'Tasks/Задачи.md' ? existingFile : null)),
      getAbstractFileByPath: jest.fn().mockReturnValue(null),
      read: jest.fn().mockImplementation(async () => fileContent),
      rewrite: jest.fn().mockImplementation(async (_f: TFile, fn: (c: string) => string) => {
        fileContent = fn(fileContent);
      }),
      create: jest.fn()
    } as unknown as ObsidianInterface;

    const processProviderUpdates = jest.fn().mockResolvedValue(undefined);
    const refreshBacklogViews = jest.fn();
    const mockRegistry = {
      processProviderUpdates,
      refreshBacklogViews
    } as unknown as ProviderRegistry;

    const mockPlugin = {
      app: {
        vault: {
          createFolder: jest.fn().mockResolvedValue(undefined)
        },
        workspace: {
          on: jest.fn(),
          trigger: jest.fn()
        }
      },
      registerEvent: jest.fn()
    } as unknown as FullCalendarPlugin;

    PluginState.setPlugin(mockPlugin);
    PluginState.setSettings(mockSettings);
    PluginState.setProviderRegistry(mockRegistry);
    PluginState.setSaveSettings(jest.fn().mockResolvedValue(undefined));
    PluginState.setCache({ store: { getAllEvents: () => [] } } as unknown as EventCache);

    const provider = new TasksPluginProvider(
      { id: 'tasks_1', name: 'Obsidian Tasks' },
      mockPlugin,
      mockApp
    );

    expect(provider.getCapabilities().canCreate).toBe(true);

    const result = await provider.createTaskInNote({
      title: 'Prepare demo',
      date: '2026-12-06',
      allDay: false,
      startTime: '14:30',
      endTime: '15:30',
      targetNotePath: 'Tasks/Задачи.md',
      syncToCache: true
    });

    expect(result).not.toBeNull();
    expect(fileContent).toBe(
      '# Tasks\n- [ ] Existing 📅 2026-12-01\n- [ ] 14:30 - 15:30 Prepare demo 📅 2026-12-06\n'
    );
    expect(processProviderUpdates).toHaveBeenCalledTimes(1);
  });

  it('creates missing folders and note file when target note does not exist yet', async () => {
    const mockSettings: FullCalendarSettings = {
      ...DEFAULT_SETTINGS,
      tasksIntegration: {
        ...DEFAULT_SETTINGS.tasksIntegration,
        calendarDisplayDateTarget: 'scheduledDate',
        defaultTaskNotePath: ''
      }
    };

    const createFolder = jest.fn().mockResolvedValue(undefined);
    const createFile = jest.fn().mockResolvedValue(new TFile());

    const mockApp = {
      getFileByPath: jest.fn().mockReturnValue(null),
      getAbstractFileByPath: jest.fn().mockReturnValue(null),
      read: jest.fn(),
      rewrite: jest.fn(),
      create: createFile
    } as unknown as ObsidianInterface;

    const mockRegistry = {
      processProviderUpdates: jest.fn().mockResolvedValue(undefined),
      refreshBacklogViews: jest.fn()
    } as unknown as ProviderRegistry;

    const mockPlugin = {
      app: {
        vault: { createFolder },
        workspace: { on: jest.fn(), trigger: jest.fn() }
      },
      registerEvent: jest.fn()
    } as unknown as FullCalendarPlugin;

    PluginState.setPlugin(mockPlugin);
    PluginState.setSettings(mockSettings);
    PluginState.setProviderRegistry(mockRegistry);
    PluginState.setSaveSettings(jest.fn().mockResolvedValue(undefined));

    const provider = new TasksPluginProvider(
      { id: 'tasks_1', name: 'Obsidian Tasks' },
      mockPlugin,
      mockApp
    );

    expect(provider.getCapabilities().canCreate).toBe(false);

    await provider.createTaskInNote({
      title: 'New project task',
      date: '2026-12-07',
      allDay: true,
      targetNotePath: 'Projects/2026/Roadmap',
      syncToCache: true
    });

    expect(createFolder).toHaveBeenCalledWith('Projects');
    expect(createFolder).toHaveBeenCalledWith('Projects/2026');
    expect(createFile).toHaveBeenCalledWith(
      'Projects/2026/Roadmap.md',
      '- [ ] New project task ⏳ 2026-12-07\n'
    );
  });
});
