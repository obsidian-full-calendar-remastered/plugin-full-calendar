import type FullCalendarPlugin from '../main';
import type EventCache from './EventCache';
import type { ProviderRegistry } from '../providers/ProviderRegistry';
import type { FullCalendarSettings } from '../types/settings';
import type { InternalAPI } from '../api/FullCalendarAPI';
import type { TFile } from 'obsidian';
import { showNotice } from '../utils/showNotice';
import { CredentialStore } from '../features/credentials/CredentialStore';
import {
  applySettingsOperations,
  applySettingsOperationsInPlace,
  applySurgicalInvariants,
  type PatchSettingsOptions,
  type SettingsOperation,
  type SettingsStore
} from './settings';

// Internal closure state
let _plugin: FullCalendarPlugin | null = null;
let _settings: FullCalendarSettings | null = null;
let _settingsStore: SettingsStore | null = null;
let _stagedFallbackDirty = false;
let _cache: EventCache | null = null;
let _providerRegistry: ProviderRegistry | null = null;
let _internalAPI: InternalAPI | null = null;
let _saveSettings: (() => Promise<void>) | null = null;
let _persistData: (() => Promise<void>) | null = null;
let _loadSettings: (() => Promise<void>) | null = null;
let _debounceTimer: number | null = null;
let _pendingSavePromise: Promise<void> | null = null;
let _pendingSaveResolvers: (() => void)[] = [];
let _nonBlockingProcess:
  | ((
      files: TFile[],
      processor: (file: TFile) => Promise<void>,
      description: string
    ) => Promise<void>)
  | null = null;
let _displaySettingsTab: (() => void) | null = null;
let _openSettingsCategory:
  | ((category: 'general' | 'appearance' | 'calendars' | 'organization' | 'integrations') => void)
  | null = null;
let _showChangelog: (() => void) | null = null;
let _showMilestones: (() => void) | null = null;
let _isMobile: (() => boolean) | null = null;
const _cleanups = new Set<() => void>();

function syncProviderSources(): void {
  const updateSources = (
    _providerRegistry as { updateSources?: ProviderRegistry['updateSources'] } | null
  )?.updateSources;
  if (_settings && updateSources) {
    updateSources.call(_providerRegistry, _settings.calendarSources);
  }
}

export const PluginState = {
  getPlugin(): FullCalendarPlugin {
    if (!_plugin) throw new Error('PluginState: Plugin not initialized');
    return _plugin;
  },
  setPlugin(plugin: FullCalendarPlugin) {
    _plugin = plugin;
  },

  getSettings(): FullCalendarSettings {
    if (_settingsStore) return _settingsStore.getSettings();
    if (!_settings) throw new Error('PluginState: Settings not initialized');
    return _settings;
  },
  setSettings(settings: FullCalendarSettings) {
    _settings = settings;
    syncProviderSources();
  },

  setSettingsStore(store: SettingsStore | null) {
    _settingsStore = store;
    if (store) {
      _settings = store.getSettings();
      syncProviderSources();
    }
  },
  getSettingsStore(): SettingsStore | null {
    return _settingsStore;
  },

  async patchSettings(
    ops: readonly SettingsOperation[],
    options?: PatchSettingsOptions
  ): Promise<boolean> {
    if (_settingsStore) {
      return _settingsStore.patch(ops, options);
    }

    // Unit-test fallback when PluginState is used without instantiating FullCalendarPlugin
    const current = this.getSettings();
    const candidate = applySettingsOperations(current, ops);
    const resolved = applySurgicalInvariants(current, candidate, ops);
    const persist = options?.persist ?? 'normal';
    const immediate = options?.immediate ?? true;
    if (!resolved.changed) {
      if (_stagedFallbackDirty && persist !== 'none') {
        _stagedFallbackDirty = false;
        if (persist === 'silent') {
          if (_persistData || this.persistData !== canonicalPersistData) {
            await this.persistData();
          } else if (_saveSettings || this.saveSettings !== canonicalSaveSettings) {
            await this.saveSettings(immediate);
          }
        } else if (_saveSettings || this.saveSettings !== canonicalSaveSettings) {
          await this.saveSettings(immediate);
        }
      }
      return false;
    }

    applySettingsOperationsInPlace(current as unknown as Record<string, unknown>, resolved.ops);
    const { prePersistWrites, postPersistClears } = CredentialStore.splitSecretWriteIntents(
      resolved.secretWrites
    );
    CredentialStore.applySecretWrites(prePersistWrites);
    for (const notice of resolved.notices) {
      showNotice(notice, 5000);
    }
    if (resolved.changedTopKeys.has('calendarSources')) {
      syncProviderSources();
    }

    _stagedFallbackDirty = false;
    if (persist === 'silent') {
      if (_persistData || this.persistData !== canonicalPersistData) {
        await this.persistData();
      } else if (_saveSettings || this.saveSettings !== canonicalSaveSettings) {
        await this.saveSettings(immediate);
      }
      CredentialStore.applySecretWrites(postPersistClears);
    } else if (persist === 'normal') {
      if (_saveSettings || this.saveSettings !== canonicalSaveSettings) {
        await this.saveSettings(immediate);
      }
      CredentialStore.applySecretWrites(postPersistClears);
    }
    return true;
  },

  stageSettingsOp(op: SettingsOperation): boolean {
    if (_settingsStore) {
      return _settingsStore.stageOp(op);
    }
    const current = this.getSettings();
    const candidate = applySettingsOperations(current, [op]);
    const resolved = applySurgicalInvariants(current, candidate, [op]);
    if (!resolved.changed) {
      return false;
    }
    const { prePersistWrites, postPersistClears } = CredentialStore.splitSecretWriteIntents(
      resolved.secretWrites
    );
    CredentialStore.applySecretWrites(prePersistWrites);
    applySettingsOperationsInPlace(current as unknown as Record<string, unknown>, resolved.ops);
    CredentialStore.applySecretWrites(postPersistClears);
    for (const notice of resolved.notices) {
      showNotice(notice, 5000);
    }
    if (resolved.changedTopKeys.has('calendarSources')) {
      syncProviderSources();
    }
    _stagedFallbackDirty = true;
    return true;
  },

  getCache(): EventCache {
    if (!_cache) throw new Error('PluginState: EventCache not initialized');
    return _cache;
  },
  setCache(cache: EventCache) {
    _cache = cache;
  },

  getProviderRegistry(): ProviderRegistry {
    if (!_providerRegistry) throw new Error('PluginState: ProviderRegistry not initialized');
    return _providerRegistry;
  },
  setProviderRegistry(registry: ProviderRegistry) {
    _providerRegistry = registry;
    syncProviderSources();
  },

  getInternalAPI(): InternalAPI {
    if (!_internalAPI) throw new Error('PluginState: InternalAPI not initialized');
    return _internalAPI;
  },
  setInternalAPI(api: InternalAPI) {
    _internalAPI = api;
  },

  saveSettings(immediate = true): Promise<void> {
    if (_settingsStore && this.saveSettings === canonicalSaveSettings) {
      return _settingsStore.flushPending({ immediate, silent: false });
    }
    if (!_saveSettings) throw new Error('PluginState: saveSettings not initialized');

    if (immediate) {
      if (_debounceTimer) {
        window.clearTimeout(_debounceTimer);
        _debounceTimer = null;
      }
      const promise = _saveSettings();
      const resolvers = [..._pendingSaveResolvers];
      _pendingSaveResolvers = [];
      _pendingSavePromise = null;
      void promise
        .finally(() => {
          resolvers.forEach(resolve => resolve());
        })
        .catch(() => {});
      return promise;
    }

    if (_debounceTimer) {
      window.clearTimeout(_debounceTimer);
    }
    if (!_pendingSavePromise) {
      _pendingSavePromise = new Promise<void>(resolve => {
        _pendingSaveResolvers.push(resolve);
      });
    }
    _debounceTimer = window.setTimeout(() => {
      _debounceTimer = null;
      if (!_saveSettings) return;
      const promise = _saveSettings();
      const resolvers = [..._pendingSaveResolvers];
      _pendingSaveResolvers = [];
      _pendingSavePromise = null;
      void promise
        .finally(() => {
          resolvers.forEach(resolve => resolve());
        })
        .catch(() => {});
    }, 500);

    return _pendingSavePromise;
  },
  setSaveSettings(saveSettings: () => Promise<void>) {
    _saveSettings = saveSettings;
  },

  async flushDebouncedSave(): Promise<void> {
    if (_settingsStore) {
      await _settingsStore.flushDebouncedSave();
      return;
    }
    if (_debounceTimer) {
      await this.saveSettings(true);
    }
  },

  persistData(): Promise<void> {
    if (_settingsStore && this.persistData === canonicalPersistData) {
      return _settingsStore.flushPending({ immediate: true, silent: true });
    }
    if (!_persistData) throw new Error('PluginState: persistData not initialized');
    return _persistData();
  },
  setPersistData(persistData: () => Promise<void>) {
    _persistData = persistData;
  },

  loadSettings(): Promise<void> {
    if (!_loadSettings) throw new Error('PluginState: loadSettings not initialized');
    return _loadSettings();
  },
  setLoadSettings(loadSettings: () => Promise<void>) {
    _loadSettings = loadSettings;
  },

  nonBlockingProcess(
    files: TFile[],
    processor: (file: TFile) => Promise<void>,
    description: string
  ): Promise<void> {
    if (!_nonBlockingProcess) {
      throw new Error('PluginState: nonBlockingProcess not initialized');
    }
    return _nonBlockingProcess(files, processor, description);
  },
  setNonBlockingProcess(
    nonBlockingProcess: (
      files: TFile[],
      processor: (file: TFile) => Promise<void>,
      description: string
    ) => Promise<void>
  ) {
    _nonBlockingProcess = nonBlockingProcess;
  },

  displaySettingsTab() {
    if (!_displaySettingsTab) throw new Error('PluginState: settings tab not initialized');
    _displaySettingsTab();
  },
  setDisplaySettingsTab(displaySettingsTab: () => void) {
    _displaySettingsTab = displaySettingsTab;
  },

  openSettingsCategory(
    category: 'general' | 'appearance' | 'calendars' | 'organization' | 'integrations'
  ) {
    if (_openSettingsCategory) {
      _openSettingsCategory(category);
      return;
    }
    this.displaySettingsTab();
  },
  setOpenSettingsCategory(
    openSettingsCategory: (
      category: 'general' | 'appearance' | 'calendars' | 'organization' | 'integrations'
    ) => void
  ) {
    _openSettingsCategory = openSettingsCategory;
  },

  showChangelog() {
    if (!_showChangelog) throw new Error('PluginState: changelog view not initialized');
    _showChangelog();
  },
  setShowChangelog(showChangelog: () => void) {
    _showChangelog = showChangelog;
  },

  showMilestones() {
    if (!_showMilestones) throw new Error('PluginState: milestones view not initialized');
    _showMilestones();
  },
  setShowMilestones(showMilestones: () => void) {
    _showMilestones = showMilestones;
  },

  isMobile(): boolean {
    if (!_isMobile) throw new Error('PluginState: mobile detector not initialized');
    return _isMobile();
  },
  setIsMobile(isMobile: () => boolean) {
    _isMobile = isMobile;
  },

  clear() {
    for (const cleanup of Array.from(_cleanups)) {
      try {
        cleanup();
      } catch (err) {
        console.error('[PluginState] Cleanup error:', err);
      }
    }
    _cleanups.clear();

    if (_debounceTimer) {
      window.clearTimeout(_debounceTimer);
      _debounceTimer = null;
    }
    _pendingSavePromise = null;
    _pendingSaveResolvers = [];

    _settingsStore?.destroy();
    _settingsStore = null;
    _stagedFallbackDirty = false;

    // Restore canonical methods in case unit tests monkey-patched PluginState directly
    PluginState.getPlugin = canonicalGetPlugin;
    PluginState.getSettings = canonicalGetSettings;
    PluginState.setSettings = canonicalSetSettings;
    PluginState.getCache = canonicalGetCache;
    PluginState.getProviderRegistry = canonicalGetProviderRegistry;
    PluginState.getInternalAPI = canonicalGetInternalAPI;
    PluginState.saveSettings = canonicalSaveSettings;
    PluginState.flushDebouncedSave = canonicalFlushDebouncedSave;
    PluginState.persistData = canonicalPersistData;
    PluginState.loadSettings = canonicalLoadSettings;
    PluginState.patchSettings = canonicalPatchSettings;
    PluginState.stageSettingsOp = canonicalStageSettingsOp;

    _plugin = null;
    _settings = null;
    _cache = null;
    _providerRegistry = null;
    _internalAPI = null;
    _saveSettings = null;
    _persistData = null;
    _loadSettings = null;
    _nonBlockingProcess = null;
    _displaySettingsTab = null;
    _openSettingsCategory = null;
    _showChangelog = null;
    _showMilestones = null;
    _isMobile = null;
  },

  registerCleanup(fn: () => void) {
    _cleanups.add(fn);
  }
};

// Snapshot canonical methods so `PluginState.clear()` can restore any test monkey-patches.
/* eslint-disable @typescript-eslint/unbound-method -- Canonical references are stored to restore test monkey-patches inside PluginState.clear(). */
const canonicalGetPlugin = PluginState.getPlugin;
const canonicalGetSettings = PluginState.getSettings;
const canonicalSetSettings = PluginState.setSettings;
const canonicalGetCache = PluginState.getCache;
const canonicalGetProviderRegistry = PluginState.getProviderRegistry;
const canonicalGetInternalAPI = PluginState.getInternalAPI;
const canonicalSaveSettings = PluginState.saveSettings;
const canonicalFlushDebouncedSave = PluginState.flushDebouncedSave;
const canonicalPersistData = PluginState.persistData;
const canonicalLoadSettings = PluginState.loadSettings;
const canonicalPatchSettings = PluginState.patchSettings;
const canonicalStageSettingsOp = PluginState.stageSettingsOp;
/* eslint-enable @typescript-eslint/unbound-method -- End canonical method reference snapshot. */
