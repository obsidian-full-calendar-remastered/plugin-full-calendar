/**
 * @file calendarDays.ts
 * @brief Which calendar day a FullCalendar element or date range belongs to.
 *
 * @description
 * FullCalendar formats `data-date` attributes and `datesSet` range strings directly from its
 * internal day markers, in the calendar's display timezone. They are the single source of truth
 * for calendar days. Converting FullCalendar's `Date` objects back to a day is not safe: the
 * system timezone may differ from the display timezone, and on days where DST starts at
 * midnight the `Date` for the day is 23:00 on the previous day.
 *
 * @license See LICENSE.md
 */

import { getEventTargetElement } from '../../../../utils/domUtils';

/**
 * The `YYYY-MM-DD` day an element belongs to, or `null` outside a day element. Accepts text nodes
 * and elements of Obsidian popout windows.
 */
export function getCalendarDayForElement(target: EventTarget | null): string | null {
  const dateAttr = getEventTargetElement(target)?.closest('[data-date]')?.getAttribute('data-date');
  return dateAttr ? dateAttr.slice(0, 10) : null;
}

/** The `YYYY-MM-DD` day of a FullCalendar range string such as `datesSet`'s `startStr`. */
export function getCalendarDayFromRangeString(rangeStr: string): string {
  return rangeStr.slice(0, 10);
}
