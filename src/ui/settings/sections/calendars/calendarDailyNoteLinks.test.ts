/**
 * @jest-environment jsdom
 *
 * Runs the real FullCalendar so the assertions cover what a user sees when pressing a date.
 */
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

jest.mock('../../../../features/daily-notes/openDailyNote', () => ({
  getDailyNoteForDate: jest.fn(),
  openDailyNoteForDate: jest.fn()
}));
jest.mock('../../../../utils/showNotice', () => ({ showNotice: jest.fn() }));
jest.mock('../../../modals/ConfirmModal', () => ({
  ConfirmModal: jest.fn().mockImplementation(() => ({ open: jest.fn() }))
}));

import { renderCalendar, type ExtraRenderProps } from './calendar';
import { createDailyNoteLinks } from './calendarDailyNoteLinks';
import { PluginState } from '../../../../core/PluginState';
import {
  getDailyNoteForDate,
  openDailyNoteForDate
} from '../../../../features/daily-notes/openDailyNote';
import { ConfirmModal, type ConfirmModalOptions } from '../../../modals/ConfirmModal';
import { showNotice } from '../../../../utils/showNotice';
import { DailyNoteSourceError } from '../../../../providers/dailynote/DailyNoteSourceError';
import { DEFAULT_SETTINGS, type FullCalendarSettings } from '../../../../types/settings';

// Real FullCalendar ignores the mouse for 500 ms after a touch, which would leak across tests.
(
  loadRealFullCalendarGlobals() as unknown as {
    Internal: { config: { touchMouseIgnoreWait?: number } };
  }
).Internal.config.touchMouseIgnoreWait = 0;

const CELL = 100;
const openNote = jest.mocked(openDailyNoteForDate);

/** jsdom has no layout, so give each month cell a box FullCalendar can hit-test. */
function layoutMonthCells(host: HTMLElement): void {
  const rect = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;
  const rows = Array.from(host.querySelectorAll('.fc-daygrid-body tr'));
  jest.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: Element
  ) {
    const cell = this.closest('.fc-daygrid-day');
    const row = this.closest('.fc-daygrid-body tr');
    if (cell && row) {
      const col = Array.from(row.children).indexOf(cell);
      return rect(col * CELL, rows.indexOf(row) * CELL, CELL, CELL);
    }
    if (row) return rect(0, rows.indexOf(row) * CELL, 7 * CELL, CELL);
    return rect(0, 0, 7 * CELL, rows.length * CELL);
  });
}

/** Resolves after FullCalendar's asynchronous end-of-press handling. */
async function press(target: Element, input: 'mouse' | 'touch'): Promise<void> {
  const box = target.getBoundingClientRect();
  const x = box.left + CELL / 2;
  const y = box.top + CELL / 2;
  document.elementFromPoint = () => target;
  const fire = (type: string, init: MouseEventInit = {}) =>
    target.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        ...init
      })
    );
  if (input === 'touch') {
    for (const type of ['touchstart', 'touchend']) {
      const event = new Event(type, { bubbles: true, cancelable: true });
      const touches = [{ pageX: x, pageY: y, clientX: x, clientY: y }];
      Object.assign(event, { touches, changedTouches: touches });
      target.dispatchEvent(event);
    }
  } else {
    fire('mousedown');
    fire('mouseup');
  }
  fire('click');
  await new Promise(resolve => setTimeout(resolve, 0));
}

describe('daily note date links', () => {
  const select = jest.fn().mockResolvedValue(undefined);
  const dateClick = jest.fn();
  const hoverTrigger = jest.fn();
  let destroy: (() => void) | null = null;

  const render = async (
    props: ExtraRenderProps = {},
    settings: Partial<FullCalendarSettings> = {}
  ): Promise<HTMLElement> => {
    PluginState.setPlugin({ app: { workspace: { trigger: hoverTrigger } } } as never);
    PluginState.setSettings({
      ...DEFAULT_SETTINGS,
      weatherHide: true,
      openDailyNoteOnDateClick: true,
      ...settings
    });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const cal = await renderCalendar(host, [], {
      initialView: { desktop: 'dayGridMonth', mobile: 'dayGridMonth' },
      defaultDate: '2026-12-09',
      select,
      openDailyNoteOnDateClick: PluginState.getSettings().openDailyNoteOnDateClick,
      ...props
    });
    cal.on('dateClick', dateClick);
    destroy = () => cal.destroy();
    layoutMonthCells(host);
    return host;
  };
  const label = (host: HTMLElement) =>
    host.querySelector('[data-date="2026-12-09"] .fc-daygrid-day-number')!;
  const body = (host: HTMLElement) =>
    host.querySelector('[data-date="2026-12-09"] .fc-daygrid-day-events')!;

  beforeEach(() => {
    jest.clearAllMocks();
    openNote.mockResolvedValue(undefined);
    window.ResizeObserver = jest.fn().mockImplementation(() => ({
      observe: jest.fn(),
      unobserve: jest.fn(),
      disconnect: jest.fn()
    }));
  });

  afterEach(() => {
    destroy?.();
    destroy = null;
    jest.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it.each(['mouse', 'touch'] as const)(
    'opens only the daily note when a day number is pressed by %s',
    async input => {
      const host = await render();

      await press(label(host), input);

      expect(openNote).toHaveBeenCalledTimes(1);
      expect(openNote.mock.calls[0][1]).toBe('2026-12-09');
      expect(select).not.toHaveBeenCalled();
      expect(dateClick).not.toHaveBeenCalled();
    }
  );

  it('still selects the day when the cell body is pressed', async () => {
    const host = await render();

    await press(body(host), 'mouse');

    expect(select).toHaveBeenCalledTimes(1);
    expect(dateClick).toHaveBeenCalledTimes(1);
    expect(openNote).not.toHaveBeenCalled();
  });

  it('still reports a tap on the cell body', async () => {
    const host = await render();

    await press(body(host), 'touch');

    expect(dateClick).toHaveBeenCalledTimes(1);
    expect(openNote).not.toHaveBeenCalled();
  });

  it('treats the day number as part of the cell when the setting is off', async () => {
    const host = await render({}, { openDailyNoteOnDateClick: false });

    await press(label(host), 'mouse');

    expect(select).toHaveBeenCalledTimes(1);
    expect(openNote).not.toHaveBeenCalled();
  });

  it.each(['Asia/Tokyo', 'America/Los_Angeles', 'Pacific/Kiritimati'])(
    'opens and previews the displayed day in %s',
    async timeZone => {
      const host = await render({ timeZone });

      await press(label(host), 'mouse');
      label(host).dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));

      expect(openNote.mock.calls[0][1]).toBe('2026-12-09');
      expect(jest.mocked(getDailyNoteForDate).mock.calls[0][1]).toBe('2026-12-09');
    }
  );

  // DST starts at midnight on these days, so FullCalendar's `Date` for the day is 23:00 the day before.
  it.each([
    ['America/Santiago', '2026-09-06', 'dayGridMonth'],
    ['America/Santiago', '2026-09-06', 'timeGridWeek'],
    ['America/Havana', '2026-03-08', 'dayGridMonth'],
    ['Asia/Beirut', '2026-03-29', 'timeGridWeek']
  ])(
    'opens the displayed day when DST starts at midnight (%s %s, %s)',
    async (timeZone, day, view) => {
      const host = await render({
        timeZone,
        defaultDate: day,
        initialView: { desktop: view, mobile: view }
      });
      const dayLabel = host.querySelector<HTMLElement>(
        `[data-date="${day}"] .fc-daygrid-day-number, [data-date="${day}"] .fc-col-header-cell-cushion`
      )!;

      dayLabel.click();
      dayLabel.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));

      expect(openNote.mock.calls[0][1]).toBe(day);
      expect(jest.mocked(getDailyNoteForDate).mock.calls[0][1]).toBe(day);
    }
  );

  it('opens the note from the keyboard', async () => {
    const host = await render();

    label(host).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    expect(openNote).toHaveBeenCalledTimes(1);
    expect(openNote.mock.calls[0][1]).toBe('2026-12-09');
  });

  it.each([
    ['off for this calendar but on globally', false, true],
    ['on for this calendar but off globally', true, false]
  ])('follows only the resolved setting when it is %s', async (_name, resolved, global) => {
    const host = await render(
      { openDailyNoteOnDateClick: resolved },
      { openDailyNoteOnDateClick: global }
    );

    expect(label(host).hasAttribute('data-navlink')).toBe(resolved);
    expect(label(host).classList.contains('ofc-daily-note-link')).toBe(resolved);

    await press(label(host), 'mouse');

    expect(openNote).toHaveBeenCalledTimes(resolved ? 1 : 0);
    expect(select).toHaveBeenCalledTimes(resolved ? 0 : 1);
  });

  it.each(['timeGridDay', 'timeGridWeek'])('opens the note once from the %s header', async view => {
    const host = await render({ initialView: { desktop: view, mobile: view } });

    host
      .querySelector<HTMLElement>('[data-date="2026-12-09"] .fc-col-header-cell-cushion')!
      .click();

    expect(openNote).toHaveBeenCalledTimes(1);
    expect(openNote.mock.calls[0][1]).toBe('2026-12-09');
  });

  it('resolves the confirmation from the dialog buttons', async () => {
    const host = await render();
    await press(label(host), 'mouse');
    const confirm = openNote.mock.calls[0][3]!.confirm!;
    const lastOptions = (): ConfirmModalOptions => jest.mocked(ConfirmModal).mock.lastCall![1];

    const accepted = confirm({ source: 'daily-notes', path: 'Daily/2026-12-09.md' }, '2026-12-09');
    lastOptions().onConfirm();
    await expect(accepted).resolves.toBe(true);

    const declined = confirm({ source: 'daily-notes', path: 'Daily/2026-12-09.md' }, '2026-12-09');
    lastOptions().onCancel!();
    await expect(declined).resolves.toBe(false);
  });

  it.each([
    [
      { source: 'daily-notes', path: 'Daily/2026-12-09.md' } as const,
      /^Daily Notes will create Daily\/2026-12-09\.md/
    ],
    [{ source: 'journals', journal: 'Work' } as const, /^The Journals journal "Work".*2026-12-09/]
  ])('says what will be created and by which integration (%o)', async (target, body) => {
    const host = await render();
    await press(label(host), 'mouse');
    const confirm = openNote.mock.calls[0][3]!.confirm!;

    void confirm(target, '2026-12-09');

    expect(jest.mocked(ConfirmModal).mock.lastCall![1].body).toMatch(body);
  });

  it('names the failing integration in the notice', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    openNote.mockRejectedValue(new DailyNoteSourceError('journalsMissing'));
    const host = await render();

    await press(label(host), 'mouse');
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(jest.mocked(showNotice).mock.calls[0][0]).toMatch(
      /2026-12-09\. Journals: the Journals plugin is not installed or enabled\./
    );
  });

  it('does not ask when the confirmation is turned off', async () => {
    const host = await render({}, { confirmBeforeCreatingDailyNote: false });

    await press(label(host), 'mouse');

    expect(openNote.mock.calls[0][3]?.confirm).toBeUndefined();
  });

  it.each([
    ['previews an existing note', false, 1],
    ['skips the preview when the pointer has already left', true, 0]
  ])('%s', async (_name, leaves, previews) => {
    jest.mocked(getDailyNoteForDate).mockResolvedValue({ path: '2026-12-09.md' } as never);
    const host = await render();

    label(host).dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    if (leaves) label(host).dispatchEvent(new MouseEvent('mouseleave'));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(hoverTrigger).toHaveBeenCalledTimes(previews);
  });

  it('shows a notice when the note cannot be opened', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    openNote.mockRejectedValue(new Error('disk full'));
    const host = await render();

    await press(label(host), 'mouse');
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(showNotice).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['opens in the current tab on a plain click', {}, false],
    ['opens in a new tab on Ctrl+click', { ctrlKey: true }, 'tab'],
    ['opens in a new tab on Cmd+click', { metaKey: true }, 'tab']
  ])('%s', async (_name, modifiers, paneType) => {
    const host = await render();

    label(host).dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, ...modifiers })
    );

    expect(openNote.mock.calls[0][3]?.paneType).toBe(paneType);
  });

  it.each(['Enter', ' '])(
    'makes the single-column header a focusable link opened with %j',
    async key => {
      const host = await render({ initialView: { desktop: 'timeGridDay', mobile: 'timeGridDay' } });
      const header = host.querySelector<HTMLElement>(
        '[data-date="2026-12-09"] .fc-col-header-cell-cushion'
      )!;

      // FullCalendar does not make this label a nav link, so the calendar must.
      expect(header.hasAttribute('data-navlink')).toBe(false);
      expect(header.getAttribute('tabindex')).toBe('0');
      expect(header.getAttribute('role')).toBe('link');
      header.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

      expect(openNote).toHaveBeenCalledTimes(1);
      expect(openNote.mock.calls[0][1]).toBe('2026-12-09');
    }
  );

  it('leaves nav links to FullCalendar: no second handler on multi-column headers', async () => {
    const host = await render({ initialView: { desktop: 'timeGridWeek', mobile: 'timeGridWeek' } });
    const header = host.querySelector<HTMLElement>(
      '[data-date="2026-12-09"] .fc-col-header-cell-cushion'
    )!;

    expect(header.hasAttribute('data-navlink')).toBe(true);
    expect(header.getAttribute('role')).not.toBe('link');
    header.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    expect(openNote).toHaveBeenCalledTimes(1);
  });

  it('stays silent when the user dismisses a Journals question', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    openNote.mockRejectedValue(
      new DailyNoteSourceError('journalCreateCancelled', { journal: 'Work' })
    );
    const host = await render();

    await press(label(host), 'mouse');
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(showNotice).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('names an error-like object by its message instead of [object Object]', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    openNote.mockRejectedValue({ code: 'x', message: 'vault is read-only' });
    const host = await render();

    await press(label(host), 'mouse');
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(jest.mocked(showNotice).mock.calls[0][0]).toMatch(
      /Unexpected error: vault is read-only$/
    );
  });
});

describe('timeline day labels', () => {
  const slotLabel = (date: string, navLink: boolean): HTMLElement => {
    const th = document.createElement('th');
    th.setAttribute('data-date', date);
    const cushion = th.createEl('a', { cls: 'fc-timeline-slot-cushion' });
    if (navLink) cushion.setAttribute('data-navlink', '');
    return th;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    PluginState.setPlugin({ app: { workspace: { trigger: jest.fn() } } } as never);
    PluginState.setSettings({ ...DEFAULT_SETTINGS, openDailyNoteOnDateClick: true });
  });

  it('adds the link style and preview to day labels, which FullCalendar links', () => {
    const links = createDailyNoteLinks(document.body, true);
    const day = slotLabel('2026-12-09T00:00:00', true);

    links.handleSlotLabelDidMount({ el: day });
    day.querySelector('a')!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));

    expect(day.querySelector('a')!.classList.contains('ofc-daily-note-link')).toBe(true);
    expect(jest.mocked(getDailyNoteForDate).mock.calls[0][1]).toBe('2026-12-09');
  });

  it('leaves time-of-day labels alone', () => {
    const links = createDailyNoteLinks(document.body, true);
    const time = slotLabel('2026-12-09T02:00:00', false);

    links.handleSlotLabelDidMount({ el: time });

    expect(time.querySelector('a')!.classList.contains('ofc-daily-note-link')).toBe(false);
  });
});
