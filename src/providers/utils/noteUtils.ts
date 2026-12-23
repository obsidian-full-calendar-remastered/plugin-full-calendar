import { DateTime } from 'luxon';
import { rrulestr } from 'rrule';
import { CachedMetadata, TFile, normalizePath } from 'obsidian';
import { OFCEvent } from '../../types';
import { ObsidianInterface } from '../../ObsidianAdapter';
import { constructTitle } from '../../features/category/categoryParser';
import { extractPrimaryRRuleLine } from '../../core/time/ICalLineScanner';

export interface TitleSettingsLike {
  enableAdvancedCategorization?: boolean;
}

export function sanitizeTitleForFilename(title: string): string {
  return title
    .replace(/[\\/:"*?<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const SUFFIX_PATTERN = '-_-_-';
const UNIQUE_SUFFIX_REGEX = new RegExp(`${SUFFIX_PATTERN}(\\d+)$`);

export function stripUniqueSuffix(basename: string): string {
  return basename ? basename.replace(UNIQUE_SUFFIX_REGEX, '') : '';
}

/**
 * Normalizes a configured linked-notes directory path consistently across
 * settings reads, file creation, and index matching.
 * Preserves `'/'` as vault root; strips leading/trailing slashes otherwise.
 */
export function normalizeLinkedNotesDirectory(dir: string | undefined | null): string {
  const normalized = (dir ?? '').trim().replace(/\\/g, '/');
  if (!normalized) {
    return '';
  }
  if (/^\/+$/.test(normalized)) {
    return '/';
  }
  return normalized.replace(/^\/+/, '').replace(/\/+$/, '');
}

/**
 * Extracts the trailing numeric collision suffix (e.g. `1` from `Test A-_-_-1`),
 * or returns `null` if the basename has no collision suffix.
 */
export function parseUniqueSuffixNumber(basename: string): number | null {
  if (!basename) {
    return null;
  }
  const match = basename.match(UNIQUE_SUFFIX_REGEX);
  return match ? Number.parseInt(match[1], 10) : null;
}

/**
 * Cleanly extracts an event title from a note's basename by stripping
 * standard calendar prefixes (dates, recurrence patterns) and unique suffixes.
 * Used as a fallback when frontmatter does not explicitly specify a title.
 */
export function extractCleanTitleFromBasename(basename: string): string {
  if (!basename) {
    return 'Untitled Event';
  }

  // 1. Strip unique path suffix if present, e.g. "-_-_-1"
  let cleaned = basename.replace(UNIQUE_SUFFIX_REGEX, '').trim();

  // 2. Strip leading ISO date prefix, e.g. "2026-09-05 "
  cleaned = cleaned.replace(/^\d{4}-\d{2}-\d{2}\s+/, '').trim();

  // 3. Strip leading recurrence prefix in parentheses, e.g.
  // "(Every day) ", "(Every 3 days) ", "(Every M,W) ", "(Every month on the 1) ",
  // "(Every year on May 20) ", "(Recurring) ", or "(RRULE:...) "
  cleaned = cleaned.replace(/^\([^)]+\)\s*/, '').trim();

  // 4. If cleaning stripped everything (e.g. file named "2026-09-05.md"),
  // fallback to the base without unique suffix, or 'Untitled Event'
  if (!cleaned) {
    const fallback = basename.replace(UNIQUE_SUFFIX_REGEX, '').trim();
    return fallback || 'Untitled Event';
  }

  return cleaned;
}

export const basenameFromEvent = (event: OFCEvent, settings: TitleSettingsLike): string => {
  const fullTitle = settings.enableAdvancedCategorization
    ? constructTitle(event.category, event.subCategory, event.title)
    : event.title;
  const sanitizedTitle = sanitizeTitleForFilename(fullTitle);
  switch (event.type) {
    case undefined:
    case 'single':
      return `${event.date} ${sanitizedTitle}`;
    case 'recurring': {
      if (event.fcrDaily) {
        const interval = event.repeatInterval || 1;
        return `(Every ${interval > 1 ? `${interval} days` : 'day'}) ${sanitizedTitle}`;
      }
      if (event.daysOfWeek && event.daysOfWeek.length > 0) {
        return `(Every ${event.daysOfWeek.join(',')}) ${sanitizedTitle}`;
      }
      if (event.month && event.dayOfMonth) {
        const monthName = DateTime.fromObject({ month: event.month }).toFormat('MMM');
        return `(Every year on ${monthName} ${event.dayOfMonth}) ${sanitizedTitle}`;
      }
      if (event.dayOfMonth) {
        return `(Every month on the ${event.dayOfMonth}) ${sanitizedTitle}`;
      }
      return `(Recurring) ${sanitizedTitle}`;
    }
    case 'rrule': {
      let ruleLabel = 'Recurring';
      if (event.rrule && event.rrule.trim()) {
        try {
          const ruleText = extractPrimaryRRuleLine(event.rrule);
          const sanitizedRule = ruleText
            ? sanitizeTitleForFilename(rrulestr(ruleText).toText())
            : '';
          if (sanitizedRule) {
            ruleLabel = sanitizedRule;
          }
        } catch {
          ruleLabel = 'Recurring';
        }
      }
      return `(${ruleLabel}) ${sanitizedTitle}`;
    }
  }
};

export const filenameForEvent = (event: OFCEvent, settings: TitleSettingsLike): string =>
  `${basenameFromEvent(event, settings)}.md`;

export function findUniquePath(
  app: ObsidianInterface,
  directory: string,
  baseFilename: string
): string {
  const normalizedDir = normalizeLinkedNotesDirectory(directory);
  const prefix = !normalizedDir || normalizedDir === '/' ? '' : `${normalizedDir}/`;
  let path = normalizePath(`${prefix}${baseFilename}.md`);
  if (!app.getAbstractFileByPath(path)) {
    return path;
  }

  let i = 1;
  while (true) {
    const suffix = `${SUFFIX_PATTERN}${i}`;
    path = normalizePath(`${prefix}${baseFilename}${suffix}.md`);
    if (!app.getAbstractFileByPath(path)) {
      return path;
    }
    i++;
  }
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => window.setTimeout(resolve, ms));
const METADATA_WAIT_TIMEOUT_MS = 1500;

export const waitForFileAtPath = async (
  app: ObsidianInterface,
  path: string,
  attempts = 20,
  delayMs = 25
): Promise<TFile | null> => {
  const normalizedExpected = normalizePath(path);
  for (let i = 0; i < attempts; i++) {
    const file = app.getFileByPath(path);
    if (file && normalizePath(file.path) === normalizedExpected) {
      return file;
    }
    await sleep(delayMs);
  }
  return null;
};

export const waitForMetadataWithTimeout = async (
  app: ObsidianInterface,
  file: TFile,
  timeoutMs = METADATA_WAIT_TIMEOUT_MS
): Promise<CachedMetadata | null> => {
  const existing = app.getMetadata(file);
  if (existing) {
    return existing;
  }

  let timerId: number | null = null;
  try {
    if (typeof app.waitForMetadataWithTimeout === 'function') {
      return await app.waitForMetadataWithTimeout(file, timeoutMs);
    }
    return await Promise.race([
      app.waitForMetadata(file),
      new Promise<null>(resolve => {
        timerId = window.setTimeout(() => resolve(null), timeoutMs);
      })
    ]);
  } catch (error) {
    console.warn(
      `Full Calendar: Failed while waiting for metadata for note file "${file.path}".`,
      error
    );
    return null;
  } finally {
    if (timerId !== null) {
      window.clearTimeout(timerId);
    }
  }
};

import { stringifyYamlLine, PrintableAtom } from '../fullnote/frontmatter';

export function serializeFrontmatter(fields: Record<string, unknown>): string {
  return Object.entries(fields)
    .filter(([_, v]) => v !== undefined && v !== null)
    .map(([k, v]) => stringifyYamlLine(k, v as PrintableAtom))
    .join('\n');
}
