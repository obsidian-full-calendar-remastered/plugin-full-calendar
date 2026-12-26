import { EventApi } from '@fullcalendar/core';
import { ViewEventInteractionHandler } from './ViewEventInteractionHandler';
import { ViewContext } from './ViewContext';
import { PluginState } from '../../core/PluginState';
import { OFCEvent } from '../../types';
import { DEFAULT_SETTINGS } from '../../types/settings';
import { CalendarProvider } from '../../providers/Provider';

jest.mock('../../utils/showNotice', () => ({
  showNotice: jest.fn()
}));

const mockLaunchCreateModal = jest.fn<void, unknown[]>();
jest.mock('../modals/event_modal', () => ({
  launchCreateModal: (...args: unknown[]): void => {
    mockLaunchCreateModal(...args);
  }
}));

let capturedOnRescheduleInstance: (() => void) | undefined;
let capturedOnRescheduleSequence: (() => void) | undefined;

jest.mock('../modals/RescheduleRecurringModal', () => ({
  RescheduleRecurringModal: jest
    .fn()
    .mockImplementation((_app: unknown, onInstance: () => void, onSequence: () => void) => {
      capturedOnRescheduleInstance = onInstance;
      capturedOnRescheduleSequence = onSequence;
      return {
        open: jest.fn()
      };
    })
}));

describe('ViewEventInteractionHandler - handleToggleTask', () => {
  let handler: ViewEventInteractionHandler;
  let mockCache: {
    store: {
      getEventDetails: jest.Mock;
    };
    getEventById: jest.Mock<OFCEvent | null, [string]>;
    modifyRecurringInstance: jest.Mock<Promise<void>, [string, string, OFCEvent]>;
    toggleRecurringInstance: jest.Mock<Promise<void>, [string, string, boolean]>;
    updateEventWithId: jest.Mock<Promise<void>, [string, OFCEvent]>;
  };
  let mockProviderRegistry: {
    getInstance: jest.Mock;
  };

  beforeEach(() => {
    capturedOnRescheduleInstance = undefined;
    capturedOnRescheduleSequence = undefined;

    mockCache = {
      store: {
        getEventDetails: jest.fn()
      },
      getEventById: jest.fn<OFCEvent | null, [string]>(),
      modifyRecurringInstance: jest
        .fn<Promise<void>, [string, string, OFCEvent]>()
        .mockResolvedValue(undefined),
      toggleRecurringInstance: jest
        .fn<Promise<void>, [string, string, boolean]>()
        .mockResolvedValue(undefined),
      updateEventWithId: jest.fn<Promise<void>, [string, OFCEvent]>().mockResolvedValue(undefined)
    };

    mockProviderRegistry = {
      getInstance: jest.fn()
    };

    (PluginState as unknown as { getCache: () => typeof mockCache }).getCache = () => mockCache;
    (
      PluginState as unknown as { getProviderRegistry: () => typeof mockProviderRegistry }
    ).getProviderRegistry = () => mockProviderRegistry;
    (PluginState as unknown as { getSettings: () => typeof DEFAULT_SETTINGS }).getSettings = () =>
      DEFAULT_SETTINGS;

    handler = new ViewEventInteractionHandler({} as ViewContext);
  });

  afterEach(() => {
    PluginState.clear();
    jest.clearAllMocks();
  });

  it('delegates recurring task master completion to toggleRecurringInstance instead of provider.toggleComplete', async () => {
    const recurringEvent: OFCEvent = {
      type: 'recurring',
      title: 'Running exercise',
      daysOfWeek: ['U', 'W'],
      allDay: false,
      startTime: '07:00',
      endTime: '08:00',
      endDate: null,
      isTask: true,
      skipDates: []
    };

    const mockToggleComplete = jest.fn().mockResolvedValue(false);
    const mockProvider = {
      toggleComplete: mockToggleComplete
    } as unknown as CalendarProvider<unknown>;

    mockCache.store.getEventDetails.mockReturnValue({
      event: recurringEvent,
      calendarId: 'local_cal'
    });
    mockProviderRegistry.getInstance.mockReturnValue(mockProvider);

    const mockEventApi = {
      id: 'session_1',
      start: new Date('2026-05-10T07:00:00Z'),
      startStr: '2026-05-10T07:00:00Z',
      allDay: false
    } as unknown as EventApi;

    const result = await handler.handleToggleTask(mockEventApi, true);

    expect(result).toBe(true);
    expect(mockToggleComplete).not.toHaveBeenCalled();
    expect(mockCache.toggleRecurringInstance).toHaveBeenCalledWith('session_1', '2026-05-10', true);
  });

  it('delegates child recurring override to toggleRecurringInstance instead of provider.toggleComplete', async () => {
    const overrideEvent: OFCEvent = {
      type: 'single',
      title: 'Running exercise',
      date: '2026-05-10',
      endDate: null,
      allDay: false,
      startTime: '07:00',
      endTime: '08:00',
      completed: '2026-05-10T08:00:00Z',
      recurringEventId: 'Running exercise.md'
    };

    const mockToggleComplete = jest.fn().mockResolvedValue(true);
    const mockProvider = {
      toggleComplete: mockToggleComplete
    } as unknown as CalendarProvider<unknown>;

    mockCache.store.getEventDetails.mockReturnValue({
      event: overrideEvent,
      calendarId: 'local_cal'
    });
    mockProviderRegistry.getInstance.mockReturnValue(mockProvider);

    const mockEventApi = {
      id: 'session_child',
      start: new Date('2026-05-10T07:00:00Z'),
      startStr: '2026-05-10T07:00:00Z',
      allDay: false
    } as unknown as EventApi;

    const result = await handler.handleToggleTask(mockEventApi, false);

    expect(result).toBe(true);
    expect(mockToggleComplete).not.toHaveBeenCalled();
    expect(mockCache.toggleRecurringInstance).toHaveBeenCalledWith(
      'session_child',
      '2026-05-10',
      false
    );
  });

  it('uses provider.toggleComplete for standalone single task events', async () => {
    const singleEvent: OFCEvent = {
      type: 'single',
      title: 'Single Task',
      date: '2026-05-10',
      endDate: null,
      allDay: true,
      completed: false
    };

    const mockToggleComplete = jest.fn().mockResolvedValue(true);
    const mockProvider = {
      toggleComplete: mockToggleComplete
    } as unknown as CalendarProvider<unknown>;

    mockCache.store.getEventDetails.mockReturnValue({
      event: singleEvent,
      calendarId: 'local_cal'
    });
    mockProviderRegistry.getInstance.mockReturnValue(mockProvider);

    const mockEventApi = {
      id: 'single_session',
      start: new Date('2026-05-10T00:00:00Z'),
      startStr: '2026-05-10',
      allDay: true
    } as unknown as EventApi;

    const result = await handler.handleToggleTask(mockEventApi, true);

    expect(result).toBe(true);
    expect(mockToggleComplete).toHaveBeenCalledWith('single_session', true);
    expect(mockCache.toggleRecurringInstance).not.toHaveBeenCalled();
  });

  it('uses provider recurring instance state if provider supports it', async () => {
    const recurringEvent: OFCEvent = {
      type: 'recurring',
      title: 'TaskNotes recurring',
      daysOfWeek: ['M'],
      allDay: true,
      endDate: null,
      isTask: true,
      skipDates: []
    };

    const mockSetRecurringInstanceState = jest.fn().mockResolvedValue(true);
    const mockToggleComplete = jest.fn();
    const mockProvider = {
      getRecurringInstanceState: jest.fn().mockResolvedValue({ completed: false, skipped: false }),
      setRecurringInstanceState: mockSetRecurringInstanceState,
      toggleComplete: mockToggleComplete
    };

    mockCache.store.getEventDetails.mockReturnValue({
      event: recurringEvent,
      calendarId: 'tasknotes_cal'
    });
    mockProviderRegistry.getInstance.mockReturnValue(mockProvider);

    const mockEventApi = {
      id: 'tasknotes_session',
      start: new Date('2026-05-11T00:00:00Z'),
      startStr: '2026-05-11',
      allDay: true
    } as unknown as EventApi;

    const result = await handler.handleToggleTask(mockEventApi, true);

    expect(result).toBe(true);
    expect(mockSetRecurringInstanceState).toHaveBeenCalledWith(recurringEvent, '2026-05-11', {
      completed: true,
      skipped: false
    });
    expect(mockCache.toggleRecurringInstance).not.toHaveBeenCalled();
    expect(mockToggleComplete).not.toHaveBeenCalled();
  });

  describe('handleModifyEvent', () => {
    it('passes a single event override with forceSingle to modifyRecurringInstance when rescheduling an instance', async () => {
      const recurringEvent: OFCEvent = {
        type: 'recurring',
        title: 'Weekly Standup',
        daysOfWeek: ['M'],
        allDay: false,
        startTime: '10:00',
        endTime: '11:00',
        endDate: null,
        repeatInterval: 1,
        skipDates: []
      };

      mockCache.getEventById.mockReturnValue(recurringEvent);

      const oldEventApi = {
        id: 'master-1',
        title: 'Weekly Standup',
        start: new Date('2026-09-07T10:00:00.000Z'),
        end: new Date('2026-09-07T11:00:00.000Z'),
        allDay: false
      } as unknown as EventApi;

      const newEventApi = {
        id: 'master-1',
        title: 'Weekly Standup',
        start: new Date('2026-09-07T14:00:00.000Z'),
        end: new Date('2026-09-07T15:00:00.000Z'),
        allDay: false,
        extendedProps: {
          ...recurringEvent
        }
      } as unknown as EventApi;

      const result = await handler.handleModifyEvent(newEventApi, oldEventApi);
      expect(result).toBe(false);

      expect(capturedOnRescheduleInstance).toBeDefined();
      capturedOnRescheduleInstance!();

      expect(mockCache.modifyRecurringInstance).toHaveBeenCalledTimes(1);
      const [masterId, instanceDate, overrideData] =
        mockCache.modifyRecurringInstance.mock.calls[0];
      expect(masterId).toBe('master-1');
      expect(instanceDate).toBe('2026-09-07');
      expect(overrideData.type).toBe('single');
      if (overrideData.type === 'single') {
        expect(overrideData.date).toBe('2026-09-07');
        expect(overrideData.allDay).toBe(false);
      }
      expect((overrideData as unknown as Record<string, unknown>).daysOfWeek).toBeUndefined();
      expect((overrideData as unknown as Record<string, unknown>).repeatInterval).toBeUndefined();
    });

    it('updates sequence when rescheduling entire sequence', async () => {
      const recurringEvent: OFCEvent = {
        type: 'recurring',
        title: 'Weekly Standup',
        daysOfWeek: ['M'],
        allDay: false,
        startTime: '10:00',
        endTime: '11:00',
        startRecur: '2026-09-07',
        endRecur: '2026-10-07',
        endDate: null,
        skipDates: []
      };

      mockCache.getEventById.mockReturnValue(recurringEvent);

      const oldEventApi = {
        id: 'master-1',
        title: 'Weekly Standup',
        start: new Date('2026-09-07T10:00:00.000Z'),
        end: new Date('2026-09-07T11:00:00.000Z'),
        allDay: false
      } as unknown as EventApi;

      const newEventApi = {
        id: 'master-1',
        title: 'Weekly Standup',
        start: new Date('2026-09-08T11:00:00.000Z'),
        end: new Date('2026-09-08T12:00:00.000Z'),
        allDay: false,
        extendedProps: {
          ...recurringEvent
        }
      } as unknown as EventApi;

      const result = await handler.handleModifyEvent(newEventApi, oldEventApi);
      expect(result).toBe(false);

      expect(capturedOnRescheduleSequence).toBeDefined();
      capturedOnRescheduleSequence!();

      expect(mockCache.updateEventWithId).toHaveBeenCalledTimes(1);
      const [masterId, updatedSequence] = mockCache.updateEventWithId.mock.calls[0];
      expect(masterId).toBe('master-1');
      expect(updatedSequence.type).toBe('recurring');
    });

    it('shifts and updates endDate when moving or resizing a multi-day / overnight recurring sequence (#9)', async () => {
      const multiDayRrule: OFCEvent = {
        type: 'rrule',
        title: 'Overnight Ops',
        startDate: '2026-05-04',
        endDate: '2026-05-05',
        allDay: false,
        startTime: '23:30',
        endTime: '00:30',
        rrule: 'FREQ=WEEKLY;BYDAY=MO',
        skipDates: [],
        timezone: 'UTC'
      };
      mockCache.getEventById.mockReturnValue(multiDayRrule);

      const oldEventApi = {
        id: 'rrule-1',
        title: 'Overnight Ops',
        start: new Date('2026-05-11T23:30:00.000Z'),
        end: new Date('2026-05-12T00:30:00.000Z'),
        allDay: false
      } as unknown as EventApi;

      const newEventApi = {
        id: 'rrule-1',
        title: 'Overnight Ops',
        start: new Date('2026-05-14T23:30:00.000Z'),
        end: new Date('2026-05-15T00:30:00.000Z'),
        allDay: false,
        extendedProps: { ...multiDayRrule, sourceTimezone: 'UTC' }
      } as unknown as EventApi;

      await handler.handleModifyEvent(newEventApi, oldEventApi);
      capturedOnRescheduleSequence!();

      const [, updatedMaster] = mockCache.updateEventWithId.mock.calls[0];
      expect(updatedMaster.type).toBe('rrule');
      if (updatedMaster.type === 'rrule') {
        expect(updatedMaster.startDate).toBe('2026-05-07');
        expect(updatedMaster.endDate).toBe('2026-05-08');
      }

      // Also works for type: 'recurring' resized from 1 day to 3 days (#H1)
      mockCache.updateEventWithId.mockClear();
      const localRecurring: OFCEvent = {
        type: 'recurring',
        title: 'Local Sprint',
        daysOfWeek: ['M'],
        startRecur: '2026-05-04',
        endDate: null,
        allDay: true,
        skipDates: []
      };
      mockCache.getEventById.mockReturnValue(localRecurring);
      await handler.handleModifyEvent(
        {
          id: 'rec-local-1',
          title: 'Local Sprint',
          start: new Date('2026-05-11T00:00:00.000Z'),
          end: new Date('2026-05-14T00:00:00.000Z'),
          startStr: '2026-05-11',
          endStr: '2026-05-14',
          allDay: true,
          extendedProps: { ...localRecurring }
        } as unknown as EventApi,
        {
          id: 'rec-local-1',
          title: 'Local Sprint',
          start: new Date('2026-05-11T00:00:00.000Z'),
          end: new Date('2026-05-12T00:00:00.000Z'),
          allDay: true
        } as unknown as EventApi
      );
      capturedOnRescheduleSequence!();
      const [, resizedRecurring] = mockCache.updateEventWithId.mock.calls[0];
      expect(resizedRecurring.type).toBe('recurring');
      if (resizedRecurring.type === 'recurring') {
        expect(resizedRecurring.startRecur).toBe('2026-05-04');
        expect(resizedRecurring.endDate).toBe('2026-05-06');
      }
    });
  });

  describe('handleSelect', () => {
    beforeEach(() => {
      mockLaunchCreateModal.mockReset();
    });

    it('creates a single-day all-day event when clickToCreateEventFromMonthView is enabled', async () => {
      const changeView = jest.fn();
      const gotoDate = jest.fn();
      const localHandler = new ViewEventInteractionHandler({
        plugin: {} as ViewContext['plugin'],
        fullCalendarView: { changeView, gotoDate } as unknown as ViewContext['fullCalendarView'],
        viewEnhancer: {
          getCalendarConfig: () => ({
            ...DEFAULT_SETTINGS,
            displayTimezone: 'UTC',
            clickToCreateEventFromMonthView: true
          })
        } as unknown as ViewContext['viewEnhancer']
      } as ViewContext);

      await localHandler.handleSelect(
        new Date('2026-12-09T00:00:00.000Z'),
        new Date('2026-12-10T00:00:00.000Z'),
        true,
        'dayGridMonth'
      );

      expect(mockLaunchCreateModal).toHaveBeenCalledTimes(1);
      const firstCall = mockLaunchCreateModal.mock.calls[0] as [unknown, Record<string, unknown>];
      expect(firstCall[1]).toMatchObject({
        type: 'single',
        date: '2026-12-09',
        allDay: true
      });
      expect(changeView).not.toHaveBeenCalled();
    });

    it('opens timeGridDay on month view click when clickToCreateEventFromMonthView is disabled', async () => {
      const changeView = jest.fn();
      const gotoDate = jest.fn();
      const targetStart = new Date('2026-12-09T00:00:00.000Z');
      const localHandler = new ViewEventInteractionHandler({
        plugin: {} as ViewContext['plugin'],
        fullCalendarView: { changeView, gotoDate } as unknown as ViewContext['fullCalendarView'],
        viewEnhancer: {
          getCalendarConfig: () => ({
            ...DEFAULT_SETTINGS,
            displayTimezone: 'UTC',
            clickToCreateEventFromMonthView: false
          })
        } as unknown as ViewContext['viewEnhancer']
      } as ViewContext);

      await localHandler.handleSelect(
        targetStart,
        new Date('2026-12-10T00:00:00.000Z'),
        true,
        'dayGridMonth'
      );

      expect(mockLaunchCreateModal).not.toHaveBeenCalled();
      expect(changeView).toHaveBeenCalledWith('timeGridDay');
      expect(gotoDate).toHaveBeenCalledWith(targetStart);
    });

    it('passes inclusive endDate when dragging a multi-day range in month view', async () => {
      const localHandler = new ViewEventInteractionHandler({
        plugin: {} as ViewContext['plugin'],
        viewEnhancer: {
          getCalendarConfig: () => ({
            ...DEFAULT_SETTINGS,
            displayTimezone: 'UTC',
            clickToCreateEventFromMonthView: true
          })
        } as unknown as ViewContext['viewEnhancer']
      } as ViewContext);

      // Drag Dec 9 -> Dec 10 produces FullCalendar exclusive end Dec 11
      await localHandler.handleSelect(
        new Date('2026-12-09T00:00:00.000Z'),
        new Date('2026-12-11T00:00:00.000Z'),
        true,
        'dayGridMonth'
      );

      expect(mockLaunchCreateModal).toHaveBeenCalledTimes(1);
      const firstCall = mockLaunchCreateModal.mock.calls[0] as [unknown, Record<string, unknown>];
      expect(firstCall[1]).toMatchObject({
        type: 'single',
        date: '2026-12-09',
        endDate: '2026-12-10',
        allDay: true
      });
    });
  });
});
