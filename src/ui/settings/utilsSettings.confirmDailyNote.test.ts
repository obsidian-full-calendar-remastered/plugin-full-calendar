import { migrateAndSanitizeSettings } from './utilsSettings';
import { DEFAULT_SETTINGS } from '../../types/settings';

// Mock Obsidian modules that may be imported transitively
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

describe('utilsSettings - confirmBeforeCreatingDailyNote', () => {
  it('defaults to enabled when missing', () => {
    const rawSettings = { ...DEFAULT_SETTINGS } as Partial<typeof DEFAULT_SETTINGS>;
    delete rawSettings.confirmBeforeCreatingDailyNote;

    const { settings } = migrateAndSanitizeSettings(rawSettings);

    expect(settings.confirmBeforeCreatingDailyNote).toBe(true);
  });

  it('preserves an explicit disabled preference', () => {
    const { settings } = migrateAndSanitizeSettings({
      ...DEFAULT_SETTINGS,
      confirmBeforeCreatingDailyNote: false
    });

    expect(settings.confirmBeforeCreatingDailyNote).toBe(false);
  });
});
