/**
 * @file calendarLocale.ts
 * @brief Single source of truth for FullCalendar locale resolution, English regional date
 *   formatting, and 12h/24h time format option consistency.
 *
 * @license See LICENSE.md
 */

import type { LocaleSingularArg } from '@fullcalendar/core';
import { getLanguage } from 'obsidian';
import { i18n } from '../../features/i18n/i18n';
import type { EnglishDateFormatMode } from '../../types/settings';

export type { EnglishDateFormatMode };

const VALID_ENGLISH_DATE_FORMAT_MODES = new Set<EnglishDateFormatMode>(['auto', 'en-US', 'en-GB']);
const ENGLISH_REGION_TAG_RE = /^en-[a-z0-9-]+$/i;

const NON_ENGLISH_FC_LOCALE_MAP: Record<string, string> = {
  de: 'de',
  fr: 'fr',
  it: 'it',
  es: 'es',
  zh: 'zh-cn',
  'pt-BR': 'pt-br',
  ru: 'ru'
};

export interface ResolveCalendarLocaleOptions {
  pluginLang?: string;
  obsidianLang?: string;
  navigatorLang?: string;
  englishDateFormat?: EnglishDateFormatMode;
}

export interface LoadedCalendarLocale {
  fcLocale: LocaleSingularArg | null;
  intlLocale: string;
}

/**
 * Normalizes an arbitrary value to a valid {@link EnglishDateFormatMode}, defaulting to `'auto'`.
 */
export function normalizeEnglishDateFormat(value: unknown): EnglishDateFormatMode {
  if (typeof value !== 'string') {
    return 'auto';
  }
  const trimmed = value.trim();
  if (VALID_ENGLISH_DATE_FORMAT_MODES.has(trimmed as EnglishDateFormatMode)) {
    return trimmed as EnglishDateFormatMode;
  }
  const lower = trimmed.toLowerCase();
  if (lower === 'en-us') return 'en-US';
  if (lower === 'en-gb') return 'en-GB';
  return 'auto';
}

/**
 * Safely reads Obsidian's UI language via `getLanguage()`, tolerating test environments
 * that mock `'obsidian'` without exporting `getLanguage`.
 */
export function getSafeObsidianLanguage(): string | undefined {
  try {
    if (typeof getLanguage === 'function') {
      const lang = getLanguage();
      return typeof lang === 'string' && lang.trim().length > 0 ? lang.trim() : undefined;
    }
  } catch {
    // Ignore when unavailable in tests or restricted environments.
  }
  return undefined;
}

function canonicalizeEnglishRegionTag(tag: string | undefined): string | null {
  if (!tag || !ENGLISH_REGION_TAG_RE.test(tag.trim())) {
    return null;
  }
  const trimmed = tag.trim();
  try {
    const [canonical] = Intl.getCanonicalLocales(trimmed);
    if (canonical && ENGLISH_REGION_TAG_RE.test(canonical)) {
      return canonical.toLowerCase();
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Resolves the canonical lowercased BCP-47 locale tag for FullCalendar and `Intl.DateTimeFormat`.
 *
 * - Non-English plugin UI languages map to their corresponding FullCalendar locale code.
 * - English UI honors `englishDateFormat`: `'en-US'` -> `'en'`, `'en-GB'` -> `'en-gb'`,
 *   `'auto'` -> checks Obsidian language then `navigator.language` for an `en-*` region tag
 *   (never leaking a non-English OS locale such as `de-DE` into an English UI), else `'en'`.
 */
export function resolveCalendarLocaleTag(options: ResolveCalendarLocaleOptions = {}): string {
  const pluginLang = options.pluginLang ?? i18n.language ?? 'en';
  if (pluginLang !== 'en') {
    return NON_ENGLISH_FC_LOCALE_MAP[pluginLang] ?? 'en';
  }

  const mode = normalizeEnglishDateFormat(options.englishDateFormat);
  if (mode === 'en-US') {
    return 'en';
  }
  if (mode === 'en-GB') {
    return 'en-gb';
  }

  const obsidianLang =
    options.obsidianLang !== undefined ? options.obsidianLang : getSafeObsidianLanguage();
  const obsidianRegion = canonicalizeEnglishRegionTag(obsidianLang);
  if (obsidianRegion) {
    return obsidianRegion;
  }

  const navigatorLang =
    options.navigatorLang !== undefined
      ? options.navigatorLang
      : typeof navigator !== 'undefined'
        ? navigator.language
        : undefined;
  const navigatorRegion = canonicalizeEnglishRegionTag(navigatorLang);
  if (navigatorRegion) {
    return navigatorRegion;
  }

  return 'en';
}

/**
 * Synchronously resolves the locale for live settings updates when the active plugin UI
 * language is English. Returns a BCP-47 string with zero dynamic imports.
 */
export function resolveLiveEnglishLocale(englishDateFormat?: EnglishDateFormatMode): {
  fcLocale: string;
  intlLocale: string;
} {
  const tag = resolveCalendarLocaleTag({ pluginLang: 'en', englishDateFormat });
  return { fcLocale: tag, intlLocale: tag };
}

/**
 * Loads the FullCalendar locale object (for non-English plugin UIs via dynamic import)
 * or returns the BCP-47 English tag directly (for English UIs, avoiding extra bundles).
 */
export async function loadFullCalendarLocale(
  options: ResolveCalendarLocaleOptions = {}
): Promise<LoadedCalendarLocale> {
  const pluginLang = options.pluginLang ?? i18n.language ?? 'en';
  const intlLocale = resolveCalendarLocaleTag({ ...options, pluginLang });

  switch (pluginLang) {
    case 'de':
      return { fcLocale: (await import('@fullcalendar/core/locales/de.js')).default, intlLocale };
    case 'fr':
      return { fcLocale: (await import('@fullcalendar/core/locales/fr.js')).default, intlLocale };
    case 'it':
      return { fcLocale: (await import('@fullcalendar/core/locales/it.js')).default, intlLocale };
    case 'es':
      return { fcLocale: (await import('@fullcalendar/core/locales/es.js')).default, intlLocale };
    case 'zh':
      return {
        fcLocale: (await import('@fullcalendar/core/locales/zh-cn.js')).default,
        intlLocale
      };
    case 'pt-BR':
      return {
        fcLocale: (await import('@fullcalendar/core/locales/pt-br.js')).default,
        intlLocale
      };
    case 'ru':
      return { fcLocale: (await import('@fullcalendar/core/locales/ru.js')).default, intlLocale };
    default:
      return { fcLocale: intlLocale, intlLocale };
  }
}

/**
 * Builds consistent `eventTimeFormat` and `slotLabelFormat` options with explicit `hour12`
 * so regional locales like `en-GB` never flip between 24-hour and 12-hour clocks across
 * initial mount and live settings updates.
 */
export function buildTimeFormatOptions(timeFormat24h?: boolean): {
  eventTimeFormat: { hour: 'numeric'; minute: '2-digit'; hour12: boolean };
  slotLabelFormat: {
    hour: 'numeric';
    minute: '2-digit';
    hour12: boolean;
    omitZeroMinute?: boolean;
    meridiem?: 'short';
  };
} {
  const is24h = Boolean(timeFormat24h);
  return {
    eventTimeFormat: {
      hour: 'numeric',
      minute: '2-digit',
      hour12: !is24h
    },
    slotLabelFormat: is24h
      ? {
          hour: 'numeric',
          minute: '2-digit',
          hour12: false
        }
      : {
          hour: 'numeric',
          minute: '2-digit',
          hour12: true,
          omitZeroMinute: true,
          meridiem: 'short'
        }
  };
}

/**
 * Determines whether the given BCP-47 locale formats numeric dates day-before-month (e.g. `en-gb`).
 */
export function isDayBeforeMonthLocale(intlLocale: string): boolean {
  try {
    const parts = new Intl.DateTimeFormat(intlLocale || 'en', {
      month: 'numeric',
      day: 'numeric',
      timeZone: 'UTC'
    }).formatToParts(new Date(Date.UTC(2026, 11, 25)));
    const dayIndex = parts.findIndex(part => part.type === 'day');
    const monthIndex = parts.findIndex(part => part.type === 'month');
    if (dayIndex !== -1 && monthIndex !== -1) {
      return dayIndex < monthIndex;
    }
  } catch {
    // Fallback to month-before-day on invalid locale tag.
  }
  return false;
}
