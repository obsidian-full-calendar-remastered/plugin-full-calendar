/**
 * @file calendarDom.ts
 * @brief Lightweight DOM creation helper shared across calendar UI modules
 * (uses Obsidian's `createEl` when available, with a standard DOM fallback for tests).
 *
 * @license See LICENSE.md
 */

export const createCalendarChildElement = <K extends keyof HTMLElementTagNameMap>(
  parent: HTMLElement,
  tag: K,
  options?: { cls?: string; text?: string; attr?: Record<string, string> }
): HTMLElementTagNameMap[K] => {
  if (typeof parent.createEl === 'function') {
    return parent.createEl(tag, options);
  }
  const el = parent.ownerDocument.createElementNS(
    'http://www.w3.org/1999/xhtml',
    tag
  ) as HTMLElementTagNameMap[K];
  if (options?.cls) {
    el.className = options.cls;
  }
  if (options?.text !== undefined) {
    el.textContent = options.text;
  }
  if (options?.attr) {
    for (const [k, v] of Object.entries(options.attr)) {
      el.setAttribute(k, v);
    }
  }
  parent.appendChild(el);
  return el;
};
