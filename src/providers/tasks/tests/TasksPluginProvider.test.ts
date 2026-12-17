/**
 * @file TasksPluginProvider.test.ts
 * @brief Unit tests for TasksPluginProvider functionality.
 *
 * @license See LICENSE.md
 */

import { TasksPluginProvider } from '../TasksPluginProvider';
import { TasksProviderConfig } from '../typesTask';
import type { OFCEvent } from '../../../types/schema';
import type { ObsidianInterface } from '../../../ObsidianAdapter';
import type FullCalendarPlugin from '../../../main';
import { PluginState } from '../../../core/PluginState';
import type EventCache from '../../../core/EventCache';
import { DEFAULT_SETTINGS, FullCalendarSettings } from '../../../types/settings';
import type { ProviderRegistry } from '../../ProviderRegistry';
import type { CalendarTask } from '../taskPayloadAdapter';

// Mock the dependencies
jest.mock('../../../ObsidianAdapter');
// NOTE: NOT mocking TasksParser so we can test the real enhanced parsing functionality

type MockApp = {
  read: jest.Mock;
  getAbstractFileByPath: jest.Mock;
  getFileByPath: jest.Mock;
  getMetadata: jest.Mock;
  create: jest.Mock;
  rewrite: jest.Mock;
  delete: jest.Mock;
};

type MockPlugin = {
  app: {
    vault: { getMarkdownFiles: jest.Mock };
    workspace: { trigger: jest.Mock; on: jest.Mock };
    plugins?: {
      plugins?: Record<
        string,
        {
          apiV1?: {
            editTaskLineModal?: jest.Mock;
            executeToggleTaskDoneCommand?: jest.Mock;
          };
          settings?: { globalQuery?: string };
        }
      >;
    };
  };
  registerEvent: jest.Mock;
  settings: FullCalendarSettings;
  providerRegistry: {
    refreshBacklogViews: jest.Mock;
    reloadProviderNow: jest.Mock;
    processProviderUpdates: jest.Mock;
  };
};

describe('TasksPluginProvider', () => {
  let provider: TasksPluginProvider;
  let mockApp: MockApp;
  let mockPlugin: MockPlugin;

  beforeEach(() => {
    // Mock ObsidianInterface
    mockApp = {
      read: jest.fn(),
      getAbstractFileByPath: jest.fn(),
      getFileByPath: jest.fn(),
      getMetadata: jest.fn(),
      create: jest.fn(),
      rewrite: jest.fn(),
      delete: jest.fn()
    };

    // Mock FullCalendarPlugin
    mockPlugin = {
      app: {
        vault: {
          getMarkdownFiles: jest.fn().mockReturnValue([])
        },
        workspace: {
          on: jest.fn().mockReturnValue({}),
          trigger: jest.fn((eventName: string, callback: (data: unknown) => void) => {
            if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
              callback({ state: 'Warm', tasks: [] }); // MODIFIED: resolves cache warm promise
            }
          })
        }
      },
      registerEvent: jest.fn(),
      settings: {
        ...DEFAULT_SETTINGS,
        timeFormat24h: true,
        tasksIntegration: {
          backlogDateTarget: 'scheduledDate',
          calendarDisplayDateTarget: 'scheduledDate',
          openEditModalAfterBacklogDrop: false
        }
      },
      providerRegistry: {
        refreshBacklogViews: jest.fn(),
        reloadProviderNow: jest.fn(),
        processProviderUpdates: jest.fn()
      }
    };

    PluginState.setSettings(mockPlugin.settings);
    PluginState.setProviderRegistry(mockPlugin.providerRegistry as unknown as ProviderRegistry);
    PluginState.setCache({ getEventById: jest.fn() } as unknown as EventCache);

    const config: TasksProviderConfig = {
      id: 'tasks_1',
      name: 'Test Tasks'
    };

    provider = new TasksPluginProvider(
      config,
      mockPlugin as unknown as FullCalendarPlugin,
      mockApp as unknown as ObsidianInterface
    );
  });

  describe('basic properties', () => {
    it('should have correct static properties', () => {
      expect(TasksPluginProvider.type).toBe('tasks');
      expect(TasksPluginProvider.displayName).toBe('Obsidian Tasks');
      expect(provider.type).toBe('tasks');
      expect(provider.displayName).toBe('Obsidian Tasks');
      expect(provider.isRemote).toBe(false);
      expect(provider.loadPriority).toBe(30);
    });

    it('should return writable capabilities', () => {
      const capabilities = provider.getCapabilities();

      expect(capabilities.canCreate).toBe(false);
      expect(capabilities.canEdit).toBe(true);
      expect(capabilities.canDelete).toBe(true);
      expect(capabilities.contextMenu).toMatchObject({
        allowGenericTaskActions: false,
        providesNativeTaskSemantics: true
      });
    });
  });

  describe('task completion through the Tasks API', () => {
    const task = (originalMarkdown: string, lineNumber = 1, isDone = false) =>
      ({
        id: `Tasks.md::${lineNumber - 1}`,
        title: 'Task',
        filePath: 'Tasks.md',
        lineNumber,
        originalMarkdown,
        isDone
      }) as CalendarTask;

    const toggle = async (calendarTask: CalendarTask, isDone = true) => {
      (provider as unknown as { allTasks: CalendarTask[] }).allTasks = [calendarTask];
      return provider.setTaskBacklogItemComplete(calendarTask.id, isDone);
    };

    const arrangeFile = (content: string, replacement?: string) => {
      let fileContent = content;
      mockApp.getFileByPath.mockReturnValue({ path: 'Tasks.md' });
      mockApp.rewrite.mockImplementation(
        async (_file: unknown, rewrite: (content: string) => string | Promise<string>) => {
          fileContent = await rewrite(fileContent);
        }
      );
      const executeToggleTaskDoneCommand = replacement
        ? jest.fn().mockReturnValue(replacement)
        : undefined;
      mockPlugin.app.plugins = {
        plugins: {
          'obsidian-tasks-plugin': {
            apiV1: { executeToggleTaskDoneCommand }
          }
        }
      };
      return {
        content: () => fileContent,
        executeToggleTaskDoneCommand
      };
    };

    it('writes the completed markdown returned for a normal task', async () => {
      const original = '- [ ] 普通任务 ⏳ 2026-07-07';
      const completed = '- [x] 普通任务 ⏳ 2026-07-07 ✅ 2026-07-10';
      const file = arrangeFile(original, completed);

      await expect(toggle(task(original))).resolves.toBe(true);

      expect(file.content()).toBe(completed);
      expect(file.executeToggleTaskDoneCommand).toHaveBeenCalledWith(original, 'Tasks.md');
    });

    it('uses the live markdown state when the Tasks cache completion state is stale', async () => {
      const original = '- [ ] stale cache task ⏳ 2026-07-07';
      const completed = '- [x] stale cache task ⏳ 2026-07-07 ✅ 2026-07-10';
      const file = arrangeFile(original, completed);

      await expect(toggle(task(original, 1, true), true)).resolves.toBe(true);

      expect(file.content()).toBe(completed);
      expect(file.executeToggleTaskDoneCommand).toHaveBeenCalledTimes(1);
    });

    it('writes every line returned for a recurring task', async () => {
      const original = '- [ ] 棉兰（周二） 🔁 every week on Tuesday ⏳ 2026-07-07';
      const replacement =
        '- [x] 棉兰（周二） 🔁 every week on Tuesday ⏳ 2026-07-07 ✅ 2026-07-10\n' +
        '- [ ] 棉兰（周二） 🔁 every week on Tuesday ⏳ 2026-07-14';
      const file = arrangeFile(`before\n${original}\nafter`, replacement);

      await expect(toggle(task(original, 2))).resolves.toBe(true);

      expect(file.content()).toBe(`before\n${replacement}\nafter`);
    });

    it('preserves indentation and CRLF when Tasks returns recurring subtasks', async () => {
      const original = '    - [ ] 子任务 🔁 every day ⏳ 2026-07-07';
      const replacement =
        '    - [x] 子任务 🔁 every day ⏳ 2026-07-07 ✅ 2026-07-10\n' +
        '    - [ ] 子任务 🔁 every day ⏳ 2026-07-08';
      const file = arrangeFile(`parent\r\n${original}\r\nend`, replacement);

      await expect(toggle(task(original, 2))).resolves.toBe(true);

      expect(file.content()).toBe(`parent\r\n${replacement.replace(/\n/g, '\r\n')}\r\nend`);
    });

    it('keeps the Tasks API block ID output unchanged', async () => {
      const original = '- [ ] 循环任务 🔁 every week ⏳ 2026-07-07 ^task-id';
      const replacement =
        '- [x] 循环任务 🔁 every week ⏳ 2026-07-07 ✅ 2026-07-10 ^task-id\n' +
        '- [ ] 循环任务 🔁 every week ⏳ 2026-07-14';
      const file = arrangeFile(original, replacement);

      await expect(toggle(task(original))).resolves.toBe(true);

      expect(file.content()).toBe(replacement);
      expect(file.content().match(/\^task-id/g)).toHaveLength(1);
    });

    it('does not modify a recurring task when the Tasks API is unavailable', async () => {
      const original = '- [ ] 循环任务 🔁 every week ⏳ 2026-07-07';
      const file = arrangeFile(original);

      await expect(toggle(task(original))).resolves.toBe(false);
      expect(file.content()).toBe(original);
      expect(mockApp.rewrite).not.toHaveBeenCalled();
    });

    it('refuses to write when the cached task line is stale', async () => {
      const cached = '- [ ] old task ⏳ 2026-07-07';
      const current = '- [ ] changed task ⏳ 2026-07-07';
      const file = arrangeFile(current, '- [x] old task ⏳ 2026-07-07 ✅ 2026-07-10');

      await expect(toggle(task(cached))).resolves.toBe(false);
      expect(file.content()).toBe(current);
      expect(file.executeToggleTaskDoneCommand).not.toHaveBeenCalled();
    });
  });

  describe('Tasks API integration', () => {
    it('keeps explicit task time ranges for timed calendar events', async () => {
      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Daily.md',
                  description: 'Planning (09:00-10:15)',
                  taskLocation: { lineNumber: 0 },
                  scheduledDate: { toDate: () => new Date('2026-05-02T00:00:00') },
                  originalMarkdown: '- [ ] Planning (09:00-10:15) ⏳ 2026-05-02',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      const events = await provider.getEvents();

      expect(events[0][0]).toMatchObject({
        type: 'single',
        allDay: false,
        date: '2026-05-02',
        startTime: '09:00',
        endTime: '10:15'
      });
    });

    it('settles pending warm-up when the live cache event becomes warm after a cold request response', async () => {
      let liveCacheUpdate: ((data: unknown) => void) | null = null;
      mockPlugin.app.workspace.on.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:cache-update') {
            liveCacheUpdate = callback;
          }
          return {} as never;
        }
      );
      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({ state: 'Cold', tasks: [] });
          }
        }
      );

      provider.initialize();
      const eventsPromise = provider.getEvents();

      expect(liveCacheUpdate).toBeDefined();
      const emitLiveCacheUpdate = liveCacheUpdate as unknown as (data: unknown) => void;
      emitLiveCacheUpdate({
        state: 'Warm',
        tasks: [
          {
            path: 'Daily.md',
            description: 'Recovered task',
            taskLocation: { lineNumber: 0 },
            scheduledDate: { toDate: () => new Date('2026-05-02T00:00:00') },
            originalMarkdown: '- [ ] Recovered task ⏳ 2026-05-02',
            isDone: false
          }
        ]
      });

      await expect(eventsPromise).resolves.toHaveLength(1);
      expect(mockPlugin.providerRegistry.reloadProviderNow).not.toHaveBeenCalled();
    });

    it('triggers reloadProviderNow when live cache warms up with no getEvents in flight', () => {
      let liveCacheUpdate: ((data: unknown) => void) | null = null;
      mockPlugin.app.workspace.on.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:cache-update') {
            liveCacheUpdate = callback;
          }
          return {} as never;
        }
      );

      provider.initialize();
      const emitLiveCacheUpdate = liveCacheUpdate as unknown as (data: unknown) => void;
      emitLiveCacheUpdate({
        state: 'Warm',
        tasks: [
          {
            path: 'Daily.md',
            description: 'Warm task',
            taskLocation: { lineNumber: 0 },
            scheduledDate: { toDate: () => new Date('2026-05-02T00:00:00') },
            originalMarkdown: '- [ ] Warm task ⏳ 2026-05-02',
            isDone: false
          }
        ]
      });

      expect(mockPlugin.providerRegistry.reloadProviderNow).toHaveBeenCalledWith('tasks_1');
    });

    it('does not participate in per-file syncFile hooks and keeps completed status deterministic', async () => {
      expect(
        (provider as unknown as { getEventsInFile?: unknown }).getEventsInFile
      ).toBeUndefined();
      expect((provider as unknown as { isFileRelevant?: unknown }).isFileRelevant).toBeUndefined();

      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Daily.md',
                  description: 'Done task',
                  taskLocation: { lineNumber: 0 },
                  scheduledDate: { toDate: () => new Date('2026-05-02T00:00:00') },
                  doneDate: { toDate: () => new Date('2026-05-03T00:00:00') },
                  originalMarkdown: '- [x] Done task ⏳ 2026-05-02 ✅ 2026-05-03',
                  isDone: true
                }
              ]
            });
          }
        }
      );

      const first = await provider.getEvents();
      const second = await provider.getEvents();
      expect(first).toHaveLength(1);
      expect(second).toHaveLength(1);
      if (first[0][0].type === 'single' && second[0][0].type === 'single') {
        expect(first[0][0].completed).toBe(second[0][0].completed);
        expect(first[0][0].completed).toBe('2026-05-03');
      }
    });

    it('updates internal tasks without processProviderUpdates when Warm cache-update arrives before cache.initialized', () => {
      let liveCacheUpdate: ((data: unknown) => void) | null = null;
      mockPlugin.app.workspace.on.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:cache-update') {
            liveCacheUpdate = callback;
          }
          return {} as never;
        }
      );

      PluginState.setCache({
        initialized: false,
        isPopulating: false
      } as unknown as EventCache);

      provider.initialize();
      const emitLiveCacheUpdate = liveCacheUpdate as unknown as (data: unknown) => void;
      emitLiveCacheUpdate({
        state: 'Warm',
        tasks: [
          {
            path: 'Daily.md',
            description: 'Early task V1',
            taskLocation: { lineNumber: 0 },
            scheduledDate: { toDate: () => new Date('2026-05-02T00:00:00') },
            originalMarkdown: '- [ ] Early task V1 ⏳ 2026-05-02',
            isDone: false
          }
        ]
      });
      emitLiveCacheUpdate({
        state: 'Warm',
        tasks: [
          {
            path: 'Daily.md',
            description: 'Early task V2',
            taskLocation: { lineNumber: 0 },
            scheduledDate: { toDate: () => new Date('2026-05-02T00:00:00') },
            originalMarkdown: '- [ ] Early task V2 ⏳ 2026-05-02',
            isDone: false
          }
        ]
      });

      expect(mockPlugin.providerRegistry.reloadProviderNow).not.toHaveBeenCalled();
      expect(mockPlugin.providerRegistry.processProviderUpdates).not.toHaveBeenCalled();
    });

    it('detaches workspace listener on teardown and coalesces Warm updates during async processProviderUpdates', async () => {
      const listeners = new Map<string, ((data: unknown) => void)[]>();
      mockPlugin.app.workspace.on.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          const list = listeners.get(eventName) ?? [];
          list.push(callback);
          listeners.set(eventName, list);
          return { eventName, callback } as never;
        }
      );
      (mockPlugin.app.workspace as unknown as { offref: jest.Mock }).offref = jest.fn(
        (ref: { eventName: string; callback: (data: unknown) => void }) => {
          const list = listeners.get(ref.eventName) ?? [];
          listeners.set(
            ref.eventName,
            list.filter(cb => cb !== ref.callback)
          );
        }
      );
      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Daily.md',
                  description: 'Initial task',
                  taskLocation: { lineNumber: 0 },
                  scheduledDate: { toDate: () => new Date('2026-05-02T00:00:00') },
                  originalMarkdown: '- [ ] Initial task ⏳ 2026-05-02',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      PluginState.setCache({
        initialized: true,
        isPopulating: false
      } as unknown as EventCache);

      let resolveFirstUpdate!: () => void;
      mockPlugin.providerRegistry.processProviderUpdates
        .mockImplementationOnce(
          () =>
            new Promise<void>(resolve => {
              resolveFirstUpdate = resolve;
            })
        )
        .mockResolvedValue(undefined);

      provider.initialize();
      await provider.getEvents();

      const emit = (data: unknown) => {
        (listeners.get('obsidian-tasks-plugin:cache-update') ?? []).forEach(cb => cb(data));
      };

      // First update suspends inside processProviderUpdates
      emit({
        state: 'Warm',
        tasks: [
          {
            path: 'Daily.md',
            description: 'Initial task',
            taskLocation: { lineNumber: 0 },
            scheduledDate: { toDate: () => new Date('2026-05-02T00:00:00') },
            originalMarkdown: '- [ ] Initial task ⏳ 2026-05-02',
            isDone: false
          },
          {
            path: 'Daily.md',
            description: 'Task V2',
            taskLocation: { lineNumber: 1 },
            scheduledDate: { toDate: () => new Date('2026-05-03T00:00:00') },
            originalMarkdown: '- [ ] Task V2 ⏳ 2026-05-03',
            isDone: false
          }
        ]
      });

      // Second update arrives while first is still awaiting -> must be coalesced, NOT dropped!
      emit({
        state: 'Warm',
        tasks: [
          {
            path: 'Daily.md',
            description: 'Initial task',
            taskLocation: { lineNumber: 0 },
            scheduledDate: { toDate: () => new Date('2026-05-02T00:00:00') },
            originalMarkdown: '- [ ] Initial task ⏳ 2026-05-02',
            isDone: false
          },
          {
            path: 'Daily.md',
            description: 'Task V2',
            taskLocation: { lineNumber: 1 },
            scheduledDate: { toDate: () => new Date('2026-05-03T00:00:00') },
            originalMarkdown: '- [ ] Task V2 ⏳ 2026-05-03',
            isDone: false
          },
          {
            path: 'Daily.md',
            description: 'Task V3',
            taskLocation: { lineNumber: 2 },
            scheduledDate: { toDate: () => new Date('2026-05-04T00:00:00') },
            originalMarkdown: '- [ ] Task V3 ⏳ 2026-05-04',
            isDone: false
          }
        ]
      });

      resolveFirstUpdate();
      await new Promise(resolve => setTimeout(resolve, 0));
      await new Promise(resolve => setTimeout(resolve, 0));

      expect(mockPlugin.providerRegistry.processProviderUpdates).toHaveBeenCalledTimes(2);

      // Teardown detaches listener so subsequent broadcasts are ignored.
      provider.teardown();
      emit({ state: 'Warm', tasks: [] });
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(mockPlugin.providerRegistry.processProviderUpdates).toHaveBeenCalledTimes(2);
    });

    it('registers the live cache listener through the plugin lifecycle', () => {
      provider.initialize();

      expect(mockPlugin.app.workspace.on).toHaveBeenCalledWith(
        'obsidian-tasks-plugin:cache-update',
        expect.any(Function)
      );
      expect(mockPlugin.registerEvent).toHaveBeenCalledTimes(1);
    });

    it('gives single-time tasks a visible duration for week/time-grid views', async () => {
      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Daily.md',
                  description: 'Standup (09:00)',
                  taskLocation: { lineNumber: 0 },
                  scheduledDate: { toDate: () => new Date('2026-05-02T00:00:00') },
                  originalMarkdown: '- [ ] Standup (09:00) ⏳ 2026-05-02',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      const events = await provider.getEvents();

      expect(events[0][0]).toMatchObject({
        type: 'single',
        allDay: false,
        date: '2026-05-02',
        startTime: '09:00',
        endTime: '09:30'
      });
    });

    it('shows Tasks events only on the configured calendar display date field', async () => {
      mockPlugin.settings.tasksIntegration = {
        backlogDateTarget: 'scheduledDate',
        calendarDisplayDateTarget: 'dueDate',
        openEditModalAfterBacklogDrop: false,
        taskDisplayFormat: 'standard'
      };
      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Daily.md',
                  description: 'Scheduled only',
                  taskLocation: { lineNumber: 0 },
                  scheduledDate: { toDate: () => new Date('2026-05-02T00:00:00') },
                  originalMarkdown: '- [ ] Scheduled only ⏳ 2026-05-02',
                  isDone: false
                },
                {
                  path: 'Daily.md',
                  description: 'Due task',
                  taskLocation: { lineNumber: 1 },
                  scheduledDate: { toDate: () => new Date('2026-05-02T00:00:00') },
                  dueDate: { toDate: () => new Date('2026-05-04T00:00:00') },
                  originalMarkdown: '- [ ] Due task ⏳ 2026-05-02 📅 2026-05-04',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      const events = await provider.getEvents();

      expect(events).toHaveLength(1);
      expect(events[0][0]).toMatchObject({
        title: 'Due task',
        date: '2026-05-04'
      });
    });

    it('should reject creating events directly', async () => {
      const event = { title: 'Test Event', type: 'single', date: '2024-01-01' } as OFCEvent;

      await expect(provider.createEvent(event)).rejects.toThrow(
        'Full Calendar cannot create tasks directly. Please use the Tasks plugin modal or commands.'
      );
    });

    it('should reject recurring events for update', async () => {
      const handle = { persistentId: 'test::1' };
      const oldEvent = { title: 'Old', type: 'single' } as OFCEvent;
      const newEvent = { title: 'New', type: 'recurring' } as OFCEvent;

      await expect(provider.updateEvent(handle, oldEvent, newEvent)).rejects.toThrow(
        'Tasks provider can only update single, dated events.'
      );
    });

    it('should reject invalid handle format for delete', async () => {
      const handle = { persistentId: 'invalid-format' };

      await expect(provider.deleteEvent(handle)).rejects.toThrow(
        'Invalid task handle format. Expected "filePath::lineNumber".'
      );
    });

    it('should still reject instance overrides', async () => {
      const masterEvent = { title: 'Master' } as OFCEvent;
      const instanceDate = '2024-01-15';
      const newEventData = { title: 'Override' } as OFCEvent;

      await expect(
        provider.createInstanceOverride(masterEvent, instanceDate, newEventData)
      ).rejects.toThrow('Tasks provider does not support recurring event overrides.');
    });

    it('schedules backlog drops using the configured calendar display date field', async () => {
      const file = { path: 'Daily.md' };
      mockApp.getFileByPath.mockReturnValue(file);
      mockApp.rewrite.mockImplementation((_file: unknown, update: (content: string) => string) => {
        const updated = update('- [ ] Backlog task');
        expect(updated).toBe(`- [ ] Backlog task ${String.fromCodePoint(0x1f4c5)} 2026-05-02`);
        return Promise.resolve();
      });
      mockPlugin.settings.tasksIntegration = {
        backlogDateTarget: 'dueDate',
        calendarDisplayDateTarget: 'dueDate',
        openEditModalAfterBacklogDrop: false
      };
      const editTaskLineModal = jest.fn();
      mockPlugin.app.plugins = {
        plugins: {
          'obsidian-tasks-plugin': {
            apiV1: { editTaskLineModal }
          }
        }
      };
      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Daily.md',
                  description: 'Backlog task',
                  taskLocation: { lineNumber: 0 },
                  originalMarkdown: '- [ ] Backlog task',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      await provider.getUndatedTasks();
      await provider.getUndatedTasks();
      await provider.scheduleTask('Daily.md::0', new Date('2026-05-02T00:00:00'));

      expect(editTaskLineModal).not.toHaveBeenCalled();
      await expect(provider.getUndatedTasks()).resolves.toEqual([]);
    });

    it('removes rescheduled backlog tasks when backlog and calendar date fields differ', async () => {
      const file = { path: 'Daily.md' };
      mockApp.getFileByPath.mockReturnValue(file);
      mockApp.rewrite
        .mockImplementationOnce((_file: unknown, update: (content: string) => string) => {
          const updated = update('- [ ] Backlog task');
          expect(updated).toBe('- [ ] Backlog task ⏳ 2026-05-02 📅 2026-05-02');
          return Promise.resolve();
        })
        .mockImplementationOnce((_file: unknown, update: (content: string) => string) => {
          const updated = update('- [ ] Backlog task ⏳ 2026-05-02 📅 2026-05-02');
          expect(updated).toBe('- [ ] Backlog task');
          return Promise.resolve();
        })
        .mockImplementationOnce((_file: unknown, update: (content: string) => string) => {
          const updated = update('- [ ] Backlog task');
          expect(updated).toBe('- [ ] Backlog task ⏳ 2026-05-03 📅 2026-05-03');
          return Promise.resolve();
        });
      mockPlugin.settings.tasksIntegration = {
        backlogDateTarget: 'dueDate',
        calendarDisplayDateTarget: 'scheduledDate',
        openEditModalAfterBacklogDrop: false
      };
      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Daily.md',
                  description: 'Backlog task',
                  taskLocation: { lineNumber: 0 },
                  originalMarkdown: '- [ ] Backlog task',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      await provider.getUndatedTasks();
      await provider.getUndatedTasks();
      await provider.scheduleTask('Daily.md::0', new Date('2026-05-02T00:00:00'));
      await expect(provider.getUndatedTasks()).resolves.toEqual([]);

      await provider.unscheduleTask('Daily.md::0');
      await expect(provider.getUndatedTasks()).resolves.toEqual([
        expect.objectContaining({ title: 'Backlog task' })
      ]);

      await provider.scheduleTask('Daily.md::0', new Date('2026-05-03T00:00:00'));
      await expect(provider.getUndatedTasks()).resolves.toEqual([]);
    });

    it('returns scheduled tasks to the backlog by clearing the configured display date and time', async () => {
      const file = { path: 'Daily.md' };
      mockApp.getFileByPath.mockReturnValue(file);
      mockApp.rewrite.mockImplementation((_file: unknown, update: (content: string) => string) => {
        const updated = update('- [ ] Backlog task (9:00-10:00) 📅 2026-05-02');
        expect(updated).toBe('- [ ] Backlog task');
        return Promise.resolve();
      });
      mockPlugin.settings.tasksIntegration = {
        backlogDateTarget: 'dueDate',
        calendarDisplayDateTarget: 'dueDate',
        openEditModalAfterBacklogDrop: false,
        taskDisplayFormat: 'standard'
      };
      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Daily.md',
                  description: 'Backlog task (9:00-10:00)',
                  taskLocation: { lineNumber: 0 },
                  dueDate: { toDate: () => new Date('2026-05-02T00:00:00') },
                  originalMarkdown: '- [ ] Backlog task (9:00-10:00) 📅 2026-05-02',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      await provider.getEvents();
      await provider.unscheduleTask('Daily.md::0');

      await expect(provider.getUndatedTasks()).resolves.toEqual([
        expect.objectContaining({ title: 'Backlog task' })
      ]);
    });

    it('filters backlog tasks by the configured Tasks date field', async () => {
      mockPlugin.settings.tasksIntegration = {
        backlogDateTarget: 'dueDate',
        calendarDisplayDateTarget: 'scheduledDate',
        openEditModalAfterBacklogDrop: false
      };
      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Daily.md',
                  description: 'Scheduled only',
                  taskLocation: { lineNumber: 0 },
                  scheduledDate: { toDate: () => new Date('2026-05-02T00:00:00') },
                  originalMarkdown: '- [ ] Scheduled only ⏳ 2026-05-02',
                  isDone: false
                },
                {
                  path: 'Daily.md',
                  description: 'Has due date',
                  taskLocation: { lineNumber: 1 },
                  dueDate: { toDate: () => new Date('2026-05-03T00:00:00') },
                  originalMarkdown: '- [ ] Has due date 📅 2026-05-03',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      await expect(provider.getUndatedTasks()).resolves.toEqual([
        expect.objectContaining({ title: 'Scheduled only' })
      ]);
    });

    it('marks backlog tasks complete through the backlog checkbox action', async () => {
      const file = { path: 'Daily.md' };
      const completed = '- [x] Backlog task ✅ 2026-07-10';
      mockApp.getFileByPath.mockReturnValue(file);
      mockApp.rewrite.mockImplementation((_file: unknown, update: (content: string) => string) => {
        const updated = update('- [ ] Backlog task');
        expect(updated).toBe(completed);
        return Promise.resolve();
      });
      mockPlugin.app.plugins = {
        plugins: {
          'obsidian-tasks-plugin': {
            apiV1: { executeToggleTaskDoneCommand: jest.fn().mockReturnValue(completed) }
          }
        }
      };
      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Daily.md',
                  description: 'Backlog task',
                  taskLocation: { lineNumber: 0 },
                  originalMarkdown: '- [ ] Backlog task',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      await provider.getUndatedTasks();
      await expect(provider.setTaskBacklogItemComplete('Daily.md::0', true)).resolves.toBe(true);

      expect(mockPlugin.providerRegistry.refreshBacklogViews).toHaveBeenCalled();
      await expect(provider.getUndatedTasks()).resolves.toEqual([]);
    });

    it('deletes backlog tasks through the backlog context menu action', async () => {
      const file = { path: 'Daily.md' };
      mockApp.getFileByPath.mockReturnValue(file);
      mockApp.rewrite.mockImplementation((_file: unknown, update: (content: string) => string) => {
        const updated = update('- [ ] Backlog task');
        expect(updated).toBe('');
        return Promise.resolve();
      });
      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Daily.md',
                  description: 'Backlog task',
                  taskLocation: { lineNumber: 0 },
                  originalMarkdown: '- [ ] Backlog task',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      await provider.getUndatedTasks();
      await provider.deleteTaskBacklogItem('Daily.md::0');

      expect(mockPlugin.providerRegistry.refreshBacklogViews).toHaveBeenCalled();
      await expect(provider.getUndatedTasks()).resolves.toEqual([]);
    });

    it('opens the Tasks edit modal after backlog drops only when enabled', async () => {
      const file = { path: 'Daily.md' };
      mockApp.getFileByPath.mockReturnValue(file);
      let diskContent = '- [ ] Backlog task';
      mockApp.rewrite.mockImplementation((_file: unknown, update: (content: string) => string) => {
        diskContent = update(diskContent);
        return Promise.resolve();
      });
      mockPlugin.settings.tasksIntegration = {
        backlogDateTarget: 'scheduledDate',
        calendarDisplayDateTarget: 'scheduledDate',
        openEditModalAfterBacklogDrop: true
      };
      const editTaskLineModal = jest.fn().mockResolvedValue('- [ ] Backlog task edited');
      mockPlugin.app.plugins = {
        plugins: {
          'obsidian-tasks-plugin': {
            apiV1: { editTaskLineModal }
          }
        }
      };
      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Daily.md',
                  description: 'Backlog task',
                  taskLocation: { lineNumber: 0 },
                  originalMarkdown: '- [ ] Backlog task',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      await provider.getUndatedTasks();
      await provider.getUndatedTasks();
      await provider.scheduleTask('Daily.md::0', new Date('2026-05-02T00:00:00'));

      expect(editTaskLineModal).toHaveBeenCalledWith('- [ ] Backlog task ⏳ 2026-05-02');
    });

    it('updates timed Tasks events against the configured calendar display date field', async () => {
      const file = { path: 'Daily.md' };
      mockApp.getFileByPath.mockReturnValue(file);
      mockApp.rewrite.mockImplementation((_file: unknown, update: (content: string) => string) => {
        const updated = update('- [ ] Due task 📅 2026-05-03');
        expect(updated).toBe('- [ ] Due task (9:00-10:00) 📅 2026-05-05');
        return Promise.resolve();
      });
      mockPlugin.settings.tasksIntegration = {
        backlogDateTarget: 'scheduledDate',
        calendarDisplayDateTarget: 'dueDate',
        openEditModalAfterBacklogDrop: false,
        taskDisplayFormat: 'standard'
      };
      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Daily.md',
                  description: 'Due task',
                  taskLocation: { lineNumber: 0 },
                  dueDate: { toDate: () => new Date('2026-05-03T00:00:00') },
                  originalMarkdown: '- [ ] Due task 📅 2026-05-03',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      await provider.getEvents();
      await provider.updateEvent(
        { persistentId: 'Daily.md::0' },
        { type: 'single', title: 'Due task', date: '2026-05-03' } as OFCEvent,
        {
          type: 'single',
          title: 'Due task',
          allDay: false,
          date: '2026-05-05',
          startTime: '09:00',
          endTime: '10:00'
        } as OFCEvent
      );
    });

    it('writes day planner format when task display format is set to dayPlanner', async () => {
      const file = { path: 'Daily.md' };
      mockApp.getFileByPath.mockReturnValue(file);
      mockApp.rewrite.mockImplementation((_file: unknown, update: (content: string) => string) => {
        const updated = update('- [ ] Wellness - Task - edit 2 (5:00 AM-7:00 AM) ⏳ 2026-05-02');
        expect(updated).toBe('- [ ] 5:00 - 19:00 Wellness - Task - edit 2 ⏳ 2026-05-05');
        return Promise.resolve();
      });
      mockPlugin.settings.tasksIntegration = {
        backlogDateTarget: 'scheduledDate',
        calendarDisplayDateTarget: 'scheduledDate',
        openEditModalAfterBacklogDrop: false,
        taskDisplayFormat: 'dayPlanner'
      };
      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Daily.md',
                  description: 'Wellness - Task - edit 2 (5:00 AM-7:00 AM)',
                  taskLocation: { lineNumber: 0 },
                  scheduledDate: { toDate: () => new Date('2026-05-02T00:00:00') },
                  originalMarkdown:
                    '- [ ] Wellness - Task - edit 2 (5:00 AM-7:00 AM) ⏳ 2026-05-02',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      await provider.getEvents();
      await provider.updateEvent(
        { persistentId: 'Daily.md::0' },
        {
          type: 'single',
          title: 'Wellness - Task - edit 2',
          date: '2026-05-02',
          allDay: false,
          startTime: '05:00',
          endTime: '07:00'
        } as OFCEvent,
        {
          type: 'single',
          title: 'Wellness - Task - edit 2',
          allDay: false,
          date: '2026-05-05',
          startTime: '05:00',
          endTime: '19:00'
        } as OFCEvent
      );
    });

    describe('backlog scheduling onto time slots and all-day bar', () => {
      it('schedules backlog drops onto a concrete time slot with default 30-minute duration in dayPlanner format', async () => {
        const file = { path: 'Daily.md' };
        mockApp.getFileByPath.mockReturnValue(file);
        let updatedMarkdown = '';
        mockApp.rewrite.mockImplementation(
          (_file: unknown, update: (content: string) => string) => {
            updatedMarkdown = update('- [ ] Backlog task');
            return Promise.resolve();
          }
        );
        mockPlugin.settings.tasksIntegration = {
          backlogDateTarget: 'scheduledDate',
          calendarDisplayDateTarget: 'scheduledDate',
          openEditModalAfterBacklogDrop: false,
          taskDisplayFormat: 'dayPlanner'
        };
        mockPlugin.app.workspace.trigger.mockImplementation(
          (eventName: string, callback: (data: unknown) => void) => {
            if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
              callback({
                state: 'Warm',
                tasks: [
                  {
                    path: 'Daily.md',
                    description: 'Backlog task',
                    taskLocation: { lineNumber: 0 },
                    originalMarkdown: '- [ ] Backlog task',
                    isDone: false
                  }
                ]
              });
            }
          }
        );

        await provider.getUndatedTasks();
        await provider.scheduleTask('Daily.md::0', new Date('2026-11-17T22:00:00'), false);

        expect(updatedMarkdown).toBe('- [ ] 22:00 - 22:30 Backlog task ⏳ 2026-11-17');
        const events = await provider.getEvents();
        expect(events).toEqual([
          [
            expect.objectContaining({
              allDay: false,
              startTime: '22:00',
              endTime: '22:30',
              date: '2026-11-17'
            }),
            expect.anything()
          ]
        ]);
      });

      it('schedules backlog drops onto a concrete time slot in standard format', async () => {
        const file = { path: 'Daily.md' };
        mockApp.getFileByPath.mockReturnValue(file);
        let updatedMarkdown = '';
        mockApp.rewrite.mockImplementation(
          (_file: unknown, update: (content: string) => string) => {
            updatedMarkdown = update('- [ ] Backlog task');
            return Promise.resolve();
          }
        );
        mockPlugin.settings.tasksIntegration = {
          backlogDateTarget: 'scheduledDate',
          calendarDisplayDateTarget: 'scheduledDate',
          openEditModalAfterBacklogDrop: false,
          taskDisplayFormat: 'standard'
        };
        mockPlugin.app.workspace.trigger.mockImplementation(
          (eventName: string, callback: (data: unknown) => void) => {
            if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
              callback({
                state: 'Warm',
                tasks: [
                  {
                    path: 'Daily.md',
                    description: 'Backlog task',
                    taskLocation: { lineNumber: 0 },
                    originalMarkdown: '- [ ] Backlog task',
                    isDone: false
                  }
                ]
              });
            }
          }
        );

        await provider.getUndatedTasks();
        await provider.scheduleTask('Daily.md::0', new Date('2026-11-17T22:00:00'), false);

        expect(updatedMarkdown).toBe('- [ ] Backlog task (22:00-22:30) ⏳ 2026-11-17');
        const events = await provider.getEvents();
        expect(events).toEqual([
          [
            expect.objectContaining({
              allDay: false,
              startTime: '22:00',
              endTime: '22:30',
              date: '2026-11-17'
            }),
            expect.anything()
          ]
        ]);
      });

      it('preserves existing task duration when scheduling onto a time slot', async () => {
        const file = { path: 'Daily.md' };
        mockApp.getFileByPath.mockReturnValue(file);
        let updatedMarkdown = '';
        mockApp.rewrite.mockImplementation(
          (_file: unknown, update: (content: string) => string) => {
            updatedMarkdown = update('- [ ] Extended meeting (10:00-11:30)');
            return Promise.resolve();
          }
        );
        mockPlugin.settings.tasksIntegration = {
          backlogDateTarget: 'scheduledDate',
          calendarDisplayDateTarget: 'scheduledDate',
          openEditModalAfterBacklogDrop: false,
          taskDisplayFormat: 'standard'
        };
        mockPlugin.app.workspace.trigger.mockImplementation(
          (eventName: string, callback: (data: unknown) => void) => {
            if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
              callback({
                state: 'Warm',
                tasks: [
                  {
                    path: 'Daily.md',
                    description: 'Extended meeting (10:00-11:30)',
                    taskLocation: { lineNumber: 0 },
                    originalMarkdown: '- [ ] Extended meeting (10:00-11:30)',
                    isDone: false
                  }
                ]
              });
            }
          }
        );

        await provider.getUndatedTasks();
        // Dropped at 14:00. Prior duration was 90 minutes (10:00-11:30), so end time should be 15:30.
        await provider.scheduleTask('Daily.md::0', new Date('2026-11-17T14:00:00'), false);

        expect(updatedMarkdown).toBe('- [ ] Extended meeting (14:00-15:30) ⏳ 2026-11-17');
        const events = await provider.getEvents();
        expect(events).toEqual([
          [
            expect.objectContaining({
              allDay: false,
              startTime: '14:00',
              endTime: '15:30',
              date: '2026-11-17'
            }),
            expect.anything()
          ]
        ]);
      });

      it('schedules backlog drops onto all-day row keeping date-only format and stripping any prior time block', async () => {
        const file = { path: 'Daily.md' };
        mockApp.getFileByPath.mockReturnValue(file);
        let updatedMarkdown = '';
        mockApp.rewrite.mockImplementation(
          (_file: unknown, update: (content: string) => string) => {
            updatedMarkdown = update('- [ ] Task with old time (10:00)');
            return Promise.resolve();
          }
        );
        mockPlugin.settings.tasksIntegration = {
          backlogDateTarget: 'scheduledDate',
          calendarDisplayDateTarget: 'scheduledDate',
          openEditModalAfterBacklogDrop: false,
          taskDisplayFormat: 'standard'
        };
        mockPlugin.app.workspace.trigger.mockImplementation(
          (eventName: string, callback: (data: unknown) => void) => {
            if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
              callback({
                state: 'Warm',
                tasks: [
                  {
                    path: 'Daily.md',
                    description: 'Task with old time (10:00)',
                    taskLocation: { lineNumber: 0 },
                    originalMarkdown: '- [ ] Task with old time (10:00)',
                    isDone: false
                  }
                ]
              });
            }
          }
        );

        await provider.getUndatedTasks();
        await provider.scheduleTask('Daily.md::0', new Date('2026-11-17T00:00:00'), true);

        expect(updatedMarkdown).toBe('- [ ] Task with old time ⏳ 2026-11-17');
        const events = await provider.getEvents();
        expect(events).toEqual([
          [
            expect.objectContaining({
              allDay: true,
              date: '2026-11-17'
            }),
            expect.anything()
          ]
        ]);
      });

      it('reverts in-memory state if file rewrite fails during scheduling', async () => {
        const file = { path: 'Daily.md' };
        mockApp.getFileByPath.mockReturnValue(file);
        mockApp.rewrite.mockRejectedValue(new Error('Disk write failed'));
        mockPlugin.settings.tasksIntegration = {
          backlogDateTarget: 'scheduledDate',
          calendarDisplayDateTarget: 'scheduledDate',
          openEditModalAfterBacklogDrop: false,
          taskDisplayFormat: 'standard'
        };
        mockPlugin.app.workspace.trigger.mockImplementation(
          (eventName: string, callback: (data: unknown) => void) => {
            if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
              callback({
                state: 'Warm',
                tasks: [
                  {
                    path: 'Daily.md',
                    description: 'Backlog task',
                    taskLocation: { lineNumber: 0 },
                    originalMarkdown: '- [ ] Backlog task',
                    isDone: false
                  }
                ]
              });
            }
          }
        );

        await provider.getUndatedTasks();
        await expect(
          provider.scheduleTask('Daily.md::0', new Date('2026-11-17T22:00:00'), false)
        ).rejects.toThrow('Disk write failed');

        // Task should still be undated in provider
        const undated = await provider.getUndatedTasks();
        expect(undated).toHaveLength(1);
        expect(undated[0].title).toBe('Backlog task');
      });

      it('schedules backlog drops onto a concrete time slot with 12h format when timeFormat24h is false', async () => {
        const file = { path: 'Daily.md' };
        mockApp.getFileByPath.mockReturnValue(file);
        let updatedMarkdown = '';
        mockApp.rewrite.mockImplementation(
          (_file: unknown, update: (content: string) => string) => {
            updatedMarkdown = update('- [ ] Backlog task');
            return Promise.resolve();
          }
        );
        mockPlugin.settings.timeFormat24h = false;
        mockPlugin.settings.tasksIntegration = {
          backlogDateTarget: 'scheduledDate',
          calendarDisplayDateTarget: 'scheduledDate',
          openEditModalAfterBacklogDrop: false,
          taskDisplayFormat: 'standard'
        };
        mockPlugin.app.workspace.trigger.mockImplementation(
          (eventName: string, callback: (data: unknown) => void) => {
            if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
              callback({
                state: 'Warm',
                tasks: [
                  {
                    path: 'Daily.md',
                    description: 'Backlog task',
                    taskLocation: { lineNumber: 0 },
                    originalMarkdown: '- [ ] Backlog task',
                    isDone: false
                  }
                ]
              });
            }
          }
        );

        await provider.getUndatedTasks();
        await provider.scheduleTask('Daily.md::0', new Date('2026-11-17T14:00:00'), false);

        expect(updatedMarkdown).toBe('- [ ] Backlog task (2:00 PM-2:30 PM) ⏳ 2026-11-17');
        const events = await provider.getEvents();
        expect(events).toEqual([
          [
            expect.objectContaining({
              allDay: false,
              startTime: '14:00',
              endTime: '14:30',
              date: '2026-11-17'
            }),
            expect.anything()
          ]
        ]);
        // Reset 24h setting
        mockPlugin.settings.timeFormat24h = true;
      });

      it('schedules backlog drops respecting displayTimezone when configured', async () => {
        const file = { path: 'Daily.md' };
        mockApp.getFileByPath.mockReturnValue(file);
        let updatedMarkdown = '';
        mockApp.rewrite.mockImplementation(
          (_file: unknown, update: (content: string) => string) => {
            updatedMarkdown = update('- [ ] Backlog task');
            return Promise.resolve();
          }
        );
        mockPlugin.settings.timeFormat24h = true;
        mockPlugin.settings.displayTimezone = 'Asia/Tokyo';
        mockPlugin.settings.tasksIntegration = {
          backlogDateTarget: 'scheduledDate',
          calendarDisplayDateTarget: 'scheduledDate',
          openEditModalAfterBacklogDrop: false,
          taskDisplayFormat: 'standard'
        };
        mockPlugin.app.workspace.trigger.mockImplementation(
          (eventName: string, callback: (data: unknown) => void) => {
            if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
              callback({
                state: 'Warm',
                tasks: [
                  {
                    path: 'Daily.md',
                    description: 'Backlog task',
                    taskLocation: { lineNumber: 0 },
                    originalMarkdown: '- [ ] Backlog task',
                    isDone: false
                  }
                ]
              });
            }
          }
        );

        await provider.getUndatedTasks();
        // 2026-05-02T23:30:00Z in Asia/Tokyo is 2026-05-03 08:30:00
        await provider.scheduleTask('Daily.md::0', new Date('2026-05-02T23:30:00Z'), false);

        expect(updatedMarkdown).toBe('- [ ] Backlog task (8:30-9:00) ⏳ 2026-05-03');
        const events = await provider.getEvents();
        expect(events).toEqual([
          [
            expect.objectContaining({
              allDay: false,
              startTime: '08:30',
              endTime: '09:00',
              date: '2026-05-03'
            }),
            expect.anything()
          ]
        ]);
        // Reset displayTimezone
        mockPlugin.settings.displayTimezone = null;
      });

      it('updates in-memory start and end times when editTaskLineModal modifies a timed task in dayPlanner format', async () => {
        const file = { path: 'Daily.md' };
        mockApp.getFileByPath.mockReturnValue(file);
        mockApp.rewrite.mockResolvedValue(undefined);
        const editTaskLineModal = jest
          .fn()
          .mockResolvedValue('- [ ] 15:00 - 16:30 Modified backlog task ⏳ 2026-11-17');
        mockPlugin.app.plugins = {
          plugins: {
            'obsidian-tasks-plugin': {
              apiV1: { editTaskLineModal }
            }
          }
        };
        mockPlugin.settings.tasksIntegration = {
          backlogDateTarget: 'scheduledDate',
          calendarDisplayDateTarget: 'scheduledDate',
          openEditModalAfterBacklogDrop: true,
          taskDisplayFormat: 'dayPlanner'
        };
        mockPlugin.app.workspace.trigger.mockImplementation(
          (eventName: string, callback: (data: unknown) => void) => {
            if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
              callback({
                state: 'Warm',
                tasks: [
                  {
                    path: 'Daily.md',
                    description: 'Backlog task',
                    taskLocation: { lineNumber: 0 },
                    originalMarkdown: '- [ ] Backlog task',
                    isDone: false
                  }
                ]
              });
            }
          }
        );

        await provider.getUndatedTasks();
        await provider.scheduleTask('Daily.md::0', new Date('2026-11-17T14:00:00'), false);

        expect(editTaskLineModal).toHaveBeenCalledWith(
          '- [ ] 14:00 - 14:30 Backlog task ⏳ 2026-11-17'
        );
        const events = await provider.getEvents();
        expect(events).toEqual([
          [
            expect.objectContaining({
              allDay: false,
              startTime: '15:00',
              endTime: '16:30',
              date: '2026-11-17'
            }),
            expect.anything()
          ]
        ]);
      });
    });
  });

  describe('event handle generation', () => {
    it('should generate event handle from UID', () => {
      const event = {
        uid: 'test-file.md::5',
        title: 'Test Task'
      } as OFCEvent;

      const handle = provider.getEventHandle(event);

      expect(handle).not.toBeNull();
      expect(handle!.persistentId).toBe('test-file.md::5');
    });

    it('should return null for event without UID', () => {
      const event = {
        title: 'Test Task'
      } as OFCEvent;

      const handle = provider.getEventHandle(event);

      expect(handle).toBeNull();
    });
  });

  describe('constructor validation', () => {
    it('should throw error when ObsidianInterface is not provided', () => {
      const config: TasksProviderConfig = { id: 'tasks_1' };

      expect(() => {
        new TasksPluginProvider(config, mockPlugin as unknown as FullCalendarPlugin);
      }).toThrow('TasksPluginProvider requires an Obsidian app interface.');
    });
  });

  describe('global query filtering', () => {
    let tasksPluginSettings: { globalQuery: string };

    beforeEach(() => {
      const settingsObj = { globalQuery: '' };
      tasksPluginSettings = settingsObj;
      mockPlugin.app.plugins = {
        plugins: {
          'obsidian-tasks-plugin': {
            settings: settingsObj
          }
        }
      };
    });

    it('filters backlog tasks by path (positive and negative)', async () => {
      mockPlugin.settings.tasksIntegration.includeGlobalQueryInBacklog = true;
      tasksPluginSettings.globalQuery = 'path does not include Someday\npath includes Work';

      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Work/ProjectA.md',
                  description: 'Task 1',
                  taskLocation: { lineNumber: 0 },
                  originalMarkdown: '- [ ] Task 1',
                  isDone: false
                },
                {
                  path: 'Someday/ProjectB.md',
                  description: 'Task 2',
                  taskLocation: { lineNumber: 1 },
                  originalMarkdown: '- [ ] Task 2',
                  isDone: false
                },
                {
                  path: 'Archive/ProjectC.md',
                  description: 'Task 3',
                  taskLocation: { lineNumber: 2 },
                  originalMarkdown: '- [ ] Task 3',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      const tasks = await provider.getUndatedTasks();
      expect(tasks).toHaveLength(1);
      expect(tasks[0].title).toBe('Task 1');
    });

    it('filters backlog tasks by folder', async () => {
      mockPlugin.settings.tasksIntegration.includeGlobalQueryInBacklog = true;
      tasksPluginSettings.globalQuery = 'folder includes Projects';

      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Projects/ProjectA/task1.md',
                  description: 'Task 1',
                  taskLocation: { lineNumber: 0 },
                  originalMarkdown: '- [ ] Task 1',
                  isDone: false
                },
                {
                  path: 'Archive/task2.md',
                  description: 'Task 2',
                  taskLocation: { lineNumber: 1 },
                  originalMarkdown: '- [ ] Task 2',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      const tasks = await provider.getUndatedTasks();
      expect(tasks).toHaveLength(1);
      expect(tasks[0].title).toBe('Task 1');
    });

    it('filters backlog tasks by tags (with or without # prefix)', async () => {
      mockPlugin.settings.tasksIntegration.includeGlobalQueryInBacklog = true;
      tasksPluginSettings.globalQuery = 'tags include #wellness\ntags do not include #work';

      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Daily.md',
                  description: 'Task 1 #wellness',
                  taskLocation: { lineNumber: 0 },
                  originalMarkdown: '- [ ] Task 1 #wellness',
                  isDone: false
                },
                {
                  path: 'Daily.md',
                  description: 'Task 2 #wellness #work',
                  taskLocation: { lineNumber: 1 },
                  originalMarkdown: '- [ ] Task 2 #wellness #work',
                  isDone: false
                },
                {
                  path: 'Daily.md',
                  description: 'Task 3',
                  taskLocation: { lineNumber: 2 },
                  originalMarkdown: '- [ ] Task 3',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      const tasks = await provider.getUndatedTasks();
      expect(tasks).toHaveLength(1);
      expect(tasks[0].title).toBe('Task 1 #wellness');
    });

    it('filters backlog tasks by priority matches', async () => {
      mockPlugin.settings.tasksIntegration.includeGlobalQueryInBacklog = true;
      tasksPluginSettings.globalQuery = 'priority is high';

      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Daily.md',
                  description: 'Task 1 ⏫',
                  taskLocation: { lineNumber: 0 },
                  originalMarkdown: '- [ ] Task 1 ⏫',
                  isDone: false
                },
                {
                  path: 'Daily.md',
                  description: 'Task 2 🔽',
                  taskLocation: { lineNumber: 1 },
                  originalMarkdown: '- [ ] Task 2 🔽',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      const tasks = await provider.getUndatedTasks();
      expect(tasks).toHaveLength(1);
      expect(tasks[0].title).toBe('Task 1');
    });

    it('filters backlog tasks with regex matching', async () => {
      mockPlugin.settings.tasksIntegration.includeGlobalQueryInBacklog = true;
      tasksPluginSettings.globalQuery = 'description regex matches /wellness/i';

      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Daily.md',
                  description: 'Wellness - Task 1',
                  taskLocation: { lineNumber: 0 },
                  originalMarkdown: '- [ ] Wellness - Task 1',
                  isDone: false
                },
                {
                  path: 'Daily.md',
                  description: 'Regular Task 2',
                  taskLocation: { lineNumber: 1 },
                  originalMarkdown: '- [ ] Regular Task 2',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      const tasks = await provider.getUndatedTasks();
      expect(tasks).toHaveLength(1);
      expect(tasks[0].title).toBe('Wellness - Task 1');
    });

    it('ignores display-only or comment rules and still returns tasks', async () => {
      mockPlugin.settings.tasksIntegration.includeGlobalQueryInBacklog = true;
      tasksPluginSettings.globalQuery = '# This is a comment\nlimit 5\nexplain';

      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Daily.md',
                  description: 'Task 1',
                  taskLocation: { lineNumber: 0 },
                  originalMarkdown: '- [ ] Task 1',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      const tasks = await provider.getUndatedTasks();
      expect(tasks).toHaveLength(1);
    });

    it('returns all backlog tasks when includeGlobalQueryInBacklog is disabled', async () => {
      mockPlugin.settings.tasksIntegration.includeGlobalQueryInBacklog = false;
      tasksPluginSettings.globalQuery = 'path does not include Someday';

      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Someday/ProjectB.md',
                  description: 'Task 1',
                  taskLocation: { lineNumber: 0 },
                  originalMarkdown: '- [ ] Task 1',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      const tasks = await provider.getUndatedTasks();
      expect(tasks).toHaveLength(1);
    });

    it('filters backlog tasks by the dedicated backlog query without enabling the global query', async () => {
      mockPlugin.settings.tasksIntegration.includeGlobalQueryInBacklog = false;
      mockPlugin.settings.tasksIntegration.backlogQuery =
        'folder includes Projects\ntags do not include someday';
      tasksPluginSettings.globalQuery = 'path does not include Projects';

      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Projects/Active.md',
                  description: 'Task 1 #next',
                  taskLocation: { lineNumber: 0 },
                  originalMarkdown: '- [ ] Task 1 #next',
                  isDone: false
                },
                {
                  path: 'Projects/Someday.md',
                  description: 'Task 2 #someday',
                  taskLocation: { lineNumber: 1 },
                  originalMarkdown: '- [ ] Task 2 #someday',
                  isDone: false
                },
                {
                  path: 'Inbox.md',
                  description: 'Task 3 #next',
                  taskLocation: { lineNumber: 2 },
                  originalMarkdown: '- [ ] Task 3 #next',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      const tasks = await provider.getUndatedTasks();
      expect(tasks).toHaveLength(1);
      expect(tasks[0].title).toBe('Task 1 #next');
    });

    it('combines the dedicated backlog query with the global query using AND semantics', async () => {
      mockPlugin.settings.tasksIntegration.includeGlobalQueryInBacklog = true;
      mockPlugin.settings.tasksIntegration.backlogQuery = 'folder includes Projects';
      tasksPluginSettings.globalQuery = 'tags include next';

      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Projects/Active.md',
                  description: 'Task 1 #next',
                  taskLocation: { lineNumber: 0 },
                  originalMarkdown: '- [ ] Task 1 #next',
                  isDone: false
                },
                {
                  path: 'Projects/Waiting.md',
                  description: 'Task 2 #waiting',
                  taskLocation: { lineNumber: 1 },
                  originalMarkdown: '- [ ] Task 2 #waiting',
                  isDone: false
                },
                {
                  path: 'Inbox.md',
                  description: 'Task 3 #next',
                  taskLocation: { lineNumber: 2 },
                  originalMarkdown: '- [ ] Task 3 #next',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      const tasks = await provider.getUndatedTasks();
      expect(tasks).toHaveLength(1);
      expect(tasks[0].title).toBe('Task 1 #next');
    });

    it('settles pending cold-start getEvents() on teardown(), resets warm flags on onCacheReset(), and returns 1-based lineNumber in updateEvent', async () => {
      mockPlugin.app.workspace.trigger.mockImplementation(() => {});
      provider.onCacheReset();
      const pendingGetEvents = provider.getEvents();
      provider.teardown();
      await expect(pendingGetEvents).resolves.toEqual([]);

      // Warm up, then reset cache -> onCacheReset() clears warm state
      let requestCount = 0;
      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            requestCount++;
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Daily.md',
                  description: 'Scheduled task',
                  taskLocation: { lineNumber: 4 },
                  scheduledDate: { toDate: () => new Date('2026-05-02T00:00:00') },
                  originalMarkdown: '- [ ] Scheduled task ⏳ 2026-05-02',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      await provider.getEvents();
      expect(requestCount).toBe(1);
      provider.onCacheReset();
      await provider.getEvents();
      expect(requestCount).toBe(2);

      // updateEvent returns 1-based lineNumber matching _taskToOFCEvent
      mockApp.getFileByPath.mockReturnValue({ path: 'Daily.md' });
      mockApp.rewrite.mockResolvedValue(undefined);
      const loc = await provider.updateEvent(
        { persistentId: 'Daily.md::4' },
        {
          type: 'single',
          title: 'Scheduled task',
          date: '2026-05-02',
          endDate: null,
          allDay: true,
          uid: 'Daily.md::4'
        },
        {
          type: 'single',
          title: 'Scheduled task',
          date: '2026-05-03',
          endDate: null,
          allDay: true,
          uid: 'Daily.md::4'
        }
      );
      expect(loc).toEqual({ file: { path: 'Daily.md' }, lineNumber: 5 });
    });

    it('deleteEvent removes deleted task and shifts subsequent line numbers/IDs in allTasks', async () => {
      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Daily.md',
                  description: 'First task',
                  taskLocation: { lineNumber: 1 },
                  scheduledDate: { toDate: () => new Date('2026-05-02T00:00:00') },
                  originalMarkdown: '- [ ] First task ⏳ 2026-05-02',
                  isDone: false
                },
                {
                  path: 'Daily.md',
                  description: 'Second task',
                  taskLocation: { lineNumber: 2 },
                  scheduledDate: { toDate: () => new Date('2026-05-03T00:00:00') },
                  originalMarkdown: '- [ ] Second task ⏳ 2026-05-03',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      await provider.getEvents();
      mockApp.getFileByPath.mockReturnValue({ path: 'Daily.md' });
      mockApp.rewrite.mockResolvedValue(undefined);

      await provider.deleteEvent({ persistentId: 'Daily.md::1' });

      const eventsAfter = await provider.getEvents();
      expect(eventsAfter).toHaveLength(1);
      expect(eventsAfter[0][0].title).toBe('Second task');
      expect(eventsAfter[0][0].uid).toBe('Daily.md::1');
      expect(eventsAfter[0][1]?.lineNumber).toBe(2);
    });

    it('keeps scheduled task line intact when openEditModalAfterBacklogDrop is cancelled with empty string', async () => {
      PluginState.getSettings().tasksIntegration = {
        ...PluginState.getSettings().tasksIntegration,
        backlogDateTarget: 'scheduledDate',
        calendarDisplayDateTarget: 'scheduledDate',
        openEditModalAfterBacklogDrop: true
      };
      const editTaskLineModal = jest.fn().mockResolvedValue('');
      mockPlugin.app.plugins = {
        plugins: {
          'obsidian-tasks-plugin': {
            apiV1: { editTaskLineModal }
          }
        }
      };
      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Daily.md',
                  description: 'Backlog task',
                  taskLocation: { lineNumber: 0 },
                  originalMarkdown: '- [ ] Backlog task',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      let writtenContent = '- [ ] Backlog task';
      mockApp.getFileByPath.mockReturnValue({ path: 'Daily.md' });
      mockApp.rewrite.mockImplementation(
        async (_file: unknown, fn: (content: string) => string) => {
          writtenContent = fn(writtenContent);
        }
      );

      await provider.getUndatedTasks();
      await provider.scheduleTask('Daily.md::0', new Date('2026-05-02T00:00:00'));

      expect(editTaskLineModal).toHaveBeenCalledTimes(1);
      expect(writtenContent).toContain('- [ ] Backlog task ⏳ 2026-05-02');
    });

    it('preserves leading indentation when scheduling a nested task', async () => {
      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Daily.md',
                  description: 'Nested task',
                  taskLocation: { lineNumber: 0 },
                  originalMarkdown: '  - [ ] Nested task',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      let writtenContent = '  - [ ] Nested task';
      mockApp.getFileByPath.mockReturnValue({ path: 'Daily.md' });
      mockApp.rewrite.mockImplementation(
        async (_file: unknown, fn: (content: string) => string) => {
          writtenContent = fn(writtenContent);
        }
      );

      await provider.getUndatedTasks();
      await provider.scheduleTask('Daily.md::0', new Date('2026-05-02T00:00:00'));

      expect(writtenContent).toBe('  - [ ] Nested task ⏳ 2026-05-02');
    });

    it('syncs shifted subsequent dated task UIDs via cache.processProviderUpdates on deleteEvent', async () => {
      mockPlugin.app.workspace.trigger.mockImplementation(
        (eventName: string, callback: (data: unknown) => void) => {
          if (eventName === 'obsidian-tasks-plugin:request-cache-update') {
            callback({
              state: 'Warm',
              tasks: [
                {
                  path: 'Daily.md',
                  description: 'First task',
                  taskLocation: { lineNumber: 1 },
                  scheduledDate: { toDate: () => new Date('2026-05-02T00:00:00') },
                  originalMarkdown: '- [ ] First task ⏳ 2026-05-02',
                  isDone: false
                },
                {
                  path: 'Daily.md',
                  description: 'Second task',
                  taskLocation: { lineNumber: 2 },
                  scheduledDate: { toDate: () => new Date('2026-05-03T00:00:00') },
                  originalMarkdown: '- [ ] Second task ⏳ 2026-05-03',
                  isDone: false
                }
              ]
            });
          }
        }
      );

      const registrySpy = jest
        .spyOn(PluginState.getProviderRegistry(), 'processProviderUpdates')
        .mockResolvedValue(undefined);

      try {
        await provider.getEvents();
        mockApp.getFileByPath.mockReturnValue({ path: 'Daily.md' });
        mockApp.rewrite.mockResolvedValue(undefined);

        await provider.deleteEvent({ persistentId: 'Daily.md::1' });

        expect(registrySpy).toHaveBeenCalledTimes(1);
        const [sourceId, payload] = registrySpy.mock.calls[0] as [
          string,
          { updates: Array<{ persistentId?: string; event: { uid?: string; title?: string } }> }
        ];
        expect(sourceId).toBe('tasks_1');
        expect(payload.updates).toHaveLength(1);
        expect(payload.updates[0].persistentId).toBe('Daily.md::2');
        expect(payload.updates[0].event.uid).toBe('Daily.md::1');
        expect(payload.updates[0].event.title).toBe('Second task');
      } finally {
        registrySpy.mockRestore();
      }
    });
  });
});
