import { getContextMenuCapabilities } from './EventContextMenuBuilder';

const mockMenuItems: { title: string; onClick?: () => void }[] = [];

jest.mock(
  'obsidian',
  () => ({
    Menu: class {
      addItem = (
        cb: (item: {
          setTitle: (t: string) => {
            setIcon: () => { setDisabled: () => void };
            setDisabled: () => void;
          };
          setIcon: () => void;
          setDisabled: () => void;
          onClick: (fn: () => void) => void;
        }) => void
      ) => {
        let title = '';
        let clickHandler: (() => void) | undefined;
        const fluentItem = {
          setTitle: (t: string) => {
            title = t;
            return fluentItem;
          },
          setIcon: () => fluentItem,
          setDisabled: () => fluentItem,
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
    TFile: class {}
  }),
  { virtual: true }
);

jest.mock('../../features/i18n/i18n', () => ({
  t: (key: string) => key
}));

describe('EventContextMenuBuilder capabilities', () => {
  it('preserves generic task actions by default for existing providers', () => {
    expect(
      getContextMenuCapabilities({
        canCreate: true,
        canEdit: true,
        canDelete: true
      }).allowGenericTaskActions
    ).toBe(true);
  });

  it('omits generic task actions for providers with native task semantics', () => {
    expect(
      getContextMenuCapabilities({
        canCreate: false,
        canEdit: true,
        canDelete: true,
        contextMenu: {
          providesNativeTaskSemantics: true
        }
      }).allowGenericTaskActions
    ).toBe(false);
  });

  it('lets a provider explicitly override native-task generic action defaults', () => {
    expect(
      getContextMenuCapabilities({
        canCreate: false,
        canEdit: true,
        canDelete: true,
        contextMenu: {
          providesNativeTaskSemantics: true,
          allowGenericTaskActions: true
        }
      }).allowGenericTaskActions
    ).toBe(true);
  });

  it('omits generic task actions when taskSupport is none', () => {
    expect(
      getContextMenuCapabilities({
        canCreate: true,
        canEdit: true,
        canDelete: true,
        taskSupport: 'none'
      }).allowGenericTaskActions
    ).toBe(false);
  });

  it('omits generic task actions when taskSupport is task-only', () => {
    expect(
      getContextMenuCapabilities({
        canCreate: true,
        canEdit: true,
        canDelete: true,
        taskSupport: 'task-only'
      }).allowGenericTaskActions
    ).toBe(false);
  });

  it('never allows generic task actions when taskSupport is none even if explicitly overridden', () => {
    expect(
      getContextMenuCapabilities({
        canCreate: true,
        canEdit: true,
        canDelete: true,
        taskSupport: 'none',
        contextMenu: {
          allowGenericTaskActions: true
        }
      }).allowGenericTaskActions
    ).toBe(false);
  });

  it('never allows generic task actions when taskSupport is task-only even if explicitly overridden', () => {
    expect(
      getContextMenuCapabilities({
        canCreate: true,
        canEdit: true,
        canDelete: true,
        taskSupport: 'task-only',
        contextMenu: {
          allowGenericTaskActions: true
        }
      }).allowGenericTaskActions
    ).toBe(false);
  });

  it('enables generic task actions when taskSupport is optional', () => {
    expect(
      getContextMenuCapabilities({
        canCreate: true,
        canEdit: true,
        canDelete: true,
        taskSupport: 'optional'
      }).allowGenericTaskActions
    ).toBe(true);
  });
});

describe('EventContextMenuBuilder timezone instanceDate handling', () => {
  beforeEach(() => {
    mockMenuItems.length = 0;
  });

  it('correctly resolves instanceDate for early morning events in positive UTC offset zones (Brisbane UTC+10)', async () => {
    const { openEventContextMenu } = await import('./EventContextMenuBuilder');
    const { PluginState } = await import('../../core/PluginState');
    const eventActions = await import('../../utils/eventActions');

    const openOrCreateSpy = jest
      .spyOn(eventActions, 'openOrCreateLinkedNote')
      .mockImplementation(async () => {});

    // 08:30 Brisbane on 2026-08-22 is 22:30 UTC on 2026-08-21
    const brisbaneMorningDate = new Date('2026-08-21T22:30:00.000Z');

    const mockEvent = {
      id: 'gcal-event-1',
      title: 'Chiro',
      type: 'rrule' as const,
      startDate: '2026-08-01',
      startTime: '08:30',
      endTime: '09:00',
      timezone: 'Australia/Brisbane',
      allDay: false
    };

    jest.spyOn(PluginState, 'getCache').mockReturnValue({
      store: {
        getEventDetails: () => ({
          calendarId: 'gcal-cal',
          event: mockEvent,
          location: null
        })
      },
      isEventEditable: () => true,
      deleteEvent: jest.fn()
    } as unknown as ReturnType<typeof PluginState.getCache>);

    jest.spyOn(PluginState, 'getProviderRegistry').mockReturnValue({
      getInstance: () => ({
        createLinkedNote: jest.fn()
      }),
      getCapabilities: () => ({
        canCreate: true,
        canEdit: true,
        canDelete: true
      })
    } as unknown as ReturnType<typeof PluginState.getProviderRegistry>);

    jest.spyOn(PluginState, 'getSettings').mockReturnValue({
      displayTimezone: 'Australia/Brisbane'
    } as unknown as ReturnType<typeof PluginState.getSettings>);

    const mockEventApi = {
      id: 'gcal-event-1',
      title: 'Chiro',
      start: brisbaneMorningDate,
      display: 'auto'
    };

    await openEventContextMenu(
      {} as unknown as import('../../main').default,
      mockEventApi as unknown as import('@fullcalendar/core').EventApi,
      {} as MouseEvent
    );

    const openLinkedNoteItem = mockMenuItems.find(
      i => i.title === 'ui.view.contextMenu.openLinkedNote'
    );
    expect(openLinkedNoteItem).toBeDefined();

    openLinkedNoteItem?.onClick?.();
    await new Promise(resolve => window.setTimeout(resolve, 10));

    expect(openOrCreateSpy).toHaveBeenCalledWith(
      expect.anything(),
      'gcal-cal',
      mockEvent,
      true,
      '2026-08-22' // Must be August 22 in Brisbane, NOT August 21 (UTC)
    );

    openOrCreateSpy.mockRestore();
  });

  it('correctly passes occurrence instanceDate when deleting an all-day recurring event in positive UTC offset zone (Europe/Vienna UTC+2)', async () => {
    const { openEventContextMenu } = await import('./EventContextMenuBuilder');
    const { PluginState } = await import('../../core/PluginState');

    const deleteEventMock = jest.fn();

    // 00:00 Vienna on 2026-09-14 is 22:00 UTC on 2026-09-13
    const viennaAllDayDate = new Date('2026-09-13T22:00:00.000Z');

    const mockEvent = {
      id: 'note-recur-1',
      title: 'Weekly All Day Note',
      type: 'recurring' as const,
      daysOfWeek: ['M' as const],
      allDay: true,
      skipDates: []
    };

    jest.spyOn(PluginState, 'getCache').mockReturnValue({
      store: {
        getEventDetails: () => ({
          calendarId: 'local-cal',
          event: mockEvent,
          location: { path: 'Events/Weekly All Day Note.md', lineNumber: undefined }
        })
      },
      isEventEditable: () => true,
      deleteEvent: deleteEventMock
    } as unknown as ReturnType<typeof PluginState.getCache>);

    jest.spyOn(PluginState, 'getProviderRegistry').mockReturnValue({
      getInstance: () => ({}),
      getCapabilities: () => ({
        canCreate: true,
        canEdit: true,
        canDelete: true
      })
    } as unknown as ReturnType<typeof PluginState.getProviderRegistry>);

    jest.spyOn(PluginState, 'getSettings').mockReturnValue({
      displayTimezone: 'Europe/Vienna'
    } as unknown as ReturnType<typeof PluginState.getSettings>);

    const mockEventApi = {
      id: 'note-recur-1',
      title: 'Weekly All Day Note',
      start: viennaAllDayDate,
      startStr: '2026-09-14',
      allDay: true,
      display: 'auto'
    };

    await openEventContextMenu(
      {} as unknown as import('../../main').default,
      mockEventApi as unknown as import('@fullcalendar/core').EventApi,
      {} as MouseEvent
    );

    const deleteItem = mockMenuItems.find(i => i.title === 'ui.view.contextMenu.delete');
    expect(deleteItem).toBeDefined();

    deleteItem?.onClick?.();
    await new Promise(resolve => window.setTimeout(resolve, 10));

    expect(deleteEventMock).toHaveBeenCalledWith('note-recur-1', {
      instanceDate: '2026-09-14' // Must be Monday September 14, NOT Sunday September 13
    });
  });

  it('correctly falls back to effectiveZone when startStr is absent on all-day recurring event in positive UTC offset zone', async () => {
    const { openEventContextMenu } = await import('./EventContextMenuBuilder');
    const { PluginState } = await import('../../core/PluginState');

    const deleteEventMock = jest.fn();

    // 00:00 Vienna on 2026-09-14 is 22:00 UTC on 2026-09-13
    const viennaAllDayDate = new Date('2026-09-13T22:00:00.000Z');

    const mockEvent = {
      id: 'note-recur-2',
      title: 'Weekly All Day Note 2',
      type: 'recurring' as const,
      daysOfWeek: ['M' as const],
      allDay: true,
      skipDates: []
    };

    jest.spyOn(PluginState, 'getCache').mockReturnValue({
      store: {
        getEventDetails: () => ({
          calendarId: 'local-cal',
          event: mockEvent,
          location: { path: 'Events/Weekly All Day Note 2.md', lineNumber: undefined }
        })
      },
      isEventEditable: () => true,
      deleteEvent: deleteEventMock
    } as unknown as ReturnType<typeof PluginState.getCache>);

    jest.spyOn(PluginState, 'getProviderRegistry').mockReturnValue({
      getInstance: () => ({}),
      getCapabilities: () => ({
        canCreate: true,
        canEdit: true,
        canDelete: true
      })
    } as unknown as ReturnType<typeof PluginState.getProviderRegistry>);

    jest.spyOn(PluginState, 'getSettings').mockReturnValue({
      displayTimezone: 'Europe/Vienna'
    } as unknown as ReturnType<typeof PluginState.getSettings>);

    const mockEventApi = {
      id: 'note-recur-2',
      title: 'Weekly All Day Note 2',
      start: viennaAllDayDate,
      // startStr omitted intentionally to test effectiveZone fallback
      allDay: true,
      display: 'auto'
    };

    await openEventContextMenu(
      {} as unknown as import('../../main').default,
      mockEventApi as unknown as import('@fullcalendar/core').EventApi,
      {} as MouseEvent
    );

    const deleteItem = mockMenuItems.find(i => i.title === 'ui.view.contextMenu.delete');
    expect(deleteItem).toBeDefined();

    deleteItem?.onClick?.();
    await new Promise(resolve => window.setTimeout(resolve, 10));

    expect(deleteEventMock).toHaveBeenCalledWith('note-recur-2', {
      instanceDate: '2026-09-14' // Must resolve to September 14 via effectiveZone, NOT September 13
    });
  });
});

describe('EventContextMenuBuilder location URL actions', () => {
  beforeEach(() => {
    mockMenuItems.length = 0;
  });

  const makeContextMenuSetup = async (overrides: {
    location?: string | null;
    isEditable?: boolean;
  }) => {
    const { location = null, isEditable = false } = overrides;

    const mockEvent = {
      id: 'test-event-1',
      title: 'Test Event',
      type: 'single' as const,
      date: '2026-09-05',
      allDay: false,
      startTime: '10:00',
      endTime: '11:00',
      location: location ?? undefined
    };

    const { PluginState } = await import('../../core/PluginState');
    jest.spyOn(PluginState, 'getCache').mockReturnValue({
      store: {
        getEventDetails: () => ({
          calendarId: 'test-cal',
          event: mockEvent,
          location: null
        })
      },
      isEventEditable: () => isEditable,
      deleteEvent: jest.fn()
    } as unknown as ReturnType<typeof PluginState.getCache>);

    jest.spyOn(PluginState, 'getProviderRegistry').mockReturnValue({
      getInstance: () => null, // no linked-note support
      getCapabilities: () => ({
        canCreate: isEditable,
        canEdit: isEditable,
        canDelete: isEditable
      })
    } as unknown as ReturnType<typeof PluginState.getProviderRegistry>);

    jest.spyOn(PluginState, 'getSettings').mockReturnValue({
      displayTimezone: 'UTC'
    } as unknown as ReturnType<typeof PluginState.getSettings>);

    const mockEventApi = {
      id: 'test-event-1',
      title: 'Test Event',
      start: new Date('2026-09-05T10:00:00.000Z'),
      display: 'auto'
    };

    return { mockEventApi };
  };

  it('shows "Open location in browser" for a read-only event with a URL location', async () => {
    const { openEventContextMenu } = await import('./EventContextMenuBuilder');
    const { mockEventApi } = await makeContextMenuSetup({
      location: 'https://meet.google.com/abc-def',
      isEditable: false
    });

    await openEventContextMenu(
      {} as import('../../main').default,
      mockEventApi as unknown as import('@fullcalendar/core').EventApi,
      {} as MouseEvent
    );

    const item = mockMenuItems.find(i => i.title === 'ui.view.contextMenu.openLocationUrl');
    expect(item).toBeDefined();
  });

  it('calls window.open with the location URL when clicked', async () => {
    const openSpy = jest.spyOn(window, 'open').mockImplementation(() => null);

    const { openEventContextMenu } = await import('./EventContextMenuBuilder');
    const { mockEventApi } = await makeContextMenuSetup({
      location: 'https://meet.google.com/abc-def',
      isEditable: false
    });

    await openEventContextMenu(
      {} as import('../../main').default,
      mockEventApi as unknown as import('@fullcalendar/core').EventApi,
      {} as MouseEvent
    );

    const item = mockMenuItems.find(i => i.title === 'ui.view.contextMenu.openLocationUrl');
    item?.onClick?.();
    await new Promise(resolve => window.setTimeout(resolve, 10));

    expect(openSpy).toHaveBeenCalledWith('https://meet.google.com/abc-def', '_blank');
    openSpy.mockRestore();
  });

  it('trims surrounding whitespace/newlines from location URL before opening', async () => {
    const openSpy = jest.spyOn(window, 'open').mockImplementation(() => null);

    const { openEventContextMenu } = await import('./EventContextMenuBuilder');
    const { mockEventApi } = await makeContextMenuSetup({
      location: '  https://meet.google.com/padded-url \n',
      isEditable: false
    });

    await openEventContextMenu(
      {} as import('../../main').default,
      mockEventApi as unknown as import('@fullcalendar/core').EventApi,
      {} as MouseEvent
    );

    const item = mockMenuItems.find(i => i.title === 'ui.view.contextMenu.openLocationUrl');
    expect(item).toBeDefined();
    item?.onClick?.();
    await new Promise(resolve => window.setTimeout(resolve, 10));

    expect(openSpy).toHaveBeenCalledWith('https://meet.google.com/padded-url', '_blank');
    openSpy.mockRestore();
  });

  it('does NOT show location menu item when location is a plain string', async () => {
    const { openEventContextMenu } = await import('./EventContextMenuBuilder');
    const { mockEventApi } = await makeContextMenuSetup({
      location: 'Conference Room B',
      isEditable: false
    });

    await openEventContextMenu(
      {} as import('../../main').default,
      mockEventApi as unknown as import('@fullcalendar/core').EventApi,
      {} as MouseEvent
    );

    const item = mockMenuItems.find(i => i.title === 'ui.view.contextMenu.openLocationUrl');
    expect(item).toBeUndefined();
  });

  it('does NOT show location menu item when event has no location', async () => {
    const { openEventContextMenu } = await import('./EventContextMenuBuilder');
    const { mockEventApi } = await makeContextMenuSetup({ location: null, isEditable: false });

    await openEventContextMenu(
      {} as import('../../main').default,
      mockEventApi as unknown as import('@fullcalendar/core').EventApi,
      {} as MouseEvent
    );

    const item = mockMenuItems.find(i => i.title === 'ui.view.contextMenu.openLocationUrl');
    expect(item).toBeUndefined();
  });

  it('offers navigation actions on read-only ICS/Holidays/Bases calendars and suppresses Turn into task on CalDAV recurring events (#26)', async () => {
    const { openEventContextMenu } = await import('./EventContextMenuBuilder');
    const { PluginState } = await import('../../core/PluginState');

    // 1. Read-only ICS event with createLinkedNote -> shows Open linked note
    mockMenuItems.length = 0;
    jest.spyOn(PluginState, 'getCache').mockReturnValue({
      store: {
        getEventDetails: () => ({
          calendarId: 'ics-cal',
          event: {
            id: 'ics-1',
            title: 'ICS Event',
            type: 'single' as const,
            date: '2026-09-05',
            endDate: null,
            allDay: true
          },
          location: null
        })
      },
      isEventEditable: () => false
    } as unknown as ReturnType<typeof PluginState.getCache>);
    jest.spyOn(PluginState, 'getProviderRegistry').mockReturnValue({
      getInstance: () => ({ type: 'ics', createLinkedNote: jest.fn() }),
      getCapabilities: () => ({ canCreate: false, canEdit: false, canDelete: false })
    } as unknown as ReturnType<typeof PluginState.getProviderRegistry>);

    await openEventContextMenu(
      {} as import('../../main').default,
      {
        id: 'ics-1',
        title: 'ICS Event',
        start: new Date('2026-09-05T00:00:00Z'),
        display: 'auto'
      } as unknown as import('@fullcalendar/core').EventApi,
      {} as MouseEvent
    );
    expect(mockMenuItems.some(i => i.title === 'ui.view.contextMenu.openLinkedNote')).toBe(true);

    // 2. Editable CalDAV recurring event -> does NOT offer Turn into task
    mockMenuItems.length = 0;
    jest.spyOn(PluginState, 'getCache').mockReturnValue({
      store: {
        getEventDetails: () => ({
          calendarId: 'caldav-cal',
          event: {
            id: 'caldav-rec-1',
            title: 'CalDAV Weekly',
            type: 'rrule' as const,
            startDate: '2026-09-05',
            endDate: null,
            rrule: 'FREQ=WEEKLY',
            skipDates: [],
            allDay: true
          },
          location: null
        })
      },
      isEventEditable: () => true
    } as unknown as ReturnType<typeof PluginState.getCache>);
    jest.spyOn(PluginState, 'getProviderRegistry').mockReturnValue({
      getInstance: () => ({ type: 'caldav', createLinkedNote: jest.fn() }),
      getCapabilities: () => ({
        canCreate: true,
        canEdit: true,
        canDelete: true,
        supportsRecurringTasks: false,
        taskSupport: 'optional'
      })
    } as unknown as ReturnType<typeof PluginState.getProviderRegistry>);

    await openEventContextMenu(
      {} as import('../../main').default,
      {
        id: 'caldav-rec-1',
        title: 'CalDAV Weekly',
        start: new Date('2026-09-05T00:00:00Z'),
        display: 'auto'
      } as unknown as import('@fullcalendar/core').EventApi,
      {} as MouseEvent
    );
    expect(mockMenuItems.some(i => i.title === 'ui.view.contextMenu.turnIntoTask')).toBe(false);
  });
});
