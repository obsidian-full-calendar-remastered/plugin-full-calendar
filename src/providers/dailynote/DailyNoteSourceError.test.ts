import {
  DailyNoteSourceError,
  describeErrorDetail,
  isDailyNoteSourceCancellation
} from './DailyNoteSourceError';

describe('describeErrorDetail', () => {
  it.each([
    ['an Error', new Error('disk full'), 'disk full'],
    ['a string', 'plain text', 'plain text'],
    ['an error-like object', { code: 'x', message: 'read-only vault' }, 'read-only vault'],
    ['an Error without a message', new TypeError(''), 'TypeError'],
    ['a plain object', { code: 'x' }, '{"code":"x"}'],
    ['undefined', undefined, 'undefined']
  ])('describes %s', (_name, error, expected) => {
    expect(describeErrorDetail(error)).toBe(expected);
  });
});

describe('isDailyNoteSourceCancellation', () => {
  it('is true only for a dismissed Journals dialog', () => {
    expect(
      isDailyNoteSourceCancellation(
        new DailyNoteSourceError('journalCreateCancelled', { journal: 'Work' })
      )
    ).toBe(true);
    expect(
      isDailyNoteSourceCancellation(
        new DailyNoteSourceError('journalCreateFailed', { journal: 'Work', date: '2026-12-09' })
      )
    ).toBe(false);
    expect(isDailyNoteSourceCancellation(new Error('aborted'))).toBe(false);
  });
});
