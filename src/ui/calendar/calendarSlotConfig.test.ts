import type { Calendar } from '@fullcalendar/core';
import {
  DEFAULT_SLOT_DURATION,
  TIMELINE_MULTI_DAY_DEFAULT_SLOT,
  applyResolvedSlotOptionsToCalendar,
  formatMinutesAsDuration,
  getCompatibleSlotLabelIntervals,
  getCompatibleSnapDurations,
  isMultiDayTimelineView,
  normalizeDurationOption,
  parseDurationToMinutes,
  resolveEffectiveSlotOptions,
  resolveEffectiveSnapDuration,
  resolveEffectiveStepMs,
  resolveViewSlotOptions
} from './calendarSlotConfig';

describe('calendarSlotConfig', () => {
  describe('parseDurationToMinutes & normalization', () => {
    it('parses HH:mm:ss, HH:mm, duration objects, and positive numbers', () => {
      expect(parseDurationToMinutes('00:15:00')).toBe(15);
      expect(parseDurationToMinutes('00:15')).toBe(15);
      expect(parseDurationToMinutes('01:30:00')).toBe(90);
      expect(parseDurationToMinutes({ hours: 0, minutes: 20 })).toBe(20);
      expect(parseDurationToMinutes(900_000)).toBe(15);
    });

    it('rejects empty, invalid, zero, or out-of-range durations', () => {
      expect(parseDurationToMinutes('')).toBeNull();
      expect(parseDurationToMinutes('00:00:00')).toBeNull();
      expect(parseDurationToMinutes('00:75:00')).toBeNull();
      expect(parseDurationToMinutes('invalid')).toBeNull();
      expect(parseDurationToMinutes(-60_000)).toBeNull();
      expect(normalizeDurationOption('')).toBeUndefined();
      expect(normalizeDurationOption('00:15')).toBe('00:15:00');
      expect(formatMinutesAsDuration(120)).toBe('02:00:00');
    });
  });

  describe('compatibility helpers', () => {
    it('returns only compatible slotLabelInterval multiples', () => {
      expect(getCompatibleSlotLabelIntervals('00:30:00')).toEqual([
        '00:30:00',
        '01:00:00',
        '02:00:00'
      ]);
      expect(getCompatibleSlotLabelIntervals('00:20:00')).toEqual([
        '00:20:00',
        '01:00:00',
        '02:00:00'
      ]);
      expect(getCompatibleSlotLabelIntervals('00:15:00')).toEqual([
        '00:15:00',
        '00:30:00',
        '01:00:00',
        '02:00:00'
      ]);
    });

    it('returns only strict divisor snapDurations', () => {
      expect(getCompatibleSnapDurations('00:30:00')).toEqual([
        '00:01:00',
        '00:02:00',
        '00:03:00',
        '00:05:00',
        '00:06:00',
        '00:10:00',
        '00:15:00'
      ]);
      expect(getCompatibleSnapDurations('00:15:00')).toEqual(['00:01:00', '00:03:00', '00:05:00']);
      expect(getCompatibleSnapDurations('00:05:00')).toEqual(['00:01:00']);
    });

    it('drops incompatible snapDuration and slotLabelInterval during layering normalization', () => {
      expect(resolveEffectiveSnapDuration('00:20:00', '00:15:00')).toBeUndefined();
      expect(resolveEffectiveSnapDuration('00:20:00', '00:05:00')).toBe('00:05:00');
      expect(
        resolveEffectiveSlotOptions({
          slotDuration: '00:20',
          slotLabelInterval: '00:30:00',
          snapDuration: '00:15:00'
        })
      ).toEqual({
        slotDuration: '00:20:00'
      });
    });

    it('accepts duration objects and millisecond numbers for snapDuration', () => {
      expect(
        resolveEffectiveSlotOptions({
          slotDuration: '00:30:00',
          snapDuration: { minutes: 5 }
        })
      ).toEqual({
        slotDuration: '00:30:00',
        snapDuration: '00:05:00'
      });
      expect(
        resolveEffectiveSlotOptions({
          slotDuration: '00:30:00',
          snapDuration: 300_000
        })
      ).toEqual({
        slotDuration: '00:30:00',
        snapDuration: '00:05:00'
      });
    });
  });

  describe('resolveViewSlotOptions', () => {
    it('guards multi-day timeline views against sub-hour slotDuration and 1-min snapDuration', () => {
      expect(isMultiDayTimelineView('resourceTimelineWeek')).toBe(true);
      expect(isMultiDayTimelineView('resourceTimelineMulti')).toBe(true);
      expect(isMultiDayTimelineView('resourceTimelineDay')).toBe(false);

      const resolved = resolveViewSlotOptions('resourceTimelineMulti', {
        slotDuration: '00:15:00',
        slotLabelInterval: '00:15:00',
        snapDuration: '00:01:00'
      });
      expect(resolved).toEqual({
        slotDuration: TIMELINE_MULTI_DAY_DEFAULT_SLOT,
        slotLabelInterval: TIMELINE_MULTI_DAY_DEFAULT_SLOT,
        snapDuration: undefined
      });
    });

    it('preserves explicit >= 1h slotDuration on timeline embeds while still blocking snapDuration', () => {
      const resolved = resolveViewSlotOptions(
        'resourceTimelineWeek',
        {
          slotDuration: '01:00:00',
          slotLabelInterval: '02:00:00',
          snapDuration: '00:01:00'
        },
        { allowExplicitTimelineSlot: true }
      );
      expect(resolved).toEqual({
        slotDuration: '01:00:00',
        slotLabelInterval: '02:00:00',
        snapDuration: undefined
      });
    });

    it('applies baseline slot, label, and compatible snap on timeGrid views', () => {
      expect(
        resolveViewSlotOptions('timeGridWeek', {
          slotDuration: '00:15:00',
          slotLabelInterval: '00:30:00',
          snapDuration: '00:05:00'
        })
      ).toEqual({
        slotDuration: '00:15:00',
        slotLabelInterval: '00:30:00',
        snapDuration: '00:05:00'
      });
      expect(resolveViewSlotOptions('timeGridWeek', undefined)).toEqual({
        slotDuration: undefined,
        slotLabelInterval: undefined,
        snapDuration: undefined
      });
      expect(
        resolveViewSlotOptions('timeGridWeek', { slotDuration: DEFAULT_SLOT_DURATION })
      ).toEqual({
        slotDuration: undefined,
        slotLabelInterval: undefined,
        snapDuration: undefined
      });
    });
  });

  describe('resolveEffectiveStepMs', () => {
    it('uses snapDuration when valid and dividing slotDuration, else falls back to slotDuration', () => {
      const mkCal = (slotDuration: unknown, snapDuration: unknown) =>
        ({
          getOption: (name: string) => (name === 'slotDuration' ? slotDuration : snapDuration)
        }) as unknown as Calendar;

      expect(resolveEffectiveStepMs(mkCal('00:30:00', '00:05:00'))).toBe(5 * 60_000);
      expect(resolveEffectiveStepMs(mkCal('00:05:00', '00:15:00'))).toBe(5 * 60_000);
      expect(resolveEffectiveStepMs(mkCal('00:20:00', '00:15:00'))).toBe(20 * 60_000);
      expect(resolveEffectiveStepMs(mkCal('00:15:00', undefined))).toBe(15 * 60_000);
      expect(resolveEffectiveStepMs(null)).toBe(30 * 60_000);
    });
  });

  describe('applyResolvedSlotOptionsToCalendar', () => {
    it('avoids spurious setOption calls when omitted defaults already match', () => {
      const setOption = jest.fn();
      const cal = {
        getOption: () => undefined,
        setOption
      } as unknown as Calendar;

      applyResolvedSlotOptionsToCalendar(cal, {
        slotDuration: undefined,
        slotLabelInterval: undefined,
        snapDuration: undefined
      });
      expect(setOption).not.toHaveBeenCalled();
    });

    it('reverts slotDuration to DEFAULT_SLOT_DURATION when resetting from custom value', () => {
      const setOption = jest.fn();
      const options: Record<string, unknown> = {
        slotDuration: '00:15:00',
        slotLabelInterval: '00:30:00',
        snapDuration: '00:05:00'
      };
      const cal = {
        getOption: (name: string) => options[name],
        setOption
      } as unknown as Calendar;

      applyResolvedSlotOptionsToCalendar(cal, {
        slotDuration: undefined,
        slotLabelInterval: undefined,
        snapDuration: undefined
      });
      expect(setOption).toHaveBeenCalledWith('slotDuration', DEFAULT_SLOT_DURATION);
      expect(setOption).toHaveBeenCalledWith('slotLabelInterval', undefined);
      expect(setOption).toHaveBeenCalledWith('snapDuration', undefined);
    });

    it('sets all three options unconditionally on mocks without getOption', () => {
      const setOption = jest.fn();
      const cal = { setOption } as unknown as Calendar;

      applyResolvedSlotOptionsToCalendar(cal, {
        slotDuration: undefined,
        slotLabelInterval: '01:00:00',
        snapDuration: '00:15:00'
      });
      expect(setOption).toHaveBeenCalledWith('slotDuration', DEFAULT_SLOT_DURATION);
      expect(setOption).toHaveBeenCalledWith('slotLabelInterval', '01:00:00');
      expect(setOption).toHaveBeenCalledWith('snapDuration', '00:15:00');
    });
  });
});
