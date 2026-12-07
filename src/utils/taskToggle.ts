import { DateTime } from 'luxon';
import { PluginState } from '../core/PluginState';
import { getEventInstanceDate } from '../features/timezone/Timezone';
import type { RecurringInstanceStateProvider } from '../providers/Provider';
import { showNotice } from './showNotice';

/**
 * Toggles completion state for any stored event/task by its session ID,
 * handling both single tasks (via provider.toggleComplete or cache update)
 * and recurring task occurrences.
 */
export async function toggleTaskCompletionById(
  eventId: string,
  isDone: boolean,
  instanceStart?: Date | null,
  instanceStartStr?: string | null
): Promise<boolean> {
  const cache = PluginState.getCache();
  const eventDetails = cache?.store.getEventDetails(eventId);
  if (!eventDetails) {
    return false;
  }

  const { event, calendarId } = eventDetails;
  const provider = PluginState.getProviderRegistry().getInstance(calendarId);
  const isRecurringSystem =
    event.type === 'recurring' || event.type === 'rrule' || !!event.recurringEventId;

  if (provider && isRecurringSystem && instanceStart) {
    const instanceDate = getEventInstanceDate(
      instanceStart,
      event.allDay,
      event.timezone,
      instanceStartStr
    );
    if (
      instanceDate &&
      'getRecurringInstanceState' in provider &&
      typeof provider.getRecurringInstanceState === 'function' &&
      'setRecurringInstanceState' in provider &&
      typeof provider.setRecurringInstanceState === 'function'
    ) {
      const recurringProvider = provider as unknown as RecurringInstanceStateProvider;
      const currentState = (await recurringProvider.getRecurringInstanceState(
        event,
        instanceDate
      )) ?? {
        completed: false,
        skipped: false
      };

      return await recurringProvider.setRecurringInstanceState(event, instanceDate, {
        ...currentState,
        completed: isDone
      });
    }
  }

  if (isRecurringSystem) {
    if (!instanceStart) {
      return false;
    }
    const instanceDate = getEventInstanceDate(
      instanceStart,
      event.allDay,
      event.timezone,
      instanceStartStr
    );
    if (!instanceDate) {
      return false;
    }

    try {
      await cache.toggleRecurringInstance(eventId, instanceDate, isDone);
      return true;
    } catch (e) {
      if (e instanceof Error) {
        showNotice(e.message);
      }
      return false;
    }
  }

  if (provider && provider.toggleComplete) {
    return await provider.toggleComplete(eventId, isDone);
  }

  const { toggleTask } = await import('../types/tasks');
  await cache.updateEventWithId(eventId, toggleTask(event, isDone));
  return true;
}

/**
 * Formats a JS Date into local YYYY-MM-DD using Luxon.
 */
export function toLocalIsoDate(date: Date): string {
  return DateTime.fromJSDate(date).toFormat('yyyy-MM-dd');
}
