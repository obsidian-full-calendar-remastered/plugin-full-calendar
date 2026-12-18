/**
 * @file settingsSearch.ts
 * @brief Fuzzy, typo-tolerant, priority-weighted search engine for plugin settings.
 *
 * @description
 * Scores and ranks settings entries across title, section context, indexed keywords,
 * and clean description text (excluding documentation link boilerplate) while filtering
 * out unrelated content and providing matched substrings/words for highlighting.
 *
 * @license See LICENSE.md
 */

export interface SearchableSettingFields {
  readonly title: string;
  readonly description: string;
  readonly keywords: string;
  readonly categoryLabel: string;
  readonly sectionHeading: string;
}

export interface SettingSearchScore {
  readonly matched: boolean;
  readonly score: number;
  readonly highlightTerms: string[];
}

const WORD_SPLIT_REGEX = /[^\p{L}\p{N}]+/u;

function normalizeText(value: string): string {
  return value.toLowerCase().trim().replace(/\s+/g, ' ');
}

function splitWords(normalizedText: string): string[] {
  if (!normalizedText) {
    return [];
  }
  return normalizedText.split(WORD_SPLIT_REGEX).filter(Boolean);
}

/**
 * Computes Damerau-Levenshtein optimal string alignment distance (insert, delete,
 * substitute, and adjacent character transposition such as "waether" -> "weather")
 * with early cutoff `maxDist`.
 */
export function boundedDamerauLevenshtein(a: string, b: string, maxDist: number): number {
  const lenA = a.length;
  const lenB = b.length;
  if (Math.abs(lenA - lenB) > maxDist) {
    return maxDist + 1;
  }
  if (a === b) {
    return 0;
  }

  let prevPrevRow = new Array<number>(lenB + 1).fill(0);
  let prevRow = new Array<number>(lenB + 1);
  let currRow = new Array<number>(lenB + 1);

  for (let j = 0; j <= lenB; j++) {
    prevRow[j] = j;
  }

  for (let i = 1; i <= lenA; i++) {
    currRow[0] = i;
    let rowMin = currRow[0];

    for (let j = 1; j <= lenB; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(
        prevRow[j] + 1, // deletion
        currRow[j - 1] + 1, // insertion
        prevRow[j - 1] + cost // substitution
      );

      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, prevPrevRow[j - 2] + 1); // adjacent transposition
      }

      currRow[j] = val;
      if (val < rowMin) {
        rowMin = val;
      }
    }

    if (rowMin > maxDist) {
      return maxDist + 1;
    }

    const tmp = prevPrevRow;
    prevPrevRow = prevRow;
    prevRow = currRow;
    currRow = tmp;
  }

  return prevRow[lenB];
}

/**
 * Checks whether `token` matches `word` as a compact ordered single-word abbreviation
 * (e.g., "wknd" -> "weekend", "tmzn" -> "timezone", "ctgr" -> "category").
 * Requires matching initial character and compact character span to prevent random noise.
 */
function scoreCompactWordSubsequence(token: string, word: string): number {
  if (token.length < 3 || word.length <= token.length || token[0] !== word[0]) {
    return 0;
  }

  let tIdx = 0;
  let lastMatchIdx = 0;
  let consecutiveCount = 0;

  for (let wIdx = 0; wIdx < word.length && tIdx < token.length; wIdx++) {
    if (word[wIdx] === token[tIdx]) {
      if (wIdx > 0 && tIdx > 0 && word[wIdx - 1] === token[tIdx - 1]) {
        consecutiveCount += 1;
      }
      lastMatchIdx = wIdx;
      tIdx += 1;
    }
  }

  if (tIdx < token.length) {
    return 0;
  }

  const spanLength = lastMatchIdx + 1;
  const density = token.length / spanLength;
  if (density < 0.42) {
    return 0;
  }

  return 165 + Math.round(density * 45) + consecutiveCount * 8;
}

/**
 * Checks whether `token` matches multi-word initials (e.g., "eln" -> "Event linked notes").
 */
function matchesWordInitials(token: string, words: readonly string[]): boolean {
  if (token.length < 2 || words.length < token.length) {
    return false;
  }
  const initials = words.map(w => w[0]).join('');
  return initials.includes(token);
}

interface TokenFieldScore {
  readonly score: number;
  readonly highlightTerm: string | null;
}

function scoreTokenInField(
  token: string,
  normalizedField: string,
  words: readonly string[]
): TokenFieldScore {
  if (!normalizedField || words.length === 0) {
    return { score: 0, highlightTerm: null };
  }

  // Tier 1: Exact full-field match
  if (normalizedField === token) {
    return { score: 1000, highlightTerm: token };
  }

  let bestScore = 0;
  let bestHighlight: string | null = null;

  for (let idx = 0; idx < words.length; idx++) {
    const word = words[idx];
    const firstWordBonus = idx === 0 ? 75 : 0;

    // Tier 1b: Exact word match
    if (word === token) {
      const score = 620 + firstWordBonus;
      if (score > bestScore) {
        bestScore = score;
        bestHighlight = token;
      }
      continue;
    }

    // Tier 2: Word-prefix match
    if (word.startsWith(token)) {
      const coverage = Math.round(80 * (token.length / word.length));
      const score = 460 + coverage + firstWordBonus;
      if (score > bestScore) {
        bestScore = score;
        bestHighlight = token;
      }
      continue;
    }

    // Tier 3: In-word contiguous substring match (require >= 2 chars to avoid 1-char noise)
    if (token.length >= 2 && word.includes(token)) {
      const coverage = Math.round(60 * (token.length / word.length));
      const score = 300 + coverage;
      if (score > bestScore) {
        bestScore = score;
        bestHighlight = token;
      }
      continue;
    }

    // Tier 4a: Typo-tolerant Damerau-Levenshtein match against word or word prefix
    if (token.length >= 4 && word.length >= 3) {
      const maxDist = token.length >= 6 ? 2 : 1;
      // Require shared first or second character for short tokens to avoid unrelated short-word collisions
      const plausibleAnchor = token[0] === word[0] || (token.length >= 5 && token[1] === word[0]);
      if (plausibleAnchor) {
        const compareTarget =
          word.length > token.length + 1 ? word.slice(0, token.length + 1) : word;
        const dist = boundedDamerauLevenshtein(token, compareTarget, maxDist);
        if (dist <= maxDist) {
          const similarity = 1 - dist / Math.max(token.length, compareTarget.length);
          if (similarity >= 0.7) {
            const score = (dist === 1 ? 225 : 155) + (idx === 0 ? 25 : 0);
            if (score > bestScore) {
              bestScore = score;
              bestHighlight = compareTarget;
            }
            continue;
          }
        }
      }
    }

    // Tier 4b: Compact single-word abbreviation subsequence (e.g., "wknd" -> "weekends")
    const subseqScore = scoreCompactWordSubsequence(token, word);
    if (subseqScore > bestScore) {
      bestScore = subseqScore;
      bestHighlight = word;
    }
  }

  // Tier 3b: Multi-word acronym / initials (e.g., "eln" -> "Event linked notes")
  if (bestScore < 280 && matchesWordInitials(token, words)) {
    bestScore = 280;
  }

  return { score: bestScore, highlightTerm: bestHighlight };
}

/**
 * Scores a setting candidate against a user query using weighted multi-field priority:
 * Title (3.2x) > Indexed Keywords (1.8x) > Section/Category Heading (1.25x) > Description (1.0x).
 * Every query token must match at least one field so multi-word queries strictly narrow results.
 */
export function scoreSettingCandidate(
  rawQuery: string,
  fields: SearchableSettingFields
): SettingSearchScore {
  const normalizedQuery = normalizeText(rawQuery);
  if (!normalizedQuery) {
    return { matched: false, score: 0, highlightTerms: [] };
  }

  const queryTokens = normalizedQuery.split(' ').filter(Boolean);
  if (queryTokens.length === 0) {
    return { matched: false, score: 0, highlightTerms: [] };
  }

  const normTitle = normalizeText(fields.title);
  const normKeywords = normalizeText(fields.keywords);
  const normContext = normalizeText(`${fields.categoryLabel} ${fields.sectionHeading}`);
  const normDesc = normalizeText(fields.description);

  const titleWords = splitWords(normTitle);
  const keywordWords = splitWords(normKeywords);
  const contextWords = splitWords(normContext);
  const descWords = splitWords(normDesc);

  let totalScore = 0;
  const highlightSet = new Set<string>();

  for (const token of queryTokens) {
    const titleRes = scoreTokenInField(token, normTitle, titleWords);
    const keywordRes = scoreTokenInField(token, normKeywords, keywordWords);
    const contextRes = scoreTokenInField(token, normContext, contextWords);
    const descRes = scoreTokenInField(token, normDesc, descWords);

    const weightedBest = Math.max(
      Math.round(titleRes.score * 3.2),
      Math.round(keywordRes.score * 1.8),
      Math.round(contextRes.score * 1.25),
      descRes.score
    );

    if (weightedBest <= 0) {
      return { matched: false, score: 0, highlightTerms: [] };
    }

    // Small secondary boost if token matches BOTH title and description/keywords
    const multiFieldBonus =
      titleRes.score > 0 && (descRes.score > 0 || keywordRes.score > 0) ? 45 : 0;
    totalScore += weightedBest + multiFieldBonus;

    if (titleRes.highlightTerm) {
      highlightSet.add(titleRes.highlightTerm);
    }
    if (descRes.highlightTerm) {
      highlightSet.add(descRes.highlightTerm);
    }
    if (!titleRes.highlightTerm && !descRes.highlightTerm && token.length >= 2) {
      highlightSet.add(token);
    }
  }

  // Exact contiguous multi-token phrase bonuses
  if (queryTokens.length > 1) {
    if (normTitle.includes(normalizedQuery)) {
      totalScore += 950;
    } else if (normKeywords.includes(normalizedQuery)) {
      totalScore += 320;
    } else if (normDesc.includes(normalizedQuery)) {
      totalScore += 220;
    }
  }

  return {
    matched: true,
    score: totalScore,
    highlightTerms: Array.from(highlightSet)
  };
}

/**
 * Extracts clean searchable title text from a Setting `.setting-item-name` element,
 * excluding live summary pills (`.ofc-setting-status-pill`) and search breadcrumb pills
 * so glued status suffixes (e.g. "Weather forecastOff") never corrupt word matching.
 */
export function extractCleanSettingTitle(titleEl: HTMLElement | null): string {
  if (!titleEl) {
    return '';
  }

  const parts: string[] = [];
  const doc = titleEl.ownerDocument;
  const walker = doc.createTreeWalker(titleEl, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const parent = node.parentElement;
    if (parent && !parent.closest('.ofc-setting-status-pill, .ofc-search-category-pill')) {
      const text = node.nodeValue ?? '';
      if (text.trim()) {
        parts.push(text);
      }
    }
    node = walker.nextNode();
  }

  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * Extracts clean searchable description text from a Setting `.setting-item-description` element,
 * stripping `.ofc-doc-link` documentation links, `"Learn more:"` link trailers, and status badges
 * so boilerplate words ("troubleshooting", "guide", "learn more") do not match unrelated settings.
 */
export function extractCleanSettingDescription(
  descriptionEl: HTMLElement | null,
  learnMorePrefix?: string
): string {
  if (!descriptionEl) {
    return '';
  }

  const parts: string[] = [];
  const doc = descriptionEl.ownerDocument;
  const walker = doc.createTreeWalker(descriptionEl, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const parent = node.parentElement;
    if (
      parent &&
      !parent.closest('a, .ofc-doc-link, .ofc-setting-status-badge, .ofc-setting-status-pill')
    ) {
      const text = node.nodeValue ?? '';
      if (text.trim() && text.trim() !== '|') {
        parts.push(text);
      }
    }
    node = walker.nextNode();
  }

  let joined = parts.join(' ').replace(/\s+/g, ' ').trim();
  const trimmedPrefix = learnMorePrefix?.trim();
  if (trimmedPrefix && joined.toLowerCase().endsWith(trimmedPrefix.toLowerCase())) {
    joined = joined.slice(0, joined.length - trimmedPrefix.length).trim();
  }
  return joined.replace(/\bLearn more:\s*$/i, '').trim();
}
