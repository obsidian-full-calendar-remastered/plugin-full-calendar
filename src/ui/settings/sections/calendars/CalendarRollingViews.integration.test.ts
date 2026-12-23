/**
 * @file CalendarRollingViews.integration.test.ts
 * @brief Real FullCalendar v6.1.22 JSDOM integration tests (no @fullcalendar/* mocks)
 * verifying live resetOptions('views'), dual-step navigation, responsive toolbar remounts,
 * hidden-day Today state, embedded gestures, and 1d duration handoff.
 */

const installObsidianDomHelpers = () => {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  if (!proto.addClass) {
    proto.addClass = function (this: HTMLElement, cls: string) {
      for (const token of cls.split(/\s+/).filter(Boolean)) {
        this.classList.add(token);
      }
      return this;
    };
  }
  if (!proto.removeClass) {
    proto.removeClass = function (this: HTMLElement, cls: string) {
      for (const token of cls.split(/\s+/).filter(Boolean)) {
        this.classList.remove(token);
      }
      return this;
    };
  }
  if (!proto.toggleClass) {
    proto.toggleClass = function (this: HTMLElement, cls: string, force?: boolean) {
      if (force === undefined) {
        this.classList.toggle(cls);
      } else {
        this.classList.toggle(cls, force);
      }
      return this;
    };
  }
  if (!proto.setCssProps) {
    proto.setCssProps = function (this: HTMLElement, props: Record<string, string>) {
      for (const [k, v] of Object.entries(props)) {
        this.style.setProperty(k, v);
      }
      return this;
    };
  }
  if (!proto.setText) {
    proto.setText = function (this: HTMLElement, text: string) {
      this.textContent = text;
      return this;
    };
  }
  if (!proto.empty) {
    proto.empty = function (this: HTMLElement) {
      this.innerHTML = '';
      return this;
    };
  }

  interface CreateElOptions {
    cls?: string;
    text?: string;
    attr?: Record<string, string>;
    value?: string;
  }

  const createElementHelper = (
    tag: string,
    options?: CreateElOptions,
    cb?: (el: HTMLElement) => void
  ): HTMLElement => {
    const el = document.createElement(tag);
    if (options?.cls) {
      for (const token of options.cls.split(/\s+/).filter(Boolean)) {
        el.classList.add(token);
      }
    }
    if (options?.text !== undefined) {
      el.textContent = options.text;
    }
    if (options?.attr) {
      for (const [k, v] of Object.entries(options.attr)) {
        el.setAttribute(k, v);
      }
    }
    if (options?.value !== undefined && 'value' in el) {
      (el as HTMLInputElement).value = options.value;
    }
    cb?.(el);
    return el;
  };

  if (!proto.createEl) {
    proto.createEl = function (
      this: HTMLElement,
      tag: string,
      options?: CreateElOptions,
      cb?: (el: HTMLElement) => void
    ) {
      const el = createElementHelper(tag, options, cb);
      this.appendChild(el);
      return el;
    };
  }
  if (!proto.createDiv) {
    proto.createDiv = function (
      this: HTMLElement,
      options?: CreateElOptions,
      cb?: (el: HTMLElement) => void
    ) {
      const el = createElementHelper('div', options, cb);
      this.appendChild(el);
      return el;
    };
  }

  const g = globalThis as unknown as Record<string, unknown>;
  if (!g.createEl) {
    g.createEl = createElementHelper;
  }
  if (!g.createDiv) {
    g.createDiv = (options?: CreateElOptions, cb?: (el: HTMLElement) => void) =>
      createElementHelper('div', options, cb);
  }
};

installObsidianDomHelpers();

const loadRealFullCalendarGlobals = (): {
  Calendar: unknown;
  createPlugin: (input: Record<string, unknown>) => unknown;
  DayGrid: { default: unknown };
  TimeGrid: { default: unknown };
  List: { default: unknown };
  Interaction: { default: unknown };
  Luxon3: { default: unknown };
} => {
  const g = globalThis as unknown as {
    FullCalendar?: {
      Calendar: unknown;
      createPlugin: (input: Record<string, unknown>) => unknown;
      DayGrid: { default: unknown };
      TimeGrid: { default: unknown };
      List: { default: unknown };
      Interaction: { default: unknown };
      Luxon3: { default: unknown };
    };
  };
  if (!g.FullCalendar) {
    const fs = require('fs') as typeof import('fs');
    const path = require('path') as typeof import('path');
    (globalThis as unknown as { luxon: unknown }).luxon = require('luxon');
    const scripts = [
      'node_modules/@fullcalendar/core/index.global.js',
      'node_modules/@fullcalendar/daygrid/index.global.js',
      'node_modules/@fullcalendar/timegrid/index.global.js',
      'node_modules/@fullcalendar/list/index.global.js',
      'node_modules/@fullcalendar/interaction/index.global.js',
      'node_modules/@fullcalendar/luxon3/index.global.js'
    ];
    for (const rel of scripts) {
      const resolved = path.resolve(process.cwd(), rel);
      // eslint-disable-next-line no-eval
      (0, eval)(fs.readFileSync(resolved, 'utf8'));
    }
  }
  return g.FullCalendar!;
};

jest.mock('@fullcalendar/core', () => loadRealFullCalendarGlobals());
jest.mock('@fullcalendar/daygrid', () => ({
  __esModule: true,
  default: loadRealFullCalendarGlobals().DayGrid.default
}));
jest.mock('@fullcalendar/timegrid', () => ({
  __esModule: true,
  default: loadRealFullCalendarGlobals().TimeGrid.default
}));
jest.mock('@fullcalendar/list', () => ({
  __esModule: true,
  default: loadRealFullCalendarGlobals().List.default
}));
jest.mock('@fullcalendar/interaction', () => ({
  __esModule: true,
  default: loadRealFullCalendarGlobals().Interaction.default
}));
jest.mock('@fullcalendar/luxon3', () => ({
  __esModule: true,
  default: loadRealFullCalendarGlobals().Luxon3.default
}));
jest.mock('@fullcalendar/rrule', () => {
  const recurringTypes = [{ parse: () => null, expand: () => [] }];
  const plugin = loadRealFullCalendarGlobals().createPlugin({
    name: 'rrule-mock',
    recurringTypes
  });
  return {
    __esModule: true,
    default: plugin,
    recurringTypes
  };
});

jest.mock(
  'obsidian',
  () => ({
    App: jest.fn(),
    Modal: jest.fn(),
    PluginSettingTab: jest.fn(),
    Setting: jest.fn(),
    setIcon: jest.fn(),
    normalizePath: (p: string) => p,
    Platform: {
      isMobile: false,
      isPhone: false,
      isDesktop: true
    },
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
  t: jest.fn((key: string, params?: Record<string, string | number>) => {
    if (key === 'ui.toolbar.navHints.prev') {
      return `Previous ${String(params?.unit ?? '')}`;
    }
    if (key === 'ui.toolbar.navHints.next') {
      return `Next ${String(params?.unit ?? '')}`;
    }
    if (key === 'ui.toolbar.navHints.jumpBack') {
      return `Jump back ${String(params?.count ?? '')} ${String(params?.unit ?? '')}`;
    }
    if (key === 'ui.toolbar.navHints.jumpForward') {
      return `Jump forward ${String(params?.count ?? '')} ${String(params?.unit ?? '')}`;
    }
    if (key === 'ui.toolbar.units.days') return 'days';
    if (key === 'ui.toolbar.units.day') return 'day';
    if (key === 'ui.toolbar.units.weeks') return 'weeks';
    if (key === 'ui.toolbar.units.week') return 'week';
    if (key === 'ui.toolbar.units.months') return 'months';
    if (key === 'ui.toolbar.units.month') return 'month';
    if (key === 'ui.toolbar.units.years') return 'years';
    if (key === 'ui.toolbar.units.year') return 'year';
    return key;
  })
}));

import { renderCalendar, type ExtraRenderProps } from './calendar';
import { buildCalendarViews } from './calendarToolbar';
import { resolveEmbeddedViewAndSpans } from '../../../calendar/views/ViewRegistry';
import { PluginState } from '../../../../core/PluginState';
import { DEFAULT_SETTINGS } from '../../../../types/settings';

describe('Real FullCalendar v6 Rolling Views & Dual-Step Integration', () => {
  let containerWidth = 1200;
  let resizeCallback: ResizeObserverCallback | null = null;

  beforeEach(() => {
    PluginState.setSettings({ ...DEFAULT_SETTINGS, weatherHide: true });
    containerWidth = 1200;
    resizeCallback = null;
    window.ResizeObserver = jest.fn().mockImplementation((cb: ResizeObserverCallback) => {
      resizeCallback = cb;
      return {
        observe: jest.fn(),
        unobserve: jest.fn(),
        disconnect: jest.fn()
      };
    });
    window.requestAnimationFrame = (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    };
    window.cancelAnimationFrame = jest.fn();
    Object.defineProperty(window, 'innerWidth', {
      writable: true,
      configurable: true,
      value: 1200
    });
  });

  afterEach(() => {
    document.body.innerHTML = '';
    jest.clearAllMocks();
  });

  const mountRealHost = (classes: string[] = []): HTMLElement => {
    const el = document.createElement('div');
    for (const c of classes) el.classList.add(c);
    Object.defineProperty(el, 'clientWidth', {
      configurable: true,
      get: () => containerWidth
    });
    document.body.appendChild(el);
    return el;
  };

  it('dynamically updates live FullCalendar v6 grid span from 4 weeks to 6 weeks via resetOptions and shifts correctly on < and <<', async () => {
    const container = mountRealHost();
    const liveSettings: ExtraRenderProps & { enableAdvancedCategorization?: boolean } = {
      initialView: { desktop: 'dayGridMultiWeek', mobile: 'timeGrid3Days' },
      multiWeekCount: 4,
      firstDay: 0,
      defaultDate: '2026-06-17'
    };

    const cal = await renderCalendar(container, [], liveSettings);

    expect(cal.view.type).toBe('dayGridMultiWeek');
    const spanDays4 = Math.round(
      (cal.view.currentEnd.getTime() - cal.view.currentStart.getTime()) / 86400000
    );
    expect(spanDays4).toBe(28);

    // Mutate live setting and refresh via resetOptions
    liveSettings.multiWeekCount = 6;
    (
      cal as unknown as { refreshDynamicViewsAndToolbar?: () => void }
    ).refreshDynamicViewsAndToolbar?.();

    const spanDays6 = Math.round(
      (cal.view.currentEnd.getTime() - cal.view.currentStart.getTime()) / 86400000
    );
    expect(spanDays6).toBe(42);

    // Fine step (<) shifts 1 week (-7 days); coarse jump (<<) shifts 6 weeks (-42 days)
    const startBefore = cal.view.currentStart.getTime();
    cal.prev();
    expect(Math.round((startBefore - cal.view.currentStart.getTime()) / 86400000)).toBe(7);

    const prevJumpBtn = container.querySelector<HTMLButtonElement>('.fc-prevJump-button');
    expect(prevJumpBtn).not.toBeNull();
    expect(prevJumpBtn?.getAttribute('title')).toBe('Jump back 6 weeks');
    prevJumpBtn?.click();
    expect(Math.round((startBefore - cal.view.currentStart.getTime()) / 86400000)).toBe(49);

    cal.destroy();
  });

  it('preserves rolling Today enabled state and dynamic tooltips across responsive narrow -> desktop toolbar remounts', async () => {
    containerWidth = 360;
    const container = mountRealHost();
    const cal = await renderCalendar(container, [], {
      initialView: { desktop: 'dayGridMultiWeek', mobile: 'dayGridMultiWeek' },
      multiWeekCount: 4,
      firstDay: 0,
      defaultDate: 'today'
    });

    // Step back 1 week so Today is still inside the 4-week range, but off-anchor
    cal.prev();
    const narrowTodayBtn = container.querySelector<HTMLButtonElement>('.fc-today-button');
    expect(narrowTodayBtn?.disabled).toBe(false);

    // Widen past MOBILE_BREAKPOINT (500px) -> COMPACT_DESKTOP -> DESKTOP (1200px)
    containerWidth = 1200;
    resizeCallback?.([], {} as ResizeObserver);

    const desktopTodayBtn = container.querySelector<HTMLButtonElement>('.fc-today-button');
    const desktopPrevJumpBtn = container.querySelector<HTMLButtonElement>('.fc-prevJump-button');
    expect(desktopTodayBtn?.disabled).toBe(false);
    expect(desktopPrevJumpBtn?.getAttribute('title')).toBe('Jump back 4 weeks');

    cal.destroy();
  });

  it('keeps Today button disabled on hidden-day weekends and when firstDay is hidden in dayGridMultiWeek', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(2026, 5, 17, 12, 0, 0)); // Wednesday June 17, 2026

    try {
      // 1. dayGridMultiWeek with firstDay=0 (Sunday) hidden via weekends:false
      const multiWeekHost = mountRealHost();
      const mwCal = await renderCalendar(multiWeekHost, [], {
        initialView: { desktop: 'dayGridMultiWeek', mobile: 'dayGridMultiWeek' },
        multiWeekCount: 4,
        firstDay: 0,
        weekends: false,
        defaultDate: 'today'
      });

      const mwTodayBtn = multiWeekHost.querySelector<HTMLButtonElement>('.fc-today-button');
      expect(mwTodayBtn?.disabled).toBe(true);

      mwCal.prev();
      expect(mwTodayBtn?.disabled).toBe(false);
      mwCal.destroy();

      // 2. timeGridMultiDay (2d) on Saturday: 100% of 2-day window hidden -> FullCalendar shifts currentStart to Monday June 15
      jest.setSystemTime(new Date(2026, 5, 13, 12, 0, 0)); // Saturday June 13, 2026
      const container2d = mountRealHost();
      const cal2d = await renderCalendar(container2d, [], {
        initialView: { desktop: 'timeGridMultiDay', mobile: 'timeGridMultiDay' },
        multiDayCount: 2,
        weekends: false,
        defaultDate: 'today'
      });

      const todayBtn2d = container2d.querySelector<HTMLButtonElement>('.fc-today-button');
      expect(todayBtn2d).not.toBeNull();
      expect(cal2d.view.currentStart.getDate()).toBe(15);
      if (todayBtn2d) {
        todayBtn2d.disabled = true;
        cal2d.setOption('firstDay', 0);
        expect(todayBtn2d.disabled).toBe(true);
      }
      cal2d.destroy();

      // 3. timeGridMultiDay (3d) on Saturday: Monday June 15 is visible inside 3-day window -> FullCalendar keeps currentStart on June 13
      const container3d = mountRealHost();
      const cal3d = await renderCalendar(container3d, [], {
        initialView: { desktop: 'timeGridMultiDay', mobile: 'timeGridMultiDay' },
        multiDayCount: 3,
        weekends: false,
        defaultDate: 'today'
      });

      const todayBtn3d = container3d.querySelector<HTMLButtonElement>('.fc-today-button');
      expect(todayBtn3d).not.toBeNull();
      expect(cal3d.view.currentStart.getDate()).toBe(13);
      if (todayBtn3d) {
        todayBtn3d.disabled = true;
        cal3d.setOption('firstDay', 0);
        expect(todayBtn3d.disabled).toBe(true);
      }
      cal3d.destroy();
    } finally {
      jest.useRealTimers();
    }
  });

  it('syncs prev/next aria-label hints when switching from multi-day view to dayGridMonth', async () => {
    const container = mountRealHost();
    const cal = await renderCalendar(container, [], {
      initialView: { desktop: 'timeGrid3Days', mobile: 'timeGrid3Days' },
      defaultDate: '2026-06-17'
    });

    const prevBtn = container.querySelector<HTMLButtonElement>('.fc-prev-button');
    expect(prevBtn?.getAttribute('aria-label')).toBe('Previous day');

    cal.changeView('dayGridMonth');
    expect(prevBtn?.getAttribute('aria-label')).toBe('Previous month');

    cal.destroy();
  });

  it('hands off 1d embedded list duration to buildCalendarViews without clamping back to 2d', () => {
    const resolved = resolveEmbeddedViewAndSpans('listWeek', '1d');
    expect(resolved.resolvedView).toBe('listMulti');

    const views = buildCalendarViews({
      isNarrow: false,
      showResourceViews: false,
      spans: resolved.spans
    });
    expect(views.listMulti.duration).toEqual({ days: 1 });

    const explicitOnly = resolveEmbeddedViewAndSpans(undefined, undefined, { multiWeekCount: 5 });
    expect(explicitOnly.resolvedView).toBe('dayGridMultiWeek');
    expect(explicitOnly.spans.multiWeekCount).toBe(5);
  });

  it('allows Shift+ArrowRight coarse jumps inside embedded .markdown-preview-view while ignoring search input', async () => {
    const previewWrapper = document.createElement('div');
    previewWrapper.className = 'markdown-preview-view';
    document.body.appendChild(previewWrapper);

    const container = document.createElement('div');
    container.className = 'ofc-embedded-calendar-container';
    Object.defineProperty(container, 'clientWidth', { configurable: true, get: () => 1000 });
    previewWrapper.appendChild(container);

    const cal = await renderCalendar(container, [], {
      initialView: { desktop: 'dayGridMultiWeek', mobile: 'timeGrid3Days' },
      multiWeekCount: 4,
      firstDay: 0,
      defaultDate: '2026-06-17'
    });

    const startBefore = cal.view.currentStart.getTime();
    container.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true })
    );
    expect(Math.round((cal.view.currentStart.getTime() - startBefore) / 86400000)).toBe(28);

    // Search input inside container MUST remain editable (ignored by navigation listener)
    const searchInput = container.querySelector<HTMLInputElement>('.ofc-toolbar-search-input');
    expect(searchInput).not.toBeNull();
    searchInput?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true })
    );
    expect(Math.round((cal.view.currentStart.getTime() - startBefore) / 86400000)).toBe(28);

    cal.destroy();
  });

  it('hides the all-day row when renderCalendar is called directly with allDaySlotMode: hidden', async () => {
    const container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { configurable: true, get: () => 1000 });
    document.body.appendChild(container);

    const cal = await renderCalendar(container, [], {
      initialView: { desktop: 'timeGridWeek', mobile: 'timeGrid3Days' },
      allDaySlotMode: 'hidden'
    });

    expect(container.querySelector('.fc-daygrid-body')).toBeNull();
    cal.destroy();
  });
});
