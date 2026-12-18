import { showNotice } from '../../utils/showNotice';
import { PluginState } from '../PluginState';
import { EventLocation, OFCEvent } from '../../types';
import { isTask } from '../../types/tasks';

import { t } from '../../features/i18n/i18n';
import { CacheEntry } from './types';
import { areEventsEqual } from './areEventsEqual';
import { areLocationsEqual } from './CacheSyncHandler';
import {
  CalendarProvider,
  CalendarProviderCapabilities,
  DelegatedProviderActionError,
  RelocateEventOptions,
  RelocationRollbackFailedError,
  TaskBacklogProvider,
  resolveProviderSupportsMultiDay,
  resolveProviderSupportsTimedEvents,
  resolveProviderTaskSupport
} from '../../providers/Provider';
import { CacheContext } from './CacheSyncHandler';
import { EventPathLocation } from '../EventStore';
import { computeDefaultTimedEnd } from '../../utils/eventTimeUtils';
import { stripCrossCalendarIdentity } from '../../features/recur_events/recurringMasterLookup';
import {
  recordMilestoneAction,
  type MilestoneRecordOptions
} from '../../features/milestones/milestones';

export interface MutationContext extends CacheContext {
  calendars: Map<string, CalendarProvider<unknown>>;
  getRecurringEventManager: () => Promise<
    import('../../features/recur_events/RecurringEventManager').RecurringEventManager
  >;
  getProviderForEvent: (eventId: string) => {
    provider: CalendarProvider<unknown>;
    location: EventPathLocation | null;
    event: OFCEvent;
  };
  beginCalendarMutation?: (calendarId: string) => (() => void) | void;
  endCalendarMutation?: (calendarId: string) => void;
}

export type AddEventOptions = MilestoneRecordOptions & {
  /**
   * When `true`, delegated non-atomic UI handoffs (e.g., TaskNotes creation modal)
   * return `null` / `false` instead of reporting persistence success, preventing
   * cross-calendar moves from deleting the source event prematurely.
   */
  rejectDelegated?: boolean;
};

type AddEventOutcome =
  { status: 'created'; id: string } | { status: 'delegated' } | { status: 'failed' };

export class CacheMutationHandler {
  constructor(private ctx: MutationContext) {}

  private normalizeEventForCapabilities(
    event: OFCEvent,
    capabilities: CalendarProviderCapabilities,
    oldEvent?: OFCEvent
  ): OFCEvent {
    let normalized = event;
    if (!resolveProviderSupportsTimedEvents(capabilities) && !normalized.allDay) {
      const stripped = { ...normalized, allDay: true } as Record<string, unknown>;
      delete stripped.startTime;
      delete stripped.endTime;
      delete stripped.timezone;
      normalized = stripped as OFCEvent;
    }
    const supportsMultiDay = resolveProviderSupportsMultiDay(capabilities, isTask(normalized));
    const hadExistingMultiDaySpan = Boolean(oldEvent && 'endDate' in oldEvent && oldEvent.endDate);
    if (
      !supportsMultiDay &&
      !hadExistingMultiDaySpan &&
      'endDate' in normalized &&
      normalized.endDate !== null &&
      normalized.endDate !== undefined
    ) {
      normalized = { ...normalized, endDate: null };
    }
    return normalized;
  }

  private ensureDefaultTimedDurationOnAllDayTransition(
    oldEvent: OFCEvent,
    newEvent: OFCEvent,
    supportsMultiDay: boolean
  ): OFCEvent {
    if (!oldEvent.allDay || newEvent.allDay) {
      return newEvent;
    }

    const hasEndTime = typeof newEvent.endTime === 'string' && newEvent.endTime.trim().length > 0;
    if (hasEndTime) {
      return newEvent;
    }

    const baseStartDate =
      newEvent.type === 'single'
        ? newEvent.date
        : newEvent.type === 'rrule'
          ? newEvent.startDate
          : newEvent.startRecur || '';

    const computed = computeDefaultTimedEnd(baseStartDate, newEvent.startTime);
    if (!computed) {
      return newEvent;
    }

    // Never fabricate a multi-day rollover or wrapped endTime on single-day-only providers.
    if (computed.crossedMidnight && !supportsMultiDay) {
      return newEvent;
    }

    const shouldAdvanceEndDate =
      supportsMultiDay &&
      computed.endDate !== null &&
      (!newEvent.endDate || newEvent.endDate === baseStartDate);

    return {
      ...newEvent,
      endTime: computed.endTime,
      ...(shouldAdvanceEndDate ? { endDate: computed.endDate } : {})
    };
  }

  private ensureDisplayTimezone(event: OFCEvent): OFCEvent {
    if (event.allDay || event.timezone) {
      return event;
    }
    const displayTimezone =
      PluginState.getSettings().displayTimezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    return { ...event, timezone: displayTimezone };
  }

  private releaseCalendarMutation(calendarId: string, releaseToken?: (() => void) | void): void {
    if (typeof releaseToken === 'function') {
      releaseToken();
    } else {
      this.ctx.endCalendarMutation?.(calendarId);
    }
  }

  private beginBulkLock(): (() => void) | void {
    const releaseBulk = this.ctx.beginBulkUpdate?.();
    if (!this.ctx.beginBulkUpdate) {
      this.ctx.setBulkUpdating(true);
    }
    return releaseBulk;
  }

  private releaseBulkLock(releaseToken?: (() => void) | void): void {
    if (typeof releaseToken === 'function') {
      releaseToken();
    } else if (this.ctx.endBulkUpdate) {
      this.ctx.endBulkUpdate();
    } else {
      this.ctx.setBulkUpdating(false);
    }
  }

  private commitStrandedRollbackFailure(params: {
    eventId: string;
    targetCalendarId: string;
    error: RelocationRollbackFailedError;
    affectedCalendars: string[];
    silent?: boolean;
  }): void {
    const { eventId, targetCalendarId, error, affectedCalendars, silent } = params;
    const strandedEnhanced = this.ctx.enhancer.enhance(error.strandedEvent);
    this.ctx.putStoredEvent({
      calendarId: targetCalendarId,
      location: error.strandedLocation,
      id: eventId,
      event: strandedEnhanced
    });
    const strandedCacheEntry: CacheEntry = {
      event: strandedEnhanced,
      id: eventId,
      calendarId: targetCalendarId
    };
    if (silent) {
      this.ctx.updateQueue.toRemove.add(eventId);
      this.ctx.updateQueue.toAdd.set(eventId, strandedCacheEntry);
    } else {
      this.ctx.flushUpdateQueue([eventId], [strandedCacheEntry], affectedCalendars);
    }
    this.ctx.timeEngine.scheduleCacheRebuild();
  }

  private rollbackStoredEventMutation(params: {
    originalDetails: {
      id: string;
      calendarId: string;
      event: OFCEvent;
      location: EventPathLocation | null;
    };
    expectedQueuedEntry: CacheEntry;
    hadQueuedRemove: boolean;
    prevQueuedAdd?: CacheEntry;
    affectedCalendars: string[];
    silent?: boolean;
  }): void {
    const {
      originalDetails,
      expectedQueuedEntry,
      hadQueuedRemove,
      prevQueuedAdd,
      affectedCalendars,
      silent
    } = params;
    const eventId = originalDetails.id;
    const locationForStoreRollback = originalDetails.location
      ? {
          file: { path: originalDetails.location.path },
          lineNumber: originalDetails.location.lineNumber
        }
      : null;

    this.ctx.putStoredEvent({
      calendarId: originalDetails.calendarId,
      location: locationForStoreRollback,
      id: originalDetails.id,
      event: originalDetails.event
    });

    const originalCacheEntry: CacheEntry = {
      event: originalDetails.event,
      id: originalDetails.id,
      calendarId: originalDetails.calendarId
    };

    if (silent) {
      if (this.ctx.updateQueue.toAdd.get(eventId) === expectedQueuedEntry) {
        if (!hadQueuedRemove) {
          this.ctx.updateQueue.toRemove.delete(eventId);
        }
        if (prevQueuedAdd) {
          this.ctx.updateQueue.toAdd.set(eventId, prevQueuedAdd);
        } else {
          this.ctx.updateQueue.toAdd.delete(eventId);
        }
      } else {
        this.ctx.updateQueue.toRemove.add(eventId);
        this.ctx.updateQueue.toAdd.set(eventId, originalCacheEntry);
      }
    } else {
      this.ctx.flushUpdateQueue([eventId], [originalCacheEntry], affectedCalendars);
    }

    this.ctx.timeEngine.scheduleCacheRebuild();
  }

  private commitAuthoritativeEvent(params: {
    calendarId: string;
    sessionId: string;
    optimisticEvent: OFCEvent;
    optimisticLocation: EventLocation | null;
    authoritativeEvent: OFCEvent;
    newLocation: EventLocation | null;
    revAfterOptimistic: number;
    affectedCalendars: string[];
    silent?: boolean;
    notifyOnLocationChange?: boolean;
  }): void {
    const {
      calendarId,
      sessionId,
      optimisticEvent,
      optimisticLocation,
      authoritativeEvent,
      newLocation,
      revAfterOptimistic,
      affectedCalendars,
      silent,
      notifyOnLocationChange
    } = params;

    const idsToRemove = [sessionId];
    const authoritativeKey = this.ctx.computeSyncKey(authoritativeEvent, calendarId);
    if (authoritativeKey) {
      if (this.ctx.getSessionIdSync) {
        const existingId = this.ctx.getSessionIdSync(authoritativeKey);
        if (existingId && existingId !== sessionId && this.ctx.store.getEventById(existingId)) {
          this.ctx.deleteStoredEvent(existingId);
          idsToRemove.push(existingId);
          if (silent) {
            this.ctx.updateQueue.toAdd.delete(existingId);
            this.ctx.updateQueue.toRemove.add(existingId);
          }
        }
      } else {
        for (const existing of this.ctx.store.getEventsInCalendar(calendarId)) {
          if (
            existing.id !== sessionId &&
            (existing.location !== null || existing.event.uid !== undefined) &&
            this.ctx.computeSyncKey(existing.event, calendarId) === authoritativeKey
          ) {
            this.ctx.deleteStoredEvent(existing.id);
            idsToRemove.push(existing.id);
            if (silent) {
              this.ctx.updateQueue.toAdd.delete(existing.id);
              this.ctx.updateQueue.toRemove.add(existing.id);
            }
          }
        }
      }
    }

    const revBeforeAuthoritativePut = this.ctx.store.revision;
    this.ctx.putStoredEvent({
      calendarId,
      location: newLocation,
      id: sessionId,
      event: authoritativeEvent
    });

    const authoritativeCacheEntry: CacheEntry = {
      event: authoritativeEvent,
      id: sessionId,
      calendarId
    };
    const uidChanged = (optimisticEvent.uid ?? undefined) !== (authoritativeEvent.uid ?? undefined);
    const locationOrUidChanged =
      Boolean(notifyOnLocationChange) &&
      (uidChanged || !areLocationsEqual(optimisticLocation, newLocation));
    if (silent) {
      this.ctx.updateQueue.toAdd.set(sessionId, authoritativeCacheEntry);
    } else if (
      !areEventsEqual(optimisticEvent, authoritativeEvent) ||
      locationOrUidChanged ||
      revBeforeAuthoritativePut !== revAfterOptimistic ||
      idsToRemove.length > 1
    ) {
      this.ctx.flushUpdateQueue(idsToRemove, [authoritativeCacheEntry], affectedCalendars);
    }
  }

  async addEvent(calendarId: string, event: OFCEvent, options?: AddEventOptions): Promise<boolean> {
    const outcome = await this.addEventInternal(calendarId, event, options);
    return (
      outcome.status === 'created' || (outcome.status === 'delegated' && !options?.rejectDelegated)
    );
  }

  async addEventWithId(
    calendarId: string,
    event: OFCEvent,
    options?: AddEventOptions
  ): Promise<string | null> {
    const outcome = await this.addEventInternal(calendarId, event, options);
    return outcome.status === 'created' ? outcome.id : null;
  }

  private async addEventInternal(
    calendarId: string,
    event: OFCEvent,
    options?: AddEventOptions
  ): Promise<AddEventOutcome> {
    const calendarInfo = PluginState.getProviderRegistry().getSource(calendarId);
    if (!calendarInfo) {
      showNotice(t('eventCache.calendarNotFound', { calendarId }));
      return { status: 'failed' };
    }
    const capabilities = PluginState.getProviderRegistry().getCapabilities(calendarId);
    if (!capabilities) {
      showNotice(t('eventCache.providerNotFound', { type: calendarInfo.type }));
      return { status: 'failed' };
    }

    if (!capabilities.canCreate) {
      showNotice(t('eventCache.readOnly'));
      return { status: 'failed' };
    }

    if (resolveProviderTaskSupport(capabilities) === 'none' && isTask(event)) {
      showNotice(t('eventCache.tasksUnsupported'));
      return { status: 'failed' };
    }

    const normalizedInputEvent = this.ensureDisplayTimezone(
      this.normalizeEventForCapabilities(event, capabilities)
    );

    const optimisticId = this.ctx.generateId();
    const optimisticEvent = normalizedInputEvent;

    const resetGen = this.ctx.getResetGeneration?.();
    const releaseCalMutation = this.ctx.beginCalendarMutation?.(calendarId);
    try {
      this.ctx.putStoredEvent({
        calendarId: calendarId,
        location: null,
        id: optimisticId,
        event: optimisticEvent,
        skipMapping: true
      });
      const revAfterOptimistic = this.ctx.store.revision;

      const optimisticCacheEntry: CacheEntry = {
        event: optimisticEvent,
        id: optimisticId,
        calendarId: calendarId
      };

      if (options?.silent) {
        this.ctx.updateQueue.toAdd.set(optimisticId, optimisticCacheEntry);
      } else {
        this.ctx.flushUpdateQueue([], [optimisticCacheEntry], [calendarId]);
      }

      try {
        const eventForStorage = this.ctx.enhancer.prepareForStorage(normalizedInputEvent);
        const [finalEvent, newLocation] =
          await PluginState.getProviderRegistry().createEventInProvider(
            calendarId,
            eventForStorage
          );

        if (
          resetGen !== undefined &&
          this.ctx.getResetGeneration &&
          resetGen !== this.ctx.getResetGeneration()
        ) {
          return { status: 'failed' };
        }

        const authoritativeEvent = this.ctx.enhancer.enhance(finalEvent);

        this.commitAuthoritativeEvent({
          calendarId,
          sessionId: optimisticId,
          optimisticEvent,
          optimisticLocation: null,
          authoritativeEvent,
          newLocation,
          revAfterOptimistic,
          affectedCalendars: [calendarId],
          silent: options?.silent
        });

        this.ctx.timeEngine.scheduleCacheRebuild();
        await recordMilestoneAction('created', calendarId, {
          ...options,
          milestoneMeta: {
            ...options?.milestoneMeta,
            event: authoritativeEvent
          }
        });
        return { status: 'created', id: optimisticId };
      } catch (e) {
        if (
          resetGen !== undefined &&
          this.ctx.getResetGeneration &&
          resetGen !== this.ctx.getResetGeneration()
        ) {
          return { status: 'failed' };
        }
        if (e instanceof DelegatedProviderActionError) {
          this.ctx.deleteStoredEvent(optimisticId);

          if (options?.silent) {
            this.ctx.updateQueue.toAdd.delete(optimisticId);
          } else {
            this.ctx.flushUpdateQueue([optimisticId], [], [calendarId]);
          }

          return { status: 'delegated' };
        }

        console.error(`Failed to create event with provider. Rolling back cache state.`, {
          error: e
        });

        this.ctx.deleteStoredEvent(optimisticId);

        if (options?.silent) {
          this.ctx.updateQueue.toAdd.delete(optimisticId);
        } else {
          this.ctx.flushUpdateQueue([optimisticId], [], [calendarId]);
        }

        showNotice(t('eventCache.createFailed'));
        return { status: 'failed' };
      }
    } finally {
      this.releaseCalendarMutation(calendarId, releaseCalMutation);
    }
  }

  async deleteEvent(
    eventId: string,
    options?: MilestoneRecordOptions & { instanceDate?: string }
  ): Promise<void> {
    const originalDetails = this.ctx.store.getEventDetails(eventId);
    if (!originalDetails) {
      throw new Error(`Event with ID ${eventId} not found for deletion.`);
    }
    const { event, calendarId } = originalDetails;
    const { provider } = this.ctx.getProviderForEvent(eventId);

    if (!provider.getCapabilities().canDelete) {
      throw new Error(`Calendar of type "${provider.type}" does not support deleting events.`);
    }

    if (!options?.force) {
      const recurringManager = await this.ctx.getRecurringEventManager();
      if (await recurringManager.handleDelete(eventId, event, options)) {
        return;
      }
    }

    const handle = provider.getEventHandle(event);

    const resetGen = this.ctx.getResetGeneration?.();
    const releaseCalMutation = this.ctx.beginCalendarMutation?.(calendarId);
    try {
      const prevQueuedAdd = options?.silent ? this.ctx.updateQueue.toAdd.get(eventId) : undefined;
      this.ctx.deleteStoredEvent(eventId);

      if (options?.silent) {
        this.ctx.updateQueue.toAdd.delete(eventId);
        this.ctx.updateQueue.toRemove.add(eventId);
      } else {
        this.ctx.flushUpdateQueue([eventId], [], [calendarId]);
      }

      if (!handle) {
        console.warn(
          `Could not generate a persistent handle for the event being deleted. Proceeding with deletion from cache only.`
        );
        this.ctx.timeEngine.scheduleCacheRebuild();
        return;
      }

      try {
        await PluginState.getProviderRegistry().deleteEventInProvider(eventId, event, calendarId);
        this.ctx.timeEngine.scheduleCacheRebuild();
        await recordMilestoneAction('deleted', calendarId, options);
      } catch (e) {
        if (
          resetGen !== undefined &&
          this.ctx.getResetGeneration &&
          resetGen !== this.ctx.getResetGeneration()
        ) {
          throw e;
        }
        console.error(`Failed to delete event with provider. Rolling back cache state.`, {
          eventId,
          error: e
        });

        const locationForStore = originalDetails.location
          ? {
              file: { path: originalDetails.location.path },
              lineNumber: originalDetails.location.lineNumber
            }
          : null;

        this.ctx.putStoredEvent({
          calendarId: originalDetails.calendarId,
          location: locationForStore,
          id: originalDetails.id,
          event: originalDetails.event
        });

        const cacheEntry: CacheEntry = {
          event: originalDetails.event,
          id: originalDetails.id,
          calendarId: originalDetails.calendarId
        };

        if (options?.silent) {
          if (this.ctx.updateQueue.toRemove.has(eventId)) {
            this.ctx.updateQueue.toRemove.delete(eventId);
            if (prevQueuedAdd) {
              this.ctx.updateQueue.toAdd.set(eventId, prevQueuedAdd);
            }
          } else {
            this.ctx.updateQueue.toAdd.set(eventId, cacheEntry);
          }
        } else {
          this.ctx.flushUpdateQueue([], [cacheEntry], [calendarId]);
        }

        this.ctx.timeEngine.scheduleCacheRebuild();
        showNotice(t('eventCache.deleteFailed'));
        throw e;
      }
    } finally {
      this.releaseCalendarMutation(calendarId, releaseCalMutation);
    }
  }

  async updateEventWithId(
    eventId: string,
    newEvent: OFCEvent,
    options?: MilestoneRecordOptions
  ): Promise<boolean> {
    newEvent = this.ensureDisplayTimezone(newEvent);

    const originalDetails = this.ctx.store.getEventDetails(eventId);
    if (!originalDetails) {
      throw new Error(`Event with ID ${eventId} not present in event store.`);
    }

    const { provider, event: oldEvent } = this.ctx.getProviderForEvent(eventId);
    const capabilities = provider.getCapabilities();
    newEvent = this.normalizeEventForCapabilities(newEvent, capabilities, oldEvent);
    const supportsMultiDay = resolveProviderSupportsMultiDay(capabilities, isTask(newEvent));
    newEvent = this.ensureDefaultTimedDurationOnAllDayTransition(
      oldEvent,
      newEvent,
      supportsMultiDay
    );
    if (oldEvent.uid && !('uid' in newEvent && newEvent.uid === undefined) && !newEvent.uid) {
      newEvent = { ...newEvent, uid: oldEvent.uid };
    }
    if (oldEvent.caldavHref && !('caldavHref' in newEvent)) {
      newEvent = { ...newEvent, caldavHref: oldEvent.caldavHref };
    }
    if (oldEvent.etag && !('etag' in newEvent)) {
      newEvent = { ...newEvent, etag: oldEvent.etag };
    }
    if (oldEvent.eventColor && !('eventColor' in newEvent)) {
      newEvent = { ...newEvent, eventColor: oldEvent.eventColor };
    }
    if (oldEvent.attendees && !('attendees' in newEvent)) {
      newEvent = { ...newEvent, attendees: oldEvent.attendees };
    }
    if (oldEvent.type === 'single' && newEvent.type === 'single') {
      const explicitRecurringClear =
        'recurringEventId' in newEvent && newEvent.recurringEventId === undefined;
      const explicitRecurrenceClear =
        'recurrenceId' in newEvent && newEvent.recurrenceId === undefined;
      newEvent = {
        ...newEvent,
        ...(oldEvent.recurringEventId && !newEvent.recurringEventId && !explicitRecurringClear
          ? { recurringEventId: oldEvent.recurringEventId }
          : {}),
        ...(oldEvent.recurrenceId && !newEvent.recurrenceId && !explicitRecurrenceClear
          ? { recurrenceId: oldEvent.recurrenceId }
          : {})
      };
      if (explicitRecurringClear) {
        delete newEvent.recurringEventId;
      }
      if (explicitRecurrenceClear) {
        delete newEvent.recurrenceId;
      }
    }
    const calendarId = originalDetails.calendarId;

    if (!capabilities.canEdit) {
      throw new Error(`Calendar of type "${provider.type}" does not support editing events.`);
    }

    if (resolveProviderTaskSupport(capabilities) === 'none' && isTask(newEvent)) {
      showNotice(t('eventCache.tasksUnsupported'));
      return false;
    }

    const recurringManager = await this.ctx.getRecurringEventManager();
    const handledByRecurringManager = await recurringManager.handleUpdate(
      oldEvent,
      newEvent,
      calendarId
    );
    if (handledByRecurringManager) {
      return true;
    }

    const handle = provider.getEventHandle(oldEvent);
    if (!handle) {
      throw new Error(`Could not generate a persistent handle for the event being modified.`);
    }

    const releaseBulk = this.beginBulkLock();
    const resetGen = this.ctx.getResetGeneration?.();
    const releaseCalMutation = this.ctx.beginCalendarMutation?.(calendarId);
    try {
      const locationForStore = originalDetails.location
        ? {
            file: { path: originalDetails.location.path },
            lineNumber: originalDetails.location.lineNumber
          }
        : null;

      const hadQueuedRemove = options?.silent ? this.ctx.updateQueue.toRemove.has(eventId) : false;
      const prevQueuedAdd = options?.silent ? this.ctx.updateQueue.toAdd.get(eventId) : undefined;

      this.ctx.putStoredEvent({
        calendarId: calendarId,
        location: locationForStore,
        id: eventId,
        event: newEvent
      });
      const revAfterOptimistic = this.ctx.store.revision;

      const newCacheEntry: CacheEntry = {
        event: newEvent,
        id: eventId,
        calendarId: calendarId
      };

      if (options?.silent) {
        this.ctx.updateQueue.toRemove.add(eventId);
        this.ctx.updateQueue.toAdd.set(eventId, newCacheEntry);
      } else {
        this.ctx.flushUpdateQueue([eventId], [newCacheEntry], [calendarId]);
      }

      try {
        const preparedOldEvent = this.ctx.enhancer.prepareForStorage(oldEvent);
        let preparedNewEvent = this.ctx.enhancer.prepareForStorage(newEvent);

        const updatedLocation = await PluginState.getProviderRegistry().updateEventInProvider(
          eventId,
          calendarId,
          preparedOldEvent,
          preparedNewEvent
        );

        if (
          resetGen !== undefined &&
          this.ctx.getResetGeneration &&
          resetGen !== this.ctx.getResetGeneration()
        ) {
          return false;
        }

        if (
          updatedLocation?.file?.path &&
          originalDetails.location?.path &&
          updatedLocation.file.path !== originalDetails.location.path &&
          oldEvent.uid === originalDetails.location.path
        ) {
          preparedNewEvent = { ...preparedNewEvent, uid: updatedLocation.file.path };
        }

        const authoritativeUpdatedEvent = this.ctx.enhancer.enhance(preparedNewEvent);
        const finalLocation = updatedLocation || locationForStore;

        this.commitAuthoritativeEvent({
          calendarId,
          sessionId: eventId,
          optimisticEvent: newEvent,
          optimisticLocation: locationForStore,
          authoritativeEvent: authoritativeUpdatedEvent,
          newLocation: finalLocation,
          revAfterOptimistic,
          affectedCalendars: [calendarId],
          silent: options?.silent,
          notifyOnLocationChange: true
        });

        this.ctx.timeEngine.scheduleCacheRebuild();
        await recordMilestoneAction('updated', calendarId, options);
        return true;
      } catch (e) {
        if (
          resetGen !== undefined &&
          this.ctx.getResetGeneration &&
          resetGen !== this.ctx.getResetGeneration()
        ) {
          return false;
        }

        console.error(`Failed to update event with provider. Rolling back cache state.`, {
          eventId,
          error: e
        });

        if (e instanceof RelocationRollbackFailedError) {
          this.commitStrandedRollbackFailure({
            eventId,
            targetCalendarId: calendarId,
            error: e,
            affectedCalendars: [calendarId],
            silent: options?.silent
          });
          showNotice(t('eventCache.updateFailed'));
          return false;
        }

        this.rollbackStoredEventMutation({
          originalDetails,
          expectedQueuedEntry: newCacheEntry,
          hadQueuedRemove,
          prevQueuedAdd,
          affectedCalendars: [calendarId],
          silent: options?.silent
        });

        showNotice(t('eventCache.updateFailed'));
        return false;
      }
    } finally {
      this.releaseCalendarMutation(calendarId, releaseCalMutation);
      this.releaseBulkLock(releaseBulk);
    }
  }

  async relocateEventWithId(
    eventId: string,
    newCalendarId: string,
    newEventData?: OFCEvent,
    options?: MilestoneRecordOptions & RelocateEventOptions
  ): Promise<string | null> {
    const originalDetails = this.ctx.store.getEventDetails(eventId);
    if (!originalDetails) {
      throw new Error(`Event with ID ${eventId} not found.`);
    }

    if (newCalendarId === originalDetails.calendarId) {
      const ok = await this.updateEventWithId(
        eventId,
        newEventData ?? originalDetails.event,
        options
      );
      return ok ? eventId : null;
    }

    const { provider: sourceProvider, event: oldEvent } = this.ctx.getProviderForEvent(eventId);
    const sourceCalendarId = originalDetails.calendarId;
    const registry = PluginState.getProviderRegistry();

    const destInfo = registry.getSource(newCalendarId);
    if (!destInfo) {
      showNotice(t('eventCache.calendarNotFound', { calendarId: newCalendarId }));
      return null;
    }
    const destCapabilities = registry.getCapabilities(newCalendarId);
    if (!destCapabilities) {
      showNotice(t('eventCache.providerNotFound', { type: destInfo.type }));
      return null;
    }
    if (!destCapabilities.canCreate || !sourceProvider.getCapabilities().canDelete) {
      showNotice(t('eventCache.readOnly'));
      return null;
    }
    if (!registry.canRelocateBetweenProviders?.(sourceCalendarId, newCalendarId)) {
      return null;
    }

    const rawTarget = newEventData
      ? stripCrossCalendarIdentity(newEventData, Boolean(newEventData.recurringEventId))
      : stripCrossCalendarIdentity(oldEvent);

    if (resolveProviderTaskSupport(destCapabilities) === 'none' && isTask(rawTarget)) {
      showNotice(t('eventCache.tasksUnsupported'));
      return null;
    }

    let normalizedTarget = this.normalizeEventForCapabilities(rawTarget, destCapabilities);
    const supportsMultiDay = resolveProviderSupportsMultiDay(
      destCapabilities,
      isTask(normalizedTarget)
    );
    normalizedTarget = this.ensureDisplayTimezone(
      this.ensureDefaultTimedDurationOnAllDayTransition(
        oldEvent,
        normalizedTarget,
        supportsMultiDay
      )
    );

    const releaseBulk = this.beginBulkLock();
    const resetGen = this.ctx.getResetGeneration?.();
    const releaseSourceMutation = this.ctx.beginCalendarMutation?.(sourceCalendarId);
    const releaseDestMutation = this.ctx.beginCalendarMutation?.(newCalendarId);

    try {
      const hadQueuedRemove = options?.silent ? this.ctx.updateQueue.toRemove.has(eventId) : false;
      const prevQueuedAdd = options?.silent ? this.ctx.updateQueue.toAdd.get(eventId) : undefined;

      this.ctx.putStoredEvent({
        calendarId: newCalendarId,
        location: null,
        id: eventId,
        event: normalizedTarget,
        skipMapping: true
      });
      const revAfterOptimistic = this.ctx.store.revision;

      const optimisticCacheEntry: CacheEntry = {
        event: normalizedTarget,
        id: eventId,
        calendarId: newCalendarId
      };

      if (options?.silent) {
        this.ctx.updateQueue.toRemove.add(eventId);
        this.ctx.updateQueue.toAdd.set(eventId, optimisticCacheEntry);
      } else {
        this.ctx.flushUpdateQueue(
          [eventId],
          [optimisticCacheEntry],
          [sourceCalendarId, newCalendarId]
        );
      }

      try {
        const preparedOldEvent = this.ctx.enhancer.prepareForStorage(oldEvent);
        const preparedNewEvent = this.ctx.enhancer.prepareForStorage(normalizedTarget);

        const [finalEvent, newLocation] = await registry.relocateEventInProvider(
          sourceCalendarId,
          newCalendarId,
          preparedOldEvent,
          preparedNewEvent,
          originalDetails.location,
          options
        );

        if (
          resetGen !== undefined &&
          this.ctx.getResetGeneration &&
          resetGen !== this.ctx.getResetGeneration()
        ) {
          return null;
        }

        const authoritativeEvent = this.ctx.enhancer.enhance(finalEvent);

        this.commitAuthoritativeEvent({
          calendarId: newCalendarId,
          sessionId: eventId,
          optimisticEvent: normalizedTarget,
          optimisticLocation: null,
          authoritativeEvent,
          newLocation,
          revAfterOptimistic,
          affectedCalendars: [sourceCalendarId, newCalendarId],
          silent: options?.silent,
          notifyOnLocationChange: true
        });

        this.ctx.timeEngine.scheduleCacheRebuild();
        if (options?.trackMilestone !== false) {
          await recordMilestoneAction('moved', newCalendarId, options);
        }
        return eventId;
      } catch (e) {
        if (
          resetGen !== undefined &&
          this.ctx.getResetGeneration &&
          resetGen !== this.ctx.getResetGeneration()
        ) {
          return null;
        }

        console.error('Failed to relocate event between providers. Rolling back cache state.', {
          eventId,
          newCalendarId,
          error: e
        });

        if (e instanceof RelocationRollbackFailedError) {
          this.commitStrandedRollbackFailure({
            eventId,
            targetCalendarId: newCalendarId,
            error: e,
            affectedCalendars: [sourceCalendarId, newCalendarId],
            silent: options?.silent
          });
          return null;
        }

        this.rollbackStoredEventMutation({
          originalDetails,
          expectedQueuedEntry: optimisticCacheEntry,
          hadQueuedRemove,
          prevQueuedAdd,
          affectedCalendars: [sourceCalendarId, newCalendarId],
          silent: options?.silent
        });
        return null;
      }
    } finally {
      this.releaseCalendarMutation(newCalendarId, releaseDestMutation);
      this.releaseCalendarMutation(sourceCalendarId, releaseSourceMutation);
      this.releaseBulkLock(releaseBulk);
    }
  }

  async moveEventToCalendar(
    eventId: string,
    newCalendarId: string,
    newEventData?: OFCEvent
  ): Promise<void> {
    const originalDetails = this.ctx.store.getEventDetails(eventId);
    if (!originalDetails) {
      throw new Error(`Event with ID ${eventId} not found.`);
    }

    if (newCalendarId === originalDetails.calendarId) {
      if (newEventData) {
        const updated = await this.updateEventWithId(eventId, newEventData);
        if (!updated) {
          throw new Error('Failed to move event: Could not update event in calendar.');
        }
      }
      return;
    }

    const recurringManager = await this.ctx.getRecurringEventManager();
    const isRecurringHandled = await recurringManager.moveRecurringEvent(
      eventId,
      newCalendarId,
      newEventData
    );
    if (isRecurringHandled) {
      return;
    }

    if (
      PluginState.getProviderRegistry().canRelocateBetweenProviders?.(
        originalDetails.calendarId,
        newCalendarId
      )
    ) {
      const eventToRelocate = stripCrossCalendarIdentity(newEventData || originalDetails.event);
      const relocatedId = await this.relocateEventWithId(eventId, newCalendarId, eventToRelocate, {
        trackMilestone: false
      });
      if (!relocatedId) {
        throw new Error(`Failed to move event: Could not create event in destination calendar.`);
      }
      await recordMilestoneAction('moved', newCalendarId);
      return;
    }

    const eventToCreate = stripCrossCalendarIdentity(newEventData || originalDetails.event);
    const success = await this.addEvent(newCalendarId, eventToCreate, {
      trackMilestone: false,
      rejectDelegated: true
    });

    if (!success) {
      throw new Error(`Failed to move event: Could not create event in destination calendar.`);
    }

    try {
      await this.deleteEvent(eventId, { trackMilestone: false });
      await recordMilestoneAction('moved', newCalendarId);
    } catch (e) {
      console.error('Failed to delete event from old calendar after moving it.', e);
      showNotice(t('eventCache.movePartialSuccess'));
      throw e;
    }
  }

  async toggleRecurringInstance(
    eventId: string,
    instanceDate: string,
    isDone: boolean
  ): Promise<void> {
    const originalDetails = this.ctx.store.getEventDetails(eventId);
    const calendarId = originalDetails?.calendarId;
    if (calendarId) {
      const capabilities = PluginState.getProviderRegistry().getCapabilities(calendarId);
      if (resolveProviderTaskSupport(capabilities) === 'none') {
        throw new Error(t('eventCache.tasksUnsupported'));
      }
    }
    const releaseCalMutation = calendarId
      ? this.ctx.beginCalendarMutation?.(calendarId)
      : undefined;
    try {
      const recurringManager = await this.ctx.getRecurringEventManager();
      await recurringManager.toggleRecurringInstance(eventId, instanceDate, isDone);
      this.ctx.flushUpdateQueue([], [], calendarId ? [calendarId] : []);
      this.ctx.timeEngine.scheduleCacheRebuild();
      if (calendarId) {
        await recordMilestoneAction('updated', calendarId);
      }
    } finally {
      if (calendarId) {
        this.releaseCalendarMutation(calendarId, releaseCalMutation);
      }
    }
  }

  async modifyRecurringInstance(
    masterEventId: string,
    instanceDate: string,
    newEventData: OFCEvent
  ): Promise<void> {
    const originalDetails = this.ctx.store.getEventDetails(masterEventId);
    const calendarId = originalDetails?.calendarId;
    if (calendarId && isTask(newEventData)) {
      const capabilities = PluginState.getProviderRegistry().getCapabilities(calendarId);
      if (resolveProviderTaskSupport(capabilities) === 'none') {
        showNotice(t('eventCache.tasksUnsupported'));
        return;
      }
    }
    const releaseCalMutation = calendarId
      ? this.ctx.beginCalendarMutation?.(calendarId)
      : undefined;
    try {
      const eventForStorage = this.ctx.enhancer.prepareForStorage(newEventData);
      const recurringManager = await this.ctx.getRecurringEventManager();
      await recurringManager.modifyRecurringInstance(masterEventId, instanceDate, eventForStorage);
      this.ctx.flushUpdateQueue([], [], calendarId ? [calendarId] : []);
      this.ctx.timeEngine.scheduleCacheRebuild();
      if (calendarId) {
        await recordMilestoneAction('updated', calendarId);
      }
    } finally {
      if (calendarId) {
        this.releaseCalendarMutation(calendarId, releaseCalMutation);
      }
    }
  }

  public async scheduleTask(taskId: string, date: Date, allDay = true): Promise<void> {
    const provider = PluginState.getProviderRegistry().getBacklogProviderForTask(taskId);
    if (!provider) {
      throw new Error(`No task backlog provider found that owns task ID: ${taskId}`);
    }

    const calendarId = provider.getTaskBacklogInfo().id;
    const releaseCalMutation = this.ctx.beginCalendarMutation?.(calendarId);
    try {
      await provider.scheduleTask(taskId, date, allDay);

      const events = await provider.getEvents();
      await PluginState.getCache()?.syncCalendar(calendarId, events);
      PluginState.getProviderRegistry().refreshBacklogViews();
    } finally {
      this.releaseCalendarMutation(calendarId, releaseCalMutation);
    }
  }

  public async unscheduleTaskEvent(eventId: string): Promise<void> {
    const details = this.ctx.store.getEventDetails(eventId);
    if (!details?.event.uid) {
      throw new Error(`No scheduled task found for event ID: ${eventId}`);
    }

    const provider = this.ctx.calendars.get(details.calendarId) as
      (CalendarProvider<unknown> & TaskBacklogProvider) | undefined;
    if (!provider?.unscheduleTask) {
      throw new Error(`Task provider does not support returning tasks to the backlog.`);
    }

    const calendarId = details.calendarId;
    const releaseCalMutation = this.ctx.beginCalendarMutation?.(calendarId);
    try {
      await provider.unscheduleTask(details.event.uid);

      const events = await provider.getEvents();
      await PluginState.getCache()?.syncCalendar(calendarId, events);
      PluginState.getProviderRegistry().refreshBacklogViews();
    } finally {
      this.releaseCalendarMutation(calendarId, releaseCalMutation);
    }
  }

  public async validateTaskSchedule(
    taskId: string,
    date: Date
  ): Promise<{ isValid: boolean; reason?: string }> {
    const provider = PluginState.getProviderRegistry().getBacklogProviderForTask(taskId);
    if (provider && typeof provider.validateTaskSchedule === 'function') {
      return provider.validateTaskSchedule(taskId, date);
    }
    return { isValid: true };
  }
}
