/**
 * @file calendarEventLocation.ts
 * @brief Modular DOM helpers for rendering event locations in FullCalendar list views
 * and the mobile month-view agenda drawer.
 *
 * @license See LICENSE.md
 */

import type { EventApi } from '@fullcalendar/core';
import { setIcon } from 'obsidian';
import { isHttpLocationUrl, normalizeEventLocation } from '../../../../utils/eventLocation';
import { openExternalUrl } from '../../../../utils/openExternalUrl';
import { createCalendarChildElement } from './calendarDom';

export interface AppendEventLocationOptions {
  extraClass?: string;
  /**
   * When true (default), standalone HTTP(S) URLs render as clickable external links
   * that stop click propagation. Set false for unapproved preview rows (e.g. agent ghosts).
   */
  interactiveLinks?: boolean;
}

/**
 * Renders a normalized event location badge (icon + text or clickable HTTP(S) link)
 * inside `parent`. Returns the created element, or `null` when `rawLocation` is empty.
 */
export function appendEventLocationElement(
  parent: HTMLElement,
  rawLocation: unknown,
  options?: AppendEventLocationOptions
): HTMLElement | null {
  const normalized = normalizeEventLocation(rawLocation);
  if (!normalized) {
    return null;
  }

  const interactiveLinks = options?.interactiveLinks ?? true;
  const tooltip = typeof rawLocation === 'string' ? rawLocation.trim() : normalized;
  const cls = options?.extraClass
    ? `ofc-event-location ${options.extraClass}`
    : 'ofc-event-location';
  const locationEl = createCalendarChildElement(parent, 'span', {
    cls,
    attr: { title: tooltip }
  });

  const iconEl = createCalendarChildElement(locationEl, 'span', {
    cls: 'ofc-event-location-icon',
    attr: { 'aria-hidden': 'true' }
  });
  if (typeof setIcon === 'function') {
    setIcon(iconEl, 'map-pin');
  }

  if (interactiveLinks && isHttpLocationUrl(normalized)) {
    const linkEl = createCalendarChildElement(locationEl, 'a', {
      cls: 'ofc-event-location-text ofc-event-location-link',
      text: normalized,
      attr: {
        href: normalized,
        target: '_blank',
        rel: 'noopener noreferrer'
      }
    });
    linkEl.addEventListener('click', ev => {
      ev.preventDefault();
      ev.stopPropagation();
      openExternalUrl(normalized);
    });
  } else {
    createCalendarChildElement(locationEl, 'span', {
      cls: 'ofc-event-location-text',
      text: normalized
    });
  }

  return locationEl;
}

/**
 * Augments a FullCalendar list-view event row (`.fc-list-event`) with the event's
 * location from `event.extendedProps.location`, preserving FullCalendar's native
 * title anchor, keyboard accessibility, task checkboxes, and ghost overlays.
 */
export function attachListEventLocation(options: {
  event: EventApi;
  el: HTMLElement;
  viewType?: string;
  interactiveLinks?: boolean;
}): void {
  const { event, el, viewType, interactiveLinks } = options;
  const isListRow = el.classList.contains('fc-list-event') || !!viewType?.startsWith('list');
  if (!isListRow) {
    return;
  }

  const titleCell = el.querySelector<HTMLElement>('.fc-list-event-title');
  if (!titleCell) {
    return;
  }

  // Idempotent cleanup if the row is ever re-decorated in place.
  titleCell.querySelectorAll('.ofc-list-event-location').forEach(node => node.remove());
  titleCell.classList.remove('ofc-has-location');

  const locationEl = appendEventLocationElement(titleCell, event.extendedProps?.location, {
    extraClass: 'ofc-list-event-location',
    interactiveLinks
  });
  if (!locationEl) {
    return;
  }

  // Place class on titleCell (whose static className is not rewritten by FullCalendar's midnight NowTimer).
  titleCell.classList.add('ofc-has-location');

  // Keep location positioned before any agent ghost overlay nodes if already mounted.
  const firstGhostChild = titleCell.querySelector<HTMLElement>(
    '.ofc-ghost-overlay-badge, .ofc-ghost-badge, .ofc-ghost-hover-actions'
  );
  if (firstGhostChild) {
    titleCell.insertBefore(locationEl, firstGhostChild);
  }
}
