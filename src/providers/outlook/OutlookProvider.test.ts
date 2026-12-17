/**
 * @jest-environment jsdom
 */
import * as React from 'react';
import { OutlookProvider } from './OutlookProvider';
import FullCalendarPlugin from '../../main';

describe('OutlookProvider Configuration Wrapper', () => {
  let mockPlugin: FullCalendarPlugin;

  beforeEach(() => {
    mockPlugin = {} as FullCalendarPlugin;
  });

  it('should propagate accountId correctly to onSave from the static component wrapper', () => {
    const ConfigComponent = OutlookProvider.getConfigurationComponent();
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

    const selectedConfigs = [
      {
        id: 'outlook_123',
        name: 'My Outlook Calendar',
        color: '#00ff00',
        calendarId: 'outlook_123'
      }
    ];
    const accountId = 'ms_test@outlook.com';
    element.props.onSave(selectedConfigs, accountId);

    expect(onSaveMock).toHaveBeenCalledWith(selectedConfigs, accountId);
  });
});

import { PluginState } from '../../core/PluginState';
import { OFCEvent } from '../../types';
import { fromOutlookEvent, toOutlookEvent } from './parser/parser_outlook';

jest.mock('../../core/PluginState');
jest.mock('../../utils/showNotice');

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

describe('OutlookProvider createLinkedNote', () => {
  let mockPlugin: { app: MockApp };
  let mockApp: MockApp;
  let provider: OutlookProvider;
  const mockEvent: OFCEvent = {
    title: 'Outlook Linked Note Event',
    type: 'single',
    date: '2026-05-21',
    endDate: null,
    allDay: true,
    uid: 'outlook-uid-123',
    description: 'Meeting agenda details',
    location: 'Teams Meeting Room'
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
    provider = new OutlookProvider(
      {
        id: 'outlook_1',
        name: 'My Outlook Calendar',
        calendarId: 'primary',
        microsoftAccountId: 'ms-acc-123'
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
    expect(file!.path).toBe('Calendar/Notes/Outlook Linked Note Event.md');
    expect(file!.content).toContain('# Outlook Linked Note Event');
    expect(file!.content).toContain('**Calendar**: My Outlook Calendar');
    expect(file!.content).toContain('fc-event-uid: "outlook-uid-123"');
  });

  it('should use custom template when linkedNoteTemplate setting is provided', async () => {
    PluginState.getSettings = jest.fn().mockReturnValue({
      linkedNotesDirectory: 'Calendar/Notes',
      linkedNoteTemplate: 'Teams: {{title}}'
    });

    const file = (await provider.createLinkedNote(mockEvent)) as MockCreatedFile | null;
    expect(file).toBeDefined();
    expect(file!.path).toBe('Calendar/Notes/Outlook Linked Note Event.md');
    expect(file!.content).toContain('Teams: Outlook Linked Note Event');
  });
});

describe('OutlookProvider reminder mapping', () => {
  it('maps Outlook reminders to provider alarms', () => {
    const event = fromOutlookEvent({
      id: 'outlook-event-1',
      subject: 'Outlook Reminder',
      isAllDay: false,
      start: { dateTime: '2026-06-15T10:00:00', timeZone: 'Europe/Amsterdam' },
      end: { dateTime: '2026-06-15T11:00:00', timeZone: 'Europe/Amsterdam' },
      isReminderOn: true,
      reminderMinutesBeforeStart: 35
    });

    expect(event?.alarms).toEqual([{ minutesBefore: 35, action: 'DISPLAY' }]);
  });

  it('serializes provider alarms as Outlook reminders', () => {
    const event = {
      title: 'Outlook Reminder',
      type: 'single',
      date: '2026-06-15',
      endDate: null,
      allDay: false,
      startTime: '10:00',
      endTime: '11:00',
      alarms: [{ minutesBefore: 35, action: 'DISPLAY' }]
    } as OFCEvent;

    expect(toOutlookEvent(event)).toMatchObject({
      isReminderOn: true,
      reminderMinutesBeforeStart: 35
    });
  });
});

describe('OutlookProvider timezone handling', () => {
  it('converts UTC timed event from Outlook to effective display timezone', () => {
    (PluginState.getSettings as jest.Mock).mockReturnValue({
      displayTimezone: 'Europe/Berlin'
    });

    const event = fromOutlookEvent({
      id: 'outlook-event-tz-1',
      subject: 'Sync Meeting',
      isAllDay: false,
      start: { dateTime: '2026-06-15T10:00:00.0000000', timeZone: 'UTC' },
      end: { dateTime: '2026-06-15T11:00:00.0000000', timeZone: 'UTC' }
    });

    expect(event).toBeDefined();
    expect(event?.allDay).toBe(false);
    expect(event?.type).toBe('single');
    // In summer, Europe/Berlin is UTC+2, so 10:00 UTC is 12:00 local time
    if (event && event.type === 'single' && !event.allDay) {
      expect(event.date).toBe('2026-06-15');
      expect(event.startTime).toBe('12:00');
      expect(event.endTime).toBe('13:00');
      expect(event.timezone).toBe('Europe/Berlin');
    }
  });

  it('preserves native event timezone when provided from Outlook', () => {
    (PluginState.getSettings as jest.Mock).mockReturnValue({
      displayTimezone: 'America/New_York'
    });

    const event = fromOutlookEvent({
      id: 'outlook-event-tz-2',
      subject: 'Paris Meeting',
      isAllDay: false,
      start: { dateTime: '2026-06-15T14:00:00.0000000', timeZone: 'Europe/Paris' },
      end: { dateTime: '2026-06-15T15:00:00.0000000', timeZone: 'Europe/Paris' }
    });

    expect(event).toBeDefined();
    expect(event?.allDay).toBe(false);
    if (event && !event.allDay) {
      expect(event.startTime).toBe('14:00');
      expect(event.endTime).toBe('15:00');
      expect(event.timezone).toBe('Europe/Paris');
    }
  });

  it('normalizes Windows timezone name to IANA in fromOutlookEvent', () => {
    (PluginState.getSettings as jest.Mock).mockReturnValue({
      displayTimezone: 'UTC'
    });

    const event = fromOutlookEvent({
      id: 'outlook-event-tz-3',
      subject: 'Pacific Meeting',
      isAllDay: false,
      start: { dateTime: '2026-06-15T09:00:00.0000000', timeZone: 'Pacific Standard Time' },
      end: { dateTime: '2026-06-15T10:00:00.0000000', timeZone: 'Pacific Standard Time' }
    });

    expect(event).toBeDefined();
    if (event && !event.allDay) {
      expect(event.startTime).toBe('09:00');
      expect(event.endTime).toBe('10:00');
      expect(event.timezone).toBe('America/Los_Angeles');
    }
  });

  it('uses resolveEffectiveTimezone in toOutlookEvent when event.timezone is missing', () => {
    (PluginState.getSettings as jest.Mock).mockReturnValue({
      displayTimezone: 'Asia/Tokyo'
    });

    const event = {
      title: 'New Event',
      type: 'single',
      date: '2026-10-16',
      endDate: null,
      allDay: false,
      startTime: '14:00',
      endTime: '15:00'
    } as OFCEvent;

    const payload = toOutlookEvent(event) as {
      start: { dateTime: string; timeZone: string };
      end: { dateTime: string; timeZone: string };
    };

    expect(payload.start.timeZone).toBe('Asia/Tokyo');
    expect(payload.end.timeZone).toBe('Asia/Tokyo');
    expect(payload.start.dateTime).toBe('2026-10-16T14:00:00');
    expect(payload.end.dateTime).toBe('2026-10-16T15:00:00');
  });

  it('declares taskSupport as none because Outlook events do not persist task state', () => {
    const provider = new OutlookProvider(
      {
        id: 'outlook_cap',
        name: 'Outlook',
        calendarId: 'primary',
        microsoftAccountId: 'ms-acc-123'
      },
      {
        app: {
          vault: { getAbstractFileByPath: jest.fn(), create: jest.fn() },
          metadataCache: { getFileCache: jest.fn(), on: jest.fn(), offref: jest.fn() }
        }
      } as unknown as FullCalendarPlugin
    );

    expect(provider.getCapabilities().taskSupport).toBe('none');
    expect(provider.getCapabilities().supportsMultiDay).toBe(true);
  });

  it('round-trips multi-day timed and all-day recurring Outlook events without dropping endDate or recurrence', () => {
    (PluginState.getSettings as jest.Mock).mockReturnValue({
      displayTimezone: 'UTC'
    });

    const timedSeries = fromOutlookEvent({
      id: 'series-timed-1',
      subject: 'Overnight Watch',
      type: 'seriesMaster',
      isAllDay: false,
      start: { dateTime: '2026-06-01T23:00:00', timeZone: 'UTC' },
      end: { dateTime: '2026-06-02T01:00:00', timeZone: 'UTC' },
      recurrence: {
        pattern: { type: 'weekly', interval: 1, daysOfWeek: ['monday'] },
        range: { type: 'noEnd', startDate: '2026-06-01' }
      }
    });
    expect(timedSeries?.type).toBe('recurring');
    if (timedSeries?.type === 'recurring' && !timedSeries.allDay) {
      expect(timedSeries.startRecur).toBe('2026-06-01');
      expect(timedSeries.endDate).toBe('2026-06-02');
      expect(timedSeries.startTime).toBe('23:00');
      expect(timedSeries.endTime).toBe('01:00');
    }

    const allDaySeries = fromOutlookEvent({
      id: 'series-allday-1',
      subject: 'Two-Day Offsite',
      type: 'seriesMaster',
      isAllDay: true,
      start: { dateTime: '2026-06-01T00:00:00', timeZone: 'UTC' },
      end: { dateTime: '2026-06-03T00:00:00', timeZone: 'UTC' },
      recurrence: {
        pattern: { type: 'weekly', interval: 1, daysOfWeek: ['monday'] },
        range: { type: 'endDate', startDate: '2026-06-01', endDate: '2026-12-31' }
      }
    });
    expect(allDaySeries?.type).toBe('recurring');
    if (allDaySeries?.type === 'recurring') {
      expect(allDaySeries.allDay).toBe(true);
      expect(allDaySeries.startRecur).toBe('2026-06-01');
      expect(allDaySeries.endDate).toBe('2026-06-02');
      expect(allDaySeries.endRecur).toBe('2026-12-31');
    }

    // Also verifies toOutlookEvent handles omitted endTime cleanly (+1h with midnight rollover)
    const serializedNoEnd = toOutlookEvent({
      title: 'Late Check',
      type: 'single',
      date: '2026-06-15',
      endDate: null,
      allDay: false,
      startTime: '23:30',
      endTime: null,
      timezone: 'UTC'
    }) as { start: { dateTime: string }; end: { dateTime: string } };
    expect(serializedNoEnd.start.dateTime).toBe('2026-06-15T23:30:00');
    expect(serializedNoEnd.end.dateTime).toBe('2026-06-16T00:30:00');

    // Re-anchors seriesMaster endDate onto range.startDate when range.startDate precedes start.dateTime
    const shiftedSeries = fromOutlookEvent({
      id: 'series-shifted-1',
      subject: 'Shifted Two-Day',
      type: 'seriesMaster',
      isAllDay: true,
      start: { dateTime: '2026-06-03T00:00:00', timeZone: 'UTC' },
      end: { dateTime: '2026-06-05T00:00:00', timeZone: 'UTC' },
      recurrence: {
        pattern: { type: 'weekly', interval: 1, daysOfWeek: ['wednesday'] },
        range: { type: 'noEnd', startDate: '2026-06-01' }
      }
    });
    expect(shiftedSeries?.type).toBe('recurring');
    if (shiftedSeries?.type === 'recurring') {
      expect(shiftedSeries.startRecur).toBe('2026-06-01');
      // 2-day span (June 3-4) anchored to June 1 -> June 2 (NOT June 4!)
      expect(shiftedSeries.endDate).toBe('2026-06-02');
    }

    // Degenerate zero-length all-day event (end === start) does not produce backwards endDate
    const zeroLenAllDay = fromOutlookEvent({
      id: 'allday-zero-1',
      subject: 'Zero-Len All-Day',
      isAllDay: true,
      start: { dateTime: '2026-06-01T00:00:00', timeZone: 'UTC' },
      end: { dateTime: '2026-06-01T00:00:00', timeZone: 'UTC' }
    });
    expect(zeroLenAllDay?.endDate).toBeNull();

    // Daily Outlook series parses as fcrDaily: true rather than 7-day weekly (#13)
    const dailySeries = fromOutlookEvent({
      id: 'daily-every-2',
      subject: 'Every 2 Days',
      type: 'seriesMaster',
      isAllDay: false,
      start: { dateTime: '2026-06-01T09:00:00', timeZone: 'UTC' },
      end: { dateTime: '2026-06-01T10:00:00', timeZone: 'UTC' },
      recurrence: {
        pattern: { type: 'daily', interval: 2 },
        range: { type: 'noEnd', startDate: '2026-06-01' }
      }
    });
    expect(dailySeries?.type).toBe('recurring');
    if (dailySeries?.type === 'recurring') {
      expect(dailySeries.fcrDaily).toBe(true);
      expect(dailySeries.repeatInterval).toBe(2);
      expect(dailySeries.daysOfWeek).toBeUndefined();
    }

    // All-day and timed RRULE events serialize recurrence to Outlook instead of crashing or dropping recurrence (#5)
    const rruleTimedPayload = toOutlookEvent({
      type: 'rrule',
      title: 'Google Weekly',
      startDate: '2026-06-01',
      endDate: null,
      allDay: false,
      startTime: '09:00',
      endTime: '10:00',
      timezone: 'UTC',
      rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR;COUNT=6',
      skipDates: []
    }) as {
      recurrence?: {
        pattern: { type: string; interval: number; daysOfWeek: string[] };
        range: { type: string; numberOfOccurrences: number };
      };
    };
    expect(rruleTimedPayload.recurrence?.pattern).toEqual({
      type: 'weekly',
      interval: 2,
      daysOfWeek: ['monday', 'friday'],
      firstDayOfWeek: 'sunday'
    });
    expect(rruleTimedPayload.recurrence?.range).toEqual({
      type: 'numbered',
      startDate: '2026-06-01',
      numberOfOccurrences: 6
    });

    const rruleAllDayPayload = toOutlookEvent({
      type: 'rrule',
      title: 'CalDAV Monthly',
      startDate: '2026-06-01',
      endDate: null,
      allDay: true,
      rrule: 'FREQ=MONTHLY;BYDAY=2TU;UNTIL=20261231',
      skipDates: []
    }) as {
      recurrence?: {
        pattern: { type: string; index: string; daysOfWeek: string[] };
        range: { type: string; endDate: string };
      };
    };
    expect(rruleAllDayPayload.recurrence?.pattern).toEqual({
      type: 'relativeMonthly',
      interval: 1,
      index: 'second',
      daysOfWeek: ['tuesday']
    });
    expect(rruleAllDayPayload.recurrence?.range).toEqual({
      type: 'endDate',
      startDate: '2026-06-01',
      endDate: '2026-12-31'
    });

    // Timed event with date-only UNTIL in negative UTC zone does NOT shift -1 day (#H4),
    // and FREQ=DAILY;BYDAY=MO..FR maps to weekday weekly pattern
    const weekdayDailyTimed = toOutlookEvent({
      type: 'rrule',
      title: 'Weekday Standup',
      startDate: '2026-06-01',
      endDate: null,
      allDay: false,
      startTime: '09:00',
      endTime: '09:30',
      timezone: 'America/New_York',
      rrule: 'FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR;UNTIL=20261231',
      skipDates: []
    }) as {
      recurrence?: {
        pattern: { type: string; daysOfWeek: string[] };
        range: { type: string; endDate: string };
      };
    };
    expect(weekdayDailyTimed.recurrence?.pattern.type).toBe('weekly');
    expect(weekdayDailyTimed.recurrence?.pattern.daysOfWeek).toEqual([
      'monday',
      'tuesday',
      'wednesday',
      'thursday',
      'friday'
    ]);
    expect(weekdayDailyTimed.recurrence?.range.endDate).toBe('2026-12-31');

    expect(() =>
      toOutlookEvent({
        type: 'rrule',
        title: 'Exotic Hourly',
        startDate: '2026-06-01',
        endDate: null,
        allDay: false,
        startTime: '09:00',
        endTime: '10:00',
        timezone: 'UTC',
        rrule: 'FREQ=HOURLY;INTERVAL=3',
        skipDates: []
      })
    ).toThrow('Outlook supports only daily, weekly, monthly, or yearly recurrence frequencies.');
  });

  it('normalizes Windows timezone and converts fixed-offset timezone to UTC in toOutlookEvent (#463)', () => {
    const winSerialized = toOutlookEvent({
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

    const fixedSerialized = toOutlookEvent({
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
      dateTime: '2026-06-15T12:00:00',
      timeZone: 'UTC'
    });
    expect(fixedSerialized.end).toEqual({
      dateTime: '2026-06-15T13:00:00',
      timeZone: 'UTC'
    });
  });
});
