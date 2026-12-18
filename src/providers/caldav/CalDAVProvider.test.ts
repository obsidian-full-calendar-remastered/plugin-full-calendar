/**
 * @jest-environment jsdom
 */
import { Settings } from 'luxon';
import { CalDAVProvider } from './CalDAVProvider';
import { obsidianFetch } from './obsidian-fetch_caldav';
import { fetchCalendarInfo } from './helper_caldav';
import { importCalendars } from './import_caldav';
import { CalDAVProviderConfig } from './typesCalDAV';
import FullCalendarPlugin from '../../main';
import { OFCEvent } from '../../types';
import { PluginState } from '../../core/PluginState';

jest.mock('../../core/PluginState');
jest.mock('../../utils/showNotice');

// Mock obsidianFetch
jest.mock('./obsidian-fetch_caldav', () => ({
  obsidianFetch: jest.fn()
}));

const mockObsidianFetch = obsidianFetch as jest.MockedFunction<typeof obsidianFetch>;

describe('CalDAVProvider', () => {
  let provider: CalDAVProvider;
  let mockPlugin: FullCalendarPlugin;
  const mockConfig: CalDAVProviderConfig = {
    id: 'caldav_1',
    name: 'Test Calendar',
    url: 'https://example.com/caldav/',
    homeUrl: 'https://example.com/caldav/user/calendar/events/',
    username: 'user',
    password: 'password'
  };

  beforeEach(() => {
    mockPlugin = {} as FullCalendarPlugin;
    provider = new CalDAVProvider(mockConfig, mockPlugin);
    mockObsidianFetch.mockReset();
    PluginState.getSettings = jest.fn().mockReturnValue({
      displayTimezone: '',
      tasksIntegration: {
        backlogDateTarget: 'scheduledDate',
        calendarDisplayDateTarget: 'scheduledDate'
      }
    });
  });

  it('should fetch events using a single REPORT request after validating URL', async () => {
    const mockPropfindResponse = `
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

    const mockReportResponse = `
      <d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
        <d:response>
          <d:href>/caldav/user/calendar/events/event1.ics</d:href>
          <d:propstat>
            <d:prop>
              <d:getetag>"12345"</d:getetag>
              <c:calendar-data>BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:event1
SUMMARY:Test Event 1
LOCATION:External Room
DTSTART:20230101T100000Z
DTEND:20230101T110000Z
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
        text: () => Promise.resolve(mockPropfindResponse)
      } as Response) // First call: PROPFIND
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockReportResponse)
      } as Response) // Second call: REPORT for VEVENT
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(`<d:multistatus xmlns:d="DAV:"></d:multistatus>`)
      } as Response); // Third call: REPORT for VTODO

    const events = await provider.getEvents();

    expect(mockObsidianFetch).toHaveBeenCalledTimes(3);

    // Verify PROPFIND
    expect(mockObsidianFetch).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('https://example.com/caldav/user/calendar/events/'),
      expect.objectContaining({
        method: 'PROPFIND',
        headers: expect.objectContaining({
          Depth: '0'
        }) as Record<string, unknown>
      })
    );

    // Verify REPORT for VEVENT
    expect(mockObsidianFetch).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('https://example.com/caldav/user/calendar/events/'),
      expect.objectContaining({
        method: 'REPORT',
        headers: expect.objectContaining({
          Depth: '1'
        }) as Record<string, unknown>,
        body: expect.stringContaining('<c:comp-filter name="VEVENT">') as string
      })
    );

    // Verify REPORT for VTODO
    expect(mockObsidianFetch).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining('https://example.com/caldav/user/calendar/events/'),
      expect.objectContaining({
        method: 'REPORT',
        headers: expect.objectContaining({
          Depth: '1'
        }) as Record<string, unknown>,
        body: expect.stringContaining('<c:comp-filter name="VTODO">') as string
      })
    );

    expect(events).toHaveLength(1);
    expect(events[0][0].title).toBe('Test Event 1');
    expect(events[0][0].location).toBe('External Room');
  });

  it('should use compatibility fallback when REPORT returns 400', async () => {
    const mockPropfindResponse = `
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

    const mockFallbackPropfind = `
      <d:multistatus xmlns:d="DAV:">
        <d:response>
          <d:href>/caldav/user/calendar/events/event1.ics</d:href>
          <d:propstat>
            <d:prop>
              <d:getetag>"etag-1"</d:getetag>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;

    const mockIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:event1
SUMMARY:Fallback Event
DTSTART:20230101T100000Z
DTEND:20230101T110000Z
END:VEVENT
END:VCALENDAR
`;

    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockPropfindResponse)
      } as Response)
      .mockResolvedValueOnce({
        status: 400,
        text: () => Promise.resolve('Bad Request')
      } as Response)
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockFallbackPropfind)
      } as Response)
      .mockResolvedValueOnce({
        status: 200,
        text: () => Promise.resolve(mockIcs)
      } as Response);

    const events = await provider.getEvents();

    expect(events).toHaveLength(1);
    expect(events[0][0].title).toBe('Fallback Event');
    expect(events[0][0].etag).toBe('etag-1');

    expect(mockObsidianFetch).toHaveBeenCalledTimes(4);
    expect(mockObsidianFetch).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining('https://example.com/caldav/user/calendar/events/'),
      expect.objectContaining({
        method: 'PROPFIND',
        headers: expect.objectContaining({
          Depth: '1'
        }) as Record<string, unknown>
      })
    );
  });

  it('loads unscheduled VTODOs for the CalDAV task inbox', async () => {
    const mockPropfindResponse = `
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

    const mockIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:unscheduled-task
SUMMARY:Inbox Task
DESCRIPTION:Needs scheduling
STATUS:NEEDS-ACTION
END:VTODO
BEGIN:VTODO
UID:scheduled-task
SUMMARY:Scheduled Task
DTSTART;VALUE=DATE:20260615
DUE;VALUE=DATE:20260615
STATUS:NEEDS-ACTION
END:VTODO
END:VCALENDAR`;

    const mockInboxReport = `
      <d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
        <d:response>
          <d:href>/caldav/user/calendar/events/tasks.ics</d:href>
          <d:propstat>
            <d:prop>
              <d:getetag>"task-etag"</d:getetag>
              <c:calendar-data><![CDATA[${mockIcs}]]></c:calendar-data>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;

    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockPropfindResponse)
      } as Response)
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockInboxReport)
      } as Response);

    const tasks = await provider.refreshUndatedTasks();

    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      uid: 'unscheduled-task',
      title: 'Inbox Task',
      description: 'Needs scheduling',
      calendarId: 'caldav_1',
      calendarName: 'Test Calendar',
      completed: false,
      etag: '"task-etag"'
    });
  });

  it('filters CalDAV backlog items using backlogDateTarget startDate', async () => {
    PluginState.getSettings = jest.fn().mockReturnValue({
      tasksIntegration: {
        backlogDateTarget: 'startDate',
        calendarDisplayDateTarget: 'startDate'
      }
    });

    const mockPropfindResponse = `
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

    const mockIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:undated-task
SUMMARY:No Dates
STATUS:NEEDS-ACTION
END:VTODO
BEGIN:VTODO
UID:due-only-task
SUMMARY:Due Only Task
DUE;VALUE=DATE:20260625
STATUS:NEEDS-ACTION
END:VTODO
BEGIN:VTODO
UID:start-only-task
SUMMARY:Start Only Task
DTSTART;VALUE=DATE:20260615
STATUS:NEEDS-ACTION
END:VTODO
END:VCALENDAR`;

    const mockInboxReport = `
      <d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
        <d:response>
          <d:href>/caldav/user/calendar/events/tasks.ics</d:href>
          <d:propstat>
            <d:prop>
              <d:getetag>"task-etag"</d:getetag>
              <c:calendar-data><![CDATA[${mockIcs}]]></c:calendar-data>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;

    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockPropfindResponse)
      } as Response)
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockInboxReport)
      } as Response);

    const tasks = await provider.refreshUndatedTasks();

    // Under startDate target, undated-task and due-only-task both lack DTSTART
    expect(tasks.map(t => t.uid)).toEqual(['undated-task', 'due-only-task']);
  });

  it('filters CalDAV backlog items using backlogDateTarget dueDate', async () => {
    PluginState.getSettings = jest.fn().mockReturnValue({
      tasksIntegration: {
        backlogDateTarget: 'dueDate',
        calendarDisplayDateTarget: 'dueDate'
      }
    });

    const mockPropfindResponse = `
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

    const mockIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:undated-task
SUMMARY:No Dates
STATUS:NEEDS-ACTION
END:VTODO
BEGIN:VTODO
UID:due-only-task
SUMMARY:Due Only Task
DUE;VALUE=DATE:20260625
STATUS:NEEDS-ACTION
END:VTODO
BEGIN:VTODO
UID:start-only-task
SUMMARY:Start Only Task
DTSTART;VALUE=DATE:20260615
STATUS:NEEDS-ACTION
END:VTODO
END:VCALENDAR`;

    const mockInboxReport = `
      <d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
        <d:response>
          <d:href>/caldav/user/calendar/events/tasks.ics</d:href>
          <d:propstat>
            <d:prop>
              <d:getetag>"task-etag"</d:getetag>
              <c:calendar-data><![CDATA[${mockIcs}]]></c:calendar-data>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;

    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockPropfindResponse)
      } as Response)
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockInboxReport)
      } as Response);

    const tasks = await provider.refreshUndatedTasks();

    // Under dueDate target, undated-task and start-only-task both lack DUE
    expect(tasks.map(t => t.uid)).toEqual(['undated-task', 'start-only-task']);
  });

  it('loads CalDAV backlog items from remote on a cold provider start', async () => {
    const mockPropfindResponse = `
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

    const mockIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:task-1
SUMMARY:Backlog After Reload
STATUS:NEEDS-ACTION
END:VTODO
END:VCALENDAR`;
    const mockInboxReport = `
      <d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
        <d:response>
          <d:href>/caldav/user/calendar/events/task-1.ics</d:href>
          <d:propstat>
            <d:prop>
              <d:getetag>"task-etag"</d:getetag>
              <c:calendar-data><![CDATA[${mockIcs}]]></c:calendar-data>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;

    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockPropfindResponse)
      } as Response)
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockInboxReport)
      } as Response);

    await expect(provider.getTaskBacklogItems()).resolves.toEqual([
      expect.objectContaining({
        id: 'caldav::caldav_1::task-1',
        title: 'Backlog After Reload'
      })
    ]);
  });

  it('creates an unscheduled CalDAV task for the task inbox', async () => {
    mockObsidianFetch.mockResolvedValueOnce({
      status: 201,
      statusText: 'Created'
    } as Response);

    const task = await provider.createTask('New Inbox Task');

    expect(task).toMatchObject({
      title: 'New Inbox Task',
      calendarId: 'caldav_1',
      calendarName: 'Test Calendar',
      description: '',
      location: '',
      url: '',
      status: 'NEEDS-ACTION',
      completed: false
    });

    expect(mockObsidianFetch).toHaveBeenCalledTimes(1);
    expect(mockObsidianFetch).toHaveBeenCalledWith(
      `https://example.com/caldav/user/calendar/events/${task.uid}.ics`,
      expect.objectContaining({
        method: 'PUT',
        headers: expect.objectContaining({
          'Content-Type': 'text/calendar; charset=utf-8',
          'If-None-Match': '*'
        }) as Record<string, unknown>
      })
    );

    const body = mockObsidianFetch.mock.calls[0][1]?.body;
    if (typeof body !== 'string') {
      throw new Error('Expected CalDAV task creation body to be a string');
    }

    expect(body).toContain('BEGIN:VTODO');
    expect(body).toContain(`UID:${task.uid}`);
    expect(body).toContain('SUMMARY:New Inbox Task');
    expect(body).toContain('STATUS:NEEDS-ACTION');
    expect(body).not.toContain('DTSTART');
    expect(body).not.toContain('DUE');
    await expect(provider.getUndatedTasks()).resolves.toEqual([task]);
  });

  it('schedules an unscheduled CalDAV task as an all-day due date', async () => {
    const mockInboxPropfind = `
      <d:multistatus xmlns:d="DAV:">
        <d:response>
          <d:href>/caldav/user/calendar/events/task-1.ics</d:href>
          <d:propstat>
            <d:prop>
              <d:getetag>"task-etag"</d:getetag>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;

    const mockIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:task-1
SUMMARY:Schedule Me
STATUS:NEEDS-ACTION
END:VTODO
END:VCALENDAR`;

    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockInboxPropfind)
      } as Response)
      .mockResolvedValueOnce({
        status: 200,
        text: () => Promise.resolve(mockIcs)
      } as Response)
      .mockResolvedValueOnce({
        status: 204,
        statusText: 'No Content'
      } as Response);

    await provider.scheduleTask('task-1', new Date(2026, 5, 15));

    await expect(provider.getUndatedTasks()).resolves.toEqual([]);

    expect(mockObsidianFetch).toHaveBeenCalledTimes(3);
    expect(mockObsidianFetch).toHaveBeenNthCalledWith(
      3,
      'https://example.com/caldav/user/calendar/events/task-1.ics',
      expect.objectContaining({
        method: 'PUT',
        headers: expect.objectContaining({
          'Content-Type': 'text/calendar; charset=utf-8',
          'If-Match': '"task-etag"'
        }) as Record<string, unknown>,
        body: expect.stringContaining('DTSTART;VALUE=DATE:20260615') as string
      })
    );
    expect(mockObsidianFetch.mock.calls[2][1]?.body).not.toEqual(
      expect.stringContaining('DUE;VALUE=DATE:20260615')
    );
  });

  it('schedules an unscheduled CalDAV task with dueDate target', async () => {
    PluginState.getSettings = jest.fn().mockReturnValue({
      tasksIntegration: {
        backlogDateTarget: 'dueDate',
        calendarDisplayDateTarget: 'dueDate'
      }
    });

    const mockInboxPropfind = `
      <d:multistatus xmlns:d="DAV:">
        <d:response>
          <d:href>/caldav/user/calendar/events/task-1.ics</d:href>
          <d:propstat>
            <d:prop>
              <d:getetag>"task-etag"</d:getetag>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;

    const mockIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:task-1
SUMMARY:Schedule Me
STATUS:NEEDS-ACTION
END:VTODO
END:VCALENDAR`;

    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockInboxPropfind)
      } as Response)
      .mockResolvedValueOnce({
        status: 200,
        text: () => Promise.resolve(mockIcs)
      } as Response)
      .mockResolvedValueOnce({
        status: 204,
        statusText: 'No Content'
      } as Response);

    await provider.scheduleTask('task-1', new Date(2026, 5, 15));

    const body = mockObsidianFetch.mock.calls[2][1]?.body;
    if (typeof body !== 'string') {
      throw new Error('Expected CalDAV PUT body to be a string');
    }
    expect(body).toContain('DUE;VALUE=DATE:20260615');
    expect(body).not.toContain('DTSTART;VALUE=DATE:20260615');
  });

  it('schedules an unscheduled CalDAV task with startDate target', async () => {
    PluginState.getSettings = jest.fn().mockReturnValue({
      tasksIntegration: {
        backlogDateTarget: 'startDate',
        calendarDisplayDateTarget: 'startDate'
      }
    });

    const mockInboxPropfind = `
      <d:multistatus xmlns:d="DAV:">
        <d:response>
          <d:href>/caldav/user/calendar/events/task-1.ics</d:href>
          <d:propstat>
            <d:prop>
              <d:getetag>"task-etag"</d:getetag>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;

    const mockIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:task-1
SUMMARY:Schedule Me
STATUS:NEEDS-ACTION
END:VTODO
END:VCALENDAR`;

    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockInboxPropfind)
      } as Response)
      .mockResolvedValueOnce({
        status: 200,
        text: () => Promise.resolve(mockIcs)
      } as Response)
      .mockResolvedValueOnce({
        status: 204,
        statusText: 'No Content'
      } as Response);

    await provider.scheduleTask('task-1', new Date(2026, 5, 15));

    const body = mockObsidianFetch.mock.calls[2][1]?.body;
    if (typeof body !== 'string') {
      throw new Error('Expected CalDAV PUT body to be a string');
    }
    expect(body).toContain('DTSTART;VALUE=DATE:20260615');
    expect(body).not.toContain('DUE;VALUE=DATE:20260615');
  });

  it('schedules a task with existing DUE when startDate target is used, preserving DUE', async () => {
    PluginState.getSettings = jest.fn().mockReturnValue({
      tasksIntegration: {
        backlogDateTarget: 'startDate',
        calendarDisplayDateTarget: 'startDate'
      }
    });

    const mockInboxPropfind = `
      <d:multistatus xmlns:d="DAV:">
        <d:response>
          <d:href>/caldav/user/calendar/events/task-1.ics</d:href>
          <d:propstat>
            <d:prop>
              <d:getetag>"task-etag"</d:getetag>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;

    const mockIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:task-1
SUMMARY:Task with Due Date
STATUS:NEEDS-ACTION
DUE;VALUE=DATE:20260625
END:VTODO
END:VCALENDAR`;

    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockInboxPropfind)
      } as Response)
      .mockResolvedValueOnce({
        status: 200,
        text: () => Promise.resolve(mockIcs)
      } as Response)
      .mockResolvedValueOnce({
        status: 204,
        statusText: 'No Content'
      } as Response);

    await provider.scheduleTask('task-1', new Date(2026, 5, 15));

    const body = mockObsidianFetch.mock.calls[2][1]?.body;
    if (typeof body !== 'string') {
      throw new Error('Expected CalDAV PUT body to be a string');
    }
    expect(body).toContain('DTSTART;VALUE=DATE:20260615');
    expect(body).toContain('DUE;VALUE=DATE:20260625');
  });

  it('schedules a task with existing duration, preserving the duration span', async () => {
    PluginState.getSettings = jest.fn().mockReturnValue({
      tasksIntegration: {
        backlogDateTarget: 'startDate',
        calendarDisplayDateTarget: 'startDate'
      }
    });

    const mockInboxPropfind = `
      <d:multistatus xmlns:d="DAV:">
        <d:response>
          <d:href>/caldav/user/calendar/events/task-1.ics</d:href>
          <d:propstat>
            <d:prop>
              <d:getetag>"task-etag"</d:getetag>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;

    const mockIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:task-1
SUMMARY:Multi-day Task
STATUS:NEEDS-ACTION
DTSTART;VALUE=DATE:20260610
DUE;VALUE=DATE:20260615
END:VTODO
END:VCALENDAR`;

    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockInboxPropfind)
      } as Response)
      .mockResolvedValueOnce({
        status: 200,
        text: () => Promise.resolve(mockIcs)
      } as Response)
      .mockResolvedValueOnce({
        status: 204,
        statusText: 'No Content'
      } as Response);

    await provider.scheduleTask('task-1', new Date(2026, 5, 20));

    const body = mockObsidianFetch.mock.calls[2][1]?.body;
    if (typeof body !== 'string') {
      throw new Error('Expected CalDAV PUT body to be a string');
    }
    expect(body).toContain('DTSTART;VALUE=DATE:20260620');
    expect(body).toContain('DUE;VALUE=DATE:20260625');
  });

  it('schedules a task writing both DTSTART and DUE when targets differ', async () => {
    PluginState.getSettings = jest.fn().mockReturnValue({
      tasksIntegration: {
        backlogDateTarget: 'dueDate',
        calendarDisplayDateTarget: 'startDate'
      }
    });

    const mockInboxPropfind = `
      <d:multistatus xmlns:d="DAV:">
        <d:response>
          <d:href>/caldav/user/calendar/events/task-1.ics</d:href>
          <d:propstat>
            <d:prop>
              <d:getetag>"task-etag"</d:getetag>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;

    const mockIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:task-1
SUMMARY:Schedule Both
STATUS:NEEDS-ACTION
END:VTODO
END:VCALENDAR`;

    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockInboxPropfind)
      } as Response)
      .mockResolvedValueOnce({
        status: 200,
        text: () => Promise.resolve(mockIcs)
      } as Response)
      .mockResolvedValueOnce({
        status: 204,
        statusText: 'No Content'
      } as Response);

    await provider.scheduleTask('task-1', new Date(2026, 5, 15));

    const body = mockObsidianFetch.mock.calls[2][1]?.body;
    if (typeof body !== 'string') {
      throw new Error('Expected CalDAV PUT body to be a string');
    }
    expect(body).toContain('DTSTART;VALUE=DATE:20260615');
    expect(body).toContain('DUE;VALUE=DATE:20260615');
  });

  it('schedules an unscheduled CalDAV task as a timed scheduled task', async () => {
    PluginState.getSettings = jest.fn().mockReturnValue({
      displayTimezone: 'Europe/Amsterdam',
      tasksIntegration: {
        backlogDateTarget: 'scheduledDate',
        calendarDisplayDateTarget: 'scheduledDate'
      }
    });

    const mockInboxPropfind = `
      <d:multistatus xmlns:d="DAV:">
        <d:response>
          <d:href>/caldav/user/calendar/events/task-1.ics</d:href>
          <d:propstat>
            <d:prop>
              <d:getetag>"task-etag"</d:getetag>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;

    const mockIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:task-1
SUMMARY:Schedule Me
STATUS:NEEDS-ACTION
END:VTODO
END:VCALENDAR`;

    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockInboxPropfind)
      } as Response)
      .mockResolvedValueOnce({
        status: 200,
        text: () => Promise.resolve(mockIcs)
      } as Response)
      .mockResolvedValueOnce({
        status: 204,
        statusText: 'No Content'
      } as Response);

    // 12:30 UTC == 14:30 Europe/Amsterdam (CEST, UTC+2)
    await provider.scheduleTask('task-1', new Date('2026-06-15T12:30:00Z'), false);

    const body = mockObsidianFetch.mock.calls[2][1]?.body;
    if (typeof body !== 'string') {
      throw new Error('Expected CalDAV PUT body to be a string');
    }
    expect(body).toContain('DTSTART;TZID=Europe/Amsterdam:20260615T143000');
    expect(body).not.toContain('DUE');
    expect(body).not.toContain('VALUE=DATE:20260615');
  });

  it('schedules a timed task in displayTimezone even when host OS timezone differs (#463)', async () => {
    const prevZone = Settings.defaultZone;
    Settings.defaultZone = 'Asia/Tokyo';
    try {
      PluginState.getSettings = jest.fn().mockReturnValue({
        displayTimezone: 'America/Los_Angeles',
        tasksIntegration: {
          backlogDateTarget: 'scheduledDate',
          calendarDisplayDateTarget: 'scheduledDate'
        }
      });

      const mockInboxPropfind = `
      <d:multistatus xmlns:d="DAV:">
        <d:response>
          <d:href>/caldav/user/calendar/events/task-1.ics</d:href>
          <d:propstat>
            <d:prop><d:getetag>"task-etag"</d:getetag></d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>`;

      const mockIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:task-1
SUMMARY:Cross-TZ Task
STATUS:NEEDS-ACTION
END:VTODO
END:VCALENDAR`;

      mockObsidianFetch
        .mockResolvedValueOnce({
          status: 207,
          text: () => Promise.resolve(mockInboxPropfind)
        } as Response)
        .mockResolvedValueOnce({
          status: 200,
          text: () => Promise.resolve(mockIcs)
        } as Response)
        .mockResolvedValueOnce({
          status: 204,
          statusText: 'No Content'
        } as Response);

      // 13:30 UTC == 06:30 America/Los_Angeles (PDT) == 22:30 Asia/Tokyo
      await provider.scheduleTask('task-1', new Date('2026-06-15T13:30:00Z'), false);

      const body = mockObsidianFetch.mock.calls[2][1]?.body;
      if (typeof body !== 'string') throw new Error('Expected CalDAV PUT body to be a string');
      expect(body).toContain('BEGIN:VTIMEZONE');
      expect(body).toContain('TZID:America/Los_Angeles');
      expect(body).toContain('DTSTART;TZID=America/Los_Angeles:20260615T063000');
      expect(body).toMatch(/LAST-MODIFIED:\d{8}T\d{6}Z/);
    } finally {
      Settings.defaultZone = prevZone;
    }
  });

  it('completes a backlog task with a UTC COMPLETED timestamp (#463)', async () => {
    PluginState.getProviderRegistry = jest.fn().mockReturnValue({
      refreshBacklogViews: jest.fn()
    });
    const mockInboxPropfind = `
      <d:multistatus xmlns:d="DAV:">
        <d:response>
          <d:href>/caldav/user/calendar/events/task-1.ics</d:href>
          <d:propstat>
            <d:prop><d:getetag>"task-etag"</d:getetag></d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>`;

    const mockIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:task-1
SUMMARY:Backlog Task
STATUS:NEEDS-ACTION
END:VTODO
END:VCALENDAR`;

    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockInboxPropfind)
      } as Response)
      .mockResolvedValueOnce({
        status: 200,
        text: () => Promise.resolve(mockIcs)
      } as Response)
      .mockResolvedValueOnce({
        status: 204,
        statusText: 'No Content'
      } as Response);

    const ok = await provider.setTaskBacklogItemComplete('task-1', true);
    expect(ok).toBe(true);
    const body = mockObsidianFetch.mock.calls[2][1]?.body;
    if (typeof body !== 'string') throw new Error('Expected CalDAV PUT body to be a string');
    expect(body).toContain('STATUS:COMPLETED');
    expect(body).toMatch(/COMPLETED:\d{8}T\d{6}Z/);
  });

  it('returns a scheduled CalDAV task to the backlog by removing dates', async () => {
    const mockInboxPropfind = `
      <d:multistatus xmlns:d="DAV:">
        <d:response>
          <d:href>/caldav/user/calendar/events/task-1.ics</d:href>
          <d:propstat>
            <d:prop>
              <d:getetag>"task-etag"</d:getetag>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;

    const mockIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:task-1
SUMMARY:Schedule Me
STATUS:NEEDS-ACTION
DTSTART;TZID=Europe/Amsterdam:20260615T143000
DUE;TZID=Europe/Amsterdam:20260615T153000
END:VTODO
END:VCALENDAR`;

    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockInboxPropfind)
      } as Response)
      .mockResolvedValueOnce({
        status: 200,
        text: () => Promise.resolve(mockIcs)
      } as Response)
      .mockResolvedValueOnce({
        status: 204,
        statusText: 'No Content'
      } as Response);

    await provider.unscheduleTask('task-1');

    const body = mockObsidianFetch.mock.calls[2][1]?.body;
    if (typeof body !== 'string') {
      throw new Error('Expected CalDAV PUT body to be a string');
    }
    expect(body).not.toContain('DTSTART');
    expect(body).not.toContain('DUE');
    await expect(provider.getUndatedTasks()).resolves.toEqual([
      expect.objectContaining({ uid: 'task-1', title: 'Schedule Me' })
    ]);
  });

  it('reschedules a CalDAV task after it was returned to the backlog even when remote dates are stale', async () => {
    const mockInboxPropfind = `
      <d:multistatus xmlns:d="DAV:">
        <d:response>
          <d:href>/caldav/user/calendar/events/task-1.ics</d:href>
          <d:propstat>
            <d:prop>
              <d:getetag>"task-etag"</d:getetag>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;
    const mockCollectionPropfind = `
      <d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
        <d:response>
          <d:href>/caldav/user/calendar/events/</d:href>
          <d:propstat>
            <d:prop>
              <d:resourcetype>
                <d:collection/>
                <c:calendar/>
              </d:resourcetype>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;

    const scheduledIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:task-1
SUMMARY:Schedule Me
STATUS:NEEDS-ACTION
DTSTART;TZID=Europe/Amsterdam:20260615T143000
DUE;TZID=Europe/Amsterdam:20260615T153000
END:VTODO
END:VCALENDAR`;

    mockObsidianFetch.mockImplementation((_url, options) => {
      if (options?.method === 'PROPFIND') {
        const headers = options.headers as Record<string, string> | undefined;
        return Promise.resolve({
          status: 207,
          text: () =>
            Promise.resolve(headers?.Depth === '0' ? mockCollectionPropfind : mockInboxPropfind)
        } as Response);
      }
      if (options?.method === 'GET') {
        return Promise.resolve({
          status: 200,
          text: () => Promise.resolve(scheduledIcs)
        } as Response);
      }
      return Promise.resolve({
        status: 204,
        statusText: 'No Content'
      } as Response);
    });

    await provider.unscheduleTask('task-1');
    await provider.scheduleTask('caldav::caldav_1::task-1', new Date(2026, 5, 16));

    const putCalls = mockObsidianFetch.mock.calls.filter(
      ([, options]) => options?.method === 'PUT'
    );
    const body = putCalls[1][1]?.body;
    if (typeof body !== 'string') {
      throw new Error('Expected CalDAV reschedule PUT body to be a string');
    }
    expect(body).toContain('DTSTART;VALUE=DATE:20260616');
    expect(body).not.toContain('DUE;TZID=Europe/Amsterdam:20260615T153000');
  });

  it('deletes an unscheduled CalDAV backlog task', async () => {
    mockObsidianFetch.mockResolvedValueOnce({
      status: 204,
      statusText: 'No Content'
    } as Response);

    await provider.deleteTaskBacklogItem('caldav::caldav_1::task-1');

    expect(mockObsidianFetch).toHaveBeenCalledWith(
      'https://example.com/caldav/user/calendar/events/task-1.ics',
      expect.objectContaining({ method: 'DELETE' })
    );
  });

  it('should preserve unique sync keys for recurring series and recurrence exceptions', async () => {
    const mockPropfindResponse = `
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

    const mockReportResponse = `
      <d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
        <d:response>
          <d:href>/caldav/user/calendar/events/event1.ics</d:href>
          <d:propstat>
            <d:prop>
              <d:getetag>"etag-rrule"</d:getetag>
              <c:calendar-data>BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:series-1
SUMMARY:Yearly Anniversary
DTSTART;VALUE=DATE:20200115
DTEND;VALUE=DATE:20200116
RRULE:FREQ=YEARLY
END:VEVENT
BEGIN:VEVENT
UID:series-1
RECURRENCE-ID;VALUE=DATE:20240115
SUMMARY:Yearly Anniversary (Moved)
DTSTART;VALUE=DATE:20240116
DTEND;VALUE=DATE:20240117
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
        text: () => Promise.resolve(mockPropfindResponse)
      } as Response)
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockReportResponse)
      } as Response)
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(`<d:multistatus xmlns:d="DAV:"></d:multistatus>`)
      } as Response);

    const events = await provider.getEvents();
    const syncKeys = events.map(([event]) => provider.computeSyncKey(event));

    expect(events).toHaveLength(2);
    expect(syncKeys).toHaveLength(2);
    expect(new Set(syncKeys).size).toBe(2);
    expect(syncKeys).toContain('ics::series-1::2020-01-15::recurring');
    expect(syncKeys).toContain('series-1::2024-01-15');
  });

  it('should keep valid fallback events when some fallback GET requests fail', async () => {
    const mockPropfindResponse = `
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

    const mockFallbackPropfind = `
      <d:multistatus xmlns:d="DAV:">
        <d:response>
          <d:href>/caldav/user/calendar/events/bad.ics</d:href>
          <d:propstat>
            <d:prop>
              <d:getetag>"bad-etag"</d:getetag>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
        <d:response>
          <d:href>/caldav/user/calendar/events/good.ics</d:href>
          <d:propstat>
            <d:prop>
              <d:getetag>"good-etag"</d:getetag>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;

    const goodIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:good
SUMMARY:Good Event
DTSTART:20230101T100000Z
DTEND:20230101T110000Z
END:VEVENT
END:VCALENDAR
`;

    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockPropfindResponse)
      } as Response)
      .mockResolvedValueOnce({
        status: 400,
        text: () => Promise.resolve('Bad Request')
      } as Response)
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockFallbackPropfind)
      } as Response)
      .mockResolvedValueOnce({
        status: 500,
        text: () => Promise.resolve('Server error')
      } as Response)
      .mockResolvedValueOnce({
        status: 200,
        text: () => Promise.resolve(goodIcs)
      } as Response);

    const events = await provider.getEvents();
    expect(events).toHaveLength(1);
    expect(events[0][0].title).toBe('Good Event');
    expect(events[0][0].etag).toBe('good-etag');
  });

  it('should throw error if URL is not a calendar collection', async () => {
    const mockPropfindResponse = `
      <d:multistatus xmlns:d="DAV:">
        <d:response>
          <d:href>/caldav/user/calendar/events/</d:href>
          <d:propstat>
            <d:prop>
              <d:resourcetype>
                <d:collection/>
                <!-- No calendar tag -->
              </d:resourcetype>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;

    mockObsidianFetch.mockResolvedValueOnce({
      status: 207,
      text: () => Promise.resolve(mockPropfindResponse)
    } as Response);

    await expect(provider.getEvents()).rejects.toThrow('Invalid collection URL or not a calendar');
  });

  it('should fail fast when REPORT response body is empty', async () => {
    const mockPropfindResponse = `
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

    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockPropfindResponse)
      } as Response)
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve('   ')
      } as Response);

    await expect(provider.getEvents()).rejects.toThrow('CalDAV REPORT returned an empty body');
  });

  it('should fail fast when REPORT XML is malformed', async () => {
    const mockPropfindResponse = `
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

    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockPropfindResponse)
      } as Response)
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve('<d:multistatus><broken></d:multistatus>')
      } as Response);

    await expect(provider.getEvents()).rejects.toThrow('CalDAV REPORT returned malformed XML');
  });

  it('should fail fast when fallback GET returns empty ICS payload', async () => {
    const mockPropfindResponse = `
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

    const mockReportWithoutCalendarData = `
      <d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
        <d:response>
          <d:href>/caldav/user/calendar/events/event-empty.ics</d:href>
          <d:propstat>
            <d:prop>
              <d:getetag>"empty-etag"</d:getetag>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;

    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockPropfindResponse)
      } as Response)
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(mockReportWithoutCalendarData)
      } as Response)
      .mockResolvedValueOnce({
        status: 200,
        text: () => Promise.resolve('')
      } as Response);

    await expect(provider.getEvents()).rejects.toThrow('empty ICS payload');
  });

  it('sets taskSupport to none when PROPFIND reports a VEVENT-only CalDAV collection', async () => {
    const veventOnlyPropfind = `
      <d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
        <d:response>
          <d:propstat>
            <d:prop>
              <d:resourcetype>
                <d:collection/>
                <c:calendar/>
              </d:resourcetype>
              <c:supported-calendar-component-set>
                <c:comp name="VEVENT"/>
              </c:supported-calendar-component-set>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;

    const emptyReport = `<d:multistatus xmlns:d="DAV:"></d:multistatus>`;

    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(veventOnlyPropfind)
      } as Response)
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(emptyReport)
      } as Response);

    expect(provider.getCapabilities().taskSupport).toBe('optional');
    await provider.getEvents();
    expect(provider.getCapabilities().taskSupport).toBe('none');
  });

  it('rejects creating a VEVENT override for a recurring CalDAV task instead of mixing components', async () => {
    const recurringVTodo: OFCEvent = {
      uid: 'vtodo-recurring-1',
      title: 'Weekly Chore',
      type: 'rrule',
      allDay: true,
      startDate: '2026-06-15',
      endDate: null,
      rrule: 'RRULE:FREQ=WEEKLY',
      skipDates: [],
      isTask: true
    };
    const override: OFCEvent = {
      title: 'Weekly Chore',
      type: 'single',
      allDay: true,
      date: '2026-06-22',
      endDate: null,
      completed: '2026-06-22T10:00:00Z'
    };

    await expect(
      provider.createInstanceOverride(recurringVTodo, '2026-06-22', override)
    ).rejects.toThrow('Single-instance overrides for recurring CalDAV tasks are not supported.');
    expect(mockObsidianFetch).not.toHaveBeenCalled();
  });

  it('supports create, rename/update, and delete workflow for editable events', async () => {
    const baseEvent: OFCEvent = {
      uid: 'evt-workflow-1',
      title: 'Initial Name',
      type: 'single',
      allDay: true,
      date: '2026-03-27',
      endDate: null
    };

    const renamedEvent: OFCEvent = {
      ...baseEvent,
      title: 'Renamed Name'
    };

    mockObsidianFetch
      .mockResolvedValueOnce({ status: 201, statusText: 'Created' } as Response)
      .mockResolvedValueOnce({ status: 204, statusText: 'No Content' } as Response)
      .mockResolvedValueOnce({ status: 204, statusText: 'No Content' } as Response);

    expect(provider.getCapabilities()).toEqual({
      canCreate: true,
      canEdit: true,
      canDelete: true,
      supportsAlarms: true,
      supportsMultiDay: true,
      supportsTaskMultiDay: false,
      supportsRecurrence: true,
      supportsRecurringTasks: false,
      ownsRecurringInstanceOverrides: true,
      taskSupport: 'optional'
    });

    const [createdEvent] = await provider.createEvent({ ...baseEvent });
    expect(createdEvent.uid).toBe('evt-workflow-1');

    await provider.updateEvent(
      { persistentId: 'evt-workflow-1' },
      { ...baseEvent, etag: 'old-etag' },
      renamedEvent
    );

    await provider.deleteEvent({ persistentId: 'evt-workflow-1' });

    expect(mockObsidianFetch).toHaveBeenCalledTimes(3);

    expect(mockObsidianFetch).toHaveBeenNthCalledWith(
      1,
      'https://example.com/caldav/user/calendar/events/evt-workflow-1.ics',
      expect.objectContaining({
        method: 'PUT'
      })
    );

    expect(mockObsidianFetch).toHaveBeenNthCalledWith(
      2,
      'https://example.com/caldav/user/calendar/events/evt-workflow-1.ics',
      expect.objectContaining({
        method: 'PUT',
        headers: expect.objectContaining({
          'If-Match': '"old-etag"'
        }) as Record<string, unknown>
      })
    );

    expect(mockObsidianFetch).toHaveBeenNthCalledWith(
      3,
      'https://example.com/caldav/user/calendar/events/evt-workflow-1.ics',
      expect.objectContaining({
        method: 'DELETE'
      })
    );
  });

  it('creates all-day tasks as VTODO resources', async () => {
    mockObsidianFetch.mockResolvedValueOnce({ status: 201, statusText: 'Created' } as Response);
    const task: OFCEvent = {
      uid: 'created-task',
      title: 'Created task',
      type: 'single',
      allDay: true,
      date: '2026-08-21',
      endDate: null,
      completed: false
    };

    await provider.createEvent(task);

    const body = mockObsidianFetch.mock.calls[0][1]?.body;
    expect(body).toEqual(expect.stringContaining('BEGIN:VTODO'));
    expect(body).toEqual(expect.stringContaining('DUE;VALUE=DATE:20260821'));
    expect(body).not.toEqual(expect.stringContaining('BEGIN:VEVENT'));
  });

  it('keeps an imported all-day VTODO as a task when modified', async () => {
    const original = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:imported-task
SUMMARY:Original task
DUE;VALUE=DATE:20260821
STATUS:NEEDS-ACTION
X-APPLE-SOMETHING:preserve-me
END:VTODO
END:VCALENDAR`;
    mockObsidianFetch
      .mockResolvedValueOnce({ status: 200, text: () => Promise.resolve(original) } as Response)
      .mockResolvedValueOnce({ status: 204, statusText: 'No Content' } as Response);
    const oldEvent: OFCEvent = {
      uid: 'imported-task',
      title: 'Original task',
      type: 'single',
      allDay: true,
      date: '2026-08-21',
      endDate: null,
      completed: false
    };
    const editedEvent: OFCEvent = {
      ...oldEvent,
      title: 'Edited task'
    };

    await provider.updateEvent({ persistentId: 'imported-task.ics' }, oldEvent, editedEvent);

    const body = mockObsidianFetch.mock.calls[1][1]?.body;
    expect(body).toEqual(expect.stringContaining('BEGIN:VTODO'));
    expect(body).toEqual(expect.stringContaining('SUMMARY:Edited task'));
    expect(body).toEqual(expect.stringContaining('X-APPLE-SOMETHING:preserve-me'));
    expect(body).not.toEqual(expect.stringContaining('BEGIN:VEVENT'));
    expect(editedEvent.type === 'single' && editedEvent.completed).toBe(false);
  });

  it('converts an existing all-day VEVENT into a VTODO task', async () => {
    mockObsidianFetch.mockResolvedValueOnce({ status: 204, statusText: 'No Content' } as Response);
    const oldEvent: OFCEvent = {
      uid: 'converted-item',
      title: 'Calendar event',
      type: 'single',
      allDay: true,
      date: '2026-08-21',
      endDate: null
    };
    const task: OFCEvent = {
      ...oldEvent,
      title: 'Calendar task',
      completed: false
    };

    await provider.updateEvent({ persistentId: 'converted-item.ics' }, oldEvent, task);

    expect(mockObsidianFetch).toHaveBeenCalledTimes(1);
    const request = mockObsidianFetch.mock.calls[0][1];
    expect(request?.method).toBe('PUT');
    expect(request?.body).toEqual(expect.stringContaining('BEGIN:VTODO'));
    expect(request?.body).toEqual(expect.stringContaining('SUMMARY:Calendar task'));
    expect(request?.body).toEqual(expect.stringContaining('DUE;VALUE=DATE:20260821'));
    expect(request?.body).not.toEqual(expect.stringContaining('BEGIN:VEVENT'));
  });

  it('persists an all-day VEVENT converted to a task across a CalDAV refresh', async () => {
    const oldEvent = {
      type: 'single',
      uid: 'convert-me',
      caldavHref: '/caldav/user/calendar/events/server-object.ics',
      etag: 'event-etag',
      title: 'Convert me',
      date: '2026-09-14',
      endDate: null,
      allDay: true
    } as OFCEvent;
    const taskEvent = { ...oldEvent, completed: false } as OFCEvent;
    jest.spyOn(provider.linkedNoteIndex, 'getFileForEventAfterHydration').mockResolvedValue(null);
    mockObsidianFetch.mockResolvedValueOnce({
      status: 204,
      statusText: 'No Content',
      headers: new Headers({ etag: 'task-etag' })
    } as Response);

    await provider.updateEvent(provider.getEventHandle(oldEvent)!, oldEvent, taskEvent);

    const persisted = mockObsidianFetch.mock.calls[0][1]?.body;
    if (typeof persisted !== 'string') {
      throw new Error('Expected the converted CalDAV task body to be text');
    }
    expect(persisted).toEqual(expect.stringContaining('BEGIN:VTODO'));
    expect(persisted).not.toEqual(expect.stringContaining('BEGIN:VEVENT'));
    expect(persisted).toEqual(expect.stringContaining('DUE;VALUE=DATE:20260914'));

    const collectionInfo = `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
      <d:response><d:href>/caldav/user/calendar/events/</d:href><d:propstat><d:prop>
        <d:resourcetype><d:collection/><c:calendar/></d:resourcetype>
      </d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
    </d:multistatus>`;
    const emptyReport =
      '<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"></d:multistatus>';
    const taskReport = `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
      <d:response><d:href>/caldav/user/calendar/events/server-object.ics</d:href>
      <d:propstat><d:prop><d:getetag>"task-etag"</d:getetag>
      <c:calendar-data>${persisted}</c:calendar-data></d:prop>
      <d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
    </d:multistatus>`;
    mockObsidianFetch.mockReset();
    mockObsidianFetch
      .mockResolvedValueOnce({
        status: 207,
        text: () => Promise.resolve(collectionInfo)
      } as Response)
      .mockResolvedValueOnce({ status: 207, text: () => Promise.resolve(emptyReport) } as Response)
      .mockResolvedValueOnce({ status: 207, text: () => Promise.resolve(taskReport) } as Response);

    const [[refreshed]] = await provider.getEvents();
    expect(refreshed).toMatchObject({
      type: 'single',
      uid: 'convert-me',
      allDay: true,
      date: '2026-09-14',
      completed: false,
      caldavHref: '/caldav/user/calendar/events/server-object.ics',
      etag: 'task-etag'
    });
  });

  describe('createLinkedNote', () => {
    interface MockCalDAVVault {
      getAbstractFileByPath: jest.Mock;
      create: jest.Mock;
      read: jest.Mock;
      modify: jest.Mock;
    }

    interface MockCalDAVMetadataCache {
      getFileCache: jest.Mock;
      on: jest.Mock;
      offref: jest.Mock;
    }

    interface MockCalDAVApp {
      vault: MockCalDAVVault;
      metadataCache: MockCalDAVMetadataCache;
    }

    interface MockCalDAVCreatedFile {
      path: string;
      content: string;
    }

    let mockCalDAVApp: MockCalDAVApp;
    let mockPluginWithApp: { app: MockCalDAVApp };
    let caldavProvider: CalDAVProvider;
    const mockEvent: OFCEvent = {
      title: 'CalDAV Linked Note Event',
      type: 'single',
      date: '2026-05-21',
      endDate: null,
      allDay: true,
      uid: 'caldav-uid-999',
      description: 'Event details here',
      location: 'Conference Room B'
    };

    beforeEach(() => {
      mockCalDAVApp = {
        vault: {
          getAbstractFileByPath: jest.fn().mockReturnValue(null),
          create: jest
            .fn()
            .mockImplementation((path: string, content: string): MockCalDAVCreatedFile => {
              const file = { path, content };
              return file;
            }),
          read: jest
            .fn()
            .mockImplementation((file: MockCalDAVCreatedFile) => Promise.resolve(file.content)),
          modify: jest.fn().mockImplementation((file: MockCalDAVCreatedFile, content: string) => {
            file.content = content;
            return Promise.resolve();
          })
        },
        metadataCache: {
          getFileCache: jest.fn(),
          on: jest.fn(),
          offref: jest.fn()
        }
      };
      mockPluginWithApp = { app: mockCalDAVApp };
      caldavProvider = new CalDAVProvider(
        mockConfig,
        mockPluginWithApp as unknown as FullCalendarPlugin
      );
    });

    it('should fall back to DEFAULT_TEMPLATE when linkedNoteTemplate setting is blank', async () => {
      PluginState.getSettings = jest.fn().mockReturnValue({
        linkedNotesDirectory: 'Calendar/Notes',
        linkedNoteTemplate: ''
      });

      const file = (await caldavProvider.createLinkedNote(
        mockEvent
      )) as MockCalDAVCreatedFile | null;
      expect(file).toBeDefined();
      expect(file!.path).toBe('Calendar/Notes/CalDAV Linked Note Event.md');
      expect(file!.content).toContain('# CalDAV Linked Note Event');
      expect(file!.content).toContain('**Calendar**: Test Calendar');
      expect(file!.content).toContain('fc-event-uid: "caldav-uid-999"');
    });

    it('should use custom template when linkedNoteTemplate setting is provided', async () => {
      PluginState.getSettings = jest.fn().mockReturnValue({
        linkedNotesDirectory: 'Calendar/Notes',
        linkedNoteTemplate: 'My Template: {{title}}'
      });

      const file = (await caldavProvider.createLinkedNote(
        mockEvent
      )) as MockCalDAVCreatedFile | null;
      expect(file).toBeDefined();
      expect(file!.path).toBe('Calendar/Notes/CalDAV Linked Note Event.md');
      expect(file!.content).toContain('My Template: CalDAV Linked Note Event');
    });

    it('adds proper dates and daily-note links when creating a linked task note', async () => {
      PluginState.getSettings = jest.fn().mockReturnValue({
        linkedNotesDirectory: 'Calendar/Notes',
        linkedNoteTemplate: 'Task body that must remain unchanged'
      });
      const task: OFCEvent = {
        ...mockEvent,
        completed: false,
        date: '2026-04-23',
        endDate: '2026-04-24'
      };

      const file = (await caldavProvider.createLinkedNote(task)) as MockCalDAVCreatedFile | null;

      expect(file!.content).toContain('scheduled: "2026-04-23"');
      expect(file!.content).toContain('scheduled-link: "[[2026-04-23]]"');
      expect(file!.content).toContain('due: "2026-04-24"');
      expect(file!.content).toContain('due-link: "[[2026-04-24]]"');
      expect(file!.content).not.toContain('[["2026-04-23"]]');
      expect(file!.content.endsWith('Task body that must remain unchanged')).toBe(true);
    });

    it('updates only managed task date properties when a linked task is rescheduled', async () => {
      const linkedFile = {
        path: 'Calendar/Notes/task.md',
        content:
          '---\nfc-event-uid: "caldav-uid-999"\ncustom: keep-me\nscheduled: 2026-04-20\nscheduled-link: [[2026-04-20]]\ndue: 2026-04-20\ndue-link: [[2026-04-20]]\n---\nBody must remain unchanged.'
      };
      jest
        .spyOn(caldavProvider.linkedNoteIndex, 'getFileForEventAfterHydration')
        .mockResolvedValue(linkedFile as unknown as import('obsidian').TFile);
      const oldTask: OFCEvent = {
        ...mockEvent,
        completed: false,
        date: '2026-04-20'
      };
      const original = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:${oldTask.uid}
SUMMARY:${oldTask.title}
DUE;VALUE=DATE:20260420
STATUS:NEEDS-ACTION
END:VTODO
END:VCALENDAR`;
      mockObsidianFetch
        .mockResolvedValueOnce({
          status: 200,
          text: () => Promise.resolve(original)
        } as Response)
        .mockResolvedValueOnce({
          status: 204,
          statusText: 'No Content'
        } as Response);
      const rescheduledTask: OFCEvent = {
        ...oldTask,
        date: '2026-04-23',
        endDate: '2026-04-24'
      };

      await caldavProvider.updateEvent(
        { persistentId: 'caldav-uid-999.ics' },
        oldTask,
        rescheduledTask
      );

      expect(linkedFile.content).toContain('custom: keep-me');
      expect(linkedFile.content).toContain('scheduled: "2026-04-23"');
      expect(linkedFile.content).toContain('scheduled-link: "[[2026-04-23]]"');
      expect(linkedFile.content).toContain('due: "2026-04-24"');
      expect(linkedFile.content).toContain('due-link: "[[2026-04-24]]"');
      expect(linkedFile.content).not.toContain('[["2026-04-23"]]');
      expect(linkedFile.content.endsWith('Body must remain unchanged.')).toBe(true);
    });
  });
});

describe('fetchCalendarInfo', () => {
  beforeEach(() => {
    mockObsidianFetch.mockReset();
  });

  it('returns isCalendar=true with displayName and color from a full PROPFIND response', async () => {
    const xml = `
      <d:multistatus xmlns:d="DAV:" xmlns:ical="http://apple.com/ns/ical/">
        <d:response>
          <d:href>/cal/</d:href>
          <d:propstat>
            <d:prop>
              <d:resourcetype>
                <d:collection/>
                <cal:calendar xmlns:cal="urn:ietf:params:xml:ns:caldav"/>
              </d:resourcetype>
              <d:displayname>Work Calendar</d:displayname>
              <ical:calendar-color>#FF5733FF</ical:calendar-color>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;
    mockObsidianFetch.mockResolvedValueOnce({
      status: 207,
      text: () => Promise.resolve(xml)
    } as Response);

    const result = await fetchCalendarInfo('https://example.com/cal/', {
      username: 'user',
      password: 'pass'
    });

    expect(result.isCalendar).toBe(true);
    expect(result.displayName).toBe('Work Calendar');
    expect(result.color).toBe('#FF5733'); // alpha stripped
  });

  it('passes through a 6-digit hex color without modification', async () => {
    const xml = `
      <d:multistatus xmlns:d="DAV:" xmlns:ical="http://apple.com/ns/ical/">
        <d:response>
          <d:propstat>
            <d:prop>
              <d:resourcetype>
                <cal:calendar xmlns:cal="urn:ietf:params:xml:ns:caldav"/>
              </d:resourcetype>
              <d:displayname>Personal</d:displayname>
              <ical:calendar-color>#3A86FF</ical:calendar-color>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;
    mockObsidianFetch.mockResolvedValueOnce({
      status: 207,
      text: () => Promise.resolve(xml)
    } as Response);

    const result = await fetchCalendarInfo('https://example.com/cal/');
    expect(result.color).toBe('#3A86FF');
  });

  it('returns undefined displayName and color when server omits them', async () => {
    const xml = `
      <d:multistatus xmlns:d="DAV:">
        <d:response>
          <d:propstat>
            <d:prop>
              <d:resourcetype>
                <cal:calendar xmlns:cal="urn:ietf:params:xml:ns:caldav"/>
              </d:resourcetype>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;
    mockObsidianFetch.mockResolvedValueOnce({
      status: 207,
      text: () => Promise.resolve(xml)
    } as Response);

    const result = await fetchCalendarInfo('https://example.com/cal/');
    expect(result.isCalendar).toBe(true);
    expect(result.displayName).toBeUndefined();
    expect(result.color).toBeUndefined();
  });

  it('returns isCalendar=false when resourcetype is not a calendar', async () => {
    const xml = `
      <d:multistatus xmlns:d="DAV:">
        <d:response>
          <d:propstat>
            <d:prop>
              <d:resourcetype><d:collection/></d:resourcetype>
              <d:displayname>Files</d:displayname>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;
    mockObsidianFetch.mockResolvedValueOnce({
      status: 207,
      text: () => Promise.resolve(xml)
    } as Response);

    const result = await fetchCalendarInfo('https://example.com/files/');
    expect(result.isCalendar).toBe(false);
  });

  it('returns isCalendar=false on HTTP error', async () => {
    mockObsidianFetch.mockResolvedValueOnce({
      status: 401,
      text: () => Promise.resolve('Unauthorized')
    } as Response);

    const result = await fetchCalendarInfo('https://example.com/cal/', {
      username: 'bad',
      password: 'creds'
    });
    expect(result.isCalendar).toBe(false);
    expect(result.error).toContain('status 401');
  });

  it('builds UTF-8 Basic auth header without relying on direct Buffer usage', async () => {
    const xml = `
      <d:multistatus xmlns:d="DAV:">
        <d:response>
          <d:propstat>
            <d:prop>
              <d:resourcetype>
                <cal:calendar xmlns:cal="urn:ietf:params:xml:ns:caldav"/>
              </d:resourcetype>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;
    mockObsidianFetch.mockResolvedValueOnce({
      status: 207,
      text: () => Promise.resolve(xml)
    } as Response);

    await fetchCalendarInfo('https://example.com/cal/', {
      username: 'usér',
      password: 'päss'
    });

    expect(mockObsidianFetch).toHaveBeenCalledWith(
      'https://example.com/cal/',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Basic dXPDqXI6cMOkc3M='
        }) as Record<string, unknown>
      })
    );
  });

  it('handles color values without a leading # prefix', async () => {
    const xml = `
      <d:multistatus xmlns:d="DAV:" xmlns:ical="http://apple.com/ns/ical/">
        <d:response>
          <d:propstat>
            <d:prop>
              <d:resourcetype>
                <cal:calendar xmlns:cal="urn:ietf:params:xml:ns:caldav"/>
              </d:resourcetype>
              <ical:calendar-color>FF5733FF</ical:calendar-color>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;
    mockObsidianFetch.mockResolvedValueOnce({
      status: 207,
      text: () => Promise.resolve(xml)
    } as Response);

    const result = await fetchCalendarInfo('https://example.com/cal/');
    expect(result.color).toBe('#FF5733');
  });
});

describe('importCalendars', () => {
  beforeEach(() => {
    mockObsidianFetch.mockReset();
  });

  it('uses server-provided name and color when available', async () => {
    const xml = `
      <d:multistatus xmlns:d="DAV:" xmlns:ical="http://apple.com/ns/ical/">
        <d:response>
          <d:propstat>
            <d:prop>
              <d:resourcetype>
                <cal:calendar xmlns:cal="urn:ietf:params:xml:ns:caldav"/>
              </d:resourcetype>
              <d:displayname>Home</d:displayname>
              <ical:calendar-color>#AABBCCDD</ical:calendar-color>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;
    mockObsidianFetch.mockResolvedValueOnce({
      status: 207,
      text: () => Promise.resolve(xml)
    } as Response);

    const sources = await importCalendars(
      { type: 'basic', username: 'u', password: 'p' },
      'https://example.com/cal/',
      []
    );

    expect(sources).toHaveLength(1);
    expect(sources[0].name).toBe('Home');
    expect(sources[0].color).toBe('#AABBCC'); // alpha stripped
  });

  it('falls back to defaults when server omits name and color', async () => {
    const xml = `
      <d:multistatus xmlns:d="DAV:">
        <d:response>
          <d:propstat>
            <d:prop>
              <d:resourcetype>
                <cal:calendar xmlns:cal="urn:ietf:params:xml:ns:caldav"/>
              </d:resourcetype>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;
    mockObsidianFetch.mockResolvedValueOnce({
      status: 207,
      text: () => Promise.resolve(xml)
    } as Response);

    const sources = await importCalendars(
      { type: 'basic', username: 'u', password: 'p' },
      'https://example.com/cal/',
      []
    );

    expect(sources).toHaveLength(1);
    expect(sources[0].name).toBe('CalDAV Calendar');
    expect(sources[0].color).toBe('#888888');
  });

  it('throws when the URL is not a calendar collection', async () => {
    const xml = `
      <d:multistatus xmlns:d="DAV:">
        <d:response>
          <d:propstat>
            <d:prop>
              <d:resourcetype><d:collection/></d:resourcetype>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>
    `;
    mockObsidianFetch.mockResolvedValueOnce({
      status: 207,
      text: () => Promise.resolve(xml)
    } as Response);

    await expect(
      importCalendars(
        { type: 'basic', username: 'u', password: 'p' },
        'https://example.com/files/',
        []
      )
    ).rejects.toThrow('does not appear to be a valid CalDAV calendar collection');
  });

  it('throws a structured error when discovery request fails', async () => {
    mockObsidianFetch.mockResolvedValueOnce({
      status: 503,
      text: () => Promise.resolve('Service unavailable')
    } as Response);

    await expect(
      importCalendars(
        { type: 'basic', username: 'u', password: 'p' },
        'https://example.com/files/',
        []
      )
    ).rejects.toThrow('Failed to import CalDAV calendar: CalDAV PROPFIND failed with status 503.');
  });
});
