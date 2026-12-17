/**
 * @file vtimezone.ts
 * @brief Generates RFC 5545 `VTIMEZONE` components for every `TZID` used in an iCalendar object.
 *
 * @description
 * RFC 5545 §3.2.19 / §3.6.5: "An individual VTIMEZONE calendar component MUST be specified for
 * each unique TZID parameter value specified in the iCalendar object." Servers that do not
 * resolve IANA names themselves (e.g. Synology Calendar / DAViCal, #463, #301) otherwise index
 * `DTSTART;TZID=Europe/Vienna:…` local times as UTC and show events shifted by the UTC offset.
 *
 * Observances are derived from the platform's live IANA tz database (via `Intl.DateTimeFormat`
 * and Luxon):
 * 1. Offset transitions are scanned incrementally per canonical IANA zone using a 3-day coarse
 *    step (< half the global 7-day minimum transition gap in modern tzdb) + 1-second binary
 *    search, clamped to `[1900, currentYear + 50]`.
 * 2. Horizon-year transitions are generalized into yearly `RRULE`s (`BYDAY=±nDD`,
 *    `BYMONTHDAY=d..d+6;BYDAY=DD`, or split cross-month rules for `24:00` transitions such as
 *    `Africa/Cairo` `Oct lastThu 24:00`) and verified backwards against real transitions.
 * 3. Unmatched transitions are emitted as one-off observances alongside an early baseline
 *    observance, sorted chronologically.
 *
 * @license See LICENSE.md
 */

import ical from 'ical.js';
import { DateTime, Zone } from 'luxon';
import { classifyTimezone, sanitizeTimezoneInput } from '../../utils/timezoneUtils';

const MIN_SCAN_YEAR = 1900;
const RULE_HORIZON_YEARS = 15;
const MAX_FUTURE_YEARS = 50;
const DAY_MS = 24 * 60 * 60 * 1000;
/** 72h coarse step: safely below the 7-day global minimum between tzdb transitions since 1900. */
const COARSE_STEP_MS = 3 * DAY_MS;
const MONTH_DAYS = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;
const WEEKDAY_CODES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;
const LONG_OFFSET_RE = /^GMT(?:([+-])(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const MAX_TEMPLATE_CACHE = 128;
const MAX_ZONE_HISTORY_CACHE = 128;

interface CivilDateTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number; // 1 = Monday .. 7 = Sunday
}

interface Transition {
  /** UTC epoch millis of the first instant using `toSeconds`. */
  at: number;
  fromSeconds: number;
  toSeconds: number;
  isDst: boolean;
  name: string | null;
  /** Wall-clock start in the prior offset (RFC 5545 §3.6.5 DTSTART semantics). */
  local: CivilDateTime;
}

/**
 * A tzdb-style yearly rule: the given weekday on or after day `onOrAfter` of `month`
 * (tzdb `Sun>=8`), or the last such weekday (`lastSun`), at a fixed wall-clock time.
 * May overflow into `month + 1` (e.g. `Oct 26..Nov 1` for `Oct lastThu 24:00`).
 */
interface YearlyRule {
  month: number;
  weekday: number; // 1 = Monday .. 7 = Sunday
  onOrAfter: number | 'last';
  hour: number;
  minute: number;
  second: number;
}

interface ZoneHistory {
  zone: Zone;
  offsetFmt: Intl.DateTimeFormat;
  shortFmt: Intl.DateTimeFormat;
  tzNameCache: Map<string, string | null>;
  minMs: number;
  maxMs: number;
  transitions: Transition[];
}

interface Observance {
  dtstart: string;
  jcal: unknown[];
}

// Per-IANA-zone transition history (naturally bounded by the ~420 valid ICU IANA zones).
const zoneHistoryCache = new Map<string, ZoneHistory>();
// Bounded cache of immutable jCal observance subcomponent arrays keyed by canonical zone + window.
const templateCache = new Map<string, unknown[][]>();

/** Test-only helper to clear VTIMEZONE caches between cold-path benchmarks. */
export function resetVTimezoneCachesForTests(): void {
  zoneHistoryCache.clear();
  templateCache.clear();
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function pad4(n: number): string {
  return String(n).padStart(4, '0');
}

function formatLocal(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number
): string {
  return `${pad4(year)}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}:${pad2(second)}`;
}

/** Days since 1970-01-01 using Howard Hinnant's civil-from-days algorithm (works for all years >= 1). */
function daysFromCivil(y: number, m: number, d: number): number {
  const yr = y - (m <= 2 ? 1 : 0);
  const era = Math.floor(yr / 400);
  const yoe = yr - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilFromDays(days: number): { year: number; month: number; day: number } {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365
  );
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp + (mp < 10 ? 3 : -9);
  return { year: y + (month <= 2 ? 1 : 0), month, day };
}

function weekdayOf(y: number, m: number, d: number): number {
  const days = daysFromCivil(y, m, d);
  return ((((days + 3) % 7) + 7) % 7) + 1;
}

function daysInMonth(y: number, m: number): number {
  if (m === 2) {
    return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28;
  }
  return MONTH_DAYS[m];
}

function wallClockCivil(epochMs: number, offsetSeconds: number): CivilDateTime {
  const localSec = Math.floor(epochMs / 1000) + offsetSeconds;
  const days = Math.floor(localSec / 86400);
  const rem = localSec - days * 86400;
  const { year, month, day } = civilFromDays(days);
  return {
    year,
    month,
    day,
    hour: Math.floor(rem / 3600),
    minute: Math.floor((rem % 3600) / 60),
    second: rem % 60,
    weekday: ((((days + 3) % 7) + 7) % 7) + 1
  };
}

function offsetSecondsAt(history: ZoneHistory, ms: number): number {
  const formatted = history.offsetFmt.format(ms);
  const match = LONG_OFFSET_RE.exec(formatted);
  if (match) {
    if (!match[1]) return 0; // "GMT"
    const sign = match[1] === '-' ? -1 : 1;
    const hh = Number(match[2]);
    const mm = Number(match[3]);
    const ss = match[4] ? Number(match[4]) : 0;
    return sign * (hh * 3600 + mm * 60 + ss);
  }
  return Math.round(history.zone.offset(ms) * 60);
}

/** Extracts short zone abbreviation (e.g. `CET`/`EDT`), omitting generic `GMT+N` strings. */
function abbreviationFor(
  history: ZoneHistory,
  at: number,
  toSeconds: number,
  isDst: boolean
): string | null {
  const key = `${toSeconds}|${isDst ? 1 : 0}`;
  const cached = history.tzNameCache.get(key);
  if (cached !== undefined) return cached;

  const formatted = history.shortFmt.format(at);
  const name = /^[A-Za-z]{2,6}$/.test(formatted) ? formatted : null;
  history.tzNameCache.set(key, name);
  return name;
}

function scanRange(history: ZoneHistory, startMs: number, endMs: number): Transition[] {
  const found: Transition[] = [];
  let cursor = startMs;
  let previous = offsetSecondsAt(history, cursor);

  while (cursor < endMs) {
    const next = Math.min(cursor + COARSE_STEP_MS, endMs);
    const nextOffset = offsetSecondsAt(history, next);
    if (nextOffset !== previous) {
      let lo = cursor;
      let hi = next;
      while (hi - lo > 1000) {
        const mid = Math.floor((lo + hi) / 2);
        if (offsetSecondsAt(history, mid) === previous) lo = mid;
        else hi = mid;
      }
      const at = Math.floor(hi / 1000) * 1000;
      const toSeconds = offsetSecondsAt(history, at);
      const after = DateTime.fromMillis(at, { zone: history.zone });
      const isDst = after.isInDST;
      found.push({
        at,
        fromSeconds: previous,
        toSeconds,
        isDst,
        name: abbreviationFor(history, at, toSeconds, isDst),
        local: wallClockCivil(at, previous)
      });
      previous = toSeconds;
    }
    cursor = next;
  }
  return found;
}

function canonicalZoneKey(zone: Zone): string {
  if (zone.isUniversal) return zone.name;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: zone.name }).resolvedOptions().timeZone;
  } catch {
    return zone.name;
  }
}

function getTransitions(zone: Zone, startMs: number, endMs: number): Transition[] {
  const zoneKey = canonicalZoneKey(zone);
  let history = zoneHistoryCache.get(zoneKey);
  if (!history) {
    history = {
      zone,
      offsetFmt: new Intl.DateTimeFormat('en-US', {
        timeZone: zoneKey,
        timeZoneName: 'longOffset'
      }),
      shortFmt: new Intl.DateTimeFormat('en-US', {
        timeZone: zoneKey,
        timeZoneName: 'short'
      }),
      tzNameCache: new Map<string, string | null>(),
      minMs: startMs,
      maxMs: endMs,
      transitions: []
    };
    history.transitions = scanRange(history, startMs, endMs);
    if (zoneHistoryCache.size >= MAX_ZONE_HISTORY_CACHE) {
      const oldest = zoneHistoryCache.keys().next().value;
      if (oldest !== undefined) zoneHistoryCache.delete(oldest);
    }
    zoneHistoryCache.set(zoneKey, history);
    return history.transitions;
  }

  let updated = false;
  let prefix: Transition[] = [];
  let suffix: Transition[] = [];
  if (startMs < history.minMs) {
    prefix = scanRange(history, startMs, history.minMs);
    history.minMs = startMs;
    updated = true;
  }
  if (endMs > history.maxMs) {
    suffix = scanRange(history, history.maxMs, endMs);
    history.maxMs = endMs;
    updated = true;
  }
  if (updated) {
    const byAt = new Map<number, Transition>();
    for (const t of prefix) byAt.set(t.at, t);
    for (const t of history.transitions) byAt.set(t.at, t);
    for (const t of suffix) byAt.set(t.at, t);
    history.transitions = [...byAt.values()].sort((a, b) => a.at - b.at);
  }

  return history.transitions.filter(t => t.at >= startMs && t.at <= endMs);
}

function ruleDate(
  rule: YearlyRule,
  anchorYear: number
): { year: number; month: number; day: number } | null {
  const dim = daysInMonth(anchorYear, rule.month);
  if (rule.onOrAfter === 'last') {
    const lastWd = weekdayOf(anchorYear, rule.month, dim);
    return {
      year: anchorYear,
      month: rule.month,
      day: dim - ((lastWd - rule.weekday + 7) % 7)
    };
  }
  const anchorWd = weekdayOf(anchorYear, rule.month, rule.onOrAfter);
  const day = rule.onOrAfter + ((rule.weekday - anchorWd + 7) % 7);
  if (day <= dim) {
    return { year: anchorYear, month: rule.month, day };
  }
  if (rule.month === 2) return null;
  if (rule.month < 12) {
    return { year: anchorYear, month: rule.month + 1, day: day - dim };
  }
  return { year: anchorYear + 1, month: 1, day: day - dim };
}

interface RuleCandidate {
  rule: YearlyRule;
  startAnchorOffset: 0 | -1;
}

/**
 * Generates candidate yearly rules ordered by convention: `last` / `1..4` weekday first,
 * then non-overflowing `BYMONTHDAY` windows, then cross-month overflowing windows (e.g.
 * `Oct 26..Nov 1` for `Africa/Cairo` `Oct lastThu 24:00`).
 */
function ruleCandidates(local: CivilDateTime): RuleCandidate[] {
  const base = {
    weekday: local.weekday,
    hour: local.hour,
    minute: local.minute,
    second: local.second
  };

  const conventional: RuleCandidate[] = [];
  const sameMonthWindows: RuleCandidate[] = [];
  const crossMonthWindows: RuleCandidate[] = [];

  const dim = daysInMonth(local.year, local.month);
  if (local.day + 7 > dim) {
    conventional.push({
      rule: { ...base, month: local.month, onOrAfter: 'last' },
      startAnchorOffset: 0
    });
  }

  const fixedDim = MONTH_DAYS[local.month];
  for (let d = Math.max(1, local.day - 6); d <= local.day; d++) {
    if (d + 6 <= fixedDim) {
      const target = (d - 1) % 7 === 0 ? conventional : sameMonthWindows;
      target.push({ rule: { ...base, month: local.month, onOrAfter: d }, startAnchorOffset: 0 });
    } else if (local.month !== 2) {
      crossMonthWindows.push({
        rule: { ...base, month: local.month, onOrAfter: d },
        startAnchorOffset: 0
      });
    }
  }

  if (local.day <= 6) {
    const prevMonth = local.month === 1 ? 12 : local.month - 1;
    if (prevMonth !== 2) {
      const prevDim = MONTH_DAYS[prevMonth];
      const startAnchorOffset = local.month === 1 ? -1 : 0;
      for (let d = prevDim - (6 - local.day); d <= prevDim; d++) {
        crossMonthWindows.push({
          rule: { ...base, month: prevMonth, onOrAfter: d },
          startAnchorOffset
        });
      }
    }
  }

  return [...conventional, ...sameMonthWindows, ...crossMonthWindows];
}

function matchesExpected(
  t: Transition,
  expected: { year: number; month: number; day: number },
  rule: YearlyRule,
  template: Transition
): boolean {
  return (
    t.local.year === expected.year &&
    t.local.month === expected.month &&
    t.local.day === expected.day &&
    t.local.hour === rule.hour &&
    t.local.minute === rule.minute &&
    t.local.second === rule.second &&
    t.fromSeconds === template.fromSeconds &&
    t.toSeconds === template.toSeconds &&
    t.isDst === template.isDst
  );
}

function formatOffsetSeconds(totalSeconds: number): string {
  const sign = totalSeconds < 0 ? '-' : '+';
  const abs = Math.abs(totalSeconds);
  const hh = Math.floor(abs / 3600);
  const mm = Math.floor((abs % 3600) / 60);
  const ss = abs % 60;
  return ss === 0 ? `${sign}${pad2(hh)}:${pad2(mm)}` : `${sign}${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`;
}

function makeObservance(
  isDst: boolean,
  dtstart: string,
  fromSeconds: number,
  toSeconds: number,
  name: string | null,
  rrule?: Record<string, unknown>
): Observance {
  const kind = isDst ? 'daylight' : 'standard';
  const props: unknown[][] = [
    ['dtstart', {}, 'date-time', dtstart],
    ['tzoffsetfrom', {}, 'utc-offset', formatOffsetSeconds(fromSeconds)],
    ['tzoffsetto', {}, 'utc-offset', formatOffsetSeconds(toSeconds)]
  ];
  if (rrule) {
    props.push(['rrule', {}, 'recur', rrule]);
  }
  if (name) {
    props.push(['tzname', {}, 'text', name]);
  }
  return { dtstart, jcal: [kind, props, []] };
}

function emitRuleObservances(
  template: Transition,
  rule: YearlyRule,
  matched: Transition[],
  firstAnchorYear: number
): Observance[] {
  const code = WEEKDAY_CODES[rule.weekday - 1];
  const fixedDim = MONTH_DAYS[rule.month];

  if (rule.onOrAfter === 'last') {
    const first = matched[matched.length - 1].local;
    return [
      makeObservance(
        template.isDst,
        formatLocal(first.year, first.month, first.day, first.hour, first.minute, first.second),
        template.fromSeconds,
        template.toSeconds,
        template.name,
        { freq: 'YEARLY', bymonth: rule.month, byday: `-1${code}` }
      )
    ];
  }

  if (rule.onOrAfter + 6 <= fixedDim) {
    const first = matched[matched.length - 1].local;
    const rrule: Record<string, unknown> =
      (rule.onOrAfter - 1) % 7 === 0
        ? {
            freq: 'YEARLY',
            bymonth: rule.month,
            byday: `${(rule.onOrAfter - 1) / 7 + 1}${code}`
          }
        : {
            freq: 'YEARLY',
            bymonth: rule.month,
            bymonthday: Array.from({ length: 7 }, (_, i) => (rule.onOrAfter as number) + i),
            byday: code
          };
    return [
      makeObservance(
        template.isDst,
        formatLocal(first.year, first.month, first.day, first.hour, first.minute, first.second),
        template.fromSeconds,
        template.toSeconds,
        template.name,
        rrule
      )
    ];
  }

  // Cross-month overflowing window (e.g. Oct 26..Nov 1): split into two disjoint yearly rules.
  const nextMonth = (rule.month % 12) + 1;
  const days1 = Array.from(
    { length: fixedDim - rule.onOrAfter + 1 },
    (_, i) => (rule.onOrAfter as number) + i
  );
  const days2 = Array.from({ length: rule.onOrAfter + 6 - fixedDim }, (_, i) => i + 1);

  const findEarliestForMonth = (targetMonth: number): string | null => {
    for (let i = matched.length - 1; i >= 0; i--) {
      const l = matched[i].local;
      if (l.month === targetMonth) {
        return formatLocal(l.year, l.month, l.day, l.hour, l.minute, l.second);
      }
    }
    for (let y = firstAnchorYear; y <= firstAnchorYear + 28; y++) {
      const d = ruleDate(rule, y);
      if (d && d.month === targetMonth) {
        return formatLocal(d.year, d.month, d.day, rule.hour, rule.minute, rule.second);
      }
    }
    return null;
  };

  const out: Observance[] = [];
  const dt1 = findEarliestForMonth(rule.month);
  if (dt1) {
    out.push(
      makeObservance(template.isDst, dt1, template.fromSeconds, template.toSeconds, template.name, {
        freq: 'YEARLY',
        bymonth: rule.month,
        bymonthday: days1.length === 1 ? days1[0] : days1,
        byday: code
      })
    );
  }
  const dt2 = findEarliestForMonth(nextMonth);
  if (dt2) {
    out.push(
      makeObservance(template.isDst, dt2, template.fromSeconds, template.toSeconds, template.name, {
        freq: 'YEARLY',
        bymonth: nextMonth,
        bymonthday: days2.length === 1 ? days2[0] : days2,
        byday: code
      })
    );
  }
  return out;
}

function buildObservances(
  zone: Zone,
  effStartYear: number,
  horizonYear: number,
  baselineYear: number
): unknown[][] {
  const scanStartMs = daysFromCivil(effStartYear, 1, 1) * DAY_MS - DAY_MS;
  const scanEndMs = daysFromCivil(horizonYear + 1, 1, 1) * DAY_MS + DAY_MS;

  if (zone.isUniversal) {
    const offsetSeconds = Math.round(zone.offset(0) * 60);
    return [
      makeObservance(
        false,
        formatLocal(baselineYear, 1, 1, 0, 0, 0),
        offsetSeconds,
        offsetSeconds,
        null
      ).jcal
    ];
  }

  const transitions = getTransitions(zone, scanStartMs, scanEndMs);
  const byYear = new Map<number, Transition[]>();
  for (const t of transitions) {
    let list = byYear.get(t.local.year);
    if (!list) {
      list = [];
      byYear.set(t.local.year, list);
    }
    list.push(t);
  }

  const covered = new Set<Transition>();
  const observances: Observance[] = [];

  for (const template of byYear.get(horizonYear) ?? []) {
    let best: {
      rule: YearlyRule;
      matched: Transition[];
      totalMatches: number;
      firstAnchorYear: number;
    } | null = null;

    for (const { rule, startAnchorOffset } of ruleCandidates(template.local)) {
      const startAnchor = horizonYear + startAnchorOffset;
      const matched: Transition[] = [];
      let totalMatches = 0;
      let contiguous = true;

      for (let anchorYear = startAnchor; anchorYear >= effStartYear; anchorYear--) {
        const expected = ruleDate(rule, anchorYear);
        const candidates = expected ? byYear.get(expected.year) : undefined;
        const hit =
          expected && candidates
            ? candidates.find(t => !covered.has(t) && matchesExpected(t, expected, rule, template))
            : undefined;
        if (hit) {
          totalMatches++;
          if (contiguous) matched.push(hit);
        } else {
          contiguous = false;
        }
      }

      if (matched.length < 2) continue;
      if (
        !best ||
        totalMatches > best.totalMatches ||
        (totalMatches === best.totalMatches && matched.length > best.matched.length)
      ) {
        best = {
          rule,
          matched,
          totalMatches,
          firstAnchorYear: startAnchor - matched.length + 1
        };
      }
    }

    if (best) {
      best.matched.forEach(t => covered.add(t));
      observances.push(
        ...emitRuleObservances(template, best.rule, best.matched, best.firstAnchorYear)
      );
    }
  }

  for (const t of transitions) {
    if (!covered.has(t)) {
      const l = t.local;
      observances.push(
        makeObservance(
          t.isDst,
          formatLocal(l.year, l.month, l.day, l.hour, l.minute, l.second),
          t.fromSeconds,
          t.toSeconds,
          t.name
        )
      );
    }
  }

  // Baseline: offset in force before the first scanned transition, anchored at baselineYear (<= 1970).
  const zoneKey = canonicalZoneKey(zone);
  const history = zoneHistoryCache.get(zoneKey);
  const baselineOffset = offsetSecondsAt(
    history ?? {
      zone,
      offsetFmt: new Intl.DateTimeFormat('en-US', {
        timeZone: zoneKey,
        timeZoneName: 'longOffset'
      }),
      shortFmt: new Intl.DateTimeFormat('en-US', { timeZone: zoneKey, timeZoneName: 'short' }),
      tzNameCache: new Map<string, string | null>(),
      minMs: scanStartMs,
      maxMs: scanEndMs,
      transitions
    },
    scanStartMs
  );
  const baselineDt = DateTime.fromMillis(scanStartMs, { zone });
  const baselineName = history
    ? abbreviationFor(history, scanStartMs, baselineOffset, baselineDt.isInDST)
    : null;
  observances.push(
    makeObservance(
      baselineDt.isInDST,
      formatLocal(baselineYear, 1, 1, 0, 0, 0),
      baselineOffset,
      baselineOffset,
      baselineName
    )
  );

  // Chronological order by DTSTART (YYYYMMDDTHHMMSS lexicographical == chronological).
  observances.sort((a, b) => (a.dtstart < b.dtstart ? -1 : a.dtstart > b.dtstart ? 1 : 0));
  return observances.map(o => o.jcal);
}

function cloneJCalValue<T>(value: T): T {
  if (Array.isArray(value)) return value.map(cloneJCalValue) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = cloneJCalValue(v);
    }
    return out as T;
  }
  return value;
}

/**
 * Builds a `VTIMEZONE` for `tzid` covering `[startYear, endYear]` and the zone's current rules
 * beyond. `tzid` may be an IANA name, a Windows name, or a fixed offset Luxon understands; the
 * emitted `TZID` is always the original string so it matches the referencing properties.
 *
 * @returns The component, or `null` when `tzid` is floating/empty/unknown or years are non-finite.
 */
export function buildVTimezone(
  tzid: string,
  startYear: number,
  endYear: number
): ical.Component | null {
  if (!tzid || !tzid.trim() || !Number.isFinite(startYear) || !Number.isFinite(endYear)) {
    return null;
  }

  const classified = classifyTimezone(tzid);
  if (classified.kind === 'floating' || classified.kind === 'invalid') {
    return null;
  }

  const loYear = Math.trunc(Math.min(startYear, endYear));
  const hiYear = Math.trunc(Math.max(startYear, endYear));
  const currentYear = DateTime.utc().year;
  const baselineYear = Math.max(1, Math.min(1970, loYear - 1));
  const effStartYear = Math.max(MIN_SCAN_YEAR, Math.min(loYear, currentYear));
  const horizonYear = Math.max(
    effStartYear + 2,
    Math.min(Math.max(hiYear, currentYear) + RULE_HORIZON_YEARS, currentYear + MAX_FUTURE_YEARS)
  );

  const canonicalKey = canonicalZoneKey(classified.zone);
  const cacheKey = `${canonicalKey}|${effStartYear}|${horizonYear}|${baselineYear}`;

  let observances = templateCache.get(cacheKey);
  if (!observances) {
    observances = buildObservances(classified.zone, effStartYear, horizonYear, baselineYear);
    if (templateCache.size >= MAX_TEMPLATE_CACHE) {
      const oldest = templateCache.keys().next().value;
      if (oldest !== undefined) templateCache.delete(oldest);
    }
    templateCache.set(cacheKey, observances);
  }

  const props: unknown[][] = [['tzid', {}, 'text', tzid]];
  if (classified.kind === 'iana') {
    props.push(['x-lic-location', {}, 'unknown', canonicalKey]);
  }
  return new ical.Component(['vtimezone', props, cloneJCalValue(observances)]);
}

function collectTzidYears(
  component: ical.Component,
  skip: ReadonlySet<string>,
  years: Map<string, { min: number; max: number }>,
  fallbackYear: number
): void {
  for (const property of component.getAllProperties()) {
    // ical.js keeps parameter names as written; check both cases defensively.
    const rawTzid = property.getParameter('tzid') ?? property.getParameter('TZID');
    const rawValue = Array.isArray(rawTzid) ? rawTzid[0] : rawTzid;
    const tzid = typeof rawValue === 'string' ? rawValue.trim() : '';
    if (!sanitizeTimezoneInput(tzid) || skip.has(tzid)) continue;

    let range = years.get(tzid);
    let recordedAny = Boolean(range);

    const recordYear = (year: number | undefined) => {
      if (typeof year !== 'number' || !Number.isFinite(year)) return;
      recordedAny = true;
      if (range) {
        range.min = Math.min(range.min, year);
        range.max = Math.max(range.max, year);
      } else {
        range = { min: year, max: year };
        years.set(tzid, range);
      }
    };

    for (const value of property.getValues()) {
      if (value instanceof ical.Time) {
        recordYear(value.year);
      } else if (value instanceof ical.Period) {
        recordYear(value.start?.year);
        recordYear(value.end?.year);
      } else if (value && typeof value === 'object' && ('start' in value || 'end' in value)) {
        const periodLike = value as { start?: { year?: number }; end?: { year?: number } };
        recordYear(periodLike.start?.year);
        recordYear(periodLike.end?.year);
      }
    }

    if (!recordedAny) {
      years.set(tzid, { min: fallbackYear, max: fallbackYear });
    }
  }
  for (const sub of component.getAllSubcomponents()) {
    if (sub.name !== 'vtimezone') collectTzidYears(sub, skip, years, fallbackYear);
  }
}

/**
 * Ensures `vcalendar` contains a `VTIMEZONE` for every `TZID` parameter used by its components
 * (RFC 5545 §3.6.5). Existing definitions (e.g. round-tripped from the server) are kept as-is;
 * generated ones are inserted before all other subcomponents. Idempotent.
 */
export function ensureVTimezones(vcalendar: ical.Component): void {
  const existing = new Set(
    vcalendar
      .getAllSubcomponents('vtimezone')
      .map(vtz => vtz.getFirstPropertyValue<unknown>('tzid'))
      .filter((tzid): tzid is string => typeof tzid === 'string')
  );

  const fallbackYear = DateTime.utc().year;
  const years = new Map<string, { min: number; max: number }>();
  for (const sub of vcalendar.getAllSubcomponents()) {
    if (sub.name !== 'vtimezone') collectTzidYears(sub, existing, years, fallbackYear);
  }
  if (years.size === 0) return;

  const generated: ical.Component[] = [];
  for (const [tzid, { min, max }] of years) {
    const vtimezone = buildVTimezone(tzid, min, max);
    if (vtimezone) {
      generated.push(vtimezone);
    } else {
      console.warn(`Full Calendar: Cannot generate VTIMEZONE for unknown TZID "${tzid}".`);
    }
  }
  if (generated.length === 0) return;

  // Copy: ical.js returns its live child list, which removeAllSubcomponents() empties.
  const others = [...vcalendar.getAllSubcomponents()];
  vcalendar.removeAllSubcomponents();
  for (const component of [...generated, ...others]) {
    vcalendar.addSubcomponent(component);
  }
}
