/**
 * @file titleFilter.ts
 * @brief Pure, memoized title-pattern matching utilities for global and workspace event filtering (#374).
 *
 * Supported pattern syntax (case-insensitive by default):
 * - Plain text (e.g. `Office`): exact case-insensitive match against event title
 * - Wildcard (e.g. `*Working Location*`, `OOO*`): glob `*` matches any sequence of characters
 * - Regex (e.g. `/^Office$/i`): regular expression with safe flag sanitization (`g`/`y`/`d` stripped)
 *
 * @license See LICENSE.md
 */

import { constructTitle } from '../category/categoryParser';
import type { FullCalendarSettings, TitleFilterSettings } from '../../types/settings';

/**
 * Resolves the active workspace's `titleFilter` (if an active workspace is selected and has patterns).
 */
export function getActiveWorkspaceTitleFilter(
  settings?: Pick<FullCalendarSettings, 'activeWorkspace' | 'workspaces'> | null
): TitleFilterSettings | undefined {
  if (!settings?.activeWorkspace || !Array.isArray(settings.workspaces)) {
    return undefined;
  }
  const activeWs = settings.workspaces.find(w => w.id === settings.activeWorkspace);
  return activeWs?.titleFilter?.patterns?.length ? activeWs.titleFilter : undefined;
}

export interface TitleFilterSubject {
  title?: string;
  category?: string;
  subCategory?: string;
}

type TitleMatcher = (candidate: string) => boolean;

const MAX_PATTERN_LENGTH = 200;
const MAX_MATCHER_CACHE_SIZE = 64;
const VALID_JS_REGEX_FLAGS_RE = /^[dgimsuvy]*$/;
const ALLOWED_REGEX_FLAGS = new Set(['i', 'm', 'u', 's', 'v']);
// Rejects nested-quantifier ReDoS patterns on groups like (a+)+, (a*)*, (a{1,50})+
// without false-positives on literal +/* inside character classes like [a-z+*]+.
const REDOS_NESTED_QUANTIFIER_RE =
  /\((?:\\.|[^)\\])*(?:[+*]|\{\d+,?\d*\})(?:\\.|[^)\\])*\)\s*(?:[+*?]|\{\d+,?\d*\})/;

const compiledMatcherCache = new Map<string, TitleMatcher[]>();

/**
 * Parses a multiline settings string into normalized, non-empty title filter patterns.
 */
export function parseTitlePatternLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0);
}

function escapeRegexLiteral(text: string): string {
  return text.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
}

function compileSinglePattern(rawPattern: string): TitleMatcher | null {
  const trimmed = rawPattern.trim();
  if (!trimmed) {
    return null;
  }

  // 1. Regex literal form: /body/flags (only when flags are genuine lowercase JS RegExp flags)
  if (trimmed.startsWith('/') && trimmed.length >= 2) {
    const lastSlash = trimmed.lastIndexOf('/');
    if (lastSlash > 0) {
      const body = trimmed.slice(1, lastSlash);
      const rawFlags = trimmed.slice(lastSlash + 1);
      if (VALID_JS_REGEX_FLAGS_RE.test(rawFlags)) {
        if (body.length === 0 || body.length > MAX_PATTERN_LENGTH) {
          console.warn(
            `Full Calendar: Title filter regex "${trimmed}" is empty or exceeds ${MAX_PATTERN_LENGTH} chars.`
          );
          return null;
        }
        if (REDOS_NESTED_QUANTIFIER_RE.test(body)) {
          console.warn(
            `Full Calendar: Rejected potentially unsafe title filter regex "${trimmed}".`
          );
          return null;
        }
        // Strip stateful/non-boolean flags ('g', 'y', 'd') so consecutive .test() calls never alternate results.
        const flagSet = new Set(rawFlags.split('').filter(f => ALLOWED_REGEX_FLAGS.has(f)));
        // 'u' and 'v' cannot be combined in JS RegExp; prefer 'v' if present.
        if (flagSet.has('v')) {
          flagSet.delete('u');
        }
        const cleanFlags = Array.from(flagSet).join('');
        try {
          const re = new RegExp(body, cleanFlags);
          return (candidate: string) => re.test(candidate);
        } catch (err) {
          console.warn(`Full Calendar: Invalid title filter regex "${trimmed}":`, err);
          return null;
        }
      }
    }
  }

  if (trimmed.length > MAX_PATTERN_LENGTH) {
    console.warn(`Full Calendar: Title filter pattern exceeds ${MAX_PATTERN_LENGTH} chars.`);
    return null;
  }

  // 2. Wildcard glob form (contains '*')
  if (trimmed.includes('*')) {
    const regexBody = trimmed.split(/\*+/).map(escapeRegexLiteral).join('.*');
    const re = new RegExp(`^${regexBody}$`, 'is');
    return (candidate: string) => re.test(candidate);
  }

  // 3. Plain text: exact case-insensitive match
  const needle = trimmed.toLowerCase();
  return (candidate: string) => candidate.trim().toLowerCase() === needle;
}

/**
 * Compiles an array of title patterns into cached predicate functions.
 */
export function compileTitleMatchers(patterns?: readonly string[] | null): TitleMatcher[] {
  if (!patterns || patterns.length === 0) {
    return [];
  }

  const normalized = patterns.map(p => (typeof p === 'string' ? p.trim() : '')).filter(Boolean);
  if (normalized.length === 0) {
    return [];
  }

  const cacheKey = normalized.join('\n');
  const cached = compiledMatcherCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const matchers = normalized
    .map(compileSinglePattern)
    .filter((m): m is TitleMatcher => m !== null);

  if (compiledMatcherCache.size >= MAX_MATCHER_CACHE_SIZE) {
    const oldestKey = compiledMatcherCache.keys().next().value;
    if (oldestKey !== undefined) {
      compiledMatcherCache.delete(oldestKey);
    }
  }
  compiledMatcherCache.set(cacheKey, matchers);
  return matchers;
}

/**
 * Returns candidate title strings for an event (leaf title, raw title, and reconstructed categorized title).
 * Handles EventEnhancer's `${subCategory} - ${leafTitle}` convention cleanly.
 */
export function getEventTitleCandidates(event: TitleFilterSubject): string[] {
  const rawTitle = event.title || '';
  if (!event.category && !event.subCategory) {
    return [rawTitle];
  }
  const subPrefix = event.subCategory ? `${event.subCategory} - ` : '';
  const leafTitle =
    subPrefix && rawTitle.startsWith(subPrefix) ? rawTitle.slice(subPrefix.length) : rawTitle;
  const fullTitle = constructTitle(event.category, event.subCategory, leafTitle);
  const candidates = [leafTitle];
  if (rawTitle !== leafTitle) {
    candidates.push(rawTitle);
  }
  if (fullTitle !== leafTitle && fullTitle !== rawTitle) {
    candidates.push(fullTitle);
  }
  return candidates;
}

function matchesCompiled(event: TitleFilterSubject, matchers: readonly TitleMatcher[]): boolean {
  if (matchers.length === 0) {
    return false;
  }
  const candidates = getEventTitleCandidates(event);
  return candidates.some(candidate => matchers.some(matcher => matcher(candidate)));
}

/**
 * Builds a precompiled predicate for a batch/render pass.
 * Returns `null` when no active title filters exist so unconfigured callers pay zero per-event overhead.
 */
export function createTitleFilterPredicate(
  globalHiddenPatterns?: readonly string[] | null,
  workspaceTitleFilter?: TitleFilterSettings | null
): ((event: TitleFilterSubject) => boolean) | null {
  const globalMatchers = compileTitleMatchers(globalHiddenPatterns);
  const wsMatchers = workspaceTitleFilter?.patterns?.length
    ? compileTitleMatchers(workspaceTitleFilter.patterns)
    : [];

  if (globalMatchers.length === 0 && wsMatchers.length === 0) {
    return null;
  }

  const wsMode = workspaceTitleFilter?.mode ?? 'hide';
  return (event: TitleFilterSubject): boolean => {
    if (globalMatchers.length > 0 && matchesCompiled(event, globalMatchers)) {
      return false;
    }
    if (wsMatchers.length > 0) {
      const hasMatch = matchesCompiled(event, wsMatchers);
      return wsMode === 'show-only' ? hasMatch : !hasMatch;
    }
    return true;
  };
}

/**
 * Returns true when an event's title (or categorized full title) matches any pattern.
 */
export function matchesAnyTitlePattern(
  event: TitleFilterSubject,
  patterns?: readonly string[] | null
): boolean {
  return matchesCompiled(event, compileTitleMatchers(patterns));
}

/**
 * Evaluates both global hidden title patterns and workspace title filter rules.
 */
export function shouldIncludeEventByTitle(
  event: TitleFilterSubject,
  globalHiddenPatterns?: readonly string[] | null,
  workspaceTitleFilter?: TitleFilterSettings | null
): boolean {
  const predicate = createTitleFilterPredicate(globalHiddenPatterns, workspaceTitleFilter);
  return predicate ? predicate(event) : true;
}
