/**
 * @file SettingsDomainRules.ts
 * @brief Pure shared domain validation and normalization rules for plugin settings.
 *
 * Consumed by both startup migration (`utilsSettings.ts`) and runtime surgical
 * invariants (`SettingsInvariants.ts`) so validation rules never drift.
 *
 * Zero side effects: no `showNotice`, no `app.secretStorage` mutations.
 *
 * @license See LICENSE.md
 */

import type { CalendarInfo } from '../../types/calendar_settings';
import type { FullCalendarSettings, WorkspaceSettings } from '../../types/settings';
import {
  normalizeAllDaySlotBoolean,
  normalizeAllDaySlotMode
} from '../../ui/calendar/CalendarViewConfigResolver';
import { isResourceTimelineView } from '../../ui/calendar/views/ViewRegistry';

/** Thrown when a settings patch violates a hard domain invariant or schema rule. */
export class SettingsValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SettingsValidationError';
  }
}

export const ARRAY_TOP_KEYS = [
  'calendarSources',
  'workspaces',
  'googleAccounts',
  'microsoftAccounts',
  'categorySettings',
  'linkedNoteTemplatesPresets',
  'hiddenDays'
] as const;

const SINGLE_DIGIT_TIME_RE = /^(\d):([0-5]\d)$/;
const STRICT_TIME_HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Normalizes a time string to canonical `HH:mm` (padding single-digit hours like `9:00` -> `09:00`).
 * Returns `null` if invalid.
 */
export function normalizeTimeHHMM(raw: unknown, allow2400 = false): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (allow2400 && trimmed === '24:00') {
    return '24:00';
  }
  const singleMatch = SINGLE_DIGIT_TIME_RE.exec(trimmed);
  if (singleMatch) {
    return `0${singleMatch[1]}:${singleMatch[2]}`;
  }
  return STRICT_TIME_HHMM_RE.test(trimmed) ? trimmed : null;
}

/** Parses a time string into minutes since midnight (`0..1440`), or `null` if invalid. */
export function parseTimeToMinutes(raw: unknown, allow2400 = false): number | null {
  const normalized = normalizeTimeHHMM(raw, allow2400);
  if (normalized === null) {
    return null;
  }
  if (normalized === '24:00') {
    return 24 * 60;
  }
  const [hh, mm] = normalized.split(':').map(Number);
  return hh * 60 + mm;
}

/**
 * Validates and normalizes `slotMinTime` / `slotMaxTime`, enforcing `min < max`.
 */
export function validateSlotTimeBounds(
  slotMinTime: unknown,
  slotMaxTime: unknown,
  scopeLabel: string
): { normalizedMin?: string; normalizedMax?: string } {
  let normalizedMin: string | undefined;
  let normalizedMax: string | undefined;
  let minMins: number | undefined;
  let maxMins: number | undefined;

  if (slotMinTime !== undefined) {
    normalizedMin = normalizeTimeHHMM(slotMinTime, false) ?? undefined;
    if (normalizedMin === undefined) {
      throw new SettingsValidationError(
        `${scopeLabel}: invalid slotMinTime "${typeof slotMinTime === 'string' ? slotMinTime : JSON.stringify(slotMinTime)}". Expected HH:mm.`
      );
    }
    minMins = parseTimeToMinutes(normalizedMin, false) ?? undefined;
  }

  if (slotMaxTime !== undefined) {
    normalizedMax = normalizeTimeHHMM(slotMaxTime, true) ?? undefined;
    if (normalizedMax === undefined) {
      throw new SettingsValidationError(
        `${scopeLabel}: invalid slotMaxTime "${typeof slotMaxTime === 'string' ? slotMaxTime : JSON.stringify(slotMaxTime)}". Expected HH:mm or 24:00.`
      );
    }
    maxMins = parseTimeToMinutes(normalizedMax, true) ?? undefined;
    if (maxMins !== undefined && maxMins <= 0) {
      throw new SettingsValidationError(
        `${scopeLabel}: slotMaxTime (${normalizedMax}) must be later than 00:00.`
      );
    }
  }

  if (minMins !== undefined && maxMins !== undefined && minMins >= maxMins) {
    throw new SettingsValidationError(
      `${scopeLabel}: slotMinTime (${normalizedMin}) must be earlier than slotMaxTime (${normalizedMax}).`
    );
  }

  return { normalizedMin, normalizedMax };
}

/**
 * Validates and normalizes `businessHours` / `availabilityDefaultTimeRange` start/end times,
 * enforcing valid `HH:mm` format and `startTime < endTime`.
 */
export function validateBusinessHoursBounds(
  startTime: unknown,
  endTime: unknown,
  scopeLabel: string
): { normalizedStart: string; normalizedEnd: string } {
  const normalizedStart = normalizeTimeHHMM(startTime, false);
  if (normalizedStart === null) {
    throw new SettingsValidationError(
      `${scopeLabel}: invalid startTime "${typeof startTime === 'string' ? startTime : JSON.stringify(startTime)}". Expected HH:mm.`
    );
  }
  const normalizedEnd = normalizeTimeHHMM(endTime, true);
  if (normalizedEnd === null) {
    throw new SettingsValidationError(
      `${scopeLabel}: invalid endTime "${typeof endTime === 'string' ? endTime : JSON.stringify(endTime)}". Expected HH:mm.`
    );
  }
  const startMins = parseTimeToMinutes(normalizedStart, false);
  const endMins = parseTimeToMinutes(normalizedEnd, true);
  if (startMins !== null && endMins !== null && startMins >= endMins) {
    throw new SettingsValidationError(
      `${scopeLabel}: startTime (${normalizedStart}) must be earlier than endTime (${normalizedEnd}).`
    );
  }
  return { normalizedStart, normalizedEnd };
}

/**
 * Validates `weekends` and `hiddenDays`, guaranteeing at least one day of the week stays visible.
 */
export function validateVisibleWeekdays(
  weekends: unknown,
  hiddenDays: unknown,
  scopeLabel: string
): void {
  if (weekends !== undefined && typeof weekends !== 'boolean') {
    throw new SettingsValidationError(`${scopeLabel}: weekends must be a boolean.`);
  }
  const hidden = new Set<number>();
  if (weekends === false) {
    hidden.add(0);
    hidden.add(6);
  }
  if (hiddenDays !== undefined) {
    if (!Array.isArray(hiddenDays)) {
      throw new SettingsValidationError(`${scopeLabel}: hiddenDays must be an array of 0..6.`);
    }
    for (const day of hiddenDays) {
      if (typeof day !== 'number' || !Number.isInteger(day) || day < 0 || day > 6) {
        throw new SettingsValidationError(
          `${scopeLabel}: invalid hiddenDays entry "${String(day)}". Expected integer 0..6.`
        );
      }
      hidden.add(day);
    }
  }
  if (hidden.size >= 7) {
    throw new SettingsValidationError(
      `${scopeLabel}: at least one day of the week must remain visible.`
    );
  }
}

/**
 * Reconciles a workspace's optional `allDaySlot` and `allDaySlotMode` override layer.
 */
export function reconcileWorkspaceAllDayFields(
  ws: Pick<WorkspaceSettings, 'allDaySlot' | 'allDaySlotMode'>
): {
  allDaySlot: boolean | undefined;
  allDaySlotMode: WorkspaceSettings['allDaySlotMode'];
  changed: boolean;
} {
  if (ws.allDaySlot === undefined && ws.allDaySlotMode === undefined) {
    return { allDaySlot: undefined, allDaySlotMode: undefined, changed: false };
  }
  const wsMode = normalizeAllDaySlotMode(ws.allDaySlotMode);
  const wsBool = normalizeAllDaySlotBoolean(ws.allDaySlot);
  let nextSlot: boolean | undefined;
  let nextMode: WorkspaceSettings['allDaySlotMode'];

  if (wsBool === false || wsMode === 'hidden') {
    nextSlot = false;
    nextMode = 'hidden';
  } else if (wsMode === 'full' || wsMode === 'capped') {
    nextSlot = true;
    nextMode = wsMode;
  } else if (wsBool === true) {
    nextSlot = true;
    nextMode = undefined;
  } else {
    nextSlot = undefined;
    nextMode = undefined;
  }

  return {
    allDaySlot: nextSlot,
    allDaySlotMode: nextMode,
    changed: ws.allDaySlot !== nextSlot || ws.allDaySlotMode !== nextMode
  };
}

/** Resolves a readable fallback display name for a calendar source missing its `name`. */
export function resolveDefaultCalendarSourceName(source: CalendarInfo): string {
  switch (source.type) {
    case 'local':
      return source.directory || 'Unnamed Calendar';
    case 'dailynote':
      return 'Daily Note';
    case 'journals':
      return typeof source.journalId === 'string' && source.journalId.length > 0
        ? `Journals: ${source.journalId}`
        : 'Journals';
    case 'ical':
      return source.url || 'Unnamed Calendar';
    default:
      return 'Unnamed Calendar';
  }
}

/** True when a legacy Journals source still carries the generic `"Journals"` label. */
export function shouldUpgradeLegacyJournalsName(source: CalendarInfo): boolean {
  return (
    source.type === 'journals' &&
    source.name === 'Journals' &&
    typeof source.journalId === 'string' &&
    source.journalId.length > 0
  );
}

/**
 * Computes timeline view fallbacks whenever global or per-workspace advanced categorization
 * is disabled. Pure: returns patches without mutating `settings` or showing notices.
 */
export function computeTimelineViewFallbacks(
  settings: Pick<
    FullCalendarSettings,
    'enableAdvancedCategorization' | 'initialView' | 'workspaces'
  >
): {
  nextDesktop?: string;
  nextMobile?: string;
  workspacePatches: { id: string; defaultView: { desktop?: string; mobile?: string } }[];
  changed: boolean;
} {
  let nextDesktop: string | undefined;
  let nextMobile: string | undefined;
  let changed = false;

  if (!settings.enableAdvancedCategorization) {
    if (isResourceTimelineView(settings.initialView?.desktop)) {
      nextDesktop = 'timeGridWeek';
      changed = true;
    }
    if (isResourceTimelineView(settings.initialView?.mobile)) {
      nextMobile = 'timeGrid3Days';
      changed = true;
    }
  }

  const workspacePatches: { id: string; defaultView: { desktop?: string; mobile?: string } }[] = [];
  if (Array.isArray(settings.workspaces)) {
    for (const ws of settings.workspaces) {
      const wsCatEnabled = ws.enableAdvancedCategorization ?? settings.enableAdvancedCategorization;
      if (wsCatEnabled) {
        continue;
      }
      const deskInvalid = isResourceTimelineView(ws.defaultView?.desktop);
      const mobInvalid = isResourceTimelineView(ws.defaultView?.mobile);
      if (deskInvalid || mobInvalid) {
        workspacePatches.push({
          id: ws.id,
          defaultView: {
            ...ws.defaultView,
            ...(deskInvalid ? { desktop: 'timeGridWeek' } : {}),
            ...(mobInvalid ? { mobile: 'timeGrid3Days' } : {})
          }
        });
        changed = true;
      }
    }
  }

  return { nextDesktop, nextMobile, workspacePatches, changed };
}
