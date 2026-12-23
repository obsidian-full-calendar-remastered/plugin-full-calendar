/**
 * @file TimezoneResolver.ts
 * @brief Pure, dependency-free leaf SSOT for timezone sanitization, Windows-to-IANA mapping,
 *   timezone classification, and source/effective zone resolution.
 *
 * @description
 * Zero imports from PluginState, Obsidian, main, i18n, or ical.js so any layer (core,
 * utils, features, providers) can classify and resolve timezones without circular or UI
 * coupling.
 *
 * @license See LICENSE.md
 */

import { DateTime, FixedOffsetZone, Settings, Zone } from 'luxon';

const TZ_PREFIXES = [
  'America/',
  'Asia/',
  'Europe/',
  'Pacific/',
  'Africa/',
  'Australia/',
  'Atlantic/',
  'Etc/GMT',
  'Indian/'
] as const;

const PACKED_WINDOWS_TO_IANA =
  'Dateline$=7+12|UTC-11=7+11|UTC-09=7+9|UTC-08=7+8|UTC-02=7+2|UTC=Etc/UTC|UTC+12=7-12|UTC+13=7-13|Aleutian$=0Adak|Hawaiian$=3Honolulu|Alaskan$=0Anchorage|Pacific$=0Los_Angeles|Pacific Standard Time (Mexico)=0Tijuana|US Mountain$=0Phoenix|Mountain$=0Denver|Mountain Standard Time (Mexico)=0Mazatlan|Yukon$=0Whitehorse|Central$=0Chicago|Central Standard Time (Mexico)=0Mexico_City|Canada Central$=0Regina|Mexico$=0Mexico_City|Eastern$=0New_York|Eastern Standard Time (Mexico)=0Cancun|US Eastern$=0Indianapolis|Atlantic$=0Halifax|Newfoundland$=0St_Johns|Central America$=0Guatemala|Cuba$=0Havana|Haiti$=0Port-au-Prince|Turks And Caicos$=0Grand_Turk|SA Pacific$=0Bogota|Venezuela$=0Caracas|SA Western$=0Caracas|Central Brazilian$=0Cuiaba|Pacific SA$=0Santiago|Paraguay$=0Asuncion|E. South America$=0Sao_Paulo|SA Eastern$=0Sao_Paulo|Argentina$=0Buenos_Aires|Montevideo$=0Montevideo|Magallanes$=0Punta_Arenas|Bahia$=0Bahia|Tocantins$=0Araguaina|GMT$=2London|Greenwich$=6Reykjavik|W. Europe$=2Berlin|Central Europe$=2Budapest|Romance$=2Paris|Central European$=2Warsaw|E. Europe$=2Bucharest|GTB$=2Bucharest|FLE$=2Kyiv|Kaliningrad$=2Kaliningrad|Russian$=2Moscow|Belarus$=2Minsk|Volgograd$=2Volgograd|Astrakhan$=2Astrakhan|Russia Time Zone 3=2Samara|Saratov$=2Saratov|Turkey$=2Istanbul|Morocco$=4Casablanca|Sao Tome$=4Sao_Tome|W. Central Africa$=4Lagos|South Africa$=4Johannesburg|Egypt$=4Cairo|E. Africa$=4Nairobi|South Sudan$=4Juba|Sudan$=4Khartoum|Libya$=4Tripoli|Namibia$=4Windhoek|Jordan$=1Amman|Middle East$=1Beirut|Syria$=1Damascus|West Bank$=1Hebron|Israel$=1Jerusalem|Arabic$=1Baghdad|Arab$=1Riyadh|Iran$=1Tehran|Arabian$=1Dubai|Azerbaijan$=1Baku|Georgian$=1Tbilisi|Caucasus$=1Yerevan|Afghanistan$=1Kabul|West Asia$=1Tashkent|Ekaterinburg$=1Yekaterinburg|Pakistan$=1Karachi|Qyzylorda$=1Qyzylorda|Central Asia$=1Almaty|India$=1Kolkata|Sri Lanka$=1Colombo|Nepal$=1Kathmandu|Bangladesh$=1Dhaka|Myanmar$=1Yangon|SE Asia$=1Bangkok|China$=1Shanghai|Singapore$=1Singapore|Taipei$=1Taipei|Ulaanbaatar$=1Ulaanbaatar|Tokyo$=1Tokyo|North Korea$=1Pyongyang|Korea$=1Seoul|Omsk$=1Omsk|Altai$=1Barnaul|W. Mongolia$=1Hovd|North Asia$=1Krasnoyarsk|N. Central Asia$=1Novosibirsk|Tomsk$=1Tomsk|North Asia East$=1Irkutsk|Transbaikal$=1Chita|Yakutsk$=1Yakutsk|Vladivostok$=1Vladivostok|Russia Time Zone 10=1Srednekolymsk|Magadan$=1Magadan|Sakhalin$=1Sakhalin|Russia Time Zone 11=1Kamchatka|W. Australia$=5Perth|Aus Central W.$=5Eucla|Cen. Australia$=5Adelaide|AUS Central$=5Darwin|E. Australia$=5Brisbane|AUS Eastern$=5Sydney|Tasmania$=5Hobart|Lord Howe$=5Lord_Howe|West Pacific$=3Port_Moresby|Bougainville$=3Bougainville|Norfolk$=3Norfolk|Central Pacific$=3Guadalcanal|New Zealand$=3Auckland|Fiji$=3Fiji|Chatham Islands$=3Chatham|Tonga$=3Tongatapu|Samoa$=3Apia|Line Islands$=3Kiritimati|Easter Island$=3Easter|Marquesas$=3Marquesas|Azores$=6Azores|Cape Verde$=6Cape_Verde|Greenland$=0Godthab|Saint Pierre$=0Miquelon|Mauritius$=8Mauritius';

/**
 * Maps Windows timezone identifiers to IANA timezone identifiers.
 * Generated from CLDR common/supplemental/windowsZones.xml (territory "001").
 */
export const WINDOWS_TO_IANA: Readonly<Record<string, string>> = (() => {
  const out: Record<string, string> = {};
  for (const entry of PACKED_WINDOWS_TO_IANA.split('|')) {
    const eq = entry.indexOf('=');
    const rawKey = entry.slice(0, eq);
    const rawVal = entry.slice(eq + 1);
    const key = rawKey.endsWith('$') ? `${rawKey.slice(0, -1)} Standard Time` : rawKey;
    const prefixIdx = rawVal.charCodeAt(0) - 48;
    const val =
      prefixIdx >= 0 && prefixIdx < TZ_PREFIXES.length
        ? `${TZ_PREFIXES[prefixIdx]}${rawVal.slice(1)}`
        : rawVal;
    out[key] = val;
  }
  return out;
})();

export type ClassifiedTimezone =
  | { kind: 'floating' }
  | { kind: 'utc'; tzid: 'UTC'; zone: Zone }
  | { kind: 'iana'; tzid: string; zone: Zone }
  | { kind: 'fixed'; tzid: string; offsetMinutes: number; zone: Zone }
  | { kind: 'invalid'; raw: string };

const FLOATING_RESULT: ClassifiedTimezone = { kind: 'floating' };
const MAX_CLASSIFY_CACHE = 256;
const classifyCache = new Map<string, ClassifiedTimezone>();
const DISPLAY_NAME_OFFSET = /^\((?:UTC|GMT)\s*([+-])(\d{1,2}):(\d{2})\)/i;
const EXPLICIT_FLOATING_RE = /^['"\s]*floating['"\s]*$/i;

/**
 * Returns `true` ONLY when `zone` is an explicit `'floating'` marker string.
 * Distinct from `undefined`/`null`/empty, which fall back to display/system timezone in `resolveSourceZone`.
 */
export function isExplicitFloatingTimezone(zone?: string | null): boolean {
  return typeof zone === 'string' && zone.length > 0 && EXPLICIT_FLOATING_RE.test(zone);
}

/**
 * Sanitizes a timezone string by trimming whitespace, stripping enclosing quotes,
 * and returning `null` if empty or explicitly floating/local/system.
 */
export function sanitizeTimezoneInput(zone?: string | null): string | null {
  if (!zone || typeof zone !== 'string') {
    return null;
  }
  const trimmed = zone.trim();
  let start = 0;
  let end = trimmed.length;
  while (start < end && (trimmed[start] === '"' || trimmed[start] === "'")) {
    start++;
  }
  while (end > start && (trimmed[end - 1] === '"' || trimmed[end - 1] === "'")) {
    end--;
  }
  const clean = trimmed.slice(start, end).trim();
  if (clean.length === 0 || /^(?:floating|local|system)$/i.test(clean)) {
    return null;
  }
  return clean;
}

/**
 * Returns a Luxon-compatible zone string (`'UTC'`, IANA name, or fixed offset like `'UTC+2'`)
 * for `timezone`, or `null` if it is floating, empty, or unrecognized.
 */
export function toLuxonZoneName(timezone?: string | null): string | null {
  const classified = classifyTimezone(timezone);
  if (classified.kind === 'utc') return 'UTC';
  if (classified.kind === 'iana' || classified.kind === 'fixed') return classified.tzid;
  return null;
}

function classifyUncached(raw: string): ClassifiedTimezone {
  const clean = sanitizeTimezoneInput(raw);
  if (!clean) {
    return FLOATING_RESULT;
  }

  if (clean === 'Z' || clean.toLowerCase() === 'utc') {
    return { kind: 'utc', tzid: 'UTC', zone: FixedOffsetZone.utcInstance };
  }

  // Map Windows IDs before probing Luxon so entries like 'UTC-11' resolve to 'Etc/GMT+11'
  // rather than Luxon's FixedOffsetZone.
  const candidate = WINDOWS_TO_IANA[clean] ?? clean;

  try {
    const probe = DateTime.now().setZone(candidate);
    if (probe.isValid) {
      if (probe.zone.type === 'system') {
        return FLOATING_RESULT;
      }
      if (probe.zone.type === 'iana') {
        return { kind: 'iana', tzid: candidate, zone: probe.zone };
      }
      if (probe.zone.isUniversal && probe.offset === 0) {
        return { kind: 'utc', tzid: 'UTC', zone: FixedOffsetZone.utcInstance };
      }
      return {
        kind: 'fixed',
        tzid: probe.zone.name,
        offsetMinutes: probe.offset,
        zone: probe.zone
      };
    }
  } catch {
    // Fall through to display-name offset check / invalid.
  }

  const displayMatch = DISPLAY_NAME_OFFSET.exec(clean);
  if (displayMatch) {
    const sign = displayMatch[1] === '-' ? -1 : 1;
    const hours = Number(displayMatch[2]);
    const minutes = Number(displayMatch[3]);
    if (hours <= 14 && minutes < 60) {
      const offsetMinutes = sign * (hours * 60 + minutes);
      if (offsetMinutes === 0) {
        return { kind: 'utc', tzid: 'UTC', zone: FixedOffsetZone.utcInstance };
      }
      const fixed = FixedOffsetZone.instance(offsetMinutes);
      return {
        kind: 'fixed',
        tzid: fixed.name,
        offsetMinutes,
        zone: fixed
      };
    }
  }

  return { kind: 'invalid', raw: clean };
}

/**
 * Classifies and normalizes a timezone identifier in a single memoized Luxon probe.
 */
export function classifyTimezone(raw?: string | null): ClassifiedTimezone {
  if (!raw) {
    return FLOATING_RESULT;
  }
  const cached = classifyCache.get(raw);
  if (cached !== undefined) {
    return cached;
  }

  const result = classifyUncached(raw);
  if (classifyCache.size >= MAX_CLASSIFY_CACHE) {
    const oldest = classifyCache.keys().next().value;
    if (oldest !== undefined) {
      classifyCache.delete(oldest);
    }
  }
  classifyCache.set(raw, result);
  return result;
}

/**
 * Normalizes a timezone identifier to an IANA timezone identifier (or `'utc'` / fixed offset).
 * Handles UTC (`'Z'`), Windows timezone identifiers, display-name offsets, and IANA identifiers.
 * Returns the sanitized original string if unrecognized.
 */
export function normalizeTimezone(zone: string | undefined | null): string {
  const classified = classifyTimezone(zone);
  switch (classified.kind) {
    case 'floating':
    case 'utc':
      return 'utc';
    case 'iana':
    case 'fixed':
      return classified.tzid;
    case 'invalid':
      return classified.raw;
  }
}

/**
 * Resolves and sanitizes the source timezone for an event, falling back in order
 * to an optional fallback timezone, or `'UTC'`.
 */
export function resolveSourceZone(
  eventTimezone?: string | null,
  fallbackZone?: string | null
): string {
  return toLuxonZoneName(eventTimezone) ?? toLuxonZoneName(fallbackZone) ?? 'UTC';
}

/**
 * Pure effective-timezone resolver without PluginState coupling.
 * Fallback order: eventTimezone -> displayTimezone -> Luxon Settings.defaultZone -> system timezone -> 'UTC'.
 */
export function resolveEffectiveTimezonePure(
  eventTimezone?: string | null,
  displayTimezone?: string | null,
  systemTimezone?: string | null
): string {
  const direct = toLuxonZoneName(eventTimezone);
  if (direct) {
    return direct;
  }

  const defaultZoneName =
    Settings.defaultZone &&
    typeof Settings.defaultZone.name === 'string' &&
    Settings.defaultZone.name !== 'system' &&
    Settings.defaultZone.name !== 'local' &&
    Settings.defaultZone.name !== 'unspecified'
      ? Settings.defaultZone.name
      : undefined;

  return (
    toLuxonZoneName(displayTimezone) ??
    toLuxonZoneName(defaultZoneName) ??
    toLuxonZoneName(systemTimezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone) ??
    'UTC'
  );
}
