/**
 * @file keymap.ts
 * @brief Pure keybinding parsing, normalization, matching, formatting, and conflict detection.
 *
 * @description
 * Zero Obsidian or DOM dependencies so every edge case (Czech/non-US number row via `e.code`,
 * Shift-insensitive printable punctuation, AltGr = Ctrl+Alt on Windows, sequence prefixes)
 * can be unit-tested thoroughly.
 *
 * @license See LICENSE.md
 */

export interface KeyChord {
  mod: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
  key: string; // normalized key name (single letters lowercased, special keys preserved)
}

export type ParsedBinding = KeyChord[]; // 1 chord (normal) or 2 chords (sequence like "g d")

export interface KeyActionBindingSource {
  id: string;
  defaultKeys: string[];
}

export interface KeyConflict {
  binding: string;
  actionIds: [string, string];
  kind: 'exact' | 'prefix';
}

export interface MinimalKeyEvent {
  key: string;
  code?: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

const MODIFIER_ORDER = ['Mod', 'Ctrl', 'Alt', 'Shift', 'Meta'] as const;

const LONE_MODIFIER_KEYS = new Set([
  'Control',
  'Shift',
  'Alt',
  'Meta',
  'AltGraph',
  'OS',
  'CapsLock',
  'NumLock',
  'ScrollLock'
]);

const CODE_FALLBACK_MAP: Record<string, string> = {
  Digit0: '0',
  Digit1: '1',
  Digit2: '2',
  Digit3: '3',
  Digit4: '4',
  Digit5: '5',
  Digit6: '6',
  Digit7: '7',
  Digit8: '8',
  Digit9: '9',
  Minus: '-',
  Equal: '=',
  Slash: '/',
  BracketLeft: '[',
  BracketRight: ']'
};

const SPECIAL_KEY_ALIASES: Record<string, string> = {
  arrowleft: 'ArrowLeft',
  left: 'ArrowLeft',
  arrowright: 'ArrowRight',
  right: 'ArrowRight',
  arrowup: 'ArrowUp',
  up: 'ArrowUp',
  arrowdown: 'ArrowDown',
  down: 'ArrowDown',
  escape: 'Escape',
  esc: 'Escape',
  enter: 'Enter',
  return: 'Enter',
  space: ' ',
  spacebar: ' ',
  tab: 'Tab',
  backspace: 'Backspace',
  delete: 'Delete',
  del: 'Delete',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  contextmenu: 'ContextMenu',
  plus: '+',
  minus: '-'
};

const KEY_DISPLAY_MAP: Record<string, string> = {
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Escape: 'Esc',
  Enter: '↵',
  Backspace: '⌫',
  Delete: 'Del',
  ContextMenu: 'Menu',
  ' ': 'Space'
};

export function isLoneModifierKey(key: string): boolean {
  return LONE_MODIFIER_KEYS.has(key);
}

export function normalizeKeyName(raw: string): string {
  if (!raw) return '';
  if (raw === ' ') return ' ';
  const lower = raw.toLowerCase();
  if (lower in SPECIAL_KEY_ALIASES) {
    return SPECIAL_KEY_ALIASES[lower];
  }
  if (/^f([1-9]|1[0-2])$/i.test(raw)) {
    return raw.toUpperCase();
  }
  if (raw.length === 1) {
    return /^[a-zA-Z]$/.test(raw) ? lower : raw;
  }
  return raw;
}

function isLetterKey(key: string): boolean {
  return key.length === 1 && /^[a-z]$/.test(key);
}

function isPrintableNonLetterKey(key: string): boolean {
  return key.length === 1 && !isLetterKey(key) && key !== ' ';
}

/**
 * Parses a single chord string such as `Shift+ArrowLeft`, `Mod+k`, or `?`.
 * Returns `null` if invalid.
 */
export function parseChord(raw: string): KeyChord | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Handle standalone "+" key and trailing "+" like "Shift++"
  let parts: string[];
  if (trimmed === '+') {
    parts = ['+'];
  } else if (trimmed.endsWith('++')) {
    const prefix = trimmed.slice(0, -2);
    parts = prefix ? [...prefix.split('+'), '+'] : ['+'];
  } else {
    parts = trimmed.split('+');
  }

  const chord: KeyChord = {
    mod: false,
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
    key: ''
  };

  let keyPart = '';
  for (let i = 0; i < parts.length; i++) {
    const token = parts[i];
    const isLast = i === parts.length - 1;
    const lower = token.toLowerCase();

    if (!isLast) {
      if (lower === 'mod') chord.mod = true;
      else if (lower === 'ctrl' || lower === 'control') chord.ctrl = true;
      else if (lower === 'alt' || lower === 'option' || lower === 'opt') chord.alt = true;
      else if (lower === 'shift') chord.shift = true;
      else if (lower === 'meta' || lower === 'cmd' || lower === 'command') chord.meta = true;
      else return null;
    } else {
      if (
        lower === 'mod' ||
        lower === 'ctrl' ||
        lower === 'control' ||
        lower === 'alt' ||
        lower === 'option' ||
        lower === 'shift' ||
        lower === 'meta' ||
        lower === 'cmd'
      ) {
        return null;
      }
      keyPart = token;
    }
  }

  const normalizedKey = normalizeKeyName(keyPart);
  if (!normalizedKey) return null;
  chord.key = normalizedKey;
  return chord;
}

/**
 * Parses a binding string (1 chord, or 2 space-separated chords like `"g d"`).
 * Returns `null` if invalid or longer than 2 chords.
 */
export function parseBinding(raw: string): ParsedBinding | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const chordStrings = trimmed.split(/\s+/).filter(Boolean);
  if (chordStrings.length === 0 || chordStrings.length > 2) return null;

  const chords: KeyChord[] = [];
  for (const part of chordStrings) {
    const chord = parseChord(part);
    if (!chord) return null;
    chords.push(chord);
  }
  return chords;
}

export function serializeChord(chord: KeyChord): string {
  const parts: string[] = [];
  if (chord.mod) parts.push('Mod');
  if (chord.ctrl) parts.push('Ctrl');
  if (chord.alt) parts.push('Alt');
  if (chord.shift) parts.push('Shift');
  if (chord.meta) parts.push('Meta');
  parts.push(chord.key === ' ' ? 'Space' : chord.key);
  return parts.join('+');
}

export function serializeBinding(chords: ParsedBinding): string {
  return chords.map(serializeChord).join(' ');
}

/**
 * Normalizes a binding string into canonical modifier order and key casing.
 * Returns `null` if the binding cannot be parsed.
 */
export function normalizeBinding(raw: string): string | null {
  const parsed = parseBinding(raw);
  return parsed ? serializeBinding(parsed) : null;
}

/**
 * Builds a canonical single-chord string from a KeyboardEvent (used by the shortcut recorder).
 * Returns `null` for lone modifier presses.
 */
export function chordFromEvent(evt: MinimalKeyEvent, isMac: boolean): string | null {
  if (!evt.key || isLoneModifierKey(evt.key)) return null;

  let key = normalizeKeyName(evt.key);
  // If non-ASCII/layout-shifted digit row (e.g. Czech `ě š č` or macOS Option+digit),
  // prefer the physical code for Digit0-9 when Alt is held.
  if (evt.code && CODE_FALLBACK_MAP[evt.code]) {
    const fallback = CODE_FALLBACK_MAP[evt.code];
    const isDigit = fallback >= '0' && fallback <= '9';
    if (isDigit && (!/^[0-9]$/.test(key) || evt.altKey)) {
      key = fallback;
    } else if (
      evt.altKey &&
      !isLetterKey(key) &&
      key !== '/' &&
      key !== '?' &&
      key !== '+' &&
      key !== '-' &&
      key !== '=' &&
      key !== '[' &&
      key !== ']'
    ) {
      key = fallback;
    }
  }

  const mod = isMac ? evt.metaKey : evt.ctrlKey;
  const ctrl = isMac ? evt.ctrlKey : false;
  const meta = isMac ? false : evt.metaKey;
  const alt = evt.altKey;

  // For printable non-letter keys produced by Shift (e.g. `?`), omit redundant Shift
  // so recording `?` stores `?` instead of `Shift+?`.
  const shift = isPrintableNonLetterKey(key) ? false : evt.shiftKey;

  const chord: KeyChord = { mod, ctrl, alt, shift, meta, key };
  return serializeChord(chord);
}

/**
 * Compares two parsed chords on the target platform (resolving `Mod` to `Meta` on macOS
 * and `Ctrl` elsewhere). Used to detect overlaps with Obsidian global hotkeys.
 */
export function chordsMatchOnPlatform(a: KeyChord, b: KeyChord, isMac: boolean): boolean {
  const aCtrl = a.ctrl || (!isMac && a.mod);
  const bCtrl = b.ctrl || (!isMac && b.mod);
  const aMeta = a.meta || (isMac && a.mod);
  const bMeta = b.meta || (isMac && b.mod);

  if (aCtrl !== bCtrl || aMeta !== bMeta || a.alt !== b.alt) {
    return false;
  }
  if (a.key !== b.key) {
    return false;
  }
  // Printable non-letter symbols (e.g. `?`, `/`, `+`) may omit redundant Shift when serialized.
  if (isPrintableNonLetterKey(a.key)) {
    return true;
  }
  return a.shift === b.shift;
}

/**
 * Checks whether a KeyboardEvent matches a parsed KeyChord.
 *
 * Rules:
 * - Ctrl, Meta, Alt must match exactly (so Windows AltGr = Ctrl+Alt never triggers `Alt+...`).
 * - `Mod` maps to Meta on macOS and Ctrl elsewhere.
 * - Letters match lowercased `e.key` and require exact Shift (`w` ≠ `Shift+W`).
 * - Printable non-letters matched via `e.key` (`?`, `/`, `+`, `[`) ignore Shift.
 * - Physical `e.code` fallback applies to digits and core punctuation (Czech/AZERTY support).
 */
/**
 * Returns `true` when the platform primary modifier (`Meta` on macOS, `Ctrl` elsewhere)
 * is held exclusively (excluding the opposite modifier).
 */
export function isModChord(evt: { ctrlKey: boolean; metaKey: boolean }, isMac: boolean): boolean {
  return isMac ? evt.metaKey && !evt.ctrlKey : evt.ctrlKey && !evt.metaKey;
}

/**
 * Returns `true` when an event represents an `AltGr` / `AltGraph` modifier state or key,
 * so European keyboard layouts never accidentally trigger or stick Alt-peek.
 */
export function isAltGraphEvent(evt: {
  key: string;
  getModifierState?: (keyArg: string) => boolean;
}): boolean {
  return evt.key === 'AltGraph' || Boolean(evt.getModifierState?.('AltGraph'));
}

export function matchesChord(evt: MinimalKeyEvent, chord: KeyChord, isMac: boolean): boolean {
  const expectedCtrl = chord.ctrl || (!isMac && chord.mod);
  const expectedMeta = chord.meta || (isMac && chord.mod);
  const expectedAlt = chord.alt;

  if (evt.ctrlKey !== expectedCtrl) return false;
  if (evt.metaKey !== expectedMeta) return false;
  if (evt.altKey !== expectedAlt) return false;

  const eventKey = normalizeKeyName(evt.key);

  if (isLetterKey(chord.key)) {
    return eventKey === chord.key && evt.shiftKey === chord.shift;
  }

  if (isPrintableNonLetterKey(chord.key)) {
    if (eventKey === chord.key) {
      return true;
    }
    // Fallback via physical e.code for layouts where digits/punctuation produce dead/accented chars.
    if (evt.code && CODE_FALLBACK_MAP[evt.code] === chord.key) {
      // Avoid matching `Shift+/` (which produces `?`) to `/` if the user didn't ask for Shift.
      if (chord.shift !== evt.shiftKey) {
        // Allow Shift mismatch only for Czech/non-US number row digits where no ASCII digit is produced.
        const isDigit = chord.key >= '0' && chord.key <= '9';
        const hasAsciiDigit = /^[0-9]$/.test(eventKey);
        if (isDigit && !hasAsciiDigit) {
          return true;
        }
        return false;
      }
      return true;
    }
    return false;
  }

  // Non-printable/special keys (arrows, Delete, F10, ContextMenu, Space, etc.)
  return eventKey === chord.key && evt.shiftKey === chord.shift;
}

/**
 * Formats a chord string for human-readable display (badges, tooltips, modal).
 */
export function formatChord(rawChord: string, isMac: boolean): string {
  const chord = parseChord(rawChord);
  if (!chord) return rawChord;

  const parts: string[] = [];
  if (chord.mod) parts.push(isMac ? '⌘' : 'Ctrl+');
  if (chord.ctrl) parts.push(isMac ? '⌃' : 'Ctrl+');
  if (chord.alt) parts.push(isMac ? '⌥' : 'Alt+');
  if (chord.shift) parts.push('⇧');
  if (chord.meta) parts.push(isMac ? '⌘' : 'Meta+');

  const displayKey =
    KEY_DISPLAY_MAP[chord.key] ?? (isLetterKey(chord.key) ? chord.key.toUpperCase() : chord.key);
  parts.push(displayKey);

  return parts.join('');
}

/**
 * Converts resolved bindings to a WAI-ARIA 1.2 `aria-keyshortcuts` value.
 * - Maps `Mod` to `Meta` (macOS) or `Control` (elsewhere).
 * - Maps `Ctrl` to `Control`.
 * - Excludes multi-chord sequences because ARIA `aria-keyshortcuts` uses spaces
 *   to separate *alternative* shortcuts, not chords in a sequence.
 */
export function toAriaKeyShortcuts(bindings: readonly string[], isMac: boolean): string {
  const tokens: string[] = [];
  for (const raw of bindings) {
    const parsed = parseBinding(raw);
    if (!parsed || parsed.length !== 1) continue;
    const chord = parsed[0];
    const parts: string[] = [];
    if (chord.mod) parts.push(isMac ? 'Meta' : 'Control');
    if (chord.ctrl) parts.push('Control');
    if (chord.alt) parts.push('Alt');
    if (chord.shift) parts.push('Shift');
    if (chord.meta) parts.push('Meta');
    parts.push(chord.key === ' ' ? 'Space' : chord.key);
    tokens.push(parts.join('+'));
  }
  return tokens.join(' ');
}

/**
 * Formats a full binding (single chord or 2-chord sequence) for display.
 */
export function formatBinding(binding: string, isMac: boolean): string {
  const parsed = parseBinding(binding);
  if (!parsed) return binding;
  return parsed.map(c => formatChord(serializeChord(c), isMac)).join(' ');
}

/**
 * Resolves effective normalized bindings for all actions.
 * An override replaces defaults completely; an empty array unbinds the action.
 */
export function resolveBindings(
  actions: readonly KeyActionBindingSource[],
  overrides?: Record<string, string[]>
): Record<string, string[]> {
  const resolved: Record<string, string[]> = {};
  for (const action of actions) {
    const hasOverride =
      overrides !== undefined && Object.prototype.hasOwnProperty.call(overrides, action.id);
    const rawList = hasOverride ? overrides[action.id] : action.defaultKeys;
    const normalized: string[] = [];
    for (const raw of rawList) {
      const norm = normalizeBinding(raw);
      if (norm && !normalized.includes(norm)) {
        normalized.push(norm);
      }
    }
    resolved[action.id] = normalized;
  }
  return resolved;
}

/**
 * Detects both exact duplicate bindings and prefix-vs-sequence ambiguities across actions.
 */
export function findConflicts(resolved: Record<string, string[]>): KeyConflict[] {
  const entries: { actionId: string; binding: string; chords: string[] }[] = [];
  for (const [actionId, bindings] of Object.entries(resolved)) {
    for (const binding of bindings) {
      const parsed = parseBinding(binding);
      if (!parsed) continue;
      entries.push({
        actionId,
        binding: serializeBinding(parsed),
        chords: parsed.map(serializeChord)
      });
    }
  }

  const conflicts: KeyConflict[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i];
      const b = entries[j];
      if (a.actionId === b.actionId) continue;

      let kind: 'exact' | 'prefix' | null = null;
      let bindingLabel = a.binding;

      if (a.binding === b.binding) {
        kind = 'exact';
      } else if (a.chords.length === 1 && b.chords.length === 2 && a.chords[0] === b.chords[0]) {
        kind = 'prefix';
        bindingLabel = a.binding;
      } else if (b.chords.length === 1 && a.chords.length === 2 && b.chords[0] === a.chords[0]) {
        kind = 'prefix';
        bindingLabel = b.binding;
      }

      if (kind) {
        const pair = [a.actionId, b.actionId].sort() as [string, string];
        const key = `${kind}:${bindingLabel}:${pair[0]}:${pair[1]}`;
        if (!seen.has(key)) {
          seen.add(key);
          conflicts.push({ binding: bindingLabel, actionIds: pair, kind });
        }
      }
    }
  }

  return conflicts;
}

/** Canonical modifier order export for documentation / tests. */
export const KEY_MODIFIER_ORDER = MODIFIER_ORDER;
