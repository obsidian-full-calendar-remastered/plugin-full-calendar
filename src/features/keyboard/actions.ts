/**
 * @file actions.ts
 * @brief Single source of truth for all keyboard actions in Full Calendar.
 *
 * @description
 * Every action defines its id, group, i18n label key, default bindings, optional hint target,
 * and execution handler. The dispatcher, hint painter, shortcuts modal, and Obsidian command
 * registration all read directly from `KEY_ACTIONS`.
 *
 * Keep this module lightweight: modals, NLP, and context menus are loaded via dynamic `import()`.
 *
 * @license See LICENSE.md
 */

import type { Calendar, EventApi } from '@fullcalendar/core';
import type { App } from 'obsidian';
import type FullCalendarPlugin from '../../main';
import { PluginState } from '../../core/PluginState';
import { getKeyboardSettings, updateKeyboardSettings } from './keyboardSettings';
import type { TrackedMenuSource } from './menuTracker';

export type KeyActionGroup = 'navigate' | 'view' | 'panels' | 'events' | 'help';

export const KEY_ACTION_GROUP_ORDER: readonly KeyActionGroup[] = [
  'navigate',
  'view',
  'panels',
  'events',
  'help'
];

export const KEY_ACTION_GROUP_LABEL_KEYS: Readonly<Record<KeyActionGroup, string>> = {
  navigate: 'keyboard.groups.navigate',
  view: 'keyboard.groups.view',
  panels: 'keyboard.groups.panels',
  events: 'keyboard.groups.events',
  help: 'keyboard.groups.help'
};

export interface FocusedEventInfo {
  api: EventApi;
  el: HTMLElement;
}

export interface KeyboardHost {
  readonly app: App;
  readonly plugin: FullCalendarPlugin;
  readonly rootEl: HTMLElement;
  isActive(): boolean;
  getCalendar(): Calendar | null;
  showWorkspaceSwitcher(ev?: MouseEvent): void;
  openAnalysis(): void | Promise<void>;
  showDateNavigation(ev: MouseEvent): void;
  triggerCoarseJump(direction: -1 | 1): boolean;
  stepZoom(direction: 1 | -1): boolean;
  isCockpitAvailable(): boolean;
  setCockpitCollapsed(collapsed: boolean): boolean;
  toggleCockpit(): boolean;
  modifyEvent(newEvent: EventApi, oldEvent: EventApi): Promise<boolean>;
}

export interface KeyActionContext {
  host: KeyboardHost;
  clickButton(selector: string): boolean;
  focusedEvent(): FocusedEventInfo | null;
  evt?: KeyboardEvent;
}

export interface KeyAction {
  readonly id: string;
  readonly group: KeyActionGroup;
  readonly labelKey: string;
  readonly defaultKeys: string[];
  readonly hintTarget?: string | ((root: HTMLElement) => Element | null);
  readonly repeatable?: boolean;
  /** Global actions can be run from the command palette even when no calendar view is focused. */
  readonly availableGlobally?: boolean;
  /** Skip registering an Obsidian command when an equivalent command already exists in main.ts. */
  readonly skipCommand?: boolean;
  /** Toolbar dropdown menu source(s) toggled by this action. */
  readonly menuSources?: readonly TrackedMenuSource[];
  /** True when the shortcut only intercepts keys while an event element is focused. */
  readonly requiresFocusedEvent?: boolean;
  run(ctx: KeyActionContext): boolean | void | Promise<unknown>;
}

function getOwnerWindow(el: HTMLElement) {
  return el.ownerDocument?.defaultView ?? window;
}

function createSyntheticMouseEventAtElement(el: Element, type = 'click'): MouseEvent {
  const rect = el.getBoundingClientRect();
  const win = el.ownerDocument?.defaultView ?? window;
  return new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: rect.left + Math.min(rect.width / 2, 16),
    clientY: rect.bottom || rect.top + 8,
    view: win
  });
}

function createSyntheticMouseEventAtCenter(el: HTMLElement): MouseEvent {
  const rect = el.getBoundingClientRect();
  return new MouseEvent('click', {
    bubbles: true,
    cancelable: true,
    clientX: rect.left + rect.width / 2,
    clientY: rect.top + rect.height / 2,
    view: getOwnerWindow(el)
  });
}

/**
 * Parses a FullCalendar `slotDuration` value (string like `"00:30:00"` or duration object)
 * into milliseconds. Defaults to 30 minutes when unavailable.
 */
function resolveSlotDurationMs(cal: Calendar | null): number {
  const DEFAULT_MS = 30 * 60 * 1000;
  if (!cal || typeof cal.getOption !== 'function') {
    return DEFAULT_MS;
  }
  const raw = cal.getOption('slotDuration');
  if (typeof raw === 'string') {
    const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(raw.trim());
    if (match) {
      const hours = Number(match[1]) || 0;
      const mins = Number(match[2]) || 0;
      const secs = Number(match[3]) || 0;
      const ms = (hours * 3600 + mins * 60 + secs) * 1000;
      if (ms > 0) return ms;
    }
  } else if (raw && typeof raw === 'object') {
    const dur = raw as {
      hours?: number;
      minutes?: number;
      seconds?: number;
      milliseconds?: number;
    };
    const ms =
      (dur.hours ?? 0) * 3600000 +
      (dur.minutes ?? 0) * 60000 +
      (dur.seconds ?? 0) * 1000 +
      (dur.milliseconds ?? 0);
    if (ms > 0) return ms;
  }
  return DEFAULT_MS;
}

function snapshotEventApi(api: EventApi): EventApi {
  return {
    id: api.id,
    title: api.title,
    display: api.display,
    groupId: api.groupId,
    start: api.start ? new Date(api.start.getTime()) : null,
    end: api.end ? new Date(api.end.getTime()) : null,
    startStr: api.startStr,
    endStr: api.endStr,
    allDay: api.allDay,
    extendedProps: { ...api.extendedProps },
    getResources: typeof api.getResources === 'function' ? () => api.getResources() : () => []
  } as unknown as EventApi;
}

function canMutateEvent(api: EventApi): boolean {
  if (!api.start) return false;
  if (api.extendedProps?.isShadow || api.extendedProps?.isAgentGhost) return false;
  const cache = PluginState.getCache();
  if (!cache || !cache.isEventEditable(api.id)) return false;
  return true;
}

function commitEventMutation(
  ctx: KeyActionContext,
  api: EventApi,
  snapshot: EventApi,
  prevStart: Date,
  prevEnd: Date | null,
  prevAllDay: boolean
): void {
  const revert = () => {
    api.setDates(prevStart, prevEnd, { allDay: prevAllDay });
  };
  void ctx.host.modifyEvent(api, snapshot).then(
    ok => {
      if (!ok) revert();
    },
    () => {
      revert();
    }
  );
}

function moveFocusedEventByMs(
  ctx: KeyActionContext,
  deltaMs: number,
  allowAllDay: boolean
): boolean {
  const focused = ctx.focusedEvent();
  if (!focused) return false;
  const { api } = focused;
  if (!canMutateEvent(api) || !api.start) return false;
  if (api.allDay && !allowAllDay) return false;

  const prevStart = new Date(api.start.getTime());
  const prevEnd = api.end ? new Date(api.end.getTime()) : null;
  const prevAllDay = api.allDay;
  const snapshot = snapshotEventApi(api);

  if (typeof api.moveDates === 'function') {
    api.moveDates({ milliseconds: deltaMs });
  } else {
    const nextStart = new Date(prevStart.getTime() + deltaMs);
    const nextEnd = prevEnd ? new Date(prevEnd.getTime() + deltaMs) : null;
    api.setDates(nextStart, nextEnd, { allDay: prevAllDay });
  }

  commitEventMutation(ctx, api, snapshot, prevStart, prevEnd, prevAllDay);
  return true;
}

function resizeFocusedEventByMs(ctx: KeyActionContext, deltaMs: number): boolean {
  const focused = ctx.focusedEvent();
  if (!focused) return false;
  const { api } = focused;
  if (!canMutateEvent(api) || !api.start || api.allDay) return false;

  const prevStart = new Date(api.start.getTime());
  const prevEnd = api.end ? new Date(api.end.getTime()) : null;
  const baseEnd = prevEnd ?? new Date(prevStart.getTime() + Math.abs(deltaMs));
  const nextEnd = new Date(baseEnd.getTime() + deltaMs);
  if (nextEnd.getTime() <= prevStart.getTime()) {
    return false;
  }

  const snapshot = snapshotEventApi(api);
  api.setEnd(nextEnd);

  commitEventMutation(ctx, api, snapshot, prevStart, prevEnd, false);
  return true;
}

function getSectionHeaderTarget(index: number): (root: HTMLElement) => Element | null {
  return (root: HTMLElement) => {
    const headers = root.querySelectorAll('.ofc-calendar-sidebar .ofc-sidebar-section-header');
    return headers.item(index) ?? null;
  };
}

function toggleCockpitSection(host: KeyboardHost, index: number): boolean {
  if (!host.isCockpitAvailable()) return false;
  host.setCockpitCollapsed(false);
  const win = getOwnerWindow(host.rootEl);
  const tryClick = (): boolean => {
    const header = getSectionHeaderTarget(index)(host.rootEl);
    if (!(header instanceof win.HTMLElement)) return false;
    header.click();
    return true;
  };
  if (tryClick()) return true;
  // Cockpit modules mount lazily when expanded; wait a frame and retry.
  win.requestAnimationFrame(() => {
    if (!host.rootEl.isConnected) return;
    tryClick();
  });
  return true;
}

function focusAgentInput(host: KeyboardHost): boolean {
  if (!host.isCockpitAvailable()) return false;
  host.setCockpitCollapsed(false);

  const attemptFocus = (): boolean => {
    const agentSection = host.rootEl.querySelector<HTMLElement>('.ofc-sidebar-section-agent');
    if (!agentSection) return false;
    if (agentSection.classList.contains('is-collapsed')) {
      const header = agentSection.querySelector<HTMLElement>('.ofc-sidebar-section-header');
      header?.click();
    }
    const textarea = agentSection.querySelector<HTMLTextAreaElement>('textarea');
    if (textarea) {
      textarea.focus();
      return true;
    }
    return false;
  };

  if (attemptFocus()) return true;
  const win = getOwnerWindow(host.rootEl);
  win.requestAnimationFrame(() => {
    if (!host.rootEl.isConnected) return;
    attemptFocus();
  });
  return true;
}

function getVisibleFocusableEvents(rootEl: HTMLElement, preferredEl?: HTMLElement): HTMLElement[] {
  const raw = Array.from(rootEl.querySelectorAll<HTMLElement>('.fc-event[tabindex]')).filter(el => {
    if (el.classList.contains('fc-event-shadow')) return false;
    return el.offsetParent !== null;
  });

  // Deduplicate multi-day event segments that share the same event id so focus steps
  // cleanly across distinct events instead of hopping between segments of one event.
  const result: HTMLElement[] = [];
  const indexByEventId = new Map<string, number>();
  for (const el of raw) {
    const eventId =
      el.getAttribute('data-event-id') ||
      el.closest('[data-event-id]')?.getAttribute('data-event-id');
    if (!eventId) {
      result.push(el);
      continue;
    }
    const existingIdx = indexByEventId.get(eventId);
    if (existingIdx === undefined) {
      indexByEventId.set(eventId, result.length);
      result.push(el);
    } else if (preferredEl && el === preferredEl) {
      result[existingIdx] = el;
    }
  }
  return result;
}

function focusAdjacentEvent(
  ctx: KeyActionContext,
  delta: 1 | -1,
  requireExistingFocus: boolean
): boolean {
  const focused = ctx.focusedEvent();
  const events = getVisibleFocusableEvents(ctx.host.rootEl, focused?.el);
  if (events.length === 0) return false;
  if (!focused) {
    if (requireExistingFocus) return false;
    const target = delta > 0 ? events[0] : events[events.length - 1];
    target.focus();
    target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    return true;
  }
  const currentIdx = events.indexOf(focused.el);
  const nextIdx =
    currentIdx === -1
      ? delta > 0
        ? 0
        : events.length - 1
      : (currentIdx + delta + events.length) % events.length;
  const target = events[nextIdx];
  target.focus();
  target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  return true;
}

export async function openKeyboardShortcutsModal(app: App): Promise<void> {
  const { KeyboardShortcutsModal } = await import('./ui/KeyboardShortcutsModal');
  new KeyboardShortcutsModal(app).open();
}

export const KEY_ACTIONS: readonly KeyAction[] = [
  // Navigate
  {
    id: 'nav.prev',
    group: 'navigate',
    labelKey: 'keyboard.actions.nav.prev',
    defaultKeys: ['ArrowLeft', 'k'],
    hintTarget: '.fc-prev-button',
    repeatable: true,
    run: ctx => {
      if (ctx.clickButton('.fc-prev-button')) return true;
      const cal = ctx.host.getCalendar();
      if (!cal) return false;
      cal.prev();
      return true;
    }
  },
  {
    id: 'nav.next',
    group: 'navigate',
    labelKey: 'keyboard.actions.nav.next',
    defaultKeys: ['ArrowRight', 'j'],
    hintTarget: '.fc-next-button',
    repeatable: true,
    run: ctx => {
      if (ctx.clickButton('.fc-next-button')) return true;
      const cal = ctx.host.getCalendar();
      if (!cal) return false;
      cal.next();
      return true;
    }
  },
  {
    id: 'nav.prevJump',
    group: 'navigate',
    labelKey: 'keyboard.actions.nav.prevJump',
    defaultKeys: ['Shift+ArrowLeft'],
    hintTarget: '.fc-prevJump-button',
    repeatable: true,
    run: ctx => ctx.clickButton('.fc-prevJump-button') || ctx.host.triggerCoarseJump(-1)
  },
  {
    id: 'nav.nextJump',
    group: 'navigate',
    labelKey: 'keyboard.actions.nav.nextJump',
    defaultKeys: ['Shift+ArrowRight'],
    hintTarget: '.fc-nextJump-button',
    repeatable: true,
    run: ctx => ctx.clickButton('.fc-nextJump-button') || ctx.host.triggerCoarseJump(1)
  },
  {
    id: 'nav.today',
    group: 'navigate',
    labelKey: 'keyboard.actions.nav.today',
    defaultKeys: ['t'],
    hintTarget: '.fc-today-button',
    run: ctx => {
      if (ctx.clickButton('.fc-today-button')) return true;
      const cal = ctx.host.getCalendar();
      if (!cal) return false;
      cal.today();
      return true;
    }
  },
  {
    id: 'nav.goto',
    group: 'navigate',
    labelKey: 'keyboard.actions.nav.goto',
    defaultKeys: ['g'],
    hintTarget: '.fc-navigate-button',
    menuSources: ['navigate'],
    run: ctx => {
      if (ctx.clickButton('.fc-navigate-button')) return true;
      if (!ctx.host.getCalendar()) return false;
      ctx.host.showDateNavigation(createSyntheticMouseEventAtCenter(ctx.host.rootEl));
      return true;
    }
  },

  // View
  {
    id: 'view.day',
    group: 'view',
    labelKey: 'keyboard.actions.view.day',
    defaultKeys: ['d'],
    run: ctx => {
      const cal = ctx.host.getCalendar();
      if (!cal) return false;
      cal.changeView('timeGridDay');
      return true;
    }
  },
  {
    id: 'view.week',
    group: 'view',
    labelKey: 'keyboard.actions.view.week',
    defaultKeys: ['w'],
    run: ctx => {
      const cal = ctx.host.getCalendar();
      if (!cal) return false;
      cal.changeView('timeGridWeek');
      return true;
    }
  },
  {
    id: 'view.month',
    group: 'view',
    labelKey: 'keyboard.actions.view.month',
    defaultKeys: ['m'],
    run: ctx => {
      const cal = ctx.host.getCalendar();
      if (!cal) return false;
      cal.changeView('dayGridMonth');
      return true;
    }
  },
  {
    id: 'view.list',
    group: 'view',
    labelKey: 'keyboard.actions.view.list',
    defaultKeys: ['a'],
    run: ctx => {
      const cal = ctx.host.getCalendar();
      if (!cal) return false;
      cal.changeView('listWeek');
      return true;
    }
  },
  {
    id: 'view.menu',
    group: 'view',
    labelKey: 'keyboard.actions.view.menu',
    defaultKeys: ['v'],
    hintTarget: '.fc-views-button, .fc-more-button',
    menuSources: ['views', 'more'],
    run: ctx => ctx.clickButton('.fc-views-button') || ctx.clickButton('.fc-more-button')
  },
  {
    id: 'view.timeline',
    group: 'view',
    labelKey: 'keyboard.actions.view.timeline',
    defaultKeys: ['Shift+V'],
    hintTarget: '.fc-timeline-button',
    menuSources: ['timeline'],
    run: ctx => ctx.clickButton('.fc-timeline-button')
  },
  {
    id: 'view.zoomIn',
    group: 'view',
    labelKey: 'keyboard.actions.view.zoomIn',
    defaultKeys: ['=', '+'],
    repeatable: true,
    run: ctx => ctx.host.stepZoom(1)
  },
  {
    id: 'view.zoomOut',
    group: 'view',
    labelKey: 'keyboard.actions.view.zoomOut',
    defaultKeys: ['-'],
    repeatable: true,
    run: ctx => ctx.host.stepZoom(-1)
  },

  // Panels
  {
    id: 'panel.workspace',
    group: 'panels',
    labelKey: 'keyboard.actions.panel.workspace',
    defaultKeys: ['Shift+W'],
    hintTarget: '.fc-workspace-button',
    menuSources: ['workspace'],
    run: ctx => {
      if (ctx.clickButton('.fc-workspace-button')) return true;
      ctx.host.showWorkspaceSwitcher();
      return true;
    }
  },
  {
    id: 'panel.search',
    group: 'panels',
    labelKey: 'keyboard.actions.panel.search',
    defaultKeys: ['/'],
    hintTarget: '.fc-search-button',
    run: ctx => {
      if (ctx.clickButton('.fc-search-button')) return true;
      const input = ctx.host.rootEl.querySelector<HTMLInputElement>('.ofc-toolbar-search-input');
      if (!input) return false;
      input.focus();
      input.select();
      return true;
    }
  },
  {
    id: 'panel.analysis',
    group: 'panels',
    labelKey: 'keyboard.actions.panel.analysis',
    defaultKeys: ['Shift+A'],
    hintTarget: '.fc-analysis-button',
    run: ctx => {
      if (ctx.clickButton('.fc-analysis-button')) return true;
      void ctx.host.openAnalysis();
      return true;
    }
  },
  {
    id: 'panel.cockpit',
    group: 'panels',
    labelKey: 'keyboard.actions.panel.cockpit',
    defaultKeys: ['['],
    hintTarget: '.ofc-sidebar-collapse-btn, .ofc-sidebar-expand-tab',
    run: ctx => ctx.host.toggleCockpit()
  },
  {
    id: 'panel.section1',
    group: 'panels',
    labelKey: 'keyboard.actions.panel.section1',
    defaultKeys: ['Alt+1'],
    hintTarget: getSectionHeaderTarget(0),
    run: ctx => toggleCockpitSection(ctx.host, 0)
  },
  {
    id: 'panel.section2',
    group: 'panels',
    labelKey: 'keyboard.actions.panel.section2',
    defaultKeys: ['Alt+2'],
    hintTarget: getSectionHeaderTarget(1),
    run: ctx => toggleCockpitSection(ctx.host, 1)
  },
  {
    id: 'panel.section3',
    group: 'panels',
    labelKey: 'keyboard.actions.panel.section3',
    defaultKeys: ['Alt+3'],
    hintTarget: getSectionHeaderTarget(2),
    run: ctx => toggleCockpitSection(ctx.host, 2)
  },
  {
    id: 'panel.section4',
    group: 'panels',
    labelKey: 'keyboard.actions.panel.section4',
    defaultKeys: ['Alt+4'],
    hintTarget: getSectionHeaderTarget(3),
    run: ctx => toggleCockpitSection(ctx.host, 3)
  },
  {
    id: 'panel.agent',
    group: 'panels',
    labelKey: 'keyboard.actions.panel.agent',
    defaultKeys: ['i'],
    hintTarget: '.ofc-sidebar-section-agent .ofc-sidebar-section-header',
    run: ctx => focusAgentInput(ctx.host)
  },
  {
    id: 'panel.refresh',
    group: 'panels',
    labelKey: 'keyboard.actions.panel.refresh',
    defaultKeys: ['Shift+R'],
    hintTarget: '.ofc-sidebar-refresh-btn',
    run: ctx => ctx.clickButton('.ofc-sidebar-refresh-btn')
  },
  {
    id: 'panel.toggleAllSections',
    group: 'panels',
    labelKey: 'keyboard.actions.panel.toggleAllSections',
    defaultKeys: ['Shift+C'],
    hintTarget: '.ofc-sidebar-toggle-all-btn',
    run: ctx => ctx.clickButton('.ofc-sidebar-toggle-all-btn')
  },

  // Events
  {
    id: 'event.new',
    group: 'events',
    labelKey: 'keyboard.actions.event.new',
    defaultKeys: ['c', 'n'],
    availableGlobally: true,
    skipCommand: true,
    run: () => {
      PluginState.getInternalAPI().openCreateModal();
      return true;
    }
  },
  {
    id: 'event.quickAdd',
    group: 'events',
    labelKey: 'keyboard.actions.event.quickAdd',
    defaultKeys: ['q'],
    availableGlobally: true,
    skipCommand: true,
    run: ctx => {
      void import('../nlp/registerNLPCommand').then(({ openNLPCommandModal }) => {
        openNLPCommandModal(ctx.host.plugin);
      });
      return true;
    }
  },
  {
    id: 'event.focusFirst',
    group: 'events',
    labelKey: 'keyboard.actions.event.focusFirst',
    defaultKeys: ['f'],
    run: ctx => {
      const target = getVisibleFocusableEvents(ctx.host.rootEl)[0];
      if (!target) return false;
      target.focus();
      target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      return true;
    }
  },
  {
    id: 'event.focusNext',
    group: 'events',
    labelKey: 'keyboard.actions.event.focusNext',
    defaultKeys: ['ArrowDown', 'Shift+J'],
    repeatable: true,
    run: ctx => focusAdjacentEvent(ctx, 1, ctx.evt?.key === 'ArrowDown')
  },
  {
    id: 'event.focusPrev',
    group: 'events',
    labelKey: 'keyboard.actions.event.focusPrev',
    defaultKeys: ['ArrowUp', 'Shift+K'],
    repeatable: true,
    run: ctx => focusAdjacentEvent(ctx, -1, ctx.evt?.key === 'ArrowUp')
  },
  {
    id: 'event.open',
    group: 'events',
    labelKey: 'keyboard.actions.event.open',
    defaultKeys: ['e'],
    requiresFocusedEvent: true,
    run: ctx => {
      const focused = ctx.focusedEvent();
      if (!focused) return false;
      focused.el.click();
      return true;
    }
  },
  {
    id: 'event.openNote',
    group: 'events',
    labelKey: 'keyboard.actions.event.openNote',
    defaultKeys: ['o'],
    requiresFocusedEvent: true,
    run: ctx => {
      const focused = ctx.focusedEvent();
      if (!focused) return false;
      void import('../../ui/context/EventContextMenuBuilder').then(({ openEventNoteApi }) => {
        void openEventNoteApi(ctx.host.plugin, focused.api);
      });
      return true;
    }
  },
  {
    id: 'event.toggleDone',
    group: 'events',
    labelKey: 'keyboard.actions.event.toggleDone',
    defaultKeys: ['x'],
    requiresFocusedEvent: true,
    run: ctx => {
      const focused = ctx.focusedEvent();
      if (!focused) return false;
      const checkbox = focused.el.querySelector<HTMLInputElement>('input[type="checkbox"]');
      if (!checkbox) return false;
      checkbox.click();
      return true;
    }
  },
  {
    id: 'event.contextMenu',
    group: 'events',
    labelKey: 'keyboard.actions.event.contextMenu',
    defaultKeys: ['Shift+F10', 'ContextMenu'],
    menuSources: ['eventContext'],
    requiresFocusedEvent: true,
    run: ctx => {
      const focused = ctx.focusedEvent();
      if (!focused) return false;
      const mouseEv = createSyntheticMouseEventAtElement(focused.el, 'contextmenu');
      void import('../../ui/context/EventContextMenuBuilder').then(({ openEventContextMenu }) => {
        void openEventContextMenu(ctx.host.plugin, focused.api, mouseEv);
      });
      return true;
    }
  },
  {
    id: 'event.delete',
    group: 'events',
    labelKey: 'keyboard.actions.event.delete',
    defaultKeys: ['Delete'],
    requiresFocusedEvent: true,
    run: ctx => {
      const focused = ctx.focusedEvent();
      if (!focused) return false;
      const { api } = focused;
      const eventTitle = api.title || '';
      void Promise.all([
        import('../../ui/modals/ConfirmModal'),
        import('../../ui/context/EventContextMenuBuilder'),
        import('../i18n/i18n')
      ]).then(([{ ConfirmModal }, { canDeleteEventApi, deleteEventApi }, { t }]) => {
        if (!canDeleteEventApi(api)) {
          return;
        }
        const storedEvent = PluginState.getCache()?.getEventById(api.id);
        const isRecurring = storedEvent?.type === 'recurring' || storedEvent?.type === 'rrule';
        const bodyKey = isRecurring
          ? 'keyboard.deleteConfirm.bodyRecurring'
          : 'keyboard.deleteConfirm.body';
        new ConfirmModal(ctx.host.app, {
          title: t('keyboard.deleteConfirm.title'),
          body: t(bodyKey, { title: eventTitle }),
          confirmText: t('ui.view.contextMenu.delete'),
          tone: 'destructive',
          onConfirm: () => {
            void deleteEventApi(ctx.host.plugin, api);
          }
        }).open();
      });
      return true;
    }
  },
  {
    id: 'event.moveEarlier',
    group: 'events',
    labelKey: 'keyboard.actions.event.moveEarlier',
    defaultKeys: ['Alt+ArrowUp'],
    repeatable: true,
    requiresFocusedEvent: true,
    run: ctx => moveFocusedEventByMs(ctx, -resolveSlotDurationMs(ctx.host.getCalendar()), false)
  },
  {
    id: 'event.moveLater',
    group: 'events',
    labelKey: 'keyboard.actions.event.moveLater',
    defaultKeys: ['Alt+ArrowDown'],
    repeatable: true,
    requiresFocusedEvent: true,
    run: ctx => moveFocusedEventByMs(ctx, resolveSlotDurationMs(ctx.host.getCalendar()), false)
  },
  {
    id: 'event.movePrevDay',
    group: 'events',
    labelKey: 'keyboard.actions.event.movePrevDay',
    defaultKeys: ['Alt+ArrowLeft'],
    repeatable: true,
    requiresFocusedEvent: true,
    run: ctx => moveFocusedEventByMs(ctx, -24 * 60 * 60 * 1000, true)
  },
  {
    id: 'event.moveNextDay',
    group: 'events',
    labelKey: 'keyboard.actions.event.moveNextDay',
    defaultKeys: ['Alt+ArrowRight'],
    repeatable: true,
    requiresFocusedEvent: true,
    run: ctx => moveFocusedEventByMs(ctx, 24 * 60 * 60 * 1000, true)
  },
  {
    id: 'event.shorten',
    group: 'events',
    labelKey: 'keyboard.actions.event.shorten',
    defaultKeys: ['Alt+Shift+ArrowUp'],
    repeatable: true,
    requiresFocusedEvent: true,
    run: ctx => resizeFocusedEventByMs(ctx, -resolveSlotDurationMs(ctx.host.getCalendar()))
  },
  {
    id: 'event.lengthen',
    group: 'events',
    labelKey: 'keyboard.actions.event.lengthen',
    defaultKeys: ['Alt+Shift+ArrowDown'],
    repeatable: true,
    requiresFocusedEvent: true,
    run: ctx => resizeFocusedEventByMs(ctx, resolveSlotDurationMs(ctx.host.getCalendar()))
  },

  // Help
  {
    id: 'help.shortcuts',
    group: 'help',
    labelKey: 'keyboard.actions.help.shortcuts',
    defaultKeys: ['?'],
    availableGlobally: true,
    run: ctx => {
      void openKeyboardShortcutsModal(ctx.host.app);
      return true;
    }
  },
  {
    id: 'help.toggleHints',
    group: 'help',
    labelKey: 'keyboard.actions.help.toggleHints',
    defaultKeys: ['Shift+H'],
    availableGlobally: true,
    run: () => {
      const current = getKeyboardSettings().showHints;
      void updateKeyboardSettings(kbd => {
        kbd.showHints = !current;
      });
      return true;
    }
  }
];

export function getKeyActionById(id: string): KeyAction | undefined {
  return KEY_ACTIONS.find(action => action.id === id);
}
