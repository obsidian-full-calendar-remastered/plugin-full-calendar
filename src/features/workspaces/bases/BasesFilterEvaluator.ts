/**
 * @file BasesFilterEvaluator.ts
 * @brief Evaluation utility for Obsidian Bases filter expressions.
 * @license See LICENSE.md
 */

import { TFile, MetadataCache } from 'obsidian';
import { isMarkdownFile, isPathInFolder } from '../../../utils/vaultPathUtils';

export interface BaseFilter {
  or?: (BaseFilter | string)[];
  and?: (BaseFilter | string)[];
  not?: BaseFilter | string | (BaseFilter | string)[];
}

export interface BaseFile {
  filters?: BaseFilter | string | (BaseFilter | string)[];
  views?: unknown[];
  properties?: unknown;
}

export interface FilterContext {
  calendarId?: string;
  calendarName?: string;
  category?: string;
  subCategory?: string;
}

/**
 * Extracts all tags from cached metadata frontmatter or inline tags array.
 */
export function getTagsFromCache(cache: {
  tags?: { tag: string }[];
  frontmatter?: Record<string, unknown>;
}): string[] {
  const tags: Set<string> = new Set();

  if (cache.tags) {
    for (const t of cache.tags) {
      if (t.tag) {
        tags.add(t.tag);
      }
    }
  }

  const frontmatter = cache.frontmatter;
  if (frontmatter) {
    const processVal = (val: unknown) => {
      if (typeof val === 'string') {
        val.split(/[\s,]+/).forEach(item => {
          const trimmed = item.trim();
          if (trimmed) {
            tags.add(trimmed.startsWith('#') ? trimmed : `#${trimmed}`);
          }
        });
      } else if (Array.isArray(val)) {
        val.forEach(item => {
          if (typeof item === 'string') {
            tags.add(item.startsWith('#') ? item : `#${item}`);
          }
        });
      }
    };

    if (frontmatter.tags) processVal(frontmatter.tags);
    if (frontmatter.tag) processVal(frontmatter.tag);
  }

  return Array.from(tags);
}

/**
 * Recursively evaluates a Bases filter tree against a given file.
 * @param filter The filter tree node or string statement.
 * @param file The TFile to evaluate against.
 * @param metadataCache Obsidian MetadataCache instance.
 * @param context Optional event context for extended checks.
 */
export function evaluateBaseFilter(
  filter: BaseFilter | string | (BaseFilter | string)[],
  file: TFile,
  metadataCache: MetadataCache,
  context?: FilterContext
): boolean {
  if (Array.isArray(filter)) {
    return filter.every(f => evaluateBaseFilter(f, file, metadataCache, context));
  }

  if (typeof filter === 'string') {
    return evaluateBaseFilterString(filter, file, metadataCache, context);
  }

  if (
    Array.isArray(filter.or) &&
    !filter.or.some(f => evaluateBaseFilter(f, file, metadataCache, context))
  ) {
    return false;
  }
  if (
    Array.isArray(filter.and) &&
    !filter.and.every(f => evaluateBaseFilter(f, file, metadataCache, context))
  ) {
    return false;
  }
  if (filter.not !== undefined) {
    const notList = Array.isArray(filter.not) ? filter.not : [filter.not];
    if (notList.some(f => evaluateBaseFilter(f, file, metadataCache, context))) {
      return false;
    }
  }
  return true; // Default to true for empty filter object
}

/**
 * Evaluates a single string-based filter statement.
 */
export function evaluateBaseFilterString(
  rawStatement: string,
  file: TFile,
  metadataCache: MetadataCache,
  context?: FilterContext
): boolean {
  const trimmed = rawStatement.trim();
  if (!trimmed) {
    return true;
  }
  if (trimmed.startsWith('!') && !trimmed.startsWith('!=')) {
    return !evaluateBaseFilterString(trimmed.slice(1), file, metadataCache, context);
  }
  const statement = trimmed;
  const cache = metadataCache.getFileCache(file);
  const tags = getTagsFromCache(cache || {});

  // 1. Tag checks: file.hasTag("tag") or file.hasTag('tag')
  if (statement.includes('file.hasTag')) {
    const match = statement.match(/file\.hasTag\(\s*["']([^"']+)["']\s*\)/);
    if (match) {
      const rawTag = match[1].replace(/^#/, '');
      return tags.some(t => {
        const norm = t.replace(/^#/, '');
        return norm === rawTag || norm.startsWith(`${rawTag}/`);
      });
    }
  }

  // 2. Folder checks: file.inFolder("folder") or file.inFolder('folder')
  if (statement.includes('file.inFolder')) {
    const match = statement.match(/file\.inFolder\(\s*["']([^"']+)["']\s*\)/);
    if (match) {
      return isPathInFolder(file.path, match[1]);
    }
  }

  // 3. Extension checks: file.ext == "md" or file.ext != "md"
  if (statement.includes('file.ext')) {
    const extMatch = statement.match(/file\.ext\s*(!==?|===?)\s*["']([^"']+)["']/);
    if (extMatch) {
      const op = extMatch[1];
      const expectedExt = extMatch[2];
      const isMatch = expectedExt === 'md' ? isMarkdownFile(file) : file.extension === expectedExt;
      return op.startsWith('!') ? !isMatch : isMatch;
    }
  }

  // 4. Context variables checks (e.g. file.calendarId, file.calendarName, file.category, file.subCategory)
  if (context) {
    if (statement.includes('file.calendarId')) {
      const match = statement.match(/file\.calendarId\s*(!==?|===?)\s*["']([^"']+)["']/);
      if (match) {
        const isMatch = context.calendarId === match[2];
        return match[1].startsWith('!') ? !isMatch : isMatch;
      }
    }
    if (statement.includes('file.calendarName')) {
      const match = statement.match(/file\.calendarName\s*(!==?|===?)\s*["']([^"']+)["']/);
      if (match) {
        const isMatch = context.calendarName === match[2];
        return match[1].startsWith('!') ? !isMatch : isMatch;
      }
    }
    if (statement.includes('file.category')) {
      const match = statement.match(/file\.category\s*(!==?|===?)\s*["']([^"']+)["']/);
      if (match) {
        const isMatch = context.category === match[2];
        return match[1].startsWith('!') ? !isMatch : isMatch;
      }
    }
    if (statement.includes('file.subCategory')) {
      const match = statement.match(/file\.subCategory\s*(!==?|===?)\s*["']([^"']+)["']/);
      if (match) {
        const isMatch = context.subCategory === match[2];
        return match[1].startsWith('!') ? !isMatch : isMatch;
      }
    }
  }

  // 5. Property comparisons (e.g. status == "done", status != "done", isTask == true, priority > 3)
  const frontmatter = (cache?.frontmatter || {}) as Record<string, unknown>;

  const eqMatch = statement.match(
    /^([a-zA-Z0-9_.-]+)\s*(!==?|===?)\s*(?:"([^"]+)"|'([^']+)'|([a-zA-Z0-9_-]+))$/
  );
  if (eqMatch) {
    const propName = eqMatch[1];
    const op = eqMatch[2];
    const isNegated = op.startsWith('!');
    const stringVal = eqMatch[3] ?? eqMatch[4];
    const rawVal = eqMatch[5];

    const expectedVal = stringVal !== undefined ? stringVal : rawVal;
    const actualVal = frontmatter[propName];

    let isMatch = false;
    if (actualVal !== undefined && actualVal !== null) {
      if (expectedVal === 'true') {
        isMatch = actualVal === true;
      } else if (expectedVal === 'false') {
        isMatch = actualVal === false;
      } else if (!isNaN(Number(expectedVal)) && typeof actualVal === 'number') {
        isMatch = actualVal === Number(expectedVal);
      } else if (
        typeof actualVal === 'string' ||
        typeof actualVal === 'number' ||
        typeof actualVal === 'boolean'
      ) {
        isMatch = String(actualVal) === expectedVal;
      }
    }
    return isNegated ? !isMatch : isMatch;
  }

  // Inequality comparisons (e.g. priority > 3, priority <= 5)
  const ineqMatch = statement.match(/^([a-zA-Z0-9_.-]+)\s*(>=|<=|>|<)\s*([0-9.-]+)$/);
  if (ineqMatch) {
    const propName = ineqMatch[1];
    const operator = ineqMatch[2];
    const expectedNum = Number(ineqMatch[3]);
    const rawProp = frontmatter[propName];
    if (
      rawProp === undefined ||
      rawProp === null ||
      rawProp === '' ||
      typeof rawProp === 'boolean'
    ) {
      return false;
    }
    const actualVal = Number(rawProp);

    if (isNaN(actualVal)) {
      return false;
    }

    switch (operator) {
      case '>':
        return actualVal > expectedNum;
      case '<':
        return actualVal < expectedNum;
      case '>=':
        return actualVal >= expectedNum;
      case '<=':
        return actualVal <= expectedNum;
    }
  }

  // Presence check (e.g. status)
  const wordMatch = statement.match(/^([a-zA-Z0-9_.-]+)$/);
  if (wordMatch) {
    const propName = wordMatch[1];
    return frontmatter[propName] !== undefined && frontmatter[propName] !== null;
  }

  return true; // Inclusive fallback for unsupported filter statements
}
