/**
 * @jest-environment jsdom
 */
import { CalDAVProvider } from './CalDAVProvider';
import { obsidianFetch } from './obsidian-fetch_caldav';
import { CalDAVProviderConfig } from './typesCalDAV';
import FullCalendarPlugin from '../../main';
import { OFCEvent } from '../../types';

jest.mock('./obsidian-fetch_caldav', () => ({
  obsidianFetch: jest.fn()
}));

const mockObsidianFetch = obsidianFetch as jest.MockedFunction<typeof obsidianFetch>;

describe('CalDAV recurrence exceptions and provider alarms', () => {
  let provider: CalDAVProvider;
  const mockConfig: CalDAVProviderConfig = {
    id: 'caldav_1',
    name: 'Test Calendar',
    url: 'https://example.com/caldav/',
    homeUrl: 'https://example.com/caldav/user/calendar/events/',
    username: 'user',
    password: 'password'
  };

  beforeEach(() => {
    provider = new CalDAVProvider(mockConfig, {} as FullCalendarPlugin);
    mockObsidianFetch.mockReset();
  });

  it('updates CalDAV events at the server href returned by REPORT', async () => {
    const propfindResponse = `
      <d:multistatus xmlns:d="DAV:">
        <d:response>
          <d:href>/caldav/user/calendar/events/</d:href>
          <d:propstat>
            <d:prop>
              <d:resourcetype>
                <d:collection/>
                <c:calendar xmlns:c="urn:ietf:params:xml:ns:caldav"/>
              </d:resourcetype>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;

    const reportResponse = `
      <d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
        <d:response>
          <d:href>/caldav/user/calendar/events/server-generated-object.ics</d:href>
          <d:propstat>
            <d:prop>
              <d:getetag>"etag-1"</d:getetag>
              <c:calendar-data>BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:not-the-file-name
SUMMARY:Original
DTSTART:20260615T100000Z
DTEND:20260615T110000Z
END:VEVENT
END:VCALENDAR
</c:calendar-data>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;

    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(propfindResponse)
      } as Response)
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(reportResponse)
      } as Response)
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(`<d:multistatus xmlns:d="DAV:"></d:multistatus>`)
      } as Response)
      .mockResolvedValueOnce({ status: 204, statusText: 'No Content' } as Response);

    const [[oldEvent]] = await provider.getEvents();
    const handle = provider.getEventHandle(oldEvent);
    if (!handle) throw new Error('Expected event handle');

    await provider.updateEvent(handle, oldEvent, {
      ...oldEvent,
      title: 'Updated',
      alarms: [{ minutesBefore: 20, action: 'DISPLAY' }]
    });

    expect(mockObsidianFetch).toHaveBeenLastCalledWith(
      'https://example.com/caldav/user/calendar/events/server-generated-object.ics',
      expect.objectContaining({
        method: 'PUT',
        headers: expect.objectContaining({
          'If-Match': '"etag-1"'
        }) as Record<string, unknown>
      })
    );

    const body = mockObsidianFetch.mock.calls[3][1]?.body;
    expect(body).toEqual(expect.stringContaining('BEGIN:VALARM'));
    expect(body).toEqual(expect.stringContaining('TRIGGER:-PT20M'));
  });

  it('creates recurrence overrides in the original CalDAV object', async () => {
    const masterEvent = {
      type: 'rrule',
      uid: 'meeting-series',
      id: 'ics::meeting-series::2026-06-01::recurring',
      caldavHref: '/caldav/user/calendar/events/real-object.ics',
      title: 'Weekly Meeting',
      startDate: '2026-06-01',
      endDate: null,
      rrule: 'FREQ=WEEKLY',
      skipDates: [],
      allDay: false,
      startTime: '10:00',
      endTime: '11:00',
      timezone: 'Europe/Amsterdam',
      notify: { value: 10 },
      alarms: [{ minutesBefore: 10, action: 'DISPLAY' }]
    } as OFCEvent;

    const overrideEvent = {
      type: 'single',
      title: 'Weekly Meeting moved',
      date: '2026-06-09',
      endDate: null,
      allDay: false,
      startTime: '12:00',
      endTime: '13:00'
    } as OFCEvent;

    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 200,
        text: () =>
          Promise.resolve(`BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:meeting-series
SUMMARY:Weekly Meeting
DTSTART:20260601T100000
DTEND:20260601T110000
RRULE:FREQ=WEEKLY
END:VEVENT
END:VCALENDAR`)
      } as Response)
      .mockResolvedValueOnce({ status: 204, statusText: 'No Content' } as Response);

    await provider.createInstanceOverride(masterEvent, '2026-06-08', overrideEvent);

    expect(mockObsidianFetch).toHaveBeenLastCalledWith(
      'https://example.com/caldav/user/calendar/events/real-object.ics',
      expect.objectContaining({ method: 'PUT' })
    );
    const body = mockObsidianFetch.mock.calls[1][1]?.body;
    expect(body).toEqual(expect.stringContaining('UID:meeting-series'));
    expect(body).toEqual(
      expect.stringContaining('RECURRENCE-ID;TZID=Europe/Amsterdam:20260608T100000')
    );
    expect(body).toEqual(expect.stringContaining('DTSTART;TZID=Europe/Amsterdam:20260609T120000'));
    expect(body).toEqual(expect.stringContaining('BEGIN:VALARM'));
    expect(body).toEqual(expect.stringContaining('TRIGGER:-PT10M'));
  });

  it('retains the shared CalDAV href when moving a newly created override again', async () => {
    const masterEvent = {
      type: 'rrule',
      uid: 'lunch-series',
      caldavHref: '/caldav/user/calendar/events/server-series.ics',
      etag: 'series-etag',
      title: 'Lunch',
      startDate: '2026-09-14',
      endDate: null,
      rrule: 'FREQ=DAILY',
      skipDates: [],
      allDay: false,
      startTime: '12:00',
      endTime: '13:00',
      timezone: 'Europe/Amsterdam'
    } as OFCEvent;
    const calendarWithMaster = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:lunch-series
SUMMARY:Lunch
DTSTART;TZID=Europe/Amsterdam:20260914T120000
DTEND;TZID=Europe/Amsterdam:20260914T130000
RRULE:FREQ=DAILY
END:VEVENT
END:VCALENDAR`;
    const calendarWithOverride = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:lunch-series
SUMMARY:Lunch
DTSTART;TZID=Europe/Amsterdam:20260914T120000
DTEND;TZID=Europe/Amsterdam:20260914T130000
RRULE:FREQ=DAILY
END:VEVENT
BEGIN:VEVENT
UID:lunch-series
RECURRENCE-ID;TZID=Europe/Amsterdam:20260915T120000
SUMMARY:Lunch
DTSTART;TZID=Europe/Amsterdam:20260915T123000
DTEND;TZID=Europe/Amsterdam:20260915T133000
END:VEVENT
END:VCALENDAR`;
    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 200,
        text: () => Promise.resolve(calendarWithMaster)
      } as Response)
      .mockResolvedValueOnce({ status: 204, statusText: 'No Content' } as Response)
      .mockResolvedValueOnce({
        status: 200,
        text: () => Promise.resolve(calendarWithOverride)
      } as Response)
      .mockResolvedValueOnce({ status: 204, statusText: 'No Content' } as Response);

    const [override] = await provider.createInstanceOverride(masterEvent, '2026-09-15', {
      type: 'single',
      title: 'Lunch',
      date: '2026-09-15',
      endDate: null,
      allDay: false,
      startTime: '12:30',
      endTime: '13:30'
    });
    expect(override).toMatchObject({
      caldavHref: '/caldav/user/calendar/events/server-series.ics',
      recurrenceId: '2026-09-15T12:00:00+02:00',
      etag: 'series-etag'
    });
    if (override.type !== 'single' || override.allDay) {
      throw new Error('Expected a timed single-event override');
    }

    await provider.updateEvent(provider.getEventHandle(override)!, override, {
      ...override,
      startTime: '13:00',
      endTime: '14:00'
    });

    expect(mockObsidianFetch.mock.calls[2][0]).toBe(
      'https://example.com/caldav/user/calendar/events/server-series.ics'
    );
    expect(mockObsidianFetch.mock.calls[3][0]).toBe(
      'https://example.com/caldav/user/calendar/events/server-series.ics'
    );
    expect(mockObsidianFetch.mock.calls[3][1]?.body).toEqual(
      expect.stringContaining('DTSTART;TZID=Europe/Amsterdam:20260915T130000')
    );
  });

  it('creates Obsidian recurring events as real CalDAV recurrence series', async () => {
    const event = {
      type: 'recurring',
      uid: 'obsidian-created-series',
      title: 'Daily standup',
      startRecur: '2026-06-01',
      endDate: null,
      daysOfWeek: ['M', 'T', 'W', 'R', 'F'],
      repeatInterval: 1,
      skipDates: [],
      allDay: false,
      startTime: '09:00',
      endTime: '09:30',
      timezone: 'Europe/Amsterdam'
    } as OFCEvent;

    mockObsidianFetch.mockResolvedValueOnce({ status: 201, statusText: 'Created' } as Response);

    await provider.createEvent(event);

    expect(mockObsidianFetch).toHaveBeenLastCalledWith(
      'https://example.com/caldav/user/calendar/events/obsidian-created-series.ics',
      expect.objectContaining({ method: 'PUT' })
    );
    const body = mockObsidianFetch.mock.calls[0][1]?.body;
    expect(body).toEqual(expect.stringContaining('BEGIN:VEVENT'));
    expect(body).toEqual(expect.stringContaining('RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR'));
    expect(body).toEqual(expect.stringContaining('DTSTART;TZID=Europe/Amsterdam:20260601T090000'));
    expect(body).toEqual(expect.stringContaining('DTEND;TZID=Europe/Amsterdam:20260601T093000'));
  });

  it('updates a CalDAV recurrence override without replacing the recurring object', async () => {
    const oldOverride = {
      type: 'single',
      uid: 'meeting-series',
      recurrenceId: '2026-06-08T10:00:00.000+02:00',
      caldavHref: '/caldav/user/calendar/events/real-object.ics',
      title: 'Weekly Meeting moved',
      date: '2026-06-09',
      endDate: null,
      allDay: false,
      startTime: '12:00',
      endTime: '13:00',
      timezone: 'Europe/Amsterdam'
    } as OFCEvent;

    const newOverride = {
      ...oldOverride,
      title: 'Weekly Meeting moved again',
      alarms: [{ minutesBefore: 30, action: 'DISPLAY' }]
    } as OFCEvent;

    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 200,
        text: () =>
          Promise.resolve(`BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:meeting-series
SUMMARY:Weekly Meeting
DTSTART;TZID=Europe/Amsterdam:20260601T100000
DTEND;TZID=Europe/Amsterdam:20260601T110000
RRULE:FREQ=WEEKLY
END:VEVENT
BEGIN:VEVENT
UID:meeting-series
RECURRENCE-ID;TZID=Europe/Amsterdam:20260608T100000
SUMMARY:Weekly Meeting moved
DTSTART;TZID=Europe/Amsterdam:20260609T120000
DTEND;TZID=Europe/Amsterdam:20260609T130000
END:VEVENT
END:VCALENDAR`)
      } as Response)
      .mockResolvedValueOnce({ status: 204, statusText: 'No Content' } as Response);

    const handle = provider.getEventHandle(oldOverride);
    if (!handle) throw new Error('Expected event handle');

    await provider.updateEvent(handle, oldOverride, newOverride);

    expect(mockObsidianFetch).toHaveBeenLastCalledWith(
      'https://example.com/caldav/user/calendar/events/real-object.ics',
      expect.objectContaining({ method: 'PUT' })
    );
    const body = mockObsidianFetch.mock.calls[1][1]?.body;
    expect(body).toEqual(expect.stringContaining('RRULE:FREQ=WEEKLY'));
    expect(body).toEqual(expect.stringContaining('SUMMARY:Weekly Meeting'));
    expect(body).toEqual(expect.stringContaining('SUMMARY:Weekly Meeting moved again'));
    expect(body).toEqual(
      expect.stringContaining('RECURRENCE-ID;TZID=Europe/Amsterdam:20260608T100000')
    );
    expect(body).toEqual(expect.stringContaining('TRIGGER:-PT30M'));
  });

  it('deletes a CalDAV recurrence override without deleting the shared recurring object', async () => {
    const overrideEvent = {
      type: 'single',
      uid: 'meeting-series',
      recurrenceId: '2026-06-08T10:00:00.000+02:00',
      caldavHref: '/caldav/user/calendar/events/real-object.ics',
      title: 'Weekly Meeting moved',
      date: '2026-06-09',
      endDate: null,
      allDay: false,
      startTime: '12:00',
      endTime: '13:00',
      timezone: 'Europe/Amsterdam'
    } as OFCEvent;

    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 200,
        text: () =>
          Promise.resolve(`BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:meeting-series
SUMMARY:Weekly Meeting
DTSTART;TZID=Europe/Amsterdam:20260601T100000
DTEND;TZID=Europe/Amsterdam:20260601T110000
RRULE:FREQ=WEEKLY
END:VEVENT
BEGIN:VEVENT
UID:meeting-series
RECURRENCE-ID;TZID=Europe/Amsterdam:20260608T100000
SUMMARY:Weekly Meeting moved
DTSTART;TZID=Europe/Amsterdam:20260609T120000
DTEND;TZID=Europe/Amsterdam:20260609T130000
END:VEVENT
END:VCALENDAR`)
      } as Response)
      .mockResolvedValueOnce({ status: 204, statusText: 'No Content' } as Response);

    const handle = provider.getEventHandle(overrideEvent);
    if (!handle) throw new Error('Expected event handle');

    await provider.deleteEvent(handle);

    expect(mockObsidianFetch).toHaveBeenLastCalledWith(
      'https://example.com/caldav/user/calendar/events/real-object.ics',
      expect.objectContaining({ method: 'PUT' })
    );
    const body = mockObsidianFetch.mock.calls[1][1]?.body;
    expect(body).toEqual(expect.stringContaining('RRULE:FREQ=WEEKLY'));
    expect(body).toEqual(expect.stringContaining('SUMMARY:Weekly Meeting'));
    expect(body).not.toEqual(expect.stringContaining('SUMMARY:Weekly Meeting moved'));
    expect(body).not.toEqual(expect.stringContaining('RECURRENCE-ID'));
  });

  it('keeps multiple moved recurrence exceptions distinct when syncing CalDAV', async () => {
    const propfindResponse = `
      <d:multistatus xmlns:d="DAV:">
        <d:response>
          <d:href>/caldav/user/calendar/events/</d:href>
          <d:propstat>
            <d:prop>
              <d:resourcetype>
                <d:collection/>
                <c:calendar xmlns:c="urn:ietf:params:xml:ns:caldav"/>
              </d:resourcetype>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;

    const reportResponse = `
      <d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
        <d:response>
          <d:href>/caldav/user/calendar/events/series.ics</d:href>
          <d:propstat>
            <d:prop>
              <d:getetag>"etag-series"</d:getetag>
              <c:calendar-data>BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:series-with-exceptions
SUMMARY:Weekly Meeting
DTSTART;TZID=Europe/Amsterdam:20260601T100000
DTEND;TZID=Europe/Amsterdam:20260601T110000
RRULE:FREQ=WEEKLY
END:VEVENT
BEGIN:VEVENT
UID:series-with-exceptions
RECURRENCE-ID;TZID=Europe/Amsterdam:20260608T100000
SUMMARY:Weekly Meeting moved once
DTSTART;TZID=Europe/Amsterdam:20260609T120000
DTEND;TZID=Europe/Amsterdam:20260609T130000
END:VEVENT
BEGIN:VEVENT
UID:series-with-exceptions
RECURRENCE-ID;TZID=Europe/Amsterdam:20260615T100000
SUMMARY:Weekly Meeting moved twice
DTSTART;TZID=Europe/Amsterdam:20260620T120000
DTEND;TZID=Europe/Amsterdam:20260620T130000
END:VEVENT
END:VCALENDAR
</c:calendar-data>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;

    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(propfindResponse)
      } as Response)
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(reportResponse)
      } as Response)
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(`<d:multistatus xmlns:d="DAV:"></d:multistatus>`)
      } as Response);

    const events = await provider.getEvents();
    const parsedEvents = events.map(([event]) => event);
    const syncKeys = parsedEvents.map(event => provider.computeSyncKey(event));
    const recurringEvent = parsedEvents.find(event => event.type === 'rrule');
    const exceptionEvents = parsedEvents.filter(
      (event): event is Extract<OFCEvent, { type: 'single' }> => event.type === 'single'
    );

    expect(parsedEvents).toHaveLength(3);
    expect(new Set(syncKeys).size).toBe(3);
    expect(recurringEvent?.type === 'rrule' ? recurringEvent.skipDates : []).toEqual([
      '2026-06-08',
      '2026-06-15'
    ]);
    expect(exceptionEvents.map(event => event.date)).toEqual(['2026-06-09', '2026-06-20']);

    // Updating the master VEVENT preserves both RECURRENCE-ID overrides on the server (#3)
    // and omits active override dates from master EXDATEs while keeping genuine skipped dates
    const existingServerIcs = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Test//EN
BEGIN:VEVENT
UID:series-with-exceptions
SUMMARY:Weekly Meeting
DTSTART;TZID=Europe/Amsterdam:20260601T100000
DTEND;TZID=Europe/Amsterdam:20260601T110000
RRULE:FREQ=WEEKLY
END:VEVENT
BEGIN:VEVENT
UID:series-with-exceptions
RECURRENCE-ID;TZID=Europe/Amsterdam:20260608T100000
SUMMARY:Weekly Meeting moved once
DTSTART;TZID=Europe/Amsterdam:20260609T120000
DTEND;TZID=Europe/Amsterdam:20260609T130000
END:VEVENT
BEGIN:VEVENT
UID:series-with-exceptions
RECURRENCE-ID;TZID=Europe/Amsterdam:20260615T100000
SUMMARY:Weekly Meeting moved twice
DTSTART;TZID=Europe/Amsterdam:20260620T120000
DTEND;TZID=Europe/Amsterdam:20260620T130000
END:VEVENT
END:VCALENDAR`;

    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 200,
        text: () => Promise.resolve(existingServerIcs)
      } as Response)
      .mockResolvedValueOnce({
        status: 204,
        statusText: 'No Content'
      } as Response);

    const masterHandle = provider.getEventHandle(recurringEvent!);
    await provider.updateEvent(masterHandle!, recurringEvent!, {
      ...recurringEvent!,
      title: 'Weekly Meeting Renamed',
      ...(recurringEvent!.type === 'rrule'
        ? { skipDates: ['2026-06-08', '2026-06-15', '2026-06-22'] }
        : {})
    });

    const putCall = mockObsidianFetch.mock.calls[mockObsidianFetch.mock.calls.length - 1];
    const putBody = typeof putCall[1]?.body === 'string' ? putCall[1].body : '';
    expect(putBody).toContain('SUMMARY:Weekly Meeting Renamed');
    expect(putBody).toContain('SUMMARY:Weekly Meeting moved once');
    expect(putBody).toContain('SUMMARY:Weekly Meeting moved twice');
    expect(putBody).toContain('20260622');
    expect(putBody).not.toMatch(/EXDATE[^:]*:20260608/);
    expect(putBody).not.toMatch(/EXDATE[^:]*:20260615/);

    // Rejects converting a recurring CalDAV master into a task even if downgraded to type 'single' (Gatekeeper #2)
    await expect(
      provider.updateEvent(masterHandle!, recurringEvent!, {
        type: 'single',
        title: 'Converted Task',
        date: '2026-06-01',
        endDate: null,
        allDay: true,
        completed: false,
        uid: 'series-with-exceptions'
      })
    ).rejects.toThrow('Converting a recurring CalDAV event into a task is not supported.');
  });

  it('embeds VTIMEZONE and preserves master RECURRENCE-ID timezone on re-zoned override creation (#463)', async () => {
    const masterEvent = {
      type: 'rrule',
      uid: 'rezoned-series',
      caldavHref: '/caldav/user/calendar/events/rezoned-series.ics',
      etag: 'rezoned-etag',
      title: 'Berlin Weekly',
      startDate: '2026-06-01',
      endDate: null,
      rrule: 'FREQ=WEEKLY',
      skipDates: [],
      allDay: false,
      startTime: '10:00',
      endTime: '11:00',
      timezone: 'Europe/Berlin'
    } as OFCEvent;

    const overrideEvent = {
      type: 'single',
      uid: 'rezoned-series',
      title: 'Berlin Weekly (NY Visit)',
      date: '2026-06-08',
      endDate: null,
      allDay: false,
      startTime: '09:00',
      endTime: '10:00',
      timezone: 'America/New_York'
    } as OFCEvent;

    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 200,
        text: () =>
          Promise.resolve(`BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:rezoned-series
SUMMARY:Berlin Weekly
DTSTART;TZID=Europe/Berlin:20260601T100000
DTEND;TZID=Europe/Berlin:20260601T110000
RRULE:FREQ=WEEKLY
END:VEVENT
END:VCALENDAR`)
      } as Response)
      .mockResolvedValueOnce({ status: 204, statusText: 'No Content' } as Response);

    await provider.createInstanceOverride(masterEvent, '2026-06-08', overrideEvent);

    const putCall = mockObsidianFetch.mock.calls[mockObsidianFetch.mock.calls.length - 1];
    const body = typeof putCall[1]?.body === 'string' ? putCall[1].body : '';
    expect(body).toContain('TZID:Europe/Berlin');
    expect(body).toContain('TZID:America/New_York');
    expect(body).toContain('RECURRENCE-ID;TZID=Europe/Berlin:20260608T100000');
    expect(body).toContain('DTSTART;TZID=America/New_York:20260608T090000');
  });
});
