/**
 * @jest-environment jsdom
 */
import * as React from 'react';
import { GoogleProvider } from './GoogleProvider';
import FullCalendarPlugin from '../../main';
import { t } from '../../features/i18n/i18n';

describe('GoogleProvider Configuration Wrapper', () => {
  let mockPlugin: FullCalendarPlugin;

  beforeEach(() => {
    mockPlugin = {} as FullCalendarPlugin;
  });

  it('should propagate accountId correctly to onSave from the static component wrapper', () => {
    const ConfigComponent = GoogleProvider.getConfigurationComponent();
    const onSaveMock = jest.fn();
    const onCloseMock = jest.fn();

    const props = {
      plugin: mockPlugin,
      config: {},
      onConfigChange: jest.fn(),
      context: {
        allDirectories: [],
        usedDirectories: [],
        headings: []
      },
      onSave: onSaveMock,
      onClose: onCloseMock
    };

    // Use createElement since ConfigComponent is ComponentType (could be class or function)
    const element = React.createElement(ConfigComponent, props);

    expect(element).toBeDefined();
    expect(element.props.onClose).toBe(onCloseMock);

    // Invoke the handleSave function passed to the underlying GoogleConfigComponent
    const selectedConfigs = [
      { id: 'calendar_123', name: 'My Calendar', color: '#ff0000', calendarId: 'calendar_123' }
    ];
    const accountId = 'gcal_test@gmail.com';
    element.props.onSave(selectedConfigs, accountId);

    // Verify that the parent's onSave (props.onSave) received the accountId
    expect(onSaveMock).toHaveBeenCalledWith(selectedConfigs, accountId);
  });
});

import { PluginState } from '../../core/PluginState';
import { DateTime } from 'luxon';
import { OFCEvent } from '../../types';
import { showNotice } from '../../utils/showNotice';
import { makeAuthenticatedRequest, GoogleApiError } from './auth/request';
import { GoogleEventLike } from './parser/parser_gcal';
import {
  fromGoogleEvent,
  normalizeGoogleRRuleUntil,
  toGoogleEvent,
  toGoogleEventPatch
} from './parser/parser_gcal';

jest.mock('../../core/PluginState');
jest.mock('../../utils/showNotice');
jest.mock('./auth/request', () => ({
  ...jest.requireActual<typeof import('./auth/request')>('./auth/request'),
  makeAuthenticatedRequest: jest.fn()
}));

interface MockVault {
  getAbstractFileByPath: jest.Mock;
  create: jest.Mock;
}

interface MockMetadataCache {
  getFileCache: jest.Mock;
  on: jest.Mock;
  offref: jest.Mock;
}

interface MockApp {
  vault: MockVault;
  metadataCache: MockMetadataCache;
}

interface MockCreatedFile {
  path: string;
  content: string;
}

describe('GoogleProvider createLinkedNote', () => {
  let mockPlugin: { app: MockApp };
  let mockApp: MockApp;
  let provider: GoogleProvider;
  const mockEvent: OFCEvent = {
    title: 'Test Dynamic Note Event',
    type: 'single',
    date: '2026-05-21',
    endDate: null,
    allDay: true,
    uid: 'google-uid-123',
    description: 'Event description',
    location: 'Meeting Room 1'
  };

  beforeEach(() => {
    mockApp = {
      vault: {
        getAbstractFileByPath: jest.fn().mockReturnValue(null),
        create: jest.fn().mockImplementation((path: string, content: string): MockCreatedFile => {
          return { path, content };
        })
      },
      metadataCache: {
        getFileCache: jest.fn(),
        on: jest.fn(),
        offref: jest.fn()
      }
    };
    mockPlugin = { app: mockApp };
    provider = new GoogleProvider(
      {
        id: 'google_1',
        name: 'My Google Calendar',
        calendarId: 'primary'
      },
      mockPlugin as unknown as FullCalendarPlugin
    );
  });

  it('should fall back to DEFAULT_TEMPLATE when linkedNoteTemplate setting is blank', async () => {
    PluginState.getSettings = jest.fn().mockReturnValue({
      linkedNotesDirectory: 'Calendar/Notes',
      linkedNoteTemplate: ''
    });

    const file = (await provider.createLinkedNote(mockEvent)) as MockCreatedFile | null;
    expect(file).toBeDefined();
    expect(file!.path).toBe('Calendar/Notes/Test Dynamic Note Event.md');
    expect(file!.content).toContain('# Test Dynamic Note Event');
    expect(file!.content).toContain('**Calendar**: My Google Calendar');
    expect(file!.content).toContain('fc-event-uid: "google-uid-123"');
  });

  it('should use custom template when linkedNoteTemplate setting is provided', async () => {
    PluginState.getSettings = jest.fn().mockReturnValue({
      linkedNotesDirectory: 'Calendar/Notes',
      linkedNoteTemplate: 'Custom Template: {{title}} at {{location}}'
    });

    const file = (await provider.createLinkedNote(mockEvent)) as MockCreatedFile | null;
    expect(file).toBeDefined();
    expect(file!.path).toBe('Calendar/Notes/Test Dynamic Note Event.md');
    expect(file!.content).toContain('Custom Template: Test Dynamic Note Event at Meeting Room 1');
  });

  it('should return null and show notice if linkedNotesDirectory is not configured', async () => {
    PluginState.getSettings = jest.fn().mockReturnValue({
      linkedNotesDirectory: '',
      linkedNoteTemplate: ''
    });

    const file = await provider.createLinkedNote(mockEvent);
    expect(file).toBeNull();
    expect(showNotice).toHaveBeenCalledWith(t('notices.configureLinkedNotesDirFirst'));
  });

  it('should preserve and merge existing template frontmatter properties', async () => {
    PluginState.getSettings = jest.fn().mockReturnValue({
      linkedNotesDirectory: 'Calendar/Notes',
      linkedNoteTemplate: '---\ntags: [event, test-tag]\nmy-prop: "custom-value"\n---\n# {{title}}'
    });

    const file = (await provider.createLinkedNote(mockEvent)) as MockCreatedFile | null;
    expect(file).toBeDefined();
    expect(file!.content).toContain('tags: [event, test-tag]');
    expect(file!.content).toContain('my-prop: "custom-value"');
    expect(file!.content).toContain('fc-event-uid: "google-uid-123"');
    expect(file!.content).toContain('fc-calendar-id: "google_1"');
  });

  it('should use templateContentOverride if passed directly', async () => {
    PluginState.getSettings = jest.fn().mockReturnValue({
      linkedNotesDirectory: 'Calendar/Notes',
      linkedNoteTemplate: 'Original Template: {{title}}'
    });

    const file = (await provider.createLinkedNote(
      mockEvent,
      undefined,
      'Overridden Template: {{title}}'
    )) as MockCreatedFile | null;
    expect(file).toBeDefined();
    expect(file!.content).toContain('Overridden Template: Test Dynamic Note Event');
    expect(file!.content).not.toContain('Original Template:');
  });

  it('should support complex YAML structures in the template, like arrays and custom properties', async () => {
    PluginState.getSettings = jest.fn().mockReturnValue({
      linkedNotesDirectory: 'Calendar/Notes',
      linkedNoteTemplate: `---\ntype: meeting\nmeetingType: daily\ndate: 2022-12-13\nparticipants:\n  - [[example person]]\n---\n# {{title}}`
    });

    const file = (await provider.createLinkedNote(mockEvent)) as MockCreatedFile | null;
    expect(file).toBeDefined();
    expect(file!.content).toContain('type: meeting');
    expect(file!.content).toContain('meetingType: daily');
    expect(file!.content).toContain('date: 2022-12-13');
    expect(file!.content).toContain('participants:');
    expect(file!.content).toContain('  - [[example person]]');
    expect(file!.content).toContain('fc-event-uid: "google-uid-123"');
    expect(file!.content).toContain('fc-calendar-id: "google_1"');
  });
});

describe('GoogleProvider getEvents', () => {
  let mockPlugin: { app: MockApp };
  let mockApp: MockApp;
  let provider: GoogleProvider;

  beforeEach(() => {
    mockApp = {
      vault: {
        getAbstractFileByPath: jest.fn().mockReturnValue(null),
        create: jest.fn()
      },
      metadataCache: {
        getFileCache: jest.fn(),
        on: jest.fn(),
        offref: jest.fn()
      }
    };
    mockPlugin = { app: mockApp };
    provider = new GoogleProvider(
      {
        id: 'google_1',
        name: 'My Google Calendar',
        calendarId: 'primary'
      },
      mockPlugin as unknown as FullCalendarPlugin
    );

    jest.spyOn(provider['authManager'], 'getTokenForSource').mockResolvedValue('mock-token');
    PluginState.getSettings = jest.fn().mockReturnValue({
      displayTimezone: 'UTC'
    });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('should correctly skip exception instances (modified and cancelled, timed and all-day)', async () => {
    const mockItems: GoogleEventLike[] = [
      // Master recurring event
      {
        id: 'master_1',
        summary: 'Weekly Team Meeting',
        start: { dateTime: '2026-06-01T10:00:00Z', timeZone: 'UTC' },
        end: { dateTime: '2026-06-01T11:00:00Z', timeZone: 'UTC' },
        recurrence: ['RRULE:FREQ=WEEKLY'],
        status: 'confirmed'
      },
      // Timed cancellation exception
      {
        id: 'master_1_20260608T100000Z',
        recurringEventId: 'master_1',
        originalStartTime: { dateTime: '2026-06-08T10:00:00Z', timeZone: 'UTC' },
        status: 'cancelled'
      },
      // Timed modified exception
      {
        id: 'master_1_20260615T100000Z',
        summary: 'Weekly Team Meeting - Rescheduled',
        recurringEventId: 'master_1',
        originalStartTime: { dateTime: '2026-06-15T10:00:00Z', timeZone: 'UTC' },
        start: { dateTime: '2026-06-15T14:00:00Z', timeZone: 'UTC' },
        end: { dateTime: '2026-06-15T15:00:00Z', timeZone: 'UTC' },
        status: 'confirmed'
      },
      // Master all-day recurring event
      {
        id: 'master_allday',
        summary: 'All-Day Holiday',
        start: { date: '2026-06-01' },
        end: { date: '2026-06-02' },
        recurrence: ['RRULE:FREQ=DAILY'],
        status: 'confirmed'
      },
      // All-day cancellation exception
      {
        id: 'master_allday_20260602',
        recurringEventId: 'master_allday',
        originalStartTime: { date: '2026-06-02' },
        status: 'cancelled'
      },
      // All-day modified exception
      {
        id: 'master_allday_20260603',
        summary: 'All-Day Holiday - Renamed',
        recurringEventId: 'master_allday',
        originalStartTime: { date: '2026-06-03' },
        start: { date: '2026-06-03' },
        end: { date: '2026-06-04' },
        status: 'confirmed'
      }
    ];

    (makeAuthenticatedRequest as jest.Mock).mockResolvedValue({ items: mockItems });

    const events = await provider.getEvents();

    const master1 = events.find(e => e[0].uid === 'master_1')?.[0];
    expect(master1).toBeDefined();
    expect(master1!.type).toBe('rrule');
    if (master1 && (master1.type === 'rrule' || master1.type === 'recurring')) {
      // It should skip both the cancelled and the modified instances
      expect(master1.skipDates).toContain('2026-06-08');
      expect(master1.skipDates).toContain('2026-06-15');
    } else {
      throw new Error('master1 is not a recurring/rrule event');
    }

    const modified1 = events.find(e => e[0].uid === 'master_1_20260615T100000Z')?.[0];
    expect(modified1).toBeDefined();
    expect(modified1!.type).toBe('single');
    expect(modified1!.title).toBe('Weekly Team Meeting - Rescheduled');

    const masterAllday = events.find(e => e[0].uid === 'master_allday')?.[0];
    expect(masterAllday).toBeDefined();
    expect(masterAllday!.type).toBe('rrule');
    if (masterAllday && (masterAllday.type === 'rrule' || masterAllday.type === 'recurring')) {
      // It should skip both the all-day cancelled and all-day modified instances
      expect(masterAllday.skipDates).toContain('2026-06-02');
      expect(masterAllday.skipDates).toContain('2026-06-03');
    } else {
      throw new Error('masterAllday is not a recurring/rrule event');
    }

    const modifiedAllday = events.find(e => e[0].uid === 'master_allday_20260603')?.[0];
    expect(modifiedAllday).toBeDefined();
    expect(modifiedAllday!.type).toBe('single');
    expect(modifiedAllday!.title).toBe('All-Day Holiday - Renamed');

    // The cancelled instances themselves should NOT be returned
    const cancelledTimed = events.find(e => e[0].uid === 'master_1_20260608T100000Z');
    expect(cancelledTimed).toBeUndefined();

    const cancelledAllday = events.find(e => e[0].uid === 'master_allday_20260602');
    expect(cancelledAllday).toBeUndefined();
  });

  it('hides instances excluded via multi-valued EXDATE lines from PIM/CalDAV clients (#462)', async () => {
    const mockItems: GoogleEventLike[] = [
      {
        id: 'pim_master',
        summary: 'Thunderbird weekly',
        start: { dateTime: '2026-12-04T00:30:00+01:00', timeZone: 'Europe/Prague' },
        end: { dateTime: '2026-12-04T01:30:00+01:00', timeZone: 'Europe/Prague' },
        recurrence: [
          'EXDATE;TZID=Europe/Prague:20261211T003000,20261218T003000',
          'EXDATE:20261224T233000Z',
          'RRULE:FREQ=WEEKLY;BYDAY=FR'
        ],
        status: 'confirmed'
      },
      {
        id: 'pim_master_20270101T003000',
        recurringEventId: 'pim_master',
        originalStartTime: { dateTime: '2027-01-01T00:30:00+01:00', timeZone: 'Europe/Prague' },
        status: 'cancelled'
      },
      {
        id: 'pim_allday',
        summary: 'All-day PIM series',
        start: { date: '2026-12-01' },
        end: { date: '2026-12-02' },
        recurrence: ['RRULE:FREQ=DAILY', 'EXDATE;VALUE=DATE:20261203,20261205'],
        status: 'confirmed'
      }
    ];

    (makeAuthenticatedRequest as jest.Mock).mockResolvedValue({ items: mockItems });

    const events = await provider.getEvents();

    const timed = events.find(e => e[0].uid === 'pim_master')?.[0];
    if (!timed || timed.type !== 'rrule') throw new Error('Expected timed rrule master');
    // Multi-valued TZID line, UTC line projected into Europe/Prague (12-25 00:30 local),
    // and the cancelled-instance tombstone are all merged.
    expect([...timed.skipDates].sort()).toEqual([
      '2026-12-11',
      '2026-12-18',
      '2026-12-25',
      '2027-01-01'
    ]);

    const allDay = events.find(e => e[0].uid === 'pim_allday')?.[0];
    if (!allDay || allDay.type !== 'rrule') throw new Error('Expected all-day rrule master');
    expect(allDay.skipDates).toEqual(['2026-12-03', '2026-12-05']);
  });

  it('dates cancelled tombstones in the master series zone, not the tombstone zone', async () => {
    const mockItems: GoogleEventLike[] = [
      {
        id: 'la_master',
        summary: 'LA evening',
        start: { dateTime: '2026-12-03T16:30:00-08:00', timeZone: 'America/Los_Angeles' },
        end: { dateTime: '2026-12-03T17:30:00-08:00', timeZone: 'America/Los_Angeles' },
        recurrence: ['RRULE:FREQ=DAILY'],
        status: 'confirmed'
      },
      {
        // 2026-12-10 16:30 LA == 2026-12-11 01:30 Prague.
        id: 'la_master_20261211T003000Z',
        recurringEventId: 'la_master',
        originalStartTime: { dateTime: '2026-12-11T01:30:00+01:00', timeZone: 'Europe/Prague' },
        status: 'cancelled'
      }
    ];
    (makeAuthenticatedRequest as jest.Mock).mockResolvedValue({ items: mockItems });

    const events = await provider.getEvents();
    const masterEvent = events.find(e => e[0].uid === 'la_master')?.[0];
    if (!masterEvent || masterEvent.type !== 'rrule') throw new Error('Expected rrule master');
    expect(masterEvent.skipDates).toEqual(['2026-12-10']);
  });
});

describe('GoogleProvider reminder mapping', () => {
  it('maps Google popup reminders to provider alarms', () => {
    const event = fromGoogleEvent({
      id: 'google-event-1',
      summary: 'Google Reminder',
      start: { dateTime: '2026-06-15T10:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      end: { dateTime: '2026-06-15T11:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      reminders: {
        useDefault: false,
        overrides: [{ method: 'popup', minutes: 25 }]
      }
    });

    expect(event?.alarms).toEqual([{ minutesBefore: 25, action: 'DISPLAY' }]);
  });

  it('serializes provider alarms as Google popup reminder overrides', () => {
    const event = {
      title: 'Google Reminder',
      type: 'single',
      date: '2026-06-15',
      endDate: null,
      allDay: false,
      startTime: '10:00',
      endTime: '11:00',
      alarms: [{ minutesBefore: 25, action: 'DISPLAY' }]
    } as OFCEvent;

    expect(toGoogleEvent(event)).toMatchObject({
      reminders: {
        useDefault: false,
        overrides: [{ method: 'popup', minutes: 25 }]
      }
    });
  });

  it('omits reminders entirely when the event has no alarm data, to avoid disabling default reminders', () => {
    const event = {
      title: 'No Reminder',
      type: 'single',
      date: '2026-06-15',
      endDate: null,
      allDay: false,
      startTime: '10:00',
      endTime: '11:00'
    } as OFCEvent;

    expect(toGoogleEvent(event)).not.toHaveProperty('reminders');
  });

  it('serializes an explicitly emptied alarm list as an explicit empty reminder override', () => {
    const event = {
      title: 'No Reminder',
      type: 'single',
      date: '2026-06-15',
      endDate: null,
      allDay: false,
      startTime: '10:00',
      endTime: '11:00',
      alarms: []
    } as OFCEvent;

    expect(toGoogleEvent(event)).toMatchObject({
      reminders: {
        useDefault: false,
        overrides: []
      }
    });
  });

  it('parses multiple Google reminder overrides, including email reminders', () => {
    const event = fromGoogleEvent({
      id: 'google-event-1',
      summary: 'Multi Reminder',
      start: { dateTime: '2026-06-15T10:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      end: { dateTime: '2026-06-15T11:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      reminders: {
        useDefault: false,
        overrides: [
          { method: 'popup', minutes: 10 },
          { method: 'email', minutes: 1440 }
        ]
      }
    });

    expect(event?.alarms).toEqual([
      { minutesBefore: 10, action: 'DISPLAY' },
      { minutesBefore: 1440, action: 'EMAIL' }
    ]);
  });

  it('serializes multiple provider alarms as separate popup/email overrides', () => {
    const event = {
      title: 'Multi Reminder',
      type: 'single',
      date: '2026-06-15',
      endDate: null,
      allDay: false,
      startTime: '10:00',
      endTime: '11:00',
      alarms: [
        { minutesBefore: 10, action: 'DISPLAY' },
        { minutesBefore: 1440, action: 'EMAIL' }
      ]
    } as OFCEvent;

    expect(toGoogleEvent(event)).toMatchObject({
      reminders: {
        useDefault: false,
        overrides: [
          { method: 'popup', minutes: 10 },
          { method: 'email', minutes: 1440 }
        ]
      }
    });
  });

  it('leaves alarms unset when the event relies on the calendar default (useDefault: true)', () => {
    const event = fromGoogleEvent({
      id: 'google-event-1',
      summary: 'Default Reminder',
      start: { dateTime: '2026-06-15T10:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      end: { dateTime: '2026-06-15T11:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      reminders: {
        useDefault: true
      }
    });

    expect(event?.alarms).toBeUndefined();
  });

  it('serializes a zero-minute alarm as a reminder at event start', () => {
    const event = {
      title: 'Reminder At Start',
      type: 'single',
      date: '2026-06-15',
      endDate: null,
      allDay: false,
      startTime: '10:00',
      endTime: '11:00',
      alarms: [{ minutesBefore: 0, action: 'DISPLAY' }]
    } as OFCEvent;

    expect(toGoogleEvent(event)).toMatchObject({
      reminders: {
        useDefault: false,
        overrides: [{ method: 'popup', minutes: 0 }]
      }
    });
  });

  it('clamps alarms exceeding 40320 minutes (4 weeks) to 40320 for Google Calendar API', () => {
    const event = {
      title: 'Long Lead Google Reminder',
      type: 'single',
      date: '2026-06-15',
      endDate: null,
      allDay: false,
      startTime: '10:00',
      endTime: '11:00',
      alarms: [{ minutesBefore: 50000, action: 'DISPLAY' }]
    } as OFCEvent;

    expect(toGoogleEvent(event)).toMatchObject({
      reminders: {
        useDefault: false,
        overrides: [{ method: 'popup', minutes: 40320 }]
      }
    });
  });
});

describe('GoogleProvider display mapping', () => {
  const baseEvent = {
    title: 'Background Event',
    type: 'single',
    date: '2026-06-15',
    endDate: null,
    allDay: false,
    startTime: '10:00',
    endTime: '11:00'
  };

  it('serializes the display mode into private extended properties', () => {
    const event = { ...baseEvent, display: 'background' } as OFCEvent;

    expect(toGoogleEvent(event)).toMatchObject({
      extendedProperties: { private: { ofcDisplay: 'background' } }
    });
  });

  it('omits extendedProperties on create when no display mode is set', () => {
    expect(toGoogleEvent(baseEvent as OFCEvent)).not.toHaveProperty('extendedProperties');
  });

  it('restores the display mode from private extended properties', () => {
    const event = fromGoogleEvent({
      id: 'google-event-1',
      summary: 'Background Event',
      start: { dateTime: '2026-06-15T10:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      end: { dateTime: '2026-06-15T11:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      extendedProperties: { private: { ofcDisplay: 'background' } }
    });

    expect(event?.display).toBe('background');
  });

  it('survives a full round-trip through the Google representation', () => {
    const event = { ...baseEvent, display: 'background' } as OFCEvent;
    const gEvent = toGoogleEvent(event) as Record<string, unknown>;

    const parsed = fromGoogleEvent({
      id: 'google-event-1',
      summary: 'Background Event',
      start: { dateTime: '2026-06-15T10:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      end: { dateTime: '2026-06-15T11:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      extendedProperties: gEvent.extendedProperties as { private?: Record<string, string> }
    });

    expect(parsed?.display).toBe('background');
  });

  it('ignores an unrecognized stored display value', () => {
    const event = fromGoogleEvent({
      id: 'google-event-1',
      summary: 'Bogus Display',
      start: { dateTime: '2026-06-15T10:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      end: { dateTime: '2026-06-15T11:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      extendedProperties: { private: { ofcDisplay: 'not-a-real-mode' } }
    });

    expect(event?.display).toBeUndefined();
  });
});

describe('GoogleProvider declined events', () => {
  it('filters out events where the user has declined the invite', () => {
    const event = fromGoogleEvent({
      id: 'google-event-1',
      summary: 'Declined Event',
      start: { dateTime: '2026-06-15T10:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      end: { dateTime: '2026-06-15T11:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      attendees: [
        { self: true, responseStatus: 'declined' },
        { self: false, responseStatus: 'accepted' }
      ]
    });

    expect(event).toBeNull();
  });

  it('keeps events where the user has accepted or not responded', () => {
    const event1 = fromGoogleEvent({
      id: 'google-event-1',
      summary: 'Accepted Event',
      start: { dateTime: '2026-06-15T10:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      end: { dateTime: '2026-06-15T11:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      attendees: [{ self: true, responseStatus: 'accepted' }]
    });
    expect(event1).not.toBeNull();
    expect(event1?.title).toBe('Accepted Event');

    const event2 = fromGoogleEvent({
      id: 'google-event-2',
      summary: 'Needs Action Event',
      start: { dateTime: '2026-06-15T10:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      end: { dateTime: '2026-06-15T11:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      attendees: [{ self: true, responseStatus: 'needsAction' }]
    });
    expect(event2).not.toBeNull();
    expect(event2?.title).toBe('Needs Action Event');
  });

  it('keeps events with other declined attendees but user has not declined', () => {
    const event = fromGoogleEvent({
      id: 'google-event-1',
      summary: 'Other Declined Event',
      start: { dateTime: '2026-06-15T10:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      end: { dateTime: '2026-06-15T11:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      attendees: [
        { self: false, responseStatus: 'declined' },
        { self: true, responseStatus: 'accepted' }
      ]
    });
    expect(event).not.toBeNull();
    expect(event?.title).toBe('Other Declined Event');
  });
});

describe('GoogleProvider conference mapping', () => {
  it('maps conferenceData to location if location is empty', () => {
    const event = fromGoogleEvent({
      id: 'google-event-1',
      summary: 'Google Meet Event',
      start: { dateTime: '2026-06-15T10:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      end: { dateTime: '2026-06-15T11:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      location: '',
      description: 'Meet description',
      conferenceData: {
        entryPoints: [{ entryPointType: 'video', uri: 'https://meet.google.com/abc-def-ghi' }]
      }
    });

    expect(event?.location).toBe('https://meet.google.com/abc-def-ghi');
    expect(event?.description).toBe('Meet description');
  });

  it('appends conferenceData to description if location is not empty', () => {
    const event = fromGoogleEvent({
      id: 'google-event-1',
      summary: 'Google Meet Event',
      start: { dateTime: '2026-06-15T10:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      end: { dateTime: '2026-06-15T11:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      location: 'Room 101',
      description: 'Meet description',
      conferenceData: {
        entryPoints: [{ entryPointType: 'video', uri: 'https://meet.google.com/abc-def-ghi' }]
      }
    });

    expect(event?.location).toBe('Room 101');
    expect(event?.description).toBe(
      'Meet description\n\nmeeting URL: https://meet.google.com/abc-def-ghi'
    );
  });
});

describe('GoogleProvider deleted recurring instances', () => {
  it('requests cancelled instances from Google Calendar', async () => {
    const plugin = {
      app: {
        vault: {
          getAbstractFileByPath: jest.fn()
        },
        metadataCache: {
          getFileCache: jest.fn(),
          on: jest.fn(),
          offref: jest.fn()
        }
      }
    } as unknown as FullCalendarPlugin;
    const provider = new GoogleProvider(
      {
        id: 'google_1',
        name: 'Google Calendar',
        calendarId: 'primary'
      },
      plugin
    );

    jest.spyOn(provider['authManager'], 'getTokenForSource').mockResolvedValue('token');
    PluginState.getSettings = jest.fn().mockReturnValue({ displayTimezone: 'UTC' });
    const requestMock = jest.mocked(makeAuthenticatedRequest);
    requestMock.mockResolvedValue({ items: [] });

    await provider.getEvents({
      start: new Date('2026-08-01T00:00:00Z'),
      end: new Date('2026-09-01T00:00:00Z')
    });

    const requestUrl = requestMock.mock.calls[0]?.[1];
    expect(requestUrl).toBeDefined();
    expect(new URL(requestUrl || '').searchParams.get('showDeleted')).toBe('true');
  });
});

describe('GoogleProvider updateEvent', () => {
  function makeProvider() {
    const plugin = {
      app: {
        vault: { getAbstractFileByPath: jest.fn() },
        metadataCache: { getFileCache: jest.fn(), on: jest.fn(), offref: jest.fn() }
      }
    } as unknown as FullCalendarPlugin;
    const provider = new GoogleProvider(
      { id: 'google_1', name: 'Google Calendar', calendarId: 'primary' },
      plugin
    );
    jest.spyOn(provider['authManager'], 'getTokenForSource').mockResolvedValue('token');
    return provider;
  }

  const baseEvent = {
    title: 'Event',
    type: 'single',
    date: '2026-06-15',
    endDate: null,
    allDay: false,
    startTime: '10:00',
    endTime: '11:00'
  } as OFCEvent;

  const requestMock = jest.mocked(makeAuthenticatedRequest);

  beforeEach(() => {
    requestMock.mockReset();
  });

  it('PATCHes instead of PUTting, so fields we do not model are left alone', async () => {
    const provider = makeProvider();
    requestMock.mockResolvedValue(true);

    await provider.updateEvent({ persistentId: 'event-1' }, baseEvent, {
      ...baseEvent,
      title: 'Renamed'
    });

    expect(requestMock).toHaveBeenCalledTimes(1);
    const [, , method] = requestMock.mock.calls[0];
    expect(method).toBe('PATCH');
  });

  it('omits extendedProperties from the PATCH body when the display mode is unchanged', async () => {
    const provider = makeProvider();
    requestMock.mockResolvedValue(true);

    await provider.updateEvent(
      { persistentId: 'event-1' },
      { ...baseEvent, display: 'background' },
      { ...baseEvent, display: 'background', title: 'Renamed' }
    );

    // No GET should be needed either, since we have nothing to merge.
    expect(requestMock).toHaveBeenCalledTimes(1);
    const [, , method, body] = requestMock.mock.calls[0];
    expect(method).toBe('PATCH');
    expect(body).not.toHaveProperty('extendedProperties');
  });

  it('merges its own key into the current private map instead of overwriting it, when the display mode changes', async () => {
    const provider = makeProvider();
    requestMock.mockResolvedValueOnce({
      extendedProperties: {
        private: { someOtherIntegrationsKey: 'do-not-touch-me', ofcDisplay: 'background' }
      }
    });
    requestMock.mockResolvedValueOnce(true);

    await provider.updateEvent(
      { persistentId: 'event-1' },
      { ...baseEvent, display: 'background' },
      { ...baseEvent, display: 'block' }
    );

    expect(requestMock).toHaveBeenCalledTimes(2);
    const [, , getMethod] = requestMock.mock.calls[0];
    expect(getMethod).toBe('GET');

    const [, , patchMethod, body] = requestMock.mock.calls[1];
    expect(patchMethod).toBe('PATCH');
    expect(body).toMatchObject({
      extendedProperties: {
        private: { someOtherIntegrationsKey: 'do-not-touch-me', ofcDisplay: 'block' }
      }
    });
  });
  it('deletes ofcDisplay via null on PATCH when clearing a stored display mode', async () => {
    const provider = makeProvider();
    requestMock.mockResolvedValueOnce({
      extendedProperties: {
        private: { someOtherIntegrationsKey: 'do-not-touch-me', ofcDisplay: 'background' }
      }
    });
    requestMock.mockResolvedValueOnce(true);

    await provider.updateEvent(
      { persistentId: 'event-1' },
      { ...baseEvent, display: 'background' },
      { ...baseEvent, display: undefined }
    );

    expect(requestMock).toHaveBeenCalledTimes(2);
    expect(requestMock.mock.calls[1][3]).toMatchObject({
      extendedProperties: {
        private: { someOtherIntegrationsKey: 'do-not-touch-me', ofcDisplay: null }
      }
    });
  });

  describe('recurring series (#462)', () => {
    const master = {
      title: 'Weekly',
      type: 'rrule',
      uid: 'master_1',
      startDate: '2026-12-04',
      endDate: null,
      rrule: 'FREQ=WEEKLY;BYDAY=FR',
      skipDates: [],
      allDay: false,
      startTime: '10:00',
      endTime: '11:00',
      timezone: 'Europe/Prague'
    } as OFCEvent;

    it('cancels an occurrence via instances lookup + DELETE instead of inserting with recurringEventId', async () => {
      const provider = makeProvider();
      requestMock.mockResolvedValueOnce({
        items: [
          {
            id: 'master_1_20261211T090000Z',
            recurringEventId: 'master_1',
            originalStartTime: { dateTime: '2026-12-11T10:00:00+01:00', timeZone: 'Europe/Prague' }
          }
        ]
      });
      requestMock.mockResolvedValueOnce(true);

      await provider.updateEvent({ persistentId: 'master_1' }, master, {
        ...master,
        skipDates: ['2026-12-11']
      } as OFCEvent);

      expect(requestMock).toHaveBeenCalledTimes(2);
      const [, lookupUrl, lookupMethod] = requestMock.mock.calls[0];
      expect(lookupMethod).toBe('GET');
      const parsed = new URL(lookupUrl);
      expect(parsed.pathname).toContain('/events/master_1/instances');
      expect(DateTime.fromISO(parsed.searchParams.get('originalStart') || '').toMillis()).toBe(
        DateTime.fromISO('2026-12-11T10:00:00+01:00').toMillis()
      );
      const [, deleteUrl, deleteMethod, deleteBody] = requestMock.mock.calls[1];
      expect(deleteMethod).toBe('DELETE');
      expect(deleteUrl).toMatch(/\/events\/master_1_20261211T090000Z$/);
      expect(deleteBody).toBeUndefined();
      expect(requestMock.mock.calls.some(([, , method]) => method === 'POST')).toBe(false);
    });

    it('treats an occurrence already excluded on the server (e.g. EXDATE from a PIM client) as cancelled', async () => {
      const provider = makeProvider();
      requestMock.mockResolvedValueOnce({ items: [] });

      await expect(
        provider.updateEvent({ persistentId: 'master_1' }, master, {
          ...master,
          skipDates: ['2026-12-11']
        } as OFCEvent)
      ).resolves.toBeNull();

      expect(requestMock).toHaveBeenCalledTimes(1);
      expect(requestMock.mock.calls[0][2]).toBe('GET');
    });

    it('omits recurrence from the series PATCH when the rule is unchanged, preserving server EXDATEs', async () => {
      const provider = makeProvider();
      requestMock.mockResolvedValue(true);

      await provider.updateEvent({ persistentId: 'master_1' }, master, {
        ...master,
        title: 'Renamed weekly'
      });

      expect(requestMock).toHaveBeenCalledTimes(1);
      const [, , method, body] = requestMock.mock.calls[0];
      expect(method).toBe('PATCH');
      expect(body).not.toHaveProperty('recurrence');
      expect(body).toMatchObject({ summary: 'Renamed weekly' });
    });

    it('carries existing EXDATE/RDATE lines over when the rule changes', async () => {
      const provider = makeProvider();
      requestMock.mockResolvedValueOnce({
        recurrence: [
          'EXDATE;TZID=Europe/Prague:20261211T100000,20261218T100000',
          'RDATE;TZID=Europe/Prague:20261213T100000',
          'RRULE:FREQ=WEEKLY;BYDAY=FR'
        ]
      });
      requestMock.mockResolvedValueOnce(true);

      await provider.updateEvent({ persistentId: 'master_1' }, master, {
        ...master,
        rrule: 'FREQ=WEEKLY;BYDAY=FR;COUNT=10'
      } as OFCEvent);

      expect(requestMock).toHaveBeenCalledTimes(2);
      expect(requestMock.mock.calls[0][2]).toBe('GET');
      const [, , method, body] = requestMock.mock.calls[1];
      expect(method).toBe('PATCH');
      expect((body as { recurrence: string[] }).recurrence).toEqual([
        'RRULE:FREQ=WEEKLY;BYDAY=FR;COUNT=10',
        'EXDATE;TZID=Europe/Prague:20261211T100000,20261218T100000',
        'RDATE;TZID=Europe/Prague:20261213T100000'
      ]);
    });

    it('re-anchors server EXDATEs to the new start time when the series is moved', async () => {
      const provider = makeProvider();
      requestMock.mockResolvedValueOnce({
        recurrence: [
          'RRULE:FREQ=WEEKLY;BYDAY=FR',
          'EXDATE;TZID=Europe/Prague:20261211T100000,20261218T100000'
        ]
      });
      requestMock.mockResolvedValueOnce(true);

      await provider.updateEvent({ persistentId: 'master_1' }, master, {
        ...master,
        startTime: '14:00',
        endTime: '15:00'
      } as OFCEvent);

      const [, , method, body] = requestMock.mock.calls[1];
      expect(method).toBe('PATCH');
      expect((body as { recurrence: string[] }).recurrence).toEqual([
        'RRULE:FREQ=WEEKLY;BYDAY=FR',
        'EXDATE;TZID=Europe/Prague:20261211T140000,20261218T140000'
      ]);
    });

    it('re-emits EXDATEs as VALUE=DATE when a timed series becomes all-day', async () => {
      const provider = makeProvider();
      requestMock.mockResolvedValueOnce({
        recurrence: [
          'RRULE:FREQ=WEEKLY;BYDAY=FR',
          'EXDATE;TZID=Europe/Prague:20261211T100000',
          'RDATE;TZID=Europe/Prague:20261213T100000'
        ]
      });
      requestMock.mockResolvedValueOnce(true);

      await provider.updateEvent({ persistentId: 'master_1' }, master, {
        ...master,
        allDay: true
      });

      const patchCall = requestMock.mock.calls.find(([, , method]) => method === 'PATCH');
      const recurrence = (patchCall?.[3] as { recurrence: string[] }).recurrence;
      expect(recurrence[0]).toMatch(/^RRULE:FREQ=WEEKLY;BYDAY=FR/);
      expect(recurrence.slice(1)).toEqual(['EXDATE;VALUE=DATE:20261211']);
    });

    it('never DELETEs a timed instance whose original slot is on another day', async () => {
      const provider = makeProvider();
      requestMock.mockResolvedValueOnce({
        items: [
          {
            id: 'master_1_20261218T090000Z',
            recurringEventId: 'master_1',
            originalStartTime: { dateTime: '2026-12-18T10:00:00+01:00', timeZone: 'Europe/Prague' }
          }
        ]
      });
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

      await provider.updateEvent({ persistentId: 'master_1' }, master, {
        ...master,
        skipDates: ['2026-12-11']
      } as OFCEvent);

      expect(requestMock).toHaveBeenCalledTimes(1);
      expect(requestMock.mock.calls.some(([, , method]) => method === 'DELETE')).toBe(false);
      expect(warn).toHaveBeenCalled();
      warn.mockRestore();
    });

    it('never DELETEs an all-day exception that was moved onto the target date from another slot', async () => {
      const provider = makeProvider();
      const allDayMaster = {
        ...master,
        allDay: true,
        startTime: undefined,
        endTime: undefined,
        timezone: undefined
      } as unknown as OFCEvent;
      requestMock.mockResolvedValueOnce({
        items: [
          {
            id: 'moved_from_10th',
            recurringEventId: 'master_1',
            originalStartTime: { date: '2026-12-10' },
            start: { date: '2026-12-11' }
          },
          {
            id: 'own_11th',
            recurringEventId: 'master_1',
            originalStartTime: { date: '2026-12-11' },
            start: { date: '2026-12-11' }
          }
        ]
      });
      requestMock.mockResolvedValueOnce(true);

      await provider.updateEvent({ persistentId: 'master_1' }, allDayMaster, {
        ...allDayMaster,
        skipDates: ['2026-12-11']
      } as OFCEvent);

      const [, deleteUrl, deleteMethod] = requestMock.mock.calls[1];
      expect(deleteMethod).toBe('DELETE');
      expect(deleteUrl).toMatch(/\/events\/own_11th$/);
    });

    it('treats 404/410 from the instance DELETE as already cancelled', async () => {
      const provider = makeProvider();
      requestMock.mockResolvedValueOnce({
        items: [
          {
            id: 'master_1_20261211T090000Z',
            recurringEventId: 'master_1',
            originalStartTime: { dateTime: '2026-12-11T10:00:00+01:00', timeZone: 'Europe/Prague' }
          }
        ]
      });
      requestMock.mockRejectedValueOnce(new GoogleApiError('gone', 410));

      await expect(
        provider.updateEvent({ persistentId: 'master_1' }, master, {
          ...master,
          skipDates: ['2026-12-11']
        } as OFCEvent)
      ).resolves.toBeNull();
    });
  });
});

describe('GoogleProvider recurring events serialization and creation', () => {
  function makeProvider() {
    const plugin = {
      app: {
        vault: { getAbstractFileByPath: jest.fn() },
        metadataCache: { getFileCache: jest.fn(), on: jest.fn(), offref: jest.fn() }
      }
    } as unknown as FullCalendarPlugin;
    const provider = new GoogleProvider(
      { id: 'google_1', name: 'Google Calendar', calendarId: 'primary' },
      plugin
    );
    jest.spyOn(provider['authManager'], 'getTokenForSource').mockResolvedValue('token');
    return provider;
  }

  const requestMock = jest.mocked(makeAuthenticatedRequest);

  beforeEach(() => {
    requestMock.mockReset();
  });

  it('serializes an all-day daily recurring event correctly with endRecur', () => {
    const event: OFCEvent = {
      title: 'Daily Meeting',
      type: 'recurring',
      allDay: true,
      startRecur: '2026-10-26',
      endRecur: '2026-11-20',
      fcrDaily: true,
      repeatInterval: 1,
      endDate: null,
      skipDates: []
    };

    const gEvent = toGoogleEvent(event) as Record<string, unknown>;
    expect(gEvent.summary).toBe('Daily Meeting');
    expect(gEvent.start).toEqual({ date: '2026-10-26' });
    expect(gEvent.end).toEqual({ date: '2026-10-27' });
    expect(gEvent.recurrence).toEqual(['RRULE:FREQ=DAILY;UNTIL=20261120']);
  });

  it('serializes an all-day daily recurring event with interval > 1', () => {
    const event: OFCEvent = {
      title: 'Bi-daily Event',
      type: 'recurring',
      allDay: true,
      startRecur: '2026-10-26',
      endRecur: '2026-11-20',
      fcrDaily: true,
      repeatInterval: 2,
      endDate: null,
      skipDates: []
    };

    const gEvent = toGoogleEvent(event) as Record<string, unknown>;
    expect(gEvent.recurrence).toEqual(['RRULE:FREQ=DAILY;INTERVAL=2;UNTIL=20261120']);
  });

  it('serializes a timed daily recurring event correctly without inflating duration to endRecur', () => {
    const event: OFCEvent = {
      title: 'Daily Standup',
      type: 'recurring',
      allDay: false,
      startTime: '09:00',
      endTime: '09:30',
      startRecur: '2026-10-26',
      endRecur: '2026-11-20',
      fcrDaily: true,
      endDate: null,
      skipDates: []
    };

    const gEvent = toGoogleEvent(event) as Record<string, unknown>;
    expect(gEvent.recurrence).toEqual([
      expect.stringMatching(/^RRULE:FREQ=DAILY;UNTIL=\d{8}T\d{6}Z$/)
    ]);
    const startObj = gEvent.start as { dateTime: string };
    const endObj = gEvent.end as { dateTime: string };
    expect(startObj.dateTime).toContain('2026-10-26T09:00');
    expect(endObj.dateTime).toContain('2026-10-26T09:30');
  });

  it('serializes weekly, monthly, and yearly recurring events to Google RRULE', () => {
    const weeklyEvent: OFCEvent = {
      title: 'Weekly Sync',
      type: 'recurring',
      allDay: true,
      startRecur: '2026-10-26',
      daysOfWeek: ['M', 'W', 'F'],
      repeatInterval: 2,
      endDate: null,
      skipDates: []
    };
    expect((toGoogleEvent(weeklyEvent) as Record<string, unknown>).recurrence).toEqual([
      'RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;INTERVAL=2'
    ]);

    const monthlyDayEvent: OFCEvent = {
      title: 'Monthly Rent',
      type: 'recurring',
      allDay: true,
      startRecur: '2026-10-01',
      dayOfMonth: 1,
      endDate: null,
      skipDates: []
    };
    expect((toGoogleEvent(monthlyDayEvent) as Record<string, unknown>).recurrence).toEqual([
      'RRULE:FREQ=MONTHLY;BYMONTHDAY=1'
    ]);

    const monthlyOnTheEvent: OFCEvent = {
      title: 'Monthly First Monday',
      type: 'recurring',
      allDay: true,
      startRecur: '2026-10-05',
      repeatOn: { week: 1, weekday: 1 }, // First Monday
      endDate: null,
      skipDates: []
    };
    expect((toGoogleEvent(monthlyOnTheEvent) as Record<string, unknown>).recurrence).toEqual([
      'RRULE:FREQ=MONTHLY;BYDAY=1MO'
    ]);

    const yearlyEvent: OFCEvent = {
      title: 'Anniversary',
      type: 'recurring',
      allDay: true,
      startRecur: '2026-10-26',
      month: 10,
      dayOfMonth: 26,
      endDate: null,
      skipDates: []
    };
    expect((toGoogleEvent(yearlyEvent) as Record<string, unknown>).recurrence).toEqual([
      'RRULE:FREQ=YEARLY;BYMONTH=10;BYMONTHDAY=26'
    ]);
  });

  it('creates an all-day recurring event via GoogleProvider.createEvent without throwing', async () => {
    const provider = makeProvider();
    requestMock.mockResolvedValueOnce({
      id: 'gcal_recurring_allday_1',
      summary: 'Daily All-Day Event',
      start: { date: '2026-10-26' },
      end: { date: '2026-10-27' },
      recurrence: ['RRULE:FREQ=DAILY;UNTIL=20261120T235959Z'],
      status: 'confirmed'
    });

    const eventToCreate: OFCEvent = {
      title: 'Daily All-Day Event',
      type: 'recurring',
      allDay: true,
      startRecur: '2026-10-26',
      endRecur: '2026-11-20',
      fcrDaily: true,
      repeatInterval: 1,
      endDate: null,
      skipDates: []
    };

    const [createdEvent, location] = await provider.createEvent(eventToCreate);
    expect(location).toBeNull();
    expect(createdEvent.uid).toBe('gcal_recurring_allday_1');
    expect(createdEvent.type).toBe('rrule');
    expect(createdEvent.allDay).toBe(true);
    if (createdEvent.type === 'rrule') {
      expect(createdEvent.startDate).toBe('2026-10-26');
      expect(createdEvent.rrule).toContain('FREQ=DAILY');
    }

    expect(requestMock).toHaveBeenCalledTimes(1);
    const [, url, method, body] = requestMock.mock.calls[0];
    expect(method).toBe('POST');
    expect(url).toContain('https://www.googleapis.com/calendar/v3/calendars/primary/events');
    expect(body).toMatchObject({
      summary: 'Daily All-Day Event',
      start: { date: '2026-10-26' },
      end: { date: '2026-10-27' },
      recurrence: [expect.stringMatching(/^RRULE:FREQ=DAILY/)]
    });
  });

  it('creates an instance override for an all-day recurring event via instances GET + PATCH', async () => {
    const provider = makeProvider();
    requestMock
      .mockResolvedValueOnce({
        items: [
          {
            id: 'master_1_20261028',
            summary: 'Daily All-Day Event',
            start: { date: '2026-10-28' },
            end: { date: '2026-10-29' },
            recurringEventId: 'master_1',
            originalStartTime: { date: '2026-10-28' }
          }
        ]
      })
      .mockResolvedValueOnce({
        id: 'master_1_20261028',
        summary: 'Single Instance Modified',
        start: { date: '2026-10-28' },
        end: { date: '2026-10-29' },
        recurringEventId: 'master_1',
        originalStartTime: { date: '2026-10-28' },
        status: 'confirmed'
      });

    const masterEvent: OFCEvent = {
      uid: 'master_1',
      title: 'Daily All-Day Event',
      type: 'rrule',
      allDay: true,
      startDate: '2026-10-26',
      rrule: 'RRULE:FREQ=DAILY',
      endDate: null,
      skipDates: []
    };

    const overrideEvent: OFCEvent = {
      title: 'Single Instance Modified',
      type: 'single',
      allDay: true,
      date: '2026-10-28',
      endDate: null
    };

    const [createdOverride] = await provider.createInstanceOverride(
      masterEvent,
      '2026-10-28',
      overrideEvent
    );

    expect(createdOverride.uid).toBe('master_1_20261028');
    expect(createdOverride.title).toBe('Single Instance Modified');
    expect(createdOverride.allDay).toBe(true);

    expect(requestMock).toHaveBeenCalledTimes(2);
    expect(requestMock.mock.calls[0][1]).toContain('/events/master_1/instances');
    expect(requestMock.mock.calls[0][2]).toBe('GET');

    const [, patchUrl, method, body] = requestMock.mock.calls[1];
    expect(patchUrl).toContain('/events/master_1_20261028');
    expect(method).toBe('PATCH');
    expect(body).toMatchObject({
      summary: 'Single Instance Modified',
      start: { date: '2026-10-28' },
      end: { date: '2026-10-29' }
    });
    expect(body).not.toHaveProperty('recurringEventId');
    expect(body).not.toHaveProperty('originalStartTime');
  });
});

describe('GoogleProvider task persistence via extendedProperties.private', () => {
  function makeProvider() {
    const plugin = {
      app: {
        vault: { getAbstractFileByPath: jest.fn() },
        metadataCache: { getFileCache: jest.fn(), on: jest.fn(), offref: jest.fn() }
      }
    } as unknown as FullCalendarPlugin;
    const provider = new GoogleProvider(
      { id: 'google_1', name: 'Google Calendar', calendarId: 'primary' },
      plugin
    );
    jest.spyOn(provider['authManager'], 'getTokenForSource').mockResolvedValue('token');
    return provider;
  }

  const baseTimedEvent: OFCEvent = {
    title: 'Design Review',
    type: 'single',
    date: '2026-06-15',
    endDate: null,
    allDay: false,
    startTime: '10:00',
    endTime: '11:00',
    timezone: 'Europe/Amsterdam'
  };

  const requestMock = jest.mocked(makeAuthenticatedRequest);

  beforeEach(() => {
    requestMock.mockReset();
  });

  it('declares taskSupport as optional', () => {
    const provider = makeProvider();
    expect(provider.getCapabilities().taskSupport).toBe('optional');
  });

  it('omits extendedProperties on create for plain non-task events', () => {
    const gEvent = toGoogleEvent(baseTimedEvent) as {
      extendedProperties?: { private?: Record<string, string> };
    };
    expect(gEvent.extendedProperties).toBeUndefined();
  });

  it('round-trips an incomplete single timed task through extendedProperties.private', () => {
    const incompleteTask: OFCEvent = { ...baseTimedEvent, completed: false };
    const gEvent = toGoogleEvent(incompleteTask) as {
      extendedProperties?: { private?: Record<string, string> };
    };

    expect(gEvent.extendedProperties?.private).toEqual({
      ofcIsTask: 'true'
    });

    const parsed = fromGoogleEvent({
      id: 'google-task-1',
      summary: 'Design Review',
      start: { dateTime: '2026-06-15T10:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      end: { dateTime: '2026-06-15T11:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      extendedProperties: gEvent.extendedProperties
    });

    expect(parsed?.type).toBe('single');
    if (parsed?.type === 'single') {
      expect(parsed.completed).toBe(false);
    }
  });

  it('round-trips a completed single task with an ISO timestamp, boolean, and non-ISO completion string', () => {
    const completedAt = '2026-06-15T10:45:00.000+02:00';
    const completedTask: OFCEvent = { ...baseTimedEvent, completed: completedAt };
    const gEvent = toGoogleEvent(completedTask) as {
      extendedProperties?: { private?: Record<string, string> };
    };

    expect(gEvent.extendedProperties?.private).toEqual({
      ofcIsTask: 'true',
      ofcCompleted: completedAt
    });

    const parsed = fromGoogleEvent({
      id: 'google-task-2',
      summary: 'Design Review',
      start: { dateTime: '2026-06-15T10:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      end: { dateTime: '2026-06-15T11:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      extendedProperties: gEvent.extendedProperties
    });

    expect(parsed?.type).toBe('single');
    if (parsed?.type === 'single') {
      expect(parsed.completed).toBe(completedAt);
    }

    const booleanParsed = fromGoogleEvent({
      id: 'google-task-3',
      summary: 'Boolean Task',
      start: { dateTime: '2026-06-15T10:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      end: { dateTime: '2026-06-15T11:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      extendedProperties: { private: { ofcIsTask: 'true', ofcCompleted: 'true' } }
    });
    expect(booleanParsed?.type).toBe('single');
    if (booleanParsed?.type === 'single') {
      expect(booleanParsed.completed).toBe(true);
    }

    // Non-ISO completion strings (e.g. moved from local notes) normalize to 'true' instead of reverting to false.
    const nonIsoTask = toGoogleEvent({ ...baseTimedEvent, completed: 'done' }) as {
      extendedProperties?: { private?: Record<string, string> };
    };
    expect(nonIsoTask.extendedProperties?.private).toEqual({
      ofcIsTask: 'true',
      ofcCompleted: 'true'
    });
    const nonIsoParsed = fromGoogleEvent({
      id: 'google-task-4',
      summary: 'Non-ISO Completed Task',
      start: { dateTime: '2026-06-15T10:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      end: { dateTime: '2026-06-15T11:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      extendedProperties: nonIsoTask.extendedProperties
    });
    expect(nonIsoParsed?.type === 'single' && nonIsoParsed.completed).toBe(true);

    // Literal "false" string normalizes to incomplete (no ofcCompleted key).
    const literalFalseTask = toGoogleEvent({ ...baseTimedEvent, completed: 'false' }) as {
      extendedProperties?: { private?: Record<string, string> };
    };
    expect(literalFalseTask.extendedProperties?.private).toEqual({
      ofcIsTask: 'true'
    });
  });

  it('ignores malformed or stray private task properties defensively', () => {
    const strayCompleted = fromGoogleEvent({
      id: 'google-stray-1',
      summary: 'Plain Event',
      start: { dateTime: '2026-06-15T10:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      end: { dateTime: '2026-06-15T11:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      extendedProperties: { private: { ofcCompleted: '2026-06-15T10:45:00Z' } }
    });
    expect(strayCompleted?.type === 'single' && strayCompleted.completed).toBeUndefined();

    const invalidCompleted = fromGoogleEvent({
      id: 'google-invalid-1',
      summary: 'Task With Bad Timestamp',
      start: { dateTime: '2026-06-15T10:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      end: { dateTime: '2026-06-15T11:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      extendedProperties: { private: { ofcIsTask: 'true', ofcCompleted: 'not-a-timestamp' } }
    });
    expect(invalidCompleted?.type === 'single' && invalidCompleted.completed).toBe(false);
  });

  it('round-trips a recurring Google event marked as a task', () => {
    const recurringTask: OFCEvent = {
      title: 'Weekly Standup Checklist',
      type: 'rrule',
      allDay: false,
      startDate: '2026-06-15',
      startTime: '09:00',
      endTime: '09:30',
      rrule: 'RRULE:FREQ=WEEKLY;BYDAY=MO',
      skipDates: [],
      endDate: null,
      isTask: true
    };
    const gEvent = toGoogleEvent(recurringTask) as {
      extendedProperties?: { private?: Record<string, string> };
    };

    expect(gEvent.extendedProperties?.private).toEqual({
      ofcIsTask: 'true'
    });

    const parsed = fromGoogleEvent({
      id: 'google-rrule-task',
      summary: 'Weekly Standup Checklist',
      start: { dateTime: '2026-06-15T09:00:00+02:00', timeZone: 'Europe/Amsterdam' },
      end: { dateTime: '2026-06-15T09:30:00+02:00', timeZone: 'Europe/Amsterdam' },
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO'],
      extendedProperties: gEvent.extendedProperties
    });

    expect(parsed?.type).toBe('rrule');
    if (parsed?.type === 'rrule') {
      expect(parsed.isTask).toBe(true);
    }
  });

  it('PATCHes extendedProperties.private when turning an event into a task and preserves third-party keys', async () => {
    const provider = makeProvider();
    requestMock.mockResolvedValueOnce({
      extendedProperties: {
        private: { externalIntegrationKey: 'keep-me', ofcDisplay: 'background' }
      }
    });
    requestMock.mockResolvedValueOnce(true);

    await provider.updateEvent(
      { persistentId: 'event-1' },
      { ...baseTimedEvent, display: 'background' },
      { ...baseTimedEvent, display: 'background', completed: false }
    );

    expect(requestMock).toHaveBeenCalledTimes(2);
    expect(requestMock.mock.calls[0][2]).toBe('GET');
    expect(requestMock.mock.calls[1][2]).toBe('PATCH');
    expect(requestMock.mock.calls[1][3]).toMatchObject({
      extendedProperties: {
        private: {
          externalIntegrationKey: 'keep-me',
          ofcDisplay: 'background',
          ofcIsTask: 'true'
        }
      }
    });
    expect(
      (
        requestMock.mock.calls[1][3] as {
          extendedProperties?: { private?: Record<string, unknown> };
        }
      ).extendedProperties?.private
    ).not.toHaveProperty('ofcCompleted');
  });

  it('PATCHes ofcCompleted to null while keeping ofcIsTask when unchecking a completed single task', async () => {
    const provider = makeProvider();
    requestMock.mockResolvedValueOnce({
      extendedProperties: {
        private: {
          ofcIsTask: 'true',
          ofcCompleted: '2026-06-15T10:45:00Z'
        }
      }
    });
    requestMock.mockResolvedValueOnce(true);

    await provider.updateEvent(
      { persistentId: 'event-1' },
      { ...baseTimedEvent, completed: '2026-06-15T10:45:00Z' },
      { ...baseTimedEvent, completed: false }
    );

    expect(requestMock).toHaveBeenCalledTimes(2);
    expect(requestMock.mock.calls[1][3]).toMatchObject({
      extendedProperties: {
        private: {
          ofcIsTask: 'true',
          ofcCompleted: null
        }
      }
    });
  });

  it('preserves task keys when only display mode changes on a Google task', async () => {
    const provider = makeProvider();
    const completedAt = '2026-06-15T10:45:00Z';
    requestMock.mockResolvedValueOnce({
      extendedProperties: {
        private: {
          ofcIsTask: 'true',
          ofcCompleted: completedAt
        }
      }
    });
    requestMock.mockResolvedValueOnce(true);

    await provider.updateEvent(
      { persistentId: 'event-1' },
      { ...baseTimedEvent, completed: completedAt },
      { ...baseTimedEvent, completed: completedAt, display: 'background' }
    );

    expect(requestMock).toHaveBeenCalledTimes(2);
    expect(requestMock.mock.calls[1][3]).toMatchObject({
      extendedProperties: {
        private: {
          ofcIsTask: 'true',
          ofcCompleted: completedAt,
          ofcDisplay: 'background'
        }
      }
    });
  });

  it('deletes ofcIsTask and ofcCompleted via null PATCH values when removing checkbox', async () => {
    const provider = makeProvider();
    requestMock.mockResolvedValueOnce({
      extendedProperties: {
        private: {
          externalIntegrationKey: 'keep-me',
          ofcIsTask: 'true',
          ofcCompleted: '2026-06-15T10:45:00Z'
        }
      }
    });
    requestMock.mockResolvedValueOnce(true);

    await provider.updateEvent(
      { persistentId: 'event-1' },
      { ...baseTimedEvent, completed: '2026-06-15T10:45:00Z' },
      { ...baseTimedEvent, completed: null }
    );

    expect(requestMock).toHaveBeenCalledTimes(2);
    expect(requestMock.mock.calls[1][3]).toMatchObject({
      extendedProperties: {
        private: {
          externalIntegrationKey: 'keep-me',
          ofcIsTask: null,
          ofcCompleted: null
        }
      }
    });
  });

  it('strips recurringEventId and originalStartTime when PATCHing an existing rescheduled override', async () => {
    const provider = makeProvider();
    requestMock.mockResolvedValueOnce({
      extendedProperties: { private: { ofcIsTask: 'true' } }
    });
    requestMock.mockResolvedValueOnce(true);

    const existingOverride: OFCEvent = {
      ...baseTimedEvent,
      uid: 'override_1',
      recurringEventId: 'master_1',
      date: '2026-06-16',
      startTime: '14:00',
      endTime: '15:00',
      completed: false
    };

    await provider.updateEvent({ persistentId: 'override_1' }, existingOverride, {
      ...existingOverride,
      completed: '2026-06-16T15:00:00Z'
    });

    expect(requestMock).toHaveBeenCalledTimes(2);
    const patchBody = requestMock.mock.calls[1][3] as Record<string, unknown>;
    expect(patchBody).not.toHaveProperty('recurringEventId');
    expect(patchBody).not.toHaveProperty('originalStartTime');
    expect(patchBody).toMatchObject({
      extendedProperties: {
        private: { ofcIsTask: 'true', ofcCompleted: '2026-06-16T15:00:00Z' }
      }
    });
  });

  it('skips GET and omits extendedProperties when editing a task without changing task or display state', async () => {
    const provider = makeProvider();
    requestMock.mockResolvedValueOnce(true);

    await provider.updateEvent(
      { persistentId: 'event-1' },
      { ...baseTimedEvent, completed: false },
      { ...baseTimedEvent, completed: false, title: 'Renamed Task' }
    );

    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(requestMock.mock.calls[0][2]).toBe('PATCH');
    expect(requestMock.mock.calls[0][3]).not.toHaveProperty('extendedProperties');
  });

  it('uses the event timezone and official instances GET + PATCH when creating a timed recurring task override', async () => {
    const provider = makeProvider();
    const completedAt = '2026-06-22T09:15:00.000Z';
    requestMock
      .mockResolvedValueOnce({
        items: [
          {
            id: 'master_task_ny_20260622T130000Z',
            summary: 'NY Standup',
            start: { dateTime: '2026-06-22T09:00:00-04:00', timeZone: 'America/New_York' },
            end: { dateTime: '2026-06-22T09:30:00-04:00', timeZone: 'America/New_York' },
            recurringEventId: 'master_task_ny',
            originalStartTime: {
              dateTime: '2026-06-22T09:00:00-04:00',
              timeZone: 'America/New_York'
            },
            extendedProperties: {
              private: { externalIntegrationKey: 'keep-me', ofcIsTask: 'true' }
            }
          }
        ]
      })
      .mockResolvedValueOnce({
        id: 'master_task_ny_20260622T130000Z',
        summary: 'NY Standup',
        start: { dateTime: '2026-06-22T09:00:00-04:00', timeZone: 'America/New_York' },
        end: { dateTime: '2026-06-22T09:30:00-04:00', timeZone: 'America/New_York' },
        recurringEventId: 'master_task_ny',
        originalStartTime: {
          dateTime: '2026-06-22T09:00:00-04:00',
          timeZone: 'America/New_York'
        },
        status: 'confirmed',
        extendedProperties: {
          private: {
            externalIntegrationKey: 'keep-me',
            ofcIsTask: 'true',
            ofcCompleted: completedAt
          }
        }
      });

    const masterEvent: OFCEvent = {
      uid: 'master_task_ny',
      title: 'NY Standup',
      type: 'rrule',
      allDay: false,
      startDate: '2026-06-15',
      startTime: '09:00',
      endTime: '09:30',
      timezone: 'America/New_York',
      rrule: 'RRULE:FREQ=WEEKLY',
      endDate: null,
      skipDates: [],
      isTask: true
    };

    const [createdOverride] = await provider.createInstanceOverride(masterEvent, '2026-06-22', {
      title: 'NY Standup',
      type: 'single',
      allDay: false,
      date: '2026-06-22',
      startTime: '09:00',
      endTime: '09:30',
      timezone: 'America/New_York',
      endDate: null,
      completed: completedAt
    });

    expect(requestMock).toHaveBeenCalledTimes(2);
    const instancesUrl = new URL(requestMock.mock.calls[0][1]);
    expect(instancesUrl.pathname).toContain('/events/master_task_ny/instances');
    expect(instancesUrl.searchParams.get('originalStart')).toBe('2026-06-22T09:00:00.000-04:00');
    expect(requestMock.mock.calls[0][2]).toBe('GET');

    const [, patchUrl, patchMethod, patchBody] = requestMock.mock.calls[1] as [
      string,
      string,
      string,
      {
        start: { dateTime: string; timeZone: string };
        end: { dateTime: string; timeZone: string };
        extendedProperties?: { private?: Record<string, string | null> };
      }
    ];
    expect(patchUrl).toContain('/events/master_task_ny_20260622T130000Z');
    expect(patchMethod).toBe('PATCH');
    expect(patchBody.start.dateTime).toBe('2026-06-22T09:00:00.000-04:00');
    expect(patchBody.end.dateTime).toBe('2026-06-22T09:30:00.000-04:00');
    expect(patchBody.extendedProperties?.private).toEqual({
      externalIntegrationKey: 'keep-me',
      ofcIsTask: 'true',
      ofcCompleted: completedAt
    });
    expect(createdOverride.type === 'single' && createdOverride.completed).toBe(completedAt);
  });

  it('preserves timezone on timed Google events lacking start.timeZone so toggling task does not shift time', () => {
    const parsed = fromGoogleEvent({
      id: 'utc-no-tz',
      summary: 'UTC Call',
      start: { dateTime: '2026-06-15T14:00:00Z' },
      end: { dateTime: '2026-06-15T15:00:00Z' }
    });
    expect(parsed).not.toBeNull();
    expect(parsed?.timezone).toBe('UTC');
    if (parsed && parsed.type === 'single' && !parsed.allDay) {
      expect(parsed.startTime).toBe('14:00');
      const serialized = toGoogleEvent({ ...parsed, completed: false }) as {
        start: { dateTime: string; timeZone: string };
      };
      expect(serialized.start.dateTime).toBe('2026-06-15T14:00:00.000Z');
      expect(serialized.start.timeZone).toBe('UTC');
    }
  });

  it('computes skipDates in the override offset/master timezone for evening overrides without shifting to next UTC day', async () => {
    const provider = makeProvider();
    PluginState.getSettings = jest.fn().mockReturnValue({ displayTimezone: 'America/New_York' });
    requestMock.mockResolvedValueOnce({
      items: [
        {
          id: 'evening_master',
          summary: 'Evening Wind-down',
          start: { dateTime: '2026-06-15T21:00:00-04:00', timeZone: 'America/New_York' },
          end: { dateTime: '2026-06-15T22:00:00-04:00', timeZone: 'America/New_York' },
          recurrence: ['RRULE:FREQ=WEEKLY'],
          extendedProperties: { private: { ofcIsTask: 'true' } }
        },
        {
          id: 'evening_override',
          summary: 'Evening Wind-down',
          recurringEventId: 'evening_master',
          // Omitted originalStartTime.timeZone, explicit -04:00 offset -> must stay 2026-06-22, NOT 2026-06-23!
          originalStartTime: { dateTime: '2026-06-22T21:00:00-04:00' },
          start: { dateTime: '2026-06-22T21:00:00-04:00', timeZone: 'America/New_York' },
          end: { dateTime: '2026-06-22T22:00:00-04:00', timeZone: 'America/New_York' },
          extendedProperties: {
            private: { ofcIsTask: 'true', ofcCompleted: '2026-06-22T21:30:00-04:00' }
          }
        }
      ]
    });

    const events = await provider.getEvents();
    const master = events.find(([e]) => e.uid === 'evening_master')?.[0];
    expect(master?.type).toBe('rrule');
    if (master?.type === 'rrule') {
      expect(master.skipDates).toContain('2026-06-22');
      expect(master.skipDates).not.toContain('2026-06-23');
    }
  });

  it('restores both recurring task master and completed override together via getEvents()', async () => {
    const provider = makeProvider();
    PluginState.getSettings = jest.fn().mockReturnValue({ displayTimezone: 'UTC' });
    const completedAt = '2026-06-22T10:00:00.000Z';
    requestMock.mockResolvedValueOnce({
      items: [
        {
          id: 'master_task_1',
          summary: 'Weekly Checklist',
          start: { date: '2026-06-15' },
          end: { date: '2026-06-16' },
          recurrence: ['RRULE:FREQ=WEEKLY'],
          extendedProperties: { private: { ofcIsTask: 'true' } }
        },
        {
          id: 'override_task_1',
          summary: 'Weekly Checklist',
          recurringEventId: 'master_task_1',
          originalStartTime: { date: '2026-06-22' },
          start: { date: '2026-06-22' },
          end: { date: '2026-06-23' },
          extendedProperties: { private: { ofcIsTask: 'true', ofcCompleted: completedAt } }
        }
      ]
    });

    const events = await provider.getEvents();
    expect(events).toHaveLength(2);
    const master = events.find(([e]) => e.uid === 'master_task_1')?.[0];
    const override = events.find(([e]) => e.uid === 'override_task_1')?.[0];

    expect(master?.type).toBe('rrule');
    if (master?.type === 'rrule') {
      expect(master.isTask).toBe(true);
      expect(master.skipDates).toContain('2026-06-22');
    }
    expect(override?.type).toBe('single');
    if (override?.type === 'single') {
      expect(override.completed).toBe(completedAt);
    }
  });
});

describe('Google Calendar timed <-> all-day PATCH transitions and RRULE UNTIL normalization (#454)', () => {
  function makeProvider() {
    const plugin = {
      app: {
        vault: { getAbstractFileByPath: jest.fn() },
        metadataCache: { getFileCache: jest.fn(), on: jest.fn(), offref: jest.fn() }
      }
    } as unknown as FullCalendarPlugin;
    const provider = new GoogleProvider(
      { id: 'google_1', name: 'Google Calendar', calendarId: 'primary' },
      plugin
    );
    jest.spyOn(provider['authManager'], 'getTokenForSource').mockResolvedValue('token');
    return provider;
  }

  const requestMock = jest.mocked(makeAuthenticatedRequest);

  beforeEach(() => {
    requestMock.mockReset();
  });

  it('keeps POST payloads (toGoogleEvent) free of null keys while PATCH payloads (toGoogleEventPatch) nullify opposing fields', () => {
    const timedEvent: OFCEvent = {
      title: 'Evening Call',
      type: 'single',
      date: '2026-06-15',
      endDate: null,
      allDay: false,
      startTime: '23:00',
      endTime: '23:30',
      timezone: 'UTC'
    };
    const allDayEvent: OFCEvent = {
      title: 'Evening Call',
      type: 'single',
      date: '2026-06-15',
      endDate: null,
      allDay: true
    };

    const postTimed = toGoogleEvent(timedEvent) as Record<string, Record<string, unknown>>;
    expect(postTimed.start).not.toHaveProperty('date');
    expect(postTimed.end).not.toHaveProperty('date');

    const postAllDay = toGoogleEvent(allDayEvent) as Record<string, Record<string, unknown>>;
    expect(postAllDay.start).not.toHaveProperty('dateTime');
    expect(postAllDay.start).not.toHaveProperty('timeZone');

    const patchTimed = toGoogleEventPatch(timedEvent) as Record<string, Record<string, unknown>>;
    expect(patchTimed.start).toEqual({
      date: null,
      dateTime: '2026-06-15T23:00:00.000Z',
      timeZone: 'UTC'
    });
    expect(patchTimed.end).toEqual({
      date: null,
      dateTime: '2026-06-15T23:30:00.000Z',
      timeZone: 'UTC'
    });

    const patchAllDay = toGoogleEventPatch(allDayEvent) as Record<string, Record<string, unknown>>;
    expect(patchAllDay.start).toEqual({
      date: '2026-06-15',
      dateTime: null,
      timeZone: null
    });
    expect(patchAllDay.end).toEqual({
      date: '2026-06-16',
      dateTime: null,
      timeZone: null
    });
  });

  it('sends explicit dateTime: null and timeZone: null when switching a timed event to all-day via updateEvent', async () => {
    const provider = makeProvider();
    requestMock.mockResolvedValue(true);

    const oldEvent: OFCEvent = {
      uid: 'evt_timed_1',
      title: 'Late Sync',
      type: 'single',
      date: '2026-06-15',
      endDate: null,
      allDay: false,
      startTime: '23:00',
      endTime: '23:30',
      timezone: 'UTC'
    };
    const newEvent: OFCEvent = {
      uid: 'evt_timed_1',
      title: 'Late Sync',
      type: 'single',
      date: '2026-06-15',
      endDate: null,
      allDay: true
    };

    await provider.updateEvent({ persistentId: 'evt_timed_1' }, oldEvent, newEvent);

    expect(requestMock).toHaveBeenCalledTimes(1);
    const [, , method, body] = requestMock.mock.calls[0];
    expect(method).toBe('PATCH');
    expect(body).toMatchObject({
      start: { date: '2026-06-15', dateTime: null, timeZone: null },
      end: { date: '2026-06-16', dateTime: null, timeZone: null }
    });
  });

  it('sends explicit date: null when switching an all-day event to timed (including overnight endDate) via updateEvent', async () => {
    const provider = makeProvider();
    requestMock.mockResolvedValue(true);

    const oldEvent: OFCEvent = {
      uid: 'evt_allday_1',
      title: 'Deploy Window',
      type: 'single',
      date: '2026-06-15',
      endDate: null,
      allDay: true
    };
    const newEvent: OFCEvent = {
      uid: 'evt_allday_1',
      title: 'Deploy Window',
      type: 'single',
      date: '2026-06-15',
      endDate: '2026-06-16',
      allDay: false,
      startTime: '23:58',
      endTime: '00:58',
      timezone: 'UTC'
    };

    await provider.updateEvent({ persistentId: 'evt_allday_1' }, oldEvent, newEvent);

    expect(requestMock).toHaveBeenCalledTimes(1);
    const [, , method, body] = requestMock.mock.calls[0];
    expect(method).toBe('PATCH');
    expect(body).toMatchObject({
      start: { date: null, dateTime: '2026-06-15T23:58:00.000Z', timeZone: 'UTC' },
      end: { date: null, dateTime: '2026-06-16T00:58:00.000Z', timeZone: 'UTC' }
    });
  });

  it('normalizes RRULE UNTIL between DATE and UTC DATE-TIME when switching recurring Google events', async () => {
    expect(normalizeGoogleRRuleUntil('RRULE:FREQ=WEEKLY;UNTIL=20261231T235959Z', true)).toBe(
      'RRULE:FREQ=WEEKLY;UNTIL=20261231'
    );
    expect(normalizeGoogleRRuleUntil('RRULE:FREQ=WEEKLY;UNTIL=20261231', false)).toBe(
      'RRULE:FREQ=WEEKLY;UNTIL=20261231T235959Z'
    );

    const provider = makeProvider();
    requestMock.mockResolvedValue(true);

    const oldMaster: OFCEvent = {
      uid: 'rec_1',
      title: 'Standup',
      type: 'rrule',
      startDate: '2026-06-15',
      endDate: null,
      allDay: false,
      startTime: '09:00',
      endTime: '09:30',
      timezone: 'UTC',
      rrule: 'RRULE:FREQ=WEEKLY;UNTIL=20261231T235959Z',
      skipDates: []
    };
    const newMaster: OFCEvent = {
      uid: 'rec_1',
      title: 'Standup',
      type: 'rrule',
      startDate: '2026-06-15',
      endDate: null,
      allDay: true,
      rrule: 'RRULE:FREQ=WEEKLY;UNTIL=20261231T235959Z',
      skipDates: []
    };

    await provider.updateEvent({ persistentId: 'rec_1' }, oldMaster, newMaster);

    // Timing changed, so the server recurrence is read first (GET) to carry EXDATEs over.
    const [, , , body] = requestMock.mock.calls.find(([, , method]) => method === 'PATCH') ?? [];
    expect(body).toMatchObject({
      start: { date: '2026-06-15', dateTime: null, timeZone: null },
      end: { date: '2026-06-16', dateTime: null, timeZone: null },
      recurrence: ['RRULE:FREQ=WEEKLY;UNTIL=20261231']
    });
  });

  it('rolls end date forward defensively when a legacy overnight timed event has no explicit endDate', () => {
    const legacyOvernight: OFCEvent = {
      title: 'Night Shift',
      type: 'single',
      date: '2026-06-15',
      endDate: null,
      allDay: false,
      startTime: '23:30',
      endTime: '00:30',
      timezone: 'UTC'
    };

    const gEvent = toGoogleEvent(legacyOvernight) as Record<string, Record<string, unknown>>;
    expect(gEvent.start.dateTime).toBe('2026-06-15T23:30:00.000Z');
    expect(gEvent.end.dateTime).toBe('2026-06-16T00:30:00.000Z');

    // Also guards when endDate === startDate explicitly
    const sameDayOvernight = toGoogleEvent({
      ...legacyOvernight,
      endDate: '2026-06-15'
    }) as Record<string, Record<string, unknown>>;
    expect(sameDayOvernight.end.dateTime).toBe('2026-06-16T00:30:00.000Z');
  });

  it('converts UTC UNTIL into event timezone for all-day conversion and handles floating/middle/lowercase UNTIL', () => {
    // 2027-01-01T07:59:59Z is 2026-12-31 23:59:59 in America/Los_Angeles (UTC-8) -> must stay 20261231
    expect(
      normalizeGoogleRRuleUntil(
        'RRULE:FREQ=WEEKLY;UNTIL=20270101T075959Z;BYDAY=MO',
        true,
        'America/Los_Angeles'
      )
    ).toBe('RRULE:FREQ=WEEKLY;UNTIL=20261231;BYDAY=MO');

    // 2026-12-30T23:00:00Z is 2026-12-31 08:00:00 in Asia/Tokyo (UTC+9) -> must be 20261231
    expect(
      normalizeGoogleRRuleUntil('RRULE:FREQ=DAILY;until=20261230T230000Z', true, 'Asia/Tokyo')
    ).toBe('RRULE:FREQ=DAILY;UNTIL=20261231');

    // Floating DATE-TIME UNTIL on timed event -> converted to UTC with Z
    expect(
      normalizeGoogleRRuleUntil('RRULE:FREQ=DAILY;UNTIL=20261231T180000', false, 'America/New_York')
    ).toBe('RRULE:FREQ=DAILY;UNTIL=20261231T230000Z');

    // Multi-day timed event with omitted endTime preserves endDate instead of collapsing to startDate + 1h
    const multiDayNoEndTime = toGoogleEvent({
      title: 'Multi-day Seminar',
      type: 'single',
      date: '2026-06-15',
      endDate: '2026-06-17',
      allDay: false,
      startTime: '09:00',
      endTime: null,
      timezone: 'UTC'
    }) as Record<string, Record<string, unknown>>;
    expect(multiDayNoEndTime.end.dateTime).toBe('2026-06-17T09:00:00.000Z');
  });

  it('uses oldEventData.timezone when converting a timed rrule event to all-day via updateEvent', async () => {
    const provider = makeProvider();
    requestMock.mockResolvedValue(true);

    const oldMaster: OFCEvent = {
      uid: 'rec_la',
      title: 'LA Weekly',
      type: 'rrule',
      startDate: '2026-06-15',
      endDate: null,
      allDay: false,
      startTime: '21:00',
      endTime: '22:00',
      timezone: 'America/Los_Angeles',
      rrule: 'rrule:FREQ=WEEKLY;UNTIL=20270101T075959Z',
      skipDates: []
    };
    const newMaster: OFCEvent = {
      uid: 'rec_la',
      title: 'LA Weekly',
      type: 'rrule',
      startDate: '2026-06-15',
      endDate: null,
      allDay: true,
      rrule: 'rrule:FREQ=WEEKLY;UNTIL=20270101T075959Z',
      skipDates: []
    };

    await provider.updateEvent({ persistentId: 'rec_la' }, oldMaster, newMaster);

    const [, , , body] = requestMock.mock.calls.find(([, , method]) => method === 'PATCH') ?? [];
    expect(body).toMatchObject({
      recurrence: ['RRULE:FREQ=WEEKLY;UNTIL=20261231']
    });
  });

  it('normalizes Windows timezone and converts fixed-offset timezone to UTC in toGoogleEvent (#463)', () => {
    const winSerialized = toGoogleEvent({
      type: 'single',
      title: 'Windows TZ',
      date: '2026-06-15',
      endDate: null,
      allDay: false,
      startTime: '10:00',
      endTime: '11:00',
      timezone: 'W. Europe Standard Time'
    }) as { start: { dateTime: string; timeZone: string } };
    expect(winSerialized.start.timeZone).toBe('Europe/Berlin');

    const fixedSerialized = toGoogleEvent({
      type: 'single',
      title: 'Fixed Offset TZ',
      date: '2026-06-15',
      endDate: null,
      allDay: false,
      startTime: '14:00',
      endTime: '15:00',
      timezone: 'UTC+2'
    }) as {
      start: { dateTime: string; timeZone: string };
      end: { dateTime: string; timeZone: string };
    };
    expect(fixedSerialized.start).toEqual({
      dateTime: '2026-06-15T12:00:00.000Z',
      timeZone: 'UTC'
    });
    expect(fixedSerialized.end).toEqual({
      dateTime: '2026-06-15T13:00:00.000Z',
      timeZone: 'UTC'
    });
  });

  it('emits EXDATE:...Z without TZID=UTC when re-anchoring a UTC/fixed-offset series', async () => {
    const provider = makeProvider();
    requestMock
      .mockResolvedValueOnce({
        recurrence: ['RRULE:FREQ=WEEKLY', 'EXDATE:20260622T120000Z']
      })
      .mockResolvedValueOnce(true);

    const oldMaster: OFCEvent = {
      uid: 'rec_fixed',
      title: 'Fixed Weekly',
      type: 'rrule',
      startDate: '2026-06-15',
      endDate: null,
      allDay: false,
      startTime: '14:00',
      endTime: '15:00',
      timezone: 'UTC+2',
      rrule: 'RRULE:FREQ=WEEKLY',
      skipDates: ['2026-06-22']
    };
    const newMaster: OFCEvent = {
      ...oldMaster,
      startTime: '15:00',
      endTime: '16:00'
    };

    await provider.updateEvent({ persistentId: 'rec_fixed' }, oldMaster, newMaster);

    const [, , , body] = requestMock.mock.calls.find(([, , method]) => method === 'PATCH') ?? [];
    expect(body).toMatchObject({
      recurrence: ['RRULE:FREQ=WEEKLY', 'EXDATE:20260622T130000Z']
    });
  });
});
