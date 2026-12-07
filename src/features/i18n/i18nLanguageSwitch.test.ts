import { getLanguage } from 'obsidian';
import { applyPluginLanguage, getEffectiveLocaleTag, i18n, initializeI18n, t } from './i18n';

function createMockApp(obsidianLang: string) {
  (getLanguage as jest.Mock).mockReturnValue(obsidianLang);
  return {
    vault: {
      configDir: 'mock-config-dir',
      adapter: {
        exists: jest.fn().mockResolvedValue(false),
        read: jest.fn().mockResolvedValue('{}'),
        write: jest.fn().mockResolvedValue(undefined),
        mkdir: jest.fn().mockResolvedValue(undefined)
      }
    }
  } as unknown as import('obsidian').App;
}

describe('Interface language switching and bundled Russian locale', () => {
  beforeEach(async () => {
    const mockApp = createMockApp('en');
    await initializeI18n(mockApp, 'full-calendar-remastered', 'auto');
  });

  it('switches from English to bundled Russian offline and updates locale tag', async () => {
    const mockApp = createMockApp('en');
    await applyPluginLanguage(mockApp, 'full-calendar-remastered', 'ru');

    expect(i18n.language).toBe('ru');
    expect(getEffectiveLocaleTag()).toBe('ru-RU');
    expect(t('sidebar.agenda.scopeWeek')).toBe('Неделя');
    expect(t('settings.general.interfaceLanguage.label')).toBe('Язык интерфейса');
  });

  it('switches back from Russian Obsidian to explicit English override', async () => {
    const mockApp = createMockApp('ru');
    await initializeI18n(mockApp, 'full-calendar-remastered', 'auto');
    expect(i18n.language).toBe('ru');

    await applyPluginLanguage(mockApp, 'full-calendar-remastered', 'en');
    expect(i18n.language).toBe('en');
    expect(getEffectiveLocaleTag()).toBe('en-US');
    expect(t('sidebar.agenda.scopeWeek')).toBe('Week');
    expect(t('settings.general.interfaceLanguage.label')).toBe('Interface language');
  });

  it('uses bundled Russian fallback when auto-detecting Russian Obsidian without network cache', async () => {
    const mockApp = createMockApp('ru');
    await initializeI18n(mockApp, 'full-calendar-remastered', 'auto');

    expect(i18n.language).toBe('ru');
    expect(t('ui.view.toolbar.month')).toBe('Месяц');
    expect(t('ui.view.toolbar.day')).toBe('День');
  });
});
