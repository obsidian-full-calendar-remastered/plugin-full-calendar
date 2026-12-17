import ical from 'ical.js';
import { DateTime } from 'luxon';
import { normalizeTimezone } from '../../utils/timezoneUtils';
import { buildVTimezone, ensureVTimezones, resetVTimezoneCachesForTests } from './vtimezone';

const DAY_MS = 86_400_000;

/**
 * Finds all offset transitions in `[Date.UTC(year, 0, 1), Date.UTC(year + 1, 0, 1))` using a
 * 3-day coarse scan + 1-second binary search so boundary probes run in milliseconds.
 */
function findYearTransitions(zone: string, year: number): number[] {
  const transitions: number[] = [];
  const startMs = Date.UTC(year, 0, 1);
  const endMs = Date.UTC(year + 1, 0, 1);
  const stepMs = 3 * DAY_MS;
  let prevMs = startMs;
  let prevOffset = DateTime.fromMillis(prevMs, { zone }).offset;

  for (let ms = startMs + stepMs; ms <= endMs; ms += stepMs) {
    const probeMs = Math.min(ms, endMs);
    const offset = DateTime.fromMillis(probeMs, { zone }).offset;
    if (offset !== prevOffset) {
      let lo = prevMs;
      let hi = probeMs;
      while (hi - lo > 1000) {
        const mid = lo + Math.floor((hi - lo) / 2000) * 1000;
        const midOffset = DateTime.fromMillis(mid, { zone }).offset;
        if (midOffset === prevOffset) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      transitions.push(hi);
    }
    prevMs = probeMs;
    prevOffset = offset;
  }
  return transitions;
}

/**
 * Asserts the generated VTIMEZONE, interpreted by an independent RFC 5545 engine (ical.js),
 * yields exactly the tz database offsets (Luxon) at weekly probes and every transition boundary.
 */
function expectMatchesTzdb(
  tzid: string,
  startYear: number,
  endYear: number,
  probeYears: number[]
): ical.Component {
  const component = buildVTimezone(tzid, startYear, endYear);
  expect(component).not.toBeNull();
  const timezone = new ical.Timezone({ component: component!, tzid });
  const luxonZone = normalizeTimezone(tzid) || tzid;

  const mismatches: string[] = [];
  const probe = (ms: number) => {
    const expected = DateTime.fromMillis(ms, { zone: luxonZone });
    // Skip wall times that exist twice (DST fold): RFC 5545 picks the first occurrence while
    // engines differ, and that ambiguity is unrelated to the generated rules.
    for (const neighbour of [ms - 3 * 3600_000, ms + 3 * 3600_000]) {
      const other = DateTime.fromMillis(neighbour, { zone: luxonZone }).offset;
      if (other === expected.offset) continue;
      const twin = ms + (expected.offset - other) * 60_000;
      if (DateTime.fromMillis(twin, { zone: luxonZone }).offset === other) return;
    }
    const wall = {
      year: expected.year,
      month: expected.month,
      day: expected.day,
      hour: expected.hour,
      minute: expected.minute,
      second: expected.second
    };
    const actualMinutes = timezone.utcOffset(ical.Time.fromData(wall)) / 60;
    if (Math.abs(actualMinutes - expected.offset) > 1e-6) {
      mismatches.push(`${expected.toISO()}: got ${actualMinutes}, want ${expected.offset}`);
    }
  };

  const boundaryOffsets = [
    -3 * 3600_000,
    -3600_000,
    -60_000,
    -1000,
    0,
    1000,
    60_000,
    3600_000,
    3 * 3600_000
  ];
  for (const year of probeYears) {
    const yearStart = Date.UTC(year, 0, 1);
    const yearEnd = Date.UTC(year + 1, 0, 1);
    for (let ms = yearStart; ms < yearEnd; ms += 7 * DAY_MS) {
      probe(ms);
    }
    for (const at of findYearTransitions(luxonZone, year)) {
      for (const delta of boundaryOffsets) {
        probe(at + delta);
      }
    }
  }
  expect(mismatches.slice(0, 5)).toEqual([]);
  return component!;
}

const rangeYears = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe('buildVTimezone (#463)', () => {
  it.each([
    'Europe/Vienna',
    'America/New_York',
    'Australia/Sydney', // southern hemisphere
    'Europe/London',
    'Asia/Kolkata', // no DST, half-hour offset
    'Pacific/Chatham', // 45-minute offsets
    'Australia/Lord_Howe', // 30-minute DST shift
    'America/Sao_Paulo', // DST abolished in 2019
    'Asia/Tehran', // fixed-date DST, abolished in 2022
    'Africa/Casablanca', // Ramadan suspensions
    'Asia/Jerusalem', // "Friday before last Sunday"
    'America/Santiago',
    'Europe/Dublin', // negative DST in tzdb
    'Pacific/Apia', // DST abolished 2021
    'Africa/Cairo', // Oct lastThu 24:00 -> Nov 1 cross-month rule
    'Egypt Standard Time', // Windows ID mapping to Africa/Cairo
    'Asia/Gaza', // Ramadan + multi-era rules
    'Asia/Hebron',
    'Antarctica/Troll', // +0000 <-> +0200 double-hour shift
    'America/Havana', // 00:00 transition
    'America/Nuuk' // UTC-02/UTC-01 shift
  ])('matches the tz database across 2016..2026 for %s', tzid => {
    expectMatchesTzdb(tzid, 2016, 2026, rangeYears(2016, 2026));
  });

  it('matches historical pre-2007 America/New_York rules across 2005..2026', () => {
    expectMatchesTzdb('America/New_York', 2005, 2026, [2005, 2006, 2007, 2008, 2020, 2026]);
  });

  it('formats fractional-second historical offsets like Africa/Monrovia (-004430) in 1970..1975', () => {
    const comp = buildVTimezone('Africa/Monrovia', 1970, 1975)!;
    const text = comp.toString();
    expect(text).toContain('TZOFFSETTO:-004430');
    expect(text).toContain('TZOFFSETFROM:-004430');
    expect(text).toContain('TZOFFSETTO:+0000');
    // ical.js' UtcOffset truncates sub-minute seconds (-004430 -> -44m), so verify post-1972 +0000 via ical.js.
    expectMatchesTzdb('Africa/Monrovia', 1970, 1975, [1973, 1975]);
  });

  it.each(['Europe/Vienna', 'America/New_York', 'Australia/Sydney', 'America/Santiago'])(
    'continues with the current rules far beyond the window for %s',
    tzid => {
      expectMatchesTzdb(tzid, 2026, 2026, [2030, 2045, 2060]);
    }
  );

  it('uses compact yearly RRULE observances for regular zones and includes X-LIC-LOCATION', () => {
    const text = buildVTimezone('Europe/Vienna', 2026, 2026)!.toString();
    expect(text).toMatch(/BEGIN:DAYLIGHT[\s\S]*RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU/);
    expect(text).toMatch(/BEGIN:STANDARD[\s\S]*RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU/);
    expect(text).toContain('TZOFFSETFROM:+0100');
    expect(text).toContain('TZOFFSETTO:+0200');
    expect(text).toContain('X-LIC-LOCATION:Europe/Vienna');
    expect((text.match(/BEGIN:(STANDARD|DAYLIGHT)/g) || []).length).toBe(3); // baseline + 2 rules
  });

  it('keeps observances in chronological DTSTART order', () => {
    const comp = buildVTimezone('America/Sao_Paulo', 2016, 2026)!;
    const dtstarts = comp
      .getAllSubcomponents()
      .map(sub => sub.getFirstPropertyValue<ical.Time>('dtstart').toString());
    const sorted = [...dtstarts].sort();
    expect(dtstarts).toEqual(sorted);
  });

  it('keeps the original TZID text (Windows names) while resolving rules via IANA', () => {
    const component = buildVTimezone('W. Europe Standard Time', 2026, 2026)!;
    expect(component.getFirstPropertyValue('tzid')).toBe('W. Europe Standard Time');
    const text = component.toString();
    expect(text).toContain('BYMONTH=3;BYDAY=-1SU');
    expect(text).toContain('X-LIC-LOCATION:Europe/Berlin');
  });

  it('handles fixed-offset identifiers (without X-LIC-LOCATION) and returns null for floating/invalid/non-finite', () => {
    const fixed = buildVTimezone('UTC+1', 2026, 2026)!.toString();
    expect(fixed).toContain('TZOFFSETTO:+0100');
    expect(fixed).not.toContain('RRULE');
    expect(fixed).not.toContain('X-LIC-LOCATION');

    expect(buildVTimezone('Not/AZone', 2026, 2026)).toBeNull();
    expect(buildVTimezone('floating', 2026, 2026)).toBeNull();
    expect(buildVTimezone('local', 2026, 2026)).toBeNull();
    expect(buildVTimezone('system', 2026, 2026)).toBeNull();
    expect(buildVTimezone('', 2026, 2026)).toBeNull();
    expect(buildVTimezone('Europe/Vienna', Number.NaN, 2026)).toBeNull();
    expect(buildVTimezone('Europe/Vienna', 2026, Number.POSITIVE_INFINITY)).toBeNull();
    expect(buildVTimezone('Europe/Vienna', Number.NEGATIVE_INFINITY, 2026)).toBeNull();
  });

  it.each([1, 26, 1601, 9999, 20260])('handles sentinel/extreme year %i safely', sentinelYear => {
    const comp = buildVTimezone('Europe/Vienna', sentinelYear, sentinelYear);
    expect(comp).not.toBeNull();
    expect(comp!.toString()).toContain('BEGIN:VTIMEZONE');
  });

  it('shares cached transition history and templates cleanly across calls', () => {
    resetVTimezoneCachesForTests();
    const first = buildVTimezone('Europe/Vienna', 2026, 2026)!;
    const second = buildVTimezone('Europe/Vienna', 2024, 2028)!;
    const third = buildVTimezone('Europe/Vienna', 2026, 2026)!;
    expect(first).not.toBe(third);
    expect(first.toString()).toBe(third.toString());
    expect(second.toString()).toContain('BYMONTH=3;BYDAY=-1SU');
  });
});

describe('ensureVTimezones (#463)', () => {
  const ics = (body: string) =>
    ical.Component.fromString(
      ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', body, 'END:VCALENDAR'].join('\r\n')
    );

  it('adds exactly one VTIMEZONE per TZID, before other components, across nested properties', () => {
    const vcalendar = ics(
      [
        'BEGIN:VEVENT',
        'UID:a',
        'DTSTAMP:20261201T000000Z',
        'DTSTART;TZID=Europe/Vienna:20261213T183000',
        'DTEND;TZID=Europe/Vienna:20261213T200000',
        'RRULE:FREQ=WEEKLY',
        'EXDATE;TZID=America/New_York:20261220T123000',
        'RDATE;VALUE=PERIOD;TZID=Europe/London:20261225T100000/20261225T110000',
        'END:VEVENT',
        'BEGIN:VTODO',
        'UID:b',
        'DTSTAMP:20261201T000000Z',
        'DUE;TZID=Europe/Vienna:20270105T090000',
        'END:VTODO'
      ].join('\r\n')
    );
    ensureVTimezones(vcalendar);

    const subs = vcalendar.getAllSubcomponents();
    expect(subs.map(s => s.name)).toEqual([
      'vtimezone',
      'vtimezone',
      'vtimezone',
      'vevent',
      'vtodo'
    ]);
    expect(subs.slice(0, 3).map(s => s.getFirstPropertyValue('tzid'))).toEqual([
      'Europe/Vienna',
      'America/New_York',
      'Europe/London'
    ]);
  });

  it('makes FCR-written Vienna events resolve to the right instant in a strict RFC engine', () => {
    const vcalendar = ics(
      [
        'BEGIN:VEVENT',
        'UID:synology',
        'DTSTAMP:20261201T000000Z',
        'DTSTART;TZID=Europe/Vienna:20261213T183000',
        'DTEND;TZID=Europe/Vienna:20261213T200000',
        'END:VEVENT'
      ].join('\r\n')
    );
    ensureVTimezones(vcalendar);

    // Re-parse from text, resolving TZID only through the embedded VTIMEZONE (as DAViCal does).
    const reparsed = ical.Component.fromString(vcalendar.toString());
    const vtz = new ical.Timezone(reparsed.getFirstSubcomponent('vtimezone')!);
    const start: ical.Time = reparsed
      .getFirstSubcomponent('vevent')!
      .getFirstPropertyValue<ical.Time>('dtstart');
    expect(start.toString()).toBe('2026-12-13T18:30:00');
    const offsetSeconds = vtz.utcOffset(start);
    expect(offsetSeconds).toBe(3600); // 18:30 Vienna (CET) == 17:30Z, not 18:30Z
  });

  it('keeps existing VTIMEZONEs, skips UTC/floating/TZID=floating/date values, and is idempotent', () => {
    const vcalendar = ics(
      [
        'BEGIN:VTIMEZONE',
        'TZID:Customized Time Zone',
        'BEGIN:STANDARD',
        'DTSTART:16010101T000000',
        'TZOFFSETFROM:+0100',
        'TZOFFSETTO:+0100',
        'END:STANDARD',
        'END:VTIMEZONE',
        'BEGIN:VEVENT',
        'UID:c',
        'DTSTAMP:20261201T000000Z',
        'DTSTART;TZID=Customized Time Zone:20261213T183000',
        'DTEND:20261213T200000Z',
        'EXDATE;VALUE=DATE:20261220',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:d',
        'DTSTAMP:20261201T000000Z',
        'DTSTART:20261213T183000',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:e-floating',
        'DTSTAMP:20261201T000000Z',
        'DTSTART;TZID=floating:20261213T183000',
        'END:VEVENT'
      ].join('\r\n')
    );
    const before = vcalendar.toString();
    ensureVTimezones(vcalendar);
    expect(vcalendar.toString()).toBe(before);

    const withVienna = ics(
      'BEGIN:VEVENT\r\nUID:e\r\nDTSTAMP:20261201T000000Z\r\nDTSTART;TZID=Europe/Vienna:20261213T183000\r\nEND:VEVENT'
    );
    ensureVTimezones(withVienna);
    const once = withVienna.toString();
    ensureVTimezones(withVienna);
    expect(withVienna.toString()).toBe(once);
    expect((once.match(/BEGIN:VTIMEZONE/g) || []).length).toBe(1);
  });

  it('leaves unknown TZIDs untouched with a warning', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const vcalendar = ics(
      'BEGIN:VEVENT\r\nUID:f\r\nDTSTAMP:20261201T000000Z\r\nDTSTART;TZID=Not/AZone:20261213T183000\r\nEND:VEVENT'
    );
    ensureVTimezones(vcalendar);
    expect(vcalendar.getAllSubcomponents('vtimezone')).toHaveLength(0);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
