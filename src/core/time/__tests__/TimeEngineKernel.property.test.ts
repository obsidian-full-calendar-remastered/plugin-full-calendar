/**
 * @file TimeEngineKernel.property.test.ts
 * @brief Unit and fast-check property-based tests for the pure `src/core/time/` SSOT kernel.
 */

import fc from 'fast-check';
import { DateTime } from 'luxon';
import { rrulestr } from 'rrule';
import {
  classifyTimezone,
  isExplicitFloatingTimezone,
  resolveSourceZone,
  toLuxonZoneName
} from '../TimezoneResolver';
import {
  addCivilDays,
  combineDateAndWallTime,
  computeRecurringEventDuration,
  diffCivilDays,
  parseWallTimeParts
} from '../WallClockCodec';
import {
  decodeRRuleTzid,
  encodeRRuleTzid,
  findICalValueSeparator,
  parseInlineDtstartLine,
  parseInlineExdateLineToSeriesDates,
  quoteICalPropertyTzidParam,
  splitICalRecurrenceLines,
  splitMultiValueExdateLine,
  unfoldICalLines
} from '../ICalLineScanner';
import { canonicalizeEventTiming, normalizeRRuleUntil } from '../RecurrenceCanonicalizer';
import { prepareWallClockRRule } from '../RecurrenceExpander';
import type { OFCEvent } from '../../../types';

describe('TimeEngine pure kernel property & unit tests', () => {
  const isoDateArb = fc
    .tuple(
      fc.integer({ min: 1975, max: 2050 }),
      fc.integer({ min: 1, max: 12 }),
      fc.integer({ min: 1, max: 28 })
    )
    .map(
      ([y, m, d]) =>
        `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    );

  it('addCivilDays and diffCivilDays are exact inverses across DST boundaries', () => {
    fc.assert(
      fc.property(isoDateArb, fc.integer({ min: -400, max: 400 }), (date, delta) => {
        const shifted = addCivilDays(date, delta);
        expect(shifted).not.toBeNull();
        expect(diffCivilDays(date, shifted)).toBe(delta);
        expect(addCivilDays(shifted, -delta)).toBe(date);
      })
    );
  });

  it('encodeRRuleTzid and decodeRRuleTzid round-trip arbitrary multi-colon TZIDs', () => {
    fc.assert(
      fc.property(
        fc.array(fc.stringMatching(/^[A-Za-z0-9_+-]{1,8}$/), { minLength: 1, maxLength: 5 }),
        parts => {
          const tzid = parts.join(':');
          const encoded = encodeRRuleTzid(tzid);
          expect(encoded).not.toContain(':');
          expect(decodeRRuleTzid(encoded)).toBe(tzid);
        }
      )
    );
  });

  it('canonicalizeEventTiming is strictly idempotent and never mutates input', () => {
    const samples: OFCEvent[] = [
      {
        type: 'single',
        title: 'All-day with stale TZ',
        date: '2026-04-16',
        endDate: null,
        allDay: true,
        timezone: 'America/New_York'
      },
      {
        type: 'rrule',
        title: 'Inline DTSTART + EXDATE',
        startDate: '2026-04-16',
        startTime: '14:30',
        endTime: '15:30',
        endDate: null,
        allDay: false,
        rrule: [
          'DTSTART;TZID=Custom:Org:UTC+05:45:20260416T143000',
          'RRULE:FREQ=WEEKLY;COUNT=3',
          'EXDATE;TZID=Custom:Org:UTC+05:45:20260423T143000'
        ].join('\n'),
        skipDates: []
      },
      {
        type: 'single',
        title: 'Already canonical all-day',
        date: '2026-04-16',
        endDate: null,
        allDay: true
      }
    ];

    for (const sample of samples) {
      const snapshot = JSON.stringify(sample);
      const once = canonicalizeEventTiming(sample);
      const twice = canonicalizeEventTiming(once);
      expect(JSON.stringify(sample)).toBe(snapshot);
      expect(twice).toEqual(once);
    }

    // Already-canonical event must retain exact reference & keys (no timezone: undefined added).
    const canonical = samples[2];
    expect(canonicalizeEventTiming(canonical)).toBe(canonical);
    expect('timezone' in canonicalizeEventTiming(canonical)).toBe(false);
  });

  it('isExplicitFloatingTimezone distinguishes explicit floating from omitted/null', () => {
    expect(isExplicitFloatingTimezone('floating')).toBe(true);
    expect(isExplicitFloatingTimezone(' FLOATING ')).toBe(true);
    expect(isExplicitFloatingTimezone('"floating"')).toBe(true);
    expect(isExplicitFloatingTimezone(undefined)).toBe(false);
    expect(isExplicitFloatingTimezone(null)).toBe(false);
    expect(isExplicitFloatingTimezone('')).toBe(false);
    expect(isExplicitFloatingTimezone('UTC')).toBe(false);
  });

  it('handles multi-colon TZIDs in quoting, value separator, and inline DTSTART/EXDATE parsing', () => {
    const line = 'DTSTART;TZID=Custom:Org:UTC+05:45:20260416T143045';
    const quoted = quoteICalPropertyTzidParam(line);
    expect(quoted).toBe('DTSTART;TZID="Custom:Org:UTC+05:45":20260416T143045');
    expect(findICalValueSeparator(line)).toBe(quoted.lastIndexOf(':20260416T143045'));

    const parsed = parseInlineDtstartLine(line);
    expect(parsed).toEqual({
      date: '2026-04-16',
      time: '14:30:45',
      tzid: 'Custom:Org:UTC+05:45',
      isUtc: false,
      isDateOnly: false
    });

    const exDates = parseInlineExdateLineToSeriesDates(
      'EXDATE;TZID=Custom:Org:UTC+05:45:20260423T143000,20260430T143000',
      'UTC+5:45'
    );
    expect(exDates).toEqual(['2026-04-23', '2026-04-30']);
  });

  it('splits semicolon-joined DTSTART;...;RRULE:... without wiping RRULE', () => {
    const lines = splitICalRecurrenceLines(
      'DTSTART;TZID=UTC+05:45:20260416T143000;RRULE:FREQ=WEEKLY;BYDAY=TH'
    );
    expect(lines).toEqual(['DTSTART;TZID=UTC+05:45:20260416T143000', 'RRULE:FREQ=WEEKLY;BYDAY=TH']);

    const bareFreqLines = splitICalRecurrenceLines(
      'DTSTART;TZID=UTC+05:45:20260416T143000;FREQ=WEEKLY;BYDAY=TH'
    );
    expect(bareFreqLines).toEqual([
      'DTSTART;TZID=UTC+05:45:20260416T143000',
      'RRULE:FREQ=WEEKLY;BYDAY=TH'
    ]);

    expect(
      quoteICalPropertyTzidParam(
        'RDATE;VALUE=PERIOD;TZID=UTC+05:45:20261225T100000/20261225T110000'
      )
    ).toBe('RDATE;VALUE=PERIOD;TZID="UTC+05:45":20261225T100000/20261225T110000');
  });

  it('unfolds folded EXDATE lines and splits comma-separated values into single-value lines', () => {
    const unfolded = unfoldICalLines('EXDATE;VALUE=DATE:20260417,\r\n 20260418,');
    expect(unfolded).toBe('EXDATE;VALUE=DATE:20260417,20260418,');
    expect(splitMultiValueExdateLine(unfolded)).toEqual([
      'EXDATE;VALUE=DATE:20260417',
      'EXDATE;VALUE=DATE:20260418'
    ]);
  });

  it('normalizeRRuleUntil applies globally across multi-line rules', () => {
    const input = 'RRULE:FREQ=DAILY;UNTIL=20260601\nRRULE:FREQ=WEEKLY;UNTIL=20260615';
    const out = normalizeRRuleUntil(input, false, 'UTC');
    expect(out).toBe(
      'RRULE:FREQ=DAILY;UNTIL=20260601T235959Z\nRRULE:FREQ=WEEKLY;UNTIL=20260615T235959Z'
    );
  });

  it('preserves non-zero seconds in wall-clock parsing, combining, and duration calculation', () => {
    expect(parseWallTimeParts('09:15:30')).toEqual({ hours: 9, minutes: 15, seconds: 30 });
    const dt = combineDateAndWallTime('2026-06-15', '09:15:30', 'UTC');
    expect(dt?.toFormat('HH:mm:ss')).toBe('09:15:30');
    expect(
      computeRecurringEventDuration({
        allDay: false,
        anchorStartDate: '2026-06-15',
        hasExplicitStartDate: true,
        startTime: '09:15:30',
        endTime: '10:15:45'
      })
    ).toBe('01:00:15');
  });

  it('prepareWallClockRRule embeds inline DTSTART so rrule.js forceset honors exact start time (#411)', () => {
    const prepared = prepareWallClockRRule({
      type: 'rrule',
      title: 'Morning Standup',
      startDate: '2026-04-16',
      startTime: '9:15',
      endTime: '10:00',
      endDate: null,
      allDay: false,
      timezone: 'UTC+05:45',
      rrule: 'FREQ=DAILY;COUNT=2',
      skipDates: ['2026-04-17']
    });
    expect(prepared).not.toBeNull();
    expect(prepared!.rruleSetText).not.toContain('TZID=');
    expect(prepared!.rruleSetText).not.toContain('VALUE=DATE');
    expect(prepared!.rruleSetText).toContain('DTSTART:20260416T091500');

    const rset = rrulestr(prepared!.rruleSetText, { forceset: true });
    const all = rset.all().map(d => DateTime.fromJSDate(d, { zone: 'utc' }).toISO());
    expect(all).toEqual(['2026-04-16T09:15:00.000Z']);
  });

  it('classifies Windows, fixed-offset, and display-name timezones consistently', () => {
    expect(classifyTimezone('Nepal Standard Time').kind).toBe('iana');
    expect(toLuxonZoneName('(UTC+05:45) Custom')).toBe('UTC+5:45');
    expect(resolveSourceZone('UTC+05:45')).toBe('UTC+5:45');
  });
});
