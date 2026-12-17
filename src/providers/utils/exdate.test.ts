import { Settings } from 'luxon';
import { parseExdateLines } from './exdate';

describe('parseExdateLines (#462)', () => {
  const originalZone = Settings.defaultZone;
  beforeEach(() => {
    // A system zone far from every series zone used below, so accidental
    // local-time interpretation would shift dates and fail the assertions.
    Settings.defaultZone = 'Pacific/Kiritimati';
  });
  afterEach(() => {
    Settings.defaultZone = originalZone;
  });

  it('parses every value of a multi-valued TZID line', () => {
    expect(
      parseExdateLines(
        ['RRULE:FREQ=WEEKLY;BYDAY=FR', 'EXDATE;TZID=Europe/Prague:20261211T100000,20261218T100000'],
        'Europe/Prague'
      )
    ).toEqual(['2026-12-11', '2026-12-18']);
  });

  it('merges multiple EXDATE lines, de-duplicates, and ignores non-EXDATE lines', () => {
    expect(
      parseExdateLines(
        [
          'EXDATE;TZID=Europe/Prague:20261211T100000',
          'RDATE;TZID=Europe/Prague:20261212T100000',
          'RRULE:FREQ=DAILY',
          'EXDATE;TZID=Europe/Prague:20261211T100000,20261225T100000'
        ],
        'Europe/Prague'
      )
    ).toEqual(['2026-12-11', '2026-12-25']);
  });

  it('parses VALUE=DATE lists and bare YYYYMMDD values without VALUE=DATE', () => {
    expect(parseExdateLines(['EXDATE;VALUE=DATE:20261211,20261218'])).toEqual([
      '2026-12-11',
      '2026-12-18'
    ]);
    expect(parseExdateLines(['EXDATE:20261211,20261218'])).toEqual(['2026-12-11', '2026-12-18']);
  });

  it('projects UTC values into the series zone before taking the date', () => {
    // 2026-12-10T23:30Z is 2026-12-11 00:30 in Prague.
    expect(parseExdateLines(['EXDATE:20261210T233000Z'], 'Europe/Prague')).toEqual(['2026-12-11']);
    // 2026-06-16T23:00Z is 2026-06-17 08:00 in Tokyo.
    expect(parseExdateLines(['EXDATE:20260616T230000Z,20260617T230000Z'], 'Asia/Tokyo')).toEqual([
      '2026-06-17',
      '2026-06-18'
    ]);
  });

  it('projects values from a different TZID into the series zone', () => {
    // 2026-12-11 23:30 New York is 2026-12-12 05:30 in Prague.
    expect(
      parseExdateLines(['EXDATE;TZID=America/New_York:20261211T233000'], 'Europe/Prague')
    ).toEqual(['2026-12-12']);
  });

  it('keeps the own calendar date when no series zone is given (all-day series)', () => {
    expect(parseExdateLines(['EXDATE:20261210T233000Z'])).toEqual(['2026-12-10']);
  });

  it('never re-projects floating date-times (wall-clock in the series zone)', () => {
    expect(parseExdateLines(['EXDATE:20261211T003000'], 'America/Los_Angeles')).toEqual([
      '2026-12-11'
    ]);
  });

  it('normalizes Windows TZIDs and quoted parameters', () => {
    expect(
      parseExdateLines(['EXDATE;TZID=W. Europe Standard Time:20261211T100000'], 'Europe/Berlin')
    ).toEqual(['2026-12-11']);
    expect(
      parseExdateLines(['EXDATE;TZID="Europe/Prague":20261211T100000'], 'Europe/Prague')
    ).toEqual(['2026-12-11']);
  });

  it('is case-insensitive and tolerates whitespace around values', () => {
    expect(
      parseExdateLines(
        ['exdate;tzid=Europe/Prague:20261211T100000, 20261218T100000'],
        'Europe/Prague'
      )
    ).toEqual(['2026-12-11', '2026-12-18']);
  });

  it('skips only the malformed value, keeping its siblings and other lines', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(
      parseExdateLines(
        [
          'EXDATE;TZID=Europe/Prague:20261211T100000,garbage,20261218T100000',
          'EXDATE-no-separator',
          'EXDATE;TZID=Europe/Prague'
        ],
        'Europe/Prague'
      )
    ).toEqual(['2026-12-11', '2026-12-18']);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('returns an empty list when there are no EXDATE lines', () => {
    expect(parseExdateLines(['RRULE:FREQ=DAILY'], 'UTC')).toEqual([]);
    expect(parseExdateLines([])).toEqual([]);
  });

  it('never projects into a lossy fixed-offset series zone (unknown source TZID fallback)', () => {
    // Summer 00:30 Prague (+02:00) would land on the previous day in a fixed UTC+1 zone.
    expect(parseExdateLines(['EXDATE;TZID=Europe/Prague:20260706T003000'], 'UTC+1')).toEqual([
      '2026-07-06'
    ]);
  });

  it('keeps the wall-clock date of values whose TZID cannot be resolved', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(
      parseExdateLines(
        [
          'EXDATE;TZID=Custom/Zone:20261211T233000',
          'EXDATE;TZID="urn:x:Europe/Prague":20261218T233000'
        ],
        'Europe/Prague'
      )
    ).toEqual(['2026-12-11', '2026-12-18']);
    warn.mockRestore();
  });

  it('rejects non DATE/DATE-TIME values such as VALUE=PERIOD instead of coercing them to today', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(
      parseExdateLines(['EXDATE;VALUE=PERIOD:20261211T100000Z/PT1H'], 'Europe/Prague')
    ).toEqual([]);
    warn.mockRestore();
  });
});
