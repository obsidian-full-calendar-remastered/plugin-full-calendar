import {
  computeDefaultTimedEnd,
  isEndBeforeStart,
  normalizeTimeString,
  shiftEndDatePreservingSpan,
  shiftEndForStartTimeChange
} from './eventTimeUtils';

describe('eventTimeUtils', () => {
  describe('normalizeTimeString', () => {
    it('zero-pads single-digit hours and preserves already padded values', () => {
      expect(normalizeTimeString('9:05')).toBe('09:05');
      expect(normalizeTimeString('9:05:30')).toBe('09:05:30');
      expect(normalizeTimeString('23:58')).toBe('23:58');
    });
  });

  describe('computeDefaultTimedEnd', () => {
    it('adds 1 hour on the same day without setting endDate', () => {
      expect(computeDefaultTimedEnd('2026-06-01', '09:00')).toEqual({
        endDate: null,
        endTime: '10:00'
      });
      expect(computeDefaultTimedEnd('2026-06-01', '9:30')).toEqual({
        endDate: null,
        endTime: '10:30'
      });
    });

    it('rolls endDate forward when adding default duration crosses midnight', () => {
      expect(computeDefaultTimedEnd('2026-06-01', '23:30')).toEqual({
        endDate: '2026-06-02',
        endTime: '00:30'
      });
      expect(computeDefaultTimedEnd('2026-06-01', '23:58')).toEqual({
        endDate: '2026-06-02',
        endTime: '00:58'
      });
      expect(computeDefaultTimedEnd('2026-12-31', '23:30')).toEqual({
        endDate: '2027-01-01',
        endTime: '00:30'
      });
      // Leap year boundary
      expect(computeDefaultTimedEnd('2028-02-28', '23:30')).toEqual({
        endDate: '2028-02-29',
        endTime: '00:30'
      });
      // 24:00 rolls to next day 01:00
      expect(computeDefaultTimedEnd('2026-06-01', '24:00')).toEqual({
        endDate: '2026-06-02',
        endTime: '01:00'
      });
    });

    it('handles empty startDate without producing a synthetic endDate', () => {
      expect(computeDefaultTimedEnd('', '23:30')).toEqual({
        endDate: null,
        endTime: '00:30'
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

  describe('shiftEndForStartTimeChange', () => {
    it('preserves existing positive duration and rolls endDate forward across midnight', () => {
      expect(
        shiftEndForStartTimeChange({
          date: '2026-06-01',
          oldStartTime: '09:00',
          newStartTime: '23:58',
          oldEndDate: '2026-06-01',
          oldEndTime: '10:00',
          allowMultiDayOverflow: true
        })
      ).toEqual({
        endDate: '2026-06-02',
        endTime: '00:58'
      });

      expect(
        shiftEndForStartTimeChange({
          date: '2026-06-01',
          oldStartTime: '09:00',
          newStartTime: '23:00',
          oldEndDate: '2026-06-01',
          oldEndTime: '11:30',
          allowMultiDayOverflow: true
        })
      ).toEqual({
        endDate: '2026-06-02',
        endTime: '01:30'
      });
    });

    it('brings endDate back to start date when an overnight event moves back to daytime', () => {
      expect(
        shiftEndForStartTimeChange({
          date: '2026-06-01',
          oldStartTime: '23:30',
          newStartTime: '14:00',
          oldEndDate: '2026-06-02',
          oldEndTime: '00:30',
          allowMultiDayOverflow: true
        })
      ).toEqual({
        endDate: '2026-06-01',
        endTime: '15:00'
      });
    });

    it('defaults to 60 minutes when oldEndTime is blank', () => {
      expect(
        shiftEndForStartTimeChange({
          date: '2026-06-01',
          oldStartTime: '10:00',
          newStartTime: '23:30',
          oldEndDate: '2026-06-01',
          oldEndTime: '',
          allowMultiDayOverflow: true
        })
      ).toEqual({
        endDate: '2026-06-02',
        endTime: '00:30'
      });
    });

    it('clears endTime instead of overflowing to next day when multi-day is disallowed', () => {
      expect(
        shiftEndForStartTimeChange({
          date: '2026-06-01',
          oldStartTime: '09:00',
          newStartTime: '23:30',
          oldEndDate: '2026-06-01',
          oldEndTime: '10:00',
          allowMultiDayOverflow: false
        })
      ).toEqual({
        endDate: '2026-06-01',
        endTime: ''
      });
    });

    it('preserves zero-duration events and >=24h multi-day durations', () => {
      // Sub-minute negative diff must not produce -0 duration
      expect(
        shiftEndForStartTimeChange({
          date: '2026-06-01',
          oldStartTime: '09:00:30',
          newStartTime: '11:00',
          oldEndDate: '2026-06-01',
          oldEndTime: '09:00:00',
          allowMultiDayOverflow: true
        })
      ).toEqual({
        endDate: '2026-06-01',
        endTime: '12:00'
      });
      expect(
        shiftEndForStartTimeChange({
          date: '2026-06-01',
          oldStartTime: '10:00',
          newStartTime: '11:00',
          oldEndDate: '2026-06-01',
          oldEndTime: '10:00',
          allowMultiDayOverflow: true
        })
      ).toEqual({
        endDate: '2026-06-01',
        endTime: '11:00'
      });

      expect(
        shiftEndForStartTimeChange({
          date: '2026-06-01',
          oldStartTime: '09:00',
          newStartTime: '10:00',
          oldEndDate: '2026-06-03',
          oldEndTime: '17:00',
          allowMultiDayOverflow: true
        })
      ).toEqual({
        endDate: '2026-06-03',
        endTime: '18:00'
      });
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
