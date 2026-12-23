/**
 * @file obsidianHotkeys.ts
 * @brief Detects overlaps between Full Calendar keyboard shortcuts and Obsidian global hotkeys.
 *
 * @description
 * Reads Obsidian's internal `hotkeyManager` (user-customized and default bindings) and
 * `commands` registry defensively via duck-typing so missing/changed internals degrade
 * gracefully without throwing.
 *
 * @license See LICENSE.md
 */

import type { App, Hotkey, Modifier } from 'obsidian';
import { chordsMatchOnPlatform, KeyChord, normalizeKeyName, parseBinding } from './keymap';

export interface ObsidianHotkeyConflict {
  commandId: string;
  commandName: string;
  binding: string;
  matchKind: 'exact' | 'prefix';
}

interface EffectiveObsidianHotkey {
  commandId: string;
  commandName: string;
  chord: KeyChord;
}

interface ObsidianCommandLike {
  id?: string;
  name?: string;
  hotkeys?: Hotkey[];
}

interface ObsidianHotkeyManagerLike {
  customKeys?: Record<string, Hotkey[] | undefined>;
  defaultKeys?: Record<string, Hotkey[] | undefined>;
  getHotkeys?: (id: string) => Hotkey[] | null | undefined;
  getDefaultHotkeys?: (id: string) => Hotkey[] | null | undefined;
}

interface ObsidianCommandsLike {
  commands?: Record<string, ObsidianCommandLike | undefined>;
  listCommands?: () => ObsidianCommandLike[];
}

interface AppWithHotkeys {
  hotkeyManager?: ObsidianHotkeyManagerLike;
  commands?: ObsidianCommandsLike;
}

/**
 * Converts an Obsidian `Hotkey` descriptor into a normalized `KeyChord`.
 * Returns `null` if the hotkey has no key.
 */
export function obsidianHotkeyToChord(hk: Hotkey): KeyChord | null {
  if (!hk || typeof hk.key !== 'string') return null;
  const key = normalizeKeyName(hk.key);
  if (!key) return null;

  const mods: readonly Modifier[] = Array.isArray(hk.modifiers) ? hk.modifiers : [];
  let mod = false;
  let ctrl = false;
  let alt = false;
  let shift = false;
  let meta = false;

  for (const m of mods) {
    if (m === 'Mod') mod = true;
    else if (m === 'Ctrl') ctrl = true;
    else if (m === 'Alt') alt = true;
    else if (m === 'Shift') shift = true;
    else if (m === 'Meta') meta = true;
  }

  return { mod, ctrl, alt, shift, meta, key };
}

/**
 * Collects all effective Obsidian global hotkeys (respecting user overrides and unbound `[]`).
 */
export function getEffectiveObsidianHotkeys(app: App): EffectiveObsidianHotkey[] {
  const internal = app as unknown as AppWithHotkeys;
  const hm = internal?.hotkeyManager;
  const cmdRegistry = internal?.commands;

  const commandMap = new Map<string, ObsidianCommandLike>();

  if (cmdRegistry?.commands && typeof cmdRegistry.commands === 'object') {
    for (const [id, cmd] of Object.entries(cmdRegistry.commands)) {
      if (cmd) commandMap.set(id, cmd);
    }
  } else if (typeof cmdRegistry?.listCommands === 'function') {
    for (const cmd of cmdRegistry.listCommands()) {
      if (cmd?.id) commandMap.set(cmd.id, cmd);
    }
  }

  const allIds = new Set<string>(commandMap.keys());
  if (hm?.customKeys && typeof hm.customKeys === 'object') {
    for (const id of Object.keys(hm.customKeys)) allIds.add(id);
  }
  if (hm?.defaultKeys && typeof hm.defaultKeys === 'object') {
    for (const id of Object.keys(hm.defaultKeys)) allIds.add(id);
  }

  const result: EffectiveObsidianHotkey[] = [];

  for (const commandId of allIds) {
    const cmd = commandMap.get(commandId);
    const commandName = cmd?.name || commandId;

    let custom: Hotkey[] | null | undefined;
    if (typeof hm?.getHotkeys === 'function') {
      custom = hm.getHotkeys(commandId);
    } else if (hm?.customKeys && Object.prototype.hasOwnProperty.call(hm.customKeys, commandId)) {
      custom = hm.customKeys[commandId];
    }

    let effectiveHotkeys: Hotkey[];
    if (Array.isArray(custom)) {
      // An explicit empty array means the user unbound the command in Obsidian.
      effectiveHotkeys = custom;
    } else {
      const defaults =
        (typeof hm?.getDefaultHotkeys === 'function'
          ? hm.getDefaultHotkeys(commandId)
          : undefined) ??
        hm?.defaultKeys?.[commandId] ??
        cmd?.hotkeys ??
        [];
      effectiveHotkeys = Array.isArray(defaults) ? defaults : [];
    }

    for (const hk of effectiveHotkeys) {
      const chord = obsidianHotkeyToChord(hk);
      if (chord) {
        result.push({ commandId, commandName, chord });
      }
    }
  }

  return result;
}

function findConflictsAgainstList(
  rawBindings: readonly string[],
  effectiveHotkeys: readonly EffectiveObsidianHotkey[],
  isMac: boolean
): ObsidianHotkeyConflict[] {
  if (effectiveHotkeys.length === 0 || rawBindings.length === 0) {
    return [];
  }

  const conflicts: ObsidianHotkeyConflict[] = [];
  const seen = new Set<string>();

  for (const rawBinding of rawBindings) {
    const parsed = parseBinding(rawBinding);
    if (!parsed || parsed.length === 0) continue;

    const firstChord = parsed[0];
    const matchKind: 'exact' | 'prefix' = parsed.length === 1 ? 'exact' : 'prefix';

    for (const entry of effectiveHotkeys) {
      if (chordsMatchOnPlatform(firstChord, entry.chord, isMac)) {
        const dedupeKey = `${entry.commandId}:${rawBinding}`;
        if (!seen.has(dedupeKey)) {
          seen.add(dedupeKey);
          conflicts.push({
            commandId: entry.commandId,
            commandName: entry.commandName,
            binding: rawBinding,
            matchKind
          });
        }
      }
    }
  }

  return conflicts;
}

/**
 * Finds Obsidian global hotkeys that conflict with a single candidate binding string.
 */
export function findObsidianConflictsForBinding(
  app: App,
  rawBinding: string,
  isMac: boolean
): ObsidianHotkeyConflict[] {
  const effective = getEffectiveObsidianHotkeys(app);
  return findConflictsAgainstList([rawBinding], effective, isMac);
}

/**
 * Scans Obsidian global hotkeys once and returns a map of actionId → conflicts.
 */
export function findAllObsidianConflicts(
  app: App,
  resolved: Record<string, string[]>,
  isMac: boolean
): Record<string, ObsidianHotkeyConflict[]> {
  const effective = getEffectiveObsidianHotkeys(app);
  const map: Record<string, ObsidianHotkeyConflict[]> = {};
  if (effective.length === 0) {
    return map;
  }

  for (const [actionId, bindings] of Object.entries(resolved)) {
    const found = findConflictsAgainstList(bindings, effective, isMac);
    if (found.length > 0) {
      map[actionId] = found;
    }
  }

  return map;
}
