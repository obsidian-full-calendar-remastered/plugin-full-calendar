/**
 * @file keyboardSettings.ts
 * @brief Single source of truth for reading, persisting, and broadcasting keyboard settings.
 *
 * @license See LICENSE.md
 */

import { Platform } from 'obsidian';
import { PluginState } from '../../core/PluginState';
import { DEFAULT_SETTINGS, FullCalendarSettings, KeyboardSettings } from '../../types/settings';

/** Minimum viewport width (px) considered a desktop/laptop screen for keyboard shortcuts. */
export const KEYBOARD_DESKTOP_MIN_VIEWPORT_WIDTH = 1024;

/**
 * Returns `true` when running on a mobile phone or tablet platform where hardware keyboards
 * are normally absent.
 */
export function isMobileOrTabletPlatform(): boolean {
  return Boolean(Platform?.isMobile || Platform?.isPhone || Platform?.isTablet);
}

/**
 * Returns `true` only on desktop/laptop environments with a physical-keyboard-sized viewport.
 * Automatically returns `false` on phones, tablets, touch-only devices, and sub-1024px viewports.
 */
export function isDesktopKeyboardEnvironment(win?: Window | null): boolean {
  if (isMobileOrTabletPlatform()) {
    return false;
  }

  const targetWin = win ?? (typeof window !== 'undefined' ? window : null);
  if (targetWin) {
    if (
      typeof targetWin.innerWidth === 'number' &&
      targetWin.innerWidth > 0 &&
      targetWin.innerWidth < KEYBOARD_DESKTOP_MIN_VIEWPORT_WIDTH
    ) {
      return false;
    }
    if (
      typeof targetWin.matchMedia === 'function' &&
      targetWin.matchMedia('(pointer: coarse) and (hover: none)').matches
    ) {
      return false;
    }
  }

  return true;
}

/**
 * Returns `true` when keyboard shortcuts should be active for the given window/settings.
 */
export function areKeyboardShortcutsActive(
  settings?: Partial<FullCalendarSettings>,
  win?: Window | null
): boolean {
  return isDesktopKeyboardEnvironment(win) && getKeyboardSettings(settings).enabled;
}

/**
 * Returns `true` when on-screen keyboard badges should be visible for the given window/settings.
 */
export function areKeyboardHintsVisible(
  settings?: Partial<FullCalendarSettings>,
  win?: Window | null
): boolean {
  const kbd = getKeyboardSettings(settings);
  return isDesktopKeyboardEnvironment(win) && kbd.enabled && kbd.showHints;
}

export interface KeyboardSettingsListener {
  onKeyboardSettingsChanged(): void;
}

const listeners = new Set<KeyboardSettingsListener>();

/**
 * Returns a normalized view of keyboard settings merged with defaults.
 * Safe when reading legacy or partially populated `data.json`.
 */
export function getKeyboardSettings(settings?: Partial<FullCalendarSettings>): KeyboardSettings {
  let source: Partial<FullCalendarSettings> | undefined = settings;
  if (!source) {
    try {
      source = PluginState.getSettings();
    } catch {
      source = undefined;
    }
  }
  const raw = source?.keyboard;
  const overrides: Record<string, string[]> = {};
  if (raw?.overrides && typeof raw.overrides === 'object') {
    for (const [actionId, bindings] of Object.entries(raw.overrides)) {
      if (Array.isArray(bindings)) {
        overrides[actionId] = bindings.filter((b): b is string => typeof b === 'string');
      }
    }
  }
  return {
    enabled: typeof raw?.enabled === 'boolean' ? raw.enabled : DEFAULT_SETTINGS.keyboard.enabled,
    showHints:
      typeof raw?.showHints === 'boolean' ? raw.showHints : DEFAULT_SETTINGS.keyboard.showHints,
    overrides
  };
}

/**
 * Registers a live listener (e.g. KeyboardController) notified whenever keyboard settings change.
 */
export function registerKeyboardController(listener: KeyboardSettingsListener): void {
  listeners.add(listener);
}

/**
 * Unregisters a previously registered listener.
 */
export function unregisterKeyboardController(listener: KeyboardSettingsListener): void {
  listeners.delete(listener);
}

/**
 * Broadcasts keyboard settings changes to all registered controllers without re-rendering calendars.
 */
export function notifyKeyboardSettingsChanged(): void {
  for (const listener of listeners) {
    try {
      listener.onKeyboardSettingsChanged();
    } catch (err) {
      console.error('Full Calendar: Failed to notify keyboard listener', err);
    }
  }
}

/**
 * Mutates `settings.keyboard`, persists via `persistData()` (avoiding the `settings-updated`
 * cascade and full calendar re-renders), and notifies live keyboard controllers.
 */
export async function updateKeyboardSettings(
  mutator: (keyboard: KeyboardSettings) => void
): Promise<KeyboardSettings> {
  const settings = PluginState.getSettings();
  const next = getKeyboardSettings(settings);
  mutator(next);
  settings.keyboard = next;
  notifyKeyboardSettingsChanged();
  await PluginState.persistData();
  return next;
}
