import { PluginState } from '../core/PluginState';
import { deepClone } from '../core/SettingsPersistence';
import { SettingsOps, normalizeSettingsPath, type SettingsOperation } from '../core/settings';
import { ApiScope, ApiTokenRecord, FullCalendarSettings } from '../types/settings';
import { OFCEvent } from '../types';
import {
  EventFilterCriteria,
  EventSortCriteria,
  QueryableEvent
} from '../core/EventFilterSortEngine';
import { CalendarInfo } from '../types/calendar_settings';
import { InternalAPI, ApiEventDetails } from './InternalAPI';
import { AuthorizationModal } from './AuthorizationModal';
import { FULL_ACCESS_SCOPE, hasApiScope, normalizeApiScopes } from './apiScopes';
import FullCalendarPlugin from '../main';

type ApiTokenStore = Record<string, ApiTokenRecord>;

/** Thrown when an API token lacks the scope required for an operation. */
export class ApiScopeError extends Error {
  constructor(required: ApiScope) {
    super(`Full Calendar API: Missing required scope: ${required}`);
    this.name = 'ApiScopeError';
  }
}

const PRIVILEGED_SETTINGS_TOP_KEYS = new Set<string>([
  'apiTokens',
  'authorizedTokens',
  'useLegacyPlaintextCredentials',
  'enableLocalServer',
  'localServerPort',
  'agent',
  'googleAccounts',
  'useCustomGoogleClient',
  'googleClientId',
  'googleClientSecret',
  'microsoftAccounts',
  'useCustomMicrosoftClient',
  'microsoftClientId',
  'microsoftProxyBaseUrl',
  'githubToken',
  'activityWatch',
  'fcrReminderCompanion'
]);

const PRIVILEGED_CALENDAR_SOURCE_FIELDS = new Set<string>([
  'url',
  'homeUrl',
  'username',
  'password',
  'googleAccountId',
  'microsoftAccountId',
  'type',
  'id'
]);

const LAST_USED_THROTTLE_MS = 60_000;

const URL_USERINFO_RE = /(https?:\/\/)([^/\s:@]+(?::[^/\s@]*)?)@/gi;

function scrubUrlUserinfo(url: string): string {
  return url.replace(URL_USERINFO_RE, '$1');
}

function redactCalendarSourceForExternalRead(source: CalendarInfo): CalendarInfo {
  if (source.type === 'caldav' || source.type === 'caldavtasks') {
    return {
      ...source,
      password: '',
      ...(typeof source.url === 'string' ? { url: scrubUrlUserinfo(source.url) } : {}),
      ...(typeof source.homeUrl === 'string' ? { homeUrl: scrubUrlUserinfo(source.homeUrl) } : {})
    };
  }
  if (source.type === 'ical') {
    return {
      ...source,
      url: '[REDACTED]'
    };
  }
  return source;
}

function readApiTokenStore(settings: FullCalendarSettings): ApiTokenStore {
  return settings.apiTokens ?? {};
}

function cloneSettings(settings: FullCalendarSettings): FullCalendarSettings {
  return deepClone(settings);
}

function redactSettingsForExternalRead(cloned: FullCalendarSettings): FullCalendarSettings {
  cloned.apiTokens = {};
  cloned.authorizedTokens = {};
  cloned.googleClientSecret = '';
  cloned.githubToken = null;
  if (cloned.agent) {
    cloned.agent = { ...cloned.agent, apiKey: '' };
  }
  if (Array.isArray(cloned.googleAccounts)) {
    cloned.googleAccounts = cloned.googleAccounts.map(acc => ({
      ...acc,
      refreshToken: null,
      accessToken: null
    }));
  }
  if (Array.isArray(cloned.microsoftAccounts)) {
    cloned.microsoftAccounts = cloned.microsoftAccounts.map(acc => ({
      ...acc,
      refreshToken: null,
      accessToken: null
    }));
  }
  if (Array.isArray(cloned.calendarSources)) {
    cloned.calendarSources = cloned.calendarSources.map(redactCalendarSourceForExternalRead);
  }
  return cloned;
}

function assertScope(grantedScopes: ApiScope[], required: ApiScope) {
  if (!hasApiScope(grantedScopes, required)) {
    throw new ApiScopeError(required);
  }
}

function assertPrivilegedSettingsWriteAllowed(
  grantedScopes: ApiScope[],
  ops: readonly SettingsOperation[]
): void {
  for (const op of ops) {
    const [topKey] = normalizeSettingsPath(op.path);
    if (PRIVILEGED_SETTINGS_TOP_KEYS.has(topKey)) {
      assertScope(grantedScopes, FULL_ACCESS_SCOPE);
      continue;
    }
    if (topKey === 'calendarSources') {
      if (op.kind === 'collection-patch') {
        const touchedFields = [...Object.keys(op.patch), ...(op.unsetKeys ?? [])];
        if (touchedFields.some(f => PRIVILEGED_CALENDAR_SOURCE_FIELDS.has(f))) {
          assertScope(grantedScopes, FULL_ACCESS_SCOPE);
        }
      } else {
        assertScope(grantedScopes, FULL_ACCESS_SCOPE);
      }
    }
  }
}

function createAuthorizedApi(tokenRecord: ApiTokenRecord): AuthorizedAPI {
  const grantedScopes = tokenRecord.grantedScopes;
  const internal = PluginState.getInternalAPI();
  const cache = PluginState.getCache();
  const registry = PluginState.getProviderRegistry();

  return {
    openCalendar: async () => {
      assertScope(grantedScopes, 'ui:open-calendar');
      return internal.openCalendar();
    },
    openSidebar: async () => {
      assertScope(grantedScopes, 'ui:open-sidebar');
      return internal.openSidebar();
    },
    changeView: async (viewName: string) => {
      assertScope(grantedScopes, 'ui:change-view');
      return internal.changeView(viewName);
    },
    openCreateModal: (initialData?: Partial<OFCEvent>) => {
      assertScope(grantedScopes, 'ui:modals');
      internal.openCreateModal(initialData);
    },
    getAllEvents: () => {
      assertScope(grantedScopes, 'events:read');
      return cache.getAllEvents();
    },
    getEventById: (id: string) => {
      assertScope(grantedScopes, 'events:read');
      return cache.getEventById(id);
    },
    getEventDetails: (id: string) => {
      assertScope(grantedScopes, 'events:read');
      return internal.getEventDetails(id);
    },
    getEvents: (criteria: EventFilterCriteria, sorts?: EventSortCriteria[]) => {
      assertScope(grantedScopes, 'events:read');
      return internal.getEvents(criteria, sorts);
    },
    createEvent: (calendarId: string, event: OFCEvent, options?: { silent?: boolean }) => {
      assertScope(grantedScopes, 'events:write');
      return cache.addEvent(calendarId, event, options);
    },
    updateEvent: (eventId: string, event: OFCEvent, options?: { silent?: boolean }) => {
      assertScope(grantedScopes, 'events:write');
      return cache.updateEventWithId(eventId, event, options);
    },
    deleteEvent: (
      eventId: string,
      options?: { silent?: boolean; instanceDate?: string; force?: boolean }
    ) => {
      assertScope(grantedScopes, 'events:write');
      return cache.deleteEvent(eventId, options);
    },
    moveEvent: (eventId: string, newCalendarId: string, newEventData?: OFCEvent) => {
      assertScope(grantedScopes, 'events:write');
      return cache.moveEventToCalendar(eventId, newCalendarId, newEventData);
    },
    processEvent: (
      eventId: string,
      processor: (event: OFCEvent) => OFCEvent,
      options?: { silent?: boolean }
    ) => {
      assertScope(grantedScopes, 'events:write');
      return cache.processEvent(eventId, processor, options as { silent: boolean } | undefined);
    },
    toggleRecurringInstance: (eventId: string, instanceDate: string, isDone: boolean) => {
      assertScope(grantedScopes, 'events:write');
      return cache.toggleRecurringInstance(eventId, instanceDate, isDone);
    },
    modifyRecurringInstance: (eventId: string, instanceDate: string, newEvent: OFCEvent) => {
      assertScope(grantedScopes, 'events:write');
      return cache.modifyRecurringInstance(eventId, instanceDate, newEvent);
    },
    scheduleTask: (taskId: string, date: Date, allDay = true) => {
      assertScope(grantedScopes, 'events:write');
      return cache.scheduleTask(taskId, date, allDay);
    },
    validateTaskSchedule: (taskId: string, date: Date) => {
      assertScope(grantedScopes, 'events:write');
      return cache.validateTaskSchedule(taskId, date);
    },
    getCalendarSources: () => {
      assertScope(grantedScopes, 'providers:read');
      const sources = registry.getAllSources();
      return hasApiScope(grantedScopes, FULL_ACCESS_SCOPE)
        ? sources
        : sources.map(redactCalendarSourceForExternalRead);
    },
    getProviderCapabilities: (calendarId: string) => {
      assertScope(grantedScopes, 'providers:read');
      return registry.getCapabilities(calendarId);
    },
    revalidateRemoteCalendars: (force?: boolean) => {
      assertScope(grantedScopes, 'providers:write');
      registry.revalidateRemoteCalendars(force);
    },
    reloadProviderNow: (calendarId: string) => {
      assertScope(grantedScopes, 'providers:write');
      registry.reloadProviderNow(calendarId);
    },
    getSettings: () => {
      assertScope(grantedScopes, 'settings:read');
      const cloned = cloneSettings(PluginState.getSettings());
      return hasApiScope(grantedScopes, FULL_ACCESS_SCOPE)
        ? cloned
        : redactSettingsForExternalRead(cloned);
    },
    updateSettings: async (
      partial: Partial<FullCalendarSettings>,
      options?: { save?: boolean }
    ) => {
      assertScope(grantedScopes, 'settings:write');
      if (options?.save === false) {
        assertScope(grantedScopes, FULL_ACCESS_SCOPE);
      }
      const ops = SettingsOps.fromPartialSettings(PluginState.getSettings(), partial);
      assertPrivilegedSettingsWriteAllowed(grantedScopes, ops);
      if (ops.length === 0) {
        return;
      }
      await PluginState.patchSettings(ops, {
        immediate: true,
        persist: options?.save === false ? 'none' : 'normal',
        source: 'api'
      });
    },
    patchSettings: async (
      operations: readonly SettingsOperation[],
      options?: { save?: boolean; immediate?: boolean }
    ) => {
      assertScope(grantedScopes, 'settings:write');
      if (options?.save === false) {
        assertScope(grantedScopes, FULL_ACCESS_SCOPE);
      }
      assertPrivilegedSettingsWriteAllowed(grantedScopes, operations);
      return PluginState.patchSettings(operations, {
        immediate: options?.immediate ?? true,
        persist: options?.save === false ? 'none' : 'normal',
        source: 'api'
      });
    },
    saveSettings: async () => {
      assertScope(grantedScopes, 'settings:write');
      await PluginState.saveSettings();
    },
    loadSettings: async () => {
      assertScope(grantedScopes, 'settings:write');
      await PluginState.loadSettings();
    },
    getInternalState: () => {
      assertScope(grantedScopes, FULL_ACCESS_SCOPE);
      return {
        plugin: PluginState.getPlugin(),
        settings: PluginState.getSettings(),
        cache: PluginState.getCache(),
        providerRegistry: PluginState.getProviderRegistry(),
        internalAPI: PluginState.getInternalAPI()
      };
    }
  };
}

/**
 * The VIP section. Only granted to plugins with a valid token.
 */
export interface AuthorizedAPI {
  openCalendar(): Promise<void>;
  openSidebar(): Promise<void>;
  changeView(viewName: string): Promise<void>;
  openCreateModal(initialData?: Partial<OFCEvent>): void;
  getAllEvents(): unknown[];
  getEventById(id: string): OFCEvent | null;
  getEventDetails(id: string): ApiEventDetails;
  getEvents(criteria: EventFilterCriteria, sorts?: EventSortCriteria[]): QueryableEvent[];
  createEvent(
    calendarId: string,
    event: OFCEvent,
    options?: { silent?: boolean }
  ): Promise<boolean>;
  updateEvent(eventId: string, event: OFCEvent, options?: { silent?: boolean }): Promise<boolean>;
  deleteEvent(
    eventId: string,
    options?: { silent?: boolean; instanceDate?: string; force?: boolean }
  ): Promise<void>;
  moveEvent(eventId: string, newCalendarId: string, newEventData?: OFCEvent): Promise<void>;
  processEvent(
    eventId: string,
    processor: (event: OFCEvent) => OFCEvent,
    options?: { silent?: boolean }
  ): Promise<boolean>;
  toggleRecurringInstance(eventId: string, instanceDate: string, isDone: boolean): Promise<void>;
  modifyRecurringInstance(eventId: string, instanceDate: string, newEvent: OFCEvent): Promise<void>;
  scheduleTask(taskId: string, date: Date, allDay?: boolean): Promise<void>;
  validateTaskSchedule(taskId: string, date: Date): Promise<{ isValid: boolean; reason?: string }>;
  getCalendarSources(): CalendarInfo[];
  getProviderCapabilities(
    calendarId: string
  ): ReturnType<typeof PluginState.getProviderRegistry.prototype.getCapabilities>;
  revalidateRemoteCalendars(force?: boolean): void;
  reloadProviderNow(calendarId: string): void;
  getSettings(): FullCalendarSettings;
  updateSettings(
    partial: Partial<FullCalendarSettings>,
    options?: { save?: boolean }
  ): Promise<void>;
  patchSettings(
    operations: readonly SettingsOperation[],
    options?: { save?: boolean; immediate?: boolean }
  ): Promise<boolean>;
  saveSettings(): Promise<void>;
  loadSettings(): Promise<void>;
  getInternalState(): {
    plugin: FullCalendarPlugin;
    settings: FullCalendarSettings;
    cache: typeof PluginState.getCache.prototype;
    providerRegistry: typeof PluginState.getProviderRegistry.prototype;
    internalAPI: InternalAPI;
  };
}

/**
 * The Bouncer. This is what is exposed on `app.plugins.plugins['full-calendar'].api`.
 */
export class PublicAPI {
  #plugin: FullCalendarPlugin;

  constructor(plugin: FullCalendarPlugin) {
    this.#plugin = plugin;
  }

  /**
   * Requests access to the Full Calendar API.
   * Prompts the user with a modal. If approved, returns a token.
   */
  public requestAccess(
    pluginId: string,
    reason: string,
    requestedScopes?: ApiScope[]
  ): Promise<string | null> {
    return new Promise(resolve => {
      const normalizedScopes = normalizeApiScopes(requestedScopes);
      const modal = new AuthorizationModal(
        this.#plugin.app,
        pluginId,
        reason,
        normalizedScopes,
        result => {
          if (!result.approved) {
            resolve(null);
            return;
          }

          if (result.grantedScopes.length === 0) {
            resolve(null);
            return;
          }

          const token = crypto.randomUUID();
          const record: ApiTokenRecord = {
            pluginId,
            reason,
            requestedScopes: normalizedScopes,
            grantedScopes: result.grantedScopes,
            grantedAt: Date.now()
          };

          PluginState.patchSettings([SettingsOps.set(['apiTokens', token], record)], {
            immediate: true,
            persist: 'normal',
            source: 'ui'
          })
            .then(() => resolve(token))
            .catch(err => {
              console.error('Failed to save settings:', err);
              resolve(null);
            });
        }
      );
      modal.open();
    });
  }

  /**
   * Use an authorized token to get the actual API.
   */
  public withToken(token: string): AuthorizedAPI | null {
    if (typeof token !== 'string' || !token) {
      return null;
    }
    const settings = PluginState.getSettings();
    const tokenStore = readApiTokenStore(settings);

    if (Object.prototype.hasOwnProperty.call(tokenStore, token)) {
      const tokenRecord = tokenStore[token];
      if (tokenRecord && typeof tokenRecord === 'object') {
        const now = Date.now();
        const shouldRecordUsage =
          PluginState.getSettingsStore() !== null &&
          Array.isArray(tokenRecord.grantedScopes) &&
          (!tokenRecord.lastUsedAt || now - tokenRecord.lastUsedAt >= LAST_USED_THROTTLE_MS);
        if (shouldRecordUsage) {
          void PluginState.patchSettings(
            [SettingsOps.set(['apiTokens', token, 'lastUsedAt'], now)],
            { immediate: false, persist: 'silent', source: 'api' }
          ).catch(err => {
            console.error('Full Calendar API: Failed to update token lastUsedAt:', err);
          });
        }
        return createAuthorizedApi(
          shouldRecordUsage ? { ...tokenRecord, lastUsedAt: now } : tokenRecord
        );
      }
    }

    const legacyTokens = settings.authorizedTokens;
    if (legacyTokens && Object.prototype.hasOwnProperty.call(legacyTokens, token)) {
      const legacyToken = legacyTokens[token];
      if (legacyToken && typeof legacyToken === 'object') {
        const migratedRecord: ApiTokenRecord = {
          pluginId: legacyToken.pluginId,
          reason: legacyToken.reason,
          requestedScopes: [FULL_ACCESS_SCOPE],
          grantedScopes: [FULL_ACCESS_SCOPE],
          grantedAt: legacyToken.grantedAt
        };
        void PluginState.patchSettings(
          [
            SettingsOps.set(['apiTokens', token], migratedRecord),
            SettingsOps.unset(['authorizedTokens', token])
          ],
          { immediate: false, persist: 'silent', source: 'migration' }
        ).catch(err => {
          console.error('Full Calendar API: Failed to migrate legacy token:', err);
        });
        return createAuthorizedApi(migratedRecord);
      }
    }

    console.error('Full Calendar API: Invalid or unauthorized token.');
    return null;
  }
}
