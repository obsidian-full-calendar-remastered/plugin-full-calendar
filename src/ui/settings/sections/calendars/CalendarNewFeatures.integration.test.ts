/**
 * @file CalendarNewFeatures.integration.test.ts
 * @brief Real FullCalendar v6.1.22 JSDOM integration tests verifying locale switching (#465),
 *   ended timed event dimming (#464), weekNumbers (#363), and slot/snap options (#302/#422).
 */

const installDomHelpers = () => {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  if (!proto.addClass) {
    proto.addClass = function (this: HTMLElement, cls: string) {
      for (const token of cls.split(/\s+/).filter(Boolean)) this.classList.add(token);
      return this;
    };
  }
  if (!proto.removeClass) {
    proto.removeClass = function (this: HTMLElement, cls: string) {
      for (const token of cls.split(/\s+/).filter(Boolean)) this.classList.remove(token);
      return this;
    };
  }
  if (!proto.toggleClass) {
    proto.toggleClass = function (this: HTMLElement, cls: string, force?: boolean) {
      this.classList.toggle(cls, force);
      return this;
    };
  }
  if (!proto.setCssProps) {
    proto.setCssProps = function (this: HTMLElement, props: Record<string, string>) {
      for (const [k, v] of Object.entries(props)) this.style.setProperty(k, v);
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

  interface Opts {
    cls?: string;
    text?: string;
    attr?: Record<string, string>;
    value?: string;
  }
  const makeEl = (tag: string, options?: Opts, cb?: (el: HTMLElement) => void): HTMLElement => {
    const el = document.createElement(tag);
    if (options?.cls) {
      for (const token of options.cls.split(/\s+/).filter(Boolean)) el.classList.add(token);
    }
    if (options?.text !== undefined) el.textContent = options.text;
    if (options?.attr) {
      for (const [k, v] of Object.entries(options.attr)) el.setAttribute(k, String(v));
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
      opts?: Opts,
      cb?: (e: HTMLElement) => void
    ) {
      const el = makeEl(tag, opts, cb);
      this.appendChild(el);
      return el;
    };
  }
  if (!proto.createDiv) {
    proto.createDiv = function (this: HTMLElement, opts?: Opts, cb?: (e: HTMLElement) => void) {
      const el = makeEl('div', opts, cb);
      this.appendChild(el);
      return el;
    };
  }
  const g = globalThis as unknown as Record<string, unknown>;
  if (!g.createEl) g.createEl = makeEl;
  if (!g.createDiv)
    g.createDiv = (opts?: Opts, cb?: (e: HTMLElement) => void) => makeEl('div', opts, cb);
  if (!g.activeDocument) g.activeDocument = document;
  if (!g.ResizeObserver) {
    g.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
};

installDomHelpers();

const loadRealFullCalendarGlobals = () => {
  const g = globalThis as unknown as {
    FullCalendar?: {
      createPlugin: (def: unknown) => unknown;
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

jest.mock('obsidian', () => ({
  activeDocument: document,
  Platform: { isPhone: false, isMobile: false, isTablet: false, isDesktop: true },
  Modal: class {
    contentEl = document.createElement('div');
    open() {}
    close() {}
  },
  Notice: class {},
  Menu: class {
    addItem() {
      return this;
    }
    addSeparator() {
      return this;
    }
    showAtMouseEvent() {}
  },
  Keymap: { isModEvent: () => false },
  getLanguage: jest.fn(() => 'en')
}));

import { renderCalendar, type ExtraRenderProps } from './calendar';
import { PluginState } from '../../../../core/PluginState';
import { DEFAULT_SETTINGS } from '../../../../types/settings';
import { resolveEffectiveStepMs } from '../../../calendar/calendarSlotConfig';
import type { Calendar } from '@fullcalendar/core';

type LiveCalendar = Calendar & {
  applyLiveOptions?: (
    nextProps: ExtraRenderProps,
    options?: { applySlotOptions?: boolean }
  ) => void;
};

describe('renderCalendar new features (real FullCalendar v6.1.22)', () => {
  let hostEl: HTMLElement;
  let cal: LiveCalendar | null;

  beforeEach(() => {
    PluginState.setSettings({ ...DEFAULT_SETTINGS, weatherHide: true });
    hostEl = document.createElement('div');
    Object.defineProperty(hostEl, 'clientWidth', { value: 1200, configurable: true });
    hostEl.getBoundingClientRect = () => ({
      width: 1200,
      height: 800,
      top: 0,
      left: 0,
      right: 1200,
      bottom: 800,
      x: 0,
      y: 0,
      toJSON: () => ({})
    });
    document.body.appendChild(hostEl);
    cal = null;
  });

  afterEach(() => {
    cal?.destroy();
    hostEl.remove();
  });

  it('switches English locale dynamically and keeps explicit 12h formatting consistent (#465)', async () => {
    const props: ExtraRenderProps = {
      timeZone: 'UTC',
      initialView: { desktop: 'listWeek', mobile: 'listWeek' },
      defaultDate: '2026-12-14',
      timeFormat24h: false,
      englishDateFormat: 'en-GB'
    };
    cal = await renderCalendar(
      hostEl,
      [
        {
          id: 'src',
          events: [
            { id: 'ev1', title: 'Tea', start: '2026-12-14T14:30:00Z', end: '2026-12-14T15:30:00Z' }
          ]
        }
      ],
      props
    );

    expect(hostEl.textContent).toContain('14 December 2026');
    expect(hostEl.textContent?.toLowerCase()).toContain('2:30');

    props.englishDateFormat = 'en-US';
    cal.applyLiveOptions?.(props);
    expect(hostEl.textContent).toContain('December 14, 2026');
  });

  it('renders weekNumbers in timeGridWeek and toggles ofc-has-week-numbers cleanly (#363)', async () => {
    const props: ExtraRenderProps = {
      timeZone: 'UTC',
      initialView: { desktop: 'timeGridWeek', mobile: 'timeGridWeek' },
      defaultDate: '2026-12-14',
      weekNumbers: true,
      openDailyNoteOnDateClick: true
    };
    cal = await renderCalendar(hostEl, [], props);

    expect(hostEl.classList.contains('ofc-has-week-numbers')).toBe(true);
    expect(hostEl.querySelector('th.fc-timegrid-axis .fc-timegrid-axis-cushion')).not.toBeNull();

    props.weekNumbers = false;
    cal.applyLiveOptions?.(props);
    expect(hostEl.classList.contains('ofc-has-week-numbers')).toBe(false);
    expect(hostEl.querySelector('th.fc-timegrid-axis .fc-timegrid-axis-cushion')).toBeNull();
  });

  it('applies dimEndedEvents via eventClassNames and survives re-renders (#464)', async () => {
    const props: ExtraRenderProps = {
      timeZone: 'UTC',
      initialView: { desktop: 'timeGridDay', mobile: 'timeGridDay' },
      defaultDate: '2020-01-01',
      dimEndedEvents: true
    };
    cal = await renderCalendar(
      hostEl,
      [
        {
          id: 'src',
          events: [
            {
              id: 'past-ev',
              title: 'Past Standup',
              start: '2020-01-01T09:00:00Z',
              end: '2020-01-01T09:30:00Z'
            }
          ]
        }
      ],
      props
    );

    const evEl = hostEl.querySelector<HTMLElement>('[data-event-id="past-ev"]');
    expect(evEl).not.toBeNull();
    expect(evEl?.classList.contains('ofc-event-ended')).toBe(true);

    // Trigger re-render via live options toggle off
    props.dimEndedEvents = false;
    cal.applyLiveOptions?.(props);
    const updatedEl = hostEl.querySelector<HTMLElement>('[data-event-id="past-ev"]');
    expect(updatedEl?.classList.contains('ofc-event-ended')).toBe(false);
  });

  it('applies custom slotDuration, slotLabelInterval, and snapDuration (#302/#422)', async () => {
    const props: ExtraRenderProps = {
      timeZone: 'UTC',
      initialView: { desktop: 'timeGridDay', mobile: 'timeGridDay' },
      defaultDate: '2026-12-14',
      slotDuration: '00:15:00',
      slotLabelInterval: '00:30:00',
      snapDuration: '00:05:00'
    };
    cal = await renderCalendar(hostEl, [], props);

    expect(cal.getOption('slotDuration')).toBe('00:15:00');
    expect(cal.getOption('slotLabelInterval')).toBe('00:30:00');
    expect(cal.getOption('snapDuration')).toBe('00:05:00');
  });

  it('omits slotDuration by default so FullCalendar uses its native 30-min grid (#302/#422)', async () => {
    const props: ExtraRenderProps = {
      timeZone: 'UTC',
      initialView: { desktop: 'timeGridDay', mobile: 'timeGridDay' },
      defaultDate: '2026-12-14'
    };
    cal = await renderCalendar(hostEl, [], props);

    expect(cal.getOption('slotDuration')).toBeUndefined();
    expect(cal.getOption('slotLabelInterval')).toBeUndefined();
    expect(cal.getOption('snapDuration')).toBeUndefined();
    expect(resolveEffectiveStepMs(cal)).toBe(30 * 60_000);
  });

  it('reverts custom slotDuration back to 30 min via applyLiveOptions and respects snapDuration for stepMs', async () => {
    const props: ExtraRenderProps = {
      timeZone: 'UTC',
      initialView: { desktop: 'timeGridDay', mobile: 'timeGridDay' },
      defaultDate: '2026-12-14',
      slotDuration: '00:15:00',
      slotLabelInterval: '00:30:00',
      snapDuration: '00:05:00'
    };
    cal = await renderCalendar(hostEl, [], props);
    expect(resolveEffectiveStepMs(cal)).toBe(5 * 60_000);

    delete props.slotDuration;
    delete props.slotLabelInterval;
    delete props.snapDuration;
    cal.applyLiveOptions?.(props, { applySlotOptions: true });
    expect(cal.getOption('slotDuration')).toBe('00:30:00');
    expect(cal.getOption('slotLabelInterval')).toBeUndefined();
    expect(cal.getOption('snapDuration')).toBeUndefined();
    expect(resolveEffectiveStepMs(cal)).toBe(30 * 60_000);
  });

  it('preserves .ofc-event-ended and data-event-instance-key on reverted same-day move (#464)', async () => {
    const props: ExtraRenderProps = {
      timeZone: 'UTC',
      initialView: { desktop: 'timeGridDay', mobile: 'timeGridDay' },
      defaultDate: '2020-01-01',
      dimEndedEvents: true,
      modifyEvent: async () => false
    };
    cal = await renderCalendar(
      hostEl,
      [
        {
          id: 'src',
          events: [
            {
              id: 'reverted-ev',
              title: 'Past Event',
              start: '2020-01-01T09:00:00Z',
              end: '2020-01-01T10:00:00Z'
            }
          ]
        }
      ],
      props
    );

    const beforeEl = hostEl.querySelector<HTMLElement>('[data-event-id="reverted-ev"]');
    expect(beforeEl?.classList.contains('ofc-event-ended')).toBe(true);
    const originalKey = beforeEl?.getAttribute('data-event-instance-key');

    const ev = cal.getEventById('reverted-ev')!;
    ev.moveDates(5 * 60 * 60_000);
    // Wait for async modifyEvent returning false and revert()
    await new Promise(resolve => setTimeout(resolve, 20));
    ev.setDates('2020-01-01T09:00:00Z', '2020-01-01T10:00:00Z');
    const afterEl = hostEl.querySelector<HTMLElement>('[data-event-id="reverted-ev"]');
    expect(afterEl?.classList.contains('ofc-event-ended')).toBe(true);
    expect(afterEl?.getAttribute('data-event-instance-key')).toBe(originalKey);
  });

  it('defaults dimEndedEvents and weekNumbers to true and allows live toggling to false', async () => {
    expect(DEFAULT_SETTINGS.dimEndedEvents).toBe(true);
    expect(DEFAULT_SETTINGS.weekNumbers).toBe(true);

    const props: ExtraRenderProps = {
      ...DEFAULT_SETTINGS,
      timeZone: 'UTC',
      initialView: { desktop: 'timeGridWeek', mobile: 'timeGridWeek' },
      defaultDate: '2020-01-01'
    };
    cal = await renderCalendar(
      hostEl,
      [
        {
          id: 'src',
          events: [
            {
              id: 'past-default-ev',
              title: 'Past Meeting',
              start: '2020-01-01T09:00:00Z',
              end: '2020-01-01T09:30:00Z'
            }
          ]
        }
      ],
      props
    );

    expect(hostEl.classList.contains('ofc-has-week-numbers')).toBe(true);
    expect(
      hostEl
        .querySelector<HTMLElement>('[data-event-id="past-default-ev"]')
        ?.classList.contains('ofc-event-ended')
    ).toBe(true);

    props.weekNumbers = false;
    props.dimEndedEvents = false;
    cal.applyLiveOptions?.(props);

    expect(hostEl.classList.contains('ofc-has-week-numbers')).toBe(false);
    expect(
      hostEl
        .querySelector<HTMLElement>('[data-event-id="past-default-ev"]')
        ?.classList.contains('ofc-event-ended')
    ).toBe(false);
  });

  it('renders ISO week numbers (W53 / W1) with en-GB + firstDay=1 across year boundary (#465 + #363)', async () => {
    const props: ExtraRenderProps = {
      timeZone: 'UTC',
      initialView: { desktop: 'timeGridWeek', mobile: 'timeGridWeek' },
      defaultDate: '2026-12-28',
      englishDateFormat: 'en-GB',
      firstDay: 1,
      weekNumbers: true
    };
    cal = await renderCalendar(hostEl, [], props);

    const weekLabelDec = hostEl.querySelector(
      'th.fc-timegrid-axis .fc-timegrid-axis-cushion'
    )?.textContent;
    expect(weekLabelDec?.trim()).toBe('W 53');

    cal.gotoDate('2027-01-04');
    const weekLabelJan = hostEl.querySelector(
      'th.fc-timegrid-axis .fc-timegrid-axis-cushion'
    )?.textContent;
    expect(weekLabelJan?.trim()).toBe('W 1');
  });
});
