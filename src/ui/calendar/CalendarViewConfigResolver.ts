import { AllDaySlotMode, FullCalendarSettings } from '../../types/settings';
import { ExtraRenderProps } from '../settings/sections/calendars/calendar';
import { resolveViewSpans } from './views/ViewRegistry';

export type ResolvedCalendarProps = ExtraRenderProps & {
  enableAdvancedCategorization?: boolean;
};

export interface ResolvedAllDaySlotState {
  mode: AllDaySlotMode;
  allDaySlot: boolean;
  dayMaxEventRows?: boolean;
  dayMaxEvents?: boolean;
}

const VALID_ALL_DAY_SLOT_MODES = new Set<AllDaySlotMode>(['capped', 'full', 'hidden']);

export function normalizeAllDaySlotMode(value: unknown): AllDaySlotMode | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.trim().toLowerCase() as AllDaySlotMode;
  return VALID_ALL_DAY_SLOT_MODES.has(normalized) ? normalized : undefined;
}

export function normalizeAllDaySlotBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') {
      return true;
    }
    if (normalized === 'false') {
      return false;
    }
  }
  return undefined;
}

type AllDayLayerIntent = AllDaySlotMode | 'show';

function classifyAllDaySlotLayer(
  layer?: { allDaySlot?: unknown; allDaySlotMode?: unknown } | null
): AllDayLayerIntent | undefined {
  if (!layer) {
    return undefined;
  }
  const mode = normalizeAllDaySlotMode(layer.allDaySlotMode);
  const bool = normalizeAllDaySlotBoolean(layer.allDaySlot);
  if (bool === false || mode === 'hidden') {
    return 'hidden';
  }
  if (mode === 'full' || mode === 'capped') {
    return mode;
  }
  if (bool === true) {
    return 'show';
  }
  return undefined;
}

/**
 * Stepwise SSOT fold for paired `allDaySlot` (legacy boolean) and `allDaySlotMode` fields
 * across an ordered list of unmerged config layers (lowest priority first).
 *
 * Per-layer rule:
 * - `allDaySlot: false` or `allDaySlotMode: 'hidden'` -> `'hidden'`
 * - `allDaySlotMode: 'full' | 'capped'` -> that mode
 * - `allDaySlot: true` (without mode) -> `'show'` (preserves inherited `'full'`, un-hides to `'capped'`)
 */
export function reconcileAllDaySlotLayers(
  ...layers: ({ allDaySlot?: unknown; allDaySlotMode?: unknown } | null | undefined)[]
): { allDaySlot: boolean; allDaySlotMode: AllDaySlotMode } {
  let mode: AllDaySlotMode = 'capped';
  for (const layer of layers) {
    const intent = classifyAllDaySlotLayer(layer);
    if (intent === undefined) {
      continue;
    }
    if (intent === 'show') {
      mode = mode === 'full' ? 'full' : 'capped';
    } else {
      mode = intent;
    }
  }
  return { allDaySlotMode: mode, allDaySlot: mode !== 'hidden' };
}

/**
 * Reconciles paired `allDaySlot` (legacy boolean) and `allDaySlotMode` fields when layering
 * an override object over a base config.
 */
export function reconcileAllDaySlotOverrides(
  base: { allDaySlot?: unknown; allDaySlotMode?: unknown },
  override: { allDaySlot?: unknown; allDaySlotMode?: unknown }
): { allDaySlot: boolean; allDaySlotMode: AllDaySlotMode } {
  return reconcileAllDaySlotLayers(base, override);
}

/**
 * Merges parent/child embed layers without prematurely resolving `'show'` (`allDaySlot: true`
 * without mode) before workspace/global `embedBaseConfig` is known.
 */
export function mergeInheritedAllDaySlotFields(
  parent?: { allDaySlot?: unknown; allDaySlotMode?: unknown } | null,
  child?: { allDaySlot?: unknown; allDaySlotMode?: unknown } | null
): { allDaySlot?: boolean; allDaySlotMode?: AllDaySlotMode } {
  const pIntent = classifyAllDaySlotLayer(parent);
  const cIntent = classifyAllDaySlotLayer(child);
  const toFields = (
    intent: AllDayLayerIntent | undefined
  ): { allDaySlot?: boolean; allDaySlotMode?: AllDaySlotMode } => {
    if (intent === undefined) return {};
    if (intent === 'show') return { allDaySlot: true };
    return { allDaySlot: intent !== 'hidden', allDaySlotMode: intent };
  };
  if (cIntent === undefined) {
    return toFields(pIntent);
  }
  if (cIntent === 'show') {
    if (pIntent === 'full') {
      return { allDaySlot: true, allDaySlotMode: 'full' };
    }
    if (pIntent === 'hidden' || pIntent === 'capped') {
      return { allDaySlot: true, allDaySlotMode: 'capped' };
    }
    return { allDaySlot: true };
  }
  return toFields(cIntent);
}

/**
 * Resolves the effective all-day strip mode and FullCalendar timeGrid options.
 * When `allDaySlot` is `false` or `allDaySlotMode` is `'hidden'`, the strip is hidden.
 * Defaults to `'capped'` (FullCalendar's built-in 5-row auto cap with `+more`).
 */
export function resolveAllDaySlotState(
  allDaySlot?: boolean,
  allDaySlotMode?: AllDaySlotMode
): ResolvedAllDaySlotState {
  const { allDaySlotMode: mode } = reconcileAllDaySlotLayers({ allDaySlot, allDaySlotMode });
  if (mode === 'hidden') {
    return { mode: 'hidden', allDaySlot: false };
  }
  if (mode === 'full') {
    return { mode: 'full', allDaySlot: true, dayMaxEventRows: false, dayMaxEvents: false };
  }
  return { mode: 'capped', allDaySlot: true, dayMaxEventRows: true };
}

export const RESOLVED_CALENDAR_KEYS = [
  'initialView',
  'enableAdvancedCategorization',
  'firstDay',
  'timeFormat24h',
  'highlightCurrentOrNextEvent',
  'businessHours',
  'defaultDate',
  'slotMinTime',
  'slotMaxTime',
  'allDaySlot',
  'allDaySlotMode',
  'weekends',
  'hiddenDays',
  'slotDuration',
  'slotLabelInterval',
  'headerToolbar',
  'footerToolbar',
  'height',
  'weatherHide',
  'openDailyNoteOnDateClick'
] as const;

/**
 * Single Source of Truth (SSOT) configuration resolver for FullCalendar rendering.
 * Merges workspace/view calendar configurations with global plugin settings and view-specific overrides.
 */
export function resolveCalendarRenderConfig(
  calendarConfig: Partial<FullCalendarSettings>,
  globalSettings: FullCalendarSettings,
  overrides: ResolvedCalendarProps = {}
): ResolvedCalendarProps {
  const definedOverrides = Object.fromEntries(
    Object.entries(overrides).filter(([, value]) => value !== undefined)
  ) as ResolvedCalendarProps;

  const resolvedTimeZone =
    definedOverrides.timeZone ||
    calendarConfig.displayTimezone ||
    globalSettings.displayTimezone ||
    Intl.DateTimeFormat().resolvedOptions().timeZone;

  const resolvedDayHeaderFormat =
    definedOverrides.timeGridDayHeaderFormat ||
    calendarConfig.timeGridDayHeaderFormat ||
    globalSettings.timeGridDayHeaderFormat;

  const resolvedDayMaxEvents =
    definedOverrides.dayMaxEvents !== undefined
      ? definedOverrides.dayMaxEvents
      : calendarConfig.dayMaxEvents !== undefined
        ? calendarConfig.dayMaxEvents
        : globalSettings.dayMaxEvents !== undefined
          ? globalSettings.dayMaxEvents
          : true;

  const extraResolvedFields: Record<string, unknown> = {};
  for (const key of RESOLVED_CALENDAR_KEYS) {
    const val =
      definedOverrides[key] !== undefined
        ? definedOverrides[key]
        : calendarConfig[key] !== undefined
          ? calendarConfig[key]
          : globalSettings[key];
    if (val !== undefined) {
      extraResolvedFields[key] = val;
    }
  }

  // Keep legacy boolean `allDaySlot` and `allDaySlotMode` consistent and normalized across layers.
  const reconciledAllDay = reconcileAllDaySlotLayers(
    globalSettings,
    calendarConfig,
    definedOverrides
  );
  extraResolvedFields.allDaySlot = reconciledAllDay.allDaySlot;
  extraResolvedFields.allDaySlotMode = reconciledAllDay.allDaySlotMode;

  const baseResolvedProps: ResolvedCalendarProps = {
    timeZone: resolvedTimeZone,
    dayMaxEvents: resolvedDayMaxEvents,
    timeGridDayHeaderFormat: resolvedDayHeaderFormat,
    ...(extraResolvedFields as Partial<ResolvedCalendarProps>),
    ...resolveViewSpans(definedOverrides, calendarConfig, globalSettings)
  };

  return {
    ...baseResolvedProps,
    ...definedOverrides,
    allDaySlot: reconciledAllDay.allDaySlot,
    allDaySlotMode: reconciledAllDay.allDaySlotMode
  };
}
