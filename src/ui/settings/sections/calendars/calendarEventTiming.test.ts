/**
 * @jest-environment jsdom
 */
import type { EventApi } from '@fullcalendar/core';
import {
  DEFAULT_TIMED_EVENT_DURATION_MS,
  ENDED_EVENT_CLASS,
  getTimedEventEndMs,
  isTimedEventEnded,
  rekeyMovedEventElements,
  stampEndedEventElement,
  syncEndedEventElements
} from './calendarEventTiming';

describe('calendarEventTiming', () => {
  const mkEvent = (overrides: Partial<EventApi>): EventApi =>
    ({
      allDay: false,
      start: new Date('2026-12-26T10:00:00Z'),
      end: new Date('2026-12-26T11:00:00Z'),
      display: 'auto',
      extendedProps: {},
      ...overrides
    }) as unknown as EventApi;

  describe('getTimedEventEndMs', () => {
    it('returns null for all-day, shadow, agent-ghost, background, or missing-start events', () => {
      expect(getTimedEventEndMs(mkEvent({ allDay: true }))).toBeNull();
      expect(getTimedEventEndMs(mkEvent({ extendedProps: { isShadow: true } }))).toBeNull();
      expect(getTimedEventEndMs(mkEvent({ extendedProps: { isAgentGhost: true } }))).toBeNull();
      expect(getTimedEventEndMs(mkEvent({ display: 'background' }))).toBeNull();
      expect(getTimedEventEndMs(mkEvent({ display: 'inverse-background' }))).toBeNull();
      expect(getTimedEventEndMs(mkEvent({ start: null, end: null }))).toBeNull();
    });

    it('falls back to start + 1 hour when event.end is null', () => {
      const start = new Date('2026-12-26T10:00:00Z');
      expect(getTimedEventEndMs(mkEvent({ start, end: null }))).toBe(
        start.getTime() + DEFAULT_TIMED_EVENT_DURATION_MS
      );
    });

    it('returns exact end timestamp when present', () => {
      const end = new Date('2026-12-26T10:30:00Z');
      expect(getTimedEventEndMs(mkEvent({ end }))).toBe(end.getTime());
    });
  });

  describe('isTimedEventEnded', () => {
    it('uses <= boundary matching findCurrentOrNextEvent', () => {
      const now = 1_000_000;
      expect(isTimedEventEnded(null, now)).toBe(false);
      expect(isTimedEventEnded(now - 1, now)).toBe(true);
      expect(isTimedEventEnded(now, now)).toBe(true);
      expect(isTimedEventEnded(now + 1, now)).toBe(false);
    });
  });

  describe('stampEndedEventElement & syncEndedEventElements', () => {
    it('refreshes stale data-ofc-end-ms on mounted elements after drag/resize and strips when disabled', () => {
      const container = document.createElement('div');
      const el = document.createElement('div');
      el.setAttribute('data-event-instance-key', 'evt-1::1000');
      container.appendChild(el);

      const pastEnd = new Date('2026-12-26T09:00:00Z');
      const futureEnd = new Date('2026-12-26T15:00:00Z');
      const nowMs = new Date('2026-12-26T12:00:00Z').getTime();

      stampEndedEventElement(el, pastEnd.getTime(), true, nowMs);
      expect(el.classList.contains(ENDED_EVENT_CLASS)).toBe(true);
      expect(el.dataset.ofcEndMs).toBe(String(pastEnd.getTime()));

      // Simulate event dragged/resized into the future without remounting DOM
      const updatedEvent = mkEvent({ id: 'evt-1', end: futureEnd });
      syncEndedEventElements(container, {
        enabled: true,
        events: [updatedEvent],
        getInstanceKey: () => 'evt-1::1000',
        nowMs
      });
      expect(el.dataset.ofcEndMs).toBe(String(futureEnd.getTime()));
      expect(el.classList.contains(ENDED_EVENT_CLASS)).toBe(false);

      // Re-dim when past and strip cleanly when disabled
      stampEndedEventElement(el, pastEnd.getTime(), true, nowMs);
      expect(el.classList.contains(ENDED_EVENT_CLASS)).toBe(true);
      syncEndedEventElements(container, { enabled: false, nowMs });
      expect(el.classList.contains(ENDED_EVENT_CLASS)).toBe(false);
    });

    it('rekeys moved DOM nodes on same-day drag/keyboard moves when Preact reuses elements', () => {
      const container = document.createElement('div');
      const el = document.createElement('div');
      el.setAttribute('data-event-instance-key', 'ev-move::1000');
      container.appendChild(el);

      const nowMs = new Date('2026-12-26T12:00:00Z').getTime();
      const pastEnd = new Date('2026-12-26T10:00:00Z').getTime();
      const futureEnd = new Date('2026-12-26T19:00:00Z').getTime();

      stampEndedEventElement(el, pastEnd, true, nowMs);
      expect(el.classList.contains(ENDED_EVENT_CLASS)).toBe(true);

      rekeyMovedEventElements(container, {
        oldInstanceKey: 'ev-move::1000',
        newInstanceKey: 'ev-move::2000',
        newEndMs: futureEnd,
        enabled: true,
        nowMs
      });

      expect(el.getAttribute('data-event-instance-key')).toBe('ev-move::2000');
      expect(el.dataset.ofcEndMs).toBe(String(futureEnd));
      expect(el.classList.contains(ENDED_EVENT_CLASS)).toBe(false);
    });

    it('skips dataset writes when disabled and avoids double-toggling when enabled', () => {
      const container = document.createElement('div');
      const el = document.createElement('div');
      el.setAttribute('data-event-instance-key', 'ev-perf::1000');
      container.appendChild(el);

      const toggleSpy = jest.spyOn(el.classList, 'toggle');
      const pastEvent = mkEvent({ id: 'ev-perf', end: new Date('2026-12-26T08:00:00Z') });
      const nowMs = new Date('2026-12-26T12:00:00Z').getTime();

      syncEndedEventElements(container, {
        enabled: false,
        events: [pastEvent],
        getInstanceKey: () => 'ev-perf::1000',
        nowMs
      });
      expect(el.dataset.ofcEndMs).toBeUndefined();
      expect(toggleSpy).not.toHaveBeenCalled();

      syncEndedEventElements(container, {
        enabled: true,
        events: [pastEvent],
        getInstanceKey: () => 'ev-perf::1000',
        nowMs
      });
      expect(el.classList.contains(ENDED_EVENT_CLASS)).toBe(true);
      expect(toggleSpy).toHaveBeenCalledTimes(1);
    });
  });
});
