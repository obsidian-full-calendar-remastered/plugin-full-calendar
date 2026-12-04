/**
 * @file GhostProposalProjector.ts
 * @brief Pure, deterministic projection from staged EventProposals to FullCalendar ghost events & in-place decorations.
 *
 * @license See LICENSE.md
 */

import type { EventInput } from '@fullcalendar/core';
import { DateTime } from 'luxon';
import { toEventInput } from '../../core/interop';
import type { OFCEvent } from '../../types';
import type { FullCalendarSettings } from '../../types/settings';
import { getCalendarColors } from '../../ui/calendar/utils';
import type { EventProposal, UpdateEventProposal } from '../agent/types';
import { t } from '../i18n/i18n';
import { resolveEffectiveTimezone } from '../timezone/Timezone';
import type {
  GhostEventMeta,
  GhostNavigableTarget,
  GhostProjection,
  InPlaceDecoration
} from './types';

export interface ProjectGhostsOptions {
  isActionable?: (proposal: EventProposal) => boolean;
  visibleEventIds?: ReadonlySet<string>;
}

const DECORATION_PRIORITY: Record<InPlaceDecoration['kind'], number> = {
  'update-inplace': 1,
  'update-origin': 2,
  delete: 3
};

function normalizeIsoDate(dateStr?: string | null): string | null {
  if (!dateStr) {
    return null;
  }
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(dateStr.trim());
  return match ? match[1] : null;
}

function getEventStartDateStr(event: OFCEvent): string | undefined {
  if ('date' in event && typeof event.date === 'string') {
    return event.date;
  }
  if ('startDate' in event && typeof event.startDate === 'string') {
    return event.startDate;
  }
  if ('startRecur' in event && typeof event.startRecur === 'string') {
    return event.startRecur;
  }
  return undefined;
}

function getEventStartTimeStr(event: OFCEvent): string | undefined {
  if (event.allDay) {
    return undefined;
  }
  if ('startTime' in event && typeof event.startTime === 'string' && event.startTime) {
    return event.startTime;
  }
  return undefined;
}

function isRecurringEventShape(event: OFCEvent): boolean {
  return event.type === 'recurring' || event.type === 'rrule' || Boolean(event.recurringEventId);
}

function toZoneIsoDate(date: Date, zone: string): string | null {
  const dt = DateTime.fromJSDate(date).setZone(zone);
  return dt.isValid ? dt.toISODate() : null;
}

function isIsoDateInRange(
  dateIso: string | null,
  rangeIso: { startIso: string; endIso: string } | null
): boolean {
  if (!dateIso || !rangeIso) {
    return true;
  }
  return dateIso >= rangeIso.startIso && dateIso < rangeIso.endIso;
}

function hasScheduleChange(proposal: UpdateEventProposal): boolean {
  const scheduleKeys = ['date', 'endDate', 'allDay', 'startTime', 'endTime'];
  const changed = proposal.changedFields || {};
  if (scheduleKeys.some(k => k in changed)) {
    return true;
  }
  const orig = proposal.originalEvent as unknown as Record<string, unknown>;
  const next = proposal.updatedEvent as unknown as Record<string, unknown>;
  return scheduleKeys.some(k => orig[k] !== next[k]);
}

function mergeInPlaceDecoration(
  map: Map<string, InPlaceDecoration>,
  next: InPlaceDecoration
): void {
  const existing = map.get(next.eventId);
  if (!existing) {
    map.set(next.eventId, {
      ...next,
      relatedProposalIds: [next.proposalId]
    });
    return;
  }

  const related = Array.from(
    new Set([...(existing.relatedProposalIds ?? [existing.proposalId]), next.proposalId])
  );
  if (DECORATION_PRIORITY[next.kind] >= DECORATION_PRIORITY[existing.kind]) {
    map.set(next.eventId, { ...next, relatedProposalIds: related });
  } else {
    map.set(next.eventId, { ...existing, relatedProposalIds: related });
  }
}

function resolveCalendarColorFallback(
  calendarId: string,
  settings: FullCalendarSettings
): { color: string; textColor: string } | null {
  const source = (settings.calendarSources || []).find(s => s.id === calendarId);
  if (!source?.color) {
    return null;
  }
  return getCalendarColors(source.color);
}

function buildGhostEventInput(
  id: string,
  calendarId: string,
  eventData: OFCEvent,
  settings: FullCalendarSettings,
  meta: GhostEventMeta,
  extraClasses: string[]
): EventInput | null {
  const base = toEventInput(id, eventData, settings);
  if (!base) {
    return null;
  }

  let color = base.color;
  let textColor = base.textColor;
  if (!color && !base.backgroundColor) {
    const fallback = resolveCalendarColorFallback(calendarId, settings);
    if (fallback) {
      color = fallback.color;
      textColor = fallback.textColor;
    }
  }

  return {
    ...base,
    ...(color ? { color } : {}),
    ...(textColor ? { textColor } : {}),
    id,
    editable: false,
    startEditable: false,
    durationEditable: false,
    classNames: ['ofc-ghost-event', ...extraClasses],
    extendedProps: {
      ...(base.extendedProps || {}),
      isAgentGhost: true,
      ofcGhost: meta
    }
  };
}

export function projectProposalsToGhosts(
  proposals: EventProposal[],
  settings: FullCalendarSettings,
  visibleRange?: { start: Date; end: Date },
  options?: ProjectGhostsOptions
): GhostProjection {
  const pending = proposals.filter(p => {
    if (p.status !== 'PENDING' && p.status !== 'FAILED') {
      return false;
    }
    return options?.isActionable ? options.isActionable(p) : p.status === 'PENDING';
  });

  const effectiveZone = resolveEffectiveTimezone(settings.displayTimezone);
  let rangeIso: { startIso: string; endIso: string } | null = null;
  if (visibleRange) {
    const startIso = toZoneIsoDate(visibleRange.start, effectiveZone);
    const endIso = toZoneIsoDate(visibleRange.end, effectiveZone);
    if (startIso && endIso) {
      rangeIso = { startIso, endIso };
    }
  }

  const ghostEvents: EventInput[] = [];
  const inPlaceDecorations = new Map<string, InPlaceDecoration>();
  const navigableTargets: GhostNavigableTarget[] = [];

  for (const proposal of pending) {
    if (proposal.type === 'CREATE') {
      const meta: GhostEventMeta = {
        proposalId: proposal.id,
        kind: 'create',
        calendarName: proposal.calendarName,
        badgeText: t('agent.ghosts.badgeNew')
      };
      const ghost = buildGhostEventInput(
        `ofc-ghost:${proposal.id}`,
        proposal.calendarId,
        proposal.eventData,
        settings,
        meta,
        ['ofc-ghost-create']
      );
      if (ghost) {
        ghostEvents.push(ghost);
      }
      const startDateIso = normalizeIsoDate(getEventStartDateStr(proposal.eventData));
      navigableTargets.push({
        proposalId: proposal.id,
        startDateIso,
        startTime: getEventStartTimeStr(proposal.eventData),
        title: proposal.cleanTitle || proposal.eventData.title,
        kind: 'create',
        isInVisibleRange: isIsoDateInRange(startDateIso, rangeIso)
      });
    } else if (proposal.type === 'BATCH_CREATE') {
      const selectedCount = proposal.items.filter(i => i.selected).length;
      for (const item of proposal.items) {
        const meta: GhostEventMeta = {
          proposalId: proposal.id,
          batchItemId: item.id,
          kind: 'batch-item',
          calendarName: proposal.calendarName,
          badgeText: item.selected ? t('agent.ghosts.badgeNew') : t('agent.ghosts.badgeSkipped'),
          selected: item.selected,
          selectedCount
        };
        const classes = ['ofc-ghost-batch-item', 'ofc-ghost-create'];
        if (!item.selected) {
          classes.push('ofc-ghost-unselected');
        }
        const ghost = buildGhostEventInput(
          `ofc-ghost:${proposal.id}:${item.id}`,
          item.calendarId || proposal.calendarId,
          item.eventData,
          settings,
          meta,
          classes
        );
        if (ghost) {
          ghostEvents.push(ghost);
        }
        const startDateIso = normalizeIsoDate(getEventStartDateStr(item.eventData));
        navigableTargets.push({
          proposalId: proposal.id,
          batchItemId: item.id,
          startDateIso,
          startTime: getEventStartTimeStr(item.eventData),
          title: item.cleanTitle || item.eventData.title,
          kind: 'batch-item',
          isInVisibleRange: isIsoDateInRange(startDateIso, rangeIso)
        });
      }
    } else if (proposal.type === 'UPDATE') {
      const moved = hasScheduleChange(proposal);
      const isRecurring = isRecurringEventShape(proposal.updatedEvent);
      const visibleNow = Boolean(options?.visibleEventIds?.has(proposal.eventId));

      if (moved) {
        mergeInPlaceDecoration(inPlaceDecorations, {
          proposalId: proposal.id,
          eventId: proposal.eventId,
          kind: 'update-origin',
          badgeText: t('agent.ghosts.badgeMoving')
        });

        const meta: GhostEventMeta = {
          proposalId: proposal.id,
          kind: 'update-dest',
          targetEventId: proposal.eventId,
          calendarName: proposal.calendarName,
          badgeText: t('agent.ghosts.badgeMoved')
        };
        const ghost = buildGhostEventInput(
          `ofc-ghost:${proposal.id}:dest`,
          proposal.calendarId,
          proposal.updatedEvent,
          settings,
          meta,
          ['ofc-ghost-update-dest']
        );
        if (ghost) {
          ghostEvents.push(ghost);
        }
        const startDateIso = normalizeIsoDate(getEventStartDateStr(proposal.updatedEvent));
        navigableTargets.push({
          proposalId: proposal.id,
          targetEventId: proposal.eventId,
          startDateIso: isRecurring && visibleNow ? null : startDateIso,
          startTime: getEventStartTimeStr(proposal.updatedEvent),
          title: proposal.updatedEvent.title,
          kind: 'update-dest',
          isRecurring,
          isInVisibleRange:
            isRecurring && visibleNow ? true : isIsoDateInRange(startDateIso, rangeIso)
        });
      } else {
        mergeInPlaceDecoration(inPlaceDecorations, {
          proposalId: proposal.id,
          eventId: proposal.eventId,
          kind: 'update-inplace',
          badgeText: t('agent.ghosts.badgeEdit')
        });
        const startDateIso = normalizeIsoDate(getEventStartDateStr(proposal.updatedEvent));
        navigableTargets.push({
          proposalId: proposal.id,
          targetEventId: proposal.eventId,
          startDateIso: isRecurring && visibleNow ? null : startDateIso,
          startTime: getEventStartTimeStr(proposal.updatedEvent),
          title: proposal.updatedEvent.title,
          kind: 'update-inplace',
          isRecurring,
          isInVisibleRange:
            isRecurring && visibleNow ? true : isIsoDateInRange(startDateIso, rangeIso)
        });
      }
    } else if (proposal.type === 'DELETE') {
      const isRecurring = Boolean(proposal.eventRecurring);
      const visibleNow = Boolean(options?.visibleEventIds?.has(proposal.eventId));

      mergeInPlaceDecoration(inPlaceDecorations, {
        proposalId: proposal.id,
        eventId: proposal.eventId,
        kind: 'delete',
        badgeText: t('agent.ghosts.badgeDelete'),
        detailText: proposal.reason
      });
      const startDateIso = normalizeIsoDate(proposal.eventDate);
      navigableTargets.push({
        proposalId: proposal.id,
        targetEventId: proposal.eventId,
        startDateIso: isRecurring && visibleNow ? null : startDateIso,
        startTime: proposal.eventAllDay ? undefined : proposal.eventStartTime,
        title: proposal.eventTitle,
        kind: 'delete',
        isRecurring,
        isInVisibleRange:
          isRecurring && visibleNow ? true : isIsoDateInRange(startDateIso, rangeIso)
      });
    }
  }

  navigableTargets.sort((a, b) => {
    if (!a.startDateIso && !b.startDateIso) return 0;
    if (!a.startDateIso) return -1;
    if (!b.startDateIso) return 1;
    return a.startDateIso.localeCompare(b.startDateIso);
  });

  const pendingCount = pending.length;
  const targetProposalIdsInView = new Set<string>();
  for (const target of navigableTargets) {
    if (target.isInVisibleRange) {
      targetProposalIdsInView.add(target.proposalId);
    }
  }
  const inViewCount = targetProposalIdsInView.size;
  const offScreenCount = Math.max(0, pendingCount - inViewCount);

  return {
    ghostEvents,
    inPlaceDecorations,
    navigableTargets,
    pendingCount,
    inViewCount,
    offScreenCount
  };
}
