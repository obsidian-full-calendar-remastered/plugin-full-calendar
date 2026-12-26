import {
  buildTimeFormatOptions,
  isDayBeforeMonthLocale,
  loadFullCalendarLocale,
  normalizeEnglishDateFormat,
  resolveCalendarLocaleTag,
  resolveLiveEnglishLocale
} from './calendarLocale';

describe('calendarLocale', () => {
  describe('normalizeEnglishDateFormat', () => {
    it('normalizes valid values case-insensitively and defaults invalid inputs to auto', () => {
      expect(normalizeEnglishDateFormat('auto')).toBe('auto');
      expect(normalizeEnglishDateFormat('en-US')).toBe('en-US');
      expect(normalizeEnglishDateFormat(' en-us ')).toBe('en-US');
      expect(normalizeEnglishDateFormat('en-GB')).toBe('en-GB');
      expect(normalizeEnglishDateFormat('EN-GB')).toBe('en-GB');
      expect(normalizeEnglishDateFormat('fr-FR')).toBe('auto');
      expect(normalizeEnglishDateFormat(undefined)).toBe('auto');
      expect(normalizeEnglishDateFormat(123)).toBe('auto');
    });
  });

  describe('resolveCalendarLocaleTag', () => {
    it('maps non-English plugin languages to FullCalendar locale tags', () => {
      expect(resolveCalendarLocaleTag({ pluginLang: 'de' })).toBe('de');
      expect(resolveCalendarLocaleTag({ pluginLang: 'zh' })).toBe('zh-cn');
      expect(resolveCalendarLocaleTag({ pluginLang: 'pt-BR' })).toBe('pt-br');
      expect(resolveCalendarLocaleTag({ pluginLang: 'ru' })).toBe('ru');
    });

    it('honors explicit en-US and en-GB overrides for English UI', () => {
      expect(
        resolveCalendarLocaleTag({
          pluginLang: 'en',
          obsidianLang: 'en-GB',
          englishDateFormat: 'en-US'
        })
      ).toBe('en');
      expect(
        resolveCalendarLocaleTag({
          pluginLang: 'en',
          obsidianLang: 'en-US',
          englishDateFormat: 'en-GB'
        })
      ).toBe('en-gb');
    });

    it('prefers Obsidian en-* region over navigator.language in auto mode', () => {
      expect(
        resolveCalendarLocaleTag({
          pluginLang: 'en',
          obsidianLang: 'en-GB',
          navigatorLang: 'en-US',
          englishDateFormat: 'auto'
        })
      ).toBe('en-gb');
    });

    it('falls back to navigator.language en-* region when Obsidian reports plain en', () => {
      expect(
        resolveCalendarLocaleTag({
          pluginLang: 'en',
          obsidianLang: 'en',
          navigatorLang: 'en-AU',
          englishDateFormat: 'auto'
        })
      ).toBe('en-au');
    });

    it('never leaks non-English OS locales into an English Obsidian UI', () => {
      expect(
        resolveCalendarLocaleTag({
          pluginLang: 'en',
          obsidianLang: 'en',
          navigatorLang: 'de-DE',
          englishDateFormat: 'auto'
        })
      ).toBe('en');
    });

    it('handles invalid locale tags gracefully', () => {
      expect(
        resolveCalendarLocaleTag({
          pluginLang: 'en',
          obsidianLang: 'en-!!!',
          navigatorLang: 'not_a_tag',
          englishDateFormat: 'auto'
        })
      ).toBe('en');
    });
  });

  describe('loadFullCalendarLocale & resolveLiveEnglishLocale', () => {
    it('returns BCP-47 string directly for English without dynamic imports', async () => {
      const loaded = await loadFullCalendarLocale({
        pluginLang: 'en',
        obsidianLang: 'en-GB',
        englishDateFormat: 'auto'
      });
      expect(loaded).toEqual({ fcLocale: 'en-gb', intlLocale: 'en-gb' });
    });

    it('resolves live English locale synchronously', () => {
      expect(resolveLiveEnglishLocale('en-GB')).toEqual({
        fcLocale: 'en-gb',
        intlLocale: 'en-gb'
      });
      expect(resolveLiveEnglishLocale('en-US')).toEqual({
        fcLocale: 'en',
        intlLocale: 'en'
      });
    });
  });

  describe('buildTimeFormatOptions', () => {
    it('always sets explicit hour12 for both 12h and 24h modes', () => {
      const h12 = buildTimeFormatOptions(false);
      expect(h12.eventTimeFormat.hour12).toBe(true);
      expect(h12.slotLabelFormat.hour12).toBe(true);
      expect(h12.slotLabelFormat.omitZeroMinute).toBe(true);

      const h24 = buildTimeFormatOptions(true);
      expect(h24.eventTimeFormat.hour12).toBe(false);
      expect(h24.slotLabelFormat.hour12).toBe(false);
    });
  });

  describe('isDayBeforeMonthLocale', () => {
    it('distinguishes en-gb (day-first) from en-us (month-first)', () => {
      expect(isDayBeforeMonthLocale('en-gb')).toBe(true);
      expect(isDayBeforeMonthLocale('en-us')).toBe(false);
      expect(isDayBeforeMonthLocale('en')).toBe(false);
    });
  });
});
