import type { App, Hotkey } from 'obsidian';
import {
  findAllObsidianConflicts,
  findObsidianConflictsForBinding,
  getEffectiveObsidianHotkeys,
  obsidianHotkeyToChord
} from './obsidianHotkeys';

function makeApp(opts: {
  commands?: Record<string, { id: string; name: string; hotkeys?: Hotkey[] }>;
  customKeys?: Record<string, Hotkey[]>;
  defaultKeys?: Record<string, Hotkey[]>;
}): App {
  return {
    commands: {
      commands: opts.commands ?? {}
    },
    hotkeyManager: {
      customKeys: opts.customKeys ?? {},
      defaultKeys: opts.defaultKeys ?? {}
    }
  } as unknown as App;
}

describe('obsidianHotkeys', () => {
  it('converts Obsidian Hotkey descriptors into normalized KeyChords', () => {
    expect(obsidianHotkeyToChord({ modifiers: ['Mod', 'Shift'], key: 'K' })).toEqual({
      mod: true,
      ctrl: false,
      alt: false,
      shift: true,
      meta: false,
      key: 'k'
    });
    expect(obsidianHotkeyToChord({ modifiers: [], key: '' })).toBeNull();
  });

  it('respects custom overrides and treats empty custom array as unbound', () => {
    const app = makeApp({
      commands: {
        'app:custom': { id: 'app:custom', name: 'Custom Cmd' },
        'app:unbound': { id: 'app:unbound', name: 'Unbound Cmd' },
        'app:default': { id: 'app:default', name: 'Default Cmd' }
      },
      customKeys: {
        'app:custom': [{ modifiers: [], key: 'w' }],
        'app:unbound': []
      },
      defaultKeys: {
        'app:custom': [{ modifiers: ['Mod'], key: 'x' }],
        'app:unbound': [{ modifiers: [], key: 'd' }],
        'app:default': [{ modifiers: ['Alt'], key: 'ArrowUp' }]
      }
    });

    const effective = getEffectiveObsidianHotkeys(app);
    expect(effective.map(e => e.commandId)).toEqual(['app:custom', 'app:default']);
    expect(findObsidianConflictsForBinding(app, 'd', false)).toEqual([]);
    expect(findObsidianConflictsForBinding(app, 'w', false)).toEqual([
      { commandId: 'app:custom', commandName: 'Custom Cmd', binding: 'w', matchKind: 'exact' }
    ]);
    expect(findObsidianConflictsForBinding(app, 'Alt+ArrowUp', false)).toHaveLength(1);
  });

  it('resolves Mod per platform and flags sequence prefix overlaps', () => {
    const app = makeApp({
      commands: {
        'editor:toggle': { id: 'editor:toggle', name: 'Toggle Thing' },
        'nav:go': { id: 'nav:go', name: 'Go Command' }
      },
      defaultKeys: {
        'editor:toggle': [{ modifiers: ['Ctrl'], key: 'p' }],
        'nav:go': [{ modifiers: [], key: 'g' }]
      }
    });

    // Mod+p matches Ctrl+p on Windows/Linux, not on macOS
    expect(findObsidianConflictsForBinding(app, 'Mod+p', false)).toHaveLength(1);
    expect(findObsidianConflictsForBinding(app, 'Mod+p', true)).toHaveLength(0);

    // 2-chord sequence "g d" flags prefix conflict with Obsidian's "g"
    expect(findObsidianConflictsForBinding(app, 'g d', false)).toEqual([
      { commandId: 'nav:go', commandName: 'Go Command', binding: 'g d', matchKind: 'prefix' }
    ]);
  });

  it('degrades gracefully when hotkeyManager or commands are absent', () => {
    const emptyApp = {} as App;
    expect(getEffectiveObsidianHotkeys(emptyApp)).toEqual([]);
    expect(findAllObsidianConflicts(emptyApp, { 'nav.today': ['t'] }, false)).toEqual({});
  });

  it('scans all resolved actions in findAllObsidianConflicts', () => {
    const app = makeApp({
      commands: {
        'app:go-prev': { id: 'app:go-prev', name: 'Navigate back' }
      },
      defaultKeys: {
        'app:go-prev': [{ modifiers: ['Alt'], key: 'ArrowLeft' }]
      }
    });

    const conflicts = findAllObsidianConflicts(
      app,
      {
        'nav.today': ['t'],
        'event.movePrevDay': ['Alt+ArrowLeft']
      },
      false
    );
    expect(conflicts['nav.today']).toBeUndefined();
    expect(conflicts['event.movePrevDay']).toEqual([
      {
        commandId: 'app:go-prev',
        commandName: 'Navigate back',
        binding: 'Alt+ArrowLeft',
        matchKind: 'exact'
      }
    ]);
  });
});
