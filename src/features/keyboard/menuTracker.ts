/**
 * @file menuTracker.ts
 * @brief Tracks open toolbar dropdown menus for keyboard toggling, switching, and 1–9/0 selection.
 *
 * @description
 * Toolbar dropdowns (Workspace, Views, More, Timeline, Navigate) are Obsidian `Menu` popups
 * rendered outside the calendar view container. Tracking the currently open menu lets
 * `KeyboardController` close it with the same shortcut, switch to another shortcut immediately,
 * and activate menu items directly with digits `1`–`9` and `0` (item 10).
 *
 * Native Electron menus have no DOM element and degrade gracefully without throwing.
 *
 * @license See LICENSE.md
 */

import type { Menu } from 'obsidian';
import { areKeyboardHintsVisible, areKeyboardShortcutsActive } from './keyboardSettings';

export type TrackedMenuSource =
  'workspace' | 'views' | 'more' | 'timeline' | 'navigate' | 'eventContext';

export interface TrackedMenu {
  menu: Menu;
  source: TrackedMenuSource;
  el: HTMLElement | null;
  items: HTMLElement[];
  ownerDoc: Document | null;
}

export const MENU_INDEX_ATTR = 'data-ofc-kbd-index';
export const MENU_HINTS_CLASS = 'ofc-kbd-menu-hints';

let active: TrackedMenu | null = null;

/**
 * Registers an already-shown toolbar `Menu` for keyboard navigation and numbers its first 10
 * enabled items (`1`–`9`, `0`). Call immediately after `menu.showAtMouseEvent(...)` or
 * `menu.showAtPosition(...)`.
 */
export function trackMenu(menu: Menu, source: TrackedMenuSource): void {
  const dom = (menu as unknown as { dom?: unknown }).dom;
  const el = dom instanceof HTMLElement ? dom : null;
  const ownerDoc = el?.ownerDocument ?? null;
  const win = ownerDoc?.defaultView ?? null;
  const activeKbd = areKeyboardShortcutsActive(undefined, win);
  const showHints = areKeyboardHintsVisible(undefined, win);
  const items: HTMLElement[] = [];

  if (el && activeKbd) {
    const enabledItems = Array.from(el.querySelectorAll<HTMLElement>('.menu-item'))
      .filter(
        item => !item.classList.contains('is-disabled') && !item.classList.contains('is-label')
      )
      .slice(0, 10);

    enabledItems.forEach((item, index) => {
      item.setAttribute(MENU_INDEX_ATTR, String((index + 1) % 10));
      items.push(item);
    });

    el.classList.toggle(MENU_HINTS_CLASS, showHints);
  }

  if (typeof menu.onHide === 'function') {
    menu.onHide(() => {
      if (active?.menu === menu) {
        active = null;
      }
    });
  }

  active = { menu, source, el, items, ownerDoc };
}

/**
 * Returns the currently tracked open menu, clearing the reference if its DOM element has been
 * detached. When `ownerDoc` is provided, returns `null` if the tracked menu belongs to a
 * different window/document (popout isolation).
 */
export function getTrackedMenu(ownerDoc?: Document): TrackedMenu | null {
  if (!active) return null;
  if (active.el && !active.el.isConnected) {
    active = null;
    return null;
  }
  if (ownerDoc && active.ownerDoc && active.ownerDoc !== ownerDoc) {
    return null;
  }
  return active;
}

/**
 * Clears the active tracked menu reference (intended for unit tests).
 */
export function clearTrackedMenu(): void {
  active = null;
}

/**
 * Maps an unmodified digit key (`1`–`9`, `0`, including numpad and Shift-shifted non-US number
 * rows such as Czech `Digit1`–`Digit0`) to a 0-based menu item index (`1` → 0, …, `9` → 8,
 * `0` → 9). Returns `null` when disallowed modifiers are held or the key is not a digit.
 */
export function digitIndexFromEvent(evt: KeyboardEvent): number | null {
  if (evt.ctrlKey || evt.metaKey || evt.altKey) {
    return null;
  }

  const codeMatch = /^(?:Digit|Numpad)([0-9])$/.exec(evt.code);
  if (codeMatch) {
    const isAsciiDigit = /^[0-9]$/.test(evt.key);
    if (evt.shiftKey && isAsciiDigit) {
      return null;
    }
    const digit = Number(codeMatch[1]);
    return digit === 0 ? 9 : digit - 1;
  }

  if (!evt.shiftKey && /^[0-9]$/.test(evt.key)) {
    const digit = Number(evt.key);
    return digit === 0 ? 9 : digit - 1;
  }

  return null;
}
