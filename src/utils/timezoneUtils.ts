/**
 * @file timezoneUtils.ts
 * @brief Pure, dependency-free leaf SSOT for timezone sanitization, Windows-to-IANA mapping,
 *   and timezone classification.
 *
 * @description
 * Zero imports from PluginState, Obsidian, main, i18n, or ical.js so any layer (utils,
 * core, features, providers) can classify and normalize timezones without circular or UI
 * coupling.
 *
 * @license See LICENSE.md
 */

import { DateTime, FixedOffsetZone, Zone } from 'luxon';

/**
 * Maps Windows timezone identifiers to IANA timezone identifiers.
 * Generated from CLDR common/supplemental/windowsZones.xml (territory "001", the
 * default zone for each Windows ID), with renamed IANA zones written by their current name.
 * Hoisted to module scope so it is allocated once at startup.
 */
export const WINDOWS_TO_IANA: Readonly<Record<string, string>> = {
  // Dateline / UTC Offsets
  'Dateline Standard Time': 'Etc/GMT+12',
  'UTC-11': 'Etc/GMT+11',
  'UTC-09': 'Etc/GMT+9',
  'UTC-08': 'Etc/GMT+8',
  'UTC-02': 'Etc/GMT+2',
  UTC: 'Etc/UTC',
  'UTC+12': 'Etc/GMT-12',
  'UTC+13': 'Etc/GMT-13',

  // North America
  'Aleutian Standard Time': 'America/Adak',
  'Hawaiian Standard Time': 'Pacific/Honolulu',
  'Alaskan Standard Time': 'America/Anchorage',
  'Pacific Standard Time': 'America/Los_Angeles',
  'Pacific Standard Time (Mexico)': 'America/Tijuana',
  'US Mountain Standard Time': 'America/Phoenix',
  'Mountain Standard Time': 'America/Denver',
  'Mountain Standard Time (Mexico)': 'America/Mazatlan',
  'Yukon Standard Time': 'America/Whitehorse',
  'Central Standard Time': 'America/Chicago',
  'Central Standard Time (Mexico)': 'America/Mexico_City',
  'Canada Central Standard Time': 'America/Regina',
  'Mexico Standard Time': 'America/Mexico_City',
  'Eastern Standard Time': 'America/New_York',
  'Eastern Standard Time (Mexico)': 'America/Cancun',
  'US Eastern Standard Time': 'America/Indianapolis',
  'Atlantic Standard Time': 'America/Halifax',
  'Newfoundland Standard Time': 'America/St_Johns',

  // Central America & Caribbean
  'Central America Standard Time': 'America/Guatemala',
  'Cuba Standard Time': 'America/Havana',
  'Haiti Standard Time': 'America/Port-au-Prince',
  'Turks And Caicos Standard Time': 'America/Grand_Turk',

  // South America
  'SA Pacific Standard Time': 'America/Bogota',
  'Venezuela Standard Time': 'America/Caracas',
  'SA Western Standard Time': 'America/Caracas',
  'Central Brazilian Standard Time': 'America/Cuiaba',
  'Pacific SA Standard Time': 'America/Santiago',
  'Paraguay Standard Time': 'America/Asuncion',
  'E. South America Standard Time': 'America/Sao_Paulo',
  'SA Eastern Standard Time': 'America/Sao_Paulo',
  'Argentina Standard Time': 'America/Buenos_Aires',
  'Montevideo Standard Time': 'America/Montevideo',
  'Magallanes Standard Time': 'America/Punta_Arenas',
  'Bahia Standard Time': 'America/Bahia',
  'Tocantins Standard Time': 'America/Araguaina',

  // Europe
  'GMT Standard Time': 'Europe/London',
  'Greenwich Standard Time': 'Atlantic/Reykjavik',
  'W. Europe Standard Time': 'Europe/Berlin',
  'Central Europe Standard Time': 'Europe/Budapest',
  'Romance Standard Time': 'Europe/Paris',
  'Central European Standard Time': 'Europe/Warsaw',
  'E. Europe Standard Time': 'Europe/Bucharest',
  'GTB Standard Time': 'Europe/Bucharest',
  'FLE Standard Time': 'Europe/Kyiv',
  'Kaliningrad Standard Time': 'Europe/Kaliningrad',
  'Russian Standard Time': 'Europe/Moscow',
  'Belarus Standard Time': 'Europe/Minsk',
  'Volgograd Standard Time': 'Europe/Volgograd',
  'Astrakhan Standard Time': 'Europe/Astrakhan',
  'Russia Time Zone 3': 'Europe/Samara',
  'Saratov Standard Time': 'Europe/Saratov',
  'Turkey Standard Time': 'Europe/Istanbul',

  // Africa
  'Morocco Standard Time': 'Africa/Casablanca',
  'Sao Tome Standard Time': 'Africa/Sao_Tome',
  'W. Central Africa Standard Time': 'Africa/Lagos',
  'South Africa Standard Time': 'Africa/Johannesburg',
  'Egypt Standard Time': 'Africa/Cairo',
  'E. Africa Standard Time': 'Africa/Nairobi',
  'South Sudan Standard Time': 'Africa/Juba',
  'Sudan Standard Time': 'Africa/Khartoum',
  'Libya Standard Time': 'Africa/Tripoli',
  'Namibia Standard Time': 'Africa/Windhoek',

  // Middle East
  'Jordan Standard Time': 'Asia/Amman',
  'Middle East Standard Time': 'Asia/Beirut',
  'Syria Standard Time': 'Asia/Damascus',
  'West Bank Standard Time': 'Asia/Hebron',
  'Israel Standard Time': 'Asia/Jerusalem',
  'Arabic Standard Time': 'Asia/Baghdad',
  'Arab Standard Time': 'Asia/Riyadh',
  'Iran Standard Time': 'Asia/Tehran',
  'Arabian Standard Time': 'Asia/Dubai',

  // Caucasus & Central Asia
  'Azerbaijan Standard Time': 'Asia/Baku',
  'Georgian Standard Time': 'Asia/Tbilisi',
  'Caucasus Standard Time': 'Asia/Yerevan',
  'Afghanistan Standard Time': 'Asia/Kabul',
  'West Asia Standard Time': 'Asia/Tashkent',
  'Ekaterinburg Standard Time': 'Asia/Yekaterinburg',
  'Pakistan Standard Time': 'Asia/Karachi',
  'Qyzylorda Standard Time': 'Asia/Qyzylorda',
  'Central Asia Standard Time': 'Asia/Almaty',

  // South Asia
  'India Standard Time': 'Asia/Kolkata',
  'Sri Lanka Standard Time': 'Asia/Colombo',
  'Nepal Standard Time': 'Asia/Kathmandu',
  'Bangladesh Standard Time': 'Asia/Dhaka',

  // East & Southeast Asia
  'Myanmar Standard Time': 'Asia/Yangon',
  'SE Asia Standard Time': 'Asia/Bangkok',
  'China Standard Time': 'Asia/Shanghai',
  'Singapore Standard Time': 'Asia/Singapore',
  'Taipei Standard Time': 'Asia/Taipei',
  'Ulaanbaatar Standard Time': 'Asia/Ulaanbaatar',
  'Tokyo Standard Time': 'Asia/Tokyo',
  'North Korea Standard Time': 'Asia/Pyongyang',
  'Korea Standard Time': 'Asia/Seoul',

  // North Asia (Russia)
  'Omsk Standard Time': 'Asia/Omsk',
  'Altai Standard Time': 'Asia/Barnaul',
  'W. Mongolia Standard Time': 'Asia/Hovd',
  'North Asia Standard Time': 'Asia/Krasnoyarsk',
  'N. Central Asia Standard Time': 'Asia/Novosibirsk',
  'Tomsk Standard Time': 'Asia/Tomsk',
  'North Asia East Standard Time': 'Asia/Irkutsk',
  'Transbaikal Standard Time': 'Asia/Chita',
  'Yakutsk Standard Time': 'Asia/Yakutsk',
  'Vladivostok Standard Time': 'Asia/Vladivostok',
  'Russia Time Zone 10': 'Asia/Srednekolymsk',
  'Magadan Standard Time': 'Asia/Magadan',
  'Sakhalin Standard Time': 'Asia/Sakhalin',
  'Russia Time Zone 11': 'Asia/Kamchatka',

  // Australia & Pacific
  'W. Australia Standard Time': 'Australia/Perth',
  'Aus Central W. Standard Time': 'Australia/Eucla',
  'Cen. Australia Standard Time': 'Australia/Adelaide',
  'AUS Central Standard Time': 'Australia/Darwin',
  'E. Australia Standard Time': 'Australia/Brisbane',
  'AUS Eastern Standard Time': 'Australia/Sydney',
  'Tasmania Standard Time': 'Australia/Hobart',
  'Lord Howe Standard Time': 'Australia/Lord_Howe',
  'West Pacific Standard Time': 'Pacific/Port_Moresby',
  'Bougainville Standard Time': 'Pacific/Bougainville',
  'Norfolk Standard Time': 'Pacific/Norfolk',
  'Central Pacific Standard Time': 'Pacific/Guadalcanal',
  'New Zealand Standard Time': 'Pacific/Auckland',
  'Fiji Standard Time': 'Pacific/Fiji',
  'Chatham Islands Standard Time': 'Pacific/Chatham',
  'Tonga Standard Time': 'Pacific/Tongatapu',
  'Samoa Standard Time': 'Pacific/Apia',
  'Line Islands Standard Time': 'Pacific/Kiritimati',
  'Easter Island Standard Time': 'Pacific/Easter',
  'Marquesas Standard Time': 'Pacific/Marquesas',

  // Atlantic & Indian Oceans
  'Azores Standard Time': 'Atlantic/Azores',
  'Cape Verde Standard Time': 'Atlantic/Cape_Verde',
  'Greenland Standard Time': 'America/Godthab',
  'Saint Pierre Standard Time': 'America/Miquelon',
  'Mauritius Standard Time': 'Indian/Mauritius'
};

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
