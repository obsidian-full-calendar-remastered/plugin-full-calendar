/**
 * @file keyboardSettings.ts
 * @brief Single source of truth for reading, persisting, and broadcasting keyboard settings.
 *
 * @license See LICENSE.md
 */

import { PluginState } from '../../core/PluginState';
import { DEFAULT_SETTINGS, FullCalendarSettings, KeyboardSettings } from '../../types/settings';

export interface KeyboardSettingsListener {
  onKeyboardSettingsChanged(): void;
}

const listeners = new Set<KeyboardSettingsListener>();

/**
 * Returns a normalized view of keyboard settings merged with defaults.
 * Safe when reading legacy or partially populated `data.json`.
 */
export function getKeyboardSettings(settings?: Partial<FullCalendarSettings>): KeyboardSettings {
  const source = settings ?? PluginState.getSettings();
  const raw = source.keyboard;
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
