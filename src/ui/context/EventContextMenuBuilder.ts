import { PluginState } from '../../core/PluginState';
import { EventApi } from '@fullcalendar/core';
import { Menu } from 'obsidian';
import FullCalendarPlugin from '../../main';
import {
  CalendarProvider,
  CalendarProviderCapabilities,
  EventContextAction,
  ProviderEventContext,
  resolveProviderSupportsRecurrence,
  resolveProviderTaskSupport
} from '../../providers/Provider';
import { t } from '../../features/i18n/i18n';
import { LinkedNoteIndex } from '../../providers/utils/LinkedNoteIndex';
import { OFCEvent, isRecurringEvent } from '../../types';
import { getEventInstanceDate } from '../../core/time';
import { isHttpLocationUrl, normalizeEventLocation } from '../../utils/eventLocation';
import { extractMeetingUrl } from '../../utils/meetingUrl';
import { openExternalUrl } from '../../utils/openExternalUrl';
import { trackMenu } from '../../features/keyboard/menuTracker';

type ActionGroup = EventContextAction[];

function shouldShow(action: EventContextAction): boolean {
  return action.visible !== false;
}

function addActionGroup(menu: Menu, group: ActionGroup, hasPriorItems: { value: boolean }): void {
  const visibleActions = group.filter(shouldShow);
  if (visibleActions.length === 0) {
    return;
  }

  if (hasPriorItems.value) {
    menu.addSeparator();
  }

  for (const action of visibleActions) {
    menu.addItem(item => {
      item.setTitle(action.title);
      if (action.icon) {
        item.setIcon(action.icon);
      }
      if (action.disabled) {
        item.setDisabled(true);
      } else {
        item.onClick(() => {
          void action.run();
        });
      }
    });
  }

  hasPriorItems.value = true;
}

export function getContextMenuCapabilities(capabilities: CalendarProviderCapabilities): {
  allowGenericTaskActions: boolean;
  allowDisplayActions: boolean;
} {
  const taskSupport = resolveProviderTaskSupport(capabilities);
  return {
    allowGenericTaskActions:
      taskSupport === 'none' || capabilities.taskSupport === 'task-only'
        ? false
        : (capabilities.contextMenu?.allowGenericTaskActions ??
          (taskSupport === 'optional' && !capabilities.contextMenu?.providesNativeTaskSemantics)),
    allowDisplayActions: capabilities.contextMenu?.allowDisplayActions ?? true
  };
}

export async function openEventContextMenu(
  plugin: FullCalendarPlugin,
  eventApi: EventApi,
  mouseEvent: MouseEvent
): Promise<void> {
  const menu = new Menu();
  if (!PluginState.getCache()) {
    return;
  }

  const eventDetails = PluginState.getCache().store.getEventDetails(eventApi.id);
  if (!eventDetails) {
    return;
  }

  const { event, calendarId, location } = eventDetails;

  // Location URL & video conference actions: available for all events regardless of provider or editability.
  const hasPriorItems = { value: false };
  const locationUrl = normalizeEventLocation(event.location);
  const urlActions: ActionGroup = [];
  if (locationUrl && isHttpLocationUrl(locationUrl)) {
    urlActions.push({
      id: 'location:open-url',
      title: t('ui.view.contextMenu.openLocationUrl'),
      icon: 'external-link',
      run: async () => {
        window.open(locationUrl, '_blank');
      }
    });
  }
  const meetingUrl = extractMeetingUrl(event);
  if (meetingUrl) {
    urlActions.push({
      id: 'conference:join',
      title: t('ui.view.contextMenu.joinMeeting'),
      icon: 'video',
      run: async () => {
        openExternalUrl(meetingUrl);
      }
    });
  }
  if (urlActions.length > 0) {
    addActionGroup(menu, urlActions, hasPriorItems);
  }

  const provider = PluginState.getProviderRegistry().getInstance(calendarId);
  const capabilities = PluginState.getProviderRegistry().getCapabilities(calendarId);

  if (provider && capabilities) {
    const context: ProviderEventContext = {
      eventId: eventApi.id,
      event,
      calendarId,
      location,
      display: eventApi.display,
      title: eventApi.title,
      start: eventApi.start,
      startStr: eventApi.startStr,
      plugin
    };

    const isEditable = PluginState.getCache().isEventEditable(eventApi.id);
    if (isEditable) {
      const menuCapabilities = getContextMenuCapabilities(capabilities);

      addActionGroup(menu, buildDisplayActions(plugin, eventApi, menuCapabilities), hasPriorItems);
      addActionGroup(
        menu,
        await buildGenericTaskActions(plugin, capabilities, context, menuCapabilities),
        hasPriorItems
      );
      addActionGroup(menu, await buildProviderActions(provider, context), hasPriorItems);
      addActionGroup(
        menu,
        await buildNavigationActions(plugin, provider, context, true),
        hasPriorItems
      );
      addActionGroup(menu, buildDeleteActions(plugin, context), hasPriorItems);
    } else {
      addActionGroup(menu, await buildProviderActions(provider, context), hasPriorItems);
      addActionGroup(
        menu,
        await buildNavigationActions(plugin, provider, context, false),
        hasPriorItems
      );
    }
  }

  if (!hasPriorItems.value) {
    menu.addItem(item => {
      item.setTitle(t('ui.view.contextMenu.noActions')).setIcon('info').setDisabled(true);
    });
  }

  menu.showAtMouseEvent(mouseEvent);
  trackMenu(menu, 'eventContext');
}

function buildDisplayActions(
  _plugin: FullCalendarPlugin,
  eventApi: EventApi,
  menuCapabilities: { allowDisplayActions: boolean }
): ActionGroup {
  if (!menuCapabilities.allowDisplayActions || eventApi.display !== 'background') {
    return [];
  }

  return [
    {
      id: 'display:auto',
      title: `${t('modals.editEvent.fields.display.label')}: ${t(
        'modals.editEvent.fields.display.options.auto'
      )}`,
      icon: 'paintbrush',
      run: async () => {
        await PluginState.getCache().processEvent(eventApi.id, current => ({
          ...current,
          display: undefined
        }));
      }
    }
  ];
}

async function buildGenericTaskActions(
  _plugin: FullCalendarPlugin,
  capabilities: CalendarProviderCapabilities,
  context: ProviderEventContext,
  menuCapabilities: { allowGenericTaskActions: boolean }
): Promise<ActionGroup> {
  if (!menuCapabilities.allowGenericTaskActions) {
    return [];
  }
  // Suppress task conversion on recurring series or server-owned recurrence overrides when
  // the provider does not support recurring tasks (e.g., CalDAV VEVENT -> VTODO).
  if (
    (isRecurringEvent(context.event) || Boolean(context.event.recurrenceId)) &&
    !resolveProviderSupportsRecurrence(capabilities, true)
  ) {
    return [];
  }

  const tasks = await import('../../types/tasks');
  if (!tasks.isTask(context.event)) {
    return [
      {
        id: 'generic-task:add-checkbox',
        title: t('ui.view.contextMenu.turnIntoTask'),
        icon: 'check',
        run: async () => {
          await PluginState.getCache().processEvent(context.eventId, event =>
            tasks.toggleTask(event, false)
          );
        }
      }
    ];
  }

  return [
    {
      id: 'generic-task:remove-checkbox',
      title: t('ui.view.contextMenu.removeCheckbox'),
      icon: 'x',
      run: async () => {
        await PluginState.getCache().processEvent(context.eventId, tasks.unmakeTask);
      }
    }
  ];
}

async function buildProviderActions(
  provider: CalendarProvider<unknown>,
  context: ProviderEventContext
): Promise<ActionGroup> {
  return (await provider.getEventContextActions?.(context)) ?? [];
}

function getContextInstanceDate(context: ProviderEventContext): string | undefined {
  return getEventInstanceDate(
    context.start,
    context.event.allDay,
    context.event.allDay ? undefined : context.event.timezone,
    context.startStr
  );
}

async function buildNavigationActions(
  plugin: FullCalendarPlugin,
  provider: CalendarProvider<unknown>,
  context: ProviderEventContext,
  isEditable: boolean
): Promise<ActionGroup> {
  const actions: ActionGroup = [];

  // For providers that support linked notes (Google, CalDAV, Outlook, ICS, Holidays),
  // offer a single "Open linked note" action that creates the note when none exists yet.
  const linkedNoteProvider = provider as unknown as {
    linkedNoteIndex?: LinkedNoteIndex;
    createLinkedNote?: (event: OFCEvent, instanceDate?: string) => Promise<unknown>;
  };
  if (typeof linkedNoteProvider.createLinkedNote === 'function') {
    // Derive the instanceDate for recurring events the same way buildDeleteActions does.
    const instanceDate = isRecurringEvent(context.event)
      ? getContextInstanceDate(context)
      : undefined;
    actions.push({
      id: 'navigation:open-linked-note',
      title: t('ui.view.contextMenu.openLinkedNote'),
      icon: 'file-text',
      run: async () => {
        const { openOrCreateLinkedNote } = await import('../../utils/eventActions');
        await openOrCreateLinkedNote(plugin, context.calendarId, context.event, true, instanceDate);
      }
    });
  } else if (isEditable || Boolean(context.location?.path)) {
    // Local-note / vault-backed providers (including read-only Bases): navigate directly to the note file.
    actions.push({
      id: 'navigation:go-to-note',
      title: t('ui.view.contextMenu.goToNote'),
      icon: 'file-text',
      run: () => {
        if (!PluginState.getCache()) {
          return;
        }
        void import('../../utils/eventActions').then(({ openFileForEvent }) =>
          openFileForEvent(PluginState.getCache(), plugin.app, context.eventId)
        );
      }
    });
  }

  return actions;
}

export async function openEventNoteApi(
  plugin: FullCalendarPlugin,
  eventApi: EventApi
): Promise<boolean> {
  const cache = PluginState.getCache();
  const eventDetails = cache?.store.getEventDetails(eventApi.id);
  if (!eventDetails) {
    return false;
  }
  const { event, calendarId } = eventDetails;
  const provider = PluginState.getProviderRegistry().getInstance(calendarId);
  const linkedNoteProvider = provider as unknown as {
    createLinkedNote?: (ev: OFCEvent, instanceDate?: string) => Promise<unknown>;
  };

  if (typeof linkedNoteProvider?.createLinkedNote === 'function') {
    const instanceDate = isRecurringEvent(event)
      ? getEventInstanceDate(
          eventApi.start,
          event.allDay,
          event.allDay ? undefined : event.timezone,
          eventApi.startStr
        )
      : undefined;
    const { openOrCreateLinkedNote } = await import('../../utils/eventActions');
    await openOrCreateLinkedNote(plugin, calendarId, event, true, instanceDate);
    return true;
  }

  const { openFileForEvent } = await import('../../utils/eventActions');
  await openFileForEvent(cache, plugin.app, eventApi.id);
  return true;
}

export async function deleteEventFromContext(context: ProviderEventContext): Promise<boolean> {
  if (!PluginState.getCache()) {
    return false;
  }

  if ((context.event.type === 'recurring' || context.event.type === 'rrule') && context.start) {
    const instanceDate = getContextInstanceDate(context);
    await PluginState.getCache().deleteEvent(context.eventId, { instanceDate });
  } else {
    await PluginState.getCache().deleteEvent(context.eventId);
  }
  return true;
}

export function canDeleteEventApi(eventApi: EventApi): boolean {
  if (eventApi.extendedProps?.isShadow || eventApi.extendedProps?.isAgentGhost) {
    return false;
  }
  const cache = PluginState.getCache();
  if (!cache) {
    return false;
  }
  const eventDetails = cache.store.getEventDetails(eventApi.id);
  if (!eventDetails) {
    return false;
  }
  if (!cache.isEventEditable(eventApi.id)) {
    return false;
  }
  const capabilities = PluginState.getProviderRegistry().getCapabilities(eventDetails.calendarId);
  return Boolean(capabilities?.canDelete);
}

export async function deleteEventApi(
  plugin: FullCalendarPlugin,
  eventApi: EventApi
): Promise<boolean> {
  if (!canDeleteEventApi(eventApi)) {
    return false;
  }
  const cache = PluginState.getCache();
  const eventDetails = cache?.store.getEventDetails(eventApi.id);
  if (!eventDetails) {
    return false;
  }
  const { event, calendarId, location } = eventDetails;
  const context: ProviderEventContext = {
    eventId: eventApi.id,
    event,
    calendarId,
    location,
    display: eventApi.display,
    title: eventApi.title,
    start: eventApi.start,
    startStr: eventApi.startStr,
    plugin
  };
  return deleteEventFromContext(context);
}

function buildDeleteActions(
  _plugin: FullCalendarPlugin,
  context: ProviderEventContext
): ActionGroup {
  const capabilities = PluginState.getProviderRegistry().getCapabilities(context.calendarId);
  if (!capabilities?.canDelete) {
    return [];
  }

  return [
    {
      id: 'event:delete',
      title: t('ui.view.contextMenu.delete'),
      icon: 'trash-2',
      run: async () => {
        await deleteEventFromContext(context);
      }
    }
  ];
}
