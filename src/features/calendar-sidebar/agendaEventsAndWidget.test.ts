jest.mock('../weather/Weather', () => ({
  fetchWeatherForecast: jest.fn().mockResolvedValue(null),
  formatTemp: jest.fn((t: number) => `${t}°`)
}));

import {
  expandStoredEventsInRange,
  getDayEndExclusive,
  getDayStart,
  getWeekBounds,
  type StoredCalendarItem
} from './agendaEvents';
import { SidebarStateStore } from './SidebarStateStore';
import { UpNextWeatherModule } from './modules/UpNextWeatherModule';
import { PluginState } from '../../core/PluginState';
import type EventCache from '../../core/EventCache';
import type { ProviderRegistry } from '../../providers/ProviderRegistry';
import type FullCalendarPlugin from '../../main';
import type { SidebarContext } from './types';
import { Component } from 'obsidian';
import { DEFAULT_SETTINGS, type FullCalendarSettings } from '../../types/settings';

function installObsidianDomHelpers(): void {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  if (!proto.empty) {
    proto.empty = function (this: HTMLElement) {
      this.innerHTML = '';
    };
  }
  if (!proto.addClass) {
    proto.addClass = function (this: HTMLElement, cls: string) {
      this.classList.add(cls);
    };
  }
  if (!proto.removeClass) {
    proto.removeClass = function (this: HTMLElement, cls: string) {
      this.classList.remove(cls);
    };
  }
  if (!proto.toggleClass) {
    proto.toggleClass = function (this: HTMLElement, cls: string, force?: boolean) {
      this.classList.toggle(cls, force);
    };
  }
  if (!proto.setText) {
    proto.setText = function (this: HTMLElement, val: string) {
      this.textContent = val;
    };
  }
  if (!proto.createEl) {
    proto.createEl = function (
      this: HTMLElement,
      tag: string,
      options?: { text?: string; cls?: string; attr?: Record<string, string> }
    ) {
      const el = document.createElement(tag);
      if (options?.text) el.textContent = options.text;
      if (options?.cls) el.className = options.cls;
      if (options?.attr) {
        for (const [k, v] of Object.entries(options.attr)) {
          el.setAttribute(k, v);
        }
      }
      this.appendChild(el);
      return el;
    };
  }
  if (!proto.createDiv) {
    proto.createDiv = function (this: HTMLElement, options?: { cls?: string; text?: string }) {
      return (this as unknown as { createEl: (t: string, o?: unknown) => HTMLElement }).createEl(
        'div',
        options
      );
    };
  }
  if (!proto.createSpan) {
    proto.createSpan = function (this: HTMLElement, options?: { cls?: string; text?: string }) {
      return (this as unknown as { createEl: (t: string, o?: unknown) => HTMLElement }).createEl(
        'span',
        options
      );
    };
  }
}

installObsidianDomHelpers();

const flushAsync = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise(resolve => window.setTimeout(resolve, 0));
};

describe('Sidebar agenda range expansion and week bounds', () => {
  const baseSettings: FullCalendarSettings = {
    ...DEFAULT_SETTINGS,
    displayTimezone: 'UTC'
  };

  it('computes Monday-first week bounds accurately for Friday Dec 4 2026', () => {
    const dec4 = new Date(2026, 11, 4); // Friday
    const { start, endExclusive, days } = getWeekBounds(dec4, 1);

    expect(start.getFullYear()).toBe(2026);
    expect(start.getMonth()).toBe(10); // November
    expect(start.getDate()).toBe(30); // Nov 30, 2026 (Monday)
    expect(endExclusive.getMonth()).toBe(11); // December
    expect(endExclusive.getDate()).toBe(7); // Dec 7, 2026
    expect(days).toHaveLength(7);
    expect(days[0].getDate()).toBe(30);
    expect(days[6].getDate()).toBe(6);
  });

  it('computes Sunday-first week bounds accurately', () => {
    const dec4 = new Date(2026, 11, 4); // Friday
    const { start, days } = getWeekBounds(dec4, 0);

    expect(start.getMonth()).toBe(10);
    expect(start.getDate()).toBe(29); // Sun Nov 29
    expect(days[6].getMonth()).toBe(11);
    expect(days[6].getDate()).toBe(5); // Sat Dec 5
  });

  it('expands single, multi-day, and recurring tasks for any arbitrary date range', () => {
    const items: StoredCalendarItem[] = [
      {
        id: 't1',
        calendarId: 'tasks_1',
        location: { path: 'Tasks/Задачи.md', lineNumber: 12 },
        event: {
          type: 'single',
          title: 'Submit thesis draft',
          date: '2026-12-20',
          endDate: null,
          allDay: true,
          completed: false
        }
      },
      {
        id: 't2',
        calendarId: 'tasks_1',
        location: { path: 'Tasks/Задачи.md', lineNumber: 15 },
        event: {
          type: 'single',
          title: 'Completed task',
          date: '2026-12-20',
          endDate: null,
          allDay: false,
          startTime: '14:00',
          endTime: '15:00',
          completed: '2026-12-20T14:30:00Z'
        }
      },
      {
        id: 'r1',
        calendarId: 'local_1',
        location: null,
        event: {
          type: 'recurring',
          title: 'Weekly sync',
          startRecur: '2026-12-01',
          endDate: null,
          daysOfWeek: ['F'],
          allDay: false,
          startTime: '10:00',
          endTime: '11:00',
          isTask: true,
          skipDates: []
        }
      }
    ];

    const dec20 = new Date(2026, 11, 20);
    const dayItems = expandStoredEventsInRange(
      items,
      getDayStart(dec20),
      getDayEndExclusive(dec20),
      baseSettings
    );

    expect(dayItems).toHaveLength(2);
    expect(dayItems[0].title).toBe('Submit thesis draft');
    expect(dayItems[0].isTask).toBe(true);
    expect(dayItems[0].completed).toBe(false);
    expect(dayItems[1].title).toBe('Completed task');
    expect(dayItems[1].completed).toBe(true);

    const { start: weekStart, endExclusive: weekEnd } = getWeekBounds(new Date(2026, 11, 4), 1);
    const weekItems = expandStoredEventsInRange(items, weekStart, weekEnd, baseSettings);
    expect(weekItems.some(i => i.title === 'Weekly sync')).toBe(true);
  });

  it('respects active workspace visibleCalendars filter', () => {
    const items: StoredCalendarItem[] = [
      {
        id: 'a',
        calendarId: 'tasks_1',
        location: null,
        event: {
          type: 'single',
          title: 'Visible task',
          date: '2026-12-04',
          endDate: null,
          allDay: true
        }
      },
      {
        id: 'b',
        calendarId: 'hidden_cal',
        location: null,
        event: {
          type: 'single',
          title: 'Hidden event',
          date: '2026-12-04',
          endDate: null,
          allDay: true
        }
      }
    ];

    const settingsWithWorkspace: FullCalendarSettings = {
      ...baseSettings,
      activeWorkspace: 'ws_1',
      workspaces: [
        {
          id: 'ws_1',
          name: 'Focus',
          visibleCalendars: ['tasks_1']
        }
      ]
    };

    const dec4 = new Date(2026, 11, 4);
    const filtered = expandStoredEventsInRange(
      items,
      getDayStart(dec4),
      getDayEndExclusive(dec4),
      settingsWithWorkspace
    );

    expect(filtered).toHaveLength(1);
    expect(filtered[0].title).toBe('Visible task');
  });
});

describe('UpNextWeatherModule widget interactions', () => {
  afterEach(() => {
    PluginState.clear();
  });

  it('switches between day and week scopes, toggles task checkboxes, and submits quick-add tasks', async () => {
    const selectedDay = new Date(2026, 11, 4);
    const storedItems: StoredCalendarItem[] = [
      {
        id: 'task_day',
        calendarId: 'tasks_1',
        location: { path: 'Tasks/Задачи.md', lineNumber: 4 },
        event: {
          type: 'single',
          title: 'Day review task',
          date: '2026-12-04',
          endDate: null,
          allDay: true,
          completed: false
        }
      },
      {
        id: 'task_week_later',
        calendarId: 'tasks_1',
        location: { path: 'Tasks/Задачи.md', lineNumber: 8 },
        event: {
          type: 'single',
          title: 'Sunday planning task',
          date: '2026-12-06',
          endDate: null,
          allDay: true,
          completed: false
        }
      }
    ];

    const toggleComplete = jest.fn().mockResolvedValue(true);
    const createTaskInNote = jest.fn().mockResolvedValue({
      id: 'created_1',
      title: 'Prepare slides',
      date: '2026-12-04',
      allDay: true
    });

    const mockTasksProvider = {
      type: 'tasks',
      toggleComplete,
      createTaskInNote
    };

    const settings: FullCalendarSettings = {
      ...DEFAULT_SETTINGS,
      displayTimezone: 'UTC',
      firstDay: 1,
      calendarSources: [
        {
          id: 'tasks_1',
          type: 'tasks',
          name: 'Obsidian Tasks',
          color: '#3b82f6'
        }
      ],
      tasksIntegration: {
        ...DEFAULT_SETTINGS.tasksIntegration,
        defaultTaskNotePath: 'Tasks/Задачи.md'
      }
    };

    PluginState.setSettings(settings);
    PluginState.setSaveSettings(jest.fn().mockResolvedValue(undefined));
    PluginState.setCache({
      store: {
        getAllEvents: () => storedItems,
        getEventDetails: (id: string) => {
          const found = storedItems.find(item => item.id === id);
          return found ? { calendarId: found.calendarId, event: found.event } : undefined;
        }
      }
    } as unknown as EventCache);
    PluginState.setProviderRegistry({
      getActiveProviders: () => [mockTasksProvider],
      getInstance: (calendarId: string) =>
        calendarId === 'tasks_1' ? mockTasksProvider : undefined
    } as unknown as ProviderRegistry);

    const mockPlugin = {
      app: {
        vault: {
          getMarkdownFiles: () => [{ path: 'Tasks/Задачи.md' }]
        },
        workspace: {
          getActiveFile: () => null
        }
      }
    } as unknown as FullCalendarPlugin;

    const containerEl = document.createElement('div');
    const store = new SidebarStateStore();
    const module = new UpNextWeatherModule(store);
    const context: SidebarContext = {
      plugin: mockPlugin,
      parentComponent: new Component(),
      calendarApi: () => null,
      sidebarContainerEl: containerEl,
      triggerResize: jest.fn(),
      gotoDate: jest.fn(),
      getActiveDate: () => selectedDay,
      getSelectedDate: () => selectedDay,
      onCreateTaskForDate: jest.fn()
    };

    module.mount(containerEl, context);
    await flushAsync();

    expect(containerEl.textContent).toContain('Day review task');
    expect(containerEl.textContent).not.toContain('Sunday planning task');

    // Toggle task completion checkbox
    const checkbox = containerEl.querySelector<HTMLInputElement>('.ofc-upnext-checkbox');
    expect(checkbox).not.toBeNull();
    if (checkbox) {
      checkbox.checked = true;
      checkbox.dispatchEvent(new Event('change'));
    }
    await flushAsync();
    expect(toggleComplete).toHaveBeenCalledWith('task_day', true);

    // Switch to Week scope -> shows full week grouped days including Sunday task
    const scopeBtns = containerEl.querySelectorAll<HTMLButtonElement>('.ofc-agenda-scope-btn');
    expect(scopeBtns).toHaveLength(2);
    scopeBtns[1].click();
    await flushAsync();

    expect(containerEl.querySelectorAll('.ofc-agenda-week-day-group')).toHaveLength(7);
    expect(containerEl.textContent).toContain('Day review task');
    expect(containerEl.textContent).toContain('Sunday planning task');

    // Open Quick Add form and verify note path + submit
    const addToggleBtn = containerEl.querySelector<HTMLButtonElement>('.ofc-agenda-add-toggle-btn');
    expect(addToggleBtn).not.toBeNull();
    addToggleBtn?.click();

    const quickAddHost = containerEl.querySelector('.ofc-agenda-quick-add-host');
    expect(quickAddHost?.classList.contains('is-hidden')).toBe(false);

    const titleInput = containerEl.querySelector<HTMLInputElement>('.ofc-agenda-quick-title-input');
    const noteInput = containerEl.querySelector<HTMLInputElement>('.ofc-agenda-quick-note-input');
    const form = containerEl.querySelector<HTMLFormElement>('.ofc-agenda-quick-add-form');
    if (!titleInput || !noteInput || !form) {
      throw new Error('Expected quick-add form controls to render');
    }
    expect(noteInput.value).toBe('Tasks/Задачи.md');

    titleInput.value = 'Prepare slides';
    titleInput.dispatchEvent(new Event('input'));

    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await flushAsync();

    expect(createTaskInNote).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Prepare slides',
        date: '2026-12-04',
        allDay: true,
        targetNotePath: 'Tasks/Задачи.md',
        syncToCache: true
      })
    );

    module.destroy();
  });
});
