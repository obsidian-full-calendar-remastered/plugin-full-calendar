/**
 * @file domUtils.ts
 * @brief Shared Obsidian-safe DOM style utility helpers.
 */

const ELEMENT_NODE = 1;

/**
 * Applies CSS custom properties or inline style properties cleanly via `style.setProperty`.
 */
export function setCssProps(el: HTMLElement, props: Record<string, string>): void {
  for (const [key, value] of Object.entries(props)) {
    el.style.setProperty(key, value);
  }
}

/**
 * The element an event target is, or sits in (for text nodes).
 *
 * Works for nodes from any window. `target instanceof Element` is false for elements of an
 * Obsidian popout window, because each window has its own `Element` class; the node type is the
 * same everywhere.
 */
export function getEventTargetElement(target: EventTarget | null): Element | null {
  const node = target as Partial<Node> | null;
  if (!node || typeof node.nodeType !== 'number') {
    return null;
  }
  return node.nodeType === ELEMENT_NODE ? (node as Element) : (node.parentElement ?? null);
}
