/**
 * @jest-environment jsdom
 */
import * as React from 'react';
import { extractMeetingUrl, injectMeetingUrl, linkify } from './meetingUrl';
import { fromOutlookEvent } from '../providers/outlook/parser/parser_outlook';
import { openExternalUrl } from './openExternalUrl';

jest.mock('./openExternalUrl', () => ({
  openExternalUrl: jest.fn()
}));

const mockMenuItems: { title: string; onClick?: () => void }[] = [];

jest.mock(
  'obsidian',
  () => ({
    Menu: class {
      addItem = (
        cb: (item: {
          setTitle: (t: string | DocumentFragment) => unknown;
          setIcon: () => unknown;
          setDisabled: () => unknown;
          setIsLabel: (isLabel: boolean) => unknown;
          onClick: (fn: () => void) => void;
        }) => void
      ) => {
        let title = '';
        let clickHandler: (() => void) | undefined;
        const fluentItem = {
          setTitle: (t: string | DocumentFragment) => {
            title = typeof t === 'string' ? t : (t.textContent ?? '');
            return fluentItem;
          },
          setIcon: () => fluentItem,
          setDisabled: () => fluentItem,
          setIsLabel: () => fluentItem,
          onClick: (fn: () => void) => {
            clickHandler = fn;
          }
        };
        cb(fluentItem);
        mockMenuItems.push({ title, onClick: clickHandler });
      };
      addSeparator = jest.fn();
      showAtMouseEvent = jest.fn();
    },
    Modal: class {
      open = jest.fn();
      close = jest.fn();
    },
    Notice: class {},
    App: class {},
    TFile: class {},
    Platform: { isMobile: false }
  }),
  { virtual: true }
);

jest.mock('../features/i18n/i18n', () => ({
  t: (key: string) => key
}));

describe('meetingUrlActions (#323 + #350)', () => {
  beforeEach(() => {
    mockMenuItems.length = 0;
    jest.clearAllMocks();
  });

  it('injectMeetingUrl is idempotent when URL is already in location or description', () => {
    const url = 'https://zoom.us/j/123456';
    expect(injectMeetingUrl(url, url, 'Notes')).toEqual({
      location: url,
      description: 'Notes'
    });
    expect(injectMeetingUrl(url, 'Room 1', `Notes\n\nmeeting URL: ${url}`)).toEqual({
      location: 'Room 1',
      description: `Notes\n\nmeeting URL: ${url}`
    });
  });

  it('extractMeetingUrl detects Meet, Zoom, Webex, Teams, and strips trailing punctuation', () => {
    expect(
      extractMeetingUrl({
        location: 'Room A',
        description: 'Agenda\n\nmeeting URL: https://meet.google.com/abc-defg-hij'
      })
    ).toBe('https://meet.google.com/abc-defg-hij');

    expect(
      extractMeetingUrl({
        description: 'Join via (https://acme.zoom.us/j/999888777).'
      })
    ).toBe('https://acme.zoom.us/j/999888777');

    expect(
      extractMeetingUrl({
        location: 'https://teams.microsoft.com/l/meetup-join/123'
      })
    ).toBe('https://teams.microsoft.com/l/meetup-join/123');

    expect(
      extractMeetingUrl({
        location: '123 Main St',
        description: 'See https://example.com/agenda for notes'
      })
    ).toBeNull();
  });

  it('adds Join video call action in context menu for hybrid events (physical location + meeting URL)', async () => {
    const { openEventContextMenu } = await import('../ui/context/EventContextMenuBuilder');
    const { PluginState } = await import('../core/PluginState');

    jest.spyOn(PluginState, 'getCache').mockReturnValue({
      store: {
        getEventDetails: () => ({
          calendarId: 'gcal',
          event: {
            id: 'e1',
            title: 'Hybrid Sync',
            type: 'single' as const,
            date: '2026-06-15',
            endDate: null,
            allDay: false,
            startTime: '10:00',
            endTime: '11:00',
            location: 'Room 303',
            description: 'Notes\n\nmeeting URL: https://meet.google.com/xyz-abcd-efg'
          },
          location: null
        })
      },
      isEventEditable: () => false
    } as unknown as ReturnType<typeof PluginState.getCache>);

    jest.spyOn(PluginState, 'getProviderRegistry').mockReturnValue({
      getInstance: () => null,
      getCapabilities: () => ({ canCreate: false, canEdit: false, canDelete: false })
    } as unknown as ReturnType<typeof PluginState.getProviderRegistry>);

    await openEventContextMenu(
      {} as import('../main').default,
      {
        id: 'e1',
        title: 'Hybrid Sync',
        start: new Date('2026-06-15T10:00:00Z'),
        display: 'auto'
      } as unknown as import('@fullcalendar/core').EventApi,
      {} as MouseEvent
    );

    const joinItem = mockMenuItems.find(i => i.title === 'ui.view.contextMenu.joinMeeting');
    expect(joinItem).toBeDefined();
    joinItem?.onClick?.();
    expect(openExternalUrl).toHaveBeenCalledWith('https://meet.google.com/xyz-abcd-efg');
  });

  it('extracts clean URLs from HTML links, <br> tags, Markdown links, and deduplicates &amp; in injectMeetingUrl', () => {
    expect(
      extractMeetingUrl({
        description: '<p>Join: <a href="https://zoom.us/j/123456">Join</a></p>'
      })
    ).toBe('https://zoom.us/j/123456');

    expect(
      extractMeetingUrl({
        description: 'https://meet.google.com/abc-defg-hij<br>Agenda'
      })
    ).toBe('https://meet.google.com/abc-defg-hij');

    expect(
      extractMeetingUrl({
        description: '[Join Zoom](https://zoom.us/j/987654)'
      })
    ).toBe('https://zoom.us/j/987654');

    expect(
      injectMeetingUrl(
        'https://zoom.us/j/123?pwd=a&zc=0',
        'Room 1',
        '<a href="https://zoom.us/j/123?pwd=a&amp;zc=0">Join</a>'
      ).description
    ).toBe('<a href="https://zoom.us/j/123?pwd=a&amp;zc=0">Join</a>');
  });

  it('linkify strips trailing punctuation/unmatched parens into plain text', () => {
    const nodes = linkify('Join via (https://acme.zoom.us/j/999).') as (
      string | React.ReactElement
    )[];
    expect(nodes[0]).toBe('Join via (');
    const anchor = nodes[1] as React.ReactElement;
    expect((anchor.props as { href: string }).href).toBe('https://acme.zoom.us/j/999');
    expect(nodes[2]).toBe(').');
  });

  it('fromOutlookEvent extracts onlineMeeting.joinUrl and prefers full plain-text body over truncated bodyPreview', () => {
    const longPlainText = `${'A'.repeat(280)}\nJoin: https://teams.microsoft.com/l/meetup-join/456`;
    const ev = fromOutlookEvent({
      id: 'ol-1',
      subject: 'Teams Sync',
      location: { displayName: 'Room 404' },
      bodyPreview: 'A'.repeat(255),
      body: { contentType: 'text', content: longPlainText },
      onlineMeeting: { joinUrl: 'https://teams.microsoft.com/l/meetup-join/456' },
      isAllDay: false,
      start: { dateTime: '2026-06-15T10:00:00', timeZone: 'UTC' },
      end: { dateTime: '2026-06-15T11:00:00', timeZone: 'UTC' }
    });
    expect(ev?.description).toBe(longPlainText);
  });
});
