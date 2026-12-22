/**
 * @jest-environment jsdom
 */
import { GoogleProvider } from './GoogleProvider';
import {
  fromGoogleEvent,
  GCAL_EVENT_COLORS,
  resolveGoogleEventColor,
  toGoogleEventPatch
} from './parser/parser_gcal';
import { makeAuthenticatedRequest } from './auth/request';
import { PluginState } from '../../core/PluginState';
import { toEventInput } from '../../core/interop';
import { DEFAULT_SETTINGS, FullCalendarSettings } from '../../types/settings';
import type FullCalendarPlugin from '../../main';
import { GoogleProviderConfig } from './typesGCal';

jest.mock('../../core/PluginState');
jest.mock('./auth/request', () => ({
  ...jest.requireActual<typeof import('./auth/request')>('./auth/request'),
  makeAuthenticatedRequest: jest.fn()
}));

const requestMock = makeAuthenticatedRequest as jest.Mock;

function makeGoogleProvider(overrides?: Partial<GoogleProviderConfig>): GoogleProvider {
  const mockApp = {
    vault: {
      getAbstractFileByPath: jest.fn().mockReturnValue(null)
    },
    metadataCache: {
      getFileCache: jest.fn(),
      on: jest.fn(),
      offref: jest.fn()
    }
  };
  const provider = new GoogleProvider(
    {
      id: 'google_1',
      name: 'Work Google',
      calendarId: 'primary',
      ...overrides
    },
    { app: mockApp } as unknown as FullCalendarPlugin
  );
  // Stub authManager token retrieval
  (
    provider as unknown as { authManager: { getTokenForSource: jest.Mock } }
  ).authManager.getTokenForSource = jest.fn().mockResolvedValue('mock-token');
  return provider;
}

describe('GoogleEventEnhancements (#420, #345, #323)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (PluginState.getSettings as jest.Mock).mockReturnValue({
      ...DEFAULT_SETTINGS,
      displayTimezone: 'UTC'
    });
  });

  describe('#420 per-event colors & custom labels', () => {
    it('maps colorId 1-11 to Google Calendar app hex colors when opted in', () => {
      const event = fromGoogleEvent(
        {
          id: 'gcal-color-1',
          summary: 'Colored Event',
          colorId: '11',
          start: { date: '2026-06-15' },
          end: { date: '2026-06-16' }
        },
        { useEventColors: true }
      );
      expect(event?.eventColor).toBe(GCAL_EVENT_COLORS['11']);
    });

    it('omits eventColor when useEventColors is false', () => {
      const event = fromGoogleEvent(
        {
          id: 'gcal-color-off',
          summary: 'Uncolored Event',
          colorId: '5',
          start: { date: '2026-06-15' },
          end: { date: '2026-06-16' }
        },
        { useEventColors: false }
      );
      expect(event?.eventColor).toBeUndefined();
    });

    it('prefers valid custom label color over colorId and rejects non-hex values', () => {
      const labels = new Map<string, string>([
        ['lbl-valid', '#12ab34'],
        ['lbl-bad', 'javascript:alert(1)']
      ]);
      expect(resolveGoogleEventColor({ colorId: '1', eventLabelId: 'lbl-valid' }, labels)).toBe(
        '#12ab34'
      );
      expect(resolveGoogleEventColor({ colorId: '2', eventLabelId: 'lbl-bad' }, labels)).toBe(
        GCAL_EVENT_COLORS['2']
      );
    });

    it('fetches calendar labels lazily only when useEventColors is enabled and an item has eventLabelId', async () => {
      const providerOptedOff = makeGoogleProvider({ useEventColors: false });
      requestMock.mockResolvedValueOnce({
        items: [
          {
            id: 'e1',
            summary: 'Labeled Event',
            eventLabelId: 'lbl_1',
            start: { date: '2026-06-15' },
            end: { date: '2026-06-16' }
          }
        ]
      });
      await providerOptedOff.getEvents();
      expect(requestMock).toHaveBeenCalledTimes(1);

      jest.clearAllMocks();
      const providerOptedOn = makeGoogleProvider({ useEventColors: true });
      requestMock
        .mockResolvedValueOnce({
          items: [
            {
              id: 'e2',
              summary: 'Labeled Event 2',
              eventLabelId: 'lbl_1',
              start: { date: '2026-06-15' },
              end: { date: '2026-06-16' }
            }
          ]
        })
        .mockResolvedValueOnce({
          labelProperties: {
            eventLabels: [{ id: 'lbl_1', backgroundColor: '#ff5500' }]
          }
        });

      const results = await providerOptedOn.getEvents();
      expect(requestMock).toHaveBeenCalledTimes(2);
      expect(results[0][0].eventColor).toBe('#ff5500');
    });

    it('overrides Advanced Categorization color in toEventInput while keeping resourceId', () => {
      const settings: FullCalendarSettings = {
        ...DEFAULT_SETTINGS,
        displayTimezone: 'UTC',
        enableAdvancedCategorization: true,
        categorySettings: [{ name: 'Work', color: '#0000ff' }]
      };
      const fcEvent = toEventInput(
        'evt-1',
        {
          type: 'single',
          title: 'Colored Work Event',
          category: 'Work',
          subCategory: 'Meetings',
          date: '2026-06-15',
          endDate: null,
          allDay: true,
          eventColor: '#f6bf26'
        },
        settings
      );
      expect(fcEvent?.color).toBe('#f6bf26');
      expect(fcEvent?.textColor).toBe('black');
      expect(fcEvent?.resourceId).toBe('Work::Meetings');
    });
  });

  describe('#345 attendees extraction', () => {
    it('extracts human attendees, filters conference rooms, and tolerates unknown responseStatus', () => {
      const event = fromGoogleEvent({
        id: 'gcal-att-1',
        summary: 'Team Sync',
        start: { dateTime: '2026-06-15T10:00:00Z' },
        end: { dateTime: '2026-06-15T11:00:00Z' },
        attendees: [
          {
            displayName: 'Alice',
            email: 'alice@example.com',
            responseStatus: 'accepted',
            organizer: true
          },
          {
            email: 'bob@example.com',
            responseStatus: 'futureUnknownStatus'
          },
          {
            displayName: 'Conference Room B',
            email: 'room-b@resource.calendar.google.com',
            resource: true,
            responseStatus: 'accepted'
          }
        ]
      });

      expect(event?.attendees).toEqual([
        {
          name: 'Alice',
          email: 'alice@example.com',
          responseStatus: 'accepted',
          organizer: true
        },
        {
          email: 'bob@example.com'
        }
      ]);
    });

    it('never serializes attendees on PATCH to avoid sending invite emails', () => {
      const patch = toGoogleEventPatch({
        type: 'single',
        title: 'Team Sync',
        date: '2026-06-15',
        endDate: null,
        allDay: true,
        attendees: [{ name: 'Alice', email: 'alice@example.com', responseStatus: 'accepted' }]
      });
      expect(patch).not.toHaveProperty('attendees');
    });
  });

  describe('#323 hangoutLink fallback & idempotent injection', () => {
    it('falls back to hangoutLink when conferenceData is absent and does not duplicate on re-parse', () => {
      const event = fromGoogleEvent({
        id: 'gcal-meet-1',
        summary: 'Meet Call',
        location: 'Room 101',
        description: 'Agenda',
        hangoutLink: 'https://meet.google.com/abc-defg-hij',
        start: { dateTime: '2026-06-15T10:00:00Z' },
        end: { dateTime: '2026-06-15T11:00:00Z' }
      });
      expect(event?.location).toBe('Room 101');
      expect(event?.description).toBe(
        'Agenda\n\nmeeting URL: https://meet.google.com/abc-defg-hij'
      );

      // Re-parsing with already-injected description must not duplicate the suffix
      const reparsed = fromGoogleEvent({
        id: 'gcal-meet-1',
        summary: 'Meet Call',
        location: event?.location,
        description: event?.description,
        hangoutLink: 'https://meet.google.com/abc-defg-hij',
        start: { dateTime: '2026-06-15T10:00:00Z' },
        end: { dateTime: '2026-06-15T11:00:00Z' }
      });
      expect(reparsed?.description).toBe(
        'Agenda\n\nmeeting URL: https://meet.google.com/abc-defg-hij'
      );
    });
  });

  describe('Audit hardening: label cache reuse, transient fallback & cross-calendar YAML safety', () => {
    it('reuses cachedLabelColors across polls and preserves them if calendars.get fails transiently', async () => {
      const provider = makeGoogleProvider({ useEventColors: true });
      requestMock
        .mockResolvedValueOnce({
          items: [
            {
              id: 'e1',
              summary: 'Labeled 1',
              eventLabelId: 'lbl_1',
              start: { date: '2026-06-15' },
              end: { date: '2026-06-16' }
            }
          ]
        })
        .mockResolvedValueOnce({
          labelProperties: { eventLabels: [{ id: 'lbl_1', backgroundColor: '#112233' }] }
        });

      const first = await provider.getEvents();
      expect(first[0][0].eventColor).toBe('#112233');
      expect(requestMock).toHaveBeenCalledTimes(2);

      // Second poll with same known label skips GET /calendars/{id}
      requestMock.mockResolvedValueOnce({
        items: [
          {
            id: 'e1',
            summary: 'Labeled 1',
            eventLabelId: 'lbl_1',
            start: { date: '2026-06-15' },
            end: { date: '2026-06-16' }
          }
        ]
      });
      const second = await provider.getEvents();
      expect(second[0][0].eventColor).toBe('#112233');
      expect(requestMock).toHaveBeenCalledTimes(3);

      // Third poll introduces new uncached label, but calendars.get rejects -> cached lbl_1 survives
      requestMock
        .mockResolvedValueOnce({
          items: [
            {
              id: 'e1',
              summary: 'Labeled 1',
              eventLabelId: 'lbl_1',
              start: { date: '2026-06-15' },
              end: { date: '2026-06-16' }
            },
            {
              id: 'e2',
              summary: 'Labeled 2',
              eventLabelId: 'lbl_new',
              start: { date: '2026-06-15' },
              end: { date: '2026-06-16' }
            }
          ]
        })
        .mockRejectedValueOnce(new Error('429 Too Many Requests'));

      const third = await provider.getEvents();
      expect(third[0][0].eventColor).toBe('#112233');
    });

    it('strips attendees and eventColor in stripCrossCalendarIdentity and newFrontmatter so local notes never emit [object Object]', async () => {
      const { stripCrossCalendarIdentity } =
        await import('../../features/recur_events/recurringMasterLookup');
      const { newFrontmatter } = await import('../fullnote/frontmatter');

      const gcalEvent = {
        id: 'g-1',
        uid: 'uid-1',
        title: 'Design Review',
        type: 'single' as const,
        date: '2026-06-15',
        endDate: null,
        allDay: false,
        startTime: '10:00',
        endTime: '11:00',
        eventColor: '#7986cb',
        attendees: [
          { name: 'Alice', email: 'alice@example.com', responseStatus: 'accepted' as const }
        ]
      };

      const stripped = stripCrossCalendarIdentity(gcalEvent);
      expect(stripped).not.toHaveProperty('attendees');
      expect(stripped).not.toHaveProperty('eventColor');

      const yaml = newFrontmatter(gcalEvent);
      expect(yaml).not.toContain('[object Object]');
      expect(yaml).not.toContain('attendees:');
      expect(yaml).not.toContain('eventColor:');
    });
  });
});
