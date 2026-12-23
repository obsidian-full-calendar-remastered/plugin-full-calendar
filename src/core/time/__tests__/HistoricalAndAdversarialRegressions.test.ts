/**
 * @jest-environment jsdom
 * @jest-environment-options {"customExportConditions":["node","node-addons"]}
 *
 * @file HistoricalAndAdversarialRegressions.test.ts
 * @brief End-to-end regression suite covering historical timezone/DST/recurrence issues
 *   and all 13 adversarial stress-test findings (A1-A13).
 */

import { Calendar } from '@fullcalendar/core';
import dayGrid from '@fullcalendar/daygrid';
import luxon from '@fullcalendar/luxon3';
import rrule from '@fullcalendar/rrule';
import { DateTime, Settings } from 'luxon';
import { TimeEngine } from '../../TimeEngine';
import { EventEnhancer } from '../../EventEnhancer';
import type EventCache from '../../EventCache';
import { PluginState } from '../../PluginState';
import { toEventInput } from '../../interop';
import { parseEvent } from '../../../types/schema';
import { DEFAULT_SETTINGS, FullCalendarSettings } from '../../../types/settings';
import { OFCEvent } from '../../../types';
import { getEventsFromICS } from '../../../providers/ics/ics';
import { eventToIcs } from '../../../providers/ics/formatter';
import { parseExdateLines } from '../../../providers/utils/exdate';
import { toGoogleRecurrence } from '../../../providers/google/parser/parser_gcal';
import {
  parseTaskRecurrence,
  extractDateAndTimeFromDtstart
} from '../../../providers/tasknotes/TaskNotesMapper';
import { getRruleInstances, getRecurringInstances } from '../../../chrono_analyser/data/utils';
import type { TimeRecord } from '../../../chrono_analyser/data/types';
import { AvailabilityService } from '../../../features/availability/AvailabilityService';
import { EventFilterSortEngine } from '../../EventFilterSortEngine';
import type { RRulePluginLike } from '../FullCalendarTimeBridge';
import { expandEventOccurrences, resolveSeriesAnchorDate } from '..';

function renderInFullCalendar(
  event: OFCEvent,
  displayTimezone: string,
  initialDate: string
): string[] {
  const settings: FullCalendarSettings = { ...DEFAULT_SETTINGS, displayTimezone };
  const input = toEventInput('evt-test', event, settings);
  if (!input) {
    throw new Error('Expected EventInput from toEventInput');
  }

  TimeEngine.patchRRuleTimezoneExpansion(rrule as unknown as RRulePluginLike, displayTimezone);
  const calendar = new Calendar(document.createElement('div'), {
    initialView: 'dayGridMonth',
    initialDate,
    timeZone: displayTimezone,
    plugins: [dayGrid, rrule, luxon],
    events: [input]
  });
  try {
    return calendar.getEvents().map(e => e.startStr);
  } finally {
    calendar.destroy();
  }
}

describe('Historical & Adversarial Regressions (A1-A13)', () => {
  const originalNow = Settings.now;

  afterEach(() => {
    Settings.now = originalNow;
  });

  it('A1: multi-value inline EXDATE:v1,v2 never crashes FullCalendar parseMarker', () => {
    const event = parseEvent({
      type: 'rrule',
      title: 'Multi EXDATE',
      allDay: true,
      startDate: '2026-04-16',
      rrule:
        'DTSTART;VALUE=DATE:20260416\nRRULE:FREQ=DAILY;COUNT=4\nEXDATE;VALUE=DATE:20260417,20260418',
      skipDates: []
    });
    expect(renderInFullCalendar(event, 'UTC', '2026-04-16')).toEqual(['2026-04-16', '2026-04-19']);
  });

  it('A2: all-day recurring event on midnight-DST spring-forward (America/Havana 2026-03-08) stays on Sunday', () => {
    const event = parseEvent({
      type: 'recurring',
      title: 'Havana Sunday',
      allDay: true,
      daysOfWeek: ['U'],
      startRecur: '2026-03-01',
      endRecur: '2026-03-15',
      skipDates: []
    });
    expect(renderInFullCalendar(event, 'America/Havana', '2026-03-08')).toEqual([
      '2026-03-01',
      '2026-03-08',
      '2026-03-15'
    ]);
  });

  it('A3: folded EXDATE;VALUE=DATE lines unfold before preprocessICSText', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:test',
      'BEGIN:VEVENT',
      'UID:folded-exdate',
      'DTSTAMP:20260401T000000Z',
      'SUMMARY:Folded All Day',
      'DTSTART;VALUE=DATE:20260416',
      'DTEND;VALUE=DATE:20260417',
      'RRULE:FREQ=DAILY;COUNT=4',
      'EXDATE;VALUE=DATE:20260417,',
      ' 20260418',
      'END:VEVENT',
      'END:VCALENDAR'
    ].join('\r\n');

    const [event] = getEventsFromICS(ics);
    expect(event).toBeDefined();
    expect(event.type).toBe('rrule');
    if (event.type === 'rrule') {
      expect(event.skipDates).toEqual(['2026-04-17', '2026-04-18']);
    }
  });

  it('A4: unquoted single- and multi-colon TZIDs parse cleanly in parseExdateLines and ICS', () => {
    expect(parseExdateLines(['EXDATE;TZID=UTC+05:45:20260423T143000'], 'UTC+5:45')).toEqual([
      '2026-04-23'
    ]);
    expect(
      parseExdateLines(['EXDATE;TZID=Custom:Org:UTC+05:45:20260423T143000'], 'UTC+5:45')
    ).toEqual(['2026-04-23']);
  });

  it('A5 & A6: EventEnhancer.enhance() hoists inline DTSTART/TZID/EXDATE in-memory and keeps exports clean', () => {
    const raw: OFCEvent = {
      type: 'rrule',
      title: 'Split Brain Event',
      allDay: false,
      startDate: '2026-04-16',
      startTime: '14:30',
      endTime: '15:30',
      endDate: null,
      rrule:
        'DTSTART;TZID=UTC+05:45:20260416T143000\nRRULE:FREQ=WEEKLY;COUNT=3\nEXDATE;TZID=UTC+05:45:20260423T143000',
      skipDates: []
    };
    const enhancer = new EventEnhancer(DEFAULT_SETTINGS);
    const enhanced = enhancer.enhance(raw);
    expect(enhanced.type).toBe('rrule');
    expect(enhanced.timezone).toBe('UTC+5:45');
    if (enhanced.type === 'rrule') {
      expect(enhanced.rrule).toBe('RRULE:FREQ=WEEKLY;COUNT=3');
      expect(enhanced.skipDates).toEqual(['2026-04-23']);
    }
    // Original raw input must NOT be mutated
    expect((raw as { timezone?: string }).timezone).toBeUndefined();
    expect(raw.rrule).toContain('DTSTART;TZID=');

    // Wire exports receive clean RRULE lines (no DTSTART: leakage into Google/ICS)
    expect(toGoogleRecurrence(enhanced)).toEqual(['RRULE:FREQ=WEEKLY;COUNT=3']);
    const ics = eventToIcs(enhanced);
    expect(ics).toContain('RRULE:FREQ=WEEKLY;COUNT=3');
    expect(ics).not.toContain('RRULE:FREQ=null');
  });

  it('A7: 02:00 UTC+5:45 endRecur before first occurrence produces 0 occurrences (never infinite)', () => {
    const event = parseEvent({
      type: 'recurring',
      title: 'Bounded Weekly',
      allDay: false,
      startRecur: '2026-04-16', // Thursday
      endRecur: '2026-04-18', // Saturday (before next Monday)
      daysOfWeek: ['M'],
      startTime: '02:00',
      endTime: '03:00',
      timezone: 'UTC+05:45',
      skipDates: []
    });
    expect(renderInFullCalendar(event, 'UTC', '2026-04-16')).toEqual([]);
  });

  it('A8: skipDates work with unpadded and 12-hour startTime on rrule events', () => {
    const event = parseEvent({
      type: 'rrule',
      title: 'Afternoon Sync',
      allDay: false,
      startDate: '2026-04-16',
      startTime: '2:30 PM',
      endTime: '3:30 PM',
      timezone: 'UTC',
      rrule: 'FREQ=DAILY;COUNT=3',
      skipDates: ['2026-04-17']
    });
    expect(renderInFullCalendar(event, 'UTC', '2026-04-16')).toEqual([
      '2026-04-16T14:30:00Z',
      '2026-04-18T14:30:00Z'
    ]);
  });

  it('A9: TimeEngine ticker does NOT clip final occurrence on positive-offset UNTIL=...Z', async () => {
    Settings.now = () => Date.parse('2026-04-15T00:00:00.000Z');
    const event: OFCEvent = {
      type: 'rrule',
      title: 'Auckland Daily',
      allDay: false,
      startDate: '2026-04-16',
      startTime: '14:30',
      endTime: '15:30',
      endDate: null,
      timezone: 'Pacific/Auckland',
      rrule: 'RRULE:FREQ=DAILY;UNTIL=20260418T115959Z',
      skipDates: []
    };
    const cache = {
      store: { getAllEvents: () => [{ id: 'auck-1', event, location: null }] },
      broadcastTimeTick: jest.fn()
    } as unknown as EventCache;
    const engine = new TimeEngine(cache);
    await (
      engine as unknown as { rebuildOccurrenceCache: () => Promise<void> }
    ).rebuildOccurrenceCache();

    expect(engine.getOccurrenceCache().map(o => o.start.toISODate())).toEqual([
      '2026-04-16',
      '2026-04-17',
      '2026-04-18'
    ]);
  });

  it('A10: ChronoAnalyser does not clip timed rrule events on the filter end day', () => {
    const event: OFCEvent = {
      type: 'rrule',
      title: 'Evening Study',
      allDay: false,
      startDate: '2026-04-16',
      startTime: '18:00',
      endTime: '19:00',
      endDate: null,
      timezone: 'UTC',
      rrule: 'RRULE:FREQ=DAILY',
      skipDates: []
    };
    const record: TimeRecord = {
      _id: 'r-1',
      path: 'test.md',
      hierarchy: '',
      project: '',
      subproject: '',
      subprojectFull: '',
      duration: 60,
      file: 'test.md',
      date: new Date('2026-04-16T00:00:00Z'),
      metadata: event
    };
    const instances = getRruleInstances(
      record,
      new Date('2026-04-16T00:00:00Z'),
      new Date('2026-04-18T00:00:00Z')
    );
    expect(instances.map(d => d.toISOString().slice(0, 10))).toEqual([
      '2026-04-16',
      '2026-04-17',
      '2026-04-18'
    ]);
  });

  it('A11: AvailabilityService expands recurring events into busy blocks and respects TimeEngine TZ resolution', async () => {
    const recurringEvent: OFCEvent = {
      type: 'recurring',
      title: 'Daily Standup',
      allDay: false,
      daysOfWeek: ['M', 'T', 'W', 'R', 'F'],
      startRecur: '2026-06-22',
      startTime: '10:00',
      endTime: '11:00',
      endDate: null,
      timezone: 'America/New_York',
      skipDates: []
    };
    const storedQueryable = EventFilterSortEngine.fromStoredEvent({
      id: 'rec-standup',
      calendarId: 'work',
      event: recurringEvent,
      location: null
    });

    PluginState.setSettings({
      ...DEFAULT_SETTINGS,
      displayTimezone: 'America/New_York'
    });
    PluginState.setInternalAPI({
      getEvents: () => [storedQueryable]
    } as unknown as ReturnType<typeof PluginState.getInternalAPI>);

    const result = await AvailabilityService.computeAvailability({
      startDate: '2026-06-22',
      endDate: '2026-06-22',
      startTime: '09:00',
      endTime: '17:00',
      excludeWeekends: true,
      calendarIds: [],
      anonymize: false
    });

    expect(result.slots).toHaveLength(3);
    expect(result.slots[0].status).toBe('free');
    expect(result.slots[1].status).toBe('busy');
    expect(result.slots[1].title).toBe('Daily Standup');
    expect(
      DateTime.fromISO(result.slots[1].start).setZone('America/New_York').toFormat('HH:mm')
    ).toBe('10:00');
    expect(
      DateTime.fromISO(result.slots[1].end).setZone('America/New_York').toFormat('HH:mm')
    ).toBe('11:00');
    expect(result.slots[2].status).toBe('free');
  });

  it('A12: TaskNotesMapper handles colon TZIDs and semicolon-joined DTSTART;...;RRULE:...', () => {
    const parsed = parseTaskRecurrence({
      title: 'Offset Task',
      path: 'task.md',
      recurrence: 'DTSTART;TZID=UTC+05:45:20260416T143000;RRULE:FREQ=WEEKLY;BYDAY=TH'
    } as unknown as Parameters<typeof parseTaskRecurrence>[0]);
    expect(parsed).toEqual({
      dtstart: 'DTSTART;TZID=UTC+05:45:20260416T143000',
      rrule: 'RRULE:FREQ=WEEKLY;BYDAY=TH'
    });
    expect(extractDateAndTimeFromDtstart(parsed?.dtstart)).toEqual({
      date: '2026-04-16',
      time: '14:30'
    });
  });

  it('A13: EventSchema accepts yearly month + repeatOn without dayOfMonth', () => {
    const thanksgiving = parseEvent({
      type: 'recurring',
      title: 'Thanksgiving',
      allDay: true,
      month: 11,
      repeatOn: { week: 4, weekday: 4 },
      startRecur: '2026-01-01',
      skipDates: []
    });
    expect(thanksgiving.type).toBe('recurring');

    const record: TimeRecord = {
      _id: 'tg-1',
      path: 'tg.md',
      hierarchy: '',
      project: '',
      subproject: '',
      subprojectFull: '',
      duration: 60,
      file: 'tg.md',
      date: new Date('2026-01-01T00:00:00Z'),
      metadata: thanksgiving
    };
    const dates = getRecurringInstances(
      record,
      new Date('2026-01-01T00:00:00Z'),
      new Date('2026-12-31T00:00:00Z')
    );
    expect(dates.map(d => d.toISOString().slice(0, 10))).toEqual(['2026-11-26']);
  });

  it('F1: timed rrule with DATE-only UNTIL includes occurrences on the UNTIL day', () => {
    const event: OFCEvent = {
      type: 'rrule',
      title: 'Date-Only UNTIL Timed',
      allDay: false,
      startDate: '2026-03-01',
      startTime: '09:00',
      endTime: '10:00',
      endDate: null,
      timezone: 'UTC',
      rrule: 'RRULE:FREQ=DAILY;UNTIL=20260303',
      skipDates: []
    };
    const occs = TimeEngine.expandEventOccurrences(
      event,
      DateTime.utc(2026, 3, 1, 0, 0),
      DateTime.utc(2026, 3, 10, 0, 0)
    );
    expect(occs.map(o => o.instanceDate)).toEqual(['2026-03-01', '2026-03-02', '2026-03-03']);
  });

  it('F2: extractTimingFromEventApi preserves floating wall-clock from startStr and non-zero seconds', () => {
    const { extractTimingFromEventApi } = jest.requireActual<
      typeof import('../FullCalendarTimeBridge')
    >('../FullCalendarTimeBridge');
    const timing = extractTimingFromEventApi(
      {
        allDay: false,
        start: new Date('2026-03-10T08:00:30.000Z'),
        end: new Date('2026-03-10T09:00:45.000Z'),
        startStr: '2026-03-10T09:00:30',
        endStr: '2026-03-10T10:00:45',
        extendedProps: { sourceTimezone: 'floating' }
      } as unknown as Parameters<typeof extractTimingFromEventApi>[0],
      { ...DEFAULT_SETTINGS, displayTimezone: 'Europe/Budapest' }
    );
    expect(timing).toEqual({
      sourceZone: 'floating',
      isFloating: true,
      startDate: '2026-03-10',
      endDate: '2026-03-10',
      startTime: '09:00:30',
      endTime: '10:00:45'
    });
  });

  it('F3: AvailabilityService places single floating event in displayTimezone', async () => {
    const floatingSingle: OFCEvent = {
      type: 'single',
      title: 'Floating Lunch',
      allDay: false,
      date: '2026-06-22',
      startTime: '12:00',
      endTime: '13:00',
      endDate: null,
      timezone: 'floating'
    };
    PluginState.setSettings({ ...DEFAULT_SETTINGS, displayTimezone: 'America/New_York' });
    const q = EventFilterSortEngine.fromStoredEvent({
      id: 'float-1',
      calendarId: 'personal',
      event: floatingSingle,
      location: null
    });
    PluginState.setInternalAPI({
      getEvents: () => [q]
    } as unknown as ReturnType<typeof PluginState.getInternalAPI>);

    const res = await AvailabilityService.computeAvailability({
      startDate: '2026-06-22',
      endDate: '2026-06-22',
      startTime: '09:00',
      endTime: '17:00',
      excludeWeekends: true,
      calendarIds: [],
      anonymize: false
    });
    const busy = res.slots.find(s => s.status === 'busy');
    expect(busy).toBeDefined();
    expect(DateTime.fromISO(busy!.start).setZone('America/New_York').toFormat('HH:mm')).toBe(
      '12:00'
    );
    expect(DateTime.fromISO(busy!.end).setZone('America/New_York').toFormat('HH:mm')).toBe('13:00');
  });

  it('F5: ICS preprocessICSText handles quoted colon TZID on date-only EXDATE', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:test',
      'BEGIN:VEVENT',
      'UID:quoted-colon-exdate',
      'DTSTAMP:20260401T000000Z',
      'SUMMARY:Quoted Colon EXDATE',
      'DTSTART;VALUE=DATE:20260301',
      'DTEND;VALUE=DATE:20260302',
      'RRULE:FREQ=DAILY;COUNT=4',
      'EXDATE;TZID=UTC+05:45:20260302,20260303',
      'END:VEVENT',
      'END:VCALENDAR'
    ].join('\r\n');
    const [event] = getEventsFromICS(ics);
    expect(event).toBeDefined();
    if (event.type === 'rrule') {
      expect(event.skipDates).toEqual(['2026-03-02', '2026-03-03']);
    }
  });

  it('F6: DTSTART;VALUE=DATE;TZID=America/Havana stays pinned to UTC midnight-DST date', () => {
    TimeEngine.patchRRuleTimezoneExpansion(rrule as unknown as RRulePluginLike, 'America/Havana');
    const calendar = new Calendar(document.createElement('div'), {
      initialView: 'dayGridMonth',
      initialDate: '2026-03-08',
      timeZone: 'America/Havana',
      plugins: [dayGrid, rrule, luxon],
      events: [
        {
          id: 'f6',
          title: 'Havana VALUE=DATE;TZID',
          rrule:
            'DTSTART;VALUE=DATE;TZID=America/Havana:20260301\nRRULE:FREQ=WEEKLY;BYDAY=SU;COUNT=3'
        }
      ]
    });
    try {
      expect(calendar.getEvents().map(e => e.startStr)).toEqual([
        '2026-03-01',
        '2026-03-08',
        '2026-03-15'
      ]);
    } finally {
      calendar.destroy();
    }
  });

  it('G1: open-ended recurring (no startRecur) anchors identically in grid and kernel (#472)', () => {
    // Mid-year "now": the kernel previously anchored at today, hiding Jan-Jun occurrences the grid shows.
    Settings.now = () => Date.UTC(2026, 5, 15, 12, 0, 0);
    const event = parseEvent({
      type: 'recurring',
      title: 'Open-Ended Wednesday',
      allDay: false,
      daysOfWeek: ['W'],
      startTime: '19:00',
      endTime: '20:00',
      timezone: 'Europe/Berlin',
      skipDates: []
    }) as Extract<OFCEvent, { type: 'recurring' }>;
    expect(resolveSeriesAnchorDate(event, 'Europe/Berlin')).toBe('2026-01-01');

    const zone = 'Europe/Berlin';
    const gridJan = renderInFullCalendar(event, zone, '2026-01-15')
      .map(s => s.slice(0, 10))
      .filter(d => d.startsWith('2026-01'));
    const kernelJan = expandEventOccurrences(
      event,
      DateTime.fromISO('2026-01-01', { zone }),
      DateTime.fromISO('2026-02-01', { zone }),
      { displayTimezone: zone, halfOpen: true }
    ).map(o => o.start.setZone(zone).toISODate());

    expect(gridJan).toEqual(['2026-01-07', '2026-01-14', '2026-01-21', '2026-01-28']);
    expect(kernelJan).toEqual(gridJan);
    // Prior years are outside the bounded lattice for both consumers.
    expect(
      expandEventOccurrences(
        event,
        DateTime.fromISO('2025-12-01', { zone }),
        DateTime.fromISO('2026-01-01', { zone }),
        { displayTimezone: zone }
      )
    ).toEqual([]);
  });

  it('G2: halfOpen excludes occurrences touching only the window boundary', () => {
    const event: OFCEvent = {
      type: 'single',
      title: 'Overnight',
      allDay: false,
      date: '2026-03-09',
      startTime: '22:00',
      endTime: '00:00',
      endDate: null,
      timezone: 'UTC'
    };
    const ws = DateTime.utc(2026, 3, 10);
    const we = DateTime.utc(2026, 3, 11);
    const opts = { displayTimezone: 'UTC' };
    expect(expandEventOccurrences(event, ws, we, opts)).toHaveLength(1);
    expect(expandEventOccurrences(event, ws, we, { ...opts, halfOpen: true })).toHaveLength(0);
    expect(
      expandEventOccurrences(event, DateTime.utc(2026, 3, 9), ws, { ...opts, halfOpen: true })
    ).toHaveLength(1);
  });
});
