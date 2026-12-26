/**
 * @file calendarSlotConfig.ts
 * @brief Single source of truth for FullCalendar `slotDuration`, `slotLabelInterval`, and
 *   `snapDuration` parsing, presets, divisibility invariants, multi-day timeline safety,
 *   and keyboard step computation.
 *
 * @license See LICENSE.md
 */

import type { Calendar } from '@fullcalendar/core';

export const DEFAULT_SLOT_DURATION = '00:30:00';
export const DEFAULT_SLOT_DURATION_MINUTES = 30;
export const TIMELINE_MULTI_DAY_DEFAULT_SLOT = '02:00:00';

export const SLOT_DURATION_MINUTES_PRESETS = [5, 10, 15, 20, 30, 60] as const;
export const SLOT_LABEL_INTERVAL_MINUTES_PRESETS = [5, 10, 15, 20, 30, 60, 120] as const;
export const SNAP_DURATION_MINUTES_PRESETS = [1, 2, 3, 4, 5, 6, 10, 12, 15, 20, 30, 60] as const;

export interface SlotOptionsInput {
  slotDuration?: string;
  slotLabelInterval?: string;
  snapDuration?: string;
}

export interface ResolvedViewSlotOptions {
  slotDuration: string | undefined;
  slotLabelInterval: string | undefined;
  snapDuration: string | undefined;
}

const HH_MM_SS_RE = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

/**
 * Parses a FullCalendar duration value (string like `"00:30:00"` or `"00:15"`, duration object,
 * or positive finite millisecond number) into minutes. Returns `null` when invalid or `<= 0`.
 */
export function parseDurationToMinutes(raw: unknown): number | null {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      return null;
    }
    const match = HH_MM_SS_RE.exec(trimmed);
    if (!match) {
      return null;
    }
    const hours = Number(match[1]);
    const mins = Number(match[2]);
    const secs = Number(match[3] ?? '0');
    if (mins >= 60 || secs >= 60) {
      return null;
    }
    const totalMinutes = hours * 60 + mins + secs / 60;
    return totalMinutes > 0 ? totalMinutes : null;
  }

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) {
      return null;
    }
    return raw / 60_000;
  }

  if (raw && typeof raw === 'object') {
    const dur = raw as {
      hours?: number;
      minutes?: number;
      seconds?: number;
      milliseconds?: number;
    };
    const totalMs =
      (Number(dur.hours) || 0) * 3_600_000 +
      (Number(dur.minutes) || 0) * 60_000 +
      (Number(dur.seconds) || 0) * 1_000 +
      (Number(dur.milliseconds) || 0);
    return totalMs > 0 ? totalMs / 60_000 : null;
  }

  return null;
}

/**
 * Formats a positive duration in minutes as a canonical `"HH:mm:ss"` string.
 */
export function formatMinutesAsDuration(mins: number): string {
  const totalSeconds = Math.max(0, Math.round(mins * 60));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Normalizes a raw duration option to canonical `"HH:mm:ss"`, returning `undefined`
 * for empty strings or invalid values.
 */
export function normalizeDurationOption(raw: unknown): string | undefined {
  const mins = parseDurationToMinutes(raw);
  if (mins === null) {
    return undefined;
  }
  return formatMinutesAsDuration(mins);
}

/**
 * Checks whether `dividend` is evenly divisible by `divisor` (floating-point safe for sub-minute values).
 */
function isEvenlyDivisible(dividend: number, divisor: number): boolean {
  if (dividend <= 0 || divisor <= 0) {
    return false;
  }
  const ratio = dividend / divisor;
  return Math.abs(ratio - Math.round(ratio)) < 1e-6;
}

/**
 * Returns compatible `slotLabelInterval` presets (`>= slotDuration` and evenly divisible by it).
 */
export function getCompatibleSlotLabelIntervals(slotDuration?: string): string[] {
  const slotMins = parseDurationToMinutes(slotDuration) ?? DEFAULT_SLOT_DURATION_MINUTES;
  return SLOT_LABEL_INTERVAL_MINUTES_PRESETS.filter(
    preset => preset >= slotMins && isEvenlyDivisible(preset, slotMins)
  ).map(formatMinutesAsDuration);
}

/**
 * Returns compatible `snapDuration` presets strictly finer than `slotDuration` and dividing it evenly.
 */
export function getCompatibleSnapDurations(slotDuration?: string): string[] {
  const slotMins = parseDurationToMinutes(slotDuration) ?? DEFAULT_SLOT_DURATION_MINUTES;
  return SNAP_DURATION_MINUTES_PRESETS.filter(
    preset => preset < slotMins && isEvenlyDivisible(slotMins, preset)
  ).map(formatMinutesAsDuration);
}

/**
 * Returns a normalized `snapDuration` only when it is strictly finer than `slotDuration`
 * and evenly divides `slotDuration` (matching FullCalendar's `wholeDivideDurations` rule).
 */
export function resolveEffectiveSnapDuration(
  slotDuration?: unknown,
  snapDuration?: unknown
): string | undefined {
  const normalizedSnap = normalizeDurationOption(snapDuration);
  if (!normalizedSnap) {
    return undefined;
  }
  const snapMins = parseDurationToMinutes(normalizedSnap);
  const slotMins = parseDurationToMinutes(slotDuration) ?? DEFAULT_SLOT_DURATION_MINUTES;
  if (snapMins === null || snapMins >= slotMins || !isEvenlyDivisible(slotMins, snapMins)) {
    return undefined;
  }
  return normalizedSnap;
}

/**
 * Normalizes and validates layered `{ slotDuration, slotLabelInterval, snapDuration }` values
 * so `slotLabelInterval` is always a valid multiple of `slotDuration` and `snapDuration` is
 * always a valid strict divisor of `slotDuration`.
 */
export function resolveEffectiveSlotOptions(raw: {
  slotDuration?: unknown;
  slotLabelInterval?: unknown;
  snapDuration?: unknown;
}): {
  slotDuration?: string;
  slotLabelInterval?: string;
  snapDuration?: string;
} {
  const slotDuration = normalizeDurationOption(raw.slotDuration);
  const effectiveSlotMins = parseDurationToMinutes(slotDuration) ?? DEFAULT_SLOT_DURATION_MINUTES;

  let slotLabelInterval = normalizeDurationOption(raw.slotLabelInterval);
  if (slotLabelInterval !== undefined) {
    const labelMins = parseDurationToMinutes(slotLabelInterval);
    if (
      labelMins === null ||
      labelMins < effectiveSlotMins ||
      !isEvenlyDivisible(labelMins, effectiveSlotMins)
    ) {
      slotLabelInterval = undefined;
    }
  }

  const snapDuration = resolveEffectiveSnapDuration(slotDuration, raw.snapDuration);

  return {
    ...(slotDuration !== undefined && { slotDuration }),
    ...(slotLabelInterval !== undefined && { slotLabelInterval }),
    ...(snapDuration !== undefined && { snapDuration })
  };
}

/**
 * Sanitizes global slot options for persistence in `data.json`, omitting redundant
 * default values (`slotDuration === '00:30:00'`, empty strings, or incompatible values).
 */
export function sanitizePersistedGlobalSlotOptions(raw: {
  slotDuration?: unknown;
  slotLabelInterval?: unknown;
  snapDuration?: unknown;
}): {
  slotDuration?: string;
  slotLabelInterval?: string;
  snapDuration?: string;
} {
  const effective = resolveEffectiveSlotOptions(raw);
  const slotDuration =
    effective.slotDuration && effective.slotDuration !== DEFAULT_SLOT_DURATION
      ? effective.slotDuration
      : undefined;

  return {
    ...(slotDuration !== undefined && { slotDuration }),
    ...(effective.slotLabelInterval !== undefined && {
      slotLabelInterval: effective.slotLabelInterval
    }),
    ...(effective.snapDuration !== undefined && { snapDuration: effective.snapDuration })
  };
}

/**
 * Returns `true` for multi-day resource timeline views where sub-hour `slotDuration` or
 * `snapDuration` values can trigger 10k-120k slot loop iterations in `@fullcalendar/timeline`.
 */
export function isMultiDayTimelineView(viewType?: string): boolean {
  return viewType === 'resourceTimelineWeek' || viewType === 'resourceTimelineMulti';
}

/**
 * Resolves safe, effective `{ slotDuration, slotLabelInterval, snapDuration }` options for a
 * specific FullCalendar view type. Multi-day timelines are always guarded against sub-hour
 * `snapDuration` (and against sub-hour `slotDuration` unless explicitly zoomed).
 */
export function resolveViewSlotOptions(
  viewType: string | undefined,
  baseline: SlotOptionsInput | undefined,
  options: {
    zoomOverride?: { slotDuration: string; slotLabelInterval: string };
    allowExplicitTimelineSlot?: boolean;
  } = {}
): ResolvedViewSlotOptions {
  if (isMultiDayTimelineView(viewType)) {
    if (options.zoomOverride) {
      return {
        slotDuration: options.zoomOverride.slotDuration,
        slotLabelInterval: options.zoomOverride.slotLabelInterval,
        snapDuration: undefined
      };
    }

    if (options.allowExplicitTimelineSlot && baseline?.slotDuration) {
      const normalizedExplicit = normalizeDurationOption(baseline.slotDuration);
      const explicitMins = parseDurationToMinutes(normalizedExplicit);
      if (normalizedExplicit && explicitMins !== null && explicitMins >= 60) {
        const effective = resolveEffectiveSlotOptions({
          slotDuration: normalizedExplicit,
          slotLabelInterval: baseline.slotLabelInterval
        });
        return {
          slotDuration: normalizedExplicit,
          slotLabelInterval: effective.slotLabelInterval ?? normalizedExplicit,
          snapDuration: undefined
        };
      }
    }

    return {
      slotDuration: TIMELINE_MULTI_DAY_DEFAULT_SLOT,
      slotLabelInterval: TIMELINE_MULTI_DAY_DEFAULT_SLOT,
      snapDuration: undefined
    };
  }

  if (options.zoomOverride) {
    return {
      slotDuration: options.zoomOverride.slotDuration,
      slotLabelInterval: options.zoomOverride.slotLabelInterval,
      snapDuration: resolveEffectiveSnapDuration(
        options.zoomOverride.slotDuration,
        baseline?.snapDuration
      )
    };
  }

  const normalizedBaseline = resolveEffectiveSlotOptions({
    slotDuration: baseline?.slotDuration,
    slotLabelInterval: baseline?.slotLabelInterval,
    snapDuration: baseline?.snapDuration
  });

  const slotDuration =
    normalizedBaseline.slotDuration && normalizedBaseline.slotDuration !== DEFAULT_SLOT_DURATION
      ? normalizedBaseline.slotDuration
      : undefined;

  return {
    slotDuration,
    slotLabelInterval: normalizedBaseline.slotLabelInterval,
    snapDuration: normalizedBaseline.snapDuration
  };
}

/**
 * Resolves the effective move/resize step duration in milliseconds for keyboard actions.
 * Uses `snapDuration` when valid and evenly dividing `slotDuration`; otherwise falls back
 * to `slotDuration` (or 30 minutes when unavailable).
 */
export function resolveEffectiveStepMs(cal: Calendar | null): number {
  const DEFAULT_MS = DEFAULT_SLOT_DURATION_MINUTES * 60_000;
  if (!cal || typeof cal.getOption !== 'function') {
    return DEFAULT_MS;
  }
  const slotMins = parseDurationToMinutes(cal.getOption('slotDuration'));
  const slotMs = slotMins !== null ? Math.round(slotMins * 60_000) : DEFAULT_MS;

  const snapMins = parseDurationToMinutes(cal.getOption('snapDuration'));
  if (snapMins !== null) {
    const snapMs = Math.round(snapMins * 60_000);
    if (snapMs > 0 && snapMs <= slotMs && isEvenlyDivisible(slotMs, snapMs)) {
      return snapMs;
    }
  }

  return slotMs;
}

/**
 * Applies resolved `{ slotDuration, slotLabelInterval, snapDuration }` options to a FullCalendar
 * instance with smart no-op diffing so omitted defaults (`undefined`) do not trigger spurious
 * re-renders while resets from custom durations cleanly revert to `DEFAULT_SLOT_DURATION`.
 */
export function applyResolvedSlotOptionsToCalendar(
  cal: Calendar,
  resolved: ResolvedViewSlotOptions
): void {
  const targetSlot = resolved.slotDuration ?? DEFAULT_SLOT_DURATION;
  if (typeof cal.getOption === 'function') {
    const currentSlot = normalizeDurationOption(cal.getOption('slotDuration'));
    if ((currentSlot ?? DEFAULT_SLOT_DURATION) !== targetSlot) {
      cal.setOption('slotDuration', targetSlot);
    }
    const currentLabel = normalizeDurationOption(cal.getOption('slotLabelInterval'));
    if (currentLabel !== resolved.slotLabelInterval) {
      cal.setOption('slotLabelInterval', resolved.slotLabelInterval);
    }
    const currentSnap = normalizeDurationOption(cal.getOption('snapDuration'));
    if (currentSnap !== resolved.snapDuration) {
      cal.setOption('snapDuration', resolved.snapDuration);
    }
    return;
  }

  cal.setOption('slotDuration', targetSlot);
  cal.setOption('slotLabelInterval', resolved.slotLabelInterval);
  cal.setOption('snapDuration', resolved.snapDuration);
}
