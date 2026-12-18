import { OFCEvent } from '../../types';

export interface StoredEventSummary {
  id: string;
  calendarId: string;
  event: OFCEvent;
  location?: { path: string; lineNumber?: number } | null;
}

/**
 * Strips provider/source-specific persistence identity fields when cloning an event
 * into a different calendar (or detaching an override into a standalone event).
 */
export function stripCrossCalendarIdentity<T extends Partial<OFCEvent>>(
  event: T,
  keepRecurringLink = false
): T {
  const copy = { ...event } as Record<string, unknown>;
  delete copy.id;
  delete copy.uid;
  delete copy.caldavHref;
  delete copy.etag;
  delete copy.recurrenceId;
  delete copy.attendees;
  delete copy.eventColor;
  if (!keepRecurringLink) {
    delete copy.recurringEventId;
  }
  return copy as T;
}

/**
 * Synchronously locates the session ID of a recurring master event within `calendarId`
 * matching a child override's `recurringEventId` or `uid` (supporting root/subfolder
 * local notes as well as remote CalDAV/Google/Outlook UIDs).
 */
export function findRecurringMasterSessionIdInEntries(
  entries: Iterable<StoredEventSummary>,
  calendarId: string,
  childEvent: OFCEvent,
  excludeSessionId?: string
): string | null {
  if (childEvent.type !== 'single' || (!childEvent.recurringEventId && !childEvent.recurrenceId)) {
    return null;
  }

  const expectedParentId = childEvent.recurringEventId || childEvent.uid;
  if (!expectedParentId) {
    return null;
  }

  const expectedFilename = expectedParentId.split('/').pop();
  for (const candidate of entries) {
    if (candidate.calendarId !== calendarId || candidate.id === excludeSessionId) {
      continue;
    }
    if (candidate.event.type !== 'recurring' && candidate.event.type !== 'rrule') {
      continue;
    }
    if (childEvent.uid && candidate.event.uid === childEvent.uid) {
      return candidate.id;
    }
    if (
      (candidate.event.uid && candidate.event.uid === expectedParentId) ||
      (candidate.event.id && candidate.event.id === expectedParentId) ||
      (childEvent.recurringEventId &&
        candidate.event.uid?.endsWith(`/${childEvent.recurringEventId}`))
    ) {
      return candidate.id;
    }
    const candidateFilename = candidate.location?.path.split('/').pop();
    if (expectedFilename && candidateFilename === expectedFilename) {
      return candidate.id;
    }
  }

  return null;
}
