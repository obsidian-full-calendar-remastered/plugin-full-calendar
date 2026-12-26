/**
 * @file calendarInteractions.ts
 * @brief Mobile agenda drawer, event glow highlighting, task checkbox DOM binding,
 * and swipe/keyboard navigation for the calendar.
 *
 * @license See LICENSE.md
 */

import type { Calendar, EventApi } from '@fullcalendar/core';
import type { RecurringInstanceState } from '../../../../providers/Provider';
import { isLightColor } from '../../../calendar/utils';
import { getEventTargetElement } from '../../../../utils/domUtils';
import { syncEndedEventElements } from './calendarEventTiming';
import type { ExtraRenderProps } from './calendar';

export { createCalendarChildElement } from './calendarDom';
export {
  MOBILE_AGENDA_LAYOUT_STORAGE_KEY,
  createMobileAgendaManager,
  createMonthDayInteractionController,
  eventOccursOnDay,
  formatDateKeyInZone,
  getDayBoundsInZone,
  isSingleAllDaySpan,
  isTouchInteractionEvent,
  type MobileAgendaManager
} from './mobileMonthAgenda';

export function getEventInstanceKey(event: {
  id?: string;
  title?: string;
  start?: Date | string | null;
  startStr?: string;
}): string {
  const baseId = event.id || event.title || 'event';
  let startMs = 0;
  if (event.start instanceof Date) {
    startMs = event.start.getTime();
  } else if (event.start) {
    startMs = new Date(event.start).getTime();
  } else if (event.startStr) {
    startMs = new Date(event.startStr).getTime();
  }
  return `${baseId}::${Number.isNaN(startMs) ? 0 : startMs}`;
}

export function findCurrentOrNextEvent(
  events: EventApi[],
  options?: { highlightCurrentOrNextEvent?: boolean; nowMs?: number }
): EventApi | null {
  if (options?.highlightCurrentOrNextEvent === false) {
    return null;
  }

  const nowMs = options?.nowMs ?? Date.now();
  let currentCandidate: EventApi | null = null;
  let currentCandidateEnd = Number.POSITIVE_INFINITY;
  let nextCandidate: EventApi | null = null;
  let nextCandidateStart = Number.POSITIVE_INFINITY;

  for (const event of events) {
    if (event.extendedProps?.isShadow || !event.start || event.allDay) {
      continue;
    }

    const startMs = event.start.getTime();
    const rawEndMs = event.end?.getTime() ?? startMs;
    if (rawEndMs < nowMs) {
      continue;
    }
    const endMs = rawEndMs <= startMs ? startMs + 1 : rawEndMs;

    if (startMs <= nowMs && nowMs < endMs) {
      if (endMs < currentCandidateEnd) {
        currentCandidate = event;
        currentCandidateEnd = endMs;
      }
      continue;
    }

    if (startMs > nowMs && startMs < nextCandidateStart) {
      nextCandidate = event;
      nextCandidateStart = startMs;
    }
  }

  return currentCandidate ?? nextCandidate;
}

export function createEventHighlightManager(
  containerEl: HTMLElement,
  settings: ExtraRenderProps | undefined,
  getCalendar: () => Calendar | null,
  interactionDocument: Document
): {
  updateCurrentOrNextEventHighlight: (providedEvents?: EventApi[]) => void;
  syncEndedEvents: (providedEvents?: EventApi[]) => void;
  isInstanceHighlighted: (instanceKey: string) => boolean;
  destroy: () => void;
} {
  let currentActiveInstanceKey: string | null = null;

  const escapeCss = (val: string): string => {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
      return CSS.escape(val);
    }
    return val.replace(/["\\#.:\s]/g, '\\$&');
  };

  const setClass = (el: HTMLElement, cls: string, force: boolean) => {
    if (typeof el.toggleClass === 'function') {
      el.toggleClass(cls, force);
    } else {
      el.classList.toggle(cls, force);
    }
  };

  const toggleEventHighlightByInstanceKey = (instanceKey: string, add: boolean) => {
    const escapedKey = escapeCss(instanceKey);
    const elements = containerEl.querySelectorAll<HTMLElement>(
      `[data-event-instance-key="${escapedKey}"]`
    );
    elements.forEach(el => {
      setClass(el, 'ofc-event-current-or-next', add);

      const harness = el.closest<HTMLElement>(
        '.fc-timegrid-event-harness, .fc-daygrid-event-harness, .fc-timeline-event-harness'
      );
      if (harness) {
        setClass(harness, 'ofc-event-current-or-next-harness', add);
      }
    });
  };

  const resolveLiveEvents = (providedEvents?: EventApi[]): EventApi[] => {
    if (providedEvents) {
      return providedEvents;
    }
    const cal = getCalendar();
    if (typeof cal?.getEvents === 'function') {
      return cal.getEvents();
    }
    return Array.isArray(cal) ? (cal as EventApi[]) : [];
  };

  const syncEndedEvents = (providedEvents?: EventApi[]) => {
    syncEndedEventElements(containerEl, {
      enabled: Boolean(settings?.dimEndedEvents),
      events: resolveLiveEvents(providedEvents),
      getInstanceKey: getEventInstanceKey
    });
  };

  const updateCurrentOrNextEventHighlight = (providedEvents?: EventApi[]) => {
    const events = resolveLiveEvents(providedEvents);
    syncEndedEventElements(containerEl, {
      enabled: Boolean(settings?.dimEndedEvents),
      events,
      getInstanceKey: getEventInstanceKey
    });

    if (!settings?.highlightCurrentOrNextEvent) {
      currentActiveInstanceKey = null;
      containerEl.querySelectorAll<HTMLElement>('.ofc-event-current-or-next').forEach(el => {
        setClass(el, 'ofc-event-current-or-next', false);
        const harness = el.closest<HTMLElement>(
          '.fc-timegrid-event-harness, .fc-daygrid-event-harness, .fc-timeline-event-harness'
        );
        if (harness) {
          setClass(harness, 'ofc-event-current-or-next-harness', false);
        }
      });
      containerEl
        .querySelectorAll<HTMLElement>('.ofc-event-current-or-next-harness')
        .forEach(harness => {
          setClass(harness, 'ofc-event-current-or-next-harness', false);
        });
      return;
    }

    const activeEvent = findCurrentOrNextEvent(events, {
      highlightCurrentOrNextEvent: settings.highlightCurrentOrNextEvent
    });
    const nextActiveInstanceKey = activeEvent ? getEventInstanceKey(activeEvent) : null;

    // Clean up any elements that are no longer the target active instance
    containerEl.querySelectorAll<HTMLElement>('.ofc-event-current-or-next').forEach(el => {
      const key = el.getAttribute('data-event-instance-key');
      if (!nextActiveInstanceKey || key !== nextActiveInstanceKey) {
        setClass(el, 'ofc-event-current-or-next', false);
        const harness = el.closest<HTMLElement>(
          '.fc-timegrid-event-harness, .fc-daygrid-event-harness, .fc-timeline-event-harness'
        );
        if (harness) {
          setClass(harness, 'ofc-event-current-or-next-harness', false);
        }
      }
    });

    // Clean up any orphaned harness elements
    containerEl
      .querySelectorAll<HTMLElement>('.ofc-event-current-or-next-harness')
      .forEach(harness => {
        const hasActiveEvent = harness.querySelector('.ofc-event-current-or-next');
        if (!hasActiveEvent) {
          setClass(harness, 'ofc-event-current-or-next-harness', false);
        }
      });

    if (nextActiveInstanceKey) {
      toggleEventHighlightByInstanceKey(nextActiveInstanceKey, true);
    }

    currentActiveInstanceKey = nextActiveInstanceKey;
  };

  const isInstanceHighlighted = (instanceKey: string): boolean => {
    return !!currentActiveInstanceKey && currentActiveInstanceKey === instanceKey;
  };

  const activeHighlightInterval = window.setInterval(updateCurrentOrNextEventHighlight, 60_000);
  const onVisibilityChange = () => {
    if (interactionDocument.visibilityState === 'visible') {
      updateCurrentOrNextEventHighlight();
    }
  };
  interactionDocument.addEventListener('visibilitychange', onVisibilityChange);

  const destroy = () => {
    window.clearInterval(activeHighlightInterval);
    interactionDocument.removeEventListener('visibilitychange', onVisibilityChange);
  };

  return {
    updateCurrentOrNextEventHighlight,
    syncEndedEvents,
    isInstanceHighlighted,
    destroy
  };
}

export function attachTaskCheckbox(options: {
  event: EventApi;
  el: HTMLElement;
  eventColor: string;
  toggleTask?: (event: EventApi, isComplete: boolean) => Promise<boolean>;
  getRecurringInstanceState?: (event: EventApi) => Promise<RecurringInstanceState | null>;
}): void {
  const { event, el, eventColor, toggleTask, getRecurringInstanceState } = options;
  if (!toggleTask || !event.extendedProps.isTask) {
    return;
  }

  const checkbox = createEl('input', {
    attr: { type: 'checkbox' }
  });
  checkbox.checked = !!event.extendedProps.taskCompleted;

  const syncVisualState = (state: RecurringInstanceState | null) => {
    const completed = state?.completed ?? checkbox.checked;
    const skipped = state?.skipped ?? false;

    checkbox.checked = completed;
    el.toggleClass('ofc-task-completed', completed);
    el.toggleClass('ofc-task-skipped', skipped);
  };

  checkbox.onclick = async e => {
    e.stopPropagation();
    if (e.target) {
      const ret = await toggleTask(event, (e.target as HTMLInputElement).checked);
      if (!ret) {
        (e.target as HTMLInputElement).checked = !(e.target as HTMLInputElement).checked;
      }
    }
  };

  if (getRecurringInstanceState) {
    void (async () => {
      const instanceState = await getRecurringInstanceState(event);
      if (!instanceState) {
        return;
      }
      syncVisualState(instanceState);
    })();
  }

  const effectiveTextColor =
    event.textColor || (eventColor && isLightColor(eventColor) ? 'black' : 'white');
  if (effectiveTextColor === 'black') {
    checkbox.addClass('ofc-checkbox-black');
  } else {
    checkbox.addClass('ofc-checkbox-white');
  }

  if (checkbox.checked) {
    el.addClass('ofc-task-completed');
  }

  const container =
    el.querySelector('.fc-event-time') ||
    el.querySelector('.fc-event-title') ||
    el.querySelector('.fc-list-event-title');

  container?.addClass('ofc-has-checkbox');
  container?.prepend(checkbox);
}

export function setupCalendarNavigationGestures(options: {
  containerEl: HTMLElement;
  getCalendar: () => Calendar | null;
  interactionDocument: Document;
  onCoarseNavigate?: (direction: -1 | 1) => void;
  shouldSkipKeyboardNavigation?: () => boolean;
}): {
  cancelSwipeGesture: () => void;
  teardown: () => void;
} {
  const {
    containerEl,
    getCalendar,
    interactionDocument,
    onCoarseNavigate,
    shouldSkipKeyboardNavigation
  } = options;

  const SWIPE_MIN_DISTANCE = 60;
  const SWIPE_DIRECTION_RATIO = 1.2;
  const SWIPE_EDGE_MARGIN = 30;

  let touchStartX: number | null = null;
  let touchStartY: number | null = null;
  let swipeEnabled = false;

  const cancelSwipeGesture = () => {
    touchStartX = null;
    touchStartY = null;
    swipeEnabled = false;
  };

  const isEditableTarget = (target: EventTarget | null): boolean => {
    const element = getEventTargetElement(target);
    if (!element || typeof element.closest !== 'function') {
      return false;
    }

    if (
      element.closest(
        'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]'
      )
    ) {
      return true;
    }

    return (
      !containerEl.contains(element) &&
      !!element.closest('.cm-content, .cm-editor, .markdown-source-view, .markdown-preview-view')
    );
  };

  const onPointerDownFocus = (event: PointerEvent) => {
    if (isEditableTarget(event.target)) {
      return;
    }

    containerEl.focus({ preventScroll: true });
  };

  const onKeyDownNavigate = (event: KeyboardEvent) => {
    if (event.defaultPrevented) {
      return;
    }

    if (shouldSkipKeyboardNavigation?.()) {
      return;
    }

    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
      return;
    }

    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }

    if (isEditableTarget(event.target) || isEditableTarget(interactionDocument.activeElement)) {
      return;
    }

    if (event.shiftKey) {
      if (onCoarseNavigate) {
        event.preventDefault();
        onCoarseNavigate(event.key === 'ArrowLeft' ? -1 : 1);
      }
      return;
    }

    event.preventDefault();
    const cal = getCalendar();
    if (event.key === 'ArrowLeft') {
      cal?.prev();
      return;
    }

    cal?.next();
  };

  const onTouchStartNavigate = (event: TouchEvent) => {
    const targetEl = getEventTargetElement(event.target);
    if (
      event.touches.length !== 1 ||
      isEditableTarget(event.target) ||
      targetEl?.closest('.ofc-mobile-agenda-resizer')
    ) {
      cancelSwipeGesture();
      return;
    }

    const touch = event.touches[0];
    const screenWidth = interactionDocument.defaultView?.innerWidth ?? window.innerWidth;
    if (
      touch.clientX <= SWIPE_EDGE_MARGIN ||
      (screenWidth > 0 && touch.clientX >= screenWidth - SWIPE_EDGE_MARGIN)
    ) {
      cancelSwipeGesture();
      return;
    }

    touchStartX = touch.clientX;
    touchStartY = touch.clientY;
    swipeEnabled = true;
  };

  const onTouchEndNavigate = (event: TouchEvent) => {
    if (!swipeEnabled || touchStartX === null || touchStartY === null || !event.changedTouches[0]) {
      cancelSwipeGesture();
      return;
    }

    const touch = event.changedTouches[0];
    const deltaX = touch.clientX - touchStartX;
    const deltaY = touch.clientY - touchStartY;

    cancelSwipeGesture();

    if (Math.abs(deltaX) < SWIPE_MIN_DISTANCE) {
      return;
    }

    if (Math.abs(deltaX) < Math.abs(deltaY) * SWIPE_DIRECTION_RATIO) {
      return;
    }

    const cal = getCalendar();
    if (deltaX < 0) {
      cal?.next();
      return;
    }

    cal?.prev();
  };

  const onTouchCancelNavigate = () => {
    cancelSwipeGesture();
  };

  containerEl.addEventListener('pointerdown', onPointerDownFocus);
  containerEl.addEventListener('keydown', onKeyDownNavigate);
  containerEl.addEventListener('touchstart', onTouchStartNavigate, { passive: true });
  containerEl.addEventListener('touchend', onTouchEndNavigate, { passive: true });
  containerEl.addEventListener('touchcancel', onTouchCancelNavigate, { passive: true });

  const teardown = () => {
    containerEl.removeEventListener('pointerdown', onPointerDownFocus);
    containerEl.removeEventListener('keydown', onKeyDownNavigate);
    containerEl.removeEventListener('touchstart', onTouchStartNavigate);
    containerEl.removeEventListener('touchend', onTouchEndNavigate);
    containerEl.removeEventListener('touchcancel', onTouchCancelNavigate);
  };

  return {
    cancelSwipeGesture,
    teardown
  };
}
