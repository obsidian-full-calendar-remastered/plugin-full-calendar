/**
 * @file DateAnchorResolver.ts
 * @brief Domain logic for resolving relative date anchors and absolute ISO dates.
 *
 * Adheres to the Single Responsibility Principle (SRP) by isolating date
 * token calculation from UI rendering.
 */

import { DateTime } from 'luxon';

export const DATE_ANCHOR_PRESETS = [
  'today',
  'tomorrow',
  'yesterday',
  'thisWeek',
  'thisMonth'
] as const;

export type DateAnchorPreset = (typeof DATE_ANCHOR_PRESETS)[number];

/**
 * Checks whether a given string is a supported relative date anchor preset.
 */
export function isDateAnchorPreset(value: string): value is DateAnchorPreset {
  return DATE_ANCHOR_PRESETS.includes(value as DateAnchorPreset);
}

export function getNowInTimezone(timeZone?: string | null): DateTime {
  if (timeZone && timeZone !== 'local') {
    const zoned = DateTime.now().setZone(timeZone);
    if (zoned.isValid) return zoned;
  }
  return DateTime.now();
}

/**
 * Parses and applies a relative offset (e.g., '+1d', '-2w', '+1m', '-1y') to a baseDate.
 * Returns undefined if the string does not match a valid offset token.
 */
export function applyRelativeOffset(offsetStr: string, baseDate: DateTime): DateTime | undefined {
  const offsetMatch = offsetStr
    .trim()
    .toLowerCase()
    .match(/^([+-]?\d+)\s*([dwmy])$/);
  if (!offsetMatch) {
    return undefined;
  }
  const amount = parseInt(offsetMatch[1], 10);
  const unit = offsetMatch[2];
  if (unit === 'd') return baseDate.plus({ days: amount });
  if (unit === 'w') return baseDate.plus({ weeks: amount });
  if (unit === 'm') return baseDate.plus({ months: amount });
  if (unit === 'y') return baseDate.plus({ years: amount });
  return undefined;
}

function resolveWeekStart(baseDate: DateTime, firstDay: number): DateTime {
  const safeFirstDay = typeof firstDay === 'number' && Number.isFinite(firstDay) ? firstDay : 1;
  const currentDow = baseDate.weekday % 7; // 0 = Sunday .. 6 = Saturday
  const normalizedFirstDay = ((Math.trunc(safeFirstDay) % 7) + 7) % 7;
  const diff = (currentDow - normalizedFirstDay + 7) % 7;
  return baseDate.minus({ days: diff });
}

/**
 * Resolves a date anchor string (relative token, offset, or ISO date) to an ISO YYYY-MM-DD string.
 *
 * @param anchor The input string or YAML-parsed Date (e.g., 'today', 'tomorrow', 'yesterday', 'thisWeek', 'thisMonth', '+1d', '2026-11-01').
 * @param baseDate Reference date, defaults to current moment.
 * @param preserveDefaultToday If true, 'today' returns today's ISO date; if false (default), returns undefined so callers default naturally.
 * @param firstDay First day of the week (0=Sunday .. 6=Saturday), defaults to 1 (Monday) for ISO compatibility.
 * @returns An ISO date string ('YYYY-MM-DD') or undefined if unresolvable / default today.
 */
export function resolveDateAnchor(
  anchor?: unknown,
  baseDate: DateTime = DateTime.now(),
  preserveDefaultToday = false,
  firstDay = 1
): string | undefined {
  if (anchor instanceof Date) {
    return Number.isNaN(anchor.getTime()) ? undefined : anchor.toISOString().slice(0, 10);
  }
  if (typeof anchor !== 'string' || !anchor) {
    return undefined;
  }

  const trimmed = anchor.trim().toLowerCase();

  switch (trimmed) {
    case 'today':
      return preserveDefaultToday ? (baseDate.toISODate() ?? undefined) : undefined;
    case 'tomorrow':
      return baseDate.plus({ days: 1 }).toISODate() ?? undefined;
    case 'yesterday':
      return baseDate.minus({ days: 1 }).toISODate() ?? undefined;
    case 'thisweek':
    case 'this-week':
      return resolveWeekStart(baseDate, firstDay).toISODate() ?? undefined;
    case 'nextweek':
    case 'next-week':
      return resolveWeekStart(baseDate, firstDay).plus({ weeks: 1 }).toISODate() ?? undefined;
    case 'thismonth':
    case 'this-month':
    case 'start-of-month':
      return baseDate.startOf('month').toISODate() ?? undefined;
  }

  // Handle relative offsets like +1d, -2w, +1m, -1y
  const offsetTarget = applyRelativeOffset(trimmed, baseDate);
  if (offsetTarget) {
    return offsetTarget.toISODate() ?? undefined;
  }

  // Attempt to parse as ISO date (e.g., YYYY-MM-DD)
  const parsed = DateTime.fromISO(anchor.trim());
  if (parsed.isValid) {
    return parsed.toISODate() ?? undefined;
  }

  return undefined;
}
