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
import { findRecurringMasterSessionIdInEntries } from '../../features/recur_events/recurringMasterLookup';
import FullCalendarPlugin from '../../main';
import { ConfirmModal } from './ConfirmModal';
import { openOrCreateLinkedNote } from '../../utils/eventActions';
import { openLinkedFileInExistingLeafOrNew } from '../../utils/leafUtils';
import { t } from '../../features/i18n/i18n';
import { LinkedNoteIndex } from '../../providers/utils/LinkedNoteIndex';
import { selectDefaultCalendar } from '../../utils/writableCalendars';

export function launchCreateModal(
  plugin: FullCalendarPlugin,
  partialEvent: Partial<OFCEvent>,
  defaultCalendarId?: string | null
) {
  const { candidates: calendars, index: finalCalIdx } = selectDefaultCalendar(defaultCalendarId);

  if (calendars.length === 0) {
    showNotice(t('modals.editEvent.errors.createNoCalendars'));
    return;
  }

  // MODIFICATION: Get available categories
  const availableCategories = PluginState.getCache().getAllCategories();

  const modal = new ReactModal(plugin.app, closeModal =>
    Promise.resolve(
      React.createElement(EditEvent, {
        initialEvent: partialEvent,
        calendars,
        defaultCalendarIndex: finalCalIdx,
        availableCategories,
        enableCategory: PluginState.getSettings().enableAdvancedCategorization,
        enableBackgroundEvents: PluginState.getSettings().enableBackgroundEvents,
        enableReminders: PluginState.getSettings().enableReminders,
        submit: async (data, calendarIndex) => {
          const calendarId = calendars[calendarIndex].id;
          try {
            // Note: The data source layer is now responsible for constructing the full title.
            // The `data` object here has a clean title and category.
            const created = await PluginState.getCache().addEvent(calendarId, data);
            if (created) {
              closeModal();
            }
          } catch (e) {
            if (e instanceof Error) {
              showNotice(t('modals.editEvent.errors.createError', { message: e.message }));
              console.error(e);
            }
          }
        },
        mode: 'create'
      })
    )
  );
  modal.modalEl?.addClass?.('ofc-edit-event-modal');
  modal.open();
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
      if (info.id === calId) {
        if (!capabilities.canEdit) return null;
      } else if (!capabilities.canCreate || capabilities.hasCustomEditUI) {
        return null;
      }

      return {
        id: info.id,
        type: info.type,
        name: info.name || ''
      };
    })
    .filter((c): c is NonNullable<typeof c> => !!c);

  const calIdx = calendars.findIndex(({ id }) => id === calId);
  if (calIdx === -1) {
    launchEventDetailsModal(plugin, eventId, instanceDate);
    return;
  }
  const availableCategories = PluginState.getCache().getAllCategories();

  const modal = new ReactModal(plugin.app, closeModal => {
    const onAttemptEditInherited = () => {
      new ConfirmModal(plugin.app, {
        title: t('modals.editEvent.confirmations.editParentTitle'),
        body: t('modals.editEvent.confirmations.editParentMessage'),
        confirmText: t('modals.editEvent.confirmations.editParentConfirm'),
        onConfirm: () => {
          void (async () => {
            if (
              eventToEdit.type === 'single' &&
              (eventToEdit.recurringEventId || eventToEdit.recurrenceId)
            ) {
              const cache = PluginState.getCache();
              const source = PluginState.getProviderRegistry().getSource(calId);
              const candidateLocalIds = new Set<string>();
              if (eventToEdit.recurringEventId) {
                candidateLocalIds.add(eventToEdit.recurringEventId);
                if (
                  source &&
                  'directory' in source &&
                  typeof source.directory === 'string' &&
                  source.directory
                ) {
                  const normalizedDir = source.directory.replace(/\/+$/, '');
                  candidateLocalIds.add(`${normalizedDir}/${eventToEdit.recurringEventId}`);
                }
              }
              if (eventToEdit.uid) {
                candidateLocalIds.add(eventToEdit.uid);
              }

              let parentSessionId: string | null = null;
              for (const localId of candidateLocalIds) {
                const candidateSessionId = await cache.getSessionId(`${calId}::${localId}`);
                if (candidateSessionId && candidateSessionId !== eventId) {
                  parentSessionId = candidateSessionId;
                  break;
                }
              }

              if (!parentSessionId) {
                const calendarEntries = (
                  cache.getAllEvents().find(entry => entry.id === calId)?.events ?? []
                ).map(entry => ({
                  id: entry.id,
                  calendarId: calId,
                  event: entry.event,
                  location: cache.store.getEventDetails?.(entry.id)?.location ?? null
                }));
                parentSessionId = findRecurringMasterSessionIdInEntries(
                  calendarEntries,
                  calId,
                  eventToEdit,
                  eventId
                );
              }

              if (parentSessionId) {
                closeModal();
                launchEditModal(plugin, parentSessionId);
              } else {
                showNotice(t('modals.editEvent.errors.parentNotFound'));
              }
            }
          })();
        }
      }).open();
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
              closeModal();
            } else {
              const updated = await PluginState.getCache().updateEventWithId(eventId, data);
              if (updated) {
                closeModal();
              }
            }
          } catch (e) {
            if (e instanceof Error) {
              showNotice(t('modals.editEvent.errors.updateError', { message: e.message }));
              console.error(e);
            }
          }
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
  });
  modal.modalEl?.addClass?.('ofc-edit-event-modal');
  modal.open();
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
