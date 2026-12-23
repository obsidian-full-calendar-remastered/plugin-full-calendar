/**
 * @file guard.ts
 * @brief Input-safety guard preventing calendar shortcuts from firing during typing or overlays.
 *
 * @license See LICENSE.md
 */

import { isLoneModifierKey } from './keymap';

const NON_TEXT_INPUT_TYPES = new Set([
  'checkbox',
  'radio',
  'button',
  'submit',
  'reset',
  'range',
  'color',
  'file',
  'image'
]);

const OVERLAY_SELECTOR = '.modal-container, .menu, .suggestion-container, .flatpickr-calendar.open';

/**
 * Checks whether an element is an editable text control or lives inside a CodeMirror editor.
 */
export function isEditableElement(el: EventTarget | null): boolean {
  if (!el || typeof (el as Element).tagName !== 'string') {
    return false;
  }
  const elem = el as HTMLElement;
  const tag = elem.tagName.toLowerCase();

  if (tag === 'textarea' || tag === 'select') {
    return true;
  }

  if (tag === 'input') {
    const type = ((elem as HTMLInputElement).type || 'text').toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(type);
  }

  if (elem.isContentEditable) {
    return true;
  }

  const ceAttr = elem.getAttribute?.('contenteditable');
  if (ceAttr !== null && ceAttr !== undefined && ceAttr.toLowerCase() !== 'false') {
    return true;
  }

  if (typeof elem.closest === 'function') {
    if (
      elem.closest(
        '[contenteditable=""], [contenteditable="true" i], [contenteditable="plaintext-only" i], .cm-editor'
      )
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Returns `true` when focus/target is inside an editable element or an overlay is open.
 * Used both by `shouldIgnoreKeyEvent` and by Alt-peek so holding Alt in modals/editors
 * never flashes hints behind them.
 */
export function isEditableOrOverlayActive(evt: KeyboardEvent, doc: Document): boolean {
  const rawTarget =
    typeof evt.composedPath === 'function' ? (evt.composedPath()[0] ?? evt.target) : evt.target;
  if (isEditableElement(rawTarget) || isEditableElement(doc.activeElement)) {
    return true;
  }

  if (doc.querySelector(OVERLAY_SELECTOR)) {
    return true;
  }

  return false;
}

/**
 * Returns `true` when the keyboard dispatcher should ignore `evt` and let the browser/Obsidian
 * handle it normally (typing, IME composition, lone modifiers, open modals/menus/date pickers).
 */
export function shouldIgnoreKeyEvent(evt: KeyboardEvent, doc: Document): boolean {
  if (evt.defaultPrevented || evt.isComposing) {
    return true;
  }

  if (isLoneModifierKey(evt.key)) {
    return true;
  }

  return isEditableOrOverlayActive(evt, doc);
}
