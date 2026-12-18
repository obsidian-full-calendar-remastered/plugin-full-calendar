import { DateTime as LuxonDateTime, Duration as LuxonDuration } from 'luxon';
import { createPlugin } from '@fullcalendar/core';
import { CalendarImpl, NamedTimeZoneImpl } from '@fullcalendar/core/internal';

interface CalendarWithData {
  getCurrentData(): {
    dateEnv: {
      timeZone: string;
      locale: { codes: string[] };
    };
  };
}

function luxonToArray(datetime: LuxonDateTime): number[] {
  return [
    datetime.year,
    datetime.month - 1,
    datetime.day,
    datetime.hour,
    datetime.minute,
    datetime.second,
    datetime.millisecond
  ];
}

function arrayToLuxon(arr: number[], timeZone: string, locale?: string): LuxonDateTime {
  return LuxonDateTime.fromObject(
    {
      year: arr[0],
      month: arr[1] + 1,
      day: arr[2],
      hour: arr[3],
      minute: arr[4],
      second: arr[5],
      millisecond: arr[6]
    },
    {
      locale,
      zone: timeZone
    }
  );
}

const zoneDayOffsetCache = new Map<string, Map<number, number | null>>();

function getZoneDayCache(zone: string): Map<number, number | null> {
  let cache = zoneDayOffsetCache.get(zone);
  if (!cache) {
    cache = new Map();
    zoneDayOffsetCache.set(zone, cache);
  }
  return cache;
}

class FastLuxonNamedTimeZone extends NamedTimeZoneImpl {
  offsetForArray(a: number[]): number {
    const cache = getZoneDayCache(this.timeZoneName);
    const dayKey = (a[0] << 9) | (a[1] << 5) | a[2];
    const cached = cache.get(dayKey);
    if (typeof cached === 'number') {
      return cached;
    }
    if (cached === undefined) {
      if (cache.size > 4096) {
        cache.clear();
      }
      const oStart = arrayToLuxon([a[0], a[1], a[2], 0, 0, 0, 0], this.timeZoneName).offset;
      const oEnd = arrayToLuxon([a[0], a[1], a[2], 23, 59, 59, 0], this.timeZoneName).offset;
      if (oStart === oEnd) {
        cache.set(dayKey, oStart);
        return oStart;
      }
      cache.set(dayKey, null);
    }
    return arrayToLuxon(a, this.timeZoneName).offset;
  }

  timestampToArray(ms: number): number[] {
    return luxonToArray(LuxonDateTime.fromMillis(ms, { zone: this.timeZoneName }));
  }
}

export function toLuxonDateTime(date: Date, calendar: unknown): LuxonDateTime {
  if (!(calendar instanceof CalendarImpl)) {
    throw new Error('must supply a CalendarApi instance');
  }
  const { dateEnv } = (calendar as unknown as CalendarWithData).getCurrentData();
  return LuxonDateTime.fromJSDate(date, {
    zone: dateEnv.timeZone
  }).setLocale(dateEnv.locale.codes[0]);
}

export function toLuxonDuration(
  duration: Record<string, number>,
  calendar: unknown
): LuxonDuration {
  if (!(calendar instanceof CalendarImpl)) {
    throw new Error('must supply a CalendarApi instance');
  }
  const { dateEnv } = (calendar as unknown as CalendarWithData).getCurrentData();
  return LuxonDuration.fromObject(duration, {
    locale: dateEnv.locale.codes[0]
  });
}

interface ParsedCmdStr {
  head: string | null;
  middle: ParsedCmdStr | null;
  tail: string | null;
  whole: string;
}

function parseCmdStr(cmdStr: string): ParsedCmdStr {
  const parts = cmdStr.match(/^(.*?)\{(.*)\}(.*)$/);
  if (parts) {
    const middle = parseCmdStr(parts[2]);
    return {
      head: parts[1],
      middle,
      tail: parts[3],
      whole: parts[1] + middle.whole + parts[3]
    };
  }
  return {
    head: null,
    middle: null,
    tail: null,
    whole: cmdStr
  };
}

function formatRange(
  cmd: ParsedCmdStr,
  formatStart: (s: string) => string,
  formatEnd: (s: string) => string,
  separator: string
): string {
  if (cmd.middle) {
    const startHead = formatStart(cmd.head ?? '');
    const startMiddle = formatRange(cmd.middle, formatStart, formatEnd, separator);
    const startTail = formatStart(cmd.tail ?? '');
    const endHead = formatEnd(cmd.head ?? '');
    const endMiddle = formatRange(cmd.middle, formatStart, formatEnd, separator);
    const endTail = formatEnd(cmd.tail ?? '');
    if (startHead === endHead && startTail === endTail) {
      return (
        startHead +
        (startMiddle === endMiddle ? startMiddle : startMiddle + separator + endMiddle) +
        startTail
      );
    }
  }
  const startWhole = formatStart(cmd.whole);
  const endWhole = formatEnd(cmd.whole);
  if (startWhole === endWhole) {
    return startWhole;
  }
  return startWhole + separator + endWhole;
}

function formatWithCmdStr(
  cmdStr: string,
  arg: {
    date: { array: number[] };
    start?: { array: number[] };
    end?: { array: number[] };
    timeZone: string;
    localeCodes: string[];
    defaultSeparator?: string;
  }
): string {
  const cmd = parseCmdStr(cmdStr);
  if (arg.end && arg.start) {
    const start = arrayToLuxon(arg.start.array, arg.timeZone, arg.localeCodes[0]);
    const end = arrayToLuxon(arg.end.array, arg.timeZone, arg.localeCodes[0]);
    return formatRange(
      cmd,
      s => start.toFormat(s),
      s => end.toFormat(s),
      arg.defaultSeparator ?? ''
    );
  }
  return arrayToLuxon(arg.date.array, arg.timeZone, arg.localeCodes[0]).toFormat(cmd.whole);
}

export default createPlugin({
  name: '@fullcalendar/luxon3',
  namedTimeZonedImpl: FastLuxonNamedTimeZone,
  cmdFormatter: formatWithCmdStr
});
