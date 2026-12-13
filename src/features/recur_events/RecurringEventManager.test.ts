import { PluginState } from '../../core/PluginState';
/**
 * @file RecurringEventManager.test.ts
 * @brief Tests for RecurringEventManager bug fixes
 */

import { OFCEvent } from '../../types';
import { RecurringEventManager } from './RecurringEventManager';
import EventCache from '../../core/EventCache';
import { CalendarProvider } from '../../providers/Provider';
import { DEFAULT_SETTINGS, FullCalendarSettings } from '../../types/settings';
import FullCalendarPlugin from '../../main';
import type { ProviderRegistry } from '../../providers/ProviderRegistry';

const mockOpenDeleteRecurringModal = jest.fn();
const mockDeleteRecurringModalConstructor = jest.fn();

// Mock Obsidian
jest.mock(
  'obsidian',
  () => ({
    Modal: class {},
    Notice: class {},
    Plugin: class {},
    TFile: class {},
    TFolder: class {},
    TAbstractFile: class {},
    normalizePath: (path: string) => path.replace(/\\/g, '/')
  }),
  { virtual: true }
);

// Mock dependencies
jest.mock('../../core/EventCache');
jest.mock('../../ui/modals/DeleteRecurringModal', () => ({
  DeleteRecurringModal: jest.fn().mockImplementation((...args: unknown[]) => {
    mockDeleteRecurringModalConstructor(...args);
    return { open: mockOpenDeleteRecurringModal };
  })
}));

describe('RecurringEventManager', () => {
  let manager: RecurringEventManager;
  let mockCache: jest.Mocked<EventCache>;
  let mockProvider: jest.Mocked<CalendarProvider<unknown>>;

  const mockPlugin = {
    app: {},
    settings: DEFAULT_SETTINGS,
    providerRegistry: {
      getSource: jest.fn(),
      getInstance: jest.fn()
    }
  } as unknown as FullCalendarPlugin;

  const setPluginStateFromMock = (plugin: unknown) => {
    const state = plugin as {
      settings: FullCalendarSettings;
      providerRegistry: ProviderRegistry;
    };

    PluginState.setSettings(state.settings);
    PluginState.setProviderRegistry(state.providerRegistry);
  };

  beforeEach(() => {
    setPluginStateFromMock(mockPlugin);
    (PluginState.getProviderRegistry().getSource as jest.Mock).mockClear();
    (PluginState.getProviderRegistry().getInstance as jest.Mock)?.mockClear();

    // Create mock calendar
    mockProvider = {
      type: 'test',
      displayName: 'Test Provider',
      getCapabilities: jest.fn(() => ({
        canCreate: true,
        canEdit: true,
        canDelete: true
      })),
      getEventHandle: jest.fn((event: OFCEvent) => ({ persistentId: event.title }))
    } as unknown as jest.Mocked<CalendarProvider<unknown>>;

    // Create mock cache
    mockCache = {
      getEventById: jest.fn(),
      updateEventWithId: jest.fn(),
      deleteEvent: jest.fn(),
      processEvent: jest.fn(),
      addEvent: jest.fn(),
      flushUpdateQueue: jest.fn(),
      getSessionId: jest.fn(),
      getGlobalIdentifier: jest.fn(
        (event: OFCEvent, calendarId: string) => `${calendarId}::${event.title}`
      ),
      updateQueue: {
        toRemove: new Set<string>(),
        toAdd: new Map()
      },
      generateId: jest.fn().mockReturnValue('override-session-id'),
      enhancer: {
        enhance: jest.fn((event: OFCEvent) => event)
      },
      store: {
        getEventDetails: jest.fn(),
        getAllEvents: jest.fn().mockReturnValue([]),
        add: jest.fn(),
        delete: jest.fn()
      },
      calendars: new Map([['test-calendar', mockProvider]]),
      plugin: mockPlugin
    } as unknown as jest.Mocked<EventCache>;

    manager = new RecurringEventManager(mockCache, mockPlugin);
    mockOpenDeleteRecurringModal.mockClear();
    mockDeleteRecurringModalConstructor.mockClear();
  });

  describe('handleDelete', () => {
    beforeEach(() => {
      (PluginState.getProviderRegistry().getSource as jest.Mock).mockReturnValue({
        type: 'local',
        id: 'test-calendar',
        directory: 'events'
      });
      (PluginState.getProviderRegistry().getInstance as jest.Mock).mockReturnValue(mockProvider);
    });

    it('does not show recurring delete options for single standalone events', async () => {
      const event: OFCEvent = {
        type: 'single',
        title: 'One-off',
        date: '2026-06-08',
        endDate: null,
        allDay: true
      };
      (mockCache.store.getEventDetails as jest.Mock).mockReturnValue({
        id: 'event-id',
        calendarId: 'test-calendar',
        event,
        location: null
      });

      await expect(manager.handleDelete('event-id', event)).resolves.toBe(false);
      expect(mockOpenDeleteRecurringModal).not.toHaveBeenCalled();
    });

    it('shows recurring delete options for recurring masters even without child overrides', async () => {
      const event: OFCEvent = {
        type: 'recurring',
        title: 'Daily standup',
        daysOfWeek: ['M', 'T', 'W', 'R', 'F'],
        endDate: null,
        allDay: false,
        startTime: '09:00',
        endTime: '09:30',
        skipDates: []
      };
      (mockCache.store.getEventDetails as jest.Mock).mockReturnValue({
        id: 'master-id',
        calendarId: 'test-calendar',
        event,
        location: null
      });

      await expect(manager.handleDelete('master-id', event)).resolves.toBe(true);
      expect(mockOpenDeleteRecurringModal).toHaveBeenCalledTimes(1);
      expect(mockDeleteRecurringModalConstructor).toHaveBeenCalledWith(
        mockPlugin.app,
        expect.any(Function),
        expect.any(Function),
        undefined,
        undefined,
        false
      );
    });

    it('deletes CalDAV recurrence overrides through the provider when deleting only one instance', async () => {
      const masterEvent: OFCEvent = {
        type: 'rrule',
        title: 'Daily standup',
        uid: 'series-1',
        startDate: '2026-06-01',
        endDate: null,
        rrule: 'FREQ=DAILY',
        skipDates: [],
        allDay: false,
        startTime: '09:00',
        endTime: '09:30'
      };
      const overrideEvent: OFCEvent = {
        type: 'single',
        title: 'Daily standup moved',
        uid: 'series-1',
        recurrenceId: '2026-06-08T09:00:00.000+02:00',
        date: '2026-06-08',
        endDate: null,
        allDay: false,
        startTime: '10:00',
        endTime: '10:30'
      };

      (PluginState.getProviderRegistry().getSource as jest.Mock).mockReturnValue({
        type: 'caldav',
        id: 'test-calendar'
      });
      (mockCache.store.getEventDetails as jest.Mock).mockReturnValue({
        id: 'override-id',
        calendarId: 'test-calendar',
        event: overrideEvent,
        location: null
      });
      (mockCache.store.getAllEvents as jest.Mock).mockReturnValue([
        {
          id: 'master-id',
          calendarId: 'test-calendar',
          event: masterEvent,
          location: null
        }
      ]);

      await expect(manager.handleDelete('override-id', overrideEvent)).resolves.toBe(true);
      const constructorCalls = mockDeleteRecurringModalConstructor.mock.calls as unknown as Array<
        [unknown, unknown, unknown, () => void]
      >;
      const deleteInstance = constructorCalls[0][3];
      deleteInstance();
      await Promise.resolve();

      const cacheMocks = mockCache as unknown as { deleteEvent: jest.Mock };
      expect(cacheMocks.deleteEvent).toHaveBeenCalledWith('override-id', {
        silent: true,
        force: true
      });
    });
  });

  describe('modifyRecurringInstance', () => {
    const masterEvent: OFCEvent = {
      type: 'rrule',
      title: 'Weekly Remote Meeting',
      uid: 'remote-master',
      startDate: '2026-06-01',
      endDate: null,
      rrule: 'FREQ=WEEKLY',
      skipDates: [],
      allDay: false,
      startTime: '09:00',
      endTime: '10:00',
      notify: { value: 15 },
      alarms: [{ minutesBefore: 15, action: 'DISPLAY' }]
    };

    const overrideEvent: OFCEvent = {
      type: 'single',
      title: 'Weekly Remote Meeting moved',
      uid: 'remote-master',
      date: '2026-06-08',
      endDate: null,
      allDay: false,
      startTime: '11:00',
      endTime: '12:00'
    };

    it('updates native provider masters in cache without rewriting the master event', async () => {
      (mockProvider.getCapabilities as jest.Mock).mockReturnValue({
        canCreate: true,
        canEdit: true,
        canDelete: true,
        ownsRecurringInstanceOverrides: true
      });
      (PluginState.getProviderRegistry().getSource as jest.Mock).mockReturnValue({
        type: 'caldav',
        id: 'test-calendar'
      });
      (PluginState.getProviderRegistry().getInstance as jest.Mock).mockReturnValue(mockProvider);
      (
        PluginState.getProviderRegistry() as unknown as {
          createInstanceOverrideInProvider: jest.Mock;
        }
      ).createInstanceOverrideInProvider = jest.fn().mockResolvedValue([overrideEvent, null]);

      (mockCache.store.getEventDetails as jest.Mock).mockReturnValue({
        id: 'master-session-id',
        calendarId: 'test-calendar',
        event: masterEvent,
        location: null
      });

      await manager.modifyRecurringInstance('master-session-id', '2026-06-08', overrideEvent);

      expect(
        (
          PluginState.getProviderRegistry() as unknown as {
            createInstanceOverrideInProvider: jest.Mock;
          }
        ).createInstanceOverrideInProvider
      ).toHaveBeenCalledWith(
        'test-calendar',
        masterEvent,
        '2026-06-08',
        expect.objectContaining({
          notify: { value: 15 },
          alarms: [{ minutesBefore: 15, action: 'DISPLAY' }]
        })
      );
      const cacheMocks = mockCache as unknown as {
        processEvent: jest.Mock;
        flushUpdateQueue: jest.Mock;
        store: {
          delete: jest.Mock;
          add: jest.Mock;
        };
      };
      expect(cacheMocks.processEvent).not.toHaveBeenCalled();
      expect(cacheMocks.flushUpdateQueue).not.toHaveBeenCalled();
      expect(cacheMocks.store.delete).toHaveBeenCalledWith('master-session-id');
      expect(cacheMocks.store.add).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'master-session-id',
          calendarId: 'test-calendar',
          event: expect.objectContaining({ skipDates: ['2026-06-08'] }) as OFCEvent
        })
      );
      expect(mockCache.updateQueue.toRemove.has('master-session-id')).toBe(true);
      expect(mockCache.updateQueue.toAdd.get('override-session-id')).toMatchObject({
        event: overrideEvent,
        calendarId: 'test-calendar'
      });
    });
  });

  describe('toggleRecurringInstance - undoing completed task', () => {
    beforeEach(() => {
      // Mock the provider registry to return our test provider and config
      (PluginState.getProviderRegistry().getSource as jest.Mock).mockReturnValue({
        type: 'test',
        config: { directory: 'events' }
      });
      // The getProviderAndConfig helper now uses getInstance, so we mock that.
      (PluginState.getProviderRegistry().getInstance as jest.Mock).mockReturnValue(mockProvider);
    });

    const masterEvent: OFCEvent = {
      type: 'recurring',
      title: 'Weekly Meeting',
      daysOfWeek: ['M'],
      allDay: false,
      startTime: '09:00',
      endTime: '10:00',
      isTask: true,
      skipDates: ['2023-11-20'],
      endDate: null
    };

    const originalOverrideEvent: OFCEvent = {
      type: 'single',
      title: 'Weekly Meeting',
      date: '2023-11-20',
      endDate: null,
      allDay: false,
      startTime: '09:00',
      endTime: '10:00',
      completed: '2023-11-20T10:00:00.000Z',
      recurringEventId: 'Weekly Meeting'
    };

    const modifiedTimingOverrideEvent: OFCEvent = {
      type: 'single',
      title: 'Weekly Meeting',
      date: '2023-11-20',
      endDate: null,
      allDay: false,
      startTime: '10:00', // Modified from 09:00
      endTime: '11:00', // Modified from 10:00
      completed: '2023-11-20T11:00:00.000Z',
      recurringEventId: 'Weekly Meeting'
    };

    it('should delete override when timing is unchanged from original', async () => {
      // Setup: child override has original timing
      (mockCache.store.getEventDetails as jest.Mock).mockReturnValue({
        event: originalOverrideEvent,
        calendarId: 'test-calendar',
        location: { path: 'test.md', lineNumber: 1 }
      });

      // Act: undo completion
      await manager.toggleRecurringInstance('child-event-id', '2023-11-20', false);

      // Assert: should delete the override
      const safeMockCache = mockCache as unknown as {
        deleteEvent: jest.Mock;
        updateEventWithId: jest.Mock;
      };
      expect(safeMockCache.deleteEvent).toHaveBeenCalledWith('child-event-id', { force: true });
      expect(safeMockCache.updateEventWithId).not.toHaveBeenCalled();
    });

    it('should preserve override and change completion status when timing is modified', async () => {
      // Setup: child override has modified timing
      (mockCache.store.getEventDetails as jest.Mock).mockReturnValue({
        event: modifiedTimingOverrideEvent,
        calendarId: 'test-calendar',
        location: { path: 'test.md', lineNumber: 1 }
      });

      // Mock getting the master event session ID and the master event itself
      mockCache.getSessionId.mockResolvedValue('master-event-id');
      mockCache.getEventById.mockReturnValue(masterEvent);

      // Act: undo completion
      await manager.toggleRecurringInstance('child-event-id', '2023-11-20', false);

      // Assert: should preserve override but change completion status
      const safeMockCache = mockCache as unknown as {
        deleteEvent: jest.Mock;
        updateEventWithId: jest.Mock;
      };
      expect(safeMockCache.deleteEvent).not.toHaveBeenCalled();
      expect(safeMockCache.updateEventWithId).toHaveBeenCalledWith(
        'child-event-id',
        expect.objectContaining({
          completed: false
        })
      );
    });

    it('should preserve override when endDate is modified', async () => {
      const modifiedEndDateOverride: OFCEvent = {
        ...originalOverrideEvent,
        endDate: '2023-11-21', // Multi-day event
        completed: '2023-11-20T10:00:00.000Z'
      };

      (mockCache.store.getEventDetails as jest.Mock).mockReturnValue({
        event: modifiedEndDateOverride,
        calendarId: 'test-calendar',
        location: { path: 'test.md', lineNumber: 1 }
      });

      // Mock getting the master event session ID and the master event itself
      mockCache.getSessionId.mockResolvedValue('master-event-id');
      mockCache.getEventById.mockReturnValue(masterEvent);

      // Act: undo completion
      await manager.toggleRecurringInstance('child-event-id', '2023-11-20', false);

      // Assert: should preserve override
      const safeMockCache = mockCache as unknown as {
        deleteEvent: jest.Mock;
        updateEventWithId: jest.Mock;
      };
      expect(safeMockCache.deleteEvent).not.toHaveBeenCalled();
      expect(safeMockCache.updateEventWithId).toHaveBeenCalledWith(
        'child-event-id',
        expect.objectContaining({
          completed: false
        })
      );
    });

    it('should preserve override when allDay status is changed', async () => {
      const modifiedAllDayOverride: OFCEvent = {
        type: 'single',
        title: 'Weekly Meeting',
        date: '2023-11-20',
        endDate: null,
        allDay: true, // Changed from false
        completed: '2023-11-20T10:00:00.000Z',
        recurringEventId: 'Weekly Meeting'
      };

      (mockCache.store.getEventDetails as jest.Mock).mockReturnValue({
        event: modifiedAllDayOverride,
        calendarId: 'test-calendar',
        location: { path: 'test.md', lineNumber: 1 }
      });

      // Mock getting the master event session ID and the master event itself
      mockCache.getSessionId.mockResolvedValue('master-event-id');
      mockCache.getEventById.mockReturnValue(masterEvent);

      // Act: undo completion
      await manager.toggleRecurringInstance('child-event-id', '2023-11-20', false);

      // Assert: should preserve override
      const safeMockCache = mockCache as unknown as {
        deleteEvent: jest.Mock;
        updateEventWithId: jest.Mock;
      };
      expect(safeMockCache.deleteEvent).not.toHaveBeenCalled();
      expect(safeMockCache.updateEventWithId).toHaveBeenCalledWith(
        'child-event-id',
        expect.objectContaining({
          completed: false
        })
      );
    });
  });

  describe('toggleRecurringInstance - remote providers owning overrides (e.g. Google Calendar)', () => {
    const googleMasterTask: OFCEvent = {
      uid: 'gcal_master_1',
      type: 'rrule',
      title: 'Weekly Checklist',
      description: 'Review metrics and notes',
      location: 'https://meet.google.com/abc-def',
      display: 'block',
      url: 'https://example.com/checklist',
      startDate: '2026-06-15',
      endDate: null,
      allDay: false,
      startTime: '09:00',
      endTime: '09:30',
      timezone: 'America/New_York',
      rrule: 'RRULE:FREQ=WEEKLY;BYDAY=MO',
      skipDates: [],
      isTask: true
    };

    const googleCompletedOverride: OFCEvent = {
      uid: 'gcal_override_1',
      type: 'single',
      title: 'Weekly Checklist',
      date: '2026-06-22',
      endDate: null,
      allDay: false,
      startTime: '09:00',
      endTime: '09:30',
      timezone: 'America/New_York',
      completed: '2026-06-22T09:15:00.000Z',
      recurringEventId: 'gcal_master_1'
    };

    let createInstanceOverrideInProviderMock: jest.Mock;
    let addMappingMock: jest.Mock;

    beforeEach(() => {
      createInstanceOverrideInProviderMock = jest.fn();
      addMappingMock = jest.fn();
      const googleProvider = {
        type: 'google',
        displayName: 'Google Calendar',
        getCapabilities: jest.fn(() => ({
          canCreate: true,
          canEdit: true,
          canDelete: true,
          ownsRecurringInstanceOverrides: true,
          taskSupport: 'optional'
        })),
        getEventHandle: jest.fn((event: OFCEvent) => ({ persistentId: event.uid || event.title }))
      } as unknown as CalendarProvider<unknown>;

      const registry = PluginState.getProviderRegistry() as unknown as {
        getSource: jest.Mock;
        getInstance: jest.Mock;
        createInstanceOverrideInProvider: jest.Mock;
        addMapping: jest.Mock;
      };
      registry.getSource.mockReturnValue({ id: 'google_1', type: 'google', name: 'Google' });
      registry.getInstance.mockReturnValue(googleProvider);
      registry.createInstanceOverrideInProvider = createInstanceOverrideInProviderMock;
      registry.addMapping = addMappingMock;

      mockCache.enhancer = {
        enhance: jest.fn((event: OFCEvent) => event),
        prepareForStorage: jest.fn((event: OFCEvent) => event)
      } as unknown as EventCache['enhancer'];
    });

    it('creates an override via createInstanceOverrideInProvider and updates skipDates in cache only (never cancelling the instance)', async () => {
      createInstanceOverrideInProviderMock.mockResolvedValue([googleCompletedOverride, null]);
      (mockCache.store.getEventDetails as jest.Mock).mockReturnValue({
        event: googleMasterTask,
        calendarId: 'google_1',
        location: null
      });

      await manager.toggleRecurringInstance('master-session-id', '2026-06-22', true);

      expect(createInstanceOverrideInProviderMock).toHaveBeenCalledWith(
        'google_1',
        googleMasterTask,
        '2026-06-22',
        expect.objectContaining({
          type: 'single',
          date: '2026-06-22',
          description: 'Review metrics and notes',
          location: 'https://meet.google.com/abc-def',
          display: 'block',
          url: 'https://example.com/checklist',
          completed: expect.any(String) as string
        })
      );
      expect(mockCache.processEvent.mock.calls).toHaveLength(0);
      expect(mockCache.addEvent.mock.calls).toHaveLength(0);
      expect(addMappingMock).toHaveBeenCalledWith(
        googleCompletedOverride,
        'google_1',
        'override-session-id'
      );
      const updatedMasterEntry = mockCache.updateQueue.toAdd.get('master-session-id');
      expect(updatedMasterEntry?.event.type).toBe('rrule');
      if (updatedMasterEntry?.event.type === 'rrule') {
        expect(updatedMasterEntry.event.skipDates).toContain('2026-06-22');
      }
    });

    it('unchecks a completed recurring Google override via updateEventWithId instead of deleting/cancelling it', async () => {
      (mockCache.store.getEventDetails as jest.Mock).mockReturnValue({
        event: googleCompletedOverride,
        calendarId: 'google_1',
        location: null
      });

      await manager.toggleRecurringInstance('override-session-id', '2026-06-22', false);

      expect(mockCache.deleteEvent.mock.calls).toHaveLength(0);
      expect(mockCache.updateEventWithId.mock.calls).toHaveLength(1);
      expect(mockCache.updateEventWithId.mock.calls[0]).toEqual([
        'override-session-id',
        expect.objectContaining({
          uid: 'gcal_override_1',
          completed: false
        })
      ]);
    });
  });

  describe('moveRecurringEvent safety against taskSupport "none" destinations', () => {
    it('does not delete a child override if addEvent fails on the destination calendar', async () => {
      const childOverride: OFCEvent = {
        type: 'single',
        title: 'Child Task',
        date: '2026-06-22',
        endDate: null,
        allDay: true,
        completed: '2026-06-22T10:00:00Z',
        recurringEventId: 'Master.md'
      };
      (mockCache.store.getEventDetails as jest.Mock).mockReturnValue({
        event: childOverride,
        calendarId: 'local_1',
        location: { path: 'Events/Child.md', lineNumber: undefined }
      });
      mockCache.addEvent.mockResolvedValue(false);

      await expect(manager.moveRecurringEvent('child-id', 'outlook_1')).rejects.toThrow(
        'Failed to move recurring instance'
      );
      expect(mockCache.deleteEvent.mock.calls).toHaveLength(0);
    });

    it('does not skip the master occurrence in _createRecurringOverride if addEvent returns false', async () => {
      const localMaster: OFCEvent = {
        type: 'recurring',
        title: 'Local Weekly',
        daysOfWeek: ['M'],
        allDay: true,
        endDate: null,
        skipDates: [],
        isTask: true
      };
      (PluginState.getProviderRegistry().getSource as jest.Mock).mockReturnValue({
        id: 'local_1',
        type: 'local',
        directory: 'Events'
      });
      (PluginState.getProviderRegistry().getInstance as jest.Mock).mockReturnValue(mockProvider);
      (mockCache.store.getEventDetails as jest.Mock).mockReturnValue({
        event: localMaster,
        calendarId: 'local_1',
        location: { path: 'Events/Local Weekly.md', lineNumber: undefined }
      });
      mockCache.addEvent.mockResolvedValue(false);

      await expect(
        manager.toggleRecurringInstance('master-id', '2026-06-22', true)
      ).rejects.toThrow('Failed to create recurring instance override.');
      expect(mockCache.processEvent.mock.calls).toHaveLength(0);
    });
  });
});
