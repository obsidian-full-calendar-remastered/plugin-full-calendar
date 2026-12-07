/**
 * @file calendarInteractions.ts
 * @brief Mobile agenda drawer, event glow highlighting, task checkbox DOM binding,
 * and swipe/keyboard navigation for the calendar.
 *
 * @license See LICENSE.md
 */

import type { Calendar, EventApi, EventClickArg } from '@fullcalendar/core';
import { setIcon } from 'obsidian';
import type { RecurringInstanceState } from '../../../../providers/Provider';
import { t } from '../../../../features/i18n/i18n';
import { isLightColor } from '../../../calendar/utils';
import type { ExtraRenderProps } from './calendar';
import { getToolbarLocaleTag } from './calendarToolbar';

export function createMobileAgendaManager(
  containerEl: HTMLElement,
  _isNarrow: boolean,
  settings?: ExtraRenderProps
): {
  updateMobileAgenda: (
    date: Date,
    cal: Calendar | null,
    wrappedEventClick?: (info: EventClickArg) => void
  ) => void;
  openAgendaForDate: (
    date: Date,
    cal: Calendar | null,
    wrappedEventClick?: (info: EventClickArg) => void
  ) => void;
  hideMobileAgenda: (cal: Calendar | null) => void;
  destroy: () => void;
} {
  const parentEl = containerEl.parentElement;
  let agendaEl: HTMLElement | null = null;
  let agendaCollapsed = true;

  const getOrCreateAgendaEl = (): HTMLElement | null => {
    if (agendaEl) return agendaEl;
    if (!parentEl) return null;
    agendaEl = parentEl.querySelector<HTMLElement>('.ofc-mobile-agenda');
    if (!agendaEl) {
      agendaEl = parentEl.createDiv({ cls: 'ofc-mobile-agenda' });
    }
    return agendaEl;
  };

  const applyContainerSplitHeight = (el: HTMLElement, cal: Calendar | null) => {
    el.toggleClass('is-collapsed', agendaCollapsed);
    if (agendaCollapsed) {
      containerEl.setCssProps({ height: '', flex: '1 1 0' });
    } else {
      containerEl.setCssProps({ height: '58%', flex: '0 0 58%' });
    }
    cal?.updateSize();
  };

  const hideMobileAgenda = (cal: Calendar | null) => {
    const el = agendaEl ?? parentEl?.querySelector<HTMLElement>('.ofc-mobile-agenda') ?? null;
    if (el) {
      el.setCssProps({ display: 'none' });
    }
    containerEl.setCssProps({ height: '', flex: '1 1 0' });
    if (cal) {
      cal.updateSize();
    }
  };

  const updateMobileAgenda = (
    date: Date,
    cal: Calendar | null,
    wrappedEventClick?: (info: EventClickArg) => void
  ) => {
    const el = getOrCreateAgendaEl();
    if (!el || !cal) return;

    const localeTag = getToolbarLocaleTag();
    el.setCssProps({ display: 'flex' });
    applyContainerSplitHeight(el, cal);

    el.empty();

    const headerEl = el.createDiv({ cls: 'ofc-mobile-agenda-header' });
    const titleGroup = headerEl.createDiv({ cls: 'ofc-mobile-agenda-header-left' });
    const toggleLabel = agendaCollapsed ? t('ui.view.agenda.open') : t('ui.view.agenda.close');
    const chevronBtn = titleGroup.createEl('button', {
      cls: 'clickable-icon collapse-icon ofc-mobile-agenda-chevron',
      attr: {
        type: 'button',
        'aria-expanded': String(!agendaCollapsed),
        'aria-label': toggleLabel,
        title: toggleLabel
      }
    });
    setIcon(chevronBtn, 'chevron-down');

    const formattedDate = new Intl.DateTimeFormat(localeTag, {
      weekday: 'long',
      month: 'long',
      day: 'numeric'
    }).format(date);
    titleGroup.createEl('h4', { text: formattedDate });

    const toggleCollapsed = () => {
      agendaCollapsed = !agendaCollapsed;
      applyContainerSplitHeight(el, cal);
      const nextLabel = agendaCollapsed ? t('ui.view.agenda.open') : t('ui.view.agenda.close');
      chevronBtn.setAttribute('aria-expanded', String(!agendaCollapsed));
      chevronBtn.setAttribute('aria-label', nextLabel);
      chevronBtn.setAttribute('title', nextLabel);
    };

    chevronBtn.addEventListener('click', ev => {
      ev.stopPropagation();
      toggleCollapsed();
    });

    headerEl.addEventListener('click', () => {
      toggleCollapsed();
    });

    const headerActions = headerEl.createDiv({ cls: 'ofc-mobile-agenda-header-actions' });

    if (settings?.onAddForDate) {
      const addBtn = headerActions.createEl('button', {
        cls: 'clickable-icon ofc-mobile-agenda-add-btn',
        attr: {
          type: 'button',
          'aria-label': t('commands.newEvent'),
          title: t('commands.newEvent')
        }
      });
      setIcon(addBtn, 'plus');
      addBtn.addEventListener('click', ev => {
        ev.stopPropagation();
        settings.onAddForDate?.(new Date(date));
      });
    }

    const listEl = el.createDiv({ cls: 'ofc-mobile-agenda-list' });

    const startOfDay = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    const endOfDay = startOfDay + 24 * 60 * 60 * 1000;

    const dayEvents = cal.getEvents().filter((event: EventApi) => {
      if (event.extendedProps?.isShadow) return false;
      const eventStart = event.start?.getTime() || 0;
      const eventEnd = event.end?.getTime() || eventStart;
      if (event.allDay && eventEnd === eventStart) {
        return eventStart >= startOfDay && eventStart < endOfDay;
      }
      return eventStart < endOfDay && eventEnd > startOfDay;
    });

    if (dayEvents.length === 0) {
      listEl.createDiv({ cls: 'ofc-mobile-agenda-empty', text: t('ui.view.agenda.noEvents') });
      return;
    }

    dayEvents.sort((a: EventApi, b: EventApi) => {
      if (a.allDay && !b.allDay) return -1;
      if (!a.allDay && b.allDay) return 1;
      const aStart = a.start?.getTime() || 0;
      const bStart = b.start?.getTime() || 0;
      return aStart - bStart;
    });

    dayEvents.forEach((event: EventApi) => {
      const itemEl = listEl.createDiv({ cls: 'ofc-mobile-agenda-item' });
      const isTaskEvent = Boolean(event.extendedProps?.isTask);
      const isCompleted = Boolean(event.extendedProps?.taskCompleted);
      if (isCompleted) {
        itemEl.addClass('ofc-task-completed');
      }

      if (isTaskEvent && settings?.toggleTask) {
        const checkbox = itemEl.createEl('input', {
          cls: 'ofc-mobile-agenda-checkbox',
          attr: { type: 'checkbox' }
        });
        checkbox.checked = isCompleted;
        checkbox.addEventListener('click', ev => ev.stopPropagation());
        checkbox.addEventListener('change', () => {
          const targetDone = checkbox.checked;
          itemEl.toggleClass('ofc-task-completed', targetDone);
          void settings.toggleTask?.(event, targetDone).then(ok => {
            if (!ok) {
              checkbox.checked = !targetDone;
              itemEl.toggleClass('ofc-task-completed', !targetDone);
            }
          });
        });
      } else {
        const dotEl = itemEl.createDiv({ cls: 'ofc-mobile-agenda-item-dot' });
        const eventColor =
          event.backgroundColor || event.borderColor || 'var(--interactive-accent)';
        dotEl.setCssProps({ backgroundColor: eventColor });
      }

      const timeEl = itemEl.createDiv({ cls: 'ofc-mobile-agenda-item-time' });
      if (event.allDay) {
        timeEl.setText(t('ui.view.agenda.allDay'));
      } else if (event.start) {
        const startStr = new Intl.DateTimeFormat(localeTag, {
          hour: 'numeric',
          minute: '2-digit',
          hour12: !settings?.timeFormat24h
        }).format(event.start);

        let endStr = '';
        if (event.end) {
          endStr = ` - ${new Intl.DateTimeFormat(localeTag, {
            hour: 'numeric',
            minute: '2-digit',
            hour12: !settings?.timeFormat24h
          }).format(event.end)}`;
        }
        timeEl.setText(`${startStr}${endStr}`);
      }

      itemEl.createDiv({ cls: 'ofc-mobile-agenda-item-title', text: event.title });

      itemEl.addEventListener('click', ev => {
        if (wrappedEventClick && cal) {
          wrappedEventClick({
            event,
            el: itemEl,
            jsEvent: ev,
            view: cal.view
          } as unknown as EventClickArg);
        }
      });
    });
  };

  const openAgendaForDate = (
    date: Date,
    cal: Calendar | null,
    wrappedEventClick?: (info: EventClickArg) => void
  ) => {
    agendaCollapsed = false;
    updateMobileAgenda(date, cal, wrappedEventClick);
  };

  const destroy = () => {
    if (agendaEl) {
      agendaEl.remove();
      agendaEl = null;
    }
  };

  return {
    updateMobileAgenda,
    openAgendaForDate,
    hideMobileAgenda,
    destroy
  };
}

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

  const updateCurrentOrNextEventHighlight = (providedEvents?: EventApi[]) => {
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

    const events = providedEvents ?? getCalendar()?.getEvents() ?? [];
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

  if (container) {
    if (!container.querySelector('.ofc-event-text') && container.childNodes.length > 0) {
      const textSpan = container.ownerDocument.createElement('span');
      textSpan.className = 'ofc-event-text';
      while (container.firstChild) {
        textSpan.appendChild(container.firstChild);
      }
      container.appendChild(textSpan);
    }
    container.addClass('ofc-has-checkbox');
    container.prepend(checkbox);
  }
}

export function setupCalendarNavigationGestures(options: {
  containerEl: HTMLElement;
  getCalendar: () => Calendar | null;
  interactionDocument: Document;
}): {
  cancelSwipeGesture: () => void;
  teardown: () => void;
} {
  const { containerEl, getCalendar, interactionDocument } = options;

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
    let element: Element | null = null;
    if (target instanceof Element) {
      element = target;
    } else if (target instanceof Node && target.nodeType === Node.ELEMENT_NODE) {
      element = target as Element;
    } else if (
      target &&
      typeof (target as unknown as { instanceOf?: (cls: unknown) => boolean }).instanceOf ===
        'function'
    ) {
      element = (target as unknown as { instanceOf: (cls: unknown) => boolean }).instanceOf(Element)
        ? (target as Element)
        : null;
    }

    if (!element || typeof element.closest !== 'function') {
      return false;
    }

    return !!element.closest(
      'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], .cm-content, .cm-editor, .markdown-source-view, .markdown-preview-view'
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

    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
      return;
    }

    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
      return;
    }

    if (isEditableTarget(event.target) || isEditableTarget(interactionDocument.activeElement)) {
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
    if (event.touches.length !== 1 || isEditableTarget(event.target)) {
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
