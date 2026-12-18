/**
 * @file eventLocation.ts
 * @brief Pure utilities for normalizing and classifying event location strings.
 *
 * @license See LICENSE.md
 */

/**
 * Normalizes a raw event location value for compact single-row / agenda display.
 * - Returns `null` for non-strings or whitespace-only input.
 * - Joins multi-line addresses cleanly (avoiding double punctuation like `,,`).
 * - Collapses redundant horizontal whitespace.
 */
export function normalizeEventLocation(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }

  const lines = raw
    .split(/\r\n|\r|\n/)
    .map(line => line.replace(/[ \t]+/g, ' ').trim())
    .filter(line => line.length > 0);

  if (lines.length === 0) {
    return null;
  }

  let result = lines[0];
  for (let i = 1; i < lines.length; i += 1) {
    const separator = /[,;]$/.test(result) ? ' ' : ', ';
    result = `${result}${separator}${lines[i]}`;
  }

  return result;
}

/**
 * Returns true when `value` is a standalone absolute HTTP(S) URL with an explicit authority (`://host`).
 */
export function isHttpLocationUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed) || !/^https?:\/\//i.test(trimmed)) {
    return false;
  }

  try {
    const parsed = new URL(trimmed);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname.length > 0
    );
  } catch {
    return false;
  }
}
