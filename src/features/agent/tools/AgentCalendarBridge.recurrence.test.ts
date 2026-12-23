/**
 * @file AgentCalendarBridge.recurrence.test.ts
 * @brief Regression tests for recurring, rrule, timezone, exception, series-bound, and single event querying in AgentCalendarBridge.getEvents and AgentEngine get_events.
 *
 * Originally authored by @Fors1ksx in PR #472; absorbed onto the `core/time` SSOT kernel.
 */

import { Settings as LuxonSettings } from 'luxon';
import { AgentCalendarBridge } from './AgentCalendarBridge';
import { AgentEngine } from '../core/AgentEngine';
import type { IAgentClient } from '../domain/contracts/IAgentClient';
import type { AgentStorage } from '../core/AgentStorage';
import type { AgentAuditLogger } from '../core/AgentAuditLogger';
import type { SpecLoader } from '../core/SpecLoader';
import type { AgentSession } from '../types';
import { PluginState } from '../../../core/PluginState';
import { DEFAULT_SETTINGS } from '../../../types/settings';
import type { OFCEvent } from '../../../types';
import type EventCache from '../../../core/EventCache';
import type { ProviderRegistry } from '../../../providers/ProviderRegistry';

type CachedEntry = { id: string; event: OFCEvent };

function buildSyntheticTimetable(): CachedEntry[] {
  const mkClass = (
    id: string,
    title: string,
    day: 'M' | 'T' | 'W' | 'R' | 'F' | 'S',
    startTime: string,
    endTime: string
  ): CachedEntry => ({
    id,
    event: {
      id,
      title,
      category: 'Study',
      type: 'recurring',
      daysOfWeek: [day],
      startRecur: '2026-09-01',
      endRecur: '2026-12-31',
      allDay: false,
      startTime,
      endTime,
      endDate: null,
      skipDates: []
    }
  });

  // 13 recurring classes across Mon–Sat, with exactly 3 on Wednesday ('W')
  return [
    mkClass('mon-1', 'Linear Algebra', 'M', '09:00', '10:30'),
    mkClass('mon-2', 'Algorithms', 'M', '11:00', '12:30'),
    mkClass('mon-3', 'English Seminar', 'M', '14:00', '15:30'),
    mkClass('tue-1', 'Operating Systems', 'T', '09:00', '10:30'),
    mkClass('tue-2', 'Databases', 'T', '11:00', '12:30'),
    mkClass('wed-1', 'Machine Learning', 'W', '09:00', '10:30'),
    mkClass('wed-2', 'Computer Networks', 'W', '11:00', '12:30'),
    mkClass('wed-3', 'Distributed Systems', 'W', '14:00', '15:30'),
    mkClass('thu-1', 'Discrete Math', 'R', '09:00', '10:30'),
    mkClass('thu-2', 'Software Engineering', 'R', '13:00', '14:30'),
    mkClass('fri-1', 'Compilers', 'F', '10:00', '11:30'),
    mkClass('fri-2', 'Security Lab', 'F', '13:00', '14:30'),
    mkClass('sat-1', 'Project Workshop', 'S', '10:00', '12:00')
  ];
}

describe('AgentCalendarBridge.getEvents recurrence handling', () => {
  // Pin "now" so open-ended series (no startRecur) anchor deterministically at 2026-01-01.
  const originalNow = LuxonSettings.now;
  beforeAll(() => {
    const fixed = Date.UTC(2026, 11, 20, 12, 0, 0);
    LuxonSettings.now = () => fixed;
  });
  afterAll(() => {
    LuxonSettings.now = originalNow;
  });

  let storedById: Map<string, { calendarId: string; event: OFCEvent }>;
  let mockCache: {
    getAllEvents: jest.Mock;
    getEventById: jest.Mock;
    store: { getEventDetails: jest.Mock };
  };

  const mockRegistry = {
    getAllSources: jest.fn().mockReturnValue([
      { id: 'uni-cal', name: 'University', color: '#3b82f6', type: 'local' },
      { id: 'personal-cal', name: 'Personal', color: '#10b981', type: 'local' }
    ]),
    getInstance: jest.fn().mockReturnValue({
      getCapabilities: () => ({ canCreate: true, canEdit: true })
    })
  };

  function setCalendarEvents(sources: { id: string; events: CachedEntry[] }[]): void {
    storedById = new Map();
    for (const source of sources) {
      for (const entry of source.events) {
        storedById.set(entry.id, { calendarId: source.id, event: entry.event });
      }
    }
    mockCache.getAllEvents.mockReturnValue(
      sources.map(s => ({ id: s.id, editable: true, events: s.events }))
    );
    mockCache.getEventById.mockImplementation((id: string) => storedById.get(id)?.event ?? null);
    mockCache.store.getEventDetails.mockImplementation((id: string) => storedById.get(id) ?? null);
  }

  function setDisplayTimezone(tz: string): void {
    PluginState.setSettings({
      ...PluginState.getSettings(),
      displayTimezone: tz
    });
  }

  beforeEach(() => {
    jest.clearAllMocks();
    storedById = new Map();
    mockCache = {
      getAllEvents: jest.fn().mockReturnValue([]),
      getEventById: jest.fn(),
      store: {
        getEventDetails: jest.fn()
      }
    };

    PluginState.setCache(mockCache as unknown as EventCache);
    PluginState.setProviderRegistry(mockRegistry as unknown as ProviderRegistry);
    PluginState.setSettings({
      ...DEFAULT_SETTINGS,
      enableAdvancedCategorization: true,
      displayTimezone: 'Europe/Moscow',
      calendarSources: [
        { id: 'uni-cal', name: 'University', color: '#3b82f6', type: 'local', directory: 'uni' },
        {
          id: 'personal-cal',
          name: 'Personal',
          color: '#10b981',
          type: 'local',
          directory: 'personal'
        }
      ],
      categorySettings: [
        { name: 'Study', color: '#3b82f6' },
        { name: 'Personal', color: '#10b981' }
      ]
    });
  });

  it('returns only the 3 Wednesday recurring classes with concrete date 2026-12-23 out of 13 weekly classes', () => {
    setCalendarEvents([{ id: 'uni-cal', events: buildSyntheticTimetable() }]);
    const bridge = new AgentCalendarBridge();

    // 2026-12-23 is a Wednesday
    const events = bridge.getEvents('2026-12-23', '2026-12-23');

    expect(events).toHaveLength(3);
    expect(events.map(e => e.title)).toEqual([
      'Machine Learning',
      'Computer Networks',
      'Distributed Systems'
    ]);
    expect(events.map(e => e.date)).toEqual(['2026-12-23', '2026-12-23', '2026-12-23']);
    expect(events.map(e => e.startTime)).toEqual(['09:00', '11:00', '14:00']);
    expect(events.map(e => e.endTime)).toEqual(['10:30', '12:30', '15:30']);
    expect(events.map(e => e.id)).toEqual(['wed-1', 'wed-2', 'wed-3']);
    expect(events.every(e => e.type === 'recurring')).toBe(true);
    // Real master event IDs remain resolvable via getEventById
    expect(bridge.getEventById('wed-1')).not.toBeNull();
  });

  it('expands concrete dated instances across multi-day and multi-week ranges in chronological order', () => {
    setCalendarEvents([
      {
        id: 'uni-cal',
        events: [
          {
            id: 'wed-ml',
            event: {
              id: 'wed-ml',
              title: 'Machine Learning',
              type: 'recurring',
              daysOfWeek: ['W'],
              startRecur: '2026-09-01',
              allDay: false,
              startTime: '09:00',
              endTime: '10:30',
              endDate: null,
              skipDates: []
            }
          },
          {
            id: 'mon-alg',
            event: {
              id: 'mon-alg',
              title: 'Algorithms',
              type: 'recurring',
              daysOfWeek: ['M'],
              startRecur: '2026-09-01',
              allDay: false,
              startTime: '11:00',
              endTime: '12:30',
              endDate: null,
              skipDates: []
            }
          }
        ]
      }
    ]);

    const bridge = new AgentCalendarBridge();
    const results = bridge.getEvents('2026-12-21', '2027-01-06');

    expect(results.map(e => `${String(e.date)} ${String(e.startTime)} ${String(e.title)}`)).toEqual(
      [
        '2026-12-21 11:00 Algorithms',
        '2026-12-23 09:00 Machine Learning',
        '2026-12-28 11:00 Algorithms',
        '2026-12-30 09:00 Machine Learning',
        '2027-01-04 11:00 Algorithms',
        '2027-01-06 09:00 Machine Learning'
      ]
    );
  });

  it('supports fcrDaily, repeatInterval, dayOfMonth, yearly, repeatOn, and missing startRecur (including past years)', () => {
    setCalendarEvents([
      {
        id: 'personal-cal',
        events: [
          {
            id: 'daily-2',
            event: {
              id: 'daily-2',
              title: 'Every Other Day Standup',
              type: 'recurring',
              fcrDaily: true,
              repeatInterval: 2,
              startRecur: '2026-12-21',
              allDay: false,
              startTime: '08:00',
              endTime: '08:15',
              endDate: null,
              skipDates: []
            }
          },
          {
            id: 'monthly-23',
            event: {
              id: 'monthly-23',
              title: 'Monthly Billing',
              type: 'recurring',
              dayOfMonth: 23,
              startRecur: '2026-01-01',
              allDay: true,
              endDate: null,
              skipDates: []
            }
          },
          {
            id: 'yearly-dec23',
            event: {
              id: 'yearly-dec23',
              title: 'Annual Review',
              type: 'recurring',
              month: 12,
              dayOfMonth: 23,
              startRecur: '2024-01-01',
              allDay: true,
              endDate: null,
              skipDates: []
            }
          },
          {
            id: 'fourth-wed',
            event: {
              id: 'fourth-wed',
              title: '4th Wednesday Sync',
              type: 'recurring',
              repeatOn: { week: 4, weekday: 3 },
              startRecur: '2026-01-01',
              allDay: false,
              startTime: '16:00',
              endTime: '17:00',
              endDate: null,
              skipDates: []
            }
          },
          {
            id: 'last-wed',
            event: {
              id: 'last-wed',
              title: 'Last Wednesday Retro',
              type: 'recurring',
              repeatOn: { week: -1, weekday: 3 },
              startRecur: '2026-01-01',
              allDay: false,
              startTime: '17:00',
              endTime: '18:00',
              endDate: null,
              skipDates: []
            }
          },
          {
            id: 'no-start-recur',
            event: {
              id: 'no-start-recur',
              title: 'Open-Ended Wednesday Club',
              type: 'recurring',
              daysOfWeek: ['W'],
              allDay: false,
              startTime: '19:00',
              endTime: '20:00',
              endDate: null,
              skipDates: []
            }
          }
        ]
      }
    ]);

    const bridge = new AgentCalendarBridge();

    // 2026-12-23 is the 4th Wednesday of December 2026 (2, 9, 16, 23, 30), and 2 days after 2026-12-21
    const dec23 = bridge.getEvents('2026-12-23', '2026-12-23');
    expect(dec23.map(e => e.title)).toEqual([
      'Annual Review',
      'Monthly Billing',
      'Every Other Day Standup',
      '4th Wednesday Sync',
      'Open-Ended Wednesday Club'
    ]);
    expect(dec23.every(e => e.date === '2026-12-23')).toBe(true);

    // 2026-12-30 is the last Wednesday of December 2026
    const dec30 = bridge.getEvents('2026-12-30', '2026-12-30');
    expect(dec30.map(e => e.title)).toContain('Last Wednesday Retro');
    expect(dec30.map(e => e.title)).not.toContain('4th Wednesday Sync');

    // Open-ended series (no startRecur) anchor at Jan 1 of the current year — identical to the
    // calendar grid via the shared `resolveSeriesAnchorDate` SSOT — so earlier this year expands…
    const earlyWed = bridge.getEvents('2026-01-07', '2026-01-07');
    expect(earlyWed.map(e => e.title)).toContain('Open-Ended Wednesday Club');
    expect(earlyWed.find(e => e.title === 'Open-Ended Wednesday Club')?.date).toBe('2026-01-07');
    // …while prior years stay empty, exactly as the grid renders them.
    expect(bridge.getEvents('2025-12-24', '2025-12-24')).toEqual([]);
  });

  it('respects skipDates exceptions, inline EXDATEs, and separate single recurrence overrides', () => {
    setCalendarEvents([
      {
        id: 'uni-cal',
        events: [
          {
            id: 'rec-skipped',
            event: {
              id: 'rec-skipped',
              title: 'Machine Learning',
              type: 'recurring',
              daysOfWeek: ['W'],
              startRecur: '2026-09-01',
              allDay: false,
              startTime: '09:00',
              endTime: '10:30',
              endDate: null,
              skipDates: ['2026-12-23']
            }
          },
          {
            id: 'rrule-master',
            event: {
              id: 'rrule-master',
              uid: 'uid-net-1',
              title: 'Computer Networks',
              type: 'rrule',
              startDate: '2026-09-02',
              rrule: 'RRULE:FREQ=WEEKLY;BYDAY=WE',
              allDay: false,
              startTime: '11:00',
              endTime: '12:30',
              endDate: null,
              skipDates: ['2026-12-23']
            }
          },
          {
            id: 'rrule-override',
            event: {
              id: 'rrule-override',
              uid: 'uid-net-1',
              recurrenceId: '2026-12-23T11:00:00',
              recurringEventId: 'rrule-master',
              title: 'Computer Networks (Rescheduled)',
              type: 'single',
              date: '2026-12-24',
              allDay: false,
              startTime: '15:00',
              endTime: '16:30',
              endDate: null
            }
          },
          {
            id: 'rrule-inline-exdate',
            event: {
              id: 'rrule-inline-exdate',
              title: 'Seminar With Inline EXDATE',
              type: 'rrule',
              startDate: '2026-12-02',
              rrule: 'RRULE:FREQ=WEEKLY;BYDAY=WE\nEXDATE:20261223T110000Z',
              timezone: 'Europe/Moscow',
              allDay: false,
              startTime: '14:00',
              endTime: '15:00',
              endDate: null,
              skipDates: []
            }
          }
        ]
      }
    ]);

    const bridge = new AgentCalendarBridge();

    // All three Wednesday events are skipped on 2026-12-23
    expect(bridge.getEvents('2026-12-23', '2026-12-23')).toEqual([]);

    // Rescheduled override appears on 2026-12-24
    const dec24 = bridge.getEvents('2026-12-24', '2026-12-24');
    expect(dec24).toHaveLength(1);
    expect(dec24[0].title).toBe('Computer Networks (Rescheduled)');
    expect(dec24[0].date).toBe('2026-12-24');
    expect(dec24[0].startTime).toBe('15:00');

    // All three resume normally on Wednesday 2026-12-30
    const dec30 = bridge.getEvents('2026-12-30', '2026-12-30');
    expect(dec30.map(e => e.title)).toEqual([
      'Machine Learning',
      'Computer Networks',
      'Seminar With Inline EXDATE'
    ]);
    expect(dec30.every(e => e.date === '2026-12-30')).toBe(true);
  });

  it('respects series start and end boundaries: startRecur, endRecur, UNTIL (UTC and date-only), and COUNT', () => {
    setDisplayTimezone('America/New_York');
    setCalendarEvents([
      {
        id: 'uni-cal',
        events: [
          {
            id: 'starts-later',
            event: {
              id: 'starts-later',
              title: 'Starts Next Week',
              type: 'recurring',
              daysOfWeek: ['W'],
              startRecur: '2026-12-30',
              allDay: false,
              startTime: '09:00',
              endTime: '10:00',
              endDate: null,
              skipDates: []
            }
          },
          {
            id: 'ended-before',
            event: {
              id: 'ended-before',
              title: 'Ended Last Week',
              type: 'recurring',
              daysOfWeek: ['W'],
              startRecur: '2026-09-01',
              endRecur: '2026-12-16',
              allDay: false,
              startTime: '09:00',
              endTime: '10:00',
              endDate: null,
              skipDates: []
            }
          },
          {
            id: 'ends-exact-day',
            event: {
              id: 'ends-exact-day',
              title: 'Ends Today Inclusive',
              type: 'recurring',
              daysOfWeek: ['W'],
              startRecur: '2026-09-01',
              endRecur: '2026-12-23',
              allDay: false,
              startTime: '10:00',
              endTime: '11:00',
              endDate: null,
              skipDates: []
            }
          },
          {
            id: 'impossible-window',
            event: {
              id: 'impossible-window',
              title: 'Never Fires (Mon-Tue Window for Wed)',
              type: 'recurring',
              daysOfWeek: ['W'],
              startRecur: '2026-12-21',
              endRecur: '2026-12-22',
              allDay: false,
              startTime: '11:00',
              endTime: '12:00',
              endDate: null,
              skipDates: []
            }
          },
          {
            id: 'rrule-count-3',
            event: {
              id: 'rrule-count-3',
              title: 'Three Sessions Only',
              type: 'rrule',
              startDate: '2026-12-02',
              rrule: 'FREQ=WEEKLY;BYDAY=WE;COUNT=3',
              allDay: false,
              startTime: '12:00',
              endTime: '13:00',
              endDate: null,
              skipDates: []
            }
          },
          {
            id: 'rrule-until-utc-past',
            event: {
              id: 'rrule-until-utc-past',
              title: 'Ended By UTC UNTIL',
              type: 'rrule',
              startDate: '2026-12-02',
              rrule: 'RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261216T235959Z',
              allDay: false,
              startTime: '13:00',
              endTime: '14:00',
              endDate: null,
              skipDates: []
            }
          },
          {
            id: 'rrule-until-dateonly-timed',
            event: {
              id: 'rrule-until-dateonly-timed',
              title: 'Timed Date-Only UNTIL Inclusive',
              type: 'rrule',
              startDate: '2026-12-02',
              rrule: 'FREQ=WEEKLY;BYDAY=WE;UNTIL=20261223',
              timezone: 'America/New_York',
              allDay: false,
              startTime: '14:00',
              endTime: '15:00',
              endDate: null,
              skipDates: []
            }
          },
          {
            id: 'rrule-until-dateonly-allday',
            event: {
              id: 'rrule-until-dateonly-allday',
              title: 'All-Day Date-Only UNTIL Inclusive',
              type: 'rrule',
              startDate: '2026-12-02',
              rrule: 'FREQ=WEEKLY;BYDAY=WE;UNTIL=20261223',
              allDay: true,
              endDate: null,
              skipDates: []
            }
          }
        ]
      }
    ]);

    const bridge = new AgentCalendarBridge();

    const dec23 = bridge.getEvents('2026-12-23', '2026-12-23');
    expect(dec23.map(e => e.title)).toEqual([
      'All-Day Date-Only UNTIL Inclusive',
      'Ends Today Inclusive',
      'Timed Date-Only UNTIL Inclusive'
    ]);

    // On 2026-12-30 only "Starts Next Week" should fire
    const dec30 = bridge.getEvents('2026-12-30', '2026-12-30');
    expect(dec30.map(e => e.title)).toEqual(['Starts Next Week']);
  });

  it('handles timezone day shifts, DST transitions, fixed minute offsets, and timezone-invariant all-day events', () => {
    setDisplayTimezone('Europe/Moscow'); // UTC+3 (no DST)
    setCalendarEvents([
      {
        id: 'uni-cal',
        events: [
          {
            id: 'utc-tue-late-rec',
            event: {
              id: 'utc-tue-late-rec',
              title: 'Late UTC Tuesday Sync',
              type: 'recurring',
              daysOfWeek: ['T'],
              startRecur: '2026-12-01',
              timezone: 'UTC',
              allDay: false,
              startTime: '22:30',
              endTime: '23:30',
              endDate: null,
              skipDates: []
            }
          },
          {
            id: 'utc-single-late',
            event: {
              id: 'utc-single-late',
              title: 'Late UTC One-Off',
              type: 'single',
              date: '2026-12-22',
              timezone: 'UTC',
              allDay: false,
              startTime: '22:00',
              endTime: '23:00',
              endDate: null
            }
          },
          {
            id: 'allday-tz-rec',
            event: {
              id: 'allday-tz-rec',
              title: 'All-Day With Offset Metadata',
              type: 'recurring',
              daysOfWeek: ['W'],
              startRecur: '2026-12-01',
              timezone: 'UTC+05:45',
              allDay: true,
              endDate: null,
              skipDates: []
            }
          }
        ]
      }
    ]);

    const bridge = new AgentCalendarBridge();

    // In Europe/Moscow (+3), Tuesday 22:00/22:30 UTC shifts into Wednesday 2026-12-23 at 01:00/01:30
    expect(bridge.getEvents('2026-12-22', '2026-12-22')).toEqual([]);

    const dec23 = bridge.getEvents('2026-12-23', '2026-12-23');
    expect(
      dec23.map(e => ({
        title: e.title,
        date: e.date,
        startTime: e.startTime,
        endTime: e.endTime,
        allDay: e.allDay
      }))
    ).toEqual([
      {
        title: 'All-Day With Offset Metadata',
        date: '2026-12-23',
        startTime: undefined,
        endTime: undefined,
        allDay: true
      },
      {
        title: 'Late UTC One-Off',
        date: '2026-12-23',
        startTime: '01:00',
        endTime: '02:00',
        allDay: false
      },
      {
        title: 'Late UTC Tuesday Sync',
        date: '2026-12-23',
        startTime: '01:30',
        endTime: '02:30',
        allDay: false
      }
    ]);

    // DST transition test: America/New_York 10:00 weekly viewed in UTC across spring-forward (2026-03-08)
    // Plus fixed-offset minute timezone (UTC+05:45) viewed in UTC
    setDisplayTimezone('UTC');
    setCalendarEvents([
      {
        id: 'uni-cal',
        events: [
          {
            id: 'ny-dst-rrule',
            event: {
              id: 'ny-dst-rrule',
              title: 'NY Morning Call',
              type: 'rrule',
              startDate: '2026-03-04',
              rrule: 'RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=2',
              timezone: 'America/New_York',
              allDay: false,
              startTime: '10:00',
              endTime: '11:00',
              endDate: null,
              skipDates: []
            }
          },
          {
            id: 'fixed-offset-rrule',
            event: {
              id: 'fixed-offset-rrule',
              title: 'Kathmandu Sync',
              type: 'rrule',
              startDate: '2026-04-16',
              rrule: 'RRULE:FREQ=WEEKLY;COUNT=3',
              timezone: 'UTC+05:45',
              allDay: false,
              startTime: '14:30',
              endTime: '16:00',
              endDate: null,
              skipDates: ['2026-04-23']
            }
          }
        ]
      }
    ]);

    const dstEvents = bridge.getEvents('2026-03-01', '2026-03-15');
    expect(
      dstEvents.map(e => `${String(e.date)} ${String(e.startTime)}-${String(e.endTime)}`)
    ).toEqual([
      '2026-03-04 15:00-16:00', // EST (UTC-5)
      '2026-03-11 14:00-15:00' // EDT (UTC-4)
    ]);

    const fixedEvents = bridge.getEvents('2026-04-01', '2026-04-30');
    expect(
      fixedEvents.map(e => `${String(e.date)} ${String(e.startTime)}-${String(e.endTime)}`)
    ).toEqual(['2026-04-16 08:45-10:15', '2026-04-30 08:45-10:15']);
  });

  it('handles non-recurring single events, multi-day spans, overnight events, and exact midnight boundaries', () => {
    setDisplayTimezone('Europe/Moscow');
    setCalendarEvents([
      {
        id: 'personal-cal',
        events: [
          {
            id: 'single-in-range',
            event: {
              id: 'single-in-range',
              title: 'Dentist',
              type: 'single',
              date: '2026-12-23',
              allDay: false,
              startTime: '12:00',
              endTime: '13:00',
              endDate: null
            }
          },
          {
            id: 'single-out-of-range',
            event: {
              id: 'single-out-of-range',
              title: 'Yesterday Errand',
              type: 'single',
              date: '2026-12-22',
              allDay: false,
              startTime: '12:00',
              endTime: '13:00',
              endDate: null
            }
          },
          {
            id: 'multiday-allday',
            event: {
              id: 'multiday-allday',
              title: 'Winter Conference',
              type: 'single',
              date: '2026-12-22',
              endDate: '2026-12-24',
              allDay: true
            }
          },
          {
            id: 'overnight-shift',
            event: {
              id: 'overnight-shift',
              title: 'Night On-Call',
              type: 'single',
              date: '2026-12-22',
              endDate: null,
              allDay: false,
              startTime: '22:00',
              endTime: '02:00'
            }
          },
          {
            id: 'ends-at-midnight',
            event: {
              id: 'ends-at-midnight',
              title: 'Evening Movie Ending At Midnight',
              type: 'single',
              date: '2026-12-22',
              endDate: '2026-12-23',
              allDay: false,
              startTime: '22:00',
              endTime: '00:00'
            }
          },
          {
            id: 'multiday-recurring',
            event: {
              id: 'multiday-recurring',
              title: 'Two-Day Sprint',
              type: 'recurring',
              daysOfWeek: ['T'],
              startRecur: '2026-12-01',
              endDate: '2026-12-02',
              allDay: true,
              skipDates: []
            }
          }
        ]
      }
    ]);

    const bridge = new AgentCalendarBridge();
    const dec23 = bridge.getEvents('2026-12-23', '2026-12-23');

    expect(dec23.map(e => e.title)).toEqual([
      'Two-Day Sprint',
      'Winter Conference',
      'Night On-Call',
      'Dentist'
    ]);
    expect(dec23.find(e => e.title === 'Winter Conference')).toMatchObject({
      date: '2026-12-22',
      endDate: '2026-12-24',
      allDay: true
    });
    expect(dec23.find(e => e.title === 'Two-Day Sprint')).toMatchObject({
      date: '2026-12-22',
      endDate: '2026-12-23',
      allDay: true
    });
    expect(dec23.find(e => e.title === 'Night On-Call')).toMatchObject({
      date: '2026-12-22',
      endDate: '2026-12-23',
      startTime: '22:00',
      endTime: '02:00'
    });
    // Single-day event keeps compact shape without redundant endDate
    expect(dec23.find(e => e.title === 'Dentist')).not.toHaveProperty('endDate');
    expect(dec23.map(e => e.title)).not.toContain('Evening Movie Ending At Midnight');
    expect(dec23.map(e => e.title)).not.toContain('Yesterday Errand');
  });

  it('applies calendarId/category filters, handles invalid ranges/malformed rules, and integrates with AgentEngine get_events', async () => {
    const timetable = buildSyntheticTimetable();
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    setCalendarEvents([
      {
        id: 'uni-cal',
        events: [
          ...timetable,
          {
            id: 'broken-rrule',
            event: {
              id: 'broken-rrule',
              title: 'Corrupt Series',
              category: 'Study',
              type: 'rrule',
              startDate: '2026-12-01',
              rrule: 'NOT_A_VALID_RRULE',
              allDay: false,
              startTime: '09:00',
              endTime: '10:00',
              endDate: null,
              skipDates: []
            }
          }
        ]
      },
      {
        id: 'personal-cal',
        events: [
          {
            id: 'wed-gym',
            event: {
              id: 'wed-gym',
              title: 'Gym',
              category: 'Personal',
              type: 'recurring',
              daysOfWeek: ['W'],
              startRecur: '2026-09-01',
              allDay: false,
              startTime: '18:00',
              endTime: '19:30',
              endDate: null,
              skipDates: []
            }
          }
        ]
      }
    ]);

    const bridge = new AgentCalendarBridge();

    // Filter by calendarId and category
    expect(bridge.getEvents('2026-12-23', '2026-12-23', 'uni-cal')).toHaveLength(3);
    expect(bridge.getEvents('2026-12-23', '2026-12-23', undefined, 'Personal')).toHaveLength(1);
    expect(bridge.getEvents('2026-12-23', '2026-12-23')).toHaveLength(4);

    // Inverted / invalid date ranges return [] safely
    expect(bridge.getEvents('2026-12-25', '2026-12-23')).toEqual([]);
    expect(bridge.getEvents('not-a-date', '2026-12-23')).toEqual([]);

    // End-to-end verification through AgentEngine tool dispatch
    const session: AgentSession = {
      id: 'sess-rec',
      title: 'Recurrence test',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: [],
      proposals: []
    };
    const chatCompletion = jest
      .fn()
      .mockResolvedValueOnce({
        content: '',
        toolCalls: [
          {
            id: 'call_wed',
            type: 'function',
            function: {
              name: 'get_events',
              arguments: JSON.stringify({
                startDate: '2026-12-23',
                endDate: '2026-12-23',
                calendarId: 'uni-cal'
              })
            }
          }
        ],
        durationMs: 10
      })
      .mockResolvedValueOnce({
        content: 'You have 3 classes on Wednesday.',
        toolCalls: [],
        durationMs: 10
      });

    const mockClient: IAgentClient = { chatCompletion };
    const engine = new AgentEngine(
      mockClient,
      {
        getActiveSession: jest.fn().mockResolvedValue(session),
        saveSession: jest.fn().mockResolvedValue(undefined),
        saveHistory: jest.fn().mockResolvedValue(undefined)
      } as unknown as AgentStorage,
      {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn()
      } as unknown as AgentAuditLogger,
      bridge,
      {
        buildSystemPrompt: jest.fn().mockResolvedValue('System prompt')
      } as unknown as SpecLoader
    );
    await engine.init();
    await engine.prompt('What classes do I have on 2026-12-23?');

    const toolMessage = engine.getMessages().find(m => m.role === 'tool');
    expect(toolMessage).toBeDefined();
    const payload = JSON.parse(toolMessage?.content || '{}') as {
      count: number;
      events: Record<string, unknown>[];
    };
    expect(payload.count).toBe(3);
    expect(payload.events.map(e => e.title)).toEqual([
      'Machine Learning',
      'Computer Networks',
      'Distributed Systems'
    ]);
    expect(payload.events.every(e => e.date === '2026-12-23')).toBe(true);

    warnSpy.mockRestore();
  });

  it('guards recurring events against single-occurrence date moves and sets entire_series scope on updates and deletes', () => {
    setCalendarEvents([
      {
        id: 'uni-cal',
        events: [
          {
            id: 'rec-wed',
            event: {
              id: 'rec-wed',
              title: 'Machine Learning',
              type: 'recurring',
              daysOfWeek: ['W'],
              startRecur: '2026-09-01',
              allDay: false,
              startTime: '09:00',
              endTime: '10:30',
              endDate: null,
              skipDates: []
            }
          },
          {
            id: 'rrule-wed',
            event: {
              id: 'rrule-wed',
              title: 'Computer Networks',
              type: 'rrule',
              startDate: '2026-09-02',
              rrule: 'RRULE:FREQ=WEEKLY;BYDAY=WE',
              allDay: false,
              startTime: '11:00',
              endTime: '12:30',
              endDate: null,
              skipDates: []
            }
          },
          {
            id: 'single-wed',
            event: {
              id: 'single-wed',
              title: 'Guest Talk',
              type: 'single',
              date: '2026-12-23',
              allDay: false,
              startTime: '16:00',
              endTime: '17:00',
              endDate: null
            }
          }
        ]
      }
    ]);

    const bridge = new AgentCalendarBridge();

    // Attempting to move a single occurrence date on recurring/rrule must fail instead of silently dropping date
    expect(() =>
      bridge.stageUpdateEvent('rec-wed', { date: '2026-12-24', startTime: '14:00' })
    ).toThrow(/recurring event/i);
    expect(() => bridge.stageUpdateEvent('rrule-wed', { date: '2026-12-24' })).toThrow(
      /recurring event/i
    );
    expect(bridge.getPendingProposals()).toHaveLength(0);

    // Series-level updates and deletes tag recurrenceScope as entire_series for both recurring and rrule
    const recUpdate = bridge.stageUpdateEvent('rec-wed', { startTime: '10:00' });
    expect(recUpdate.recurrenceScope).toBe('entire_series');

    const rruleUpdate = bridge.stageUpdateEvent('rrule-wed', { title: 'Advanced Networks' });
    expect(rruleUpdate.recurrenceScope).toBe('entire_series');

    const recDelete = bridge.stageDeleteEvent('rec-wed', 'Series cancelled');
    expect(recDelete.recurrenceScope).toBe('entire_series');
    expect(recDelete.eventRecurring).toBe(true);

    const rruleDelete = bridge.stageDeleteEvent('rrule-wed');
    expect(rruleDelete.recurrenceScope).toBe('entire_series');
    expect(rruleDelete.eventRecurring).toBe(true);

    // Single events remain single-scoped and support date moves
    const singleUpdate = bridge.stageUpdateEvent('single-wed', { date: '2026-12-24' });
    expect(singleUpdate.recurrenceScope).toBe('single');
    expect(singleUpdate.changedFields.date).toEqual({ old: '2026-12-23', new: '2026-12-24' });

    const singleDelete = bridge.stageDeleteEvent('single-wed');
    expect(singleDelete.recurrenceScope).toBe('single');
    expect(singleDelete.eventRecurring).toBe(false);
  });
});
