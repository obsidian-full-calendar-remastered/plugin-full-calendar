import ical from 'ical.js';
import { DateTime, Settings } from 'luxon';
import { parseTimezoneAwareString } from '../../features/timezone/Timezone';
import {
  addICalRecurrenceRule,
  createDateTimeProperty,
  createVCalendar,
  extractICalPropertyTimezone,
  getTzidParameter,
  icalUtcNow,
  luxonZoneFor,
  parseVCalendar,
  readICalRecurrenceId,
  resolveICalZone,
  serializeICalendar
} from './icalendar';

describe('icalendar write/read toolkit (#463)', () => {
  const originalDefaultZone = Settings.defaultZone;

  beforeEach(() => {
    Settings.defaultZone = 'America/Los_Angeles';
  });

  afterEach(() => {
    Settings.defaultZone = originalDefaultZone;
  });

  it('resolveICalZone and luxonZoneFor never leak host OS local timezone', () => {
    expect(resolveICalZone(undefined)).toEqual({ kind: 'floating' });
    expect(resolveICalZone('"floating"')).toEqual({ kind: 'floating' });
    expect(resolveICalZone('""')).toEqual({ kind: 'floating' });
    expect(resolveICalZone('local')).toEqual({ kind: 'floating' });
    expect(resolveICalZone('Z')).toEqual({ kind: 'utc' });
    expect(resolveICalZone('UTC+0')).toEqual({ kind: 'utc' });
    expect(resolveICalZone('W. Europe Standard Time')).toEqual({
      kind: 'zoned',
      tzid: 'Europe/Berlin'
    });
    expect(resolveICalZone('Not/AZone')).toEqual({ kind: 'unresolved', raw: 'Not/AZone' });

    expect(luxonZoneFor(undefined)).toBe('utc');
    expect(luxonZoneFor('Not/AZone')).toBe('utc');
    expect(luxonZoneFor('W. Europe Standard Time')).toBe('Europe/Berlin');
  });

  it('createDateTimeProperty refuses invalid instants and handles all-day, UTC, zoned, and unresolved deterministically', () => {
    expect(() =>
      createDateTimeProperty('dtstart', DateTime.invalid('bad'), false, 'Europe/Vienna')
    ).toThrow(/refusing to write invalid DTSTART/);

    const allDay = createDateTimeProperty('dtstart', DateTime.utc(2026, 12, 13), true);
    expect(allDay.toICALString()).toBe('DTSTART;VALUE=DATE:20261213');

    const utcProp = createDateTimeProperty(
      'dtstart',
      DateTime.fromISO('2026-12-13T18:30:00+01:00', { setZone: true }),
      false,
      'UTC'
    );
    expect(utcProp.toICALString()).toBe('DTSTART:20261213T173000Z');
    expect(getTzidParameter(utcProp)).toBeUndefined();

    // Zoned property uses lowercase jCal 'tzid' + Time#timezone, so immediate in-memory hydration works.
    const zonedProp = createDateTimeProperty(
      'due',
      DateTime.fromISO('2026-12-13T17:30:00Z', { setZone: true }),
      false,
      'W. Europe Standard Time'
    );
    expect(zonedProp.getParameter('tzid')).toBe('Europe/Berlin');
    expect(zonedProp.toICALString()).toBe('DUE;TZID=Europe/Berlin:20261213T183000');
    const inMemVal = zonedProp.getFirstValue<ical.Time>();
    expect(inMemVal.timezone).toBe('Europe/Berlin');
    expect(parseTimezoneAwareString(inMemVal).toISO()).toContain('2026-12-13T18:30:00.000+01:00');

    // Unresolved zone warns and writes deterministic UTC without host OS shift.
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const wall = DateTime.fromISO('2026-12-13T18:30:00', { zone: luxonZoneFor('Not/AZone') });
    const unresolvedProp = createDateTimeProperty('dtstart', wall, false, 'Not/AZone');
    expect(unresolvedProp.toICALString()).toBe('DTSTART:20261213T183000Z');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('icalUtcNow emits a UTC Z timestamp and addICalRecurrenceRule normalizes UNTIL and falls back safely', () => {
    const now = icalUtcNow();
    expect(now.zone).toBe(ical.Timezone.utcTimezone);
    expect(now.toString()).toMatch(/Z$/);

    const vevent = new ical.Component('vevent');
    addICalRecurrenceRule(vevent, 'RRULE:FREQ=DAILY;UNTIL=20261231', false, 'Europe/Vienna');
    expect(vevent.getFirstProperty('rrule').toICALString()).toContain('UNTIL=20261231T225959Z');

    const fallbackComp = new ical.Component('vevent');
    addICalRecurrenceRule(fallbackComp, 'RRULE:FREQ=CUSTOM_EXOTIC', true, null);
    expect(fallbackComp.getFirstProperty('rrule').toICALString()).toBe('RRULE:FREQ=CUSTOM_EXOTIC');
  });

  it('extractICalPropertyTimezone & readICalRecurrenceId normalize Windows TZIDs and preserve floating/VTIMEZONE offsets', () => {
    const vcal = parseVCalendar(
      [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VTIMEZONE',
        'TZID:Customized Time Zone',
        'BEGIN:STANDARD',
        'DTSTART:16010101T000000',
        'TZOFFSETFROM:+0200',
        'TZOFFSETTO:+0200',
        'END:STANDARD',
        'END:VTIMEZONE',
        'BEGIN:VEVENT',
        'UID:win',
        'DTSTART;TZID=W. Europe Standard Time:20260520T100000',
        'RECURRENCE-ID;TZID=W. Europe Standard Time:20260521T100000',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:custom',
        'DTSTART;TZID=Customized Time Zone:20260520T100000',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:floating',
        'DTSTART:20260520T100000',
        'RECURRENCE-ID:20260521T100000',
        'END:VEVENT',
        'END:VCALENDAR'
      ].join('\r\n')
    );

    const [winEv, customEv, floatEv] = vcal.getAllSubcomponents('vevent');
    const winProp = winEv.getFirstProperty('dtstart');
    const winTime = winProp.getFirstValue<ical.Time>();
    expect(extractICalPropertyTimezone(winProp, winTime, parseTimezoneAwareString(winTime))).toBe(
      'Europe/Berlin'
    );
    expect(readICalRecurrenceId(winEv)).toBe('2026-05-21T10:00:00+02:00');

    const customProp = customEv.getFirstProperty('dtstart');
    const customTime = customProp.getFirstValue<ical.Time>();
    expect(
      extractICalPropertyTimezone(customProp, customTime, parseTimezoneAwareString(customTime))
    ).toBe('UTC+2');

    const floatProp = floatEv.getFirstProperty('dtstart');
    const floatTime = floatProp.getFirstValue<ical.Time>();
    expect(
      extractICalPropertyTimezone(floatProp, floatTime, parseTimezoneAwareString(floatTime))
    ).toBeUndefined();
    expect(readICalRecurrenceId(floatEv)).toBe('2026-05-21T10:00:00');
  });

  it('serializeICalendar injects VTIMEZONEs before VEVENTs', () => {
    const vcal = createVCalendar();
    const vevent = new ical.Component('vevent');
    vevent.addPropertyWithValue('uid', 'test-uid');
    vevent.addPropertyWithValue('dtstamp', icalUtcNow());
    vevent.addProperty(
      createDateTimeProperty(
        'dtstart',
        DateTime.fromISO('2026-12-13T18:30:00', { zone: 'Europe/Vienna' }),
        false,
        'Europe/Vienna'
      )
    );
    vcal.addSubcomponent(vevent);

    const ics = serializeICalendar(vcal);
    expect(ics.indexOf('BEGIN:VTIMEZONE')).toBeGreaterThan(-1);
    expect(ics.indexOf('BEGIN:VTIMEZONE')).toBeLessThan(ics.indexOf('BEGIN:VEVENT'));
  });
});
