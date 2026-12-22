import { activeDocument } from 'obsidian';
import type { Calendar, EventSourceInput } from '@fullcalendar/core';
import { isDarkCssColor, isLightCssColor } from '../../utils/colorContrast';

let cachedBody: HTMLElement | null = null;
let cachedStyles: CSSStyleDeclaration | null = null;
let cacheScheduled = false;

function getBodyStyles(): CSSStyleDeclaration | null {
  const bodyEl = activeDocument?.body;
  if (!bodyEl) return null;
  if (cachedStyles && cachedBody === bodyEl) {
    return cachedStyles;
  }
  cachedBody = bodyEl;
  cachedStyles = getComputedStyle(bodyEl);
  if (!cacheScheduled) {
    cacheScheduled = true;
    queueMicrotask(() => {
      cachedStyles = null;
      cachedBody = null;
      cacheScheduled = false;
    });
  }
  return cachedStyles;
}

export function replaceAllEventSourcesBatched(
  calendar: Calendar,
  sources: EventSourceInput[]
): void {
  const apply = () => {
    calendar.removeAllEventSources();
    sources.forEach(source => calendar.addEventSource(source));
  };
  if (typeof calendar.batchRendering === 'function') {
    calendar.batchRendering(apply);
  } else {
    apply();
  }
}

/**
 * Normalizes a color string and determines whether it is light or dark.
 * Supports:
 * - Standard named colors (e.g., 'white', 'black', 'yellow')
 * - 3-, 4-, 6-, and 8-digit hex strings (with or without '#' prefix)
 * - CSS functions: rgb(), rgba(), hsl(), hsla()
 *
 * @param colorStr The input color string to test.
 * @returns true if the color is light (requiring dark text for contrast), false otherwise.
 */
export function isLightColor(colorStr: string): boolean {
  const trimmed = colorStr.trim();
  if (!trimmed) return false;

  const normalized = /^[0-9A-Fa-f]{3,4}$|^[0-9A-Fa-f]{6}$|^[0-9A-Fa-f]{8}$/.test(trimmed)
    ? `#${trimmed}`
    : trimmed;

  return isLightCssColor(normalized) ?? false;
}

export function getCalendarColors(color: string | null | undefined): {
  color: string;
  textColor: string;
} {
  const styles = getBodyStyles();

  if (!color || !color.trim()) {
    return {
      color: styles?.getPropertyValue('--interactive-accent').trim() || 'var(--interactive-accent)',
      textColor: styles?.getPropertyValue('--text-on-accent').trim() || 'var(--text-on-accent)'
    };
  }

  const trimmed = color.trim();
  const normalizedColor = /^[0-9A-Fa-f]{3,4}$|^[0-9A-Fa-f]{6}$|^[0-9A-Fa-f]{8}$/.test(trimmed)
    ? `#${trimmed}`
    : trimmed;

  let isLight = isLightCssColor(normalizedColor);

  if (isLight === null && styles && trimmed.startsWith('var(')) {
    const varName = trimmed.slice(4, -1).trim();
    const resolved = styles.getPropertyValue(varName).trim();
    if (resolved) {
      isLight = isLightCssColor(resolved);
    }
  }

  let textVar = styles?.getPropertyValue('--text-on-accent').trim() || 'var(--text-on-accent)';

  if (isLight !== null) {
    if (isLight) {
      textVar = 'black';
    } else if (isDarkCssColor(textVar) === true) {
      // For dark backgrounds, ensure textVar is not inadvertently dark
      // (e.g. if an Obsidian theme has a light interactive accent and black text-on-accent)
      textVar = 'white';
    }
  }

  return {
    color: normalizedColor,
    textColor: textVar
  };
}
