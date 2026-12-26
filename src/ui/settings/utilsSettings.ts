import { showNotice } from '../../utils/showNotice';
/**
 * @file utils.ts
 * @brief Lightweight settings utilities that must be safe to import at plugin startup.
 * @license See LICENSE.md
 */

import {
  FullCalendarSettings,
  GoogleAccount,
  DEFAULT_SETTINGS,
  normalizeDateLinkNoteSource
} from '../../types/settings';
import { CalendarInfo, generateCalendarId } from '../../types/calendar_settings';
import { t } from '../../features/i18n/i18n';
import { deepClone } from '../../core/SettingsPersistence';
import {
  ARRAY_TOP_KEYS,
  computeTimelineViewFallbacks,
  reconcileWorkspaceAllDayFields,
  resolveDefaultCalendarSourceName,
  shouldUpgradeLegacyJournalsName
} from '../../core/settings/SettingsDomainRules';
import {
  ATOMIC_OBJECT_TOP_KEYS,
  applySettingsOperations
} from '../../core/settings/SettingsOperations';
import {
  CredentialStore,
  type SecretWriteIntent
} from '../../features/credentials/CredentialStore';
import { reconcileAllDaySlotLayers } from '../calendar/CalendarViewConfigResolver';
import { sanitizePersistedGlobalSlotOptions } from '../calendar/calendarSlotConfig';

/**
 * Performs all necessary migrations and sanitizations on a loaded settings object.
 * This function is pure and does not modify the plugin state directly.
 * @param settings The raw settings object loaded from data.json.
 * @returns An object containing the migrated settings and a flag indicating if they need to be saved.
 */
// Legacy shape support for migrations
type LegacyGoogleAuth = {
  refreshToken: string | null;
  accessToken: string | null;
  expiryDate: number | null;
};
type GoogleSourceWithAuth = Extract<CalendarInfo, { type: 'google' }> & { auth?: LegacyGoogleAuth };
type LegacySettings = Partial<FullCalendarSettings> & {
  calendarSources?: (CalendarInfo | GoogleSourceWithAuth)[];
  googleAuth?: LegacyGoogleAuth;
};

/**
 * Merges raw settings with DEFAULT_SETTINGS adhering to DRY and Open/Closed principles.
 * Primitives fall back to defaults, nested configuration objects are safely merged,
 * and arrays are initialized safely.
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

function deepMergeDefaults(
  defaultObj: Record<string, unknown>,
  rawObj: Record<string, unknown>,
  depth = 0
): Record<string, unknown> {
  const merged = deepClone(defaultObj);
  for (const [key, rawVal] of Object.entries(rawObj)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      continue;
    }
    const defVal = merged[key];
    if (rawVal === undefined) {
      merged[key] = undefined;
    } else if (
      isPlainObject(defVal) &&
      isPlainObject(rawVal) &&
      !(depth === 0 && ATOMIC_OBJECT_TOP_KEYS.has(key))
    ) {
      merged[key] = deepMergeDefaults(defVal, rawVal, depth + 1);
    } else {
      merged[key] = deepClone(rawVal);
    }
  }
  return merged;
}

/**
 * Merges raw settings with DEFAULT_SETTINGS adhering to DRY and Open/Closed principles.
 * Primitives fall back to defaults, nested configuration objects are deeply merged,
 * and arrays are validated safely without mutating `raw`.
 */
function mergeWithDefaults(
  defaults: FullCalendarSettings,
  raw: LegacySettings
): {
  settings: FullCalendarSettings & { calendarSources: (CalendarInfo | GoogleSourceWithAuth)[] } & {
    googleAuth?: LegacyGoogleAuth;
  };
  repaired: boolean;
} {
  let repaired = false;
  const result: Record<string, unknown> = deepClone(defaults) as unknown as Record<string, unknown>;
  const rawRecord = raw as Record<string, unknown>;

  for (const [key, defaultVal] of Object.entries(defaults)) {
    const rawVal = rawRecord[key];
    if (rawVal === undefined || rawVal === null) {
      result[key] = deepClone(defaultVal);
    } else if (isPlainObject(defaultVal)) {
      if (isPlainObject(rawVal)) {
        result[key] = ATOMIC_OBJECT_TOP_KEYS.has(key)
          ? deepClone(rawVal)
          : deepMergeDefaults(defaultVal, rawVal, 1);
      } else {
        result[key] = deepClone(defaultVal);
        repaired = true;
      }
    } else {
      result[key] = deepClone(rawVal);
    }
  }

  // Optional global slot options are omitted from DEFAULT_SETTINGS so defaults are not persisted.
  const sanitizedSlotOptions = sanitizePersistedGlobalSlotOptions({
    slotDuration: rawRecord.slotDuration,
    slotLabelInterval: rawRecord.slotLabelInterval,
    snapDuration: rawRecord.snapDuration
  });
  if (sanitizedSlotOptions.slotDuration !== undefined) {
    result.slotDuration = sanitizedSlotOptions.slotDuration;
  }
  if (sanitizedSlotOptions.slotLabelInterval !== undefined) {
    result.slotLabelInterval = sanitizedSlotOptions.slotLabelInterval;
  }
  if (sanitizedSlotOptions.snapDuration !== undefined) {
    result.snapDuration = sanitizedSlotOptions.snapDuration;
  }

  // Validate all array top-level keys without mutating raw input
  for (const arrKey of ARRAY_TOP_KEYS) {
    const rawArr = rawRecord[arrKey];
    if (rawArr === undefined || rawArr === null) {
      result[arrKey] = [];
    } else if (!Array.isArray(rawArr)) {
      result[arrKey] = [];
      repaired = true;
    }
  }

  // Milestone sub-maps safety
  if (isPlainObject(raw.milestones)) {
    result.milestones = {
      counters: isPlainObject(raw.milestones.counters) ? deepClone(raw.milestones.counters) : {},
      unlockedAt: isPlainObject(raw.milestones.unlockedAt)
        ? deepClone(raw.milestones.unlockedAt)
        : {},
      shown: isPlainObject(raw.milestones.shown) ? deepClone(raw.milestones.shown) : {}
    };
  } else {
    result.milestones = { counters: {}, unlockedAt: {}, shown: {} };
  }

  // Legacy task backlog fallback
  if (raw.caldavTaskInboxLastCalendarId && !raw.taskBacklogLastProviderId) {
    result.taskBacklogLastProviderId = raw.caldavTaskInboxLastCalendarId;
    repaired = true;
  }

  if (raw.googleAuth) {
    (result as { googleAuth?: LegacyGoogleAuth }).googleAuth = deepClone(raw.googleAuth);
  }

  return {
    settings: result as unknown as FullCalendarSettings & {
      calendarSources: (CalendarInfo | GoogleSourceWithAuth)[];
    } & { googleAuth?: LegacyGoogleAuth },
    repaired
  };
}

// Accept unknown to force validation of shape when accessing.
export function migrateAndSanitizeSettings(
  settings: unknown,
  options?: { deferSideEffects?: boolean }
): {
  settings: FullCalendarSettings;
  needsSave: boolean;
  secretWrites: SecretWriteIntent[];
  notices: string[];
} {
  let needsSave = false;
  const notices: string[] = [];
  const raw = (isPlainObject(settings) ? settings : {}) as LegacySettings;
  const merged = mergeWithDefaults(DEFAULT_SETTINGS, raw);
  let newSettings = merged.settings;
  if (merged.repaired) {
    needsSave = true;
  }

  // Migrate legacy `allDaySlot` boolean before DEFAULT_SETTINGS.allDaySlotMode masks it.
  const rawRecord = (settings && typeof settings === 'object' ? settings : {}) as Record<
    string,
    unknown
  >;
  const newSettingsRecord = newSettings as unknown as Record<string, unknown>;
  for (const key of ['slotDuration', 'slotLabelInterval', 'snapDuration'] as const) {
    const hadKey =
      Object.prototype.hasOwnProperty.call(rawRecord, key) && rawRecord[key] !== undefined;
    const hasKey =
      Object.prototype.hasOwnProperty.call(newSettingsRecord, key) &&
      newSettingsRecord[key] !== undefined;
    if (hadKey !== hasKey || (hasKey && rawRecord[key] !== newSettingsRecord[key])) {
      needsSave = true;
    }
  }
  const reconciledGlobalAllDay = reconcileAllDaySlotLayers({
    allDaySlot: rawRecord.allDaySlot,
    allDaySlotMode: rawRecord.allDaySlotMode
  });
  if (
    newSettings.allDaySlot !== reconciledGlobalAllDay.allDaySlot ||
    newSettings.allDaySlotMode !== reconciledGlobalAllDay.allDaySlotMode
  ) {
    newSettings.allDaySlot = reconciledGlobalAllDay.allDaySlot;
    newSettings.allDaySlotMode = reconciledGlobalAllDay.allDaySlotMode;
    if (rawRecord.allDaySlot !== undefined || rawRecord.allDaySlotMode !== undefined) {
      needsSave = true;
    }
  }

  if (Array.isArray(newSettings.workspaces)) {
    let wsAllDayModified = false;
    const nextWorkspaces = newSettings.workspaces.map(w => {
      const reconciled = reconcileWorkspaceAllDayFields(w);
      if (!reconciled.changed) {
        return w;
      }
      wsAllDayModified = true;
      const cloned = { ...w };
      if (reconciled.allDaySlot === undefined) {
        delete cloned.allDaySlot;
      } else {
        cloned.allDaySlot = reconciled.allDaySlot;
      }
      if (reconciled.allDaySlotMode === undefined) {
        delete cloned.allDaySlotMode;
      } else {
        cloned.allDaySlotMode = reconciled.allDaySlotMode;
      }
      return cloned;
    });
    if (wsAllDayModified) {
      newSettings.workspaces = nextWorkspaces;
      needsSave = true;
    }
  }

  const dateLinkNoteSource = normalizeDateLinkNoteSource(newSettings.dateLinkNoteSource);
  // Compare by content, not key order, so a valid hand-edited value does not trigger a save.
  const canonical = (value: unknown): string =>
    JSON.stringify(
      value && typeof value === 'object'
        ? Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
        : value
    );
  if (canonical(dateLinkNoteSource) !== canonical(newSettings.dateLinkNoteSource)) {
    newSettings.dateLinkNoteSource = dateLinkNoteSource;
    needsSave = true;
  }

  // Migrate the initial Journals integration, which used a Daily Note source
  // discriminator plus a provider flag, to the first-class Journals source type.
  newSettings.calendarSources = newSettings.calendarSources.map(source => {
    if (source.type !== 'dailynote' || source.provider !== 'journals' || !source.journalId) {
      return source;
    }
    needsSave = true;
    const { provider: _legacyProvider, ...rest } = source;
    return { ...rest, type: 'journals' } as CalendarInfo;
  });

  // MIGRATION 0: Ensure all sources have a `name`.
  newSettings.calendarSources.forEach(source => {
    if (!('name' in source) || !source.name) {
      needsSave = true;
      source.name = resolveDefaultCalendarSourceName(source);
    }

    // Early Journals sources used the generic provider label as their instance name.
    // Preserve user-defined names, but make those legacy defaults distinguishable.
    if (shouldUpgradeLegacyJournalsName(source)) {
      source.name = resolveDefaultCalendarSourceName(source);
      needsSave = true;
    }
  });

  // Ensure googleAccounts array exists for the migration
  // googleAccounts already defaulted above

  // MIGRATION 1: Global googleAuth to source-specific auth (from previous work, can be removed or kept for safety)
  const globalGoogleAuth = raw.googleAuth || null;
  if (globalGoogleAuth) {
    // This logic is technically superseded by the next migration,
    // but we can leave it for robustness during the transition.
    newSettings.calendarSources.forEach(s => {
      if (s.type === 'google' && !('googleAccountId' in s) && !(s as GoogleSourceWithAuth).auth) {
        (s as GoogleSourceWithAuth).auth = globalGoogleAuth;
      }
    });
  }

  // === FINAL MIGRATION: Move embedded auth to centralized googleAccounts ===
  const refreshTokenToAccountId = new Map<string, string>();
  newSettings.calendarSources.forEach(source => {
    if (
      source.type === 'google' &&
      (source as GoogleSourceWithAuth).auth &&
      !source.googleAccountId
    ) {
      needsSave = true;
      const refreshToken = (source as GoogleSourceWithAuth).auth?.refreshToken;
      if (refreshToken) {
        if (refreshTokenToAccountId.has(refreshToken)) {
          const existingAccountId = refreshTokenToAccountId.get(refreshToken);
          if (existingAccountId) {
            source.googleAccountId = existingAccountId;
          }
        } else {
          const sourceAuth = (source as GoogleSourceWithAuth).auth;
          if (sourceAuth) {
            const newAccountId = `gcal_${Math.random().toString(36).slice(2, 11)}`;
            const newAccount: GoogleAccount = {
              id: newAccountId,
              email: 'Migrated Account',
              ...sourceAuth
            };
            newSettings.googleAccounts.push(newAccount);
            refreshTokenToAccountId.set(refreshToken, newAccountId);
            source.googleAccountId = newAccountId;
          }
        }
      }
      delete (source as GoogleSourceWithAuth).auth;
    }
  });
  // global googleAuth removed implicitly by not copying it forward
  if (Object.prototype.hasOwnProperty.call(rawRecord, 'googleAuth')) {
    needsSave = true;
  }
  // === END FINAL MIGRATION ===

  // MIGRATION 2: Ensure all calendar sources have a stable ID.
  const { updated, sources } = ensureCalendarIds(newSettings.calendarSources);
  if (updated) {
    needsSave = true;
  }
  newSettings.calendarSources = sources;

  // Clean up orphaned calendar / workspace references on startup load
  const activeSourceIds = new Set(newSettings.calendarSources.map(s => s.id));
  if (newSettings.defaultCalendarId && !activeSourceIds.has(newSettings.defaultCalendarId)) {
    newSettings.defaultCalendarId = null;
    needsSave = true;
  }
  if (
    newSettings.activeWorkspace &&
    !newSettings.workspaces.some(w => w.id === newSettings.activeWorkspace)
  ) {
    newSettings.activeWorkspace = null;
    needsSave = true;
  }
  if (Array.isArray(newSettings.workspaces) && newSettings.workspaces.length > 0) {
    newSettings.workspaces = newSettings.workspaces.map(ws => {
      let wsChanged = false;
      const cloned = { ...ws };
      if (cloned.defaultCalendarId && !activeSourceIds.has(cloned.defaultCalendarId)) {
        delete cloned.defaultCalendarId;
        wsChanged = true;
      }
      if (Array.isArray(cloned.visibleCalendars) && cloned.visibleCalendars.length > 0) {
        const filtered = cloned.visibleCalendars.filter(id => activeSourceIds.has(id));
        if (filtered.length !== cloned.visibleCalendars.length) {
          if (filtered.length === 0) {
            delete cloned.visibleCalendars;
          } else {
            cloned.visibleCalendars = filtered;
          }
          wsChanged = true;
        }
      }
      if (wsChanged) {
        needsSave = true;
      }
      return wsChanged ? cloned : ws;
    });
  }
  if (
    newSettings.activityWatch?.targetCalendarId &&
    !activeSourceIds.has(newSettings.activityWatch.targetCalendarId)
  ) {
    newSettings.activityWatch = { ...newSettings.activityWatch, targetCalendarId: '' };
    needsSave = true;
  }
  if (
    newSettings.taskBacklogLastProviderId &&
    !activeSourceIds.has(newSettings.taskBacklogLastProviderId)
  ) {
    newSettings.taskBacklogLastProviderId = '';
    needsSave = true;
  }
  if (
    newSettings.caldavTaskInboxLastCalendarId &&
    !activeSourceIds.has(newSettings.caldavTaskInboxLastCalendarId)
  ) {
    newSettings.caldavTaskInboxLastCalendarId = '';
    needsSave = true;
  }

  // MIGRATION 3: Bi-directional keychain migration via shared CredentialStore planner
  const migration = CredentialStore.planCredentialModeMigration(newSettings);
  const secretWrites: SecretWriteIntent[] = [...migration.secretWrites];
  if (migration.ops.length > 0) {
    const migResult = applySettingsOperations(newSettings, migration.ops);
    newSettings = migResult.state;
    needsSave = true;
  }

  // SANITIZATION 1: Correct initial view if timeline is disabled.
  const sanitizedView = sanitizeInitialViewPure(newSettings);
  newSettings = sanitizedView.settings;
  if (sanitizedView.changed) {
    needsSave = true;
    notices.push(...sanitizedView.notices);
  }

  if (!options?.deferSideEffects) {
    CredentialStore.applySecretWrites(secretWrites);
    for (const notice of notices) {
      showNotice(notice, 5000);
    }
  }

  return { settings: newSettings, needsSave, secretWrites, notices };
}

/**
 * Ensure each calendar source has a stable id. Pure and UI-free.
 */
export function ensureCalendarIds(sources: unknown[]): {
  updated: boolean;
  sources: CalendarInfo[];
} {
  let updated = false;
  const existingIds: string[] = (sources as { id?: string }[])
    .map(s => s.id)
    .filter((id): id is string => !!id);
  const updatedSources = (
    sources as (CalendarInfo | { id?: string; type: CalendarInfo['type'] })[]
  ).map(source => {
    if (!('id' in source) || !source.id) {
      updated = true;
      const newId = generateCalendarId((source as CalendarInfo).type, existingIds);
      existingIds.push(newId);
      return { ...source, id: newId };
    }
    return source;
  });
  return { updated, sources: updatedSources as CalendarInfo[] };
}

function sanitizeInitialViewPure(settings: FullCalendarSettings): {
  settings: FullCalendarSettings;
  changed: boolean;
  notices: string[];
} {
  const fallback = computeTimelineViewFallbacks(settings);
  if (!fallback.changed) {
    return { settings, changed: false, notices: [] };
  }

  const nextInitialView =
    fallback.nextDesktop || fallback.nextMobile
      ? {
          ...settings.initialView,
          ...(fallback.nextDesktop ? { desktop: fallback.nextDesktop } : {}),
          ...(fallback.nextMobile ? { mobile: fallback.nextMobile } : {})
        }
      : settings.initialView;

  let nextWorkspaces = settings.workspaces;
  if (fallback.workspacePatches.length > 0 && Array.isArray(settings.workspaces)) {
    const patchMap = new Map(fallback.workspacePatches.map(p => [p.id, p.defaultView]));
    nextWorkspaces = settings.workspaces.map(w => {
      const patch = patchMap.get(w.id);
      return patch ? { ...w, defaultView: patch } : w;
    });
  }

  return {
    settings: {
      ...settings,
      initialView: nextInitialView,
      workspaces: nextWorkspaces
    },
    changed: true,
    notices: [t('settings.utils.timelineDisabled')]
  };
}

/**
 * Sanitize initial view if timeline is disabled. Pure and UI-free aside from a Notice.
 */
export function sanitizeInitialView(settings: FullCalendarSettings): FullCalendarSettings {
  const result = sanitizeInitialViewPure(settings);
  for (const notice of result.notices) {
    showNotice(notice, 5000);
  }
  return result.settings;
}
