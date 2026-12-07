import { showNotice } from '../../utils/showNotice';
/**
 * @file event_modal.ts
 * @brief Provides functions to launch React-based modals for creating and editing events.
 *
 * @description
 * This file serves as the bridge between Obsidian's imperative UI system and
 * the declarative React world. The `launchCreateModal` and `launchEditModal`
 * functions are responsible for creating a `ReactModal` instance and mounting
 * the `EditEvent` React component within it, passing all necessary props and
 * callbacks for event submission and deletion.
 *
 * @see ReactModal.ts
 * @see components/EditEvent.tsx
 *
 * @exports launchCreateModal
 * @exports launchEditModal
 *
 * @license See LICENSE.md
 */

import { PluginState } from '../../core/PluginState';
import * as React from 'react';
import ReactModal from '../ReactModal';
import { TFile } from 'obsidian';

import { OFCEvent, isRecurringEvent } from '../../types';
import { EditEvent } from './EditEvent';
import { EventDetails } from './EventDetails';
import FullCalendarPlugin from '../../main';
import { ConfirmModal } from './ConfirmModal';
import { openOrCreateLinkedNote } from '../../utils/eventActions';
import { openLinkedFileInExistingLeafOrNew } from '../../utils/leafUtils';
import { t } from '../../features/i18n/i18n';
import { LinkedNoteIndex } from '../../providers/utils/LinkedNoteIndex';
import { selectDefaultCalendar, type WritableCalendarOption } from '../../utils/writableCalendars';
import type { TasksPluginProvider } from '../../providers/tasks/TasksPluginProvider';

export function launchCreateModal(
  plugin: FullCalendarPlugin,
  partialEvent: Partial<OFCEvent>,
  defaultCalendarId?: string | null
) {
  const { candidates: writableCalendars, index: resolvedIdx } =
    selectDefaultCalendar(defaultCalendarId);

  const calendars: WritableCalendarOption[] = [...writableCalendars];
  const registry = PluginState.getProviderRegistry();
  for (const source of registry.getAllSources()) {
    if (source.type === 'tasks' && !calendars.some(existing => existing.id === source.id)) {
      calendars.push({
        id: source.id,
        type: source.type,
        name: source.name || 'Obsidian Tasks'
      });
    }
  }

  const finalCalIdx = writableCalendars.length > 0 ? resolvedIdx : calendars.length > 0 ? 0 : -1;

  if (calendars.length === 0 || finalCalIdx < 0) {
    showNotice(t('modals.editEvent.errors.createNoCalendars'));
    return;
  }

  const noteSuggestions =
    plugin.app?.vault
      ?.getMarkdownFiles?.()
      .map(file => file.path)
      .sort((a, b) => a.localeCompare(b)) ?? [];
  const tasksSettings = PluginState.getSettings().tasksIntegration;
  const activeFilePath = plugin.app?.workspace?.getActiveFile?.()?.path || '';
  const defaultTaskNotePath =
    tasksSettings?.defaultTaskNotePath?.trim() ||
    tasksSettings?.lastTaskTargetNotePath?.trim() ||
    activeFilePath ||
    noteSuggestions.find(p => /(^|\/)(tasks?|задач)/i.test(p)) ||
    noteSuggestions[0] ||
    '';

  // MODIFICATION: Get available categories
  const availableCategories = PluginState.getCache().getAllCategories();

  new ReactModal(plugin.app, closeModal =>
    Promise.resolve(
      React.createElement(EditEvent, {
        initialEvent: partialEvent,
        calendars,
        defaultCalendarIndex: finalCalIdx,
        availableCategories,
        noteSuggestions,
        defaultTargetNotePath: defaultTaskNotePath,
        enableCategory: PluginState.getSettings().enableAdvancedCategorization,
        enableBackgroundEvents: PluginState.getSettings().enableBackgroundEvents,
        enableReminders: PluginState.getSettings().enableReminders,
        onClose: () => closeModal(),
        submit: async (data, calendarIndex, extra) => {
          const targetCalendar = calendars[calendarIndex];
          const calendarId = targetCalendar.id;
          try {
            if (targetCalendar.type === 'tasks') {
              const provider = registry.getInstance(calendarId) as TasksPluginProvider | undefined;
              const targetNotePath = (extra?.targetNotePath || defaultTaskNotePath).trim();
              if (!provider || typeof provider.createTaskInNote !== 'function') {
                throw new Error('Obsidian Tasks provider is unavailable.');
              }
              if (!targetNotePath) {
                showNotice(t('notices.tasks.configureNoteFirst'));
                return;
              }
              const eventDate =
                data.type === 'single'
                  ? data.date
                  : data.type === 'recurring'
                    ? data.startRecur
                    : data.startDate;
              const created = await provider.createTaskInNote({
                title: data.title,
                date: eventDate || null,
                startTime: data.allDay ? null : data.startTime,
                endTime: data.allDay ? null : data.endTime,
                allDay: data.allDay,
                targetNotePath,
                openTasksModal: Boolean(extra?.openTasksModal),
                syncToCache: true
              });
              if (!created && extra?.openTasksModal) {
                return;
              }
            } else {
              // Note: The data source layer is now responsible for constructing the full title.
              // The `data` object here has a clean title and category.
              await PluginState.getCache().addEvent(calendarId, data);
            }
          } catch (e) {
            if (e instanceof Error) {
              showNotice(t('modals.editEvent.errors.createError', { message: e.message }));
              console.error(e);
            }
          }
          closeModal();
        },
        mode: 'create'
      })
    )
  ).open();
}

/**
 * @file
 * Provides the `launchEditModal` function for displaying and handling the event editing modal
 * in the FullCalendar plugin UI. This modal allows users to edit, move, or delete calendar events,
 * including handling inherited properties from recurring parent events and category selection.
 * Integrates with the plugin's cache and settings, and supports error handling and user confirmations.
 */
export function launchEditModal(
  plugin: FullCalendarPlugin,
  eventId: string,
  instanceDate?: string
) {
  const eventToEdit = PluginState.getCache().getEventById(eventId);
  if (!eventToEdit) {
    throw new Error("Cannot edit event that doesn't exist.");
  }
  const eventDetails = PluginState.getCache().store.getEventDetails(eventId);
  if (!eventDetails) {
    throw new Error(`Cannot edit event with ID ${eventId} that doesn't exist in the store.`);
  }
  const calId = eventDetails.calendarId; // This is the RUNTIME ID.

  let location = eventDetails.location;
  const provider = PluginState.getProviderRegistry().getInstance(calId);
  if (provider && 'linkedNoteIndex' in provider && provider.linkedNoteIndex) {
    const linkedFile = (provider.linkedNoteIndex as LinkedNoteIndex).resolveLinkedFile(
      eventToEdit,
      instanceDate
    );
    if (linkedFile) {
      location = { path: linkedFile.path, lineNumber: undefined };
    } else if (isRecurringEvent(eventToEdit) && instanceDate) {
      location = null;
    }
  }

  const calendars = PluginState.getProviderRegistry()
    .getAllSources()
    .filter(s => s.type !== 'FOR_TEST_ONLY')
    .map(info => {
      const instance = PluginState.getProviderRegistry().getInstance(info.id);
      if (!instance) return null;
      const capabilities = instance.getCapabilities();
      if (!capabilities.canEdit && !capabilities.canCreate) return null;

      return {
        id: info.id,
        type: info.type,
        name: info.name || ''
      };
    })
    .filter((c): c is NonNullable<typeof c> => !!c);

  const calIdx = calendars.findIndex(({ id }) => id === calId);
  const availableCategories = PluginState.getCache().getAllCategories();

  new ReactModal(plugin.app, closeModal => {
    const onAttemptEditInherited = () => {
      new ConfirmModal(
        plugin.app,
        t('modals.editEvent.confirmations.editParentTitle'),
        t('modals.editEvent.confirmations.editParentMessage'),
        () => {
          void (async () => {
            if (eventToEdit.type === 'single' && eventToEdit.recurringEventId) {
              const parentLocalId = eventToEdit.recurringEventId;
              const parentGlobalId = `${calId}::${parentLocalId}`; // <-- CHANGE calendarId to calId
              const parentSessionId = await PluginState.getCache().getSessionId(parentGlobalId);
              if (parentSessionId) {
                closeModal();
                launchEditModal(plugin, parentSessionId);
              } else {
                showNotice(t('modals.editEvent.errors.parentNotFound'));
              }
            }
          })();
        }
      ).open();
    };

    return Promise.resolve(
      React.createElement(EditEvent, {
        initialEvent: eventToEdit,
        calendars,
        defaultCalendarIndex: calIdx,
        availableCategories,
        enableCategory: PluginState.getSettings().enableAdvancedCategorization,
        enableBackgroundEvents: PluginState.getSettings().enableBackgroundEvents,
        enableReminders: PluginState.getSettings().enableReminders,
        onClose: () => closeModal(),
        submit: async (data, calendarIndex) => {
          try {
            const newCalendarSettingsId = calendars[calendarIndex].id;
            const oldCalendarSettingsId = eventDetails.calendarId;

            if (newCalendarSettingsId !== oldCalendarSettingsId) {
              await PluginState.getCache().moveEventToCalendar(
                eventId,
                newCalendarSettingsId,
                data
              );
            } else {
              await PluginState.getCache().updateEventWithId(eventId, data);
            }
          } catch (e) {
            if (e instanceof Error) {
              showNotice(t('modals.editEvent.errors.updateError', { message: e.message }));
              console.error(e);
            }
          }
          closeModal();
        },
        open: async () => {
          if (location) {
            const file = plugin.app.vault.getAbstractFileByPath(location.path);
            if (file instanceof TFile) {
              await openLinkedFileInExistingLeafOrNew(plugin.app, file);
            }
          } else {
            await openOrCreateLinkedNote(plugin, calId, eventToEdit, true, instanceDate);
          }
          closeModal();
        },
        deleteEvent: async () => {
          try {
            await PluginState.getCache().deleteEvent(eventId, { instanceDate });
            closeModal();
          } catch (e) {
            if (e instanceof Error) {
              showNotice(t('modals.editEvent.errors.deleteError', { message: e.message }));
              console.error(e);
            }
          }
        },
        onAttemptEditInherited, // Pass the new handler as a prop
        mode: 'edit'
      })
    );
  }).open();
}

export function launchEventDetailsModal(
  plugin: FullCalendarPlugin,
  eventId: string,
  instanceDate?: string
) {
  const event = PluginState.getCache().getEventById(eventId);
  if (!event) {
    showNotice(t('modals.editEvent.errors.eventNotFound'));
    return;
  }
  const eventDetails = PluginState.getCache().store.getEventDetails(eventId);
  if (!eventDetails) {
    showNotice(t('modals.editEvent.errors.detailsNotFound'));
    return;
  }

  const calendarId = eventDetails.calendarId;
  const calendar = PluginState.getProviderRegistry().getSource(calendarId);
  const calendarName =
    calendar && calendar.name ? calendar.name : t('modals.editEvent.misc.unknownCalendar');

  let location = eventDetails.location;
  const provider = PluginState.getProviderRegistry().getInstance(calendarId);
  if (provider && 'linkedNoteIndex' in provider && provider.linkedNoteIndex) {
    const linkedFile = (provider.linkedNoteIndex as LinkedNoteIndex).resolveLinkedFile(
      event,
      instanceDate
    );
    if (linkedFile) {
      location = { path: linkedFile.path, lineNumber: undefined };
    } else if (isRecurringEvent(event) && instanceDate) {
      location = null;
    }
  }

  new ReactModal(plugin.app, closeModal => {
    const linkedNoteProvider = provider as unknown as {
      createLinkedNote?: (event: OFCEvent, instanceDate?: string) => Promise<unknown>;
    };
    const hasCreateLinkedNote =
      linkedNoteProvider && typeof linkedNoteProvider.createLinkedNote === 'function';

    const onOpenNote =
      hasCreateLinkedNote || location
        ? () => {
            void (async () => {
              closeModal();
              if (location) {
                const file = plugin.app.vault.getAbstractFileByPath(location.path);
                if (file instanceof TFile) {
                  await openLinkedFileInExistingLeafOrNew(plugin.app, file);
                }
              } else if (hasCreateLinkedNote) {
                await openOrCreateLinkedNote(plugin, calendarId, event, false, instanceDate);
              }
            })();
          }
        : undefined;

    return Promise.resolve(
      React.createElement(EventDetails, {
        event,
        calendarName,
        location,
        instanceDate,
        onClose: () => closeModal(),
        onOpenNote
      })
    );
  }).open();
}
