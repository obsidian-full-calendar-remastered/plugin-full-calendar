/**
 * @file ViewRegistry.ts
 * @brief Single Source of Truth (SSOT) for calendar view families, rolling spans,
 * shorthand duration parsing, breakpoints, and universal dual-step navigation.
 *
 * @license See LICENSE.md
 */

export const MOBILE_BREAKPOINT = 500;
export const COMPACT_DESKTOP_BREAKPOINT = 910;
export const COMPACT_DESKTOP_HINTS_OFFSET = 250;

export type ViewFamily = 'dayGrid' | 'timeGrid' | 'list' | 'resourceTimeline';
export type ViewSpanUnit = 'day' | 'week' | 'month';
export type NavigationUnit = 'day' | 'week' | 'month' | 'year';

export interface CustomUnitSpan {
  unit: 'day' | 'week';
  count: number;
}

export const VIEW_SPAN_KEYS = [
  'multiWeekCount',
  'multiDayCount',
  'listSpan',
  'timelineSpan'
] as const;

export type ViewSpanKey = (typeof VIEW_SPAN_KEYS)[number];

export interface ViewSpanSettings {
  multiWeekCount?: number;
  multiDayCount?: number;
  listSpan?: CustomUnitSpan;
  timelineSpan?: CustomUnitSpan;
}

export type DurationDelta = {
  days?: number;
  weeks?: number;
  months?: number;
  years?: number;
};

export interface ViewNavigationSteps {
  fineStep: DurationDelta;
  coarseStep: DurationDelta;
  fineUnit: NavigationUnit;
  fineCount: number;
  coarseUnit: NavigationUnit;
  coarseCount: number;
}

export const DEFAULT_MULTI_WEEK_COUNT = 4;
export const MIN_MULTI_WEEK_COUNT = 2;
export const MAX_MULTI_WEEK_COUNT = 8;

export const DEFAULT_MULTI_DAY_COUNT = 3;
export const MIN_MULTI_DAY_COUNT = 2;
export const MAX_MULTI_DAY_COUNT = 7;

export const DEFAULT_LIST_SPAN: CustomUnitSpan = { unit: 'week', count: 4 };
export const DEFAULT_TIMELINE_SPAN: CustomUnitSpan = { unit: 'week', count: 4 };
export const MAX_LIST_WEEKS = 12;
export const MAX_LIST_DAYS = 60;
export const MAX_TIMELINE_WEEKS = 12;
export const MAX_TIMELINE_DAYS = 31;

/**
 * Extracts only defined ViewSpanSettings keys from a source object.
 */
export function pickViewSpans(source?: ViewSpanSettings | null): ViewSpanSettings {
  const result: ViewSpanSettings = {};
  if (!source) return result;
  if (source.multiWeekCount !== undefined) result.multiWeekCount = source.multiWeekCount;
  if (source.multiDayCount !== undefined) result.multiDayCount = source.multiDayCount;
  if (source.listSpan !== undefined) result.listSpan = source.listSpan;
  if (source.timelineSpan !== undefined) result.timelineSpan = source.timelineSpan;
  return result;
}

/**
 * Picks only the rolling view spans that apply to an embedded child view in `layout.views`
 * so explicit single-unit views (e.g. `timeGridWeek`, `listWeek`) are never hijacked by
 * parent rolling span fields.
 */
export function pickInheritedEmbeddedSpans(
  source?: ViewSpanSettings | null,
  childView?: string
): ViewSpanSettings {
  const all = pickViewSpans(source);
  if (!childView) {
    return all;
  }
  switch (childView) {
    case 'dayGridMultiWeek':
      return all.multiWeekCount !== undefined ? { multiWeekCount: all.multiWeekCount } : {};
    case 'timeGridMultiDay':
      return all.multiDayCount !== undefined ? { multiDayCount: all.multiDayCount } : {};
    case 'listMulti':
      return all.listSpan !== undefined ? { listSpan: all.listSpan } : {};
    case 'resourceTimelineMulti':
      return all.timelineSpan !== undefined ? { timelineSpan: all.timelineSpan } : {};
    default:
      return {};
  }
}

/**
 * Resolves ViewSpanSettings across ordered precedence layers (highest priority first).
 */
export function resolveViewSpans(
  ...layers: (ViewSpanSettings | undefined | null)[]
): ViewSpanSettings {
  const result: ViewSpanSettings = {};
  for (const key of VIEW_SPAN_KEYS) {
    for (const layer of layers) {
      if (layer && layer[key] !== undefined) {
        (result as Record<ViewSpanKey, ViewSpanSettings[ViewSpanKey]>)[key] = layer[key];
        break;
      }
    }
  }
  return result;
}

/**
 * Synchronizes ViewSpanSettings keys on a mutable target object, deleting removed keys.
 */
export function assignViewSpans(target: ViewSpanSettings, next: ViewSpanSettings): void {
  for (const key of VIEW_SPAN_KEYS) {
    if (next[key] !== undefined) {
      (target as Record<ViewSpanKey, ViewSpanSettings[ViewSpanKey]>)[key] = next[key];
    } else {
      delete target[key];
    }
  }
}

/**
 * Clamps the multi-week count to [2, 8] with a default of 4.
 */
export function clampMultiWeekCount(n?: number): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) {
    return DEFAULT_MULTI_WEEK_COUNT;
  }
  const intVal = Math.trunc(n);
  return Math.max(MIN_MULTI_WEEK_COUNT, Math.min(MAX_MULTI_WEEK_COUNT, intVal));
}

/**
 * Clamps the multi-day count to [2, 7] with a default of 3.
 */
export function clampMultiDayCount(n?: number): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) {
    return DEFAULT_MULTI_DAY_COUNT;
  }
  const intVal = Math.trunc(n);
  return Math.max(MIN_MULTI_DAY_COUNT, Math.min(MAX_MULTI_DAY_COUNT, intVal));
}

/**
 * Normalizes a custom day/week span within safe bounds.
 */
export function normalizeCustomSpan(
  span?: CustomUnitSpan,
  defaultCount = 4,
  maxWeeks = 12,
  maxDays = 60,
  minCount = 2
): CustomUnitSpan {
  const unit: 'day' | 'week' = span?.unit === 'day' ? 'day' : 'week';
  const rawCount =
    typeof span?.count === 'number' && Number.isFinite(span.count)
      ? Math.trunc(span.count)
      : defaultCount;
  const max = unit === 'day' ? maxDays : maxWeeks;
  return {
    unit,
    count: Math.max(minCount, Math.min(max, rawCount))
  };
}

export function normalizeListSpan(span?: CustomUnitSpan, minCount = 1): CustomUnitSpan {
  return normalizeCustomSpan(
    span,
    DEFAULT_LIST_SPAN.count,
    MAX_LIST_WEEKS,
    MAX_LIST_DAYS,
    minCount
  );
}

export function normalizeTimelineSpan(span?: CustomUnitSpan, minCount = 1): CustomUnitSpan {
  return normalizeCustomSpan(
    span,
    DEFAULT_TIMELINE_SPAN.count,
    MAX_TIMELINE_WEEKS,
    MAX_TIMELINE_DAYS,
    minCount
  );
}

/**
 * Parses a duration shorthand such as "4w", "2 weeks", "5d", "14 days",
 * or a plain `{ unit, count }` object. Returns undefined if invalid or count < 1.
 */
export function parseSpanShorthand(raw?: unknown): CustomUnitSpan | undefined {
  if (!raw) {
    return undefined;
  }

  if (typeof raw === 'string') {
    const match = raw.trim().match(/^(\d+)\s*(d|day|days|w|week|weeks)$/i);
    if (!match) {
      return undefined;
    }
    const count = parseInt(match[1], 10);
    if (!Number.isFinite(count) || count < 1) {
      return undefined;
    }
    const unitChar = match[2].toLowerCase().startsWith('d') ? 'day' : 'week';
    return { unit: unitChar, count };
  }

  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as { unit?: unknown; count?: unknown };
    if (
      (obj.unit === 'day' || obj.unit === 'week') &&
      typeof obj.count === 'number' &&
      Number.isFinite(obj.count) &&
      Math.trunc(obj.count) >= 1
    ) {
      return { unit: obj.unit, count: Math.trunc(obj.count) };
    }
  }

  return undefined;
}

/**
 * Resolves an embedded codeblock view + optional duration shorthand into a concrete
 * view ID and normalized ViewSpanSettings.
 */
export function resolveEmbeddedViewAndSpans(
  view: string | undefined,
  durationRaw: unknown,
  explicitSpans: ViewSpanSettings = {}
): { resolvedView?: string; spans: ViewSpanSettings } {
  const spans: ViewSpanSettings = pickViewSpans(explicitSpans);
  let resolvedView = view;

  if (spans.multiWeekCount !== undefined) {
    spans.multiWeekCount = clampMultiWeekCount(spans.multiWeekCount);
  }
  if (spans.multiDayCount !== undefined) {
    spans.multiDayCount = clampMultiDayCount(spans.multiDayCount);
  }
  if (spans.listSpan !== undefined) {
    spans.listSpan = normalizeListSpan(spans.listSpan);
  }
  if (spans.timelineSpan !== undefined) {
    spans.timelineSpan = normalizeTimelineSpan(spans.timelineSpan);
  }

  const parsed = parseSpanShorthand(durationRaw);
  if (!parsed) {
    if (!view) {
      if (spans.multiWeekCount !== undefined) resolvedView = 'dayGridMultiWeek';
      else if (spans.multiDayCount !== undefined) resolvedView = 'timeGridMultiDay';
      else if (spans.listSpan !== undefined) resolvedView = 'listMulti';
      else if (spans.timelineSpan !== undefined) resolvedView = 'resourceTimelineMulti';
    } else if (view === 'timeGridWeek' && spans.multiDayCount !== undefined) {
      resolvedView = 'timeGridMultiDay';
    } else if (view === 'listWeek' && spans.listSpan !== undefined) {
      resolvedView = 'listMulti';
    } else if (view.startsWith('resourceTimeline') && spans.timelineSpan !== undefined) {
      resolvedView = 'resourceTimelineMulti';
    }
    return { resolvedView, spans };
  }

  if (parsed.count === 1) {
    if (parsed.unit === 'day') {
      if (
        !view ||
        view === 'timeGridWeek' ||
        view === 'timeGridMultiDay' ||
        view === 'timeGridDay'
      ) {
        delete spans.multiDayCount;
        return { resolvedView: 'timeGridDay', spans };
      }
      if (view === 'listWeek' || view === 'listMulti') {
        spans.listSpan = normalizeListSpan(parsed, 1);
        return { resolvedView: 'listMulti', spans };
      }
      if (view.startsWith('resourceTimeline')) {
        delete spans.timelineSpan;
        return { resolvedView: 'resourceTimelineDay', spans };
      }
    } else {
      if (
        !view ||
        view === 'timeGridWeek' ||
        view === 'timeGridMultiDay' ||
        view === 'dayGridMultiWeek'
      ) {
        delete spans.multiDayCount;
        delete spans.multiWeekCount;
        return { resolvedView: 'timeGridWeek', spans };
      }
      if (view === 'listWeek' || view === 'listMulti') {
        delete spans.listSpan;
        return { resolvedView: 'listWeek', spans };
      }
      if (view.startsWith('resourceTimeline')) {
        delete spans.timelineSpan;
        return { resolvedView: 'resourceTimelineWeek', spans };
      }
    }
    return { resolvedView, spans };
  }

  if (view === 'dayGridMultiWeek') {
    const weekCount = parsed.unit === 'day' ? Math.round(parsed.count / 7) : parsed.count;
    if (weekCount <= 1) {
      delete spans.multiWeekCount;
      return { resolvedView: 'timeGridWeek', spans };
    }
    spans.multiWeekCount = clampMultiWeekCount(weekCount);
    return { resolvedView, spans };
  }

  if (!view) {
    if (parsed.unit === 'week') {
      resolvedView = 'dayGridMultiWeek';
      spans.multiWeekCount = clampMultiWeekCount(parsed.count);
      return { resolvedView, spans };
    }
    resolvedView = 'timeGridMultiDay';
    spans.multiDayCount = clampMultiDayCount(parsed.count);
    return { resolvedView, spans };
  }

  if (view === 'timeGridMultiDay' || (view === 'timeGridWeek' && parsed.unit === 'day')) {
    resolvedView = 'timeGridMultiDay';
    spans.multiDayCount = clampMultiDayCount(parsed.count);
    return { resolvedView, spans };
  }

  if (view === 'listMulti' || view === 'listWeek') {
    resolvedView = 'listMulti';
    spans.listSpan = normalizeListSpan(parsed);
    return { resolvedView, spans };
  }

  if (view === 'resourceTimelineMulti' || view.startsWith('resourceTimeline')) {
    resolvedView = 'resourceTimelineMulti';
    spans.timelineSpan = normalizeTimelineSpan(parsed);
    return { resolvedView, spans };
  }

  return { resolvedView, spans };
}

/**
 * Returns the view family for a given FullCalendar view type.
 */
export function getViewFamily(viewType?: string | null): ViewFamily | null {
  if (!viewType) return null;
  if (viewType.startsWith('dayGrid')) return 'dayGrid';
  if (viewType.startsWith('timeGrid')) return 'timeGrid';
  if (viewType.startsWith('list')) return 'list';
  if (viewType.startsWith('resourceTimeline')) return 'resourceTimeline';
  return null;
}

export function isDayGridView(viewType?: string | null): boolean {
  return getViewFamily(viewType) === 'dayGrid';
}

export function isTimeGridView(viewType?: string | null): boolean {
  return getViewFamily(viewType) === 'timeGrid';
}

export function isListView(viewType?: string | null): boolean {
  return getViewFamily(viewType) === 'list';
}

export function isResourceTimelineView(viewType?: string | null): boolean {
  return getViewFamily(viewType) === 'resourceTimeline';
}

export function isRollingMultiView(viewType?: string | null): boolean {
  return (
    viewType === 'dayGridMultiWeek' ||
    viewType === 'timeGridMultiDay' ||
    viewType === 'listMulti' ||
    viewType === 'resourceTimelineMulti'
  );
}

export function shouldInheritEmbeddedDuration(childView?: string): boolean {
  return !childView || isRollingMultiView(childView);
}

export function sanitizeViewForCategorization(
  viewType: string | undefined,
  showResourceViews: boolean,
  isNarrow = false
): string | undefined {
  if (!viewType) {
    return undefined;
  }
  if (!showResourceViews && isResourceTimelineView(viewType)) {
    return isNarrow ? 'timeGrid3Days' : 'timeGridWeek';
  }
  return viewType;
}

export function isMultiDayTimeGridPinchZoomSupported(viewType?: string | null): boolean {
  return (
    viewType === 'timeGridDay' || viewType === 'timeGrid3Days' || viewType === 'timeGridMultiDay'
  );
}

/**
 * Resolves the effective unit and count displayed by a calendar view.
 */
export function resolveEffectiveViewSpan(
  viewType?: string | null,
  spans?: ViewSpanSettings
): { unit: ViewSpanUnit; count: number } {
  switch (viewType) {
    case 'dayGridMonth':
      return { unit: 'month', count: 1 };
    case 'dayGridMultiWeek':
      return { unit: 'week', count: clampMultiWeekCount(spans?.multiWeekCount) };
    case 'timeGridWeek':
    case 'listWeek':
    case 'resourceTimelineWeek':
      return { unit: 'week', count: 1 };
    case 'timeGrid3Days':
      return { unit: 'day', count: 3 };
    case 'timeGridMultiDay':
      return { unit: 'day', count: clampMultiDayCount(spans?.multiDayCount) };
    case 'timeGridDay':
    case 'resourceTimelineDay':
      return { unit: 'day', count: 1 };
    case 'listMulti':
      return normalizeListSpan(spans?.listSpan, 1);
    case 'resourceTimelineMulti':
      return normalizeTimelineSpan(spans?.timelineSpan, 1);
    default:
      return { unit: 'week', count: 1 };
  }
}

export function toDurationDelta(unit: NavigationUnit, count: number): DurationDelta {
  switch (unit) {
    case 'day':
      return { days: count };
    case 'week':
      return { weeks: count };
    case 'month':
      return { months: count };
    case 'year':
      return { years: count };
  }
}

export function negateDurationDelta(delta: DurationDelta): DurationDelta {
  const result: DurationDelta = {};
  if (delta.days !== undefined) result.days = delta.days === 0 ? 0 : -delta.days;
  if (delta.weeks !== undefined) result.weeks = delta.weeks === 0 ? 0 : -delta.weeks;
  if (delta.months !== undefined) result.months = delta.months === 0 ? 0 : -delta.months;
  if (delta.years !== undefined) result.years = delta.years === 0 ? 0 : -delta.years;
  return result;
}

function getParentNavigationUnit(unit: ViewSpanUnit): NavigationUnit {
  switch (unit) {
    case 'day':
      return 'week';
    case 'week':
      return 'month';
    case 'month':
      return 'year';
  }
}

/**
 * Universal Step Law for dual-step navigation (<< | < | Today | > | >>).
 *
 * - Multi-unit views (count > 1): fine = 1 unit, coarse = count units.
 * - Single-unit views (count === 1): fine = 1 unit, coarse = 1 parent unit.
 */
export function resolveNavigationSteps(
  viewType?: string | null,
  spans?: ViewSpanSettings
): ViewNavigationSteps {
  const { unit, count } = resolveEffectiveViewSpan(viewType, spans);
  const fineUnit: NavigationUnit = unit;
  const fineCount = 1;
  const [coarseUnit, coarseCount]: [NavigationUnit, number] =
    count > 1 ? [unit, count] : [getParentNavigationUnit(unit), 1];

  return {
    fineStep: toDurationDelta(fineUnit, fineCount),
    coarseStep: toDurationDelta(coarseUnit, coarseCount),
    fineUnit,
    fineCount,
    coarseUnit,
    coarseCount
  };
}
