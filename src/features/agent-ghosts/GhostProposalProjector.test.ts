/**
 * @file GhostProposalProjector.test.ts
 * @brief Unit tests for GhostProposalProjector covering all proposal types, timezone safety, actionability, and recurring events.
 */

import { DEFAULT_SETTINGS, type FullCalendarSettings } from '../../types/settings';
import type { EventProposal } from '../agent/types';
import { projectProposalsToGhosts } from './GhostProposalProjector';
import type { GhostEventMeta } from './types';

const baseSettings: FullCalendarSettings = {
  ...DEFAULT_SETTINGS,
  displayTimezone: 'UTC'
};

describe('GhostProposalProjector', () => {
  test('projects CREATE proposal into non-editable ghost EventInput with calendar color fallback', () => {
    const settings: FullCalendarSettings = {
      ...baseSettings,
      enableAdvancedCategorization: false,
      calendarSources: [
        {
          id: 'cal-1',
          name: 'Work',
          type: 'local',
          directory: 'cal',
          color: '#3b82f6'
        }
      ]
    };
    const proposals: EventProposal[] = [
      {
        id: 'p-create',
        type: 'CREATE',
        status: 'PENDING',
        createdAt: 1000,
        calendarId: 'cal-1',
        calendarName: 'Work',
        cleanTitle: 'Design Sync',
        eventData: {
          type: 'single',
          title: 'Design Sync',
          date: '2026-12-01',
          endDate: null,
          allDay: false,
          startTime: '10:00',
          endTime: '11:00'
        }
      }
    ];

    const res = projectProposalsToGhosts(proposals, settings);
    expect(res.pendingCount).toBe(1);
    expect(res.ghostEvents).toHaveLength(1);
    expect(res.inPlaceDecorations.size).toBe(0);

    const ghost = res.ghostEvents[0];
    expect(ghost.editable).toBe(false);
    expect(ghost.startEditable).toBe(false);
    expect(ghost.durationEditable).toBe(false);
    expect(ghost.color).toBe('#3b82f6');
    expect(ghost.classNames).toEqual(['ofc-ghost-event', 'ofc-ghost-create']);
    expect(ghost.extendedProps?.isAgentGhost).toBe(true);
    const meta = ghost.extendedProps?.ofcGhost as GhostEventMeta | undefined;
    expect(meta?.proposalId).toBe('p-create');
    expect(meta?.kind).toBe('create');
  });

  test('projects UPDATE with schedule change into origin decoration + destination ghost', () => {
    const proposals: EventProposal[] = [
      {
        id: 'p-move',
        type: 'UPDATE',
        status: 'PENDING',
        createdAt: 1000,
        calendarId: 'cal-1',
        calendarName: 'Work',
        eventId: 'evt-42',
        originalEvent: {
          type: 'single',
          title: 'Standup',
          date: '2026-12-01',
          endDate: null,
          allDay: false,
          startTime: '09:00',
          endTime: '09:30'
        },
        updatedEvent: {
          type: 'single',
          title: 'Standup',
          date: '2026-12-02',
          endDate: null,
          allDay: false,
          startTime: '14:00',
          endTime: '14:30'
        },
        changedFields: {
          date: { old: '2026-12-01', new: '2026-12-02' },
          startTime: { old: '09:00', new: '14:00' }
        }
      }
    ];

    const res = projectProposalsToGhosts(proposals, baseSettings);
    expect(res.pendingCount).toBe(1);
    expect(res.ghostEvents).toHaveLength(1);
    const meta = res.ghostEvents[0].extendedProps?.ofcGhost as GhostEventMeta | undefined;
    expect(meta?.kind).toBe('update-dest');
    expect(meta?.targetEventId).toBe('evt-42');

    const deco = res.inPlaceDecorations.get('evt-42');
    expect(deco).toBeDefined();
    expect(deco?.kind).toBe('update-origin');
    expect(deco?.proposalId).toBe('p-move');
  });

  test('projects metadata-only UPDATE as in-place decoration without duplicate ghost event', () => {
    const proposals: EventProposal[] = [
      {
        id: 'p-meta',
        type: 'UPDATE',
        status: 'PENDING',
        createdAt: 1000,
        calendarId: 'cal-1',
        calendarName: 'Work',
        eventId: 'evt-99',
        originalEvent: {
          type: 'single',
          title: 'Old Title',
          date: '2026-12-01',
          endDate: null,
          allDay: false,
          startTime: '09:00',
          endTime: '10:00'
        },
        updatedEvent: {
          type: 'single',
          title: 'New Title',
          date: '2026-12-01',
          endDate: null,
          allDay: false,
          startTime: '09:00',
          endTime: '10:00'
        },
        changedFields: {
          title: { old: 'Old Title', new: 'New Title' }
        }
      }
    ];

    const res = projectProposalsToGhosts(proposals, baseSettings);
    expect(res.pendingCount).toBe(1);
    expect(res.ghostEvents).toHaveLength(0);
    expect(res.inPlaceDecorations.get('evt-99')?.kind).toBe('update-inplace');
  });

  test('projects DELETE as in-place decoration without ghost event', () => {
    const proposals: EventProposal[] = [
      {
        id: 'p-del',
        type: 'DELETE',
        status: 'PENDING',
        createdAt: 1000,
        calendarId: 'cal-1',
        calendarName: 'Work',
        eventId: 'evt-del',
        eventTitle: 'Cancelled Meeting',
        eventDate: '2026-12-03',
        reason: 'Conflict'
      }
    ];

    const res = projectProposalsToGhosts(proposals, baseSettings);
    expect(res.pendingCount).toBe(1);
    expect(res.ghostEvents).toHaveLength(0);
    const deco = res.inPlaceDecorations.get('evt-del');
    expect(deco?.kind).toBe('delete');
    expect(deco?.detailText).toBe('Conflict');
  });

  test('filters out non-actionable PENDING proposals via isActionable callback', () => {
    const proposals: EventProposal[] = [
      {
        id: 'p-expired',
        type: 'CREATE',
        status: 'PENDING',
        createdAt: 1000,
        expiresAt: 1500,
        calendarId: 'cal-1',
        calendarName: 'Work',
        cleanTitle: 'Expired',
        eventData: {
          type: 'single',
          title: 'Expired',
          date: '2026-12-01',
          endDate: null,
          allDay: true
        }
      }
    ];

    const res = projectProposalsToGhosts(proposals, baseSettings, undefined, {
      isActionable: () => false
    });
    expect(res.pendingCount).toBe(0);
    expect(res.ghostEvents).toHaveLength(0);
  });

  test('uses timezone-safe UTC midnight visibleRange without off-by-1-day error on first day', () => {
    const proposals: EventProposal[] = [
      {
        id: 'p-first-day',
        type: 'CREATE',
        status: 'PENDING',
        createdAt: 1000,
        calendarId: 'cal-1',
        calendarName: 'Work',
        cleanTitle: 'First Day',
        eventData: {
          type: 'single',
          title: 'First Day',
          date: '2026-12-01',
          endDate: null,
          allDay: true
        }
      },
      {
        id: 'p-off',
        type: 'CREATE',
        status: 'PENDING',
        createdAt: 1000,
        calendarId: 'cal-1',
        calendarName: 'Work',
        cleanTitle: 'Next Month',
        eventData: {
          type: 'single',
          title: 'Next Month',
          date: '2027-01-15',
          endDate: null,
          allDay: true
        }
      }
    ];

    // FullCalendar emits UTC midnight for activeStart/activeEnd in UTC mode
    const res = projectProposalsToGhosts(proposals, baseSettings, {
      start: new Date('2026-12-01T00:00:00.000Z'),
      end: new Date('2026-12-08T00:00:00.000Z')
    });

    expect(res.pendingCount).toBe(2);
    expect(res.inViewCount).toBe(1);
    expect(res.offScreenCount).toBe(1);
    expect(res.navigableTargets[0].startDateIso).toBe('2026-12-01');
  });

  test('keeps recurring event in-view and avoids historical jump when visible in current view', () => {
    const proposals: EventProposal[] = [
      {
        id: 'p-rec-del',
        type: 'DELETE',
        status: 'PENDING',
        createdAt: 1000,
        calendarId: 'cal-1',
        calendarName: 'Work',
        eventId: 'rec-1',
        eventTitle: 'Weekly Sync',
        eventDate: '2023-01-01',
        eventRecurring: true
      }
    ];

    const res = projectProposalsToGhosts(
      proposals,
      baseSettings,
      {
        start: new Date('2026-12-01T00:00:00.000Z'),
        end: new Date('2026-12-08T00:00:00.000Z')
      },
      {
        visibleEventIds: new Set(['rec-1'])
      }
    );

    expect(res.inViewCount).toBe(1);
    expect(res.offScreenCount).toBe(0);
    expect(res.navigableTargets[0].startDateIso).toBeNull();
  });

  test('projects BATCH_CREATE items with selectedCount and ignores non-pending proposals', () => {
    const proposals: EventProposal[] = [
      {
        id: 'p-approved',
        type: 'CREATE',
        status: 'APPROVED',
        createdAt: 500,
        calendarId: 'cal-1',
        calendarName: 'Work',
        cleanTitle: 'Already Applied',
        eventData: {
          type: 'single',
          title: 'Already Applied',
          date: '2026-12-01',
          endDate: null,
          allDay: true
        }
      },
      {
        id: 'p-batch',
        type: 'BATCH_CREATE',
        status: 'PENDING',
        createdAt: 1000,
        calendarId: 'cal-1',
        calendarName: 'Work',
        items: [
          {
            id: 'item-1',
            selected: true,
            calendarId: 'cal-1',
            cleanTitle: 'In View',
            eventData: {
              type: 'single',
              title: 'In View',
              date: '2026-12-02',
              endDate: null,
              allDay: true
            }
          },
          {
            id: 'item-2',
            selected: false,
            calendarId: 'cal-1',
            cleanTitle: 'Off Screen',
            eventData: {
              type: 'single',
              title: 'Off Screen',
              date: '2026-12-20',
              endDate: null,
              allDay: true
            }
          }
        ]
      }
    ];

    const res = projectProposalsToGhosts(proposals, baseSettings, {
      start: new Date('2026-12-01T00:00:00.000Z'),
      end: new Date('2026-12-08T00:00:00.000Z')
    });

    expect(res.pendingCount).toBe(1);
    expect(res.inViewCount).toBe(1);
    expect(res.offScreenCount).toBe(0);
    expect(res.ghostEvents).toHaveLength(2);
    expect(res.ghostEvents[0].classNames).not.toContain('ofc-ghost-unselected');
    expect(res.ghostEvents[1].classNames).toContain('ofc-ghost-unselected');
    const meta = res.ghostEvents[0].extendedProps?.ofcGhost as GhostEventMeta | undefined;
    expect(meta?.selectedCount).toBe(1);
  });
});
