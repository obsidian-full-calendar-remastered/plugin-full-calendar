/**
 * @jest-environment jsdom
 */
import { DEFAULT_SETTINGS } from '../../../../types/settings';
import { PluginState } from '../../../../core/PluginState';
import { getDailyNoteForDate, openDailyNoteForDate } from '../../../../features/daily-notes/openDailyNote';
import { bindDailyNoteLink } from './calendarWeather';

// Obsidian augments HTMLElement with addClass; jsdom does not.
const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
if (!proto.addClass) {
  proto.addClass = function (this: HTMLElement, cls: string) {
    this.classList.add(cls);
  };
}

jest.mock('obsidian', () => {
  const actual: typeof import('obsidian') = jest.requireActual('../../../../../__mocks__/obsidian');
  return {
    ...actual,
    moment: (date: Date) => ({ toDate: () => date })
  };
});

jest.mock('../../../../features/daily-notes/openDailyNote', () => ({
  getDailyNoteForDate: jest.fn(),
  openDailyNoteForDate: jest.fn()
}));

const getDailyNoteForDateMock = getDailyNoteForDate as jest.MockedFunction<
  typeof getDailyNoteForDate
>;
const openDailyNoteForDateMock = openDailyNoteForDate as jest.MockedFunction<
  typeof openDailyNoteForDate
>;
const hoverTrigger = jest.fn();

function setupDom(): { containerEl: HTMLElement; el: HTMLElement; dateLabel: HTMLElement } {
  const containerEl = document.createElement('div');
  const el = document.createElement('td');
  const dateLabel = document.createElement('a');
  dateLabel.className = 'fc-daygrid-day-number';
  el.appendChild(dateLabel);
  containerEl.appendChild(el);
  document.body.appendChild(containerEl);
  return { containerEl, el, dateLabel };
}

function dispatchPress(target: HTMLElement, type: string, button = 0): void {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button }));
}

describe('bindDailyNoteLink', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    document.body.innerHTML = '';
    PluginState.setPlugin({
      app: { workspace: { trigger: hoverTrigger } }
    } as never);
    PluginState.setSettings({
      ...DEFAULT_SETTINGS,
      openDailyNoteOnDateClick: true,
      confirmBeforeCreatingDailyNote: true
    });
    getDailyNoteForDateMock.mockReturnValue(null);
  });

  it('stops primary mousedown and click on the date label while leaving pointer and touch events free', () => {
    const { containerEl, el, dateLabel } = setupDom();
    const seen: string[] = [];
    for (const type of ['pointerdown', 'touchstart', 'mousedown', 'click']) {
      el.addEventListener(type, event => seen.push(event.type));
    }

    bindDailyNoteLink(el, new Date(2026, 11, 9), '.fc-daygrid-day-number', containerEl);
    dispatchPress(dateLabel, 'pointerdown');
    dateLabel.dispatchEvent(new Event('touchstart', { bubbles: true, cancelable: true }));
    dispatchPress(dateLabel, 'mousedown');
    dateLabel.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

    // pointerdown keeps the calendar shell's focus handler; touchstart keeps swipe navigation.
    expect(seen).toEqual(['pointerdown', 'touchstart']);
    expect(openDailyNoteForDateMock).toHaveBeenCalledWith(
      expect.anything(),
      new Date(2026, 11, 9),
      { confirmBeforeCreate: true }
    );
  });

  it('keeps right-click presses bubbling to the date navigation menu', () => {
    const { containerEl, el, dateLabel } = setupDom();
    const seen: string[] = [];
    el.addEventListener('mousedown', event => seen.push(event.type));

    bindDailyNoteLink(el, new Date(2026, 11, 9), '.fc-daygrid-day-number', containerEl);
    dispatchPress(dateLabel, 'mousedown', 2);

    expect(seen).toEqual(['mousedown']);
    expect(openDailyNoteForDateMock).not.toHaveBeenCalled();
  });

  it('leaves the day cell body free for the create-event interaction', () => {
    const { containerEl, el } = setupDom();
    const seen: string[] = [];
    el.addEventListener('pointerdown', event => seen.push(event.type));
    el.addEventListener('click', event => seen.push(event.type));

    bindDailyNoteLink(el, new Date(2026, 11, 9), '.fc-daygrid-day-number', containerEl);
    dispatchPress(el, 'pointerdown');
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

    expect(seen).toEqual(['pointerdown', 'click']);
    expect(openDailyNoteForDateMock).not.toHaveBeenCalled();
  });

  it('passes the current confirmation preference to the daily note opener', () => {
    PluginState.setSettings({
      ...DEFAULT_SETTINGS,
      openDailyNoteOnDateClick: true,
      confirmBeforeCreatingDailyNote: false
    });
    const { containerEl, el, dateLabel } = setupDom();

    bindDailyNoteLink(el, new Date(2026, 11, 9), '.fc-daygrid-day-number', containerEl);
    dateLabel.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

    expect(openDailyNoteForDateMock).toHaveBeenCalledWith(
      expect.anything(),
      new Date(2026, 11, 9),
      { confirmBeforeCreate: false }
    );
  });

  it('does not bind when openDailyNoteOnDateClick is disabled', () => {
    PluginState.setSettings({
      ...DEFAULT_SETTINGS,
      openDailyNoteOnDateClick: false
    });
    const { containerEl, el, dateLabel } = setupDom();

    bindDailyNoteLink(el, new Date(2026, 11, 9), '.fc-daygrid-day-number', containerEl);

    expect(dateLabel.classList.contains('ofc-daily-note-link')).toBe(false);
    dateLabel.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(openDailyNoteForDateMock).not.toHaveBeenCalled();
  });

  it('only emits hover previews when the daily note exists', () => {
    const { containerEl, el, dateLabel } = setupDom();
    bindDailyNoteLink(el, new Date(2026, 11, 9), '.fc-daygrid-day-number', containerEl);

    dateLabel.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(hoverTrigger).not.toHaveBeenCalled();

    const file = { path: '01 Daily Notes/2026-12-09.md' };
    getDailyNoteForDateMock.mockReturnValue(file as never);
    dateLabel.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(hoverTrigger).toHaveBeenCalledTimes(1);
  });
});
