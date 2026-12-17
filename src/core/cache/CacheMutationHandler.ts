import { showNotice } from '../../utils/showNotice';
import { PluginState } from '../PluginState';
import { OFCEvent } from '../../types';
import { isTask } from '../../types/tasks';

import { t } from '../../features/i18n/i18n';
import { CacheEntry } from './types';
import { areEventsEqual } from './areEventsEqual';
import { areLocationsEqual } from './CacheSyncHandler';
import {
  CalendarProvider,
  CalendarProviderCapabilities,
  TaskBacklogProvider,
  resolveProviderSupportsMultiDay,
  resolveProviderSupportsTimedEvents,
  resolveProviderTaskSupport
} from '../../providers/Provider';
import { CacheContext } from './CacheSyncHandler';
import { EventPathLocation } from '../EventStore';
import { computeDefaultTimedEnd } from '../../utils/eventTimeUtils';
import { DelegatedProviderActionError } from '../../providers/Provider';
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

    const normalizedInputEvent = this.normalizeEventForCapabilities(event, capabilities);
    if (!normalizedInputEvent.allDay && !normalizedInputEvent.timezone) {
      const displayTimezone =
        PluginState.getSettings().displayTimezone ||
        Intl.DateTimeFormat().resolvedOptions().timeZone;
      normalizedInputEvent.timezone = displayTimezone;
    }

    const optimisticId = this.ctx.generateId();
    const optimisticEvent = normalizedInputEvent;

    const resetGen = this.ctx.getResetGeneration?.();
    const releaseCalMutation = this.ctx.beginCalendarMutation?.(calendarId);
    try {
      this.ctx.putStoredEvent({
        calendarId: calendarId,
        location: null,
        id: optimisticId,
        event: optimisticEvent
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

        const idsToRemove = [optimisticId];
        const authoritativeKey = this.ctx.computeSyncKey(authoritativeEvent, calendarId);
        if (authoritativeKey) {
          for (const existing of this.ctx.store.getEventsInCalendar(calendarId)) {
            if (
              existing.id !== optimisticId &&
              this.ctx.computeSyncKey(existing.event, calendarId) === authoritativeKey
            ) {
              this.ctx.deleteStoredEvent(existing.id);
              idsToRemove.push(existing.id);
              if (options?.silent) {
                this.ctx.updateQueue.toRemove.add(existing.id);
              }
            }
          }
        }

        const revBeforeAuthoritativePut = this.ctx.store.revision;
        this.ctx.putStoredEvent({
          calendarId: calendarId,
          location: newLocation,
          id: optimisticId,
          event: authoritativeEvent
        });

        const authoritativeCacheEntry: CacheEntry = {
          event: authoritativeEvent,
          id: optimisticId,
          calendarId: calendarId
        };
        if (options?.silent) {
          this.ctx.updateQueue.toAdd.set(optimisticId, authoritativeCacheEntry);
        } else if (
          !areEventsEqual(optimisticEvent, authoritativeEvent) ||
          revBeforeAuthoritativePut !== revAfterOptimistic ||
          idsToRemove.length > 1
        ) {
          this.ctx.flushUpdateQueue(idsToRemove, [authoritativeCacheEntry], [calendarId]);
        }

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
      if (typeof releaseCalMutation === 'function') {
        releaseCalMutation();
      } else {
        this.ctx.endCalendarMutation?.(calendarId);
      }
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

        showNotice(t('eventCache.deleteFailed'));
        throw e;
      }
    } finally {
      if (typeof releaseCalMutation === 'function') {
        releaseCalMutation();
      } else {
        this.ctx.endCalendarMutation?.(calendarId);
      }
    }
  }

  async updateEventWithId(
    eventId: string,
    newEvent: OFCEvent,
    options?: MilestoneRecordOptions
  ): Promise<boolean> {
    if (!newEvent.allDay && !newEvent.timezone) {
      const displayTimezone =
        PluginState.getSettings().displayTimezone ||
        Intl.DateTimeFormat().resolvedOptions().timeZone;
      newEvent.timezone = displayTimezone;
    }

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

    const releaseBulk = this.ctx.beginBulkUpdate?.();
    if (!this.ctx.beginBulkUpdate) {
      this.ctx.setBulkUpdating(true);
    }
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

        const revBeforeAuthoritativePut = this.ctx.store.revision;
        const finalLocation = updatedLocation || locationForStore;
        this.ctx.putStoredEvent({
          calendarId: calendarId,
          location: finalLocation,
          id: eventId,
          event: authoritativeUpdatedEvent
        });

        if (options?.silent) {
          this.ctx.updateQueue.toAdd.set(eventId, {
            event: authoritativeUpdatedEvent,
            id: eventId,
            calendarId
          });
        } else if (
          !areEventsEqual(newEvent, authoritativeUpdatedEvent) ||
          !areLocationsEqual(locationForStore, finalLocation) ||
          revBeforeAuthoritativePut !== revAfterOptimistic
        ) {
          this.ctx.flushUpdateQueue(
            [eventId],
            [{ event: authoritativeUpdatedEvent, id: eventId, calendarId }],
            [calendarId]
          );
        }

        this.ctx.timeEngine.scheduleCacheRebuild();
        await recordMilestoneAction('updated', calendarId, options);
        return true;
      } catch (e) {
        console.error(`Failed to update event with provider. Rolling back cache state.`, {
          eventId,
          error: e
        });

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

        if (options?.silent) {
          if (this.ctx.updateQueue.toAdd.get(eventId) === newCacheEntry) {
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
          this.ctx.flushUpdateQueue([eventId], [originalCacheEntry], [calendarId]);
        }

        showNotice(t('eventCache.updateFailed'));
        return false;
      }
    } finally {
      if (typeof releaseCalMutation === 'function') {
        releaseCalMutation();
      } else {
        this.ctx.endCalendarMutation?.(calendarId);
      }
      if (typeof releaseBulk === 'function') {
        releaseBulk();
      } else if (this.ctx.endBulkUpdate) {
        this.ctx.endBulkUpdate();
      } else {
        this.ctx.setBulkUpdating(false);
      }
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

    const recurringManager = await this.ctx.getRecurringEventManager();
    const isRecurringHandled = await recurringManager.moveRecurringEvent(
      eventId,
      newCalendarId,
      newEventData
    );
    if (isRecurringHandled) {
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
      if (typeof releaseCalMutation === 'function') {
        releaseCalMutation();
      } else if (calendarId) {
        this.ctx.endCalendarMutation?.(calendarId);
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
      if (typeof releaseCalMutation === 'function') {
        releaseCalMutation();
      } else if (calendarId) {
        this.ctx.endCalendarMutation?.(calendarId);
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
      if (typeof releaseCalMutation === 'function') {
        releaseCalMutation();
      } else {
        this.ctx.endCalendarMutation?.(calendarId);
      }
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
      if (typeof releaseCalMutation === 'function') {
        releaseCalMutation();
      } else {
        this.ctx.endCalendarMutation?.(calendarId);
      }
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
