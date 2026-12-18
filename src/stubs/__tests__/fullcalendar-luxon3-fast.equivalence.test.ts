jest.mock('@fullcalendar/core', () => ({
  createPlugin: (def: unknown) => def
}));

jest.mock('@fullcalendar/core/internal', () => ({
  NamedTimeZoneImpl: class {
    timeZoneName: string;
    constructor(timeZoneName: string) {
      this.timeZoneName = timeZoneName;
    }
  },
  CalendarImpl: class {},
  CalendarDateEnv: class {}
}));

import realLuxonPlugin from '@fullcalendar/luxon3';
import fastLuxonPlugin from '../fullcalendar-luxon3-fast';

describe('fullcalendar-luxon3-fast equivalence', () => {
  it('matches @fullcalendar/luxon3 offsetForArray and timestampToArray across DST and non-DST days', () => {
    const RealZoneCtor = (
      realLuxonPlugin as unknown as {
        namedTimeZonedImpl: new (z: string) => {
          offsetForArray(a: number[]): number;
          timestampToArray(ms: number): number[];
        };
      }
    ).namedTimeZonedImpl;
    const FastZoneCtor = (
      fastLuxonPlugin as unknown as {
        namedTimeZonedImpl: new (z: string) => {
          offsetForArray(a: number[]): number;
          timestampToArray(ms: number): number[];
        };
      }
    ).namedTimeZonedImpl;

    const zones = [
      'UTC',
      'America/New_York',
      'Europe/Berlin',
      'Asia/Tokyo',
      'Australia/Lord_Howe',
      'Pacific/Auckland'
    ];

    const dates: number[][] = [
      [2026, 0, 15, 0, 0, 0, 0],
      [2026, 0, 15, 12, 30, 0, 0],
      [2026, 2, 8, 0, 30, 0, 0],
      [2026, 2, 8, 3, 30, 0, 0],
      [2026, 2, 29, 0, 30, 0, 0],
      [2026, 2, 29, 3, 30, 0, 0],
      [2026, 9, 25, 0, 30, 0, 0],
      [2026, 9, 25, 4, 30, 0, 0],
      [2026, 10, 1, 0, 30, 0, 0],
      [2026, 10, 1, 4, 30, 0, 0],
      [2026, 3, 5, 0, 30, 0, 0],
      [2026, 3, 5, 3, 30, 0, 0]
    ];

    for (const tz of zones) {
      const realZone = new RealZoneCtor(tz);
      const fastZone = new FastZoneCtor(tz);
      for (const arr of dates) {
        expect(fastZone.offsetForArray(arr)).toBe(realZone.offsetForArray(arr));
      }
      const sampleMs = Date.UTC(2026, 6, 15, 14, 25, 0, 0);
      expect(fastZone.timestampToArray(sampleMs)).toEqual(realZone.timestampToArray(sampleMs));
    }
  });

  it('matches @fullcalendar/luxon3 cmdFormatter on single dates and braced ranges', () => {
    const realFmt = (
      realLuxonPlugin as unknown as {
        cmdFormatter: (cmd: string, arg: unknown) => string;
      }
    ).cmdFormatter;
    const fastFmt = (
      fastLuxonPlugin as unknown as {
        cmdFormatter: (cmd: string, arg: unknown) => string;
      }
    ).cmdFormatter;

    const rangeArg = {
      start: { array: [2026, 3, 12, 9, 0, 0, 0] },
      end: { array: [2026, 3, 18, 17, 0, 0, 0] },
      date: { array: [2026, 3, 12, 9, 0, 0, 0] },
      timeZone: 'America/New_York',
      localeCodes: ['en-us'],
      defaultSeparator: ' - '
    };

    expect(fastFmt('LLLL {d}, yyyy', rangeArg)).toBe(realFmt('LLLL {d}, yyyy', rangeArg));
    expect(fastFmt('HH:mm', { ...rangeArg, end: undefined })).toBe(
      realFmt('HH:mm', { ...rangeArg, end: undefined })
    );
  });
});
