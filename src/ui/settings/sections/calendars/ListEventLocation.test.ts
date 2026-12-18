const mockSetIcon = jest.fn((el: HTMLElement, icon: string) => {
  el.setAttribute('data-icon', icon);
});
const mockOpenExternalUrl = jest.fn((_url: string): void => undefined);

jest.mock(
  'obsidian',
  () => ({
    App: jest.fn(),
    Modal: jest.fn(),
    PluginSettingTab: jest.fn(),
    Setting: jest.fn(),
    normalizePath: (p: string) => p,
    Platform: { isMobile: false, isPhone: false, isDesktop: true },
    ItemView: jest.fn(),
    WorkspaceLeaf: jest.fn(),
    TFile: jest.fn(),
    TFolder: jest.fn(),
    Menu: jest.fn().mockImplementation(() => ({
      addItem: jest.fn().mockReturnThis(),
      addSeparator: jest.fn().mockReturnThis(),
      showAtMouseEvent: jest.fn()
    })),
    setIcon: mockSetIcon,
    activeDocument: typeof document !== 'undefined' ? document : undefined
  }),
  { virtual: true }
);

jest.mock('../../../../features/i18n/i18n', () => ({
  i18n: { language: 'en' },
  t: jest.fn().mockImplementation((key: string) => key)
}));

jest.mock('../../../../utils/openExternalUrl', () => ({
  openExternalUrl: (url: string) => mockOpenExternalUrl(url)
}));

interface MockCalendarOptions {
  eventDidMount?: (arg: { event: EventApi; el: HTMLElement; view?: { type: string } }) => void;
  [key: string]: unknown;
}

let capturedOptions: MockCalendarOptions | null = null;

jest.mock('@fullcalendar/core', () => ({
  Calendar: jest.fn().mockImplementation((el: HTMLElement, options: MockCalendarOptions) => {
    capturedOptions = options;
    return {
      el,
      options,
      render: jest.fn(),
      destroy: jest.fn(),
      updateSize: jest.fn(),
      setOption: jest.fn(),
      getEvents: jest.fn(() => []),
      view: { type: 'listWeek', activeStart: new Date(), activeEnd: new Date() }
    };
  })
}));

jest.mock('@fullcalendar/daygrid', () => ({ default: {} }));
jest.mock('@fullcalendar/timegrid', () => ({ default: {} }));
jest.mock('@fullcalendar/list', () => ({ default: {} }));
jest.mock('@fullcalendar/rrule', () => {
  const plugin = { recurringTypes: [{ expand: jest.fn(() => []) }] };
  return {
    __esModule: true,
    default: plugin,
    recurringTypes: plugin.recurringTypes
  };
});
jest.mock('@fullcalendar/interaction', () => ({ default: {} }));
jest.mock('@fullcalendar/luxon3', () => ({ default: {} }));
jest.mock('@fullcalendar/resource-timeline', () => ({ default: {} }));

import fs from 'fs';
import path from 'path';
import type { EventApi } from '@fullcalendar/core';
import { attachTaskCheckbox } from './calendarInteractions';
import { attachListEventLocation } from './calendarEventLocation';
import { renderCalendar } from './calendar';
import { fromGoogleEvent } from '../../../../providers/google/parser/parser_gcal';
import { toEventInput } from '../../../../core/interop';
import { DEFAULT_SETTINGS } from '../../../../types/settings';
import { PluginState } from '../../../../core/PluginState';
import { OFCEvent } from '../../../../types';

function createListEventRow(title = 'Team Sync', time = '13:00 - 17:00'): HTMLTableRowElement {
  const tr = document.createElement('tr');
  tr.className = 'fc-event fc-list-event';

  const timeTd = document.createElement('td');
  timeTd.className = 'fc-list-event-time';
  timeTd.textContent = time;

  const graphicTd = document.createElement('td');
  graphicTd.className = 'fc-list-event-graphic';

  const titleTd = document.createElement('td');
  titleTd.className = 'fc-list-event-title';
  const anchor = document.createElement('a');
  anchor.textContent = title;
  titleTd.appendChild(anchor);

  tr.appendChild(timeTd);
  tr.appendChild(graphicTd);
  tr.appendChild(titleTd);
  return tr;
}

function makeFakeEvent(overrides: {
  id?: string;
  title?: string;
  extendedProps?: Record<string, unknown>;
}): EventApi {
  return {
    id: overrides.id ?? 'ev-1',
    title: overrides.title ?? 'Team Sync',
    start: new Date('2026-12-08T13:00:00Z'),
    end: new Date('2026-12-08T17:00:00Z'),
    allDay: false,
    backgroundColor: '#3788d8',
    borderColor: '#3788d8',
    textColor: '#ffffff',
    extendedProps: overrides.extendedProps ?? {}
  } as unknown as EventApi;
}

describe('attachListEventLocation & renderCalendar list integration', () => {
  beforeAll(() => {
    const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
    if (!proto.addClass) {
      proto.addClass = function (this: HTMLElement, cls: string) {
        this.classList.add(cls);
        return this;
      };
    }
    if (!proto.toggleClass) {
      proto.toggleClass = function (this: HTMLElement, cls: string, val?: boolean) {
        this.classList.toggle(cls, val);
        return this;
      };
    }
    if (!globalThis.createEl) {
      (globalThis as unknown as Record<string, unknown>).createEl = (
        tag: string,
        opts?: { cls?: string; text?: string; attr?: Record<string, string> }
      ) => {
        const el = document.createElement(tag);
        if (opts?.cls) el.className = opts.cls;
        if (opts?.text !== undefined) el.textContent = opts.text;
        if (opts?.attr) {
          for (const [k, v] of Object.entries(opts.attr)) {
            el.setAttribute(k, v);
          }
        }
        return el;
      };
    }
    if (!globalThis.ResizeObserver) {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
  });

  beforeEach(() => {
    jest.clearAllMocks();
    capturedOptions = null;
    PluginState.setSettings({ ...DEFAULT_SETTINGS });
  });

  it('renders normalized location inside .fc-list-event-title without touching .fc-list-event-time', () => {
    const row = createListEventRow('Team Sync', '13:00 - 17:00');
    const event = makeFakeEvent({ extendedProps: { location: 'Main Street 3\nBerlin' } });

    attachListEventLocation({ event, el: row, viewType: 'listWeek' });

    const titleCell = row.querySelector('.fc-list-event-title');
    expect(titleCell?.classList.contains('ofc-has-location')).toBe(true);
    expect(row.querySelector('.fc-list-event-time')?.textContent).toBe('13:00 - 17:00');

    const locEl = row.querySelector('.fc-list-event-title .ofc-list-event-location');
    expect(locEl).not.toBeNull();
    expect(locEl?.getAttribute('title')).toBe('Main Street 3\nBerlin');
    expect(locEl?.querySelector('.ofc-event-location-icon')?.getAttribute('data-icon')).toBe(
      'map-pin'
    );
    expect(locEl?.querySelector('.ofc-event-location-text')?.textContent).toBe(
      'Main Street 3, Berlin'
    );
    expect(locEl?.querySelector('a.ofc-event-location-link')).toBeNull();
  });

  it('ignores non-list views and empty/whitespace locations', () => {
    const dayGridEl = document.createElement('a');
    dayGridEl.className = 'fc-event fc-daygrid-event';
    const titleDiv = document.createElement('div');
    titleDiv.className = 'fc-event-title';
    titleDiv.textContent = 'Team Sync';
    dayGridEl.appendChild(titleDiv);

    attachListEventLocation({
      event: makeFakeEvent({ extendedProps: { location: 'Main Street 3' } }),
      el: dayGridEl,
      viewType: 'dayGridMonth'
    });
    expect(dayGridEl.querySelector('.ofc-list-event-location')).toBeNull();

    const emptyRow = createListEventRow();
    attachListEventLocation({
      event: makeFakeEvent({ extendedProps: { location: '   \n\t ' } }),
      el: emptyRow,
      viewType: 'listDay'
    });
    expect(
      emptyRow.querySelector('.fc-list-event-title')?.classList.contains('ofc-has-location')
    ).toBe(false);
    expect(emptyRow.querySelector('.ofc-list-event-location')).toBeNull();
  });

  it('is idempotent and removes stale location elements when cleared', () => {
    const row = createListEventRow();
    const withLoc = makeFakeEvent({ extendedProps: { location: 'Room 101' } });

    attachListEventLocation({ event: withLoc, el: row, viewType: 'listMonth' });
    attachListEventLocation({ event: withLoc, el: row, viewType: 'listMonth' });
    expect(row.querySelectorAll('.ofc-list-event-location')).toHaveLength(1);

    const withoutLoc = makeFakeEvent({ extendedProps: { location: undefined } });
    attachListEventLocation({ event: withoutLoc, el: row, viewType: 'listMonth' });
    expect(row.querySelectorAll('.ofc-list-event-location')).toHaveLength(0);
    expect(row.querySelector('.fc-list-event-title')?.classList.contains('ofc-has-location')).toBe(
      false
    );
  });

  it('renders clickable external links for standalone HTTP(S) URLs, stops delegated clicks, and allows contextmenu bubbling', () => {
    const listRoot = document.createElement('div');
    const table = document.createElement('table');
    const tbody = document.createElement('tbody');
    const row = createListEventRow('Daily Standup');
    tbody.appendChild(row);
    table.appendChild(tbody);
    listRoot.appendChild(table);

    const delegatedClickSpy = jest.fn();
    const contextMenuSpy = jest.fn();
    listRoot.addEventListener('click', delegatedClickSpy);
    row.addEventListener('contextmenu', contextMenuSpy);

    const event = makeFakeEvent({
      extendedProps: { location: 'https://meet.google.com/abc-defg-hij' }
    });
    attachListEventLocation({ event, el: row, viewType: 'listWeek' });

    const link = row.querySelector<HTMLAnchorElement>('a.ofc-event-location-link');
    expect(link).not.toBeNull();
    expect(link?.getAttribute('href')).toBe('https://meet.google.com/abc-defg-hij');

    const clickEv = new MouseEvent('click', { bubbles: true, cancelable: true });
    link?.dispatchEvent(clickEv);

    expect(clickEv.defaultPrevented).toBe(true);
    expect(delegatedClickSpy).not.toHaveBeenCalled();
    expect(mockOpenExternalUrl).toHaveBeenCalledWith('https://meet.google.com/abc-defg-hij');

    // Right-click still bubbles to row context menu
    link?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(contextMenuSpy).toHaveBeenCalledTimes(1);
  });

  it('coexists cleanly with task checkboxes and ghost overlay badges inside .fc-list-event-title', () => {
    const row = createListEventRow('Review PR');
    const titleCell = row.querySelector<HTMLElement>('.fc-list-event-title')!;
    const ghostBadge = document.createElement('span');
    ghostBadge.className = 'ofc-ghost-overlay-badge';
    ghostBadge.textContent = 'Modified';
    titleCell.appendChild(ghostBadge);

    const taskEvent = makeFakeEvent({
      title: 'Review PR',
      extendedProps: { isTask: true, taskCompleted: false, location: 'Office 2B' }
    });

    attachTaskCheckbox({
      event: taskEvent,
      el: row,
      eventColor: '#3788d8',
      toggleTask: jest.fn(async () => true)
    });
    attachListEventLocation({ event: taskEvent, el: row, viewType: 'listWeek' });

    const children = Array.from(titleCell.children);
    expect(children[0].tagName).toBe('INPUT');
    expect(children[1].tagName).toBe('A');
    expect(children[2].classList.contains('ofc-list-event-location')).toBe(true);
    expect(children[3].classList.contains('ofc-ghost-overlay-badge')).toBe(true);
  });

  it('wires Google and note events through fromGoogleEvent -> toEventInput -> renderCalendar eventDidMount', async () => {
    const gEvent = fromGoogleEvent({
      id: 'g-1',
      summary: 'Client Lunch',
      location: 'Main Street 3',
      start: { dateTime: '2026-12-08T13:00:00+01:00', timeZone: 'Europe/Berlin' },
      end: { dateTime: '2026-12-08T17:00:00+01:00', timeZone: 'Europe/Berlin' }
    });
    expect(gEvent?.location).toBe('Main Street 3');

    const noteEvent: OFCEvent = {
      type: 'single',
      title: 'Vault Workshop',
      date: '2026-12-08',
      endDate: null,
      allDay: true,
      location: 'Library Room 4'
    };

    const gInput = toEventInput('gcal::g-1', gEvent!, DEFAULT_SETTINGS)!;
    const noteInput = toEventInput('note::n-1', noteEvent, DEFAULT_SETTINGS)!;

    const container = document.createElement('div');
    document.body.appendChild(container);
    const cal = await renderCalendar(container, [{ id: 's1', events: [gInput, noteInput] }], {
      initialView: { desktop: 'listWeek', mobile: 'listWeek' }
    });

    expect(capturedOptions?.eventDidMount).toBeDefined();

    // Real Google event row
    const gRow = createListEventRow('Client Lunch', '13:00 - 17:00');
    capturedOptions?.eventDidMount?.({
      event: makeFakeEvent({
        id: String(gInput.id),
        title: String(gInput.title),
        extendedProps: gInput.extendedProps
      }),
      el: gRow,
      view: { type: 'listWeek' }
    });
    expect(gRow.querySelector('.ofc-event-location-text')?.textContent).toBe('Main Street 3');

    // Note all-day event row in listDay
    const nRow = createListEventRow('Vault Workshop', 'all-day');
    capturedOptions?.eventDidMount?.({
      event: makeFakeEvent({
        id: String(noteInput.id),
        title: String(noteInput.title),
        extendedProps: noteInput.extendedProps
      }),
      el: nRow,
      view: { type: 'listDay' }
    });
    expect(nRow.querySelector('.ofc-event-location-text')?.textContent).toBe('Library Room 4');

    // Agent ghost row previews location as plain non-clickable text even for URLs (review required)
    const ghostRow = createListEventRow('Proposed Meeting', '10:00 - 11:00');
    const ghostClickSpy = jest.fn();
    ghostRow.addEventListener('click', ghostClickSpy);
    capturedOptions?.eventDidMount?.({
      event: makeFakeEvent({
        id: 'ghost-1',
        title: 'Proposed Meeting',
        extendedProps: { isAgentGhost: true, location: 'https://meet.google.com/proposed-call' }
      }),
      el: ghostRow,
      view: { type: 'listWeek' }
    });
    expect(ghostRow.querySelector('.ofc-event-location-text')?.textContent).toBe(
      'https://meet.google.com/proposed-call'
    );
    expect(ghostRow.querySelector('a.ofc-event-location-link')).toBeNull();
    ghostRow
      .querySelector('.ofc-event-location-text')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(ghostClickSpy).toHaveBeenCalledTimes(1);
    expect(mockOpenExternalUrl).not.toHaveBeenCalled();

    // Shadow event skips location decoration
    const shadowRow = createListEventRow('Shadow', '10:00 - 11:00');
    capturedOptions?.eventDidMount?.({
      event: makeFakeEvent({
        id: 'shadow-1',
        title: 'Shadow',
        extendedProps: { isShadow: true, location: 'Hidden Room' }
      }),
      el: shadowRow,
      view: { type: 'listWeek' }
    });
    expect(shadowRow.querySelector('.ofc-list-event-location')).toBeNull();

    cal.destroy();
    container.remove();
  });

  it('enforces table-cell, RTL logical spacing, overflow-wrap: anywhere, and mobile agenda CSS specificity in calendar.css', () => {
    const css = fs.readFileSync(
      path.resolve(__dirname, '../../../calendar/styles/calendar.css'),
      'utf8'
    );
    expect(css).toContain('display: table-cell;');
    expect(css).toContain('.fc-list-event-title.ofc-has-location > a');
    expect(css).toContain('margin-inline-end: 8px;');
    expect(css).toContain('overflow-wrap: anywhere;');
    expect(css).toContain('.ofc-calendar-shell .ofc-mobile-agenda-item-location');
  });
});
