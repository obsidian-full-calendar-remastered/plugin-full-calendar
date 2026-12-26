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
  normalizeAllDaySlotBoolean,
  normalizeAllDaySlotMode,
  reconcileAllDaySlotLayers
} from '../calendar/CalendarViewConfigResolver';
import { isResourceTimelineView } from '../calendar/views/ViewRegistry';
import { sanitizePersistedGlobalSlotOptions } from '../calendar/calendarSlotConfig';

interface ObsidianSecretStorage {
  getSecret(key: string): string;
  setSecret(key: string, value: string): void;
}

interface ObsidianApp {
  secretStorage?: ObsidianSecretStorage;
}

declare const app: ObsidianApp;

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
function mergeWithDefaults(
  defaults: FullCalendarSettings,
  raw: LegacySettings
): FullCalendarSettings & { calendarSources: (CalendarInfo | GoogleSourceWithAuth)[] } & {
  googleAuth?: LegacyGoogleAuth;
} {
  const result: Record<string, unknown> = deepClone(defaults) as unknown as Record<string, unknown>;
  const rawRecord = raw as Record<string, unknown>;

  for (const [key, defaultVal] of Object.entries(defaults)) {
    const rawVal = rawRecord[key];
    if (rawVal === undefined || rawVal === null) {
      result[key] = deepClone(defaultVal);
    } else if (
      typeof defaultVal === 'object' &&
      defaultVal !== null &&
      !Array.isArray(defaultVal)
    ) {
      result[key] = {
        ...(deepClone(defaultVal) as Record<string, unknown>),
        ...(typeof rawVal === 'object' && rawVal !== null && !Array.isArray(rawVal) ? rawVal : {})
      };
    } else {
      result[key] = rawVal;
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

  // Ensure safe arrays
  result.calendarSources = raw.calendarSources || [];
  result.googleAccounts = raw.googleAccounts || [];
  result.microsoftAccounts = raw.microsoftAccounts || [];
  result.workspaces = raw.workspaces || [];
  result.categorySettings = raw.categorySettings || [];

  // Milestone sub-maps safety
  if (raw.milestones) {
    result.milestones = {
      counters: raw.milestones.counters || {},
      unlockedAt: raw.milestones.unlockedAt || {},
      shown: raw.milestones.shown || {}
    };
  } else {
    result.milestones = { counters: {}, unlockedAt: {}, shown: {} };
  }

  // Legacy task backlog fallback
  if (raw.caldavTaskInboxLastCalendarId && !raw.taskBacklogLastProviderId) {
    result.taskBacklogLastProviderId = raw.caldavTaskInboxLastCalendarId;
  }

  if (raw.googleAuth) {
    (result as { googleAuth?: LegacyGoogleAuth }).googleAuth = raw.googleAuth;
  }

  return result as unknown as FullCalendarSettings & {
    calendarSources: (CalendarInfo | GoogleSourceWithAuth)[];
  } & { googleAuth?: LegacyGoogleAuth };
}

// Accept unknown to force validation of shape when accessing.
export function migrateAndSanitizeSettings(settings: unknown): {
  settings: FullCalendarSettings;
  needsSave: boolean;
} {
  let needsSave = false;
  const raw = (settings as LegacySettings) || {};
  let newSettings = mergeWithDefaults(DEFAULT_SETTINGS, raw);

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
      if (w.allDaySlot === undefined && w.allDaySlotMode === undefined) {
        return w;
      }
      const wsMode = normalizeAllDaySlotMode(w.allDaySlotMode);
      const wsBool = normalizeAllDaySlotBoolean(w.allDaySlot);
      let nextSlot: boolean | undefined;
      let nextMode: typeof w.allDaySlotMode;
      if (wsBool === false || wsMode === 'hidden') {
        nextSlot = false;
        nextMode = 'hidden';
      } else if (wsMode === 'full' || wsMode === 'capped') {
        nextSlot = true;
        nextMode = wsMode;
      } else if (wsBool === true) {
        nextSlot = true;
        nextMode = undefined;
      } else {
        nextSlot = undefined;
        nextMode = undefined;
      }
      if (w.allDaySlot !== nextSlot || w.allDaySlotMode !== nextMode) {
        wsAllDayModified = true;
        const cloned = { ...w };
        if (nextSlot === undefined) {
          delete cloned.allDaySlot;
        } else {
          cloned.allDaySlot = nextSlot;
        }
        if (nextMode === undefined) {
          delete cloned.allDaySlotMode;
        } else {
          cloned.allDaySlotMode = nextMode;
        }
        return cloned;
      }
      return w;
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
      switch (source.type) {
        case 'local':
          source.name = source.directory;
          break;
        case 'dailynote':
          source.name = 'Daily Note';
          break;
        case 'journals':
          source.name = 'Journals';
          break;
        case 'ical':
          source.name = source.url;
          break;
        default:
          source.name = 'Unnamed Calendar';
          break;
      }
    }

    // Early Journals sources used the generic provider label as their instance name.
    // Preserve user-defined names, but make those legacy defaults distinguishable.
    if (
      source.type === 'journals' &&
      source.name === 'Journals' &&
      typeof source.journalId === 'string' &&
      source.journalId.length > 0
    ) {
      source.name = `Journals: ${source.journalId}`;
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
  // === END FINAL MIGRATION ===

  // MIGRATION 2: Ensure all calendar sources have a stable ID.
  const { updated, sources } = ensureCalendarIds(newSettings.calendarSources);
  if (updated) {
    needsSave = true;
  }
  newSettings.calendarSources = sources;

  // MIGRATION 3: Bi-directional keychain migration if secretStorage is supported
  if (typeof app !== 'undefined' && app.secretStorage) {
    const secretStorage = app.secretStorage;
    const getSecretKey = {
      googleRefreshToken: (id: string) =>
        `fcr-gcal-ref-${id.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
      googleAccessToken: (id: string) =>
        `fcr-gcal-acc-${id.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
      googleClientSecret: () => `fcr-gcal-custom-secret`,
      microsoftRefreshToken: (id: string) =>
        `fcr-ms-ref-${id.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
      microsoftAccessToken: (id: string) =>
        `fcr-ms-acc-${id.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
      caldavPassword: (id: string) =>
        `fcr-caldav-pwd-${id.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
      githubToken: () => `fcr-github-token`,
      agentApiKey: () => `fcr-agent-api-key`
    };

    const secretSlots: {
      key: string;
      get: () => string | null | undefined;
      set: (val: string | null) => void;
      cleared: string | null;
    }[] = [
      ...(newSettings.googleAccounts || []).flatMap(acc => [
        {
          key: getSecretKey.googleRefreshToken(acc.id),
          get: () => acc.refreshToken,
          set: (v: string | null) => {
            acc.refreshToken = v;
          },
          cleared: null
        },
        {
          key: getSecretKey.googleAccessToken(acc.id),
          get: () => acc.accessToken,
          set: (v: string | null) => {
            acc.accessToken = v;
          },
          cleared: null
        }
      ]),
      ...(newSettings.microsoftAccounts || []).flatMap(acc => [
        {
          key: getSecretKey.microsoftRefreshToken(acc.id),
          get: () => acc.refreshToken,
          set: (v: string | null) => {
            acc.refreshToken = v;
          },
          cleared: null
        },
        {
          key: getSecretKey.microsoftAccessToken(acc.id),
          get: () => acc.accessToken,
          set: (v: string | null) => {
            acc.accessToken = v;
          },
          cleared: null
        }
      ]),
      {
        key: getSecretKey.googleClientSecret(),
        get: () => newSettings.googleClientSecret,
        set: (v: string | null) => {
          newSettings.googleClientSecret = v ?? '';
        },
        cleared: ''
      },
      ...(newSettings.calendarSources || [])
        .filter(
          (s): s is Extract<typeof s, { type: 'caldav' | 'caldavtasks' }> =>
            s.type === 'caldav' || s.type === 'caldavtasks'
        )
        .map(source => ({
          key: getSecretKey.caldavPassword(source.id),
          get: () => source.password,
          set: (v: string | null) => {
            source.password = v ?? '';
          },
          cleared: ''
        })),
      {
        key: getSecretKey.githubToken(),
        get: () => newSettings.githubToken,
        set: (v: string | null) => {
          newSettings.githubToken = v;
        },
        cleared: null
      },
      {
        key: getSecretKey.agentApiKey(),
        get: () => newSettings.agent?.apiKey,
        set: (v: string | null) => {
          if (!newSettings.agent) {
            newSettings.agent = { ...DEFAULT_SETTINGS.agent };
          }
          newSettings.agent.apiKey = v ?? '';
        },
        cleared: ''
      }
    ];

    if (!newSettings.useLegacyPlaintextCredentials) {
      // --- Case A: Secure mode (migrate settings -> keychain) ---
      for (const slot of secretSlots) {
        const val = slot.get();
        if (val) {
          secretStorage.setSecret(slot.key, val);
          slot.set(slot.cleared);
          needsSave = true;
        }
      }
    } else {
      // --- Case B: Legacy mode (migrate keychain -> settings) ---
      for (const slot of secretSlots) {
        const stored = secretStorage.getSecret(slot.key);
        if (stored && stored !== '') {
          slot.set(stored);
          secretStorage.setSecret(slot.key, '');
          needsSave = true;
        }
      }
    }
  }

  // SANITIZATION 1: Correct initial view if timeline is disabled.
  newSettings = sanitizeInitialView(newSettings);

  return { settings: newSettings, needsSave };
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

/**
 * Sanitize initial view if timeline is disabled. Pure and UI-free aside from a Notice.
 */
export function sanitizeInitialView(settings: FullCalendarSettings): FullCalendarSettings {
  if (settings.enableAdvancedCategorization) {
    return settings;
  }

  let modified = false;
  let nextInitialView = settings.initialView;

  if (isResourceTimelineView(settings.initialView.desktop)) {
    nextInitialView = { ...nextInitialView, desktop: 'timeGridWeek' };
    modified = true;
  }
  if (isResourceTimelineView(settings.initialView.mobile)) {
    nextInitialView = { ...nextInitialView, mobile: 'timeGrid3Days' };
    modified = true;
  }

  let nextWorkspaces = settings.workspaces;
  if (Array.isArray(settings.workspaces)) {
    let workspaceModified = false;
    const sanitizedWorkspaces = settings.workspaces.map(w => {
      if (w.enableAdvancedCategorization === true) {
        return w;
      }
      const deskInvalid = isResourceTimelineView(w.defaultView?.desktop);
      const mobInvalid = isResourceTimelineView(w.defaultView?.mobile);
      if (!deskInvalid && !mobInvalid) {
        return w;
      }
      workspaceModified = true;
      return {
        ...w,
        defaultView: {
          ...w.defaultView,
          ...(deskInvalid && { desktop: 'timeGridWeek' }),
          ...(mobInvalid && { mobile: 'timeGrid3Days' })
        }
      };
    });
    if (workspaceModified) {
      nextWorkspaces = sanitizedWorkspaces;
      modified = true;
    }
  }

  if (modified) {
    showNotice(t('settings.utils.timelineDisabled'), 5000);
    return {
      ...settings,
      initialView: nextInitialView,
      workspaces: nextWorkspaces
    };
  }
  return settings;
}
