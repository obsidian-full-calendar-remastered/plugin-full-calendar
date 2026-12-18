import { Settings } from 'luxon';
import { TimeEngine } from '../../core/TimeEngine';
import type EventCache from '../../core/EventCache';
import { getEventsFromICS } from './ics';

describe('ICS recurrence exclusions', () => {
  const originalNow = Settings.now;
  const originalZone = Settings.defaultZone;

  beforeEach(() => {
    Settings.now = () => Date.parse('2026-06-15T00:00:00Z');
    Settings.defaultZone = 'UTC';
  });

  afterEach(() => {
    Settings.now = originalNow;
    Settings.defaultZone = originalZone;
  });

  it.each(['VEVENT', 'VTODO'])(
    'excludes every date in a single EXDATE property for %s',
    async component => {
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Synthetic EXDATE regression//EN
BEGIN:${component}
UID:synthetic-multiple-exdates
DTSTAMP:20260601T000000Z
SUMMARY:Synthetic recurring item
DTSTART:20260615T100000Z
${component === 'VEVENT' ? 'DTEND' : 'DUE'}:20260615T110000Z
RRULE:FREQ=DAILY;COUNT=5
EXDATE:20260616T100000Z,20260618T100000Z
END:${component}
END:VCALENDAR`;

      const events = getEventsFromICS(ics);
      expect(events).toHaveLength(1);
      const event = events[0];
      expect(event.type).toBe('rrule');
      if (event.type !== 'rrule') throw new Error('Expected a recurring item');

      expect(event.skipDates).toEqual(['2026-06-16', '2026-06-18']);

      const cache = {
        store: {
          getAllEvents: () => [{ id: event.id, event, location: null }]
        }
      } as unknown as EventCache;
      const engine = new TimeEngine(cache);
      await (
        engine as unknown as { rebuildOccurrenceCache: () => Promise<void> }
      ).rebuildOccurrenceCache();

      expect(engine.getOccurrenceCache().map(occurrence => occurrence.start.toISODate())).toEqual([
        '2026-06-15',
        '2026-06-17',
        '2026-06-19'
      ]);
    }
  );

  it.each(['VEVENT', 'VTODO'])(
    'projects UTC EXDATEs into the series TZID before taking the date for %s (#462)',
    component => {
      // DTSTART 08:00 Asia/Tokyo == 23:00Z on the previous UTC day.
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Synthetic EXDATE regression//EN
BEGIN:${component}
UID:synthetic-utc-exdates
DTSTAMP:20260601T000000Z
SUMMARY:Synthetic Tokyo item
DTSTART;TZID=Asia/Tokyo:20260615T080000
${component === 'VEVENT' ? 'DTEND' : 'DUE'};TZID=Asia/Tokyo:20260615T090000
RRULE:FREQ=DAILY;COUNT=5
EXDATE:20260616T230000Z,20260617T230000Z
END:${component}
END:VCALENDAR`;

      const [event] = getEventsFromICS(ics);
      if (event?.type !== 'rrule') throw new Error('Expected a recurring item');
      expect(event.skipDates).toEqual(['2026-06-17', '2026-06-18']);
    }
  );

  it('keeps Outlook "Customized Time Zone" EXDATEs on their own day across DST (#462 review)', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const ics = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Microsoft Corporation//Outlook 16.0 MIMEDIR//EN
BEGIN:VTIMEZONE
TZID:Customized Time Zone
BEGIN:STANDARD
DTSTART:16011028T030000
RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10
TZOFFSETFROM:+0200
TZOFFSETTO:+0100
END:STANDARD
BEGIN:DAYLIGHT
DTSTART:16010325T020000
RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3
TZOFFSETFROM:+0100
TZOFFSETTO:+0200
END:DAYLIGHT
END:VTIMEZONE
BEGIN:VEVENT
UID:synthetic-customized-tz
DTSTAMP:20260101T000000Z
SUMMARY:Outlook weekly
DTSTART;TZID=Customized Time Zone:20260105T003000
DTEND;TZID=Customized Time Zone:20260105T013000
RRULE:FREQ=WEEKLY;BYDAY=MO
EXDATE;TZID=Customized Time Zone:20260112T003000,20260706T003000
END:VEVENT
END:VCALENDAR`;

    const [event] = getEventsFromICS(ics);
    if (event?.type !== 'rrule') throw new Error('Expected a recurring item');
    expect(event.skipDates).toEqual(['2026-01-12', '2026-07-06']);
    warn.mockRestore();
  });

  it('accepts comma-separated date-only EXDATEs that omit VALUE=DATE', () => {
    const ics = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Synthetic EXDATE regression//EN
BEGIN:VEVENT
UID:synthetic-dateonly-exdates
DTSTAMP:20260601T000000Z
SUMMARY:Synthetic all-day item
DTSTART;VALUE=DATE:20260615
DTEND;VALUE=DATE:20260616
RRULE:FREQ=DAILY;COUNT=5
EXDATE:20260616,20260618,
exdate:20260619
END:VEVENT
END:VCALENDAR`;

    const [event] = getEventsFromICS(ics);
    if (event?.type !== 'rrule') throw new Error('Expected a recurring item');
    expect(event.skipDates).toEqual(['2026-06-16', '2026-06-18', '2026-06-19']);
  });
});
