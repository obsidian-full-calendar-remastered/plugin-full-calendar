import fs from 'fs';
import path from 'path';

const mockPlatform = {
  isMobile: false,
  isPhone: false,
  isDesktop: true
};

jest.mock(
  'obsidian',
  () => ({
    App: jest.fn(),
    Modal: jest.fn(),
    PluginSettingTab: jest.fn(),
    Setting: jest.fn(),
    normalizePath: (p: string) => p,
    Platform: mockPlatform,
    ItemView: jest.fn(),
    WorkspaceLeaf: jest.fn(),
    TFile: jest.fn(),
    TFolder: jest.fn(),
    setIcon: jest.fn(),
    Menu: jest.fn().mockImplementation(() => ({
      addItem: jest.fn().mockReturnThis(),
      addSeparator: jest.fn().mockReturnThis(),
      showAtMouseEvent: jest.fn()
    })),
    activeDocument: typeof document !== 'undefined' ? document : undefined
  }),
  { virtual: true }
);

jest.mock('../../../../features/i18n/i18n', () => ({
  i18n: { language: 'en' },
  t: jest.fn().mockImplementation((key: string) => key)
}));

import { renderCalendar } from './calendar';
import { getToolbarLayout } from './calendarToolbar';
import { PluginState } from '../../../../core/PluginState';
import { DEFAULT_SETTINGS } from '../../../../types/settings';
import { setCssProps } from '../../../../utils/domUtils';

interface MockEvent {
  id: string;
  title: string;
  allDay: boolean;
  display?: string;
  start?: Date | null;
  end?: Date | null;
  startStr?: string;
  endStr?: string;
  backgroundColor?: string;
  borderColor?: string;
  extendedProps?: Record<string, unknown>;
}

interface MockCalendarOptions {
  datesSet?: (info: {
    view: {
      activeStart: Date;
      activeEnd: Date;
      currentStart?: Date;
      currentEnd?: Date;
      type: string;
    };
  }) => void;
  dateClick?: (info: {
    date: Date;
    dateStr?: string;
    dayEl: HTMLElement;
    jsEvent: MouseEvent;
    view: { type: string };
  }) => void;
  select?: (info: {
    start: Date;
    end: Date;
    startStr?: string;
    endStr?: string;
    allDay: boolean;
    jsEvent?: MouseEvent | null;
    view: { type: string; calendar: { unselect: () => void } };
  }) => void;
  eventsSet?: (events?: MockEvent[]) => void;
  headerToolbar?: unknown;
  footerToolbar?: unknown;
  [key: string]: unknown;
}

interface MockCalendarInstance {
  el: HTMLElement;
  options: MockCalendarOptions;
  render: jest.Mock;
  destroy: jest.Mock;
  updateSize: jest.Mock;
  setOption: jest.Mock;
  getEvents: jest.Mock<MockEvent[]>;
  refreshMobileAgenda?: () => void;
  view: {
    type: string;
    activeStart: Date;
    activeEnd: Date;
    currentStart: Date;
    currentEnd: Date;
  };
}

jest.mock('@fullcalendar/core', () => ({
  Calendar: jest.fn().mockImplementation((el: HTMLElement, options: MockCalendarOptions) => {
    const mockInstance: MockCalendarInstance = {
      el,
      options,
      render: jest.fn(),
      destroy: jest.fn(),
      updateSize: jest.fn(),
      setOption: jest.fn((key: string, val: unknown) => {
        options[key] = val;
      }),
      getEvents: jest.fn<MockEvent[], []>(() => []),
      view: {
        type: 'dayGridMonth',
        activeStart: new Date(2026, 10, 29),
        activeEnd: new Date(2027, 0, 3),
        currentStart: new Date(2026, 11, 1),
        currentEnd: new Date(2027, 0, 1)
      }
    };
    return mockInstance;
  })
}));

jest.mock('@fullcalendar/list', () => ({}));
jest.mock('@fullcalendar/rrule', () => {
  const plugin = { recurringTypes: [{ expand: jest.fn() }] };
  return {
    __esModule: true,
    default: plugin,
    recurringTypes: [{ expand: jest.fn() }]
  };
});
jest.mock('@fullcalendar/daygrid', () => ({}));
jest.mock('@fullcalendar/timegrid', () => ({}));
jest.mock('@fullcalendar/interaction', () => ({}));
jest.mock('@fullcalendar/luxon3', () => ({}));

describe('Mobile & Narrow Month View Layout (Issue #442)', () => {
  let shellEl: HTMLElement;
  let containerEl: HTMLElement;
  const resizeHolder: { cb: ResizeObserverCallback | null } = { cb: null };
  let containerWidth = 360;

  const setContainerWidth = (width: number) => {
    containerWidth = width;
    Object.defineProperty(containerEl, 'clientWidth', {
      configurable: true,
      get: () => containerWidth
    });
    containerEl.getBoundingClientRect = jest.fn(() => ({
      width: containerWidth,
      height: 600,
      top: 0,
      left: 0,
      right: containerWidth,
      bottom: 600,
      x: 0,
      y: 0,
      toJSON: () => ({})
    }));
  };

  beforeEach(() => {
    PluginState.setSettings({ ...DEFAULT_SETTINGS });
    mockPlatform.isMobile = false;
    mockPlatform.isPhone = false;
    mockPlatform.isDesktop = true;
    resizeHolder.cb = null;

    window.ResizeObserver = jest.fn().mockImplementation((cb: ResizeObserverCallback) => {
      resizeHolder.cb = cb;
      return {
        observe: jest.fn(),
        unobserve: jest.fn(),
        disconnect: jest.fn()
      };
    });

    Object.defineProperty(window, 'innerWidth', {
      writable: true,
      configurable: true,
      value: 1200
    });

    shellEl = document.createElement('div');
    shellEl.className = 'ofc-calendar-shell';
    containerEl = document.createElement('div');
    containerEl.className = 'ofc-calendar-fc-root';
    shellEl.appendChild(containerEl);
    document.body.appendChild(shellEl);
    setContainerWidth(360);
  });

  afterEach(() => {
    document.body.innerHTML = '';
    jest.clearAllMocks();
  });

  it('places narrow/mobile navigation and view-switcher controls in headerToolbar with no footerToolbar', () => {
    const layout = getToolbarLayout(360, { showResourceViews: false });
    expect(layout.mode).toBe('narrow');
    expect(layout.footerToolbar).toBe(false);
    expect(layout.headerToolbar).toEqual({
      left: 'title',
      center: '',
      right: 'prev,today,next search more'
    });
  });

  it('mounts FullCalendar and mobile agenda inside containerEl without polluting flex-row parent', async () => {
    mockPlatform.isPhone = true;
    mockPlatform.isMobile = true;

    const cal = (await renderCalendar(containerEl, [], {
      initialView: { desktop: 'dayGridMonth', mobile: 'dayGridMonth' }
    })) as unknown as MockCalendarInstance;

    // FullCalendar mounts inside dedicated .ofc-fc-mount child
    const mountEl = containerEl.querySelector(':scope > .ofc-fc-mount');
    expect(mountEl).not.toBeNull();
    expect(cal.el).toBe(mountEl);

    // Trigger datesSet for December 2026 month view (leading grid cell is Nov 29, month starts Dec 1)
    cal.options.datesSet?.({
      view: {
        type: 'dayGridMonth',
        activeStart: new Date(2026, 10, 29),
        activeEnd: new Date(2027, 0, 3),
        currentStart: new Date(2026, 11, 1),
        currentEnd: new Date(2027, 0, 1)
      }
    });

    // Agenda MUST live inside containerEl, NOT in shellEl (parentElement)
    expect(shellEl.querySelector(':scope > .ofc-mobile-agenda')).toBeNull();
    const agendaEl = containerEl.querySelector(':scope > .ofc-mobile-agenda');
    expect(agendaEl).not.toBeNull();
    expect(containerEl.classList.contains('ofc-calendar-render-host')).toBe(true);
    expect(containerEl.classList.contains('ofc-is-narrow')).toBe(true);
    expect(containerEl.classList.contains('ofc-mobile-agenda-open')).toBe(true);

    // Clean teardown removes mount, agenda, and host classes
    cal.destroy();
    expect(containerEl.querySelector('.ofc-fc-mount')).toBeNull();
    expect(containerEl.querySelector('.ofc-mobile-agenda')).toBeNull();
    expect(containerEl.classList.contains('ofc-mobile-agenda-open')).toBe(false);
  });

  it('renders agenda dots with kebab-case background-color and handles all-day, zero-duration, and async events', async () => {
    const cal = (await renderCalendar(containerEl, [], {
      forceNarrow: true,
      timeFormat24h: true,
      initialView: { desktop: 'dayGridMonth', mobile: 'dayGridMonth' }
    })) as unknown as MockCalendarInstance;

    // Add day cells to verify selected-day highlight
    const dec1Cell = document.createElement('div');
    dec1Cell.className = 'fc-daygrid-day';
    dec1Cell.setAttribute('data-date', '2026-12-01');
    const dec15Cell = document.createElement('div');
    dec15Cell.className = 'fc-daygrid-day';
    dec15Cell.setAttribute('data-date', '2026-12-15');
    cal.el.appendChild(dec1Cell);
    cal.el.appendChild(dec15Cell);

    // Initially empty before async events load
    cal.getEvents.mockReturnValue([]);
    cal.options.datesSet?.({
      view: {
        type: 'dayGridMonth',
        activeStart: new Date(2026, 10, 29),
        activeEnd: new Date(2027, 0, 3),
        currentStart: new Date(2026, 11, 1),
        currentEnd: new Date(2027, 0, 1)
      }
    });

    // User clicks Dec 15
    cal.options.dateClick?.({
      date: new Date(2026, 11, 15),
      dayEl: dec15Cell,
      jsEvent: new MouseEvent('click', { button: 0 }),
      view: { type: 'dayGridMonth' }
    });
    expect(dec15Cell.classList.contains('ofc-day-selected')).toBe(true);
    expect(containerEl.querySelector('.ofc-mobile-agenda-empty')?.textContent).toBe(
      'ui.agenda.noEvents'
    );

    // Async events arrive via eventsSet
    cal.getEvents.mockReturnValue([
      {
        id: 'all-day-null-end',
        title: 'All Day Deadline',
        allDay: true,
        start: new Date(2026, 11, 15, 0, 0, 0),
        end: null,
        startStr: '2026-12-15',
        backgroundColor: '#e74c3c'
      },
      {
        id: 'zero-duration',
        title: 'Midnight Reminder',
        allDay: false,
        start: new Date(2026, 11, 15, 0, 0, 0),
        end: null,
        backgroundColor: '#3498db'
      },
      {
        id: 'timed-event',
        title: 'Team Sync',
        allDay: false,
        start: new Date(2026, 11, 15, 15, 0, 0),
        end: new Date(2026, 11, 15, 16, 0, 0),
        backgroundColor: '#2ecc71'
      },
      {
        id: 'shadow-ignored',
        title: 'Shadow',
        allDay: false,
        start: new Date(2026, 11, 15, 10, 0, 0),
        end: new Date(2026, 11, 15, 11, 0, 0),
        extendedProps: { isShadow: true }
      },
      {
        id: 'ghost-ignored',
        title: 'Agent Ghost',
        allDay: false,
        start: new Date(2026, 11, 15, 12, 0, 0),
        end: new Date(2026, 11, 15, 13, 0, 0),
        extendedProps: { isAgentGhost: true }
      }
    ]);

    cal.options.eventsSet?.();

    const items = Array.from(containerEl.querySelectorAll<HTMLElement>('.ofc-mobile-agenda-item'));
    expect(items).toHaveLength(3);
    expect(items[0].querySelector('.ofc-mobile-agenda-item-title')?.textContent).toBe(
      'All Day Deadline'
    );
    expect(items[1].querySelector('.ofc-mobile-agenda-item-title')?.textContent).toBe(
      'Midnight Reminder'
    );
    expect(items[2].querySelector('.ofc-mobile-agenda-item-title')?.textContent).toBe('Team Sync');

    // Dot background-color is set via standard CSS kebab-case property
    const firstDot = items[0].querySelector<HTMLElement>('.ofc-mobile-agenda-item-dot');
    expect(firstDot?.style.getPropertyValue('background-color')).toBe('rgb(231, 76, 60)');

    // Switching away from month view hides the agenda
    cal.view.type = 'timeGridDay';
    cal.options.datesSet?.({
      view: {
        type: 'timeGridDay',
        activeStart: new Date(2026, 11, 15),
        activeEnd: new Date(2026, 11, 16)
      }
    });
    expect(containerEl.classList.contains('ofc-mobile-agenda-open')).toBe(false);
    expect(dec15Cell.classList.contains('ofc-day-selected')).toBe(false);
  });

  it('dynamically toggles narrow mode and mobile agenda when desktop pane resizes across breakpoint', async () => {
    // Start wide on desktop (1000px)
    setContainerWidth(1000);
    const cal = (await renderCalendar(containerEl, [], {
      initialView: { desktop: 'dayGridMonth', mobile: 'dayGridMonth' }
    })) as unknown as MockCalendarInstance;

    expect(containerEl.classList.contains('ofc-is-narrow')).toBe(false);
    cal.options.datesSet?.({
      view: {
        type: 'dayGridMonth',
        activeStart: new Date(2026, 10, 29),
        activeEnd: new Date(2027, 0, 3),
        currentStart: new Date(2026, 11, 1),
        currentEnd: new Date(2027, 0, 1)
      }
    });
    expect(containerEl.classList.contains('ofc-mobile-agenda-open')).toBe(false);

    // Resize into narrow desktop sidebar (360px)
    setContainerWidth(360);
    resizeHolder.cb?.([], {} as ResizeObserver);

    expect(containerEl.classList.contains('ofc-is-narrow')).toBe(true);
    expect(containerEl.classList.contains('ofc-mobile-agenda-open')).toBe(true);
    expect(cal.setOption).toHaveBeenCalledWith('headerToolbar', {
      left: 'title',
      center: '',
      right: 'prev,today,next search more'
    });
    expect(cal.setOption).toHaveBeenCalledWith('footerToolbar', false);

    // Resize back to wide desktop (1000px)
    setContainerWidth(1000);
    resizeHolder.cb?.([], {} as ResizeObserver);

    expect(containerEl.classList.contains('ofc-is-narrow')).toBe(false);
    expect(containerEl.classList.contains('ofc-mobile-agenda-open')).toBe(false);
  });

  it('uses FullCalendar v6 .fc-dayGridMonth-view selector instead of dead .fc-daygrid-month in calendar.css', () => {
    const cssPath = path.resolve(__dirname, '../../../calendar/styles/calendar.css');
    const css = fs.readFileSync(cssPath, 'utf8');
    expect(css).not.toContain('.fc-daygrid-month');
    expect(css).toContain('.fc-dayGridMonth-view');
    expect(css).toContain('.is-phone .ofc-calendar-view-container > .ofc-calendar-shell');
    expect(css).toContain('.ofc-month-day-dots');
    expect(css).toContain(
      '.is-phone .ofc-calendar-shell .ofc-calendar-fc-root:not(.ofc-mobile-agenda-open) .fc'
    );
  });

  it('suppresses unselected single-day click select in narrow month view while keeping multi-day drag and + button creation working', async () => {
    const selectMock = jest.fn().mockResolvedValue(undefined);
    const unselectMock = jest.fn();

    const cal = (await renderCalendar(containerEl, [], {
      forceNarrow: true,
      initialView: { desktop: 'dayGridMonth', mobile: 'dayGridMonth' },
      select: selectMock
    })) as unknown as MockCalendarInstance;

    cal.options.datesSet?.({
      view: {
        type: 'dayGridMonth',
        activeStart: new Date(2026, 10, 29),
        activeEnd: new Date(2027, 0, 3),
        currentStart: new Date(2026, 11, 1),
        currentEnd: new Date(2027, 0, 1)
      }
    });

    // Establish a deterministic selected day (Dec 10) first
    cal.options.dateClick?.({
      date: new Date(2026, 11, 10),
      dateStr: '2026-12-10',
      dayEl: document.createElement('div'),
      jsEvent: new MouseEvent('click', { button: 0 }),
      view: { type: 'dayGridMonth' }
    });
    expect(selectMock).not.toHaveBeenCalled();

    // Unselected single-day click (Dec 15) triggers select with jsEvent -> MUST be suppressed so agenda browsing works
    cal.options.select?.({
      start: new Date(2026, 11, 15),
      end: new Date(2026, 11, 16),
      startStr: '2026-12-15',
      endStr: '2026-12-16',
      allDay: true,
      jsEvent: new MouseEvent('mouseup'),
      view: { type: 'dayGridMonth', calendar: { unselect: unselectMock } }
    });
    expect(selectMock).not.toHaveBeenCalled();
    expect(unselectMock).toHaveBeenCalledTimes(1);

    // Paired mouse dateClick + select on an unselected day deduplicates via jsEvent and never opens modal
    const sharedUnselectedEvent = new MouseEvent('click', { button: 0 });
    cal.options.dateClick?.({
      date: new Date(2026, 11, 20),
      dateStr: '2026-12-20',
      dayEl: document.createElement('div'),
      jsEvent: sharedUnselectedEvent,
      view: { type: 'dayGridMonth' }
    });
    cal.options.select?.({
      start: new Date(2026, 11, 20),
      end: new Date(2026, 11, 21),
      startStr: '2026-12-20',
      endStr: '2026-12-21',
      allDay: true,
      jsEvent: sharedUnselectedEvent,
      view: { type: 'dayGridMonth', calendar: { unselect: unselectMock } }
    });
    expect(selectMock).not.toHaveBeenCalled();

    // Multi-day drag selection (Dec 9 -> Dec 10, exclusive end Dec 11) STILL triggers select
    cal.options.select?.({
      start: new Date(2026, 11, 9),
      end: new Date(2026, 11, 11),
      startStr: '2026-12-09',
      endStr: '2026-12-11',
      allDay: true,
      jsEvent: new MouseEvent('mouseup'),
      view: { type: 'dayGridMonth', calendar: { unselect: unselectMock } }
    });
    expect(selectMock).toHaveBeenCalledTimes(1);

    // Agenda header "+" button triggers select with 'mobileAgenda' and fresh Date instances on every click
    const addBtn = containerEl.querySelector<HTMLButtonElement>('.ofc-mobile-agenda-add-btn');
    expect(addBtn).not.toBeNull();
    addBtn?.click();
    addBtn?.click();
    expect(selectMock).toHaveBeenCalledTimes(3);
    const firstAddCall = selectMock.mock.calls[1] as [Date, Date, boolean, string];
    const secondAddCall = selectMock.mock.calls[2] as [Date, Date, boolean, string];
    expect(firstAddCall[3]).toBe('mobileAgenda');
    expect(secondAddCall[3]).toBe('mobileAgenda');
    expect(firstAddCall[0]).not.toBe(secondAddCall[0]);
    expect(firstAddCall[1]).not.toBe(secondAddCall[1]);
    expect(firstAddCall[1].getTime()).toBe(secondAddCall[1].getTime());
  });

  it('triggers select ONCE when clicking an already-selected day in narrow month view (mouse & touch)', async () => {
    const selectMock = jest.fn().mockResolvedValue(undefined);
    const unselectMock = jest.fn();

    const cal = (await renderCalendar(containerEl, [], {
      forceNarrow: true,
      initialView: { desktop: 'dayGridMonth', mobile: 'dayGridMonth' },
      select: selectMock
    })) as unknown as MockCalendarInstance;

    cal.options.datesSet?.({
      view: {
        type: 'dayGridMonth',
        activeStart: new Date(2026, 10, 29),
        activeEnd: new Date(2027, 0, 3),
        currentStart: new Date(2026, 11, 1),
        currentEnd: new Date(2027, 0, 1)
      }
    });

    // First click selects Dec 9 in agenda without creating an event
    cal.options.dateClick?.({
      date: new Date(2026, 11, 9),
      dateStr: '2026-12-09',
      dayEl: document.createElement('div'),
      jsEvent: new MouseEvent('click', { button: 0 }),
      view: { type: 'dayGridMonth' }
    });
    expect(selectMock).not.toHaveBeenCalled();

    // Second click on already-selected Dec 9 (paired mouse dateClick + select sharing jsEvent) fires select ONCE
    const sharedEvent = new MouseEvent('click', { button: 0 });
    cal.options.dateClick?.({
      date: new Date(2026, 11, 9),
      dateStr: '2026-12-09',
      dayEl: document.createElement('div'),
      jsEvent: sharedEvent,
      view: { type: 'dayGridMonth' }
    });
    cal.options.select?.({
      start: new Date(2026, 11, 9),
      end: new Date(2026, 11, 10),
      startStr: '2026-12-09',
      endStr: '2026-12-10',
      allDay: true,
      jsEvent: sharedEvent,
      view: { type: 'dayGridMonth', calendar: { unselect: unselectMock } }
    });
    expect(selectMock).toHaveBeenCalledTimes(1);
    const firstCall = selectMock.mock.calls[0] as [Date, Date, boolean, string];
    expect(firstCall[3]).toBe('dayGridMonth');
    expect(unselectMock).toHaveBeenCalledTimes(1);

    // Touch-only tap on already-selected Dec 9 (no select event emitted by FullCalendar) also fires select ONCE
    cal.options.dateClick?.({
      date: new Date(2026, 11, 9),
      dateStr: '2026-12-09',
      dayEl: document.createElement('div'),
      jsEvent: new Event('touchend') as unknown as MouseEvent,
      view: { type: 'dayGridMonth' }
    });
    expect(selectMock).toHaveBeenCalledTimes(2);
    const secondCall = selectMock.mock.calls[1] as [Date, Date, boolean, string];
    expect(secondCall[3]).toBe('dayGridMonth');
  });

  it('triggers select immediately for any day click when agenda is collapsed without uncollapsing', async () => {
    const selectMock = jest.fn().mockResolvedValue(undefined);
    const cal = (await renderCalendar(containerEl, [], {
      forceNarrow: true,
      initialView: { desktop: 'dayGridMonth', mobile: 'dayGridMonth' },
      select: selectMock
    })) as unknown as MockCalendarInstance;

    cal.options.datesSet?.({
      view: {
        type: 'dayGridMonth',
        activeStart: new Date(2026, 10, 29),
        activeEnd: new Date(2027, 0, 3),
        currentStart: new Date(2026, 11, 1),
        currentEnd: new Date(2027, 0, 1)
      }
    });

    const toggleBtn = containerEl.querySelector<HTMLButtonElement>('.ofc-mobile-agenda-toggle-btn');
    toggleBtn?.click();
    expect(containerEl.classList.contains('ofc-mobile-agenda-collapsed')).toBe(true);

    // Clicking a different day (Dec 22) while collapsed selects it AND fires select immediately
    const sharedEvent = new MouseEvent('click', { button: 0 });
    cal.options.dateClick?.({
      date: new Date(2026, 11, 22),
      dateStr: '2026-12-22',
      dayEl: document.createElement('div'),
      jsEvent: sharedEvent,
      view: { type: 'dayGridMonth' }
    });
    cal.options.select?.({
      start: new Date(2026, 11, 22),
      end: new Date(2026, 11, 23),
      startStr: '2026-12-22',
      endStr: '2026-12-23',
      allDay: true,
      jsEvent: sharedEvent,
      view: { type: 'dayGridMonth', calendar: { unselect: jest.fn() } }
    });

    expect(selectMock).toHaveBeenCalledTimes(1);
    const collapsedCall = selectMock.mock.calls[0] as [Date, Date, boolean, string];
    expect(collapsedCall[3]).toBe('dayGridMonth');
    expect(containerEl.classList.contains('ofc-mobile-agenda-collapsed')).toBe(true);
  });

  it('fires select on quick touch tap in wide tablet month view without double-firing', async () => {
    setContainerWidth(900);
    const selectMock = jest.fn().mockResolvedValue(undefined);
    const unselectMock = jest.fn();

    const cal = (await renderCalendar(containerEl, [], {
      initialView: { desktop: 'dayGridMonth', mobile: 'dayGridMonth' },
      select: selectMock
    })) as unknown as MockCalendarInstance;

    const touchEvent = new Event('touchend') as unknown as MouseEvent;
    cal.options.dateClick?.({
      date: new Date(2026, 11, 14),
      dateStr: '2026-12-14',
      dayEl: document.createElement('div'),
      jsEvent: touchEvent,
      view: { type: 'dayGridMonth' }
    });
    // Subsequent select with same jsEvent must be deduplicated
    cal.options.select?.({
      start: new Date(2026, 11, 14),
      end: new Date(2026, 11, 15),
      startStr: '2026-12-14',
      endStr: '2026-12-15',
      allDay: true,
      jsEvent: touchEvent,
      view: { type: 'dayGridMonth', calendar: { unselect: unselectMock } }
    });

    expect(selectMock).toHaveBeenCalledTimes(1);
    const tabletCall = selectMock.mock.calls[0] as [Date, Date, boolean, string];
    expect(tabletCall[3]).toBe('dayGridMonth');
    expect(unselectMock).toHaveBeenCalledTimes(1);
  });

  it('supports drag-to-resize, collapse/expand, keyboard control, localStorage persistence, and clean teardown', async () => {
    const store = new Map<string, string>();
    const mockPlugin = {
      app: {
        loadLocalStorage: jest.fn((key: string) => store.get(key) ?? null),
        saveLocalStorage: jest.fn((key: string, val: string) => {
          store.set(key, val);
        })
      }
    };
    const getPluginSpy = jest
      .spyOn(PluginState, 'getPlugin')
      .mockReturnValue(mockPlugin as unknown as ReturnType<typeof PluginState.getPlugin>);

    const rafCallbacks: FrameRequestCallback[] = [];
    const rafSpy = jest
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        rafCallbacks.push(cb);
        return rafCallbacks.length;
      });
    const cancelRafSpy = jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    try {
      const cal = (await renderCalendar(containerEl, [], {
        forceNarrow: true,
        initialView: { desktop: 'dayGridMonth', mobile: 'dayGridMonth' }
      })) as unknown as MockCalendarInstance;

      cal.options.datesSet?.({
        view: {
          type: 'dayGridMonth',
          activeStart: new Date(2026, 10, 29),
          activeEnd: new Date(2027, 0, 3),
          currentStart: new Date(2026, 11, 1),
          currentEnd: new Date(2027, 0, 1)
        }
      });

      const resizer = containerEl.querySelector<HTMLElement>('.ofc-mobile-agenda-resizer');
      const titleEl = containerEl.querySelector<HTMLElement>('.ofc-mobile-agenda-title');
      expect(resizer).not.toBeNull();
      expect(titleEl).not.toBeNull();

      // Drag to 70% height
      resizer?.dispatchEvent(
        Object.assign(
          new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }),
          {
            pointerId: 1,
            pointerType: 'mouse'
          }
        )
      );
      expect(document.body.classList.contains('ofc-agenda-is-resizing')).toBe(true);

      window.dispatchEvent(
        Object.assign(new MouseEvent('pointermove', { clientY: 420 }), { pointerId: 1 })
      );
      expect(containerEl.style.getPropertyValue('--ofc-month-split-pct')).toBe('70.00%');
      expect(containerEl.classList.contains('ofc-mobile-agenda-collapsed')).toBe(false);

      // Drag past collapse threshold (560 / 600 = 93.3%) -> collapses
      window.dispatchEvent(
        Object.assign(new MouseEvent('pointermove', { clientY: 560 }), { pointerId: 1 })
      );
      expect(containerEl.classList.contains('ofc-mobile-agenda-collapsed')).toBe(true);

      // Drag back up -> uncollapses
      window.dispatchEvent(
        Object.assign(new MouseEvent('pointermove', { clientY: 360 }), { pointerId: 1 })
      );
      expect(containerEl.classList.contains('ofc-mobile-agenda-collapsed')).toBe(false);
      expect(containerEl.style.getPropertyValue('--ofc-month-split-pct')).toBe('60.00%');

      // Pointer up persists layout to app.saveLocalStorage
      window.dispatchEvent(Object.assign(new MouseEvent('pointerup'), { pointerId: 1 }));
      expect(document.body.classList.contains('ofc-agenda-is-resizing')).toBe(false);
      expect(mockPlugin.app.saveLocalStorage).toHaveBeenCalled();

      // Flush RAF callbacks -> cal.updateSize called
      rafCallbacks.splice(0).forEach(cb => cb(0));
      expect(cal.updateSize).toHaveBeenCalled();

      // Double-click resizer toggles collapse
      resizer?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      expect(containerEl.classList.contains('ofc-mobile-agenda-collapsed')).toBe(true);
      expect(resizer?.getAttribute('aria-valuenow')).toBe('100');
      expect(titleEl?.getAttribute('role')).toBe('button');
      expect(titleEl?.getAttribute('tabindex')).toBe('0');

      // Clicking collapsed title expands
      titleEl?.click();
      expect(containerEl.classList.contains('ofc-mobile-agenda-collapsed')).toBe(false);
      expect(titleEl?.getAttribute('role')).toBeNull();
      expect(titleEl?.getAttribute('tabindex')).toBeNull();

      // Keyboard ArrowUp / ArrowDown / Enter
      resizer?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })
      );
      expect(containerEl.style.getPropertyValue('--ofc-month-split-pct')).toBe('55.00%');
      resizer?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      );
      expect(containerEl.classList.contains('ofc-mobile-agenda-collapsed')).toBe(true);

      // Destroy mid-drag cleans up body class and CSS variable
      resizer?.dispatchEvent(
        Object.assign(
          new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }),
          {
            pointerId: 2,
            pointerType: 'mouse'
          }
        )
      );
      expect(document.body.classList.contains('ofc-agenda-is-resizing')).toBe(true);
      cal.destroy();
      expect(document.body.classList.contains('ofc-agenda-is-resizing')).toBe(false);
      expect(containerEl.classList.contains('ofc-mobile-agenda-collapsed')).toBe(false);
      expect(containerEl.style.getPropertyValue('--ofc-month-split-pct')).toBe('');
    } finally {
      rafSpy.mockRestore();
      cancelRafSpy.mockRestore();
      getPluginSpy.mockRestore();
    }
  });

  it('ignores horizontal swipe navigation when touch starts on the agenda resizer', async () => {
    const nextMock = jest.fn();
    const cal = (await renderCalendar(containerEl, [], {
      forceNarrow: true,
      initialView: { desktop: 'dayGridMonth', mobile: 'dayGridMonth' }
    })) as unknown as MockCalendarInstance & { next?: jest.Mock };
    cal.next = nextMock;

    cal.options.datesSet?.({
      view: {
        type: 'dayGridMonth',
        activeStart: new Date(2026, 10, 29),
        activeEnd: new Date(2027, 0, 3),
        currentStart: new Date(2026, 11, 1),
        currentEnd: new Date(2027, 0, 1)
      }
    });

    const resizer = containerEl.querySelector<HTMLElement>('.ofc-mobile-agenda-resizer');
    expect(resizer).not.toBeNull();

    const makeTouchEvent = (type: string, x: number, y: number) => {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'touches', { value: [{ clientX: x, clientY: y }] });
      Object.defineProperty(ev, 'changedTouches', { value: [{ clientX: x, clientY: y }] });
      return ev;
    };

    resizer?.dispatchEvent(makeTouchEvent('touchstart', 200, 300));
    resizer?.dispatchEvent(makeTouchEvent('touchend', 80, 300));
    expect(nextMock).not.toHaveBeenCalled();
  });

  it('uses compact absolute dot strip and resizable/collapsible agenda rules in calendar.css', () => {
    const cssPath = path.resolve(__dirname, '../../../calendar/styles/calendar.css');
    const css = fs.readFileSync(cssPath, 'utf8');
    expect(css).toMatch(/\.fc-daygrid-day-frame\s*\{[^}]*padding-bottom:\s*10px/);
    expect(css).toMatch(/\.ofc-month-day-dots\s*\{[^}]*position:\s*absolute/);
    expect(css).toMatch(/\.ofc-month-day-dots\s*\{[^}]*flex-wrap:\s*nowrap/);
    expect(css).toMatch(/\.ofc-mobile-agenda-resizer\s*\{[^}]*touch-action:\s*none/);
    expect(css).toContain('.ofc-mobile-agenda-collapsed .ofc-mobile-agenda-list');
    expect(css).toContain('body.ofc-agenda-is-resizing');
  });

  it('renders dots on newly navigated month cells when agenda is already open', async () => {
    const cal = (await renderCalendar(containerEl, [], {
      forceNarrow: true,
      initialView: { desktop: 'dayGridMonth', mobile: 'dayGridMonth' }
    })) as unknown as MockCalendarInstance;

    const createCell = (dateStr: string) => {
      const cell = document.createElement('div');
      cell.className = 'fc-daygrid-day';
      cell.setAttribute('data-date', dateStr);
      const frame = document.createElement('div');
      frame.className = 'fc-daygrid-day-frame';
      cell.appendChild(frame);
      cal.el.appendChild(cell);
      return cell;
    };

    createCell('2026-12-05');
    cal.getEvents.mockReturnValue([
      {
        id: 'dec-ev',
        title: 'Dec Event',
        allDay: true,
        startStr: '2026-12-05',
        backgroundColor: '#3498db'
      },
      {
        id: 'jan-ev',
        title: 'Jan Event',
        allDay: true,
        startStr: '2027-01-12',
        backgroundColor: '#e74c3c'
      }
    ]);

    // Open agenda on December 2026
    cal.options.datesSet?.({
      view: {
        type: 'dayGridMonth',
        activeStart: new Date(2026, 10, 29),
        activeEnd: new Date(2027, 0, 3),
        currentStart: new Date(2026, 11, 1),
        currentEnd: new Date(2027, 0, 1)
      }
    });
    expect(
      cal.el.querySelectorAll('.fc-daygrid-day[data-date="2026-12-05"] .ofc-month-day-dot')
    ).toHaveLength(1);

    // Navigate to January 2027 while agenda is ALREADY open (replace DOM cells)
    cal.el.innerHTML = '';
    const jan12 = createCell('2027-01-12');
    cal.options.datesSet?.({
      view: {
        type: 'dayGridMonth',
        activeStart: new Date(2026, 11, 27),
        activeEnd: new Date(2027, 1, 7),
        currentStart: new Date(2027, 0, 1),
        currentEnd: new Date(2027, 1, 1)
      }
    });
    expect(jan12.querySelectorAll('.ofc-month-day-dot')).toHaveLength(1);
  });

  it('reuses existing dot DOM nodes on same-month day click and does not recreate toggle icon during drag', async () => {
    const obsidianMock = jest.requireMock<{ setIcon: jest.Mock }>('obsidian');
    obsidianMock.setIcon.mockClear();

    const cal = (await renderCalendar(containerEl, [], {
      forceNarrow: true,
      initialView: { desktop: 'dayGridMonth', mobile: 'dayGridMonth' }
    })) as unknown as MockCalendarInstance;

    const createCell = (dateStr: string) => {
      const cell = document.createElement('div');
      cell.className = 'fc-daygrid-day';
      cell.setAttribute('data-date', dateStr);
      const frame = document.createElement('div');
      frame.className = 'fc-daygrid-day-frame';
      cell.appendChild(frame);
      cal.el.appendChild(cell);
      return cell;
    };

    const dec10 = createCell('2026-12-10');
    const dec11 = createCell('2026-12-11');
    cal.getEvents.mockReturnValue([
      {
        id: 'e1',
        title: 'Event 1',
        allDay: true,
        startStr: '2026-12-10',
        backgroundColor: '#2ecc71'
      }
    ]);

    cal.options.datesSet?.({
      view: {
        type: 'dayGridMonth',
        activeStart: new Date(2026, 10, 29),
        activeEnd: new Date(2027, 0, 3),
        currentStart: new Date(2026, 11, 1),
        currentEnd: new Date(2027, 0, 1)
      }
    });

    const initialDotsEl = dec10.querySelector('.ofc-month-day-dots');
    expect(initialDotsEl).not.toBeNull();
    const initialDotSpan = dec10.querySelector('.ofc-month-day-dot');
    const iconCallsBeforeClickAndDrag = obsidianMock.setIcon.mock.calls.length;

    // Clicking another day in the same month moves selection without recreating dots DOM
    cal.options.dateClick?.({
      date: new Date(2026, 11, 11),
      dateStr: '2026-12-11',
      dayEl: dec11,
      jsEvent: new MouseEvent('click', { button: 0 }),
      view: { type: 'dayGridMonth' }
    });
    expect(dec11.classList.contains('ofc-day-selected')).toBe(true);
    expect(dec10.querySelector('.ofc-month-day-dots')).toBe(initialDotsEl);
    expect(dec10.querySelector('.ofc-month-day-dot')).toBe(initialDotSpan);

    // Dragging the resizer within expanded range does not recreate the toggle icon
    const resizer = containerEl.querySelector<HTMLElement>('.ofc-mobile-agenda-resizer');
    resizer?.dispatchEvent(
      Object.assign(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }), {
        pointerId: 7,
        pointerType: 'mouse'
      })
    );
    window.dispatchEvent(
      Object.assign(new MouseEvent('pointermove', { clientY: 380 }), { pointerId: 7 })
    );
    window.dispatchEvent(
      Object.assign(new MouseEvent('pointermove', { clientY: 410 }), { pointerId: 7 })
    );
    window.dispatchEvent(Object.assign(new MouseEvent('pointerup'), { pointerId: 7 }));

    expect(obsidianMock.setIcon.mock.calls.length).toBe(iconCallsBeforeClickAndDrag);
  });

  it('deduplicates reverse-order select before dateClick on an already-selected day', async () => {
    const selectMock = jest.fn().mockResolvedValue(undefined);
    const cal = (await renderCalendar(containerEl, [], {
      forceNarrow: true,
      initialView: { desktop: 'dayGridMonth', mobile: 'dayGridMonth' },
      select: selectMock
    })) as unknown as MockCalendarInstance;

    cal.options.datesSet?.({
      view: {
        type: 'dayGridMonth',
        activeStart: new Date(2026, 10, 29),
        activeEnd: new Date(2027, 0, 3),
        currentStart: new Date(2026, 11, 1),
        currentEnd: new Date(2027, 0, 1)
      }
    });

    // Select Dec 9 first
    cal.options.dateClick?.({
      date: new Date(2026, 11, 9),
      dateStr: '2026-12-09',
      dayEl: document.createElement('div'),
      jsEvent: new MouseEvent('click', { button: 0 }),
      view: { type: 'dayGridMonth' }
    });
    expect(selectMock).not.toHaveBeenCalled();

    // Reverse order: select fires before dateClick with the exact same jsEvent
    const sharedEvent = new MouseEvent('click', { button: 0 });
    cal.options.select?.({
      start: new Date(2026, 11, 9),
      end: new Date(2026, 11, 10),
      startStr: '2026-12-09',
      endStr: '2026-12-10',
      allDay: true,
      jsEvent: sharedEvent,
      view: { type: 'dayGridMonth', calendar: { unselect: jest.fn() } }
    });
    cal.options.dateClick?.({
      date: new Date(2026, 11, 9),
      dateStr: '2026-12-09',
      dayEl: document.createElement('div'),
      jsEvent: sharedEvent,
      view: { type: 'dayGridMonth' }
    });

    expect(selectMock).toHaveBeenCalledTimes(1);
  });

  it('renders custom per-day dots for multi-day events, caps at 4 with +, and respects search display=none', async () => {
    const cal = (await renderCalendar(containerEl, [], {
      forceNarrow: true,
      initialView: { desktop: 'dayGridMonth', mobile: 'dayGridMonth' }
    })) as unknown as MockCalendarInstance;

    const createCell = (dateStr: string) => {
      const cell = document.createElement('div');
      cell.className = 'fc-daygrid-day';
      cell.setAttribute('data-date', dateStr);
      const frame = document.createElement('div');
      frame.className = 'fc-daygrid-day-frame';
      cell.appendChild(frame);
      cal.el.appendChild(cell);
      return cell;
    };

    const dec10 = createCell('2026-12-10');
    const dec11 = createCell('2026-12-11');

    const events: MockEvent[] = [
      {
        id: 'multi',
        title: 'Conference',
        allDay: true,
        startStr: '2026-12-10',
        endStr: '2026-12-12',
        backgroundColor: '#e74c3c'
      },
      {
        id: 'e2',
        title: 'E2',
        allDay: true,
        startStr: '2026-12-10',
        backgroundColor: '#3498db'
      },
      {
        id: 'e3',
        title: 'E3',
        allDay: true,
        startStr: '2026-12-10',
        backgroundColor: '#2ecc71'
      },
      {
        id: 'e4',
        title: 'E4',
        allDay: true,
        startStr: '2026-12-10',
        backgroundColor: '#9b59b6'
      },
      {
        id: 'e5',
        title: 'E5',
        allDay: true,
        startStr: '2026-12-10',
        backgroundColor: '#f39c12'
      },
      {
        id: 'hidden-by-search',
        title: 'Filtered Out',
        allDay: true,
        display: 'none',
        startStr: '2026-12-11',
        backgroundColor: '#000000'
      }
    ];
    cal.getEvents.mockReturnValue(events);

    cal.options.datesSet?.({
      view: {
        type: 'dayGridMonth',
        activeStart: new Date(2026, 10, 29),
        activeEnd: new Date(2027, 0, 3),
        currentStart: new Date(2026, 11, 1),
        currentEnd: new Date(2027, 0, 1)
      }
    });

    // Dec 10 has 5 visible events -> 4 dots + '+' overflow marker
    expect(dec10.querySelectorAll('.ofc-month-day-dot')).toHaveLength(4);
    expect(dec10.querySelector('.ofc-month-day-dot-more')?.textContent).toBe('+');

    // Dec 11 has multi-day 'Conference' (day 2) only; 'hidden-by-search' is excluded
    expect(dec11.querySelectorAll('.ofc-month-day-dot')).toHaveLength(1);

    // Clicking Dec 11 shows only 'Conference' in agenda, not the search-hidden event
    cal.options.dateClick?.({
      date: new Date(2026, 11, 11),
      dateStr: '2026-12-11',
      dayEl: dec11,
      jsEvent: new MouseEvent('click', { button: 0 }),
      view: { type: 'dayGridMonth' }
    });
    const agendaTitles = Array.from(
      containerEl.querySelectorAll('.ofc-mobile-agenda-item-title')
    ).map(el => el.textContent);
    expect(agendaTitles).toEqual(['Conference']);

    // Search hides 'Conference' too -> refreshMobileAgenda removes dot and empties agenda
    events[0].display = 'none';
    cal.refreshMobileAgenda?.();
    expect(dec11.querySelectorAll('.ofc-month-day-dot')).toHaveLength(0);
    expect(containerEl.querySelector('.ofc-mobile-agenda-empty')?.textContent).toBe(
      'ui.agenda.noEvents'
    );
  });

  it('handles named display timezones and DST 23h/25h day boundaries accurately', async () => {
    const cal = (await renderCalendar(containerEl, [], {
      forceNarrow: true,
      timeZone: 'America/New_York',
      timeFormat24h: true,
      initialView: { desktop: 'dayGridMonth', mobile: 'dayGridMonth' }
    })) as unknown as MockCalendarInstance;

    // 2026-03-08 is Spring-Forward (23h day in America/New_York: 00:00 EST = 05:00Z, next midnight EDT = 2026-03-09T04:00Z)
    // 2026-11-01 is Fall-Back (25h day in America/New_York: 00:00 EDT = 04:00Z, next midnight EST = 2026-11-02T05:00Z)
    cal.getEvents.mockReturnValue([
      {
        id: 'next-day-after-spring-forward',
        title: 'March 9 Early Event',
        allDay: false,
        // 2026-03-09 00:30 EDT = 2026-03-09T04:30:00Z (would leak into Mar 8 if endOfDay = start + 24h!)
        start: new Date('2026-03-09T04:30:00Z'),
        end: new Date('2026-03-09T05:00:00Z')
      },
      {
        id: 'late-fall-back',
        title: 'Nov 1 Late Night Event',
        allDay: false,
        // 2026-11-01 23:30 EST = 2026-11-02T04:30:00Z (would be dropped if endOfDay = start + 24h!)
        start: new Date('2026-11-02T04:30:00Z'),
        end: new Date('2026-11-02T04:50:00Z')
      }
    ]);

    const dummyCell = document.createElement('div');
    cal.options.dateClick?.({
      date: new Date('2026-03-08T05:00:00Z'),
      dateStr: '2026-03-08',
      dayEl: dummyCell,
      jsEvent: new MouseEvent('click', { button: 0 }),
      view: { type: 'dayGridMonth' }
    });
    expect(containerEl.querySelector('.ofc-mobile-agenda-empty')?.textContent).toBe(
      'ui.agenda.noEvents'
    );

    cal.options.dateClick?.({
      date: new Date('2026-11-01T04:00:00Z'),
      dateStr: '2026-11-01',
      dayEl: dummyCell,
      jsEvent: new MouseEvent('click', { button: 0 }),
      view: { type: 'dayGridMonth' }
    });
    const titles = Array.from(containerEl.querySelectorAll('.ofc-mobile-agenda-item-title')).map(
      el => el.textContent
    );
    expect(titles).toEqual(['Nov 1 Late Night Event']);
    const timeText = containerEl.querySelector('.ofc-mobile-agenda-item-time')?.textContent ?? '';
    expect(timeText).toContain('23:30');
  });

  it('preserves custom workspace headerToolbar objects on resize and marks default embedded containers as auto-height', async () => {
    const embeddedEl = document.createElement('div');
    embeddedEl.className = 'ofc-embedded-calendar-container';
    shellEl.appendChild(embeddedEl);

    let embeddedWidth = 1000;
    Object.defineProperty(embeddedEl, 'clientWidth', {
      configurable: true,
      get: () => embeddedWidth
    });
    embeddedEl.getBoundingClientRect = jest.fn(() => ({
      width: embeddedWidth,
      height: 400,
      top: 0,
      left: 0,
      right: embeddedWidth,
      bottom: 400,
      x: 0,
      y: 0,
      toJSON: () => ({})
    }));

    const customHeader = { left: 'title', center: '', right: 'prev,next' };
    const cal = (await renderCalendar(embeddedEl, [], {
      headerToolbar: customHeader
    })) as unknown as MockCalendarInstance;

    expect(embeddedEl.classList.contains('ofc-calendar-height-auto')).toBe(true);

    embeddedWidth = 360;
    resizeHolder.cb?.([], {} as ResizeObserver);

    expect(cal.setOption).not.toHaveBeenCalledWith('headerToolbar', expect.anything());

    // Multi-view embedded container inside a fixed-height .ofc-layout-view-item must NOT get auto-height
    const multiItemEl = document.createElement('div');
    multiItemEl.className = 'ofc-layout-view-item';
    setCssProps(multiItemEl, { height: '500px' });
    const nestedEmbedEl = document.createElement('div');
    nestedEmbedEl.className = 'ofc-embedded-calendar-container';
    multiItemEl.appendChild(nestedEmbedEl);
    shellEl.appendChild(multiItemEl);

    await renderCalendar(nestedEmbedEl, [], {});
    expect(nestedEmbedEl.classList.contains('ofc-calendar-height-auto')).toBe(false);
  });

  it('renders event locations inside mobile agenda items, stops row click on URL links, and preserves row click on plain text', async () => {
    const eventClick = jest.fn();
    const openSpy = jest.spyOn(window, 'open').mockImplementation(() => null);
    mockPlatform.isMobile = true;

    try {
      const cal = (await renderCalendar(containerEl, [], {
        forceNarrow: true,
        initialView: { desktop: 'dayGridMonth', mobile: 'dayGridMonth' },
        eventClick
      })) as unknown as MockCalendarInstance;

      cal.getEvents.mockReturnValue([
        {
          id: 'loc-1',
          title: 'Lunch',
          allDay: false,
          start: new Date(2026, 11, 8, 12, 0),
          end: new Date(2026, 11, 8, 13, 0),
          extendedProps: { location: 'Main Street 3' }
        },
        {
          id: 'loc-2',
          title: 'Standup',
          allDay: false,
          start: new Date(2026, 11, 8, 14, 0),
          end: new Date(2026, 11, 8, 14, 30),
          extendedProps: { location: 'https://meet.google.com/abc-def' }
        },
        {
          id: 'loc-3',
          title: 'Focus Block',
          allDay: false,
          start: new Date(2026, 11, 8, 15, 0),
          end: new Date(2026, 11, 8, 16, 0),
          extendedProps: {}
        }
      ]);

      cal.options.dateClick?.({
        date: new Date(2026, 11, 8),
        dateStr: '2026-12-08',
        dayEl: document.createElement('div'),
        jsEvent: new MouseEvent('click', { button: 0 }),
        view: { type: 'dayGridMonth' }
      });

      const items = Array.from(
        containerEl.querySelectorAll<HTMLElement>('.ofc-mobile-agenda-item')
      );
      expect(items).toHaveLength(3);

      const plainLocText = items[0].querySelector(
        '.ofc-mobile-agenda-item-location .ofc-event-location-text'
      );
      expect(plainLocText?.textContent).toBe('Main Street 3');
      plainLocText?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      expect(eventClick).toHaveBeenCalledTimes(1);

      const urlLink = items[1].querySelector<HTMLAnchorElement>(
        '.ofc-mobile-agenda-item-location a.ofc-event-location-link'
      );
      expect(urlLink?.getAttribute('href')).toBe('https://meet.google.com/abc-def');
      const linkClick = new MouseEvent('click', { bubbles: true, cancelable: true });
      urlLink?.dispatchEvent(linkClick);
      expect(linkClick.defaultPrevented).toBe(true);
      expect(openSpy).toHaveBeenCalledWith('https://meet.google.com/abc-def');
      expect(eventClick).toHaveBeenCalledTimes(1);

      expect(items[2].querySelector('.ofc-mobile-agenda-item-location')).toBeNull();
    } finally {
      openSpy.mockRestore();
    }
  });
});
