jest.mock(
  'obsidian',
  () => {
    return {
      App: jest.fn(),
      Modal: jest.fn(),
      PluginSettingTab: jest.fn(),
      Setting: jest.fn(),
      normalizePath: (p: string) => p,
      Platform: {
        isMobile: false,
        isPhone: false,
        isDesktop: true
      },
      Menu: jest.fn().mockImplementation(() => {
        const mockMenuItems: { title: string; cb?: () => void }[] = [];
        interface MockMenuItem {
          setTitle: (t: string) => MockMenuItem;
          onClick: (fn: () => void) => MockMenuItem;
          setIcon: (i: string) => MockMenuItem;
        }
        const menu: {
          _items: { title: string; cb?: () => void }[];
          addItem: (cb: (item: MockMenuItem) => void) => typeof menu;
          addSeparator: () => typeof menu;
          showAtMouseEvent: jest.Mock;
        } = {
          _items: mockMenuItems,
          addItem: jest.fn((cb: (item: MockMenuItem) => void) => {
            const item: MockMenuItem = {
              setTitle: (title: string): MockMenuItem => {
                mockMenuItems.push({ title });
                return item;
              },
              onClick: (fn: () => void): MockMenuItem => {
                const last = mockMenuItems[mockMenuItems.length - 1];
                if (last) last.cb = fn;
                return item;
              },
              setIcon: jest.fn((): MockMenuItem => item)
            };
            cb(item);
            return menu;
          }),
          addSeparator: jest.fn(() => menu),
          showAtMouseEvent: jest.fn()
        };
        return menu;
      }),
      activeDocument: typeof document !== 'undefined' ? document : undefined
    };
  },
  { virtual: true }
);

jest.mock('../../../../features/i18n/i18n', () => ({
  i18n: { language: 'en' },
  t: jest.fn((key: string, params?: Record<string, string | number>) => {
    if (key === 'settings.viewOptions.month') return 'Month';
    if (key === 'settings.viewOptions.week') return 'Week';
    if (key === 'settings.viewOptions.day') return 'Day';
    if (key === 'settings.viewOptions.list') return 'List';
    if (key === 'settings.viewOptions.threeDays') return '3 Days';
    if (key === 'ui.toolbar.multiWeekOption') return `${String(params?.count ?? '')} Weeks`;
    if (key === 'ui.toolbar.multiDayOption') return `${String(params?.count ?? '')} Days`;
    return key;
  })
}));

import { Menu } from 'obsidian';
import {
  addViewOptionsToMenu,
  buildCalendarViews,
  buildCustomButtons,
  getToolbarLayout,
  syncRollingTodayButtonState
} from './calendarToolbar';
import { renderCalendar, type ExtraRenderProps } from './calendar';

interface MockCal {
  el: HTMLElement;
  options: {
    initialView?: string;
    datesSet?: (arg: { view: { activeStart: Date; activeEnd: Date; type: string } }) => void;
    [key: string]: unknown;
  };
  render: jest.Mock;
  destroy: jest.Mock;
  prev: jest.Mock;
  next: jest.Mock;
  incrementDate: jest.Mock;
  changeView: jest.Mock;
  setOption: jest.Mock;
  getEvents: jest.Mock;
  view: { type: string };
  refreshDynamicViewsAndToolbar?: () => void;
}

jest.mock('@fullcalendar/core', () => ({
  Calendar: jest.fn().mockImplementation((el: HTMLElement, options: Record<string, unknown>) => ({
    el,
    options,
    render: jest.fn(),
    destroy: jest.fn(),
    prev: jest.fn(),
    next: jest.fn(),
    incrementDate: jest.fn(),
    changeView: jest.fn(),
    setOption: jest.fn(),
    getEvents: jest.fn().mockReturnValue([]),
    view: { type: 'dayGridMultiWeek' }
  }))
}));
jest.mock('@fullcalendar/list', () => ({}));
jest.mock('@fullcalendar/rrule', () => ({
  __esModule: true,
  default: { recurringTypes: [{ expand: jest.fn() }] },
  recurringTypes: [{ expand: jest.fn() }]
}));
jest.mock('@fullcalendar/daygrid', () => ({}));
jest.mock('@fullcalendar/timegrid', () => ({}));
jest.mock('@fullcalendar/interaction', () => ({}));
jest.mock('@fullcalendar/luxon3', () => ({}));

describe('Dual-step toolbar & rolling views', () => {
  beforeEach(() => {
    window.ResizeObserver = jest.fn().mockImplementation(() => ({
      observe: jest.fn(),
      unobserve: jest.fn(),
      disconnect: jest.fn()
    }));
  });

  it('places prevJump and nextJump on desktop and compact-desktop while preserving narrow layout', () => {
    const desktop = getToolbarLayout(1200, {
      showResourceViews: false,
      customButtons: {
        workspace: { text: 'Workspace', click: jest.fn() },
        analysis: { text: 'Analysis', click: jest.fn() }
      }
    });
    expect(desktop.headerToolbar).toEqual({
      left: 'workspace prevJump,prev,today,navigate,next,nextJump search',
      center: 'title',
      right: 'analysis views'
    });

    const compact = getToolbarLayout(700, {
      showResourceViews: false,
      customButtons: { analysis: { text: 'Analysis', click: jest.fn() } }
    });
    expect(compact.headerToolbar).toEqual({
      left: 'prevJump,prev,today,next,nextJump search',
      center: 'title',
      right: 'analysis more'
    });

    const narrow = getToolbarLayout(360, { showResourceViews: false });
    expect(narrow.headerToolbar).toEqual({
      left: 'title',
      center: '',
      right: 'prev,today,next search more'
    });
  });

  it('expands compact-desktop breakpoint when keyboard hints are visible', () => {
    expect(getToolbarLayout(955, { showResourceViews: true, hintsVisible: false }).mode).toBe(
      'desktop'
    );
    expect(getToolbarLayout(955, { showResourceViews: true, hintsVisible: true }).mode).toBe(
      'compact-desktop'
    );
    expect(getToolbarLayout(1200, { showResourceViews: true, hintsVisible: true }).mode).toBe(
      'desktop'
    );
  });

  it('registers dayGridMultiWeek, timeGridMultiDay, timeGrid3Days, and listMulti with fine dateIncrement', () => {
    const views = buildCalendarViews({
      isNarrow: false,
      showResourceViews: true,
      spans: { multiWeekCount: 4, multiDayCount: 5, listSpan: { unit: 'day', count: 14 } }
    });

    expect(views.dayGridMultiWeek).toMatchObject({
      type: 'dayGrid',
      duration: { weeks: 4 },
      dateIncrement: { weeks: 1 }
    });
    expect(views.timeGridMultiDay).toMatchObject({
      type: 'timeGrid',
      duration: { days: 5 },
      dateIncrement: { days: 1 }
    });
    expect(views.timeGrid3Days).toMatchObject({
      type: 'timeGrid',
      duration: { days: 3 },
      dateIncrement: { days: 1 }
    });
    expect(views.listMulti).toMatchObject({
      type: 'list',
      duration: { days: 14 },
      dateIncrement: { days: 1 }
    });
  });

  it('keeps Views menu at standard 4 items by default and adds rolling views when configured', () => {
    const defaultMenu = new Menu() as unknown as Menu & { _items: { title: string }[] };
    addViewOptionsToMenu(defaultMenu, 'desktop', () => null);
    expect(defaultMenu._items.map(i => i.title)).toEqual(['Month', 'Week', 'Day', 'List']);

    const workspaceMenu = new Menu() as unknown as Menu & { _items: { title: string }[] };
    addViewOptionsToMenu(workspaceMenu, 'desktop', () => null, {
      spans: { multiWeekCount: 4, multiDayCount: 5 },
      initialView: { desktop: 'dayGridMultiWeek' }
    });
    expect(workspaceMenu._items.map(i => i.title)).toEqual([
      'Month',
      '4 Weeks',
      'Week',
      '5 Days',
      'Day',
      'List'
    ]);
  });

  it('invokes cal.incrementDate with view-aware coarse step on prevJump/nextJump and Shift+Arrow', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    const cal = (await renderCalendar(container, [], {
      initialView: { desktop: 'dayGridMultiWeek', mobile: 'timeGrid3Days' },
      multiWeekCount: 4
    })) as unknown as MockCal;

    const buttons = buildCustomButtons({
      showResourceViews: false,
      getToolbarMode: () => 'desktop',
      getCalendar: () => cal as unknown as never,
      getDateNavigation: () => null,
      containerEl: container,
      getSpans: () => ({ multiWeekCount: 4 })
    });

    expect(buttons.prevJump.icon).toBe('chevrons-left');
    expect(buttons.nextJump.icon).toBe('chevrons-right');

    buttons.prevJump.click(new MouseEvent('click'));
    expect(cal.incrementDate).toHaveBeenCalledWith({ weeks: -4 });

    buttons.nextJump.click(new MouseEvent('click'));
    expect(cal.incrementDate).toHaveBeenCalledWith({ weeks: 4 });

    cal.view.type = 'dayGridMonth';
    container.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true })
    );
    expect(cal.incrementDate).toHaveBeenCalledWith({ years: 1 });

    container.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(cal.prev).toHaveBeenCalledTimes(1);

    document.body.innerHTML = '';
  });

  it('falls back from resourceTimelineMulti when categorization is disabled', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    const cal = (await renderCalendar(container, [], {
      initialView: { desktop: 'resourceTimelineMulti', mobile: 'resourceTimelineMulti' },
      enableAdvancedCategorization: false
    })) as unknown as MockCal;

    expect(cal.options.initialView).toBe('timeGridWeek');
    document.body.innerHTML = '';
  });

  it('updates views and prevJump step dynamically when settings mutate in place', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    const liveSettings: ExtraRenderProps & { enableAdvancedCategorization?: boolean } = {
      initialView: { desktop: 'dayGridMultiWeek', mobile: 'timeGrid3Days' },
      multiWeekCount: 4
    };

    const cal = (await renderCalendar(container, [], liveSettings)) as unknown as MockCal;
    const customButtons = cal.options.customButtons as Record<string, { click: () => void }>;

    customButtons.prevJump.click();
    expect(cal.incrementDate).toHaveBeenLastCalledWith({ weeks: -4 });

    liveSettings.multiWeekCount = 6;
    cal.refreshDynamicViewsAndToolbar?.();

    const expectedDayGridMultiWeek: unknown = expect.objectContaining({
      duration: { weeks: 6 }
    });
    expect(cal.setOption).toHaveBeenCalledWith(
      'views',
      expect.objectContaining({
        dayGridMultiWeek: expectedDayGridMultiWeek
      })
    );
    customButtons.prevJump.click();
    expect(cal.incrementDate).toHaveBeenLastCalledWith({ weeks: -6 });

    document.body.innerHTML = '';
  });

  it('re-enables disabled Today button on rolling views when scrolled off current anchor', () => {
    const container = document.createElement('div');
    const todayBtn = document.createElement('button');
    todayBtn.className = 'fc-today-button';
    todayBtn.disabled = true;
    container.appendChild(todayBtn);

    const now = new Date(2026, 5, 17); // Wed June 17, 2026
    // Anchored to previous week (Sun June 7 instead of Sun June 14) -> should re-enable
    syncRollingTodayButtonState({
      containerEl: container,
      viewType: 'dayGridMultiWeek',
      currentStart: new Date(2026, 5, 7),
      spans: { multiWeekCount: 4 },
      firstDay: 0,
      now
    });
    expect(todayBtn.disabled).toBe(false);

    // Anchored to current week (Sun June 14) -> stays disabled
    todayBtn.disabled = true;
    syncRollingTodayButtonState({
      containerEl: container,
      viewType: 'dayGridMultiWeek',
      currentStart: new Date(2026, 5, 14),
      spans: { multiWeekCount: 4 },
      firstDay: 0,
      now
    });
    expect(todayBtn.disabled).toBe(true);
  });

  it('does not duplicate 3 Days in narrow Views menu when timeGridMultiDay (3d) is active', () => {
    const narrowMenu = new Menu() as unknown as Menu & { _items: { title: string }[] };
    const activeCal = { view: { type: 'timeGridMultiDay' } } as unknown as never;
    addViewOptionsToMenu(narrowMenu, 'narrow', () => activeCal, {
      spans: { multiDayCount: 3 },
      initialView: { mobile: 'timeGridMultiDay' }
    });
    const titles = narrowMenu._items.map(i => i.title);
    expect(titles.filter(t => t === '3 Days')).toHaveLength(1);
  });
});
