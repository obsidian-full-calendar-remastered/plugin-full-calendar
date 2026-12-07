/**
 * @file i18n.ts
 * @brief Internationalization (i18n) module for Full Calendar plugin.
 *
 * @description
 * This module provides internationalization support using i18next.
 * It detects the user's Obsidian language setting and loads the appropriate
 * translation resources. If a translation is missing, it gracefully falls back to English.
 *
 * @license See LICENSE.md
 */

import i18next from 'i18next';
import { App, requestUrl, normalizePath, getLanguage } from 'obsidian';

// Load English as default and fallback statically; bundle Russian so offline/CDN issues never leave mixed locales
import en from './locales/en.json';
import ru from './locales/ru.json';

const REMOTE_I18N_ASSET_BASE_URL = 'https://fcr-cdn.plugin-fcr.workers.dev/assets/i18n';

/**
 * Type-safe translation resources container
 */
const resources: Record<string, { translation: Record<string, unknown> }> = {
  en: { translation: en },
  ru: { translation: ru }
};

function applyLocaleResource(language: LanguageCode, parsedData: Record<string, unknown>): void {
  resources[language] = { translation: parsedData };
  if (i18next.isInitialized) {
    i18next.addResourceBundle(language, 'translation', parsedData, true, true);
  }
}

/**
 * Available language codes
 */
const SUPPORTED_LANGUAGES = ['en', 'de', 'fr', 'it', 'es', 'zh', 'pt-BR', 'ru'] as const;
export type LanguageCode = (typeof SUPPORTED_LANGUAGES)[number];

/**
 * Get the current Obsidian language setting
 * @param app Obsidian App instance
 * @returns The current language code
 */
function getObsidianLanguage(_app: App): string {
  // Obsidian stores the UI language in global localStorage under 'language'.
  // NOTE: app.loadLocalStorage() is plugin-scoped and prefixes keys with the plugin ID,
  // so it would look for 'full-calendar-remastered-language' which is NOT what we want.
  try {
    const language = getLanguage();
    return typeof language === 'string' && language.length > 0 ? language : 'en';
  } catch {
    return 'en';
  }
}

function isSupportedLanguage(value: string): value is LanguageCode {
  return SUPPORTED_LANGUAGES.includes(value as LanguageCode);
}

function getLocaleCachePath(app: App, pluginId: string, language: LanguageCode) {
  const localesFolder = normalizePath(`${app.vault.configDir}/plugins/${pluginId}/locales`);
  const localeFile = normalizePath(`${localesFolder}/${language}.json`);
  return { localesFolder, localeFile };
}

async function downloadLocaleData(
  app: App,
  pluginId: string,
  language: LanguageCode
): Promise<Record<string, unknown>> {
  const { localesFolder, localeFile } = getLocaleCachePath(app, pluginId, language);
  const url = `${REMOTE_I18N_ASSET_BASE_URL}/${language}.json`;
  const response = await requestUrl(url);
  const localeDataStr = response.text;
  const parsedData = JSON.parse(localeDataStr) as Record<string, unknown>;

  if (!(await app.vault.adapter.exists(localesFolder))) {
    await app.vault.adapter.mkdir(localesFolder);
  }
  await app.vault.adapter.write(localeFile, localeDataStr);
  return parsedData;
}

export async function refreshCurrentI18nLocaleForVersionUpdate(
  app: App,
  pluginId: string
): Promise<boolean> {
  const detectedLanguage = getObsidianLanguage(app);
  if (!isSupportedLanguage(detectedLanguage) || detectedLanguage === 'en') {
    return false;
  }

  const parsedData = await downloadLocaleData(app, pluginId, detectedLanguage);
  applyLocaleResource(detectedLanguage, parsedData);
  if (i18next.isInitialized && i18next.language !== detectedLanguage) {
    await i18next.changeLanguage(detectedLanguage);
  }
  return true;
}

function deepMergeRecords(
  base: Record<string, unknown>,
  override: Record<string, unknown>
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    const baseVal = result[key];
    if (
      typeof value === 'object' &&
      value !== null &&
      !Array.isArray(value) &&
      typeof baseVal === 'object' &&
      baseVal !== null &&
      !Array.isArray(baseVal)
    ) {
      result[key] = deepMergeRecords(
        baseVal as Record<string, unknown>,
        value as Record<string, unknown>
      );
    } else {
      result[key] = value;
    }
  }
  return result;
}

function resolveTargetLanguage(app: App, languageOverride?: string): string {
  if (languageOverride && languageOverride !== 'auto') {
    return languageOverride;
  }
  return getObsidianLanguage(app);
}

async function resolveLanguageResource(
  app: App,
  pluginId: string,
  languageOverride?: string
): Promise<string> {
  const detectedLanguage = resolveTargetLanguage(app, languageOverride);
  let resolvedLanguage = 'en';

  if (isSupportedLanguage(detectedLanguage) && detectedLanguage !== 'en') {
    const hasBundledResource = Object.prototype.hasOwnProperty.call(resources, detectedLanguage);
    try {
      const { localeFile } = getLocaleCachePath(app, pluginId, detectedLanguage);
      let localeDataStr = '';

      if (await app.vault.adapter.exists(localeFile)) {
        localeDataStr = await app.vault.adapter.read(localeFile);
      } else if (hasBundledResource) {
        resolvedLanguage = detectedLanguage;
      } else {
        const parsedData = await downloadLocaleData(app, pluginId, detectedLanguage);
        applyLocaleResource(detectedLanguage, parsedData);
        resolvedLanguage = detectedLanguage;
        localeDataStr = '';
      }

      if (localeDataStr) {
        const parsedData = JSON.parse(localeDataStr) as Record<string, unknown>;
        const bundledBase = hasBundledResource ? resources[detectedLanguage].translation : {};
        applyLocaleResource(detectedLanguage, deepMergeRecords(bundledBase, parsedData));
        resolvedLanguage = detectedLanguage;
      }
    } catch {
      if (hasBundledResource) {
        resolvedLanguage = detectedLanguage;
      }
      // Otherwise fails gracefully back to 'en' if network is down and cache is empty
    }
  }

  return resolvedLanguage;
}

/**
 * Initialize the i18n system
 * @param app Obsidian App instance
 * @param pluginId The plugin's manifest ID (e.g. plugin.manifest.id)
 * @param languageOverride Optional explicit language code or 'auto'
 */
export async function initializeI18n(
  app: App,
  pluginId: string,
  languageOverride = 'auto'
): Promise<void> {
  const resolvedLanguage = await resolveLanguageResource(app, pluginId, languageOverride);

  await i18next.init({
    lng: resolvedLanguage,
    fallbackLng: 'en',
    resources,
    interpolation: {
      escapeValue: false // React already escapes values
    },
    // Return key if translation is missing
    returnNull: false,
    returnEmptyString: false
  });
}

/**
 * Switch the active plugin language at runtime without restarting Obsidian.
 */
export async function applyPluginLanguage(
  app: App,
  pluginId: string,
  languageOverride = 'auto'
): Promise<string> {
  const resolvedLanguage = await resolveLanguageResource(app, pluginId, languageOverride);
  if (!i18next.isInitialized) {
    await initializeI18n(app, pluginId, languageOverride);
    return i18next.language || resolvedLanguage;
  }
  await i18next.changeLanguage(resolvedLanguage);
  return i18next.language || resolvedLanguage;
}

const LOCALE_TAG_MAP: Record<string, string> = {
  en: 'en-US',
  ru: 'ru-RU',
  de: 'de-DE',
  fr: 'fr-FR',
  it: 'it-IT',
  es: 'es-ES',
  zh: 'zh-CN',
  'pt-BR': 'pt-BR'
};

/**
 * Returns a BCP-47 locale tag aligned with the active plugin language so
 * date/time formatting never leaks a mismatched OS locale.
 */
export function getEffectiveLocaleTag(): string {
  const lang = i18next.language || 'en';
  return LOCALE_TAG_MAP[lang] || 'en-US';
}

/**
 * Get the i18next instance for translations
 * Use this in your components: i18n.t('key')
 */
export const i18n = i18next;

function resolveFallbackEn(key: string, options?: Record<string, string | number | null>): string {
  const parts = key.split('.');
  let current: unknown = en;
  for (const part of parts) {
    if (
      current &&
      typeof current === 'object' &&
      Object.prototype.hasOwnProperty.call(current, part)
    ) {
      current = (current as Record<string, unknown>)[part];
    } else {
      return key;
    }
  }
  if (typeof current !== 'string') {
    return key;
  }
  if (!options) {
    return current;
  }
  return current.replace(/\{\{(\w+)\}\}/g, (_match, varName: string) => {
    const val = options[varName];
    return val === null || val === undefined ? '' : String(val);
  });
}

/**
 * Type-safe translation function
 * Usage: t('commands.newEvent')
 */
export const t = (key: string, options?: Record<string, string | number | null>): string => {
  if (!i18next.isInitialized) {
    return resolveFallbackEn(key, options);
  }
  const translated = i18next.t(key, options);
  return typeof translated === 'string' ? translated : resolveFallbackEn(key, options);
};
