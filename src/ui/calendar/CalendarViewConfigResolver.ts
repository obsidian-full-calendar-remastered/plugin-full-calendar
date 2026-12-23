import { FullCalendarSettings } from '../../types/settings';
import { ExtraRenderProps } from '../settings/sections/calendars/calendar';
import { resolveViewSpans } from './views/ViewRegistry';

export type ResolvedCalendarProps = ExtraRenderProps & {
  enableAdvancedCategorization?: boolean;
};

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

  const baseResolvedProps: ResolvedCalendarProps = {
    timeZone: resolvedTimeZone,
    dayMaxEvents: resolvedDayMaxEvents,
    timeGridDayHeaderFormat: resolvedDayHeaderFormat,
    ...(extraResolvedFields as Partial<ResolvedCalendarProps>),
    ...resolveViewSpans(definedOverrides, calendarConfig, globalSettings)
  };

  return {
    ...baseResolvedProps,
    ...definedOverrides
  };
}
