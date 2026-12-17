import { DateTime, Settings } from 'luxon';
import { TimeEngine } from './TimeEngine';
import type EventCache from './EventCache';
import type { TimeState } from './TimeEngine';
import type { OFCEvent } from '../types';

function createTimeEngine(events: { id: string; event: OFCEvent }[]): TimeEngine {
  const cache = {
    store: {
      getAllEvents: () => events.map(({ id, event }) => ({ id, event, location: null }))
    },
    broadcastTimeTick: jest.fn()
  } as unknown as EventCache;

  return new TimeEngine(cache);
}

async function buildState(
  events: { id: string; event: OFCEvent }[],
  nowIso: string
): Promise<TimeState> {
  const targetNow = DateTime.fromISO(nowIso);
  Settings.now = () => targetNow.toMillis();

  const engine = createTimeEngine(events);
  const internals = engine as unknown as {
    rebuildOccurrenceCache: () => Promise<void>;
    calculateCurrentState: (now: DateTime) => TimeState;
  };

  await internals.rebuildOccurrenceCache();
  return internals.calculateCurrentState(targetNow);
}

describe('TimeEngine', () => {
  afterEach(() => {
    Settings.now = () => Date.now();
  });

  it('builds timed single event occurrences in the event source timezone', async () => {
    Settings.now = () => Date.parse('2026-06-15T11:00:00.000Z');

    const event = {
      type: 'single',
      title: 'New York meeting',
      date: '2026-06-15',
      startTime: '10:00',
      endTime: '11:00',
      timezone: 'America/New_York',
      allDay: false,
      endDate: null
    } as OFCEvent;

    const engine = createTimeEngine([{ id: 'evt-1', event }]);
    const rebuildOccurrenceCache = (
      engine as unknown as { rebuildOccurrenceCache: () => Promise<void> }
    ).rebuildOccurrenceCache.bind(engine);
    await rebuildOccurrenceCache();

    const occurrence = engine.getOccurrenceCache()[0];
    expect(occurrence).toBeDefined();
    expect(occurrence.start.toUTC().toISO()).toBe('2026-06-15T14:00:00.000Z');
    expect(occurrence.end.toUTC().toISO()).toBe('2026-06-15T15:00:00.000Z');
  });

  it('builds timed rrule event occurrences from the timed source timezone start', async () => {
    Settings.now = () => Date.parse('2026-06-15T11:00:00.000Z');

    const event = {
      type: 'rrule',
      title: 'Recurring New York meeting',
      startDate: '2026-06-15',
      startTime: '10:00',
      endTime: '11:00',
      timezone: 'America/New_York',
      allDay: false,
      endDate: null,
      rrule: 'RRULE:FREQ=DAILY;COUNT=1',
      skipDates: []
    } as OFCEvent;

    const engine = createTimeEngine([{ id: 'evt-rrule-1', event }]);
    const rebuildOccurrenceCache = (
      engine as unknown as { rebuildOccurrenceCache: () => Promise<void> }
    ).rebuildOccurrenceCache.bind(engine);
    await rebuildOccurrenceCache();

    const occurrence = engine.getOccurrenceCache()[0];
    expect(occurrence).toBeDefined();
    expect(occurrence.start.toUTC().toISO()).toBe('2026-06-15T14:00:00.000Z');
    expect(occurrence.end.toUTC().toISO()).toBe('2026-06-15T15:00:00.000Z');
  });

  it('does not include all-day task events in current or upcoming time state', async () => {
    const allDayTask = {
      type: 'single',
      title: 'All-day task',
      date: '2026-06-15',
      endDate: null,
      allDay: true,
      completed: false
    } as OFCEvent;
    const upcomingAllDayTask = {
      type: 'single',
      title: 'Tomorrow all-day task',
      date: '2026-06-16',
      endDate: null,
      allDay: true,
      completed: false
    } as OFCEvent;

    const state = await buildState(
      [
        { id: 'task-current', event: allDayTask },
        { id: 'task-upcoming', event: upcomingAllDayTask }
      ],
      '2026-06-15T12:00:00.000'
    );

    expect(state.current).toBeNull();
    expect(state.upcoming).toEqual([]);
  });

  it('prefers a timed current event over an all-day current event', async () => {
    const allDayEvent = {
      type: 'single',
      title: 'All-day event',
      date: '2026-06-15',
      endDate: null,
      allDay: true
    } as OFCEvent;
    const timedEvent = {
      type: 'single',
      title: 'Scheduled event',
      date: '2026-06-15',
      startTime: '11:00',
      endTime: '12:30',
      allDay: false,
      endDate: null
    } as OFCEvent;

    const state = await buildState(
      [
        { id: 'all-day', event: allDayEvent },
        { id: 'timed', event: timedEvent }
      ],
      '2026-06-15T12:00:00.000'
    );

    expect(state.current?.id).toBe('timed');
  });

  it('normalizes Windows timezone identifiers via Timezone module', async () => {
    Settings.now = () => Date.parse('2026-06-15T08:00:00.000Z');

    const event = {
      type: 'single',
      title: 'Berlin meeting',
      date: '2026-06-15',
      startTime: '10:00',
      endTime: '11:00',
      timezone: 'W. Europe Standard Time', // Normalizes to Europe/Berlin (UTC+2 in summer)
      allDay: false,
      endDate: null
    } as OFCEvent;

    const engine = createTimeEngine([{ id: 'evt-berlin', event }]);
    const rebuildOccurrenceCache = (
      engine as unknown as { rebuildOccurrenceCache: () => Promise<void> }
    ).rebuildOccurrenceCache.bind(engine);
    await rebuildOccurrenceCache();

    const occurrence = engine.getOccurrenceCache()[0];
    expect(occurrence).toBeDefined();
    // 10:00 Berlin (UTC+2) is 08:00 UTC
    expect(occurrence.start.toUTC().toISO()).toBe('2026-06-15T08:00:00.000Z');
    expect(occurrence.end.toUTC().toISO()).toBe('2026-06-15T09:00:00.000Z');
  });

  it('does not enter an infinite 500ms rebuild/tick loop when total occurrences < MAX_OCCURRENCES / 2', async () => {
    jest.useFakeTimers();
    try {
      Settings.now = () => Date.parse('2026-06-15T08:00:00.000Z');
      const getAllEvents = jest.fn(() => [
        {
          id: 'evt-1',
          location: null,
          event: {
            type: 'single',
            title: 'Single Event',
            date: '2026-06-15',
            startTime: '10:00',
            endTime: '11:00',
            allDay: false,
            endDate: null
          }
        }
      ]);
      const broadcastTimeTick = jest.fn();
      const cache = { store: { getAllEvents }, broadcastTimeTick } as unknown as EventCache;
      const engine = new TimeEngine(cache);

      await engine.start();
      expect(getAllEvents).toHaveBeenCalledTimes(1);
      expect(broadcastTimeTick).toHaveBeenCalledTimes(1);

      engine.scheduleCacheRebuild();
      await jest.advanceTimersByTimeAsync(5000);

      // Should rebuild once after the 500ms debounce and tick once, NOT loop every 500ms.
      expect(getAllEvents).toHaveBeenCalledTimes(2);
      expect(broadcastTimeTick).toHaveBeenCalledTimes(2);

      engine.stop();
    } finally {
      jest.useRealTimers();
    }
  });

  it('replenishes when approaching cacheHorizonEnd even if not count-truncated, and prunes final expired event', async () => {
    jest.useFakeTimers();
    try {
      let currentNow = Date.parse('2026-06-01T08:00:00.000Z');
      Settings.now = () => currentNow;

      const getAllEvents = jest.fn(() => [
        {
          id: 'rec-daily',
          location: null,
          event: {
            type: 'recurring',
            title: 'Daily Standup',
            fcrDaily: true,
            startRecur: '2026-06-01',
            startTime: '09:00',
            endTime: '09:30',
            allDay: false,
            endDate: null,
            skipDates: []
          }
        }
      ]);
      const broadcastTimeTick = jest.fn();
      const cache = { store: { getAllEvents }, broadcastTimeTick } as unknown as EventCache;
      const engine = new TimeEngine(cache);

      await engine.start();
      expect(getAllEvents).toHaveBeenCalledTimes(1);
      expect(engine.getOccurrenceCache().length).toBeLessThan(10);

      // Advance 6 days: within 2 days of the 7-day lookahead horizon -> tick() must replenish!
      currentNow = Date.parse('2026-06-07T08:00:00.000Z');
      await jest.advanceTimersByTimeAsync(60_000 + 600);
      expect(getAllEvents.mock.calls.length).toBeGreaterThanOrEqual(2);

      // If all cached events expire with no future events, final expired occurrence is pruned to [].
      getAllEvents.mockReturnValue([]);
      engine.scheduleCacheRebuild();
      await jest.advanceTimersByTimeAsync(600);
      expect(engine.getOccurrenceCache()).toHaveLength(0);

      engine.stop();
    } finally {
      jest.useRealTimers();
    }
  });

  it('prunes mid-array ended events while earlier all-day event is active and computes overnight recurring duration', async () => {
    jest.useFakeTimers();
    try {
      let currentNow = Date.parse('2026-06-01T10:00:00.000Z');
      Settings.now = () => currentNow;

      const getAllEvents = jest.fn(() => [
        {
          id: 'all-day-1',
          location: null,
          event: {
            type: 'single',
            title: 'All Day Event',
            date: '2026-06-01',
            endDate: null,
            allDay: true
          }
        },
        {
          id: 'short-1',
          location: null,
          event: {
            type: 'single',
            title: 'Short Morning Event',
            date: '2026-06-01',
            endDate: null,
            startTime: '10:00',
            endTime: '10:30',
            allDay: false,
            timezone: 'UTC'
          }
        },
        {
          id: 'overnight-rec',
          location: null,
          event: {
            type: 'recurring',
            title: 'Night Shift',
            fcrDaily: true,
            startRecur: '2026-06-01',
            startTime: '23:00',
            endTime: '01:00',
            allDay: false,
            endDate: null,
            skipDates: [],
            timezone: 'UTC'
          }
        }
      ]);
      const broadcastTimeTick = jest.fn();
      const cache = { store: { getAllEvents }, broadcastTimeTick } as unknown as EventCache;
      const engine = new TimeEngine(cache);

      await engine.start();
      const overnightOcc = engine.getOccurrenceCache().find(occ => occ.id === 'overnight-rec');
      expect(overnightOcc).toBeDefined();
      expect(overnightOcc?.end.diff(overnightOcc.start, 'hours').hours).toBe(2);

      // Advance past short-1 (10:30) while all-day-1 is still active -> short-1 must be pruned.
      currentNow = Date.parse('2026-06-01T11:00:00.000Z');
      await jest.advanceTimersByTimeAsync(60_000);
      expect(engine.getOccurrenceCache().some(occ => occ.id === 'short-1')).toBe(false);
      expect(engine.getOccurrenceCache().some(occ => occ.id === 'all-day-1')).toBe(true);

      engine.stop();
    } finally {
      jest.useRealTimers();
    }
  });

  it('computes next-day end for overnight single timed events without endDate', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(Date.parse('2026-06-01T23:30:00.000Z'));
      const getAllEvents = jest.fn(() => [
        {
          id: 'overnight-single',
          location: null,
          event: {
            type: 'single',
            title: 'Late Night Focus',
            date: '2026-06-01',
            endDate: null,
            startTime: '23:00',
            endTime: '01:00',
            allDay: false,
            timezone: 'UTC'
          }
        }
      ]);
      const cache = {
        store: { getAllEvents },
        broadcastTimeTick: jest.fn()
      } as unknown as EventCache;
      const engine = new TimeEngine(cache);

      await engine.start();
      const occ = engine.getOccurrenceCache().find(item => item.id === 'overnight-single');
      expect(occ).toBeDefined();
      expect(occ?.end.diff(occ.start, 'hours').hours).toBe(2);

      engine.stop();
    } finally {
      jest.useRealTimers();
    }
  });

  it('preserves endRecur boundary occurrence in positive UTC offsets and spans multi-day recurring endDate', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(Date.parse('2026-06-01T00:00:00.000Z'));
      const getAllEvents = jest.fn(() => [
        {
          id: 'tokyo-boundary',
          location: null,
          event: {
            type: 'recurring',
            title: 'Tokyo Evening',
            fcrDaily: true,
            startRecur: '2026-06-01',
            endRecur: '2026-06-01',
            startTime: '20:00',
            endTime: '21:00',
            allDay: false,
            endDate: null,
            skipDates: [],
            timezone: 'Asia/Tokyo'
          }
        },
        {
          id: 'multiday-rec',
          location: null,
          event: {
            type: 'recurring',
            title: 'Three-Day Sprint',
            fcrDaily: false,
            daysOfWeek: ['M'],
            startRecur: '2026-06-01',
            endRecur: '2026-06-01',
            allDay: true,
            endDate: '2026-06-03',
            skipDates: [],
            timezone: 'UTC'
          }
        }
      ]);
      const cache = {
        store: { getAllEvents },
        broadcastTimeTick: jest.fn()
      } as unknown as EventCache;
      const engine = new TimeEngine(cache);

      await engine.start();
      const occs = engine.getOccurrenceCache();
      expect(occs.some(o => o.id === 'tokyo-boundary')).toBe(true);

      const multi = occs.find(o => o.id === 'multiday-rec');
      expect(multi).toBeDefined();
      expect(multi?.end.toISODate()).toBe('2026-06-03');

      engine.stop();
    } finally {
      jest.useRealTimers();
    }
  });
});
