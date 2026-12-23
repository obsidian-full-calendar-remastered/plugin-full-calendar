/**
 * @jest-environment jsdom
 */
import { getCalendarDayForElement } from './calendarDays';

/** A day element with a label link inside, like FullCalendar renders. */
const dayWithLabel = (doc: Document, date: string, text: string): HTMLAnchorElement => {
  const day = doc.createElement('div');
  day.setAttribute('data-date', date);
  const label = doc.createElement('a');
  label.textContent = text;
  day.appendChild(label);
  doc.body.appendChild(day);
  return label;
};

describe('getCalendarDayForElement', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('reads the day of an element inside a day cell', () => {
    expect(getCalendarDayForElement(dayWithLabel(document, '2026-12-09', '9'))).toBe('2026-12-09');
  });

  it('reads the day when the event target is the text inside the label', () => {
    const text = dayWithLabel(document, '2026-12-09', '9').firstChild!;

    expect(text.nodeType).toBe(Node.TEXT_NODE);
    expect(getCalendarDayForElement(text)).toBe('2026-12-09');
  });

  it('reads the day of an element from another window (an Obsidian popout)', () => {
    const iframe = document.createElement('iframe');
    document.body.appendChild(iframe);
    const label = dayWithLabel(iframe.contentDocument!, '2026-12-09T00:00:00', 'Wed 9');

    // This is why `instanceof Element` cannot be used: each window has its own class.
    expect(label instanceof Element).toBe(false);
    expect(getCalendarDayForElement(label)).toBe('2026-12-09');
  });

  it('returns null outside a day and for targets that are not nodes', () => {
    const outside = document.createElement('div');
    document.body.appendChild(outside);

    expect(getCalendarDayForElement(outside)).toBeNull();
    expect(getCalendarDayForElement(null)).toBeNull();
    expect(getCalendarDayForElement(window)).toBeNull();
  });
});
