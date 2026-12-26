/**
 * @file Timezone.ts
 * @brief Obsidian-aware timezone settings manager and `ical.Time` wire parser,
 *   re-exporting pure timezone & FullCalendar RRULE helpers from `TimeEngine` / `src/core/time/`.
 *
 * @license See LICENSE.md
 */

import { showNotice } from '../../utils/showNotice';
import { PluginState } from '../../core/PluginState';
import { SettingsOps } from '../../core/settings';
import {
  classifyTimezone,
  getEventInstanceDate,
  normalizeTimezone,
  patchRRuleTimezoneExpansion,
  resetRRulePatchStateForTests,
  resolveEffectiveTimezone,
  resolveSourceZone,
  RRuleDateEnvLike,
  RRuleExpandData,
  RRuleFrameRange,
  RRulePluginLike,
  RRuleSetLike
} from '../../core/time';
import { DateTime, FixedOffsetZone } from 'luxon';
import type ical from 'ical.js';
import type FullCalendarPlugin from '../../main';
import { t } from '../i18n/i18n';

export {
  classifyTimezone,
  getEventInstanceDate,
  normalizeTimezone,
  patchRRuleTimezoneExpansion,
  resetRRulePatchStateForTests,
  resolveEffectiveTimezone,
  resolveSourceZone
};
export type { RRuleDateEnvLike, RRuleExpandData, RRuleFrameRange, RRulePluginLike, RRuleSetLike };

/**
 * Manages the plugin's timezone settings by comparing the system timezone with stored settings.
 * Called once when the plugin loads.
 */
export async function manageTimezone(_plugin: FullCalendarPlugin): Promise<void> {
  const systemTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const settings = PluginState.getSettings();

  if (!settings.lastSystemTimezone || settings.displayTimezone === null) {
    await PluginState.patchSettings(
      [
        SettingsOps.set('lastSystemTimezone', systemTimezone),
        SettingsOps.set('displayTimezone', systemTimezone)
      ],
      { persist: 'silent', source: 'background' }
    );
  } else if (settings.lastSystemTimezone !== systemTimezone) {
    await PluginState.patchSettings(
      [
        SettingsOps.set('displayTimezone', systemTimezone),
        SettingsOps.set('lastSystemTimezone', systemTimezone)
      ],
      { source: 'background' }
    );

    showNotice(t('notices.timezoneChanged', { timezone: systemTimezone }), 10000);
  }
}

/**
 * Converts an iCal date string (`YYYYMMDD`, `YYYYMMDDTHHMMSSZ`, or `YYYYMMDDTHHMMSS`)
 * to ISO extended format.
 */
export function convertICalDateToISO(dateStr: string, _isDateOnly: boolean = false): string | null {
  if (dateStr.length === 8 && /^\d{8}$/.test(dateStr)) {
    return `${dateStr.substring(0, 4)}-${dateStr.substring(4, 6)}-${dateStr.substring(6, 8)}`;
  }
  if (dateStr.length === 16 && dateStr.endsWith('Z') && /^\d{8}T\d{6}Z$/.test(dateStr)) {
    return `${dateStr.substring(0, 4)}-${dateStr.substring(4, 6)}-${dateStr.substring(6, 8)}T${dateStr.substring(9, 11)}:${dateStr.substring(11, 13)}:${dateStr.substring(13, 15)}Z`;
  }
  if (dateStr.length === 15 && /^\d{8}T\d{6}$/.test(dateStr)) {
    return `${dateStr.substring(0, 4)}-${dateStr.substring(4, 6)}-${dateStr.substring(6, 8)}T${dateStr.substring(9, 11)}:${dateStr.substring(11, 13)}:${dateStr.substring(13, 15)}`;
  }
  return null;
}

/**
 * Converts an `ical.js` Time object into a Luxon DateTime object.
 * Kept at the `ical.js` boundary so `src/core/time/` stays free of `ical.js`.
 */
export function parseTimezoneAwareString(time: ical.Time): DateTime {
  if (time.isDate) {
    return DateTime.fromObject(
      { year: time.year, month: time.month, day: time.day },
      { zone: 'utc' }
    );
  }

  const rawZone =
    time.timezone === 'Z'
      ? 'utc'
      : time.timezone ||
        (time.zone && time.zone.tzid && time.zone.tzid !== 'floating' ? time.zone.tzid : undefined);
  const zone = normalizeTimezone(rawZone);

  let zonedDt = DateTime.fromObject(
    {
      year: time.year,
      month: time.month,
      day: time.day,
      hour: time.hour,
      minute: time.minute,
      second: time.second || 0
    },
    { zone }
  );

  if (!zonedDt.isValid) {
    let offsetSeconds: number | undefined;
    const candidateTime = time as unknown as { utcOffset?: () => number };
    try {
      if (typeof candidateTime.utcOffset === 'function') {
        const val = candidateTime.utcOffset();
        if (typeof val === 'number' && !Number.isNaN(val)) {
          offsetSeconds = val;
        }
      }
    } catch {
      // Ignore calculation error
    }

    if (
      offsetSeconds !== undefined &&
      time.zone &&
      time.zone.tzid &&
      time.zone.tzid !== 'floating'
    ) {
      const offsetMinutes = Math.round(offsetSeconds / 60);
      const fixedZone = FixedOffsetZone.instance(offsetMinutes);
      zonedDt = DateTime.fromObject(
        {
          year: time.year,
          month: time.month,
          day: time.day,
          hour: time.hour,
          minute: time.minute,
          second: time.second || 0
        },
        { zone: fixedZone }
      );
      if (zonedDt.isValid) {
        console.warn(
          `Full Calendar Timezone: Unrecognized timezone identifier "${rawZone}". Falling back to VTIMEZONE offset (${zonedDt.zoneName}).`
        );
      }
    }

    if (!zonedDt.isValid) {
      if (rawZone && rawZone !== 'utc') {
        console.warn(
          `Full Calendar Timezone: Unrecognized timezone identifier "${rawZone}" with no valid offset. Falling back to UTC.`
        );
      }
      zonedDt = DateTime.fromObject(
        {
          year: time.year,
          month: time.month,
          day: time.day,
          hour: time.hour,
          minute: time.minute,
          second: time.second || 0
        },
        { zone: 'utc' }
      );
    }

    if (!zonedDt.isValid) {
      const rawValue = (time as unknown as { toString(): string }).toString();
      if (rawValue) {
        const isoDate = convertICalDateToISO(rawValue, time.isDate);
        if (isoDate) {
          const parsed = DateTime.fromISO(isoDate, { zone: 'utc' });
          if (parsed.isValid) {
            return parsed;
          }
        }
      }
      return DateTime.invalid('Invalid date after timezone conversion and fallback');
    }
  }

  return zonedDt;
}
