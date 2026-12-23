/**
 * @file i18n.ts
 * @brief Internationalization (i18n) module for Full Calendar plugin.
 *
 * @description
 * Provides lightweight internationalization support for the plugin.
 * Detects the user's Obsidian language setting and loads localized translation
 * resources with graceful fallback to English.
 *
 * @license See LICENSE.md
 */

import { App, requestUrl, normalizePath, getLanguage } from 'obsidian';

// Load English as default and fallback statically
import en from './locales/en.json';

const REMOTE_I18N_ASSET_BASE_URL = 'https://fcr-cdn.plugin-fcr.workers.dev/assets/i18n';

type TranslationTree = Record<string, unknown>;
type InterpolationOptions = Record<string, string | number | null | undefined>;

/**
 * Type-safe translation resources container
 */
const resources: Record<string, { translation: TranslationTree }> = {
  en: { translation: en }
};

function mergeDeep(target: TranslationTree, source: TranslationTree, overwrite: boolean): void {
  for (const [key, value] of Object.entries(source)) {
    const existing = target[key];
    if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      existing &&
      typeof existing === 'object' &&
      !Array.isArray(existing)
    ) {
      mergeDeep(existing as TranslationTree, value as TranslationTree, overwrite);
    } else if (overwrite || !(key in target)) {
      target[key] = value;
    }
  }
}

function lookupNestedValue(tree: TranslationTree | undefined, key: string): string | undefined {
  if (!tree) return undefined;
  const parts = key.split('.');
  let current: unknown = tree;
  for (const part of parts) {
    if (current && typeof current === 'object' && part in (current as TranslationTree)) {
      current = (current as TranslationTree)[part];
    } else {
      return undefined;
    }
  }
  return typeof current === 'string' && current.length > 0 ? current : undefined;
}

function interpolateTemplate(template: string, options?: InterpolationOptions): string {
  if (!options) return template;
  return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_match, varPath: string) => {
    const parts = varPath.split('.');
    let current: unknown = options;
    for (const part of parts) {
      if (current && typeof current === 'object' && part in (current as Record<string, unknown>)) {
        current = (current as Record<string, unknown>)[part];
      } else {
        current = undefined;
        break;
      }
    }
    return typeof current === 'string' || typeof current === 'number' ? String(current) : '';
  });
}

function resolveFromTree(
  tree: TranslationTree | undefined,
  key: string,
  options?: InterpolationOptions
): string | undefined {
  if (!tree) return undefined;
  if (options && typeof options.count === 'number') {
    const pluralSuffix = options.count === 1 ? '_one' : '_other';
    const pluralVal = lookupNestedValue(tree, `${key}${pluralSuffix}`);
    if (pluralVal !== undefined) {
      return interpolateTemplate(pluralVal, options);
    }
  }
  const directVal = lookupNestedValue(tree, key);
  if (directVal !== undefined) {
    return interpolateTemplate(directVal, options);
  }
  return undefined;
}

let keyTable: string[] | null = null;

function collectI18nKeySet(node: TranslationTree, prefix: string, out: Set<string>): void {
  for (const k of Object.keys(node)) {
    const p = prefix ? `${prefix}.${k}` : k;
    const v = node[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      collectI18nKeySet(v as TranslationTree, p, out);
    } else {
      out.add(p);
      if (p.endsWith('_one')) out.add(p.slice(0, -4));
      else if (p.endsWith('_other')) out.add(p.slice(0, -6));
    }
  }
}

export function resolveI18nKey(key: string | number): string {
  if (typeof key === 'string') return key;
  if (!keyTable) {
    const s = new Set<string>();
    collectI18nKeySet(en, '', s);
    keyTable = [...s].sort();
  }
  return keyTable[key] ?? String(key);
}

interface LightweightI18nInstance {
  isInitialized: boolean;
  language: string;
  fallbackLng: string;
  init(config?: {
    lng?: string;
    fallbackLng?: string;
    resources?: Record<string, { translation: TranslationTree }>;
  }): Promise<void>;
  changeLanguage(lng: string): Promise<void>;
  addResourceBundle(
    lng: string,
    ns: string,
    bundle: TranslationTree,
    deep?: boolean,
    overwrite?: boolean
  ): void;
  t(key: string | number, options?: InterpolationOptions): string;
}

export const i18n: LightweightI18nInstance = {
  isInitialized: false,
  language: 'en',
  fallbackLng: 'en',

  init(config): Promise<void> {
    if (config?.resources) {
      for (const [lng, bundleWrap] of Object.entries(config.resources)) {
        if (bundleWrap?.translation) {
          resources[lng] = { translation: bundleWrap.translation };
        }
      }
    }
    if (config?.fallbackLng) {
      this.fallbackLng = config.fallbackLng;
    }
    this.language = config?.lng || 'en';
    this.isInitialized = true;
    return Promise.resolve();
  },

  changeLanguage(lng: string): Promise<void> {
    this.language = lng || 'en';
    return Promise.resolve();
  },

  addResourceBundle(
    lng: string,
    _ns: string,
    bundle: TranslationTree,
    deep = true,
    overwrite = true
  ): void {
    if (!resources[lng] || !deep) {
      resources[lng] = { translation: { ...bundle } };
      return;
    }
    mergeDeep(resources[lng].translation, bundle, overwrite);
  },

  t(key: string | number, options?: InterpolationOptions): string {
    const resolvedKey = resolveI18nKey(key);
    const activeLang = this.language || 'en';
    if (activeLang !== this.fallbackLng) {
      const localized = resolveFromTree(resources[activeLang]?.translation, resolvedKey, options);
      if (localized !== undefined) {
        return localized;
      }
    }
    const fallback = resolveFromTree(
      resources[this.fallbackLng]?.translation,
      resolvedKey,
      options
    );
    if (fallback !== undefined) {
      return fallback;
    }
    return resolvedKey;
  }
};

function applyLocaleResource(language: LanguageCode, parsedData: TranslationTree): void {
  resources[language] = { translation: parsedData };
  if (i18n.isInitialized) {
    i18n.addResourceBundle(language, 'translation', parsedData, true, true);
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
): Promise<TranslationTree> {
  const { localesFolder, localeFile } = getLocaleCachePath(app, pluginId, language);
  const url = `${REMOTE_I18N_ASSET_BASE_URL}/${language}.json`;
  const response = await requestUrl(url);
  const localeDataStr = response.text;
  const parsedData = JSON.parse(localeDataStr) as TranslationTree;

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
  if (i18n.isInitialized && i18n.language !== detectedLanguage) {
    await i18n.changeLanguage(detectedLanguage);
  }
  return true;
}

/**
 * Initialize the i18n system
 * @param app Obsidian App instance
 * @param pluginId The plugin's manifest ID (e.g. plugin.manifest.id)
 */
export async function initializeI18n(app: App, pluginId: string): Promise<void> {
  const detectedLanguage = getObsidianLanguage(app);
  let resolvedLanguage = 'en';

  if (isSupportedLanguage(detectedLanguage) && detectedLanguage !== 'en') {
    try {
      const { localeFile } = getLocaleCachePath(app, pluginId, detectedLanguage);

      let localeDataStr = '';

      // Check if the localized translation is already present in the plugin directory
      if (await app.vault.adapter.exists(localeFile)) {
        localeDataStr = await app.vault.adapter.read(localeFile);
      } else {
        const parsedData = await downloadLocaleData(app, pluginId, detectedLanguage);
        applyLocaleResource(detectedLanguage, parsedData);
        resolvedLanguage = detectedLanguage;
        localeDataStr = '';
      }

      if (localeDataStr) {
        const parsedData = JSON.parse(localeDataStr) as TranslationTree;
        applyLocaleResource(detectedLanguage, parsedData);
        resolvedLanguage = detectedLanguage;
      }
    } catch {
      // Fails gracefully back to 'en' if network is down and cache is empty
    }
  }

  await i18n.init({
    lng: resolvedLanguage,
    fallbackLng: 'en',
    resources
  });
}

function resolveFallbackEn(key: string | number, options?: InterpolationOptions): string {
  const resolvedKey = resolveI18nKey(key);
  return resolveFromTree(en, resolvedKey, options) ?? resolvedKey;
}

/**
 * Type-safe translation function
 * Usage: t('commands.newEvent')
 */
export const t = (
  key: string | number,
  options?: Record<string, string | number | null>
): string => {
  if (!i18n.isInitialized) {
    return resolveFallbackEn(key, options);
  }
  return i18n.t(key, options);
};
