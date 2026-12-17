import { DateTime } from 'luxon';
import { OFCEvent } from '../../types';
import { toLuxonZoneName } from '../../utils/timezoneUtils';

export function getRecurringEventRule(event: Extract<OFCEvent, { type: 'recurring' }>): string {
  const parts: string[] = [];

  if (event.month !== undefined && event.dayOfMonth !== undefined) {
    parts.push('FREQ=YEARLY', `BYMONTH=${event.month}`, `BYMONTHDAY=${event.dayOfMonth}`);
  } else if (event.month !== undefined && event.repeatOn) {
    const weekdays = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
    const weekday = weekdays[event.repeatOn.weekday] || 'MO';
    const weekPrefix = event.repeatOn.week === -1 ? '-1' : String(event.repeatOn.week);
    parts.push('FREQ=YEARLY', `BYMONTH=${event.month}`, `BYDAY=${weekPrefix}${weekday}`);
  } else if (event.repeatOn) {
    const weekdays = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
    const weekday = weekdays[event.repeatOn.weekday] || 'MO';
    const weekPrefix = event.repeatOn.week === -1 ? '-1' : String(event.repeatOn.week);
    parts.push('FREQ=MONTHLY', `BYDAY=${weekPrefix}${weekday}`);
  } else if (event.dayOfMonth !== undefined) {
    parts.push('FREQ=MONTHLY', `BYMONTHDAY=${event.dayOfMonth}`);
  } else if (event.daysOfWeek?.length) {
    const weekdays: Record<string, string> = {
      U: 'SU',
      M: 'MO',
      T: 'TU',
      W: 'WE',
      R: 'TH',
      F: 'FR',
      S: 'SA'
    };
    parts.push('FREQ=WEEKLY', `BYDAY=${event.daysOfWeek.map(day => weekdays[day]).join(',')}`);
  } else if (event.fcrDaily) {
    parts.push('FREQ=DAILY');
  } else {
    parts.push('FREQ=DAILY');
  }

  if (event.repeatInterval && event.repeatInterval > 1) {
    parts.push(`INTERVAL=${event.repeatInterval}`);
  }

  if (event.endRecur) {
    if (event.allDay) {
      // RFC 5545 §3.3.10: all-day DTSTART (VALUE=DATE) requires DATE UNTIL (YYYYMMDD).
      const untilDay = DateTime.fromISO(event.endRecur, { zone: 'utc' });
      if (untilDay.isValid) {
        parts.push(`UNTIL=${untilDay.toFormat('yyyyMMdd')}`);
      }
    } else {
      const candidateZones = [
        event.timezone,
        Intl.DateTimeFormat().resolvedOptions().timeZone,
        'UTC'
      ];
      for (const candidate of candidateZones) {
        const zone = toLuxonZoneName(candidate);
        if (!zone) continue;
        const until = DateTime.fromISO(event.endRecur, { zone }).endOf('day').toUTC();
        if (until.isValid) {
          parts.push(`UNTIL=${until.toFormat("yyyyMMdd'T'HHmmss'Z'")}`);
          break;
        }
      }
    }
  }

  return parts.join(';');
}

/**
 * Aligns an RFC 5545 RRULE `UNTIL=` value with the event's all-day/timed start format
 * (RFC 5545 §3.3.10, required by Google Calendar API v3 and strict CalDAV servers):
 * - All-day (`DATE` start): `UNTIL=YYYYMMDD` (converting UTC `UNTIL` into `timeZone` first so
 *   non-UTC zones do not shift the final occurrence by ±1 day)
 * - Timed (`DATE-TIME` start): `UNTIL=YYYYMMDDTHHMMSSZ` (converting DATE or floating DATE-TIME
 *   to UTC using `timeZone` when provided, defaulting deterministically to UTC)
 */
export function normalizeRRuleUntil(
  rrule: string,
  allDay: boolean,
  timeZone?: string,
  floating: boolean = false
): string {
  const isFloatingTimed =
    !allDay &&
    (floating || (typeof timeZone === 'string' && /^['"\s]*floating['"\s]*$/i.test(timeZone)));
  const resolvedZone = toLuxonZoneName(timeZone) ?? 'UTC';

  if (allDay) {
    return rrule.replace(
      /(^|[;:])UNTIL=(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?(?=;|\r|\n|$)/i,
      (
        match,
        sep: string,
        y: string,
        m: string,
        d: string,
        hh: string,
        mm: string,
        ss: string,
        z?: string
      ) => {
        if (!z) {
          return `${sep}UNTIL=${y}${m}${d}`;
        }
        const utcDt = DateTime.fromISO(`${y}-${m}-${d}T${hh}:${mm}:${ss}Z`, { zone: 'utc' });
        if (!utcDt.isValid) {
          return match;
        }
        return `${sep}UNTIL=${utcDt.setZone(resolvedZone).toFormat('yyyyMMdd')}`;
      }
    );
  }

  // RFC 5545 §3.3.10: when DTSTART is floating local time, UNTIL must also be floating local time (no Z).
  if (isFloatingTimed) {
    const withoutZ = rrule.replace(/(^|[;:])UNTIL=(\d{8}T\d{6})Z(?=;|\r|\n|$)/i, '$1UNTIL=$2');
    return withoutZ.replace(
      /(^|[;:])UNTIL=(\d{4})(\d{2})(\d{2})(?=;|\r|\n|$)/i,
      '$1UNTIL=$2$3$4T235959'
    );
  }

  // Convert floating DATE-TIME UNTIL (no trailing Z) to UTC.
  const withUtcFloating = rrule.replace(
    /(^|[;:])UNTIL=(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(?=;|\r|\n|$)/i,
    (match, sep: string, y: string, m: string, d: string, hh: string, mm: string, ss: string) => {
      const localDt = DateTime.fromISO(`${y}-${m}-${d}T${hh}:${mm}:${ss}`, { zone: resolvedZone });
      if (!localDt.isValid) {
        return match;
      }
      return `${sep}UNTIL=${localDt.toUTC().toFormat("yyyyMMdd'T'HHmmss'Z'")}`;
    }
  );

  // Convert DATE-only UNTIL to end-of-day UTC DATE-TIME.
  return withUtcFloating.replace(
    /(^|[;:])UNTIL=(\d{4})(\d{2})(\d{2})(?=;|\r|\n|$)/i,
    (match, sep: string, y: string, m: string, d: string) => {
      const endOfDay = DateTime.fromISO(`${y}-${m}-${d}`, { zone: resolvedZone }).endOf('day');
      if (!endOfDay.isValid) {
        return match;
      }
      return `${sep}UNTIL=${endOfDay.toUTC().toFormat("yyyyMMdd'T'HHmmss'Z'")}`;
    }
  );
}
