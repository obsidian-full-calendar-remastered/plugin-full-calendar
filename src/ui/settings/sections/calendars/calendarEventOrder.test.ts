import type { EventApi } from '@fullcalendar/core';
import {
  buildSourceOrderMap,
  compareFullCalendarEventOrder,
  compareMobileDayEvents,
  compareSameTimeEvents
} from './calendarEventOrder';
import type { CalendarInfo } from '../../../../types/calendar_settings';
import type { CalendarProviderCapabilities } from '../../../../providers/Provider';
import { PluginState } from '../../../../core/PluginState';
import EventStore from '../../../../core/EventStore';
import type EventCache from '../../../../core/EventCache';

describe('calendarEventOrder (#466)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const sources: CalendarInfo[] = [
    { id: 'gcal-work', name: 'Work GCal', type: 'google', color: '#4285f4' } as CalendarInfo,
    { id: 'gtasks-1', name: 'Tasks 1', type: 'googletasks', color: '#0f9d58' } as CalendarInfo,
    {
      id: 'caldav-tasks',
      name: 'CalDAV Tasks',
      type: 'caldavtasks',
      color: '#f4b400'
    } as CalendarInfo,
    { id: 'local-1', name: 'Local', type: 'local', directory: 'cal', color: '#db4437' }
  ];

  const capsLookup = (id: string): CalendarProviderCapabilities | undefined => {
    if (id === 'gtasks-1' || id === 'caldav-tasks') {
      return {
        canCreate: true,
        canEdit: true,
        canDelete: true,
        taskSupport: 'task-only'
      };
    }
    return {
      canCreate: true,
      canEdit: true,
      canDelete: true,
      taskSupport: 'none'
    };
  };

  it('orders task-only sources before event calendars and preserves settings source index without extendedProps mutation', () => {
    const orderMap = buildSourceOrderMap(sources, capsLookup);
    const items = [
      { title: 'Alpha Meeting', source: { id: 'gcal-work' }, extendedProps: {} },
      { title: 'Zebra Local', source: { id: 'local-1' }, extendedProps: {} },
      { title: 'Beta CalDAV Task', source: { id: 'caldav-tasks' }, extendedProps: {} },
      { title: 'Omega Google Task', source: { id: 'gtasks-1' }, extendedProps: {} }
    ];

    items.sort((a, b) => compareSameTimeEvents(a, b, orderMap) || a.title.localeCompare(b.title));

    expect(items.map(i => i.title)).toEqual([
      'Omega Google Task',
      'Beta CalDAV Task',
      'Alpha Meeting',
      'Zebra Local'
    ]);
  });

  it('orders open tasks before completed tasks within the same source', () => {
    const orderMap = buildSourceOrderMap(sources, capsLookup);
    const items = [
      { title: 'A Done Task', source: { id: 'gtasks-1' }, extendedProps: { taskCompleted: true } },
      { title: 'Z Open Task', source: { id: 'gtasks-1' }, extendedProps: { taskCompleted: false } }
    ];

    items.sort((a, b) => compareSameTimeEvents(a, b, orderMap) || a.title.localeCompare(b.title));

    expect(items.map(i => i.title)).toEqual(['Z Open Task', 'A Done Task']);
  });

  it('resolves calendarId from EventStore in O(1) for FullCalendar buildSegCompareObj & shadow events', () => {
    const orderMap = buildSourceOrderMap(sources, capsLookup);
    const store = new EventStore();
    store.add({
      calendarId: 'gtasks-1',
      location: null,
      id: 'task-1',
      event: { type: 'single', title: 'Task 1', date: '2026-06-15', endDate: null, allDay: true }
    });
    store.add({
      calendarId: 'gcal-work',
      location: null,
      id: 'evt-1',
      event: { type: 'single', title: 'Event 1', date: '2026-06-15', endDate: null, allDay: true }
    });

    jest.spyOn(PluginState, 'getCache').mockReturnValue({ store } as unknown as EventCache);

    // Flattened buildSegCompareObj shape (no `source`, no `extendedProps`)
    const taskSeg = { id: 'task-1', title: 'Z Task', start: 1000, end: 1000, allDay: 1 };
    const eventShadowSeg = {
      id: 'evt-1-shadow',
      title: 'A Event',
      start: 1000,
      end: 1000,
      allDay: 1
    };

    expect(compareFullCalendarEventOrder(taskSeg, eventShadowSeg, orderMap)).toBeLessThan(0);
    expect(compareFullCalendarEventOrder(eventShadowSeg, taskSeg, orderMap)).toBeGreaterThan(0);
  });

  it('applies -duration tie-breaking before source/title in compareMobileDayEvents', () => {
    const orderMap = buildSourceOrderMap(sources, capsLookup);
    const shortEvent = {
      id: 'short',
      title: 'A Short',
      allDay: false,
      start: new Date('2026-06-15T09:00:00Z'),
      end: new Date('2026-06-15T09:30:00Z'),
      source: { id: 'gtasks-1' },
      extendedProps: {}
    } as unknown as EventApi;
    const longEvent = {
      id: 'long',
      title: 'Z Long',
      allDay: false,
      start: new Date('2026-06-15T09:00:00Z'),
      end: new Date('2026-06-15T11:00:00Z'),
      source: { id: 'gcal-work' },
      extendedProps: {}
    } as unknown as EventApi;

    expect(compareMobileDayEvents(longEvent, shortEvent, orderMap)).toBeLessThan(0);
  });
});
