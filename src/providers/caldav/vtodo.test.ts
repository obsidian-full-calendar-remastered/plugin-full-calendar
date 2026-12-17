import { Settings } from 'luxon';
import { OFCEvent } from '../../types';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createVTodoCalendar, parseVTodoCalendar, updateVTodoCalendar } from './vtodo';

const appleMultiStatus = readFileSync(
  join(__dirname, 'fixtures', 'apple-vtodo-multistatus.xml'),
  'utf8'
);

function calendarDataPayloads(xml: string): string[] {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  return Array.from(doc.getElementsByTagNameNS('urn:ietf:params:xml:ns:caldav', 'calendar-data'))
    .map(node => node.textContent || '')
    .filter(payload => payload.includes('BEGIN:VCALENDAR'));
}

describe('CalDAV VTODO codec', () => {
  it('parses a simple due-date reminder without treating DUE as an event end', () => {
    const [task] = parseVTodoCalendar(`BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:test-1
SUMMARY:Buy groceries
DUE:20260816T180000Z
STATUS:NEEDS-ACTION
END:VTODO
END:VCALENDAR`);

    expect(task.event).toMatchObject({
      type: 'single',
      uid: 'test-1',
      title: 'Buy groceries',
      date: '2026-08-16',
      endDate: null,
      allDay: false,
      startTime: '18:00',
      endTime: '18:00',
      completed: false
    });
    expect(task.due).toMatchObject({ allDay: false });
    expect(task.start).toBeUndefined();
  });

  it('maps STATUS and COMPLETED to a completed task', () => {
    const [task] = parseVTodoCalendar(`BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:test-2
SUMMARY:Finished task
DUE:20260815T180000Z
STATUS:COMPLETED
COMPLETED:20260815T140000Z
END:VTODO
END:VCALENDAR`);

    expect(task.completed).toBe(true);
    expect(task.completedAt).toContain('2026-08-15T14:00:00');
    expect(task.event?.type === 'single' && task.event.completed).toBeTruthy();
  });

  it('parses Apple VTODO with VTIMEZONE and nested VALARM without using the alarm UID', () => {
    const [completedPayload] = calendarDataPayloads(appleMultiStatus);
    const [task] = parseVTodoCalendar(completedPayload);

    expect(completedPayload).toContain('PERCENT-COMPLETE:100');
    expect(completedPayload).toContain('X-APPLE-SORT-ORDER:100');
    expect(completedPayload).toContain('BEGIN:VALARM');
    expect(completedPayload).toContain('BEGIN:VTIMEZONE');
    expect(task).toMatchObject({
      uid: 'COMPLETED-REMINDER-UID',
      title: 'Completed reminder',
      status: 'COMPLETED',
      completed: true,
      percentComplete: 100,
      priority: 1,
      start: { timezone: 'Asia/Nicosia', allDay: false },
      due: { timezone: 'Asia/Nicosia', allDay: false }
    });
    expect(task.uid).not.toBe('REMINDER-ALARM-UID');
    expect(task.event).toMatchObject({
      date: '2023-01-09',
      startTime: '09:00',
      timezone: 'Asia/Nicosia'
    });
  });

  it('maps PERCENT-COMPLETE:100 to completion when STATUS is absent', () => {
    const [task] = parseVTodoCalendar(`BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:percent-complete-task
SUMMARY:Submit report
DUE;VALUE=DATE:20260820
PERCENT-COMPLETE:100
END:VTODO
END:VCALENDAR`);

    expect(task.completed).toBe(true);
    expect(task.percentComplete).toBe(100);
    expect(task.event?.type === 'single' && task.event.completed).toBe(true);
  });

  it('parses a date-only reminder as an all-day task', () => {
    const [task] = parseVTodoCalendar(`BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:test-3
SUMMARY:Submit documents
DUE;VALUE=DATE:20260820
STATUS:NEEDS-ACTION
END:VTODO
END:VCALENDAR`);

    expect(task.event).toMatchObject({
      type: 'single',
      date: '2026-08-20',
      allDay: true,
      endDate: null
    });
  });

  it('uses DTSTART for placement while preserving both DTSTART and DUE', () => {
    const [task] = parseVTodoCalendar(`BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:test-4
SUMMARY:Windowed task
DTSTART;TZID=Europe/Nicosia:20260820T100000
DUE;TZID=Europe/Nicosia:20260820T120000
STATUS:IN-PROCESS
END:VTODO
END:VCALENDAR`);

    expect(task.event).toMatchObject({
      date: '2026-08-20',
      startTime: '10:00',
      endTime: '10:00',
      completed: false,
      icalTask: {
        status: 'IN-PROCESS',
        start: { timezone: 'Europe/Nicosia' },
        due: { timezone: 'Europe/Nicosia' }
      }
    });
  });

  it('keeps an undated task available without creating a calendar event', () => {
    const [task] = parseVTodoCalendar(`BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:test-5
SUMMARY:Someday
STATUS:NEEDS-ACTION
END:VTODO
END:VCALENDAR`);

    expect(task.uid).toBe('test-5');
    expect(task.event).toBeNull();
  });

  it('ignores VEVENT and unknown Apple extensions safely', () => {
    const tasks = parseVTodoCalendar(`BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:event-1
SUMMARY:Meeting
DTSTART:20260820T100000Z
DTEND:20260820T110000Z
END:VEVENT
BEGIN:VTODO
UID:test-6
SUMMARY:Generic reminder
DUE;VALUE=DATE:20260821
X-APPLE-SOMETHING:opaque-value
END:VTODO
END:VCALENDAR`);

    expect(tasks).toHaveLength(1);
    expect(tasks[0].title).toBe('Generic reminder');
  });

  it('round-trips essential task data and preserves unknown extensions', () => {
    const original = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:test-7
SUMMARY:Original title
DESCRIPTION:Original notes
LOCATION:Original room
DTSTART;TZID=Europe/Nicosia:20260820T100000
DUE;TZID=Europe/Nicosia:20260820T120000
STATUS:NEEDS-ACTION
PRIORITY:3
PERCENT-COMPLETE:50
RRULE:FREQ=WEEKLY
CREATED:20260801T080000Z
LAST-MODIFIED:20260810T090000Z
X-APPLE-SOMETHING:preserve-me
END:VTODO
END:VCALENDAR`;
    const oldEvent = parseVTodoCalendar(original)[0].event;
    if (!oldEvent) throw new Error('Expected a dated task');
    const movedEvent = {
      ...oldEvent,
      title: 'Updated title',
      description: 'Updated notes',
      location: 'Updated room',
      type: 'rrule',
      startDate: '2026-08-21'
    } as OFCEvent;

    const serialized = updateVTodoCalendar(original, 'test-7', oldEvent, movedEvent);
    const [roundTripped] = parseVTodoCalendar(serialized);

    expect(serialized).toContain('X-APPLE-SOMETHING:preserve-me');
    expect(serialized).toContain('RRULE:FREQ=WEEKLY');
    expect(serialized).toContain('STATUS:NEEDS-ACTION');
    expect(serialized).toContain('PERCENT-COMPLETE:50');
    expect(roundTripped).toMatchObject({
      uid: 'test-7',
      title: 'Updated title',
      description: 'Updated notes',
      location: 'Updated room',
      priority: 3,
      percentComplete: 50,
      rrule: 'FREQ=WEEKLY'
    });
    expect(roundTripped.start?.value).toContain('2026-08-21T10:00:00');
    expect(roundTripped.due?.value).toContain('2026-08-21T12:00:00');
  });

  it('creates a standards-based VTODO rather than a VEVENT', () => {
    const event = {
      type: 'single',
      uid: 'new-task',
      title: 'Created reminder',
      description: 'Notes',
      location: 'Reminder room',
      date: '2026-08-22',
      endDate: null,
      allDay: true,
      completed: false
    } as OFCEvent;

    const serialized = createVTodoCalendar(event, 'new-task');
    expect(serialized).toContain('PRODID:-//Full Calendar Remastered//CalDAV VTODO//EN');
    expect(serialized).toContain('BEGIN:VTODO');
    expect(serialized).toContain('DUE;VALUE=DATE:20260822');
    expect(serialized).toContain('LOCATION:Reminder room');
    expect(serialized).toContain('STATUS:NEEDS-ACTION');
    expect(serialized).toContain('PERCENT-COMPLETE:0');
    expect(serialized).not.toContain('BEGIN:VEVENT');
  });

  it('reopens a completed task by removing COMPLETED and restoring an active status', () => {
    const original = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:completed-task
SUMMARY:Completed
DUE;VALUE=DATE:20260822
STATUS:COMPLETED
COMPLETED:20260815T140000Z
END:VTODO
END:VCALENDAR`;
    const oldEvent = parseVTodoCalendar(original)[0].event;
    if (!oldEvent || oldEvent.type !== 'single') throw new Error('Expected a single task');

    const serialized = updateVTodoCalendar(original, 'completed-task', oldEvent, {
      ...oldEvent,
      completed: false
    });
    expect(serialized).toContain('STATUS:NEEDS-ACTION');
    expect(serialized).toContain('PERCENT-COMPLETE:0');
    expect(serialized).not.toContain('COMPLETED:');
  });

  it('rejects malformed iCalendar input', () => {
    expect(() => parseVTodoCalendar('BEGIN:VTODO\nUID:broken')).toThrow();
    expect(() =>
      parseVTodoCalendar('BEGIN:VCALENDAR\nBEGIN:VTODO\nUID:broken\nEND:VCALENDAR')
    ).toThrow();
  });

  describe('timezone fidelity under non-UTC host (#463)', () => {
    const prevZone = Settings.defaultZone;

    beforeEach(() => {
      Settings.defaultZone = 'America/Los_Angeles';
    });

    afterEach(() => {
      Settings.defaultZone = prevZone;
    });

    it('emits VTIMEZONE, UTC metadata timestamps, and normalized UNTIL on timed VTODOs', () => {
      const task: OFCEvent = {
        type: 'rrule',
        uid: 'vtodo-tz',
        title: 'Timed Recurring Task',
        startDate: '2026-06-01',
        endDate: null,
        allDay: false,
        startTime: '10:00',
        endTime: '11:00',
        timezone: 'Europe/Berlin',
        rrule: 'RRULE:FREQ=WEEKLY;UNTIL=20260701T100000',
        skipDates: []
      };
      const created = createVTodoCalendar(task, 'vtodo-tz');
      expect(created.indexOf('BEGIN:VTIMEZONE')).toBeGreaterThan(-1);
      expect(created.indexOf('BEGIN:VTIMEZONE')).toBeLessThan(created.indexOf('BEGIN:VTODO'));
      expect(created).toMatch(/DTSTAMP:\d{8}T\d{6}Z/);
      expect(created).toMatch(/CREATED:\d{8}T\d{6}Z/);
      expect(created).toMatch(/LAST-MODIFIED:\d{8}T\d{6}Z/);
      expect(created).toContain('RRULE:FREQ=WEEKLY;UNTIL=20260701T080000Z');

      const updated = updateVTodoCalendar(created, 'vtodo-tz', task, {
        ...task,
        title: 'Updated Timed Recurring Task'
      });
      expect(updated).toContain('BEGIN:VTIMEZONE');
      expect(updated).toContain('RRULE:FREQ=WEEKLY;UNTIL=20260701T080000Z');
    });

    it('preserves custom VTIMEZONE offsets (e.g. Customized Time Zone +0200) without host-OS shift', () => {
      const customIcs = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//Test//EN',
        'BEGIN:VTIMEZONE',
        'TZID:Customized Time Zone',
        'BEGIN:STANDARD',
        'DTSTART:16010101T000000',
        'TZOFFSETFROM:+0200',
        'TZOFFSETTO:+0200',
        'END:STANDARD',
        'END:VTIMEZONE',
        'BEGIN:VTODO',
        'UID:custom-tz-task',
        'SUMMARY:Outlook Task',
        'DTSTART;TZID=Customized Time Zone:20260820T180000',
        'DUE;TZID=Customized Time Zone:20260820T190000',
        'STATUS:NEEDS-ACTION',
        'END:VTODO',
        'END:VCALENDAR'
      ].join('\r\n');

      const [parsed] = parseVTodoCalendar(customIcs);
      expect(parsed.event).toMatchObject({
        type: 'single',
        date: '2026-08-20',
        startTime: '18:00',
        endTime: '18:00',
        allDay: false,
        timezone: 'UTC+2'
      });

      const oldEv = parsed.event!;
      const updated = updateVTodoCalendar(customIcs, 'custom-tz-task', oldEv, {
        ...oldEv,
        title: 'Outlook Task Renamed'
      });
      const [reparsed] = parseVTodoCalendar(updated);
      expect(reparsed.event).toMatchObject({
        title: 'Outlook Task Renamed',
        startTime: '18:00',
        endTime: '18:00',
        timezone: 'UTC+2'
      });
    });

    it('normalizes Windows TZID on VTODO parse and preserves VTIMEZONE on write', () => {
      const winIcs = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//Test//EN',
        'BEGIN:VTODO',
        'UID:win-vtodo',
        'SUMMARY:Windows Task',
        'DTSTART;TZID=W. Europe Standard Time:20260820T100000',
        'DUE;TZID=W. Europe Standard Time:20260820T110000',
        'END:VTODO',
        'END:VCALENDAR'
      ].join('\r\n');

      const [parsed] = parseVTodoCalendar(winIcs);
      expect(parsed.event).toMatchObject({
        startTime: '10:00',
        endTime: '10:00',
        timezone: 'Europe/Berlin'
      });

      const created = createVTodoCalendar(parsed.event!, 'win-vtodo');
      expect(created).toContain('BEGIN:VTIMEZONE');
      expect(created).toContain('TZID:Europe/Berlin');
    });

    it('round-trips floating timed VTODOs without adding Z or TZID', () => {
      const floatingIcs = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//Test//EN',
        'BEGIN:VTODO',
        'UID:floating-vtodo',
        'SUMMARY:Floating Task',
        'DTSTART:20260820T090000',
        'DUE:20260820T100000',
        'END:VTODO',
        'END:VCALENDAR'
      ].join('\r\n');

      const [parsed] = parseVTodoCalendar(floatingIcs);
      expect(parsed.event).toMatchObject({
        startTime: '09:00',
        endTime: '09:00',
        allDay: false,
        timezone: undefined
      });

      const created = createVTodoCalendar(parsed.event!, 'floating-vtodo');
      expect(created).toContain('DTSTART:20260820T090000');
      expect(created).toContain('DUE:20260820T100000');
      expect(created).not.toContain('DTSTART;TZID=');
      expect(created).not.toMatch(/DTSTART:20260820T090000Z/);
    });
  });
});
