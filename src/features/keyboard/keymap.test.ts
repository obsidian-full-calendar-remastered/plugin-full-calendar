import {
  chordFromEvent,
  chordsMatchOnPlatform,
  findConflicts,
  formatBinding,
  matchesChord,
  normalizeBinding,
  parseBinding,
  parseChord,
  resolveBindings,
  toAriaKeyShortcuts
} from './keymap';
import { KEY_ACTION_GROUP_LABEL_KEYS, KEY_ACTION_GROUP_ORDER, KEY_ACTIONS } from './actions';
import enLocale from '../i18n/locales/en.json';

const makeEvt = (
  overrides: Partial<{
    key: string;
    code: string;
    ctrlKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    metaKey: boolean;
  }>
) => ({
  key: '',
  code: '',
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...overrides
});

describe('keymap', () => {
  it('parses and normalizes single chords and sequences', () => {
    expect(normalizeBinding('shift+ctrl+W')).toBe('Ctrl+Shift+w');
    expect(normalizeBinding('alt+left')).toBe('Alt+ArrowLeft');
    expect(normalizeBinding('G   D')).toBe('g d');
    expect(normalizeBinding('?')).toBe('?');
    expect(normalizeBinding('+')).toBe('+');
    expect(normalizeBinding('Shift++')).toBe('Shift++');
    expect(normalizeBinding('Ctrl+')).toBeNull();
    expect(normalizeBinding('g d x')).toBeNull();
    expect(normalizeBinding('')).toBeNull();
  });

  it('formats bindings for macOS and non-macOS', () => {
    expect(formatBinding('Shift+ArrowLeft', false)).toBe('⇧←');
    expect(formatBinding('Mod+k', true)).toBe('⌘K');
    expect(formatBinding('Mod+k', false)).toBe('Ctrl+K');
    expect(formatBinding('Alt+1', true)).toBe('⌥1');
    expect(formatBinding('Alt+1', false)).toBe('Alt+1');
    expect(formatBinding('g d', false)).toBe('G D');
  });

  it('matches letters with exact Shift', () => {
    const lower = parseBinding('w')![0];
    const upper = parseBinding('Shift+W')![0];

    expect(matchesChord(makeEvt({ key: 'w' }), lower, false)).toBe(true);
    expect(matchesChord(makeEvt({ key: 'W', shiftKey: true }), lower, false)).toBe(false);
    expect(matchesChord(makeEvt({ key: 'W', shiftKey: true }), upper, false)).toBe(true);
    expect(matchesChord(makeEvt({ key: 'w' }), upper, false)).toBe(false);
  });

  it('matches printable non-letters like ? regardless of Shift', () => {
    const question = parseBinding('?')![0];
    expect(matchesChord(makeEvt({ key: '?', shiftKey: true }), question, false)).toBe(true);
    expect(matchesChord(makeEvt({ key: '?', shiftKey: false }), question, false)).toBe(true);
  });

  it('does not confuse / with Shift+/ (?) via e.code fallback', () => {
    const slash = parseBinding('/')![0];
    expect(matchesChord(makeEvt({ key: '/', code: 'Slash', shiftKey: false }), slash, false)).toBe(
      true
    );
    expect(matchesChord(makeEvt({ key: '?', code: 'Slash', shiftKey: true }), slash, false)).toBe(
      false
    );
  });

  it('falls back to e.code for Czech number row and Alt+digit', () => {
    const alt1 = parseBinding('Alt+1')![0];
    // Czech layout produces "+" on Digit1 without Shift, or "ě" on Digit2.
    expect(matchesChord(makeEvt({ key: '+', code: 'Digit1', altKey: true }), alt1, false)).toBe(
      true
    );
    // macOS Option+1 produces "¡"
    expect(matchesChord(makeEvt({ key: '¡', code: 'Digit1', altKey: true }), alt1, true)).toBe(
      true
    );
    // Plain Ctrl+Alt+Digit1 (Windows AltGr) must NOT match Alt+1
    expect(
      matchesChord(makeEvt({ key: '1', code: 'Digit1', ctrlKey: true, altKey: true }), alt1, false)
    ).toBe(false);
  });

  it('requires exact Ctrl and Meta modifiers', () => {
    const t = parseBinding('t')![0];
    expect(matchesChord(makeEvt({ key: 't', ctrlKey: true }), t, false)).toBe(false);
    expect(matchesChord(makeEvt({ key: 't', metaKey: true }), t, true)).toBe(false);
    expect(matchesChord(makeEvt({ key: 't', altKey: true }), t, false)).toBe(false);

    const modK = parseBinding('Mod+k')![0];
    expect(matchesChord(makeEvt({ key: 'k', ctrlKey: true }), modK, false)).toBe(true);
    expect(matchesChord(makeEvt({ key: 'k', metaKey: true }), modK, false)).toBe(false);
    expect(matchesChord(makeEvt({ key: 'k', metaKey: true }), modK, true)).toBe(true);
    expect(matchesChord(makeEvt({ key: 'k', ctrlKey: true }), modK, true)).toBe(false);
  });

  it('records chords cleanly including ? and Alt+digit', () => {
    expect(chordFromEvent(makeEvt({ key: 'Shift', shiftKey: true }), false)).toBeNull();
    expect(chordFromEvent(makeEvt({ key: '?', shiftKey: true }), false)).toBe('?');
    expect(chordFromEvent(makeEvt({ key: 'W', shiftKey: true }), false)).toBe('Shift+w');
    expect(chordFromEvent(makeEvt({ key: '¡', code: 'Digit1', altKey: true }), true)).toBe('Alt+1');
  });

  it('resolves overrides including empty array (unbound)', () => {
    const actions = [
      { id: 'a', defaultKeys: ['t'] },
      { id: 'b', defaultKeys: ['w', 'Shift+W'] }
    ];
    const resolved = resolveBindings(actions, {
      a: [],
      b: ['m']
    });
    expect(resolved.a).toEqual([]);
    expect(resolved.b).toEqual(['m']);
  });

  it('detects exact conflicts and prefix-vs-sequence conflicts', () => {
    const conflicts = findConflicts({
      a: ['g'],
      b: ['g d'],
      c: ['t'],
      d: ['t']
    });
    expect(conflicts).toHaveLength(2);
    expect(conflicts.some(c => c.kind === 'prefix' && c.binding === 'g')).toBe(true);
    expect(conflicts.some(c => c.kind === 'exact' && c.binding === 't')).toBe(true);
  });

  it('ships default KEY_ACTIONS with zero conflicts', () => {
    const resolved = resolveBindings(KEY_ACTIONS);
    expect(findConflicts(resolved)).toEqual([]);
  });

  it('produces valid WAI-ARIA aria-keyshortcuts and excludes sequences', () => {
    expect(toAriaKeyShortcuts(['Mod+k', 'ArrowLeft'], false)).toBe('Control+k ArrowLeft');
    expect(toAriaKeyShortcuts(['Mod+k'], true)).toBe('Meta+k');
    expect(toAriaKeyShortcuts(['Ctrl+Shift+r'], false)).toBe('Control+Shift+r');
    expect(toAriaKeyShortcuts(['g d', 'w'], false)).toBe('w');
    expect(toAriaKeyShortcuts(['g d'], false)).toBe('');
  });

  it('matches chords on platform for Obsidian conflict detection', () => {
    const modK = parseChord('Mod+k')!;
    const ctrlK = parseChord('Ctrl+k')!;
    const metaK = parseChord('Meta+k')!;
    expect(chordsMatchOnPlatform(modK, ctrlK, false)).toBe(true);
    expect(chordsMatchOnPlatform(modK, ctrlK, true)).toBe(false);
    expect(chordsMatchOnPlatform(modK, metaK, true)).toBe(true);
    expect(chordsMatchOnPlatform(parseChord('?')!, parseChord('Shift+?')!, false)).toBe(true);
    expect(chordsMatchOnPlatform(parseChord('w')!, parseChord('Shift+W')!, false)).toBe(false);
  });

  it('has non-empty en.json translations for every action and group label key', () => {
    const lookup = (dotted: string): unknown =>
      dotted
        .split('.')
        .reduce<unknown>(
          (acc, part) =>
            acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[part] : undefined,
          enLocale
        );

    for (const group of KEY_ACTION_GROUP_ORDER) {
      const key = KEY_ACTION_GROUP_LABEL_KEYS[group];
      const val = lookup(key);
      expect(typeof val).toBe('string');
      expect((val as string).trim().length).toBeGreaterThan(0);
    }

    for (const action of KEY_ACTIONS) {
      const val = lookup(action.labelKey);
      expect(typeof val).toBe('string');
      expect((val as string).trim().length).toBeGreaterThan(0);
    }
  });
});
