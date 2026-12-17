import { DateTime } from 'luxon';
import {
  computeDefaultTimedEnd,
  isEndBeforeStart,
  normalizeTimeString,
  parseFlexibleTime,
  recurrenceIdToMasterDate,
  shiftEndDatePreservingSpan,
  toHtmlTimeInputValue,
  toSeriesLocalDate
} from './eventTimeUtils';

describe('eventTimeUtils', () => {
  describe('normalizeTimeString & toHtmlTimeInputValue', () => {
    it('zero-pads single-digit hours, normalizes 12-hour AM/PM, and formats HTML time input values', () => {
      expect(normalizeTimeString('9:05')).toBe('09:05');
      expect(normalizeTimeString('9:05:30')).toBe('09:05:30');
      expect(normalizeTimeString('2:30 PM')).toBe('14:30');
      expect(normalizeTimeString('23:58')).toBe('23:58');
      expect(toHtmlTimeInputValue('9:00')).toBe('09:00');
      expect(toHtmlTimeInputValue('9:00 AM')).toBe('09:00');
      expect(toHtmlTimeInputValue('2:15 PM')).toBe('14:15');
      expect(toHtmlTimeInputValue('2:15pm')).toBe('14:15');
      expect(toHtmlTimeInputValue('14:15:00')).toBe('14:15');
      expect(toHtmlTimeInputValue('14:15:45')).toBe('14:15:45');
      expect(parseFlexibleTime('10:00')! > parseFlexibleTime('9:00')!).toBe(true);
      // Floating RECURRENCE-ID preserves wall-clock date without shifting across masterTimezone
      expect(recurrenceIdToMasterDate('2026-06-08T02:00:00', 'America/New_York')).toBe(
        '2026-06-08'
      );
      expect(recurrenceIdToMasterDate('2026-06-09T01:00:00Z', 'America/Los_Angeles')).toBe(
        '2026-06-08'
      );
    });
  });

  describe('toSeriesLocalDate', () => {
    const instant = DateTime.fromISO('2026-07-05T22:30:00Z', { setZone: true });

    it('projects an absolute instant into an IANA or UTC series zone', () => {
      expect(toSeriesLocalDate(instant, 'Europe/Prague')).toBe('2026-07-06');
      expect(toSeriesLocalDate(instant, 'America/Los_Angeles')).toBe('2026-07-05');
      expect(toSeriesLocalDate(instant.setZone('Asia/Tokyo'), 'UTC')).toBe('2026-07-05');
    });

    it('falls back to the instant own date for missing, invalid, or lossy fixed-offset zones', () => {
      const prague = instant.setZone('Europe/Prague');
      expect(toSeriesLocalDate(prague)).toBe('2026-07-06');
      expect(toSeriesLocalDate(prague, 'Not/AZone')).toBe('2026-07-06');
      expect(toSeriesLocalDate(prague, 'UTC+1')).toBe('2026-07-06');
    });

    it('returns null for invalid instants', () => {
      expect(toSeriesLocalDate(DateTime.invalid('bad'), 'Europe/Prague')).toBeNull();
    });

    it('is shared by recurrenceIdToMasterDate (no projection into fixed-offset master zones)', () => {
      expect(recurrenceIdToMasterDate('2026-07-06T00:30:00+02:00', 'UTC+1')).toBe('2026-07-06');
    });

    it('still projects UTC instants into a fixed-offset series zone', () => {
      expect(recurrenceIdToMasterDate('2026-01-11T23:30:00Z', 'UTC+1')).toBe('2026-01-12');
    });
  });

  describe('computeDefaultTimedEnd', () => {
    it('adds 1 hour on the same day without setting endDate', () => {
      expect(computeDefaultTimedEnd('2026-06-01', '09:00')).toEqual({
        endDate: null,
        endTime: '10:00',
        crossedMidnight: false
      });
      expect(computeDefaultTimedEnd('2026-06-01', '9:30')).toEqual({
        endDate: null,
        endTime: '10:30',
        crossedMidnight: false
      });
    });

    it('rolls endDate forward when adding default duration crosses midnight', () => {
      expect(computeDefaultTimedEnd('2026-06-01', '23:30')).toEqual({
        endDate: '2026-06-02',
        endTime: '00:30',
        crossedMidnight: true
      });
      expect(computeDefaultTimedEnd('2026-06-01', '23:58')).toEqual({
        endDate: '2026-06-02',
        endTime: '00:58',
        crossedMidnight: true
      });
      expect(computeDefaultTimedEnd('2026-12-31', '23:30')).toEqual({
        endDate: '2027-01-01',
        endTime: '00:30',
        crossedMidnight: true
      });
      // Leap year boundary
      expect(computeDefaultTimedEnd('2028-02-28', '23:30')).toEqual({
        endDate: '2028-02-29',
        endTime: '00:30',
        crossedMidnight: true
      });
      // 24:00 rolls to next day 01:00
      expect(computeDefaultTimedEnd('2026-06-01', '24:00')).toEqual({
        endDate: '2026-06-02',
        endTime: '01:00',
        crossedMidnight: true
      });
    });

    it('handles empty startDate without producing a synthetic endDate while still flagging midnight rollover', () => {
      expect(computeDefaultTimedEnd('', '23:30')).toEqual({
        endDate: null,
        endTime: '00:30',
        crossedMidnight: true
      });
    });

    it('returns null for empty or invalid startTime', () => {
      expect(computeDefaultTimedEnd('2026-06-01', '')).toBeNull();
      expect(computeDefaultTimedEnd('2026-06-01', 'invalid')).toBeNull();
    });
  });

  describe('shiftEndDatePreservingSpan', () => {
    it('keeps single-day events aligned to the new start date', () => {
      expect(shiftEndDatePreservingSpan('2026-06-01', '2026-06-01', '2026-06-10')).toBe(
        '2026-06-10'
      );
    });

    it('preserves multi-day spans when the start date moves', () => {
      expect(shiftEndDatePreservingSpan('2026-06-01', '2026-06-03', '2026-06-10')).toBe(
        '2026-06-12'
      );
    });

    it('defaults to the new start date when previous endDate is empty or earlier', () => {
      expect(shiftEndDatePreservingSpan('2026-06-05', '', '2026-06-10')).toBe('2026-06-10');
      expect(shiftEndDatePreservingSpan('2026-06-05', '2026-06-01', '2026-06-10')).toBe(
        '2026-06-10'
      );
    });
  });

  describe('isEndBeforeStart', () => {
    it('flags end dates earlier than start date', () => {
      expect(
        isEndBeforeStart({
          startDate: '2026-06-05',
          endDate: '2026-06-04',
          allDay: true
        })
      ).toBe(true);
    });

    it('flags same-day end times strictly earlier than start time (including empty startDate with non-empty endDate)', () => {
      expect(
        isEndBeforeStart({
          startDate: '2026-06-05',
          endDate: '2026-06-05',
          allDay: false,
          startTime: '23:30',
          endTime: '00:30'
        })
      ).toBe(true);

      expect(
        isEndBeforeStart({
          startDate: '',
          endDate: '2026-06-01',
          allDay: false,
          startTime: '14:00',
          endTime: '10:00'
        })
      ).toBe(true);
    });

    it('allows zero-duration events and valid overnight / multi-day spans', () => {
      expect(
        isEndBeforeStart({
          startDate: '2026-06-05',
          endDate: '2026-06-05',
          allDay: false,
          startTime: '10:00',
          endTime: '10:00'
        })
      ).toBe(false);

      expect(
        isEndBeforeStart({
          startDate: '2026-06-05',
          endDate: '2026-06-06',
          allDay: false,
          startTime: '23:30',
          endTime: '00:30'
        })
      ).toBe(false);
    });
  });
});
