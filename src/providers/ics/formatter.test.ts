import { Settings } from 'luxon';
import { eventToIcs, createOverrideVEvent, eventsToIcs } from './formatter';
import { getEventsFromICS } from './ics';
import { OFCEvent } from '../../types';

describe('ICS Formatter timezone serialization', () => {
  it('serializes an event location', () => {
    const event = {
      type: 'single',
      title: 'Located Event',
      location: 'Conference Room B',
      date: '2026-05-20',
      allDay: true,
      endDate: null
    } as OFCEvent;

    expect(eventToIcs(event)).toContain('LOCATION:Conference Room B');
  });

  it('should serialize a timed event with an explicit local timezone and TZID parameter', () => {
    const event = {
      type: 'single',
      title: 'Timezone Event',
      date: '2026-05-20',
      startTime: '10:00',
      endTime: '11:00',
      allDay: false,
      timezone: 'Europe/Amsterdam',
      endDate: null
    } as OFCEvent;

    const ics = eventToIcs(event);
    expect(ics).toContain('DTSTART;TZID=Europe/Amsterdam:20260520T100000');
    expect(ics).toContain('DTEND;TZID=Europe/Amsterdam:20260520T110000');
    // Ensure it does not have the UTC Z suffix or get treated as floating
    expect(ics).not.toContain('DTSTART:20260520T100000Z');
    expect(ics).not.toContain('DTSTART:20260520T100000\r\n');
  });

  it('should serialize a timed event with UTC timezone using Z suffix and no TZID', () => {
    const event = {
      type: 'single',
      title: 'UTC Event',
      date: '2026-05-20',
      startTime: '10:00',
      endTime: '11:00',
      allDay: false,
      timezone: 'UTC',
      endDate: null
    } as OFCEvent;

    const ics = eventToIcs(event);
    expect(ics).toContain('DTSTART:20260520T100000Z');
    expect(ics).toContain('DTEND:20260520T110000Z');
    expect(ics).not.toContain('TZID=UTC');
  });

  it('should serialize a timed event with a floating timezone (no timezone specified) without Z or TZID', () => {
    const event = {
      type: 'single',
      title: 'Floating Event',
      date: '2026-05-20',
      startTime: '10:00',
      endTime: '11:00',
      allDay: false,
      endDate: null
    } as OFCEvent;

    const ics = eventToIcs(event);
    expect(ics).toContain('DTSTART:20260520T100000\r\n');
    expect(ics).toContain('DTEND:20260520T110000\r\n');
    expect(ics).not.toContain('DTSTART:20260520T100000Z');
    expect(ics).not.toContain('DTEND:20260520T110000Z');
    expect(ics).not.toContain('TZID');
  });

  it('should serialize an all-day event as a plain date without TZID or Z', () => {
    const event = {
      type: 'single',
      title: 'All Day Event',
      date: '2026-05-20',
      allDay: true,
      endDate: null
    } as OFCEvent;

    const ics = eventToIcs(event);
    expect(ics).toContain('DTSTART;VALUE=DATE:20260520\r\n');
    expect(ics).toContain('DTEND;VALUE=DATE:20260521\r\n');
    expect(ics).not.toContain('TZID');
    expect(ics).not.toContain('T000000');
  });

  it('should serialize recurring events and include TZID on EXDATE properties', () => {
    const event = {
      type: 'recurring',
      title: 'Recurring Event with Exceptions',
      startRecur: '2026-05-20',
      startTime: '10:00',
      endTime: '11:00',
      allDay: false,
      timezone: 'Europe/Amsterdam',
      skipDates: ['2026-05-27']
    } as OFCEvent;

    const ics = eventToIcs(event);
    expect(ics).toContain('DTSTART;TZID=Europe/Amsterdam:20260520T100000');
    expect(ics).toContain('EXDATE;TZID=Europe/Amsterdam:20260527T100000');
  });

  it('embeds exactly one VTIMEZONE per TZID before the VEVENT (RFC 5545 §3.6.5, #463)', () => {
    const event = {
      type: 'single',
      title: 'Synology Event',
      date: '2026-12-13',
      startTime: '18:30',
      endTime: '20:00',
      allDay: false,
      timezone: 'Europe/Vienna',
      endDate: null
    } as OFCEvent;

    const ics = eventToIcs(event);
    expect((ics.match(/BEGIN:VTIMEZONE/g) || []).length).toBe(1);
    expect(ics).toMatch(/BEGIN:VTIMEZONE\r\nTZID:Europe\/Vienna\r\n/);
    expect(ics.indexOf('BEGIN:VTIMEZONE')).toBeLessThan(ics.indexOf('BEGIN:VEVENT'));
    // Round-trips through FCR's own parser unchanged.
    const [parsed] = getEventsFromICS(ics);
    expect(parsed).toMatchObject({
      startTime: '18:30',
      endTime: '20:00',
      timezone: 'Europe/Vienna'
    });
  });

  it('emits no VTIMEZONE for UTC, floating, or all-day events', () => {
    const base = { type: 'single', title: 'X', date: '2026-05-20', endDate: null };
    for (const event of [
      { ...base, allDay: false, startTime: '10:00', endTime: '11:00', timezone: 'UTC' },
      { ...base, allDay: false, startTime: '10:00', endTime: '11:00' },
      { ...base, allDay: true }
    ] as OFCEvent[]) {
      expect(eventToIcs(event)).not.toContain('VTIMEZONE');
    }
  });

  it('emits one VTIMEZONE per distinct zone in a multi-event export', () => {
    const timed = (title: string, timezone: string) =>
      ({
        type: 'single',
        title,
        date: '2026-05-20',
        startTime: '10:00',
        endTime: '11:00',
        allDay: false,
        timezone,
        endDate: null
      }) as OFCEvent;
    const ics = eventsToIcs([
      timed('A', 'Europe/Vienna'),
      timed('B', 'Europe/Vienna'),
      timed('C', 'America/New_York')
    ]);
    expect((ics.match(/BEGIN:VTIMEZONE/g) || []).length).toBe(2);
  });

  it('should serialize overrides with the correct RECURRENCE-ID TZID parameter', () => {
    const event = {
      type: 'single',
      title: 'Overridden Instance',
      date: '2026-05-20',
      startTime: '10:00',
      endTime: '11:00',
      allDay: false,
      timezone: 'Europe/Amsterdam',
      endDate: null
    } as OFCEvent;

    const overrideComponent = createOverrideVEvent(event, '2026-05-20T10:00:00');
    const ics = (overrideComponent as unknown as { toString(): string }).toString();

    expect(ics).toContain('RECURRENCE-ID;TZID=Europe/Amsterdam:20260520T100000');
  });

  it('should serialize overrides of all-day events with plain date RECURRENCE-ID without TZID', () => {
    const event = {
      type: 'single',
      title: 'Overridden All-Day Instance',
      date: '2026-05-20',
      allDay: true,
      endDate: null
    } as OFCEvent;

    const overrideComponent = createOverrideVEvent(event, '2026-05-20');
    const ics = (overrideComponent as unknown as { toString(): string }).toString();

    expect(ics).toContain('RECURRENCE-ID;VALUE=DATE:20260520\r\n');
    expect(ics).not.toContain('TZID');
  });
  it('should serialize a completed task as VEVENT', () => {
    const task = {
      type: 'single',
      title: 'Completed Task',
      date: '2026-05-20',
      startTime: '10:00',
      endTime: '11:00',
      allDay: false,
      timezone: 'Europe/Amsterdam',
      completed: '2026-05-20T10:30:00Z',
      endDate: null
    } as OFCEvent;

    const ics = eventToIcs(task);
    expect(ics).toContain('BEGIN:VEVENT');
    expect(ics).toContain('SUMMARY:Completed Task');
    expect(ics).toContain('DTSTART;TZID=Europe/Amsterdam:20260520T100000');
    expect(ics).toContain('DTEND;TZID=Europe/Amsterdam:20260520T110000');
    expect(ics).toContain('END:VEVENT');
  });

  it('should serialize a pending/actionable task as VEVENT', () => {
    const task = {
      type: 'single',
      title: 'Pending Task',
      date: '2026-05-20',
      allDay: true,
      completed: false,
      endDate: null
    } as OFCEvent;

    const ics = eventToIcs(task);
    expect(ics).toContain('BEGIN:VEVENT');
    expect(ics).toContain('SUMMARY:Pending Task');
    expect(ics).toContain('DTSTART;VALUE=DATE:20260520');
    expect(ics).toContain('DTEND;VALUE=DATE:20260521');
    expect(ics).toContain('END:VEVENT');
  });

  it('should serialize a timed task with a floating timezone as VEVENT without TZID or Z', () => {
    const task = {
      type: 'single',
      title: 'Floating Task',
      date: '2026-05-20',
      startTime: '10:00',
      endTime: '11:00',
      allDay: false,
      completed: false,
      endDate: null
    } as OFCEvent;

    const ics = eventToIcs(task);
    expect(ics).toContain('BEGIN:VEVENT');
    expect(ics).toContain('SUMMARY:Floating Task');
    expect(ics).toContain('DTSTART:20260520T100000\r\n');
    expect(ics).toContain('DTEND:20260520T110000\r\n');
    expect(ics).not.toContain('TZID');
    expect(ics).toContain('END:VEVENT');
  });

  it('should serialize task overrides as VEVENT with the correct RECURRENCE-ID TZID parameter', () => {
    const task = {
      type: 'single',
      title: 'Overridden Task Instance',
      date: '2026-05-20',
      startTime: '10:00',
      endTime: '11:00',
      allDay: false,
      timezone: 'Europe/Amsterdam',
      completed: false,
      endDate: null
    } as OFCEvent;

    const overrideComponent = createOverrideVEvent(task, '2026-05-20T10:00:00');
    const ics = (overrideComponent as unknown as { toString(): string }).toString();

    expect(ics).toContain('BEGIN:VEVENT');
    expect(ics).toContain('RECURRENCE-ID;TZID=Europe/Amsterdam:20260520T100000');
    expect(ics).toContain('END:VEVENT');
  });

  it('should deduplicate category and subcategory prefixes in getLiteralFullTitle', () => {
    const event = {
      type: 'single',
      title: 'Work - Project - Clean Title',
      category: 'Work',
      subCategory: 'Project',
      date: '2026-05-20',
      allDay: true,
      endDate: null
    } as OFCEvent;

    const ics = eventToIcs(event);
    expect(ics).toContain('SUMMARY:Work - Project - Clean Title');
    expect(ics).not.toContain('Work - Project - Work - Project - Clean Title');
  });
  it('should serialize provider alarms as VALARM components', () => {
    const event = {
      type: 'single',
      title: 'Alarmed Event',
      date: '2026-05-20',
      startTime: '10:00',
      endTime: '11:00',
      allDay: false,
      endDate: null,
      alarms: [{ minutesBefore: 15, action: 'DISPLAY' }]
    } as OFCEvent;

    const ics = eventToIcs(event);
    expect(ics).toContain('BEGIN:VALARM');
    expect(ics).toContain('ACTION:DISPLAY');
    expect(ics).toContain('TRIGGER:-PT15M');
    expect(ics).toContain('DESCRIPTION:Alarmed Event');
    expect(ics).toContain('END:VALARM');
  });

  it('should serialize provider alarms with > 10080 minutes (e.g. 2 weeks: 20160m)', () => {
    const event = {
      type: 'single',
      title: 'Long Lead Reminder Event',
      date: '2026-05-20',
      startTime: '10:00',
      endTime: '11:00',
      allDay: false,
      endDate: null,
      alarms: [{ minutesBefore: 20160, action: 'DISPLAY' }]
    } as OFCEvent;

    const ics = eventToIcs(event);
    expect(ics).toContain('BEGIN:VALARM');
    expect(ics).toContain('ACTION:DISPLAY');
    expect(ics).toContain('TRIGGER:-PT20160M');
    expect(ics).toContain('DESCRIPTION:Long Lead Reminder Event');
    expect(ics).toContain('END:VALARM');
  });

  it('should serialize the display mode as an X-OFC-DISPLAY property', () => {
    const event = {
      type: 'single',
      title: 'Background Event',
      date: '2026-05-20',
      startTime: '10:00',
      endTime: '11:00',
      allDay: false,
      endDate: null,
      display: 'background'
    } as OFCEvent;

    expect(eventToIcs(event)).toContain('X-OFC-DISPLAY:background');
  });

  it('should omit X-OFC-DISPLAY when the event has no display mode', () => {
    const event = {
      type: 'single',
      title: 'Ordinary Event',
      date: '2026-05-20',
      startTime: '10:00',
      endTime: '11:00',
      allDay: false,
      endDate: null
    } as OFCEvent;

    expect(eventToIcs(event)).not.toContain('X-OFC-DISPLAY');
  });

  it('should preserve the display mode across a serialize/parse round-trip', () => {
    const event = {
      type: 'single',
      title: 'Background Event',
      uid: 'roundtrip-display',
      date: '2026-05-20',
      startTime: '10:00',
      endTime: '11:00',
      allDay: false,
      endDate: null,
      display: 'background'
    } as OFCEvent;

    const parsed = getEventsFromICS(eventToIcs(event));
    expect(parsed).toHaveLength(1);
    expect(parsed[0].display).toBe('background');
  });

  describe('eventsToIcs', () => {
    it('should serialize multiple events and tasks into a single VCALENDAR component', () => {
      const event1 = {
        type: 'single',
        title: 'First Event',
        date: '2026-05-20',
        startTime: '10:00',
        endTime: '11:00',
        allDay: false,
        endDate: null
      } as OFCEvent;

      const event2 = {
        type: 'single',
        title: 'Second Task',
        date: '2026-05-21',
        startTime: '12:00',
        endTime: '13:00',
        allDay: false,
        endDate: null,
        completed: false
      } as OFCEvent;

      const ics = eventsToIcs([event1, event2]);

      expect(ics).toContain('BEGIN:VCALENDAR');
      expect(ics).toContain('BEGIN:VEVENT');
      expect(ics).toContain('SUMMARY:First Event');
      expect(ics).toContain('END:VEVENT');
      expect(ics).toContain('SUMMARY:Second Task');
      expect(ics).toContain('END:VCALENDAR');

      // Check that VCALENDAR occurs exactly once at the outer layer
      expect(ics.match(/BEGIN:VCALENDAR/g)?.length).toBe(1);
      expect(ics.match(/END:VCALENDAR/g)?.length).toBe(1);
    });

    it('should format DTSTAMP in UTC time format (ending with Z)', () => {
      const event = {
        type: 'single',
        title: 'DTSTAMP Test Event',
        date: '2026-05-20',
        allDay: true,
        endDate: null
      } as OFCEvent;

      const ics = eventToIcs(event);
      expect(ics).toMatch(/DTSTAMP:\d{8}T\d{6}Z/);
    });

    it('should reconcile UIDs and serialize overrides with correct RECURRENCE-ID', () => {
      const master = {
        type: 'recurring',
        title: 'Recurring Master',
        id: 'my-event.md',
        startRecur: '2026-05-20',
        startTime: '10:00',
        endTime: '11:00',
        allDay: false,
        timezone: 'Europe/Amsterdam'
      } as OFCEvent;

      const override = {
        type: 'single',
        title: 'Override Instance',
        recurringEventId: 'my-event.md',
        recurrenceId: '2026-05-27T10:00:00',
        date: '2026-05-27',
        startTime: '12:00',
        endTime: '13:00',
        allDay: false,
        timezone: 'Europe/Amsterdam',
        endDate: null
      } as OFCEvent;

      const ics = eventsToIcs([master, override]);

      // Verify both events are present
      expect(ics).toContain('SUMMARY:Recurring Master');
      expect(ics).toContain('SUMMARY:Override Instance');

      // Verify recurrence-id is correctly formatted
      expect(ics).toContain('RECURRENCE-ID;TZID=Europe/Amsterdam:20260527T100000');

      // Find the UIDs of both events and verify they are identical
      const uidMatches = ics.match(/UID:[^\r\n]+/g);
      expect(uidMatches?.length).toBe(2);
      expect(uidMatches![0]).toBe(uidMatches![1]);
    });

    it('round-trips single-day and multi-day all-day recurring VEVENTs without growing endDate', () => {
      const singleDayRecurring: OFCEvent = {
        type: 'rrule',
        uid: 'rec-allday-1d',
        title: 'Weekly Review',
        startDate: '2026-06-01',
        endDate: null,
        allDay: true,
        rrule: 'RRULE:FREQ=WEEKLY;BYDAY=MO',
        skipDates: []
      };

      const ics1 = eventToIcs(singleDayRecurring);
      expect(ics1).toContain('DTSTART;VALUE=DATE:20260601');
      expect(ics1).toContain('DTEND;VALUE=DATE:20260602');
      const parsed1 = getEventsFromICS(ics1);
      expect(parsed1).toHaveLength(1);
      expect(parsed1[0].type).toBe('rrule');
      expect(parsed1[0].endDate).toBeNull();

      // Second round-trip must stay 1 day (never drift to 20260603)
      const ics1Again = eventToIcs(parsed1[0]);
      expect(ics1Again).toContain('DTEND;VALUE=DATE:20260602');

      const multiDayRecurring: OFCEvent = {
        type: 'rrule',
        uid: 'rec-allday-2d',
        title: 'Two-Day Sprint',
        startDate: '2026-06-01',
        endDate: '2026-06-02',
        allDay: true,
        rrule: 'RRULE:FREQ=WEEKLY;BYDAY=MO',
        skipDates: []
      };

      const ics2 = eventToIcs(multiDayRecurring);
      expect(ics2).toContain('DTSTART;VALUE=DATE:20260601');
      expect(ics2).toContain('DTEND;VALUE=DATE:20260603');
      const parsed2 = getEventsFromICS(ics2);
      expect(parsed2).toHaveLength(1);
      expect(parsed2[0].endDate).toBe('2026-06-02');
    });

    it('defaults omitted endTime on timed VEVENTs to +1 hour instead of 00:00', () => {
      const event: OFCEvent = {
        type: 'single',
        uid: 'timed-no-end',
        title: 'Quick Sync',
        date: '2026-06-10',
        endDate: null,
        allDay: false,
        startTime: '14:00',
        endTime: null,
        timezone: 'UTC'
      };

      const ics = eventToIcs(event);
      expect(ics).toContain('DTSTART:20260610T140000Z');
      expect(ics).toContain('DTEND:20260610T150000Z');

      // Multi-day timed event with omitted endTime preserves multi-day span
      const multiDayNoEnd: OFCEvent = {
        type: 'single',
        uid: 'timed-multiday-no-end',
        title: 'Multi-day Conf',
        date: '2026-06-10',
        endDate: '2026-06-12',
        allDay: false,
        startTime: '9:00',
        endTime: null,
        timezone: 'UTC'
      };
      const multiIcs = eventToIcs(multiDayNoEnd);
      expect(multiIcs).toContain('DTSTART:20260610T090000Z');
      expect(multiIcs).toContain('DTEND:20260612T090000Z');

      // RFC 5545 §3.3.10: all-day rrule normalizes UNTIL to DATE format
      const allDayRrule: OFCEvent = {
        type: 'rrule',
        uid: 'rrule-until-norm',
        title: 'All-day Series',
        startDate: '2026-06-01',
        endDate: null,
        allDay: true,
        rrule: 'RRULE:FREQ=WEEKLY;UNTIL=20261231T235959Z',
        skipDates: []
      };
      expect(eventToIcs(allDayRrule)).toContain('RRULE:FREQ=WEEKLY;UNTIL=20261231');
    });
  });

  describe('RECURRENCE-ID & timezone normalization under non-UTC host (#463)', () => {
    const prevZone = Settings.defaultZone;

    beforeEach(() => {
      Settings.defaultZone = 'America/Los_Angeles';
    });

    afterEach(() => {
      Settings.defaultZone = prevZone;
    });

    it('preserves master timezone on RECURRENCE-ID for all-day and re-zoned overrides', () => {
      const allDayOverride: OFCEvent = {
        type: 'single',
        uid: 'series-1',
        title: 'All-day Override',
        date: '2026-05-27',
        endDate: null,
        allDay: true,
        recurrenceId: '2026-05-27T10:00:00'
      };
      const allDayIcs = createOverrideVEvent(
        allDayOverride,
        '2026-05-27T10:00:00',
        'Europe/Berlin'
      ).toString();
      expect(allDayIcs).toContain('DTSTART;VALUE=DATE:20260527');
      expect(allDayIcs).toContain('RECURRENCE-ID;TZID=Europe/Berlin:20260527T100000');

      const rezonedOverride: OFCEvent = {
        type: 'single',
        uid: 'series-1',
        title: 'Re-zoned Override',
        date: '2026-05-27',
        endDate: null,
        allDay: false,
        startTime: '09:00',
        endTime: '10:00',
        timezone: 'America/New_York',
        recurrenceId: '2026-05-27T10:00:00'
      };
      const rezonedIcs = createOverrideVEvent(
        rezonedOverride,
        '2026-05-27T10:00:00',
        'Europe/Berlin'
      ).toString();
      expect(rezonedIcs).toContain('DTSTART;TZID=America/New_York:20260527T090000');
      expect(rezonedIcs).toContain('RECURRENCE-ID;TZID=Europe/Berlin:20260527T100000');

      const floatingMasterIcs = createOverrideVEvent(
        rezonedOverride,
        '2026-05-27T10:00:00',
        null
      ).toString();
      expect(floatingMasterIcs).toContain('RECURRENCE-ID:20260527T100000');
      expect(floatingMasterIcs).not.toContain('RECURRENCE-ID;TZID=');
    });

    it('normalizes Windows timezone in RRULE UNTIL and embeds matching VTIMEZONE', () => {
      const event: OFCEvent = {
        type: 'rrule',
        uid: 'win-rrule',
        title: 'Windows Weekly',
        startDate: '2026-06-01',
        endDate: null,
        allDay: false,
        startTime: '10:00',
        endTime: '11:00',
        timezone: 'W. Europe Standard Time',
        rrule: 'RRULE:FREQ=WEEKLY;UNTIL=20260701T100000',
        skipDates: []
      };
      const ics = eventToIcs(event);
      expect(ics).toContain('BEGIN:VTIMEZONE');
      expect(ics).toContain('TZID:Europe/Berlin');
      expect(ics).toContain('RRULE:FREQ=WEEKLY;UNTIL=20260701T080000Z');
    });

    it('falls back to UTC for unknown event.timezone without emitting invalid TZID', () => {
      const event: OFCEvent = {
        type: 'single',
        uid: 'unknown-tz',
        title: 'Unknown TZ',
        date: '2026-06-10',
        endDate: null,
        allDay: false,
        startTime: '14:00',
        endTime: '15:00',
        timezone: 'Not/AZone'
      };
      const ics = eventToIcs(event);
      expect(ics).not.toContain('TZID=Not/AZone');
      expect(ics).toContain('DTSTART:20260610T140000Z');
      expect(ics).toContain('DTEND:20260610T150000Z');
    });
  });
});
