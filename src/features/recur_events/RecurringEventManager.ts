import { DateTime } from 'luxon';
import { showNotice } from '../../utils/showNotice';
/**
 * @file RecurringEventManager.ts
 * @brief Manages all complex business logic related to recurring events.
 *
 * @description
 * This class is an internal component of the EventCache and is not intended
 * to be used directly. It encapsulates the logic for handling recurring event
 * modifications, deletions, and overrides (exceptions).
 *
 * @see EventCache.ts
 *
 * @license See LICENSE.md
 */

import { PluginState } from '../../core/PluginState';

import { OFCEvent } from '../../types';
import EventCache from '../../core/EventCache';
import { StoredEvent } from '../../core/EventStore';
import { isTask, toggleTask, unmakeTask } from '../../types/tasks';
import { resolveProviderTaskSupport } from '../../providers/Provider';
import FullCalendarPlugin from '../../main';
import { t } from '../../features/i18n/i18n';
import { recordMilestoneAction } from '../milestones/milestones';
import { recurrenceIdToMasterDate, shiftEndDatePreservingSpan } from '../../utils/eventTimeUtils';
import { normalizeFolderPrefix } from '../../utils/vaultPathUtils';
import {
  findRecurringMasterSessionIdInEntries,
  stripCrossCalendarIdentity
} from './recurringMasterLookup';

/**
 * Manages all complex business logic related to recurring events.
 * This class is intended for internal use by the EventCache only.
 */
export interface DeleteOptions {
  silent?: boolean;
  force?: boolean;
  instanceDate?: string; // date of a specific instance to target when deleting an override
}

export class RecurringEventManager {
  private cache: EventCache;
  private plugin: FullCalendarPlugin;

  private _sanitizeTitleForFilename(title: string): string {
    return title
      .replace(/[\\/:"*?<>|]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  constructor(cache: EventCache, plugin: FullCalendarPlugin) {
    this.cache = cache;
    this.plugin = plugin;
  }

  private bulkReleaseStack: (() => void)[] = [];

  private beginBulk(calendarId?: string): void {
    const cacheWithBulk = this.cache as unknown as {
      beginBulkUpdate?: () => (() => void) | void;
      beginCalendarMutation?: (id: string) => (() => void) | void;
      endBulkUpdate?: () => void;
      endCalendarMutation?: (id: string) => void;
      isBulkUpdating?: boolean;
    };
    let releaseBulk: (() => void) | null = null;
    if (typeof cacheWithBulk.beginBulkUpdate === 'function') {
      const token = cacheWithBulk.beginBulkUpdate();
      if (typeof token === 'function') {
        releaseBulk = token;
      }
    } else {
      cacheWithBulk.isBulkUpdating = true;
    }
    let releaseCal: (() => void) | null = null;
    if (calendarId) {
      const token = cacheWithBulk.beginCalendarMutation?.(calendarId);
      if (typeof token === 'function') {
        releaseCal = token;
      }
    }
    this.bulkReleaseStack.push(() => {
      if (releaseCal) {
        releaseCal();
      } else if (calendarId) {
        cacheWithBulk.endCalendarMutation?.(calendarId);
      }
      if (releaseBulk) {
        releaseBulk();
      } else if (typeof cacheWithBulk.endBulkUpdate === 'function') {
        cacheWithBulk.endBulkUpdate();
      } else {
        cacheWithBulk.isBulkUpdating = false;
      }
    });
  }

  private endBulk(_calendarId?: string): void {
    const release = this.bulkReleaseStack.pop();
    if (release) {
      release();
    }
  }

  private getProviderAndConfig(calendarId: string) {
    const calendarInfo = PluginState.getProviderRegistry().getSource(calendarId);
    if (!calendarInfo) return null;
    const provider = PluginState.getProviderRegistry().getInstance(calendarId);
    if (!provider) return null;
    return { provider, config: calendarInfo };
  }

  /**
   * Checks if an override event's timing differs from what the original recurring instance would have been.
   * @param overrideEvent The override event to check
   * @param masterEvent The master recurring event
   * @param instanceDate The date of the instance
   * @returns true if the timing has been modified, false if it matches the original
   */
  private hasModifiedTiming(
    overrideEvent: OFCEvent,
    masterEvent: OFCEvent,
    _instanceDate: string
  ): boolean {
    if (overrideEvent.type !== 'single') return false;
    if (masterEvent.type !== 'recurring' && masterEvent.type !== 'rrule') return false;

    // Check allDay status
    if (overrideEvent.allDay !== masterEvent.allDay) {
      return true;
    }

    // Check endDate against the master's expected shifted endDate (preserving multi-day recurring spans)
    const masterStartDate =
      masterEvent.type === 'rrule' ? masterEvent.startDate : masterEvent.startRecur;
    const expectedOverrideEndDate =
      masterStartDate && masterEvent.endDate
        ? (() => {
            const shifted = shiftEndDatePreservingSpan(
              masterStartDate,
              masterEvent.endDate,
              overrideEvent.date
            );
            return shifted && shifted > overrideEvent.date ? shifted : null;
          })()
        : null;
    const actualOverrideEndDate =
      overrideEvent.endDate && overrideEvent.endDate !== overrideEvent.date
        ? overrideEvent.endDate
        : null;
    if (actualOverrideEndDate !== expectedOverrideEndDate) {
      return true;
    }

    // For non-all-day events, check start and end times
    if (!masterEvent.allDay && 'startTime' in masterEvent && 'endTime' in masterEvent) {
      const masterStartTime = masterEvent.startTime;
      const masterEndTime = masterEvent.endTime;

      if (!overrideEvent.allDay && 'startTime' in overrideEvent && 'endTime' in overrideEvent) {
        const overrideStartTime = overrideEvent.startTime;
        const overrideEndTime = overrideEvent.endTime;

        if (overrideStartTime !== masterStartTime || overrideEndTime !== masterEndTime) {
          return true;
        }
      }
    }

    return false;
  }

  /**
   * Finds all override events that are children of a given master recurring event.
   * @param masterEventId The session ID of the master recurring event.
   * @returns An array of StoredEvent objects representing the child overrides.
   */
  private findRecurringChildren(masterEventId: string): StoredEvent[] {
    const masterEventDetails = this.cache.store.getEventDetails(masterEventId);
    if (!masterEventDetails) return [];

    const { calendarId, event: masterEvent } = masterEventDetails;

    const globalId = this.cache.getGlobalIdentifier(masterEvent, calendarId);
    if (!globalId) return [];
    // Global ID is "CalendarID::Path". We want the filename from the path.
    const masterLocalIdentifier = globalId.split('::').pop()?.split('/').pop();
    if (!masterLocalIdentifier) return [];

    const allEvents = this.cache.store.getAllEvents();
    const getParentDir = (p?: string): string | null => {
      if (!p) return null;
      const idx = p.lastIndexOf('/');
      return idx >= 0 ? p.slice(0, idx) : '';
    };
    const masterDir = getParentDir(masterEventDetails.location?.path);
    const hasSameBasenameMasterInOtherSubfolder =
      masterDir !== null &&
      allEvents.some(e => {
        if (
          e.calendarId !== calendarId ||
          e.id === masterEventId ||
          (e.event.type !== 'recurring' && e.event.type !== 'rrule')
        ) {
          return false;
        }
        const otherBasename = e.location?.path?.split('/').pop();
        return (
          otherBasename === masterLocalIdentifier && getParentDir(e.location?.path) !== masterDir
        );
      });

    return allEvents.filter(e => {
      if (e.calendarId !== calendarId || e.event.type !== 'single') {
        return false;
      }
      if (e.event.recurringEventId === masterLocalIdentifier) {
        if (hasSameBasenameMasterInOtherSubfolder && masterDir !== null) {
          return getParentDir(e.location?.path) === masterDir;
        }
        return true;
      }
      if (masterEvent.uid && e.event.recurringEventId === masterEvent.uid) {
        return true;
      }
      if (masterEvent.id && e.event.recurringEventId === masterEvent.id) {
        return true;
      }
      return Boolean(masterEvent.uid && e.event.uid === masterEvent.uid && e.event.recurrenceId);
    });
  }

  private findRecurringMasterId(
    eventId: string,
    event: OFCEvent,
    calendarId: string
  ): string | null {
    if (event.type === 'recurring' || event.type === 'rrule') {
      return eventId;
    }

    return findRecurringMasterSessionIdInEntries(
      this.cache.store.getAllEvents(),
      calendarId,
      event,
      eventId
    );
  }

  private async deleteSingleRecurringInstance(
    eventId: string,
    event: OFCEvent,
    calendarId: string,
    instanceDate?: string
  ): Promise<void> {
    if (event.type === 'single' && event.recurrenceId && !event.recurringEventId) {
      await this.cache.deleteEvent(eventId, { silent: true, force: true });
      this.cache.flushUpdateQueue([], [], [calendarId]);
      return;
    }

    if (event.type === 'single' && event.recurringEventId) {
      const masterFilename = event.recurringEventId;
      const providerResult = this.getProviderAndConfig(calendarId);
      if (!providerResult) {
        console.warn(
          `Could not find provider for calendar ID ${calendarId}. Deleting orphan override.`
        );
        await this.cache.deleteEvent(eventId, { silent: true, force: true });
        this.cache.flushUpdateQueue([], [], [calendarId]);
        return;
      }
      const { config } = providerResult;
      if (config.type !== 'local') {
        await this.cache.deleteEvent(eventId, { silent: true, force: true });
        this.cache.flushUpdateQueue([], [], [calendarId]);
        return;
      }
      const dirPrefix = normalizeFolderPrefix(config.directory || '');
      const masterPath = dirPrefix ? `${dirPrefix}/${masterFilename}` : masterFilename;
      const globalMasterIdentifier = `${calendarId}::${masterPath}`;

      const masterSessionId =
        (await this.cache.getSessionId(globalMasterIdentifier)) ??
        this.findRecurringMasterId(eventId, event, calendarId);

      if (masterSessionId && masterSessionId !== eventId) {
        await this.cache.processEvent(
          masterSessionId,
          e => {
            if (e.type !== 'recurring' && e.type !== 'rrule') return e;
            const dateToUnskip = event.date;
            return {
              ...e,
              skipDates: e.skipDates.filter((d: string) => d !== dateToUnskip)
            };
          },
          { silent: true }
        );
      } else {
        console.warn(
          `Master recurring event with identifier "${globalMasterIdentifier}" not found. Deleting orphan override.`
        );
      }
      await this.cache.deleteEvent(eventId, { silent: true, force: true });
      this.cache.flushUpdateQueue([], [], [calendarId]);
      return;
    }

    if (event.type === 'recurring' || event.type === 'rrule') {
      const dateToSkip = instanceDate;
      if (!dateToSkip) {
        return;
      }

      const updated = await this.cache.processEvent(eventId, e => {
        if (e.type !== 'recurring' && e.type !== 'rrule') return e;
        const skipDates = e.skipDates?.includes(dateToSkip)
          ? e.skipDates
          : [...(e.skipDates || []), dateToSkip];
        return { ...e, skipDates };
      });

      if (updated) {
        const details = this.cache.store.getEventDetails(eventId);
        if (details) {
          const calendarSource = this.cache.getAllEvents().find(s => s.id === details.calendarId);
          if (calendarSource) {
            this.cache.updateCalendar(calendarSource);
          }
        }
      }
    }
  }

  private async detachChildrenInCalendar(
    children: StoredEvent[],
    calendarId?: string,
    silent = true,
    flush = true
  ): Promise<StoredEvent[]> {
    if (children.length === 0) {
      return [];
    }

    const detached: StoredEvent[] = [];
    this.beginBulk(calendarId);
    try {
      for (const child of children) {
        const updated = await this.cache.processEvent(
          child.id,
          e => ({
            ...e,
            recurringEventId: undefined
          }),
          { silent }
        );
        if (!updated) {
          const err = new Error('Failed to detach recurring child event.');
          (err as Error & { detachedChildren?: StoredEvent[] }).detachedChildren = detached;
          throw err;
        }
        detached.push(child);
      }
      if (silent && flush) {
        this.cache.flushUpdateQueue([], [], calendarId ? [calendarId] : []);
      }
      return detached;
    } finally {
      this.endBulk(calendarId);
    }
  }

  public async promoteRecurringChildren(masterEventId: string): Promise<void> {
    const masterDetails = this.cache.store.getEventDetails(masterEventId);
    const calendarId = masterDetails?.calendarId;
    const children = this.findRecurringChildren(masterEventId);
    if (children.length === 0) {
      // No children to promote, just delete the master.
      await this.cache.deleteEvent(masterEventId, { force: true });
      return;
    }

    this.beginBulk(calendarId);
    try {
      showNotice(t('recurEvents.promotingChildren', { count: children.length }));
      await this.detachChildrenInCalendar(children, calendarId, true);

      // Now delete the original master event
      await this.cache.deleteEvent(masterEventId, { force: true, silent: true });
      this.cache.flushUpdateQueue([], [], calendarId ? [calendarId] : []);
      showNotice(t('recurEvents.deletedAndPromoted'));
    } finally {
      this.endBulk(calendarId);
    }
  }

  public async deleteAllRecurring(masterEventId: string): Promise<void> {
    const masterDetails = this.cache.store.getEventDetails(masterEventId);
    const calendarId = masterDetails?.calendarId;
    const children = this.findRecurringChildren(masterEventId);
    this.beginBulk(calendarId);
    try {
      showNotice(t('recurEvents.deletingWithChildren', { count: children.length }));

      for (const child of children) {
        await this.cache.deleteEvent(child.id, { force: true, silent: true });
      }

      // Finally, delete the master event itself
      await this.cache.deleteEvent(masterEventId, { force: true, silent: true });
      this.cache.flushUpdateQueue([], [], calendarId ? [calendarId] : []);
      showNotice(t('recurEvents.deletedAll'));
    } finally {
      this.endBulk(calendarId);
    }
  }

  /**
   * Intercepts a delete request to see if it's a recurring master with children.
   * If so, it opens a modal to ask the user how to proceed.
   * @returns `true` if the deletion was handled (modal opened), `false` otherwise.
   */
  public async handleDelete(
    eventId: string,
    event: OFCEvent,
    options?: DeleteOptions
  ): Promise<boolean> {
    const eventDetails = this.cache.store.getEventDetails(eventId);
    if (!eventDetails) return false;
    const { calendarId } = eventDetails;
    const masterEventId = this.findRecurringMasterId(eventId, event, calendarId);
    if (!masterEventId) {
      return false;
    }

    // REPLACE calendar lookup with provider lookup
    const providerResult = this.getProviderAndConfig(calendarId);
    if (!providerResult) return false;
    const isGoogle = providerResult.provider.type === 'google';

    const instanceDate =
      options?.instanceDate ||
      (event.type === 'single' ? event.recurrenceId || event.date : undefined);
    const { DeleteRecurringModal } = await import('../../ui/modals/DeleteRecurringModal');
    new DeleteRecurringModal(
      this.cache.plugin.app,
      () => void this.promoteRecurringChildren(masterEventId),
      () => void this.deleteAllRecurring(masterEventId),
      instanceDate
        ? () => {
            void this.deleteSingleRecurringInstance(eventId, event, calendarId, instanceDate);
          }
        : undefined,
      instanceDate,
      isGoogle
    ).open();
    return true;
  }

  /**
   * Private helper to perform the "skip and override" logic for recurring events.
   * It creates the new single-instance override AND updates the master event to skip that date.
   * @param masterEventId The session ID of the master recurring event.
   * @param instanceDateToSkip The date of the original instance to add to the parent's skipDates.
   * @param overrideEventData The complete OFCEvent object for the new single-instance override.
   */
  private async _createRecurringOverride(
    masterEventId: string,
    instanceDateToSkip: string,
    overrideEventData: OFCEvent
  ): Promise<void> {
    const masterDetails = this.cache.store.getEventDetails(masterEventId);
    if (!masterDetails) throw new Error('Master event not found');
    const { calendarId: masterCalendarId, event: masterEvent } = masterDetails;

    // CORRECTED: This was the source of the calendarInfo error.
    const calendarInfo = PluginState.getProviderRegistry().getSource(masterCalendarId);
    if (!calendarInfo) {
      throw new Error(`Could not find calendar info for ${masterCalendarId}`);
    }

    const globalIdentifier = this.cache.getGlobalIdentifier(masterEvent, masterCalendarId);
    if (!globalIdentifier) {
      throw new Error('Could not generate global identifier for master event.');
    }
    const masterPath = globalIdentifier.substring(masterCalendarId.length + 2);

    const masterFilename = masterPath.split('/').pop();
    if (!masterFilename) {
      throw new Error(`Could not extract filename from master event path: ${masterPath}`);
    }

    const finalOverrideEvent: OFCEvent = {
      ...overrideEventData,
      recurringEventId: masterFilename
    };

    // CORRECTED: The calendar ID for addEvent comes from the source info.
    const created = await this.cache.addEvent(calendarInfo.id, finalOverrideEvent, {
      silent: true,
      rejectDelegated: true
    });
    if (!created) {
      throw new Error('Failed to create recurring instance override.');
    }

    await this.cache.processEvent(
      masterEventId,
      e => {
        if (e.type !== 'recurring' && e.type !== 'rrule') return e;
        const currentSkipDates = e.skipDates || [];
        const skipDates = currentSkipDates.includes(instanceDateToSkip)
          ? currentSkipDates
          : [...currentSkipDates, instanceDateToSkip];
        return { ...e, skipDates };
      },
      { silent: true }
    );
  }

  private updateMasterSkipDateInCache(masterEventId: string, instanceDate: string): void {
    const details = this.cache.store.getEventDetails(masterEventId);
    if (!details) {
      throw new Error('Master event not found for cache update.');
    }

    const { calendarId, event: masterEvent, location } = details;
    if (masterEvent.type !== 'recurring' && masterEvent.type !== 'rrule') {
      return;
    }

    const updatedMasterEvent: OFCEvent = {
      ...masterEvent,
      skipDates: masterEvent.skipDates.includes(instanceDate)
        ? masterEvent.skipDates
        : [...masterEvent.skipDates, instanceDate]
    };
    // Server-owned override writes (e.g., CalDAV PUT) rotate the shared .ics ETag on the server;
    // clear the cached master ETag so subsequent master edits do not send a stale If-Match.
    delete updatedMasterEvent.etag;

    PluginState.getProviderRegistry().removeMapping?.(masterEventId);
    this.cache.store.delete(masterEventId);
    this.cache.store.add({
      calendarId,
      location: location
        ? { file: { path: location.path }, lineNumber: location.lineNumber }
        : null,
      id: masterEventId,
      event: updatedMasterEvent
    });
    PluginState.getProviderRegistry().addMapping?.(updatedMasterEvent, calendarId, masterEventId);

    this.cache.updateQueue.toRemove.add(masterEventId);
    this.cache.updateQueue.toAdd.set(masterEventId, {
      id: masterEventId,
      calendarId,
      event: updatedMasterEvent
    });
  }

  private providerOwnsRecurringInstanceOverrides(
    providerResult: ReturnType<RecurringEventManager['getProviderAndConfig']>
  ): boolean {
    return Boolean(providerResult?.provider.getCapabilities().ownsRecurringInstanceOverrides);
  }

  private inheritReminderFields(overrideEvent: OFCEvent, masterEvent: OFCEvent): OFCEvent {
    return {
      ...overrideEvent,
      notify: overrideEvent.notify !== undefined ? overrideEvent.notify : masterEvent.notify,
      alarms: overrideEvent.alarms !== undefined ? overrideEvent.alarms : masterEvent.alarms
    };
  }

  /**
   * Handles the modification of a single instance of a recurring event.
   * This is triggered when a user drags or resizes an instance in the calendar view.
   * It creates an override event and adds an exception to the parent.
   * @param masterEventId The session ID of the master recurring event.
   * @param instanceDate The original date of the instance that is being modified.
   * @param newEventData The new event data for the single-instance override.
   */
  public async modifyRecurringInstance(
    masterEventId: string,
    instanceDate: string,
    newEventData: OFCEvent
  ): Promise<void> {
    if (newEventData.type !== 'single') {
      throw new Error('Cannot create a recurring override from a non-single event.');
    }

    const details = this.cache.store.getEventDetails(masterEventId);
    if (!details) {
      throw new Error('Master event not found for instance modification.');
    }
    const { calendarId, event: masterEvent } = details;
    const providerResult = this.getProviderAndConfig(calendarId);
    if (!providerResult) {
      throw new Error(`Provider for calendar ${calendarId} not found.`);
    }

    const overrideEventWithInheritedReminders = this.inheritReminderFields(
      newEventData,
      masterEvent
    );

    this.beginBulk(calendarId);
    try {
      // CORRECTED: Delegate the entire provider operation to the registry.
      const [authoritativeOverrideEvent, overrideLocation] =
        await PluginState.getProviderRegistry().createInstanceOverrideInProvider(
          calendarId,
          masterEvent,
          instanceDate,
          overrideEventWithInheritedReminders
        );

      const enhancedEvent = this.cache.enhancer.enhance(authoritativeOverrideEvent);

      const registry = PluginState.getProviderRegistry() as unknown as {
        computeSyncKeyForEvent?: (e: OFCEvent, calId: string) => string | null;
        removeMapping?: (id: string) => void;
        addMapping?: (e: OFCEvent, calId: string, id: string) => void;
      };
      const overrideSyncKey = registry.computeSyncKeyForEvent?.(enhancedEvent, calendarId);
      if (overrideSyncKey) {
        const existingInCal =
          (
            this.cache.store as unknown as {
              getEventsInCalendar?: (calId: string) => StoredEvent[];
            }
          ).getEventsInCalendar?.(calendarId) ?? [];
        for (const existing of existingInCal) {
          if (registry.computeSyncKeyForEvent?.(existing.event, calendarId) === overrideSyncKey) {
            registry.removeMapping?.(existing.id);
            this.cache.store.delete(existing.id);
            this.cache.updateQueue.toRemove.add(existing.id);
          }
        }
      }

      const overrideId = this.cache.generateId();
      this.cache.store.add({
        calendarId: calendarId,
        location: overrideLocation,
        id: overrideId,
        event: enhancedEvent
      });
      registry.addMapping?.(enhancedEvent, calendarId, overrideId);
      this.cache.updateQueue.toAdd.set(overrideId, {
        id: overrideId,
        calendarId: calendarId,
        event: enhancedEvent
      });
      if (this.providerOwnsRecurringInstanceOverrides(providerResult)) {
        this.updateMasterSkipDateInCache(masterEventId, instanceDate);
      } else {
        await this.cache.processEvent(
          masterEventId,
          e => {
            if (e.type !== 'recurring' && e.type !== 'rrule') return e;
            const skipDates = e.skipDates.includes(instanceDate)
              ? e.skipDates
              : [...e.skipDates, instanceDate];
            return { ...e, skipDates };
          },
          { silent: true }
        );
      }
    } finally {
      this.endBulk(calendarId);
    }
  }

  /**
   * Handles the logic for marking an instance of a recurring event as complete or not.
   * This uses the "exception and override" strategy.
   * @param eventId The ID of the event instance clicked in the UI. This could be the parent recurring event or a single-event override.
   * @param instanceDate The specific date of the instance to modify (e.g., '2023-11-20').
   * @param isDone The desired completion state.
   */
  public async toggleRecurringInstance(
    eventId: string,
    instanceDate: string,
    isDone: boolean
  ): Promise<void> {
    // Get the event that was actually clicked.
    const clickedEventDetails = this.cache.store.getEventDetails(eventId);
    if (!clickedEventDetails) return;
    const { event: clickedEvent, calendarId } = clickedEventDetails;

    if (isDone) {
      // === USE CASE: COMPLETING A TASK ===
      if (clickedEvent.type === 'single') {
        // The user clicked the checkbox on an existing, incomplete override.
        // We just need to update its status to complete.
        const updated = await this.cache.updateEventWithId(eventId, toggleTask(clickedEvent, true));
        if (updated === false) {
          throw new Error(t('eventCache.updateFailed'));
        }
      } else {
        // The user clicked the checkbox on a master recurring instance.
        // We need to create a new, completed override by explicitly picking properties.

        const commonOverrideFields = {
          title: clickedEvent.title,
          category: clickedEvent.category,
          subCategory: clickedEvent.subCategory,
          description: clickedEvent.description,
          location: clickedEvent.location,
          display: clickedEvent.display,
          url: clickedEvent.url
        };

        const masterStartDate =
          clickedEvent.type === 'rrule'
            ? clickedEvent.startDate
            : clickedEvent.type === 'recurring'
              ? clickedEvent.startRecur
              : undefined;
        const overrideEndDate =
          masterStartDate && clickedEvent.endDate
            ? (() => {
                const shifted = shiftEndDatePreservingSpan(
                  masterStartDate,
                  clickedEvent.endDate,
                  instanceDate
                );
                return shifted && shifted !== instanceDate ? shifted : null;
              })()
            : null;

        let overrideEvent: OFCEvent;

        if (clickedEvent.allDay === false) {
          // This is a TIMED recurring event.
          overrideEvent = {
            ...commonOverrideFields,
            timezone: clickedEvent.timezone,

            // Inherit timed properties
            allDay: false,
            startTime: clickedEvent.startTime,
            endTime: clickedEvent.endTime,

            // Set specific properties for a single event
            type: 'single',
            date: instanceDate,
            endDate: overrideEndDate,
            completed: null // Will be set by toggleTask
          };
        } else {
          // This is an ALL-DAY recurring event.
          overrideEvent = {
            ...commonOverrideFields,

            // Inherit all-day property
            allDay: true,

            // Set specific properties for a single event
            type: 'single',
            date: instanceDate,
            endDate: overrideEndDate,
            completed: null // Will be set by toggleTask
          };
        }

        const completedOverrideEvent = toggleTask(overrideEvent, true);
        const providerResult = this.getProviderAndConfig(calendarId);
        if (this.providerOwnsRecurringInstanceOverrides(providerResult)) {
          const overrideForStorage =
            this.cache.enhancer.prepareForStorage?.(completedOverrideEvent) ??
            completedOverrideEvent;
          await this.modifyRecurringInstance(eventId, instanceDate, overrideForStorage);
        } else {
          await this._createRecurringOverride(eventId, instanceDate, completedOverrideEvent);
        }
      }
    } else {
      // === USE CASE: UN-COMPLETING A TASK ===
      const providerResult = this.getProviderAndConfig(calendarId);

      // Remote providers that own instance overrides (Google, CalDAV, Outlook) treat
      // DELETE on an exception as permanently cancelling that occurrence rather than
      // reverting to the master series. Patch completion state on the override instead.
      if (
        clickedEvent.type === 'single' &&
        this.providerOwnsRecurringInstanceOverrides(providerResult)
      ) {
        const updated = await this.cache.updateEventWithId(
          eventId,
          toggleTask(clickedEvent, false)
        );
        if (updated === false) {
          throw new Error(t('eventCache.updateFailed'));
        }
        return;
      }

      if (clickedEvent.type === 'single' && clickedEvent.recurringEventId) {
        const masterFilename = clickedEvent.recurringEventId;
        if (!providerResult) {
          console.warn(
            `Could not find provider for calendar ID ${calendarId}. Deleting orphan override.`
          );
          await this.cache.deleteEvent(eventId, { force: true });
          return;
        }

        const { config } = providerResult;
        const dirPrefix =
          config.type === 'local' && 'directory' in config
            ? normalizeFolderPrefix(config.directory || '')
            : '';
        const masterPath =
          config.type === 'local'
            ? dirPrefix
              ? `${dirPrefix}/${masterFilename}`
              : masterFilename
            : masterFilename;
        const globalMasterIdentifier = `${calendarId}::${masterPath}`;
        const masterSessionId =
          (await this.cache.getSessionId(globalMasterIdentifier)) ??
          this.findRecurringMasterId(eventId, clickedEvent, calendarId);

        if (masterSessionId) {
          const masterEvent = this.cache.getEventById(masterSessionId);
          if (
            masterEvent &&
            this.hasModifiedTiming(clickedEventDetails.event, masterEvent, instanceDate)
          ) {
            // Timing has been modified, preserve the override but change completion status
            showNotice(t('recurEvents.preservingTiming'));
            await this.cache.updateEventWithId(
              eventId,
              toggleTask(clickedEventDetails.event, false)
            );
            return;
          }
        }
      }

      // Original logic: delete the override to revert to main recurring sequence.
      // Pass `force: true` so handleDelete does not hijack a checkbox toggle with a delete modal.
      showNotice(t('recurEvents.revertingControl'));
      await this.cache.deleteEvent(eventId, { force: true });
    }
  }

  public async updateRecurringChildren(
    calendarId: string,
    newParentFilename: string,
    newParentEvent: OFCEvent,
    oldParentEvent: OFCEvent,
    explicitChildren?: StoredEvent[]
  ): Promise<void> {
    if (newParentEvent.type !== 'recurring' && newParentEvent.type !== 'rrule') {
      return;
    }

    const providerResult = this.getProviderAndConfig(calendarId);
    if (!providerResult) return;
    const { provider, config } = providerResult;
    if (config.type !== 'local') return;
    const dirPrefix = normalizeFolderPrefix(config.directory || '');

    const oldFullTitle =
      this.cache.enhancer.prepareForStorage?.(oldParentEvent).title ?? oldParentEvent.title;
    const sanitizedOldTitle = this._sanitizeTitleForFilename(oldFullTitle);

    const childrenToUpdate =
      explicitChildren && explicitChildren.length > 0
        ? explicitChildren
        : (newParentEvent.skipDates || []).flatMap((date: string) => {
            const childFilename = `${date} ${sanitizedOldTitle}.md`;
            const childPath = dirPrefix ? `${dirPrefix}/${childFilename}` : childFilename;
            return this.cache.store.getEventsInFile({ path: childPath });
          });

    if (childrenToUpdate.length === 0) {
      return;
    }

    showNotice(t('recurEvents.updatingChildren', { count: childrenToUpdate.length }));

    for (const childStoredEvent of childrenToUpdate) {
      const childDetails = this.cache.store.getEventDetails(childStoredEvent.id);
      if (!childDetails) continue;

      const { calendarId: childCalendarId, event: childEvent } = childDetails;

      // 1. Create the version of the event for STORAGE on disk.
      const preparedNewParent =
        this.cache.enhancer.prepareForStorage?.(newParentEvent) ?? newParentEvent;
      const storageChildEvent: OFCEvent = {
        ...childEvent,
        title: preparedNewParent.title,
        recurringEventId: newParentFilename
      };
      delete storageChildEvent.category;
      delete storageChildEvent.subCategory;

      // 2. Create the version of the event for the in-memory CACHE and UI.
      const enhancedChildForCache: OFCEvent = {
        ...childEvent,
        title: newParentEvent.title,
        category: newParentEvent.category,
        subCategory: newParentEvent.subCategory,
        recurringEventId: newParentFilename
      };

      const handle = provider.getEventHandle(childEvent);
      if (!handle) continue;

      // 3. Pass the STORAGE version to the provider to write to the file.
      const newLocation = await provider.updateEvent(handle, childEvent, storageChildEvent);
      const nextChildEvent =
        childEvent.uid && handle.persistentId === childEvent.uid && newLocation?.file?.path
          ? { ...enhancedChildForCache, uid: newLocation.file.path }
          : enhancedChildForCache;

      // 4. Pass the ENHANCED version to the cache store and the UI update queue.
      PluginState.getProviderRegistry().removeMapping?.(childStoredEvent.id);
      this.cache.store.delete(childStoredEvent.id);
      this.cache.store.add({
        calendarId: childCalendarId,
        location: newLocation,
        id: childStoredEvent.id,
        event: nextChildEvent
      });
      PluginState.getProviderRegistry().addMapping?.(
        nextChildEvent,
        childCalendarId,
        childStoredEvent.id
      );

      this.cache.updateQueue.toRemove.add(childStoredEvent.id);
      this.cache.updateQueue.toAdd.set(childStoredEvent.id, {
        id: childStoredEvent.id,
        calendarId: childCalendarId,
        event: nextChildEvent
      });
    }
  }

  /**
   * Gatekeeper for update requests. Detects if a recurring parent is being renamed.
   * If so, it delegates to a private handler and returns true. Otherwise, returns false.
   * @returns `true` if the update was fully handled, `false` otherwise.
   */
  public async handleUpdate(
    oldEvent: OFCEvent,
    newEvent: OFCEvent,
    calendarId: string
  ): Promise<boolean> {
    if (oldEvent.type !== 'recurring' && oldEvent.type !== 'rrule') {
      return false; // Not a recurring master, let the standard process handle it.
    }

    const providerResult = this.getProviderAndConfig(calendarId);
    if (!providerResult) {
      return false;
    }
    const { provider, config } = providerResult;

    const oldHandle = provider.getEventHandle(oldEvent);
    const preparedNew = this.cache.enhancer.prepareForStorage?.(newEvent) ?? newEvent;
    const candidateNewForHandle =
      config.type === 'local' && oldEvent.uid && oldHandle?.persistentId === oldEvent.uid
        ? { ...preparedNew, uid: undefined }
        : preparedNew;
    const newHandle = provider.getEventHandle(candidateNewForHandle);

    const oldPath = oldHandle?.persistentId;
    const newPath = newHandle?.persistentId;

    // A rename is happening if the persistent ID (the file path for notes) changes.
    if (oldPath && newPath && oldPath !== newPath && newHandle) {
      // It's a rename. Delegate to the private handler to manage the entire atomic operation.
      await this._handleRecurringRename(oldEvent, newEvent, calendarId, oldHandle, newHandle);
      return true; // Signal that we've taken control.
    }

    return false; // Not a rename, let the standard process handle it.
  }

  /**
   * Private worker to handle the atomic update of a renamed recurring parent and all its children.
   * Manages bulk/mutation guards to prevent race conditions with the file watcher.
   */
  private async _handleRecurringRename(
    oldEvent: OFCEvent,
    newEvent: OFCEvent,
    calendarId: string,
    oldHandle: import('../../providers/typesProvider').EventHandle,
    newHandle: import('../../providers/typesProvider').EventHandle
  ): Promise<void> {
    this.beginBulk(calendarId);
    try {
      const providerResult = this.getProviderAndConfig(calendarId);
      if (!providerResult) {
        throw new Error(`Provider for calendar ${calendarId} not found during rename.`);
      }
      const { provider } = providerResult;

      // 1. Find the parent's session ID and children in the cache BEFORE mutating anything.
      const parentGlobalId = this.cache.getGlobalIdentifier(oldEvent, calendarId);
      const parentSessionId = parentGlobalId ? await this.cache.getSessionId(parentGlobalId) : null;
      if (!parentSessionId) {
        throw new Error('Could not find original parent event in cache to update.');
      }
      const existingChildren = this.findRecurringChildren(parentSessionId);

      // 2. Rename the parent event's file FIRST to get the authoritative new file path.
      const preparedOldEvent = this.cache.enhancer.prepareForStorage?.(oldEvent) ?? oldEvent;
      const preparedNewEvent = this.cache.enhancer.prepareForStorage?.(newEvent) ?? newEvent;
      const updatedParentLoc = await provider.updateEvent(
        oldHandle,
        preparedOldEvent,
        preparedNewEvent
      );
      const actualNewPath = updatedParentLoc?.file?.path || newHandle.persistentId;

      // 3. Update all child notes to point to the authoritative new parent filename.
      const newFilename = actualNewPath.split('/').pop();
      if (newFilename) {
        await this.updateRecurringChildren(
          calendarId,
          newFilename,
          newEvent,
          oldEvent,
          existingChildren
        );
      }

      // 4. Update the parent event's entry in the cache store and queue the UI change.
      const nextParentEvent =
        oldEvent.uid && oldEvent.uid === oldHandle.persistentId
          ? { ...newEvent, uid: actualNewPath }
          : newEvent;
      PluginState.getProviderRegistry().removeMapping?.(parentSessionId);
      this.cache.store.delete(parentSessionId);
      this.cache.store.add({
        calendarId,
        location: updatedParentLoc || { file: { path: actualNewPath }, lineNumber: undefined },
        id: parentSessionId,
        event: nextParentEvent
      });
      PluginState.getProviderRegistry().addMapping?.(nextParentEvent, calendarId, parentSessionId);
      this.cache.updateQueue.toRemove.add(parentSessionId);
      this.cache.updateQueue.toAdd.set(parentSessionId, {
        id: parentSessionId,
        calendarId,
        event: nextParentEvent
      });
      (
        this.cache as unknown as { timeEngine?: { scheduleCacheRebuild?: () => void } }
      ).timeEngine?.scheduleCacheRebuild?.();
    } catch (e) {
      console.error('Error during recurring parent rename operation:', e);
      showNotice(t('recurEvents.updateError'));
      throw e;
    } finally {
      this.endBulk(calendarId);
      // Flush all queued updates for the parent and children together.
      this.cache.flushUpdateQueue([], [], [calendarId]);
    }
  }
  private prepareMovedChildEvent(
    childEvent: OFCEvent,
    originalMaster: OFCEvent,
    targetMaster: OFCEvent,
    destSupportsTasks: boolean,
    destTaskCompletionStyle?: 'boolean' | 'datetime'
  ): OFCEvent {
    let sanitizedChild =
      !destSupportsTasks && isTask(childEvent) ? unmakeTask(childEvent) : childEvent;
    if (sanitizedChild.type === 'single' && sanitizedChild.completed && destTaskCompletionStyle) {
      const normalizedCompleted =
        destTaskCompletionStyle === 'boolean'
          ? true
          : typeof sanitizedChild.completed === 'string'
            ? sanitizedChild.completed
            : DateTime.now().toISO() || true;
      if (normalizedCompleted !== sanitizedChild.completed) {
        sanitizedChild = { ...sanitizedChild, completed: normalizedCompleted };
      }
    }
    const masterTitleChanged =
      targetMaster.title !== originalMaster.title ||
      targetMaster.category !== originalMaster.category ||
      targetMaster.subCategory !== originalMaster.subCategory;
    const childInheritsMasterTitle =
      sanitizedChild.title === originalMaster.title &&
      sanitizedChild.category === originalMaster.category &&
      sanitizedChild.subCategory === originalMaster.subCategory;

    if (!masterTitleChanged || !childInheritsMasterTitle) {
      return sanitizedChild;
    }

    return {
      ...sanitizedChild,
      title: targetMaster.title,
      category: targetMaster.category,
      subCategory: targetMaster.subCategory
    };
  }

  private resolveChildRecurringLinkId(
    calendarId: string,
    masterDetails: StoredEvent | null | undefined
  ): string | undefined {
    const config = PluginState.getProviderRegistry().getSource(calendarId);
    if (config && config.type === 'local' && masterDetails?.location?.path) {
      return masterDetails.location.path.split('/').pop();
    }
    return masterDetails?.event.uid || masterDetails?.event.id;
  }

  private async moveMasterWithChildrenInPlace(params: {
    eventId: string;
    sourceCalendarId: string;
    newCalendarId: string;
    originalEvent: OFCEvent;
    cleanMasterToCreate: OFCEvent;
    childEntries: { child: StoredEvent }[];
    destSupportsTasks: boolean;
  }): Promise<void> {
    const {
      eventId,
      sourceCalendarId,
      newCalendarId,
      originalEvent,
      cleanMasterToCreate,
      childEntries,
      destSupportsTasks
    } = params;

    this.beginBulk(sourceCalendarId);
    this.beginBulk(newCalendarId);
    let movedMasterId: string | null = null;
    const relocatedChildren: {
      movedId: string;
      originalChildEvent: OFCEvent;
      originalChildPersistentId?: string;
    }[] = [];
    const originalMasterDetails = this.cache.store.getEventDetails(eventId);
    const originalMasterPersistentId = originalMasterDetails?.location?.path || originalEvent.uid;
    const originalMasterFilename = originalMasterPersistentId?.split('/').pop();
    const destProvider = PluginState.getProviderRegistry().getInstance?.(newCalendarId);
    const destTaskCompletionStyle =
      destProvider && 'taskCompletionStyle' in destProvider
        ? (destProvider as { taskCompletionStyle?: 'boolean' | 'datetime' }).taskCompletionStyle
        : undefined;

    try {
      const newMasterId = await this.cache.relocateEventWithId(
        eventId,
        newCalendarId,
        cleanMasterToCreate,
        { silent: true, trackMilestone: false }
      );
      if (!newMasterId) {
        throw new Error('Failed to create new master event in destination.');
      }
      movedMasterId = newMasterId;

      if (childEntries.length > 0) {
        const newMasterDetails = this.cache.store.getEventDetails(newMasterId);
        const newLinkId = this.resolveChildRecurringLinkId(newCalendarId, newMasterDetails);
        if (!newLinkId) {
          throw new Error(
            'Could not determine destination master identifier for recurring child overrides.'
          );
        }

        showNotice(t('recurEvents.movingChildren', { count: childEntries.length }));

        for (const { child } of childEntries) {
          const originalChildPersistentId = child.location?.path || child.event.uid;
          const preparedChild = this.prepareMovedChildEvent(
            child.event,
            originalEvent,
            cleanMasterToCreate,
            destSupportsTasks,
            destTaskCompletionStyle
          );
          const newChildEvent: OFCEvent = {
            ...stripCrossCalendarIdentity(preparedChild),
            recurringEventId: newLinkId
          };
          const relocatedChildId = await this.cache.relocateEventWithId(
            child.id,
            newCalendarId,
            newChildEvent,
            { silent: true, trackMilestone: false }
          );
          if (!relocatedChildId) {
            throw new Error(
              'Failed to move recurring child event into destination calendar. Rolled back source series.'
            );
          }
          relocatedChildren.push({
            movedId: relocatedChildId,
            originalChildEvent: child.event,
            originalChildPersistentId
          });
        }
      }

      await recordMilestoneAction('moved', newCalendarId);
    } catch (err) {
      let rolledBackMasterFilename = originalMasterFilename;
      if (movedMasterId) {
        try {
          const rolledBackMasterId = await this.cache.relocateEventWithId(
            movedMasterId,
            sourceCalendarId,
            stripCrossCalendarIdentity(originalEvent),
            {
              silent: true,
              trackMilestone: false,
              ...(originalMasterPersistentId
                ? { exactTargetPersistentId: originalMasterPersistentId }
                : {})
            }
          );
          if (rolledBackMasterId) {
            rolledBackMasterFilename =
              this.cache.store
                .getEventDetails(rolledBackMasterId)
                ?.location?.path?.split('/')
                .pop() || rolledBackMasterFilename;
          }
        } catch {
          // Best-effort rollback of already-relocated master in the series.
        }
      }

      for (let i = relocatedChildren.length - 1; i >= 0; i--) {
        const entry = relocatedChildren[i];
        try {
          const restoreChild: OFCEvent = {
            ...stripCrossCalendarIdentity(entry.originalChildEvent),
            ...(rolledBackMasterFilename ? { recurringEventId: rolledBackMasterFilename } : {})
          };
          await this.cache.relocateEventWithId(entry.movedId, sourceCalendarId, restoreChild, {
            silent: true,
            trackMilestone: false,
            ...(entry.originalChildPersistentId
              ? { exactTargetPersistentId: entry.originalChildPersistentId }
              : {})
          });
        } catch {
          // Best-effort rollback of already-relocated child in the series.
        }
      }
      throw err;
    } finally {
      this.endBulk(newCalendarId);
      this.endBulk(sourceCalendarId);
      this.cache.flushUpdateQueue([], [], [sourceCalendarId, newCalendarId]);
    }
  }

  /**
   * Moves a recurring event (either a master or a specific instance) to a new calendar.
   * - If moving a Master: Moves the master and all its children (overrides), updating links.
   * - If moving a Child: Detaches it from the series and moves it as a standalone single event.
   * @returns true if the event was handled by this manager, false if it's not a recurring event.
   */
  public async moveRecurringEvent(
    eventId: string,
    newCalendarId: string,
    newEventData?: OFCEvent
  ): Promise<boolean> {
    const originalDetails = this.cache.store.getEventDetails(eventId);
    if (!originalDetails) return false;
    const { event: originalEvent, calendarId: sourceCalendarId } = originalDetails;

    const eventToCreate = newEventData || originalEvent;
    const canRelocateInPlace =
      sourceCalendarId !== newCalendarId &&
      typeof this.cache.relocateEventWithId === 'function' &&
      Boolean(
        PluginState.getProviderRegistry().canRelocateBetweenProviders?.(
          sourceCalendarId,
          newCalendarId
        )
      );

    // === CASE 1: Moving a Child Instance (Override) ===
    if (
      originalEvent.type === 'single' &&
      (originalEvent.recurringEventId || originalEvent.recurrenceId)
    ) {
      // 1. Create event in new calendar as a standalone event (remove recurring & source-specific linkage)
      const standaloneEvent = stripCrossCalendarIdentity(eventToCreate);

      if (canRelocateInPlace) {
        const relocatedId = await this.cache.relocateEventWithId(
          eventId,
          newCalendarId,
          standaloneEvent,
          { trackMilestone: false }
        );
        if (!relocatedId) {
          throw new Error(
            'Failed to move recurring instance: Could not create event in destination calendar.'
          );
        }
        await recordMilestoneAction('moved', newCalendarId);
        return true;
      }

      const created = await this.cache.addEvent(newCalendarId, standaloneEvent, {
        trackMilestone: false,
        rejectDelegated: true
      });
      if (!created) {
        throw new Error(
          'Failed to move recurring instance: Could not create event in destination calendar.'
        );
      }

      // 2. Detach from Old Master (delete override without opening confirmation modal, and flush UI)
      await this.cache.deleteEvent(eventId, { force: true });

      await recordMilestoneAction('moved', newCalendarId);
      return true;
    }

    // === CASE 2: Moving a Master Event ===
    if (originalEvent.type === 'recurring' || originalEvent.type === 'rrule') {
      const existingChildren = this.findRecurringChildren(eventId);

      // Subcase 2A: Master was downgraded to a single non-recurring event on move (e.g. DailyNote / GoogleTasks / Repeats=None).
      // Never delete existing child overrides when moving a downgraded master.
      if (eventToCreate.type === 'single') {
        const cleanSingle = stripCrossCalendarIdentity(eventToCreate);
        if (canRelocateInPlace) {
          const originalMasterPersistentId = originalDetails.location?.path || originalEvent.uid;
          this.beginBulk(sourceCalendarId);
          this.beginBulk(newCalendarId);
          let relocatedId: string | null = null;
          try {
            relocatedId = await this.cache.relocateEventWithId(
              eventId,
              newCalendarId,
              cleanSingle,
              { silent: true, trackMilestone: false }
            );
            if (!relocatedId) {
              throw new Error('Failed to create downgraded event in destination.');
            }
            if (existingChildren.length > 0) {
              showNotice(t('recurEvents.promotingChildren', { count: existingChildren.length }));
              await this.detachChildrenInCalendar(existingChildren, sourceCalendarId, true, false);
            }
            await recordMilestoneAction('moved', newCalendarId);
            return true;
          } catch (err) {
            let rolledBackMasterFilename = originalMasterPersistentId?.split('/').pop();
            if (relocatedId) {
              try {
                const rolledBackMasterId = await this.cache.relocateEventWithId(
                  relocatedId,
                  sourceCalendarId,
                  stripCrossCalendarIdentity(originalEvent),
                  {
                    silent: true,
                    trackMilestone: false,
                    ...(originalMasterPersistentId
                      ? { exactTargetPersistentId: originalMasterPersistentId }
                      : {})
                  }
                );
                if (rolledBackMasterId) {
                  rolledBackMasterFilename =
                    this.cache.store
                      .getEventDetails(rolledBackMasterId)
                      ?.location?.path?.split('/')
                      .pop() || rolledBackMasterFilename;
                }
              } catch {
                // Best-effort rollback of downgraded master.
              }
            }
            const detachedChildren = (err as Error & { detachedChildren?: StoredEvent[] })
              ?.detachedChildren;
            if (detachedChildren && rolledBackMasterFilename) {
              for (const child of detachedChildren) {
                try {
                  await this.cache.processEvent(
                    child.id,
                    e => ({ ...e, recurringEventId: rolledBackMasterFilename }),
                    { silent: true }
                  );
                } catch {
                  // Best-effort re-link of already-detached child.
                }
              }
            }
            throw err;
          } finally {
            this.endBulk(newCalendarId);
            this.endBulk(sourceCalendarId);
            this.cache.flushUpdateQueue([], [], [sourceCalendarId, newCalendarId]);
          }
        }

        const created = await this.cache.addEvent(newCalendarId, cleanSingle, {
          trackMilestone: false,
          rejectDelegated: true
        });
        if (!created) {
          throw new Error('Failed to create downgraded event in destination.');
        }

        const sourceCapabilities = PluginState.getProviderRegistry().getCapabilities?.(
          originalDetails.calendarId
        );
        if (sourceCapabilities?.ownsRecurringInstanceOverrides && existingChildren.length > 0) {
          // Remote master deletion cascades to server-owned exceptions; re-persist children as standalone events first.
          for (const child of existingChildren) {
            const preserved = await this.cache.addEvent(
              originalDetails.calendarId,
              stripCrossCalendarIdentity(child.event),
              { trackMilestone: false, rejectDelegated: true }
            );
            if (!preserved) {
              throw new Error(
                'Failed to preserve recurring override before deleting downgraded series.'
              );
            }
          }
          await this.deleteAllRecurring(eventId);
        } else {
          await this.promoteRecurringChildren(eventId);
        }

        await recordMilestoneAction('moved', newCalendarId);
        return true;
      }

      const destCapabilities = PluginState.getProviderRegistry().getCapabilities?.(newCalendarId);
      const destOwnsOverrides = Boolean(destCapabilities?.ownsRecurringInstanceOverrides);
      const destSupportsTasks = resolveProviderTaskSupport(destCapabilities) !== 'none';
      const sourceSkipSet = new Set(originalEvent.skipDates || []);

      const childEntries = existingChildren.map(child => {
        const explicitRecurrenceDate = recurrenceIdToMasterDate(
          child.event.recurrenceId,
          originalEvent.timezone
        );
        // Without an explicit RECURRENCE-ID (Local/Google/Outlook), child.event.date is only the
        // original occurrence date if it matches a skipped occurrence on the source master; otherwise
        // the override was rescheduled to a different date and must move as a standalone event while
        // keeping its original skipped occurrence date excluded on the destination master.
        const sameDaySkippedDate =
          !explicitRecurrenceDate &&
          child.event.type === 'single' &&
          sourceSkipSet.has(child.event.date)
            ? child.event.date
            : undefined;
        return {
          child,
          origDate: explicitRecurrenceDate || sameDaySkippedDate
        };
      });
      const activeChildDates = new Set(
        childEntries.map(e => e.origDate).filter((d): d is string => Boolean(d))
      );

      let cleanMasterToCreate = stripCrossCalendarIdentity(eventToCreate);
      const originalSkipDates = cleanMasterToCreate.skipDates || [];
      const genuineSkippedDates = originalSkipDates.filter(d => !activeChildDates.has(d));
      if (destOwnsOverrides && activeChildDates.size > 0) {
        // Remote providers need overridden occurrences present on the newly created series so createInstanceOverride can patch them.
        cleanMasterToCreate = {
          ...cleanMasterToCreate,
          skipDates: genuineSkippedDates
        };
      }

      if (canRelocateInPlace && !destOwnsOverrides) {
        await this.moveMasterWithChildrenInPlace({
          eventId,
          sourceCalendarId,
          newCalendarId,
          originalEvent,
          cleanMasterToCreate,
          childEntries,
          destSupportsTasks
        });
        return true;
      }

      // 1. Create New Master in Destination (single atomic write via cache)
      let newMasterId: string | null = null;
      if (typeof this.cache.addEventWithId === 'function') {
        newMasterId = await this.cache.addEventWithId(newCalendarId, cleanMasterToCreate, {
          trackMilestone: false,
          rejectDelegated: true
        });
        if (!newMasterId) {
          throw new Error('Failed to create new master event in destination.');
        }
      } else {
        const successful = await this.cache.addEvent(newCalendarId, cleanMasterToCreate, {
          trackMilestone: false,
          rejectDelegated: true
        });
        if (!successful) {
          throw new Error('Failed to create new master event in destination.');
        }
      }

      const newMasterDetails = newMasterId ? this.cache.store.getEventDetails(newMasterId) : null;

      // 2. Apply any genuine skipped dates that the destination provider did not serialize during createEvent (e.g. Google/Outlook)
      if (
        destOwnsOverrides &&
        newMasterId &&
        newMasterDetails &&
        (newMasterDetails.event.type === 'recurring' || newMasterDetails.event.type === 'rrule')
      ) {
        const persistedSkips = new Set(newMasterDetails.event.skipDates || []);
        for (const skippedDate of genuineSkippedDates) {
          if (!persistedSkips.has(skippedDate)) {
            await this.cache.processEvent(
              newMasterId,
              current =>
                current.type === 'recurring' || current.type === 'rrule'
                  ? { ...current, skipDates: [...current.skipDates, skippedDate] }
                  : current,
              { silent: true }
            );
            persistedSkips.add(skippedDate);
          }
        }
      }

      // 3. Move Child Overrides (via cache.modifyRecurringInstance on server-owned providers, or linked addEvent on local notes)
      if (childEntries.length > 0) {
        showNotice(t('recurEvents.movingChildren', { count: childEntries.length }));
        if (destOwnsOverrides && newMasterId) {
          for (const { child, origDate } of childEntries) {
            const preparedChild = this.prepareMovedChildEvent(
              child.event,
              originalEvent,
              cleanMasterToCreate,
              destSupportsTasks
            );
            const cleanChild = stripCrossCalendarIdentity(preparedChild);
            if (origDate && cleanChild.type === 'single') {
              if (typeof this.cache.modifyRecurringInstance === 'function') {
                await this.cache.modifyRecurringInstance(newMasterId, origDate, cleanChild);
              } else {
                const preparedChild = this.cache.enhancer.prepareForStorage(cleanChild);
                await this.modifyRecurringInstance(newMasterId, origDate, preparedChild);
                this.cache.flushUpdateQueue([], [], [newCalendarId]);
              }
            } else {
              const childCreated = await this.cache.addEvent(newCalendarId, cleanChild, {
                trackMilestone: false,
                rejectDelegated: true
              });
              if (!childCreated) {
                throw new Error(
                  'Failed to move recurring child event into destination calendar. Aborting deletion of source series.'
                );
              }
            }
          }
        } else {
          const newLinkId = this.resolveChildRecurringLinkId(newCalendarId, newMasterDetails);
          if (!newLinkId) {
            throw new Error(
              'Could not determine destination master identifier for recurring child overrides.'
            );
          }
          const destProvider = PluginState.getProviderRegistry().getInstance?.(newCalendarId);
          const destTaskCompletionStyle =
            destProvider && 'taskCompletionStyle' in destProvider
              ? (destProvider as { taskCompletionStyle?: 'boolean' | 'datetime' })
                  .taskCompletionStyle
              : undefined;
          for (const { child } of childEntries) {
            const preparedChild = this.prepareMovedChildEvent(
              child.event,
              originalEvent,
              cleanMasterToCreate,
              destSupportsTasks,
              destTaskCompletionStyle
            );
            const newChildEvent = {
              ...stripCrossCalendarIdentity(preparedChild),
              recurringEventId: newLinkId
            };
            const childCreated = await this.cache.addEvent(newCalendarId, newChildEvent, {
              trackMilestone: false,
              rejectDelegated: true
            });
            if (!childCreated) {
              throw new Error(
                'Failed to move recurring child event into destination calendar. Aborting deletion of source series.'
              );
            }
          }
        }
      }

      // 4. Delete Old Series (Master + Children)
      await this.deleteAllRecurring(eventId);

      await recordMilestoneAction('moved', newCalendarId);
      return true;
    }

    return false;
  }
}
