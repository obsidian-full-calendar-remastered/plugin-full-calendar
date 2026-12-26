/**
 * @file SettingsInvariants.ts
 * @brief Pure targeted per-slice validation, invariants, impact classification, and deep secret redaction.
 *
 * Zero side effects: returns declarative `notices` and `secretWrites` intents executed
 * strictly after `SettingsStore` commits the new state.
 *
 * @license See LICENSE.md
 */

import { t } from '../../features/i18n/i18n';
import {
  DEFAULT_SETTINGS,
  normalizeDateLinkNoteSource,
  type FullCalendarSettings,
  type WorkspaceSettings
} from '../../types/settings';
import { generateCalendarId, type CalendarInfo } from '../../types/calendar_settings';
import {
  normalizeAllDaySlotMode,
  reconcileAllDaySlotLayers
} from '../../ui/calendar/CalendarViewConfigResolver';
import { sanitizePersistedGlobalSlotOptions } from '../../ui/calendar/calendarSlotConfig';
import {
  CredentialStore,
  SECRET_STORAGE_KEYS,
  type SecretWriteIntent
} from '../../features/credentials/CredentialStore';
import {
  ARRAY_TOP_KEYS,
  SettingsValidationError,
  computeTimelineViewFallbacks,
  reconcileWorkspaceAllDayFields,
  resolveDefaultCalendarSourceName,
  shouldUpgradeLegacyJournalsName,
  validateBusinessHoursBounds,
  validateSlotTimeBounds,
  validateVisibleWeekdays
} from './SettingsDomainRules';
import {
  SettingsOps,
  applySettingsOperations,
  areSettingValuesEqual,
  diffSettingsTrees,
  formatSettingsPath,
  type ApplyOperationsResult,
  type SettingsDiffEntry,
  type SettingsOperation
} from './SettingsOperations';

export { SettingsValidationError };

export interface SettingsImpactClassification {
  readonly isSilentOnly: boolean;
  readonly sourcesStructuralChanged: boolean;
  readonly sourcesCosmeticChanged: boolean;
  readonly viewConfigChanged: boolean;
  readonly localServerChanged: boolean;
  readonly activityWatchTimerChanged: boolean;
}

const URL_USERINFO_RE = /(https?:\/\/)([^/\s:@]+:[^/\s@]+)@/gi;

function scrubUrlUserinfo(str: string): string {
  return str.replace(URL_USERINFO_RE, '$1[REDACTED]@');
}

const SILENT_TOP_KEYS = new Set<string>([
  'milestones',
  'keyboard',
  'sidebarConfig',
  'currentVersion',
  'lastSystemTimezone',
  'lastMonthlyMilestonesGeneratedMonth',
  'lastMonthlyMilestonesCheckDate',
  'availabilityGistId',
  'taskBacklogLastProviderId',
  'caldavTaskInboxLastCalendarId'
]);

/**
 * Settings that actually alter cached `OFCEvent` payloads in `EventCache` / `EventEnhancer`.
 * Pure UI/CSS/FullCalendar options (`weekNumbers`, `weatherHide`, `slotMinTime`, cosmetic
 * calendar `name`/`color`, etc.) are applied live via `'full-calendar:settings-updated'`
 * without triggering a full local + remote `EventCache.populate()`.
 */
const CACHE_REPOPULATE_TOP_KEYS = new Set<string>([
  'enableAdvancedCategorization',
  'categorySettings',
  'displayTimezone',
  'activeWorkspace',
  'workspaces'
]);

const ACTIVITY_WATCH_TIMER_FIELDS = new Set<string>([
  'enabled',
  'autoSyncEnabled',
  'syncStrategy',
  'autoSyncIntervalMins'
]);

const SENSITIVE_TOP_KEYS = new Set<string>([
  'googleClientSecret',
  'githubToken',
  'apiTokens',
  'authorizedTokens'
]);

const SENSITIVE_LEAF_KEYS = new Set<string>(['password', 'refreshToken', 'accessToken', 'apiKey']);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

function reconcileWorkspaceAllDayOp(ws: WorkspaceSettings): SettingsOperation | null {
  const reconciled = reconcileWorkspaceAllDayFields(ws);
  if (!reconciled.changed) {
    return null;
  }
  const patch: Partial<WorkspaceSettings> = {};
  const unsetKeys: (keyof WorkspaceSettings)[] = [];
  if (reconciled.allDaySlot === undefined) {
    unsetKeys.push('allDaySlot');
  } else {
    patch.allDaySlot = reconciled.allDaySlot;
  }
  if (reconciled.allDaySlotMode === undefined) {
    unsetKeys.push('allDaySlotMode');
  } else {
    patch.allDaySlotMode = reconciled.allDaySlotMode;
  }
  return SettingsOps.patchById('workspaces', ws.id, patch, unsetKeys);
}

function extractTouchedCollectionIds(
  diffs: readonly SettingsDiffEntry[],
  topKey: string
): Set<string> {
  const ids = new Set<string>();
  for (const diff of diffs) {
    if (diff.segments[0] === topKey && diff.segments[1]?.startsWith('id=')) {
      ids.add(diff.segments[1].slice(3));
    }
  }
  return ids;
}

function resolveAddressableValue(
  state: FullCalendarSettings,
  segments: readonly string[]
): { found: boolean; value: unknown } {
  const root = state as unknown as Record<string, unknown>;
  let cur: unknown = root;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (Array.isArray(cur) && (seg.startsWith('id=') || seg.startsWith('name='))) {
      const eqIdx = seg.indexOf('=');
      const keyField = seg.slice(0, eqIdx);
      const keyVal = seg.slice(eqIdx + 1);
      const match = cur.find(entry => isPlainRecord(entry) && entry[keyField] === keyVal) as
        Record<string, unknown> | undefined;
      if (!match) {
        return { found: true, value: undefined };
      }
      cur = match;
      continue;
    }
    if (!isPlainRecord(cur) || !Object.prototype.hasOwnProperty.call(cur, seg)) {
      return { found: true, value: undefined };
    }
    cur = cur[seg];
  }
  return { found: true, value: cur };
}

function isDescendantPath(ancestor: readonly string[], candidate: readonly string[]): boolean {
  if (candidate.length <= ancestor.length) {
    return false;
  }
  for (let i = 0; i < ancestor.length; i++) {
    if (ancestor[i] !== candidate[i]) {
      return false;
    }
  }
  return true;
}

function foldNetDiffs(
  baseDiffs: readonly SettingsDiffEntry[],
  extraDiffs: readonly SettingsDiffEntry[],
  prevState: FullCalendarSettings,
  finalState: FullCalendarSettings
): SettingsDiffEntry[] {
  const combined = extraDiffs.length > 0 ? [...baseDiffs, ...extraDiffs] : [...baseDiffs];
  if (combined.length === 0) {
    return [];
  }
  const byPath = new Map<string, SettingsDiffEntry>();
  for (const diff of combined) {
    const existing = byPath.get(diff.path);
    if (existing) {
      byPath.set(diff.path, {
        path: existing.path,
        segments: existing.segments,
        before: existing.before,
        after: diff.after
      });
    } else {
      byPath.set(diff.path, diff);
    }
  }

  const entries = Array.from(byPath.values());
  const nonDescendantEntries = entries.filter(entry => {
    return !entries.some(
      other => other.path !== entry.path && isDescendantPath(other.segments, entry.segments)
    );
  });

  const netDiffs: SettingsDiffEntry[] = [];
  for (const entry of nonDescendantEntries) {
    const resolvedPrev = resolveAddressableValue(prevState, entry.segments);
    const resolvedFinal = resolveAddressableValue(finalState, entry.segments);
    const before = resolvedPrev.found ? resolvedPrev.value : entry.before;
    const after = resolvedFinal.found ? resolvedFinal.value : entry.after;
    if (entry.segments.length === 1) {
      const k = entry.segments[0];
      const prevRec = prevState as unknown as Record<string, unknown>;
      const finalRec = finalState as unknown as Record<string, unknown>;
      if (areSettingValuesEqual(prevRec[k], finalRec[k])) {
        continue;
      }
      netDiffs.push({
        path: entry.path,
        segments: entry.segments,
        before: prevRec[k],
        after: finalRec[k]
      });
    } else {
      if (areSettingValuesEqual(before, after)) {
        continue;
      }
      netDiffs.push({
        path: entry.path,
        segments: entry.segments,
        before,
        after
      });
    }
  }
  return netDiffs;
}

/**
 * Validates and applies targeted invariants ONLY for top-level slices touched by `candidate`.
 * Pure: returns declarative `notices` and `secretWrites` to be executed after commit.
 */
export function applySurgicalInvariants(
  prevState: FullCalendarSettings,
  candidate: ApplyOperationsResult<FullCalendarSettings>,
  baseOps: readonly SettingsOperation[]
): {
  readonly state: FullCalendarSettings;
  readonly ops: readonly SettingsOperation[];
  readonly changed: boolean;
  readonly changedTopKeys: ReadonlySet<string>;
  readonly diffs: readonly SettingsDiffEntry[];
  readonly notices: readonly string[];
  readonly secretWrites: readonly SecretWriteIntent[];
} {
  if (!candidate.changed) {
    return {
      state: candidate.state,
      ops: baseOps,
      changed: false,
      changedTopKeys: candidate.changedTopKeys,
      diffs: candidate.diffs,
      notices: [],
      secretWrites: []
    };
  }

  const next = candidate.state;
  const touched = candidate.changedTopKeys;
  const extraOps: SettingsOperation[] = [];
  const notices: string[] = [];
  const secretWrites: SecretWriteIntent[] = [];

  // 0. Structural type guards on touched top-level slices
  for (const key of ARRAY_TOP_KEYS) {
    if (touched.has(key) && !Array.isArray(next[key])) {
      throw new SettingsValidationError(`${key} must be an array.`);
    }
  }
  if (touched.has('initialView')) {
    if (
      !isPlainRecord(next.initialView) ||
      typeof next.initialView.desktop !== 'string' ||
      typeof next.initialView.mobile !== 'string'
    ) {
      throw new SettingsValidationError('initialView must have string desktop and mobile fields.');
    }
  }
  if (touched.has('localServerPort')) {
    if (
      typeof next.localServerPort !== 'number' ||
      !Number.isInteger(next.localServerPort) ||
      next.localServerPort < 1024 ||
      next.localServerPort > 65535
    ) {
      throw new SettingsValidationError(
        'localServerPort must be an integer between 1024 and 65535.'
      );
    }
  }

  // 1. Validate & normalize global time range when touched
  if (touched.has('slotMinTime') || touched.has('slotMaxTime')) {
    const effectiveMin = next.slotMinTime ?? '00:00';
    const effectiveMax = next.slotMaxTime ?? '24:00';
    const { normalizedMin, normalizedMax } = validateSlotTimeBounds(
      effectiveMin,
      effectiveMax,
      'Global settings'
    );
    if (normalizedMin !== undefined && normalizedMin !== next.slotMinTime) {
      extraOps.push(SettingsOps.set('slotMinTime', normalizedMin));
    }
    if (normalizedMax !== undefined && normalizedMax !== next.slotMaxTime) {
      extraOps.push(SettingsOps.set('slotMaxTime', normalizedMax));
    }
  }

  // 2. Validate global visible days when touched
  if (touched.has('weekends') || touched.has('hiddenDays')) {
    validateVisibleWeekdays(next.weekends, next.hiddenDays, 'Global settings');
  }

  // 2b. Validate global businessHours and availabilityDefaultTimeRange when touched
  if (touched.has('businessHours') && next.businessHours) {
    const { normalizedStart, normalizedEnd } = validateBusinessHoursBounds(
      next.businessHours.startTime,
      next.businessHours.endTime,
      'Global businessHours'
    );
    if (normalizedStart !== next.businessHours.startTime) {
      extraOps.push(SettingsOps.set(['businessHours', 'startTime'], normalizedStart));
    }
    if (normalizedEnd !== next.businessHours.endTime) {
      extraOps.push(SettingsOps.set(['businessHours', 'endTime'], normalizedEnd));
    }
  }
  if (touched.has('availabilityDefaultTimeRange') && next.availabilityDefaultTimeRange) {
    const { normalizedStart, normalizedEnd } = validateBusinessHoursBounds(
      next.availabilityDefaultTimeRange.startTime,
      next.availabilityDefaultTimeRange.endTime,
      'Availability default time range'
    );
    if (normalizedStart !== next.availabilityDefaultTimeRange.startTime) {
      extraOps.push(
        SettingsOps.set(['availabilityDefaultTimeRange', 'startTime'], normalizedStart)
      );
    }
    if (normalizedEnd !== next.availabilityDefaultTimeRange.endTime) {
      extraOps.push(SettingsOps.set(['availabilityDefaultTimeRange', 'endTime'], normalizedEnd));
    }
  }

  // 3. Sanitize optional global slot durations when touched
  if (
    touched.has('slotDuration') ||
    touched.has('slotLabelInterval') ||
    touched.has('snapDuration')
  ) {
    const sanitized = sanitizePersistedGlobalSlotOptions({
      slotDuration: next.slotDuration,
      slotLabelInterval: next.slotLabelInterval,
      snapDuration: next.snapDuration
    });
    for (const key of ['slotDuration', 'slotLabelInterval', 'snapDuration'] as const) {
      if (next[key] !== sanitized[key]) {
        extraOps.push(
          sanitized[key] === undefined
            ? SettingsOps.unset(key)
            : SettingsOps.set(key, sanitized[key])
        );
      }
    }
  }

  // 4. Reconcile global allDaySlot / allDaySlotMode (handles single and simultaneous edits)
  if (touched.has('allDaySlot') || touched.has('allDaySlotMode')) {
    const slotChanged = touched.has('allDaySlot');
    const modeChanged = touched.has('allDaySlotMode');
    if (modeChanged && !slotChanged) {
      const validMode = normalizeAllDaySlotMode(next.allDaySlotMode) ?? 'capped';
      if (next.allDaySlotMode !== validMode) {
        extraOps.push(SettingsOps.set('allDaySlotMode', validMode));
      }
      const expectedSlot = validMode !== 'hidden';
      if (next.allDaySlot !== expectedSlot) {
        extraOps.push(SettingsOps.set('allDaySlot', expectedSlot));
      }
    } else {
      const reconciled = reconcileAllDaySlotLayers({
        allDaySlot: next.allDaySlot,
        allDaySlotMode: next.allDaySlotMode
      });
      if (next.allDaySlot !== reconciled.allDaySlot) {
        extraOps.push(SettingsOps.set('allDaySlot', reconciled.allDaySlot));
      }
      if (next.allDaySlotMode !== reconciled.allDaySlotMode) {
        extraOps.push(SettingsOps.set('allDaySlotMode', reconciled.allDaySlotMode));
      }
    }
  }

  // 5. Normalize atomic dateLinkNoteSource discriminated union
  if (touched.has('dateLinkNoteSource')) {
    const normalized = normalizeDateLinkNoteSource(next.dateLinkNoteSource);
    if (!areSettingValuesEqual(next.dateLinkNoteSource, normalized)) {
      extraOps.push(SettingsOps.set('dateLinkNoteSource', normalized));
    }
  }

  // 6. Workspace invariants (all-day reconciliation, validation, activeWorkspace cleanup)
  if (touched.has('workspaces')) {
    const touchedIds = extractTouchedCollectionIds(candidate.diffs, 'workspaces');
    for (const ws of next.workspaces) {
      if (!isPlainRecord(ws) || typeof ws.id !== 'string' || ws.id.trim().length === 0) {
        throw new SettingsValidationError(
          'Each workspace must be a plain object with a non-empty id.'
        );
      }
    }
    const activeIds = new Set(next.workspaces.map(w => w.id));
    if (next.activeWorkspace && !activeIds.has(next.activeWorkspace)) {
      extraOps.push(SettingsOps.set('activeWorkspace', null));
    }
    for (const ws of next.workspaces) {
      if (touchedIds.size > 0 && !touchedIds.has(ws.id)) {
        continue;
      }
      if (ws.slotMinTime !== undefined || ws.slotMaxTime !== undefined) {
        const { normalizedMin, normalizedMax } = validateSlotTimeBounds(
          ws.slotMinTime,
          ws.slotMaxTime,
          `Workspace "${ws.name || ws.id}"`
        );
        const timePatch: Partial<WorkspaceSettings> = {};
        if (normalizedMin !== undefined && normalizedMin !== ws.slotMinTime) {
          timePatch.slotMinTime = normalizedMin;
        }
        if (normalizedMax !== undefined && normalizedMax !== ws.slotMaxTime) {
          timePatch.slotMaxTime = normalizedMax;
        }
        if (Object.keys(timePatch).length > 0) {
          extraOps.push(SettingsOps.patchById('workspaces', ws.id, timePatch));
        }
      }
      if (ws.businessHours) {
        const { normalizedStart, normalizedEnd } = validateBusinessHoursBounds(
          ws.businessHours.startTime,
          ws.businessHours.endTime,
          `Workspace "${ws.name || ws.id}" businessHours`
        );
        if (
          normalizedStart !== ws.businessHours.startTime ||
          normalizedEnd !== ws.businessHours.endTime
        ) {
          extraOps.push(
            SettingsOps.patchById('workspaces', ws.id, {
              businessHours: {
                ...ws.businessHours,
                startTime: normalizedStart,
                endTime: normalizedEnd
              }
            })
          );
        }
      }
      if (ws.weekends !== undefined || ws.hiddenDays !== undefined) {
        validateVisibleWeekdays(ws.weekends, ws.hiddenDays, `Workspace "${ws.name || ws.id}"`);
      }
      const wsAllDayOp = reconcileWorkspaceAllDayOp(ws);
      if (wsAllDayOp) {
        extraOps.push(wsAllDayOp);
      }
    }
  }

  // 6b. Prune specifically removed category names from workspaces[].categoryFilter.categories
  if (touched.has('categorySettings')) {
    const nextCategoryNames = new Set(
      (next.categorySettings || [])
        .map(c => (isPlainRecord(c) ? c.name : undefined))
        .filter((name): name is string => typeof name === 'string')
    );
    const removedCategoryNames = new Set(
      (prevState.categorySettings || [])
        .map(c => c.name)
        .filter(name => name && !nextCategoryNames.has(name))
    );
    if (removedCategoryNames.size > 0) {
      for (const ws of next.workspaces || []) {
        const cats = ws.categoryFilter?.categories;
        if (Array.isArray(cats) && cats.length > 0) {
          const filtered = cats.filter(name => !removedCategoryNames.has(name));
          if (filtered.length !== cats.length && ws.categoryFilter) {
            extraOps.push(
              SettingsOps.patchById('workspaces', ws.id, {
                categoryFilter: { ...ws.categoryFilter, categories: filtered }
              })
            );
          }
        }
      }
    }
  }

  // 7. Timeline view fallback (global AND per-workspace overrides)
  if (
    touched.has('enableAdvancedCategorization') ||
    touched.has('initialView') ||
    touched.has('workspaces')
  ) {
    const fallback = computeTimelineViewFallbacks(next);
    if (fallback.changed) {
      if (fallback.nextDesktop) {
        extraOps.push(SettingsOps.set(['initialView', 'desktop'], fallback.nextDesktop));
      }
      if (fallback.nextMobile) {
        extraOps.push(SettingsOps.set(['initialView', 'mobile'], fallback.nextMobile));
      }
      for (const patch of fallback.workspacePatches) {
        extraOps.push(
          SettingsOps.patchById('workspaces', patch.id, { defaultView: patch.defaultView })
        );
      }
      notices.push(t('settings.utils.timelineDisabled'));
    }
  }

  // 8a. Account removal cleanup (OAuth Keychain secrets + orphaned calendar sources)
  const cascadeRemovedSourceIds = new Set<string>();
  if (touched.has('googleAccounts')) {
    const nextGoogleIds = new Set(
      (next.googleAccounts || [])
        .map(a => (isPlainRecord(a) ? a.id : undefined))
        .filter((id): id is string => typeof id === 'string' && id.length > 0)
    );
    for (const prevAcc of prevState.googleAccounts || []) {
      if (!prevAcc.id || nextGoogleIds.has(prevAcc.id)) continue;
      secretWrites.push(
        { key: SECRET_STORAGE_KEYS.googleRefreshToken(prevAcc.id), value: '' },
        { key: SECRET_STORAGE_KEYS.googleAccessToken(prevAcc.id), value: '' }
      );
      for (const s of next.calendarSources || []) {
        if ((s.type === 'google' || s.type === 'googletasks') && s.googleAccountId === prevAcc.id) {
          extraOps.push(SettingsOps.removeById('calendarSources', s.id));
          cascadeRemovedSourceIds.add(s.id);
        }
      }
    }
  }
  if (touched.has('microsoftAccounts')) {
    const nextMsIds = new Set(
      (next.microsoftAccounts || [])
        .map(a => (isPlainRecord(a) ? a.id : undefined))
        .filter((id): id is string => typeof id === 'string' && id.length > 0)
    );
    for (const prevAcc of prevState.microsoftAccounts || []) {
      if (!prevAcc.id || nextMsIds.has(prevAcc.id)) continue;
      secretWrites.push(
        { key: SECRET_STORAGE_KEYS.microsoftRefreshToken(prevAcc.id), value: '' },
        { key: SECRET_STORAGE_KEYS.microsoftAccessToken(prevAcc.id), value: '' }
      );
      for (const s of next.calendarSources || []) {
        if (s.type === 'outlook' && s.microsoftAccountId === prevAcc.id) {
          extraOps.push(SettingsOps.removeById('calendarSources', s.id));
          cascadeRemovedSourceIds.add(s.id);
        }
      }
    }
  }

  // 8. Calendar source invariants (IDs, names, orphan reference & CalDAV Keychain cleanup)
  if (
    touched.has('calendarSources') ||
    touched.has('defaultCalendarId') ||
    cascadeRemovedSourceIds.size > 0
  ) {
    const canScrubCaldav =
      CredentialStore.isSecretStorageSupported() && !next.useLegacyPlaintextCredentials;
    const hasMissingIds =
      touched.has('calendarSources') &&
      next.calendarSources.some(
        s => !isPlainRecord(s) || typeof s.id !== 'string' || s.id.trim().length === 0
      );
    const activeSourceIds = new Set<string>();

    if (hasMissingIds) {
      const existingIds = next.calendarSources
        .map(s => (isPlainRecord(s) ? s.id : undefined))
        .filter((id): id is string => typeof id === 'string' && id.trim().length > 0);

      const repairedSources = next.calendarSources.map(source => {
        if (!isPlainRecord(source)) {
          throw new SettingsValidationError('Each calendar source must be a plain object.');
        }
        const needsId = typeof source.id !== 'string' || source.id.trim().length === 0;
        const id = needsId ? generateCalendarId(source.type, existingIds) : source.id;
        if (needsId) {
          existingIds.push(id);
        }
        if (!cascadeRemovedSourceIds.has(id)) {
          activeSourceIds.add(id);
        }

        let nextSource: CalendarInfo = needsId ? { ...source, id } : source;
        if (!nextSource.name || (needsId && shouldUpgradeLegacyJournalsName(nextSource))) {
          nextSource = { ...nextSource, name: resolveDefaultCalendarSourceName(nextSource) };
        }
        if (
          canScrubCaldav &&
          (nextSource.type === 'caldav' || nextSource.type === 'caldavtasks') &&
          nextSource.password
        ) {
          secretWrites.push({
            key: SECRET_STORAGE_KEYS.caldavPassword(id),
            value: nextSource.password
          });
          nextSource = { ...nextSource, password: '' };
        }
        return nextSource;
      });
      extraOps.push(SettingsOps.set('calendarSources', repairedSources));
    } else {
      for (const source of next.calendarSources) {
        if (!cascadeRemovedSourceIds.has(source.id)) {
          activeSourceIds.add(source.id);
        }
        if (touched.has('calendarSources') && !source.name) {
          extraOps.push(
            SettingsOps.patchById('calendarSources', source.id, {
              name: resolveDefaultCalendarSourceName(source)
            })
          );
        }
      }
    }

    if (next.defaultCalendarId && !activeSourceIds.has(next.defaultCalendarId)) {
      extraOps.push(SettingsOps.set('defaultCalendarId', null));
    }

    const removedSourceIds = new Set<string>(cascadeRemovedSourceIds);
    for (const prevSrc of prevState.calendarSources || []) {
      if (prevSrc.id && !activeSourceIds.has(prevSrc.id)) {
        removedSourceIds.add(prevSrc.id);
        if (prevSrc.type === 'caldav' || prevSrc.type === 'caldavtasks') {
          secretWrites.push({
            key: SECRET_STORAGE_KEYS.caldavPassword(prevSrc.id),
            value: ''
          });
        }
      }
    }
    if (removedSourceIds.size > 0) {
      for (const ws of next.workspaces || []) {
        const patch: Partial<WorkspaceSettings> = {};
        const unsetKeys: (keyof WorkspaceSettings)[] = [];
        if (ws.defaultCalendarId && removedSourceIds.has(ws.defaultCalendarId)) {
          unsetKeys.push('defaultCalendarId');
        }
        if (Array.isArray(ws.visibleCalendars) && ws.visibleCalendars.length > 0) {
          const filtered = ws.visibleCalendars.filter(id => !removedSourceIds.has(id));
          if (filtered.length !== ws.visibleCalendars.length) {
            if (filtered.length === 0) {
              unsetKeys.push('visibleCalendars');
            } else {
              patch.visibleCalendars = filtered;
            }
          }
        }
        if (Object.keys(patch).length > 0 || unsetKeys.length > 0) {
          extraOps.push(SettingsOps.patchById('workspaces', ws.id, patch, unsetKeys));
        }
      }

      if (
        next.activityWatch?.targetCalendarId &&
        removedSourceIds.has(next.activityWatch.targetCalendarId)
      ) {
        extraOps.push(SettingsOps.set(['activityWatch', 'targetCalendarId'], ''));
      }
      if (next.taskBacklogLastProviderId && removedSourceIds.has(next.taskBacklogLastProviderId)) {
        extraOps.push(SettingsOps.set('taskBacklogLastProviderId', ''));
      }
      if (
        next.caldavTaskInboxLastCalendarId &&
        removedSourceIds.has(next.caldavTaskInboxLastCalendarId)
      ) {
        extraOps.push(SettingsOps.set('caldavTaskInboxLastCalendarId', ''));
      }
    }
  }

  // Apply extraOps incrementally BEFORE Step 9 so newly assigned source IDs are present
  let workingState = candidate.state;
  const allExtraOps: SettingsOperation[] = [...extraOps];
  const mergedTopKeys = new Set(candidate.changedTopKeys);
  const rawExtraDiffs: SettingsDiffEntry[] = [];

  if (extraOps.length > 0) {
    const step = applySettingsOperations(workingState, extraOps);
    workingState = step.state;
    for (const k of step.changedTopKeys) mergedTopKeys.add(k);
    rawExtraDiffs.push(...step.diffs);
  }

  // 9. Bi-directional keychain migration when useLegacyPlaintextCredentials toggles
  if (
    touched.has('useLegacyPlaintextCredentials') &&
    prevState.useLegacyPlaintextCredentials !== workingState.useLegacyPlaintextCredentials
  ) {
    const migration = CredentialStore.planCredentialModeMigration(workingState);
    if (migration.secretWrites.length > 0) {
      secretWrites.push(...migration.secretWrites);
    }
    if (migration.ops.length > 0) {
      allExtraOps.push(...migration.ops);
      const migStep = applySettingsOperations(workingState, migration.ops);
      workingState = migStep.state;
      for (const k of migStep.changedTopKeys) mergedTopKeys.add(k);
      rawExtraDiffs.push(...migStep.diffs);
    }
  } else if (
    CredentialStore.isSecretStorageSupported() &&
    !workingState.useLegacyPlaintextCredentials
  ) {
    // 9b. Scrub any newly written plaintext secrets across all 6 touched CredentialStore slots
    const scrub = CredentialStore.planSecretScrubForTouchedKeys(workingState, mergedTopKeys);
    if (scrub.secretWrites.length > 0) {
      secretWrites.push(...scrub.secretWrites);
    }
    if (scrub.ops.length > 0) {
      allExtraOps.push(...scrub.ops);
      const scrubStep = applySettingsOperations(workingState, scrub.ops);
      workingState = scrubStep.state;
      for (const k of scrubStep.changedTopKeys) mergedTopKeys.add(k);
      rawExtraDiffs.push(...scrubStep.diffs);
    }
  }

  const mergedDiffs = foldNetDiffs(candidate.diffs, rawExtraDiffs, prevState, workingState);

  return {
    state: workingState,
    ops: allExtraOps.length > 0 ? [...baseOps, ...allExtraOps] : baseOps,
    changed: mergedDiffs.length > 0,
    changedTopKeys: mergedTopKeys,
    diffs: mergedDiffs,
    notices,
    secretWrites
  };
}

function isSilentDiff(diff: SettingsDiffEntry): boolean {
  const [first, second, third] = diff.segments;
  if (SILENT_TOP_KEYS.has(first)) {
    return true;
  }
  if (first === 'activityWatch' && second === 'lastSyncTime') {
    return true;
  }
  if (first === 'apiTokens' && third === 'lastUsedAt') {
    return true;
  }
  if (
    (first === 'googleAccounts' || first === 'microsoftAccounts') &&
    (third === 'accessToken' || third === 'refreshToken' || third === 'expiryDate')
  ) {
    return true;
  }
  return false;
}

/**
 * Classifies the runtime impact of a set of surgical diffs so only affected views,
 * providers, or background timers react.
 */
export function classifySettingsImpact(
  prevState: FullCalendarSettings,
  nextState: FullCalendarSettings,
  diffs: readonly SettingsDiffEntry[]
): SettingsImpactClassification {
  if (diffs.length === 0) {
    return {
      isSilentOnly: true,
      sourcesStructuralChanged: false,
      sourcesCosmeticChanged: false,
      viewConfigChanged: false,
      localServerChanged: false,
      activityWatchTimerChanged: false
    };
  }

  const isSilentOnly = diffs.every(isSilentDiff);
  let sourcesStructuralChanged = false;
  let sourcesCosmeticChanged = false;
  let viewConfigChanged = false;
  let localServerChanged = false;
  let activityWatchTimerChanged = false;

  const touchedSources = diffs.some(d => d.segments[0] === 'calendarSources');
  if (touchedSources) {
    const prevSources = prevState.calendarSources || [];
    const nextSources = nextState.calendarSources || [];
    if (prevSources.length !== nextSources.length) {
      sourcesStructuralChanged = true;
    } else {
      for (let i = 0; i < prevSources.length; i++) {
        const p = prevSources[i];
        const n = nextSources[i];
        if (p.id !== n.id || p.type !== n.type) {
          sourcesStructuralChanged = true;
          break;
        }
        const keys = new Set([...Object.keys(p), ...Object.keys(n)]);
        for (const k of keys) {
          if (k === 'name' || k === 'color' || k === 'dispatchMode') {
            if (
              !areSettingValuesEqual(
                (p as Record<string, unknown>)[k],
                (n as Record<string, unknown>)[k]
              )
            ) {
              sourcesCosmeticChanged = true;
            }
          } else if (
            !areSettingValuesEqual(
              (p as Record<string, unknown>)[k],
              (n as Record<string, unknown>)[k]
            )
          ) {
            sourcesStructuralChanged = true;
            break;
          }
        }
        if (sourcesStructuralChanged) {
          break;
        }
      }
    }
  }

  for (const diff of diffs) {
    const [first, second] = diff.segments;
    if (first === 'enableLocalServer' || first === 'localServerPort') {
      localServerChanged = true;
    }
    if (first === 'activityWatch' && second && ACTIVITY_WATCH_TIMER_FIELDS.has(second)) {
      activityWatchTimerChanged = true;
    }
    if (CACHE_REPOPULATE_TOP_KEYS.has(first)) {
      viewConfigChanged = true;
    }
    if (
      first === 'tasksIntegration' &&
      (!second || second === 'calendarDisplayDateTarget' || second === 'taskDisplayFormat')
    ) {
      viewConfigChanged = true;
    }
  }

  if (sourcesStructuralChanged) {
    viewConfigChanged = false;
  }

  return {
    isSilentOnly,
    sourcesStructuralChanged,
    sourcesCosmeticChanged: sourcesCosmeticChanged && !sourcesStructuralChanged,
    viewConfigChanged,
    localServerChanged,
    activityWatchTimerChanged
  };
}

function redactNestedSecrets(value: unknown): unknown {
  if (typeof value === 'string') {
    return scrubUrlUserinfo(value);
  }
  if (Array.isArray(value)) {
    return value.map(item => redactNestedSecrets(item));
  }
  if (!isPlainRecord(value)) {
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'apiTokens' || key === 'authorizedTokens') {
      out[key] = entry && typeof entry === 'object' ? { '[REDACTED_TOKEN]': '[REDACTED]' } : entry;
    } else if (SENSITIVE_TOP_KEYS.has(key) || SENSITIVE_LEAF_KEYS.has(key)) {
      out[key] = entry ? '[REDACTED]' : entry;
    } else {
      out[key] = redactNestedSecrets(entry);
    }
  }
  return out;
}

/**
 * Recursively redacts secret values (including bearer-token record keys and URL userinfo)
 * before handing diffs to the chatbot-only audit logger.
 */
export function redactSensitiveDiffs(diffs: readonly SettingsDiffEntry[]): SettingsDiffEntry[] {
  return diffs.map(diff => {
    const first = diff.segments[0];
    const last = diff.segments[diff.segments.length - 1];
    if (first === 'apiTokens' || first === 'authorizedTokens') {
      if (diff.segments.length === 1) {
        return {
          ...diff,
          before:
            diff.before && typeof diff.before === 'object'
              ? { '[REDACTED_TOKEN]': '[REDACTED]' }
              : diff.before,
          after:
            diff.after && typeof diff.after === 'object'
              ? { '[REDACTED_TOKEN]': '[REDACTED]' }
              : diff.after
        };
      }
      const redactedSegments = [...diff.segments];
      redactedSegments[1] = '[REDACTED_TOKEN]';
      return {
        path: formatSettingsPath(redactedSegments),
        segments: redactedSegments,
        before: diff.before ? '[REDACTED]' : diff.before,
        after: diff.after ? '[REDACTED]' : diff.after
      };
    }
    const isDirectSecret =
      SENSITIVE_TOP_KEYS.has(first) || (last !== undefined && SENSITIVE_LEAF_KEYS.has(last));
    if (isDirectSecret) {
      return {
        ...diff,
        before: diff.before ? '[REDACTED]' : diff.before,
        after: diff.after ? '[REDACTED]' : diff.after
      };
    }
    return {
      ...diff,
      before: redactNestedSecrets(diff.before),
      after: redactNestedSecrets(diff.after)
    };
  });
}

/**
 * Computes minimal surgical operations to synchronize in-memory state with an externally
 * modified `data.json` (e.g. Obsidian Sync, Git pull, manual edit).
 */
export function computeExternalSyncOps(
  current: FullCalendarSettings,
  migratedExternal: FullCalendarSettings
): SettingsOperation[] {
  const ops: SettingsOperation[] = [];
  diffSettingsTrees(
    [],
    current as unknown as Record<string, unknown>,
    migratedExternal as unknown as Record<string, unknown>,
    ops,
    { mode: 'sync', extraRootKeys: Object.keys(DEFAULT_SETTINGS) }
  );
  return ops;
}

/**
 * Computes surgical disk migration operations from raw `data.json` to the migrated state.
 * Preserves unknown future keys on disk while unsetting removed legacy keys (e.g. `googleAuth`)
 * and atomically replacing corrupted non-array collections or legacy ID-less source lists.
 */
export function computeMigrationDiskOps(
  rawDiskData: Record<string, unknown>,
  migratedState: FullCalendarSettings
): SettingsOperation[] {
  const ops: SettingsOperation[] = [];
  if (Object.prototype.hasOwnProperty.call(rawDiskData, 'googleAuth')) {
    ops.push(SettingsOps.unset('googleAuth'));
  }
  diffSettingsTrees([], rawDiskData, migratedState as unknown as Record<string, unknown>, ops, {
    mode: 'migration'
  });
  return ops;
}
