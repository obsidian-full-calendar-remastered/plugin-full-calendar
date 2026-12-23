import { migrateAndSanitizeSettings } from './utilsSettings';
import { DEFAULT_SETTINGS, normalizeDateLinkNoteSource } from '../../types/settings';

jest.mock('obsidian', () => ({
  Notice: class {},
  normalizePath: (p: string) => p
}));

jest.mock('../../utils/showNotice', () => ({
  showNotice: jest.fn()
}));

jest.mock('../../features/i18n/i18n', () => ({
  t: (key: string) => key
}));

describe('dateLinkNoteSource setting', () => {
  it('defaults to auto when missing', () => {
    const rawSettings = { ...DEFAULT_SETTINGS } as Partial<typeof DEFAULT_SETTINGS>;
    delete rawSettings.dateLinkNoteSource;

    expect(migrateAndSanitizeSettings(rawSettings).settings.dateLinkNoteSource).toEqual({
      kind: 'auto'
    });
  });

  it.each([
    [{ kind: 'daily-notes' }, { kind: 'daily-notes' }],
    [
      { kind: 'journal', journalId: 'Work' },
      { kind: 'journal', journalId: 'Work' }
    ]
  ])('preserves an explicit choice %o', (stored, expected) => {
    const { settings } = migrateAndSanitizeSettings({
      ...DEFAULT_SETTINGS,
      dateLinkNoteSource: stored as typeof DEFAULT_SETTINGS.dateLinkNoteSource
    });

    expect(settings.dateLinkNoteSource).toEqual(expected);
  });

  it('does not save a valid choice again because its keys are in another order', () => {
    const { settings, needsSave } = migrateAndSanitizeSettings({
      ...DEFAULT_SETTINGS,
      dateLinkNoteSource: { journalId: 'Work', kind: 'journal' }
    });

    expect(settings.dateLinkNoteSource).toEqual({ kind: 'journal', journalId: 'Work' });
    expect(needsSave).toBe(false);
  });

  it('saves the repaired value when the stored one is invalid', () => {
    const { settings, needsSave } = migrateAndSanitizeSettings({
      ...DEFAULT_SETTINGS,
      dateLinkNoteSource: { kind: 'calendar' } as never
    });

    expect(settings.dateLinkNoteSource).toEqual({ kind: 'auto' });
    expect(needsSave).toBe(true);
  });

  it.each([
    ['an unknown kind', { kind: 'calendar' }],
    ['a journal without a name', { kind: 'journal', journalId: '' }],
    ['a non-object', 'journal'],
    ['null', null]
  ])('falls back to auto for %s', (_name, stored) => {
    expect(normalizeDateLinkNoteSource(stored)).toEqual({ kind: 'auto' });
  });
});
