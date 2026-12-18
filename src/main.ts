import { showNotice } from './utils/showNotice';
/**
 * @file main.ts
 * @brief Main plugin entry point for Obsidian Full Calendar.
 *
 * @description
 * This file contains the `FullCalendarPlugin` class, which is the primary
 * controller for the entire plugin. It manages the plugin's lifecycle,
 * including loading/unloading, settings management, command registration,
 * and view initialization. It serves as the central hub that wires together
 * the event cache, UI components, and Obsidian's application workspace.
 *
 * @license See LICENSE.md
 */

import { PluginState } from './core/PluginState';
import { SettingsPersistence, deepClone } from './core/SettingsPersistence';
import { NotificationManager } from './features/notifications/NotificationManager';
import { FcrReminderManager } from './features/fcr_reminder/FcrReminderManager';
import { StatusBarManager } from './features/statusbar/StatusBarManager';
import { LazySettingsTab } from './ui/settings/LazySettingsTab';
import { BreakTimerManager } from './features/break_timer/BreakTimerManager';
import { migrateAndSanitizeSettings } from './ui/settings/utilsSettings';
import { PLUGIN_SLUG } from './types';
import { AgentManager } from './features/agent';
import { DEPRECATED_PROVIDERS } from './ui/settings/deprecations';
import EventCache from './core/EventCache';
import { manageTimezone } from './features/timezone/Timezone';
import { Plugin, TFile, TFolder, App, EventRef, normalizePath } from 'obsidian';
import type { Workspace } from 'obsidian';
import { initializeI18n, t } from './features/i18n/i18n';
import './styles.css';
import { livePreviewCoordinator } from './features/livepreview/LivePreviewCoordinator';
import { LoadDebugProfiler } from './utils/LoadDebugProfiler';
import { isPathInFolder } from './utils/vaultPathUtils';
import { yieldToMainThread } from './utils/async';
import { resetOAuthProxyNoticeState } from './providers/utils/oauthProxyNotice';

import { AppWithSettings } from './types/obsidian-ext';
import { FullCalendarSettings, DEFAULT_SETTINGS } from './types/settings';
import { ProviderRegistry } from './providers/ProviderRegistry';
import { PublicAPI, InternalAPI } from './api/FullCalendarAPI';
import { openNLPCommandModal, registerNLPCommand } from './features/nlp/registerNLPCommand';
import { registerCodeBlockProcessor } from './features/codeblock/CodeBlockProcessor';
import { triggerDevMilestoneIfActive } from './features/milestones/milestones';
/* Unplugged monthly report imports
import {
  registerMilestoneProtocolHandler,
  runMonthlyReportScheduler,
  checkAndCleanupTempNote,
  startupCleanupTempNote,
  generateAndOpenMonthlyReport
} from './features/milestones/monthlyReport';
*/

// Inline the view type constants to avoid loading the heavy view module at startup
const FULL_CALENDAR_VIEW_TYPE = 'full-calendar-view';
const FULL_CALENDAR_SIDEBAR_VIEW_TYPE = 'full-calendar-sidebar-view';

export default class FullCalendarPlugin extends Plugin {
  #activityWatchAutoSyncTimer: number | null = null;
  #activityWatchAutoSyncInFlight = false;
  #lazyPopulateTimer: number | null = null;
  #initManagersIdleId: number | null = null;
  #initManagersTimeoutId: number | null = null;

  #notificationManager!: NotificationManager;
  #statusBarManager!: StatusBarManager;
  #fcrReminderManager!: FcrReminderManager;
  #breakTimerManager!: BreakTimerManager;
  #agentManager!: AgentManager;

  #isMobile: boolean = false;
  #settingsTab?: LazySettingsTab;
  api!: PublicAPI;

  get agentManager(): AgentManager {
    return this.#agentManager;
  }

  get fcrReminderManager(): FcrReminderManager {
    return this.#fcrReminderManager;
  }

  get notificationManager(): NotificationManager {
    return this.#notificationManager;
  }

  // Keep a snapshot of the last saved settings to detect changes reliable
  #loadedSettings: string = '';
  #localServer: import('./api/LocalServer').LocalServer | null = null;
  #settingsPersistence!: SettingsPersistence;

  loadData(): Promise<unknown> {
    return Promise.reject(
      new Error('Full Calendar: direct data access is not exposed. Use the authorized API.')
    );
  }

  saveData(_data: unknown): Promise<void> {
    return Promise.reject(
      new Error('Full Calendar: direct data writes are not exposed. Use the authorized API.')
    );
  }

  /**
   * Plugin load lifecycle method.
   * This method is called when the plugin is enabled.
   * It initializes settings, sets up the EventCache, registers the calendar
   * listeners for Vault file changes (create, rename, delete).
   */
  async onload() {
    LoadDebugProfiler.markPluginOnloadStart();
    // Initialize i18n system first, before any UI is rendered
    await initializeI18n(this.app, this.manifest.id);

    this.#isMobile = (this.app as App & { isMobile: boolean }).isMobile;

    PluginState.setPlugin(this);
    PluginState.setSettings(deepClone(DEFAULT_SETTINGS));
    PluginState.setCache(new EventCache(this));
    PluginState.setProviderRegistry(new ProviderRegistry(this));
    PluginState.setInternalAPI(new InternalAPI());
    this.#settingsPersistence = new SettingsPersistence({
      dataJsonPath: normalizePath(
        `${this.app.vault.configDir}/plugins/${this.manifest.id}/data.json`
      ),
      backupPath: normalizePath(
        `${this.app.vault.configDir}/plugins/${this.manifest.id}/data.json.corrupt.bak`
      ),
      loadRawData: () => super.loadData(),
      saveRawData: data => super.saveData(data),
      fileExists: path => this.app.vault.adapter.exists(path),
      readRawFile: path => this.app.vault.adapter.read(path),
      writeRawFile: (path, content) => this.app.vault.adapter.write(path, content),
      onCorruptData: reason => {
        console.error(
          '[Full Calendar] Refusing to overwrite unreadable/corrupt data.json:',
          reason
        );
        showNotice(
          'Full Calendar: data.json appears corrupted or unreadable. Saving has been paused to protect your data. Check data.json.corrupt.bak.',
          15000
        );
      }
    });
    PluginState.setSaveSettings(() => this.#saveSettings());
    PluginState.setPersistData(() => this.#persistData());
    PluginState.setLoadSettings(() => this.#loadSettings());
    PluginState.setNonBlockingProcess((files, processor, description) =>
      this.#nonBlockingProcess(files, processor, description)
    );

    const openPluginSettingsTab = (): boolean => {
      const setting = (this.app as AppWithSettings).setting;
      if (!setting) return false;
      setting.open();
      setting.openTabById(this.manifest.id);
      return true;
    };

    const openPluginSettingsSubview = (openSubview: (tab: LazySettingsTab) => void): void => {
      openPluginSettingsTab();
      if (this.#settingsTab) {
        openSubview(this.#settingsTab);
      }
    };

    PluginState.setDisplaySettingsTab(() => {
      if (!openPluginSettingsTab()) {
        this.#settingsTab?.renderSettings();
      }
    });
    PluginState.setOpenSettingsCategory(category =>
      openPluginSettingsSubview(tab => {
        tab.openCategory(category);
      })
    );
    PluginState.setShowChangelog(() =>
      openPluginSettingsSubview(tab => {
        tab.showChangelog();
      })
    );
    PluginState.setShowMilestones(() =>
      openPluginSettingsSubview(tab => {
        tab.showMilestones();
      })
    );
    PluginState.setIsMobile(() => this.#isMobile);

    this.api = new PublicAPI(this);

    // Register all built-in providers in one call
    PluginState.getProviderRegistry().registerBuiltInProviders();

    await this.#loadSettings(); // This now handles setting and syncing
    await this.#setupLocalServer();

    await PluginState.getProviderRegistry().initializeInstances();

    this.#setupActivityWatchAutoSync();

    // Ensure the task backlog view is available immediately if a provider supports it.
    PluginState.getProviderRegistry().syncBacklogManagerLifecycle();

    await manageTimezone(this);

    // Link the two singletons.
    PluginState.getProviderRegistry().setCache(PluginState.getCache());
    PluginState.getProviderRegistry().listenForSourceChanges();

    PluginState.getCache().reset();
    PluginState.getCache().listenForSettingsChanges(this.app.workspace);

    // Start non-critical managers after startup to avoid blocking the main thread
    type WorkspaceEvents = Workspace & {
      on: Workspace['on'] &
        ((
          name: 'full-calendar:settings-updated',
          cb: (settings: FullCalendarSettings) => unknown,
          ctx?: unknown
        ) => EventRef) &
        ((name: string, cb: (...args: unknown[]) => unknown, ctx?: unknown) => EventRef);
      trigger: (name: string, ...data: unknown[]) => void;
      registerHoverLinkSource?: (id: string, def: { display: string; defaultMod: boolean }) => void;
    };

    const workspaceEvents = this.app.workspace as WorkspaceEvents;

    const initManagers = () => {
      this.#notificationManager = new NotificationManager(this);
      this.#notificationManager.update(PluginState.getSettings());
      this.#statusBarManager = new StatusBarManager(this);
      this.#statusBarManager.update(PluginState.getSettings());
      this.#fcrReminderManager = new FcrReminderManager(this);
      this.#fcrReminderManager.update(PluginState.getSettings());
      this.#breakTimerManager = new BreakTimerManager(this);
      this.#breakTimerManager.update(PluginState.getSettings());
      this.#agentManager = new AgentManager(this);
      void this.#agentManager.init();

      this.registerEvent(
        workspaceEvents.on('full-calendar:settings-updated', (settings: FullCalendarSettings) =>
          this.#notificationManager?.update(settings)
        )
      );
      this.registerEvent(
        workspaceEvents.on('full-calendar:settings-updated', (settings: FullCalendarSettings) =>
          this.#statusBarManager?.update(settings)
        )
      );
      this.registerEvent(
        workspaceEvents.on('full-calendar:settings-updated', (settings: FullCalendarSettings) =>
          this.#fcrReminderManager?.update(settings)
        )
      );
      this.registerEvent(
        workspaceEvents.on('full-calendar:settings-updated', (settings: FullCalendarSettings) =>
          this.#breakTimerManager?.update(settings)
        )
      );
    };

    if (typeof requestIdleCallback !== 'undefined') {
      this.#initManagersIdleId = window.requestIdleCallback(
        () => {
          this.#initManagersIdleId = null;
          initManagers();
        },
        { timeout: 1000 }
      );
    } else {
      this.#initManagersTimeoutId = window.setTimeout(() => {
        this.#initManagersTimeoutId = null;
        initManagers();
      }, 50);
    }
    this.registerEvent(
      workspaceEvents.on(
        'full-calendar:settings-updated',
        PluginState.getCache().updateSettings.bind(PluginState.getCache())
      )
    );

    // Respond to obsidian events
    const notifyAuxiliaryPathChange = (targetPath: string, isFolder = false) => {
      const settings = PluginState.getSettings();
      const activeWorkspaceId = settings.activeWorkspace;
      if (activeWorkspaceId) {
        const activeWorkspace = settings.workspaces.find(w => w.id === activeWorkspaceId);
        const basisPath = activeWorkspace?.basisQueryPath;
        const matchesBasis =
          basisPath &&
          (isFolder
            ? isPathInFolder(basisPath, targetPath)
            : normalizePath(basisPath) === normalizePath(targetPath));
        if (matchesBasis) {
          this.app.workspace.trigger('full-calendar:settings-updated', settings);
        }
      }
      PluginState.getProviderRegistry().handleAuxiliaryFileChange(targetPath, isFolder);
    };

    const handleFileUpdateWrapper = (file: TFile) => {
      void PluginState.getProviderRegistry().handleFileUpdate(file);
    };

    this.registerEvent(this.app.metadataCache.on('changed', handleFileUpdateWrapper));

    // Also listen to 'resolve' for when Obsidian finishes parsing metadata after renames/moves
    const extendedMetadataCache = this.app.metadataCache as unknown as {
      on: (name: string, cb: (resolvedFile: TFile) => void) => EventRef;
    };
    if (typeof extendedMetadataCache.on === 'function') {
      this.registerEvent(extendedMetadataCache.on('resolve', handleFileUpdateWrapper));
    }

    this.registerEvent(
      this.app.vault.on('create', file => {
        if (this.app.workspace.layoutReady && file instanceof TFile) {
          notifyAuxiliaryPathChange(file.path);
        }
      })
    );
    this.registerEvent(
      this.app.vault.on('modify', file => {
        if (file instanceof TFile) {
          notifyAuxiliaryPathChange(file.path);
        }
      })
    );

    const collectFolderFiles = (
      folder: TFolder,
      currentOldPrefix: string
    ): { file: TFile; oldFilePath: string }[] => {
      const pairs: { file: TFile; oldFilePath: string }[] = [];
      for (const child of folder.children) {
        if (child instanceof TFile) {
          pairs.push({ file: child, oldFilePath: `${currentOldPrefix}/${child.name}` });
        } else if (child instanceof TFolder) {
          pairs.push(...collectFolderFiles(child, `${currentOldPrefix}/${child.name}`));
        }
      }
      return pairs;
    };

    this.registerEvent(
      this.app.vault.on('rename', (file, oldPath) => {
        if (file instanceof TFile) {
          void (async () => {
            await PluginState.getProviderRegistry().handleFileDelete(oldPath);
            await PluginState.getProviderRegistry().handleFileUpdate(file);
            notifyAuxiliaryPathChange(oldPath);
            notifyAuxiliaryPathChange(file.path);
          })();
        } else if (file instanceof TFolder) {
          void (async () => {
            notifyAuxiliaryPathChange(oldPath, true);
            notifyAuxiliaryPathChange(file.path, true);
            const cache = PluginState.getCache();
            const registry = PluginState.getProviderRegistry();
            cache.beginBulkUpdate?.();
            try {
              await registry.handleFileDelete(oldPath);
              const pairs = collectFolderFiles(file, oldPath);
              const BATCH_SIZE = 15;
              for (let i = 0; i < pairs.length; i += BATCH_SIZE) {
                const batch = pairs.slice(i, i + BATCH_SIZE);
                await Promise.all(
                  batch.map(({ file: childFile, oldFilePath }) => {
                    notifyAuxiliaryPathChange(oldFilePath);
                    notifyAuxiliaryPathChange(childFile.path);
                    return registry.handleFileUpdate(childFile);
                  })
                );
                if (i + BATCH_SIZE < pairs.length) {
                  await yieldToMainThread();
                }
              }
            } finally {
              cache.endBulkUpdate?.();
              cache.flushUpdateQueue([], []);
            }
          })();
        }
      })
    );
    this.registerEvent(
      this.app.vault.on('delete', file => {
        if (file instanceof TFile) {
          void PluginState.getProviderRegistry().handleFileDelete(file.path);
          notifyAuxiliaryPathChange(file.path);
        } else if (file instanceof TFolder) {
          void PluginState.getProviderRegistry().handleFileDelete(file.path);
          notifyAuxiliaryPathChange(file.path, true);
        }
      })
    );

    /* Unplugged monthly statistics report file-cleaning layout observers
    this.registerEvent(
      this.app.workspace.on('layout-change', () => {
        void checkAndCleanupTempNote(this.app);
      })
    );
    this.registerEvent(
      this.app.workspace.on('active-leaf-change', () => {
        void checkAndCleanupTempNote(this.app);
      })
    );
    */

    const { CalendarView } = await import('./ui/view');

    this.registerView(FULL_CALENDAR_VIEW_TYPE, leaf => new CalendarView(leaf, this, false));

    this.registerView(FULL_CALENDAR_SIDEBAR_VIEW_TYPE, leaf => new CalendarView(leaf, this, true));

    if (!this.#isMobile) {
      // Lazily import the view to avoid loading plotly on mobile.
      import('./chrono_analyser/AnalysisView')
        .then(({ AnalysisView, ANALYSIS_VIEW_TYPE }) => {
          this.registerView(ANALYSIS_VIEW_TYPE, leaf => new AnalysisView(leaf, this));
        })
        .catch(err => {
          console.error('Full Calendar: Failed to load Chrono Analyser view', err);
          showNotice(t('notices.chronoAnalyserLoadFailed'));
        });
    }

    // Register the calendar icon on left-side bar
    this.addRibbonIcon('calendar-glyph', t('ribbon.openCalendar'), async (_: MouseEvent) => {
      await PluginState.getInternalAPI().openCalendar();
    });

    // Register the NLP quick-add icon on left-side bar for fast access on mobile
    this.addRibbonIcon('file-text', t('commands.nlpQuickAdd'), (_: MouseEvent) => {
      openNLPCommandModal(this);
    });

    this.#settingsTab = new LazySettingsTab(this.app, this, PluginState.getProviderRegistry());
    this.addSettingTab(this.#settingsTab);

    // Commands visible in the command palette
    this.addCommand({
      id: 'full-calendar-new-event',
      name: t('commands.newEvent'),
      callback: () => {
        PluginState.getInternalAPI().openCreateModal();
      }
    });
    this.addCommand({
      id: 'full-calendar-share-availability',
      name: t('commands.shareAvailability') || 'Share Availability',
      callback: async () => {
        const { AvailabilityShareModal } =
          await import('./features/availability/AvailabilityShareModal');
        new AvailabilityShareModal(this.app).open();
      }
    });
    this.addCommand({
      id: 'full-calendar-export-cache-ics',
      name: t('commands.exportIcs') || 'Export Event Cache as ICS file',
      callback: async () => {
        const { IcsExportModal } = await import('./features/export/IcsExportModal');
        new IcsExportModal(this.app).open();
      }
    });
    this.addCommand({
      id: 'full-calendar-reset',
      name: t('commands.resetCache'),
      callback: () => {
        PluginState.getCache().reset();
        this.app.workspace.detachLeavesOfType(FULL_CALENDAR_VIEW_TYPE);
        this.app.workspace.detachLeavesOfType(FULL_CALENDAR_SIDEBAR_VIEW_TYPE);
        showNotice(t('notices.cacheReset'));
      }
    });
    this.addCommand({
      id: 'full-calendar-trigger-break-timer',
      name: 'Trigger break timer overlay',
      callback: () => {
        this.#breakTimerManager.triggerBreak();
      }
    });
    this.addCommand({
      id: 'full-calendar-revalidate',
      name: t('commands.revalidateRemote'),
      callback: () => {
        PluginState.getProviderRegistry().revalidateRemoteCalendars(true);
      }
    });
    this.addCommand({
      id: 'full-calendar-show-load-debug-log',
      name: t('commands.showLoadDebugLog') || 'Show load debug timing log',
      callback: async () => {
        const { showLoadDebugLogModal } = await import('./ui/modals/showLoadDebugLogModal');
        void showLoadDebugLogModal(this.app);
      }
    });
    this.addCommand({
      id: 'full-calendar-sync-activitywatch',
      name: t('commands.syncActivityWatch'),
      checkCallback: checking => {
        const isEnabled = PluginState.getSettings().activityWatch.enabled;
        if (!isEnabled) {
          return false;
        }
        if (!checking) {
          void (async () => {
            const { syncActivityWatch } = await import('./features/activitywatch/sync');
            await syncActivityWatch(this);
          })();
        }
        return true;
      }
    });
    this.addCommand({
      id: 'full-calendar-sync-fcr-reminder',
      name: t('commands.syncFcrReminder'),
      checkCallback: checking => {
        const companionSettings = PluginState.getSettings().fcrReminderCompanion;
        const isEnabled = companionSettings && companionSettings.enabled;
        if (!isEnabled) {
          return false;
        }
        if (!checking) {
          void (async () => {
            await this.#fcrReminderManager.syncToCompanion();
            showNotice(
              t('notices.fcrReminderSynced') || 'FCR Reminder Companion synchronized successfully.'
            );
          })();
        }
        return true;
      }
    });
    this.addCommand({
      id: 'full-calendar-open',
      name: t('commands.openCalendar'),
      callback: () => {
        void PluginState.getInternalAPI().openCalendar();
      }
    });

    if (this.#isMobile) {
      this.addCommand({
        id: 'full-calendar-open-analysis-mobile-disabled',
        name: t('commands.openChronoAnalyser'),
        callback: () => {
          showNotice(t('notices.chronoAnalyserMobileDisabled'));
        }
      });
    }

    this.addCommand({
      id: 'full-calendar-open-sidebar',
      name: t('commands.openSidebar'),
      callback: () => {
        void PluginState.getInternalAPI().openSidebar();
      }
    });

    /* Unplugged monthly report command palette command
    this.addCommand({
      id: 'full-calendar-show-monthly-report',
      name: 'Show monthly milestones & usage report',
      callback: () => {
        const now = new Date();
        const prevMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        const prevMonthStr = `${prevMonthDate.getFullYear()}-${String(prevMonthDate.getMonth() + 1).padStart(2, '0')}`;
        void generateAndOpenMonthlyReport(this.app, this, prevMonthStr);
      }
    });
    */

    // Register FCR Command (Natural Language Orchestrator)
    registerNLPCommand(this);

    // Register view content on hover
    workspaceEvents.registerHoverLinkSource?.(PLUGIN_SLUG, {
      display: 'Full Calendar',
      defaultMod: true
    });

    // registerMilestoneProtocolHandler(this);

    this.registerObsidianProtocolHandler('full-calendar-google-auth', async params => {
      if (params.code && params.state) {
        const { exchangeCodeForToken } = await import('./providers/google/auth/auth');
        await exchangeCodeForToken(params.code, params.state, this);
        this.#settingsTab?.renderSettings();
      } else {
        showNotice(t('notices.googleAuthFailed'));
        console.error('Google Auth Callback Error: Missing code or state.', params);
      }
    });

    this.registerEditorExtension(livePreviewCoordinator);

    // Register embedded calendar markdown code block processor
    registerCodeBlockProcessor(this);

    LoadDebugProfiler.markPluginOnloadEnd();

    // Delayed background cache population for lazy start optimization
    this.app.workspace.onLayoutReady(() => {
      LoadDebugProfiler.markLayoutReady();
      // void startupCleanupTempNote(this.app);
      // void runMonthlyReportScheduler(this.app, this);
      void triggerDevMilestoneIfActive();
      this.#lazyPopulateTimer = window.setTimeout(() => {
        this.#lazyPopulateTimer = null;
        const cache = PluginState.getCache();
        if (cache && !cache.initialized && !cache.isPopulating) {
          void cache.populate();
        }
      }, 3000); // 3 seconds delay after layout is ready
    });
  }

  /**
   * Plugin unload lifecycle method.
   * This method is called when the plugin is disabled.
   * It cleans up by detaching all calendar and sidebar views.
   */
  onunload() {
    LoadDebugProfiler.setEnabled(false);
    if (this.#initManagersIdleId !== null) {
      window.cancelIdleCallback?.(this.#initManagersIdleId);
      this.#initManagersIdleId = null;
    }
    if (this.#initManagersTimeoutId !== null) {
      window.clearTimeout(this.#initManagersTimeoutId);
      this.#initManagersTimeoutId = null;
    }
    if (this.#lazyPopulateTimer !== null) {
      window.clearTimeout(this.#lazyPopulateTimer);
      this.#lazyPopulateTimer = null;
    }
    this.#clearActivityWatchAutoSync();
    if (this.#localServer) {
      void this.#localServer.stop();
    }
    if (this.#notificationManager) {
      this.#notificationManager.unload();
    }
    if (this.#statusBarManager) {
      this.#statusBarManager.unload();
    }
    if (this.#fcrReminderManager) {
      this.#fcrReminderManager.unload();
    }
    if (this.#breakTimerManager) {
      this.#breakTimerManager.unload();
    }
    if (this.#agentManager) {
      this.#agentManager.unload();
    }
    PluginState.getProviderRegistry().stopListening();
    PluginState.getCache().stopListening();
    resetOAuthProxyNoticeState();
    PluginState.clear();
    // NOTE: Per Obsidian plugin guidelines, do NOT detach leaves of custom views here.
    // Obsidian will handle stale views; detaching in onunload is considered an anti-pattern.
  }

  /**
   * Loads plugin settings from disk, merging them with default values.
   */
  async #loadSettings() {
    const loadResult = await this.#settingsPersistence.load();
    if (loadResult.status === 'corrupt') {
      const fallbackSettings = deepClone(DEFAULT_SETTINGS);
      PluginState.setSettings(fallbackSettings);
      this.#loadedSettings = JSON.stringify(PluginState.getSettings());
      PluginState.getCache().enhancer.updateSettings(PluginState.getSettings());
      return;
    }

    const loadedData: FullCalendarSettings = {
      ...deepClone(DEFAULT_SETTINGS),
      ...(loadResult.data ?? {})
    };

    // All migration and sanitization logic is now encapsulated in this utility function.
    const { settings: migratedSettings, needsSave } = migrateAndSanitizeSettings(loadedData);

    PluginState.setSettings(migratedSettings);
    this.#loadedSettings = JSON.stringify(PluginState.getSettings());
    PluginState.getCache().enhancer.updateSettings(PluginState.getSettings());

    // Save back to disk if any migration or sanitization occurred.
    if (needsSave) {
      showNotice(t('notices.settingsUpdated'));
      await this.#settingsPersistence.save(PluginState.getSettings());
    }

    // Check if we need to show the changelog
    const { checkAndShowWhatsNew } = await import('./ui/settings/changelogs/renderWhatsNew');
    checkAndShowWhatsNew(this);

    // Check for deprecated provider types in calendar sources
    const deprecatedItems: import('./ui/modals/DeprecationWarningModal').DeprecatedSourceItem[] =
      [];
    const sources = migratedSettings.calendarSources || [];
    for (const source of sources) {
      if (source.type in DEPRECATED_PROVIDERS) {
        const info = DEPRECATED_PROVIDERS[source.type];
        deprecatedItems.push({
          name: source.name || 'Unnamed',
          typeName: info.displayName,
          message: info.message
        });
      }
    }

    if (deprecatedItems.length > 0) {
      this.app.workspace.onLayoutReady(async () => {
        const { DeprecationWarningModal } = await import('./ui/modals/DeprecationWarningModal');
        new DeprecationWarningModal(this.app, deprecatedItems).open();
      });
    }
  }

  /**
   * Saves the current plugin settings to disk.
   * After saving, it triggers a reset and repopulation of the event cache
   * to ensure all calendars are using the new settings.
   */
  async #saveSettings() {
    if (!this.#settingsPersistence.isLoaded || this.#settingsPersistence.isSaveBlocked) {
      await this.#settingsPersistence.save(PluginState.getSettings());
      return;
    }

    // Deep copy of settings BEFORE any modifications.
    const oldSettings = JSON.parse(
      JSON.stringify(PluginState.getSettings())
    ) as FullCalendarSettings;

    // Create a mutable copy to work with.
    const newSettings = { ...PluginState.getSettings() };

    // Run the migration and sanitization pipeline to ensure credentials are migrated
    // and IDs are present before saving to disk.
    const { settings: migratedSettings } = migrateAndSanitizeSettings(newSettings);

    // Now, assign the fully-corrected settings object in one go.
    PluginState.setSettings(migratedSettings);

    const wrote = await this.#settingsPersistence.save(PluginState.getSettings());
    if (!wrote) {
      return;
    }

    // Publish general settings update event for all subscribers
    this.app.workspace.trigger('full-calendar:settings-updated', PluginState.getSettings());

    // Compare old and new settings to determine which specific events to publish.
    const newSettingsString = JSON.stringify(PluginState.getSettings());

    // Parse both to objects to compare specific fields without worrying about property order
    const oldSettingsObj: FullCalendarSettings = this.#loadedSettings
      ? (JSON.parse(this.#loadedSettings) as FullCalendarSettings)
      : oldSettings;
    const newSettingsObj = PluginState.getSettings();

    const newSourcesString = JSON.stringify(newSettingsObj.calendarSources);
    const oldSourcesString = JSON.stringify(oldSettingsObj.calendarSources);

    if (newSourcesString !== oldSourcesString) {
      this.app.workspace.trigger('full-calendar:sources-changed');
    }

    const viewSettingsChanged =
      oldSettingsObj.firstDay !== newSettingsObj.firstDay ||
      oldSettingsObj.timeFormat24h !== newSettingsObj.timeFormat24h ||
      JSON.stringify(oldSettingsObj.initialView) !== JSON.stringify(newSettingsObj.initialView) ||
      oldSettingsObj.activeWorkspace !== newSettingsObj.activeWorkspace ||
      JSON.stringify(oldSettingsObj.workspaces) !== JSON.stringify(newSettingsObj.workspaces) ||
      JSON.stringify(oldSettingsObj.businessHours) !==
        JSON.stringify(newSettingsObj.businessHours) ||
      oldSettingsObj.enableAdvancedCategorization !== newSettingsObj.enableAdvancedCategorization ||
      oldSettingsObj.displayTimezone !== newSettingsObj.displayTimezone ||
      JSON.stringify(oldSettingsObj.categorySettings) !==
        JSON.stringify(newSettingsObj.categorySettings);

    if (viewSettingsChanged && newSourcesString === oldSourcesString) {
      this.app.workspace.trigger('full-calendar:view-config-changed');
    }

    // Update the snapshot
    this.#loadedSettings = newSettingsString;
    this.#setupActivityWatchAutoSync();
    await this.#setupLocalServer();
  }

  async #persistData() {
    const wrote = await this.#settingsPersistence.save(PluginState.getSettings());
    if (wrote) {
      this.#loadedSettings = JSON.stringify(PluginState.getSettings());
    }
  }

  #clearActivityWatchAutoSync(): void {
    if (this.#activityWatchAutoSyncTimer !== null) {
      window.clearInterval(this.#activityWatchAutoSyncTimer);
      this.#activityWatchAutoSyncTimer = null;
    }
  }

  #setupActivityWatchAutoSync(): void {
    this.#clearActivityWatchAutoSync();

    const aw = PluginState.getSettings().activityWatch;
    if (!aw.enabled || !aw.autoSyncEnabled || aw.syncStrategy !== 'auto') {
      return;
    }

    const intervalMinutes = Math.max(1, aw.autoSyncIntervalMins || 10);
    const intervalMs = intervalMinutes * 60 * 1000;

    this.#activityWatchAutoSyncTimer = window.setInterval(() => {
      void this.#runActivityWatchAutoSyncTick();
    }, intervalMs);
    this.registerInterval(this.#activityWatchAutoSyncTimer);
  }

  async #runActivityWatchAutoSyncTick(): Promise<void> {
    if (this.#activityWatchAutoSyncInFlight) {
      return;
    }

    const aw = PluginState.getSettings().activityWatch;
    if (!aw.enabled || !aw.autoSyncEnabled || aw.syncStrategy !== 'auto') {
      return;
    }

    this.#activityWatchAutoSyncInFlight = true;
    try {
      const { syncActivityWatch } = await import('./features/activitywatch/sync');
      await syncActivityWatch(this, { suppressNotices: true, trigger: 'auto' });
    } catch (error) {
      console.error('ActivityWatch auto-sync failed:', error);
    } finally {
      this.#activityWatchAutoSyncInFlight = false;
    }
  }

  /**
   * Performs a non-blocking iteration over a list of files to apply a processor function.
   * Shows a progress notice to the user.
   * @param files The array of TFile objects to process.
   * @param processor The async function to apply to each file.
   * @param description A description of the operation for the notice.
   */
  #nonBlockingProcess(
    files: TFile[],
    processor: (file: TFile) => Promise<void>,
    description: string
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const BATCH_SIZE = 10;
      let index = 0;
      const notice = showNotice('', 0); // Indefinite notice

      const processBatch = () => {
        // End condition
        if (index >= files.length) {
          notice.hide();
          resolve();
          // The calling function will show the final completion notice.
          return;
        }

        notice.setMessage(`${description}: ${index}/${files.length}`);
        const batch = files.slice(index, index + BATCH_SIZE);

        Promise.all(batch.map(processor))
          .then(() => {
            index += BATCH_SIZE;
            // Yield to the main thread before processing the next batch
            window.setTimeout(processBatch, 20);
          })
          .catch(err => {
            console.error('Error during bulk processing batch', err);
            notice.hide();
            showNotice(t('notices.bulkUpdateError'));
            reject(err instanceof Error ? err : new Error(String(err)));
          });
      };

      processBatch();
    });
  }

  async #setupLocalServer(): Promise<void> {
    if (PluginState.isMobile()) {
      return;
    }
    const settings = PluginState.getSettings();
    if (this.#localServer) {
      if (!settings.enableLocalServer || this.#localServer.port !== settings.localServerPort) {
        await this.#localServer.stop();
        this.#localServer = null;
      }
    }
    if (settings.enableLocalServer && !this.#localServer) {
      const { LocalServer } = await import('./api/LocalServer');
      this.#localServer = new LocalServer(this.api, settings.localServerPort);
      try {
        await this.#localServer.start();
      } catch (err: unknown) {
        const errorObj = err as Error;
        showNotice(t('notices.restServerFailedStart', { error: errorObj.message || String(err) }));
        this.#localServer = null;
      }
    }
  }
}
