import { DateTime } from 'luxon';
import { resolveDateAnchor, isDateAnchorPreset, DATE_ANCHOR_PRESETS } from './DateAnchorResolver';

describe('DateAnchorResolver', () => {
  const fixedBase = DateTime.fromISO('2026-06-15T12:00:00.000Z');

  describe('Presets and recognition', () => {
    test('recognizes all supported presets', () => {
      for (const preset of DATE_ANCHOR_PRESETS) {
        expect(isDateAnchorPreset(preset)).toBe(true);
      }
      expect(isDateAnchorPreset('random')).toBe(false);
      expect(isDateAnchorPreset('2026-06-15')).toBe(false);
    });
  });

  describe('resolveDateAnchor', () => {
    test('returns undefined for empty or missing anchors', () => {
      expect(resolveDateAnchor(undefined, fixedBase)).toBeUndefined();
      expect(resolveDateAnchor(null, fixedBase)).toBeUndefined();
      expect(resolveDateAnchor('', fixedBase)).toBeUndefined();
      expect(resolveDateAnchor('   ', fixedBase)).toBeUndefined();
    });

    test('resolves "today" to undefined by default (calendar natural default)', () => {
      expect(resolveDateAnchor('today', fixedBase)).toBeUndefined();
      expect(resolveDateAnchor('Today', fixedBase)).toBeUndefined();
    });

    test('resolves "today" to ISO date when preserveDefaultToday is true', () => {
      expect(resolveDateAnchor('today', fixedBase, true)).toBe('2026-06-15');
    });

    test('resolves "tomorrow" to next day', () => {
      expect(resolveDateAnchor('tomorrow', fixedBase)).toBe('2026-06-16');
      expect(resolveDateAnchor('Tomorrow', fixedBase)).toBe('2026-06-16');
    });

    test('resolves "yesterday" to previous day', () => {
      expect(resolveDateAnchor('yesterday', fixedBase)).toBe('2026-06-14');
      expect(resolveDateAnchor('Yesterday', fixedBase)).toBe('2026-06-14');
    });

    test('resolves "thisWeek" to start of week (Monday)', () => {
      // 2026-06-15 is a Monday
      expect(resolveDateAnchor('thisWeek', fixedBase)).toBe('2026-06-15');
    });

    test('resolves "thisWeek" respecting firstDay (Sunday, Monday, Saturday)', () => {
      const wednesday = DateTime.fromISO('2026-06-17'); // Wednesday
      const sunday = DateTime.fromISO('2026-06-14'); // Sunday

      // firstDay = 0 (Sunday)
      expect(resolveDateAnchor('thisWeek', wednesday, false, 0)).toBe('2026-06-14');
      expect(resolveDateAnchor('thisWeek', sunday, false, 0)).toBe('2026-06-14');

      // firstDay = 1 (Monday) on a Sunday -> previous Monday
      expect(resolveDateAnchor('thisWeek', sunday, false, 1)).toBe('2026-06-08');

      // firstDay = 6 (Saturday)
      expect(resolveDateAnchor('thisWeek', wednesday, false, 6)).toBe('2026-06-13');
    });

    test('resolves "thisMonth" to start of month', () => {
      expect(resolveDateAnchor('thisMonth', fixedBase)).toBe('2026-06-01');
      expect(resolveDateAnchor('start-of-month', fixedBase)).toBe('2026-06-01');
    });

    test('resolves "next-week" respecting firstDay', () => {
      const wednesday = DateTime.fromISO('2026-06-17');
      expect(resolveDateAnchor('next-week', wednesday, false, 0)).toBe('2026-06-21');
      expect(resolveDateAnchor('next-week', wednesday, false, 1)).toBe('2026-06-22');
    });

    test('resolves relative offset notations', () => {
      expect(resolveDateAnchor('+1d', fixedBase)).toBe('2026-06-16');
      expect(resolveDateAnchor('-1d', fixedBase)).toBe('2026-06-14');
      expect(resolveDateAnchor('+2w', fixedBase)).toBe('2026-06-29');
      expect(resolveDateAnchor('+1m', fixedBase)).toBe('2026-07-15');
      expect(resolveDateAnchor('-1y', fixedBase)).toBe('2025-06-15');
    });

    test('resolves absolute ISO dates', () => {
      expect(resolveDateAnchor('1944-06-06', fixedBase)).toBe('1944-06-06');
      expect(resolveDateAnchor('2024-01-01', fixedBase)).toBe('2024-01-01');
      expect(resolveDateAnchor('2026-12-25', fixedBase)).toBe('2026-12-25');
    });

    test('returns undefined for invalid strings', () => {
      expect(resolveDateAnchor('invalid-date', fixedBase)).toBeUndefined();
      expect(resolveDateAnchor('not a date', fixedBase)).toBeUndefined();
    });

    it('handles YAML Date instances, non-string inputs, and symmetric week/month tokens', () => {
      const fixedBase = DateTime.fromISO('2026-04-08T12:00:00'); // Wednesday
      expect(resolveDateAnchor(new Date('2026-11-01T00:00:00.000Z'), fixedBase)).toBe('2026-11-01');
      expect(resolveDateAnchor(new Date('invalid'), fixedBase)).toBeUndefined();
      expect(resolveDateAnchor(123, fixedBase)).toBeUndefined();
      expect(resolveDateAnchor({}, fixedBase)).toBeUndefined();

      expect(resolveDateAnchor('this-week', fixedBase, true, 0)).toBe('2026-04-05');
      expect(resolveDateAnchor('nextWeek', fixedBase, true, 0)).toBe('2026-04-12');
      expect(resolveDateAnchor('this-month', fixedBase, true, 0)).toBe('2026-04-01');
    });
  });
});
