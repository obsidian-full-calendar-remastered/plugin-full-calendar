/**
 * @file index.ts
 * @brief Public interface and coordinator for the Full Calendar Agent feature.
 *
 * @license See LICENSE.md
 */

import type FullCalendarPlugin from '../../main';
import { PluginState } from '../../core/PluginState';
import { SettingsOps, type SettingsOperation } from '../../core/settings';
import { AgentStorage } from './core/AgentStorage';
import { AgentAuditLogger } from './core/AgentAuditLogger';
import { AgentCalendarBridge } from './tools/AgentCalendarBridge';
import { SpecLoader } from './core/SpecLoader';
import { AgentClient } from './core/AgentClient';
import { AgentEngine } from './core/AgentEngine';
import { buildByokClientOptions } from './core/agentSettings';
import { createPluginManagedSubsystem } from './core/createPluginManagedSubsystem';
import type { IAgentClient } from './domain/contracts/IAgentClient';
import {
  type ManagedAgentSubsystem,
  promptManagedOnboarding,
  resolveEffectiveManagedTier
} from './infrastructure/managed';
import {
  MANAGED_LOW_CREDIT_RATIO,
  type ManagedPlanTier
} from './infrastructure/managed/protocol/managedTypes';
import {
  formatCompactNumber,
  getManagedPlanName
} from './infrastructure/managed/ui/managedPlanLabels';
import { startTrialWithVerification } from './infrastructure/managed/ui/ExternalVerificationModal';
import { AgentWriteBar } from './ui/AgentWriteBar';
import { AgentSidebarView, FULL_CALENDAR_AGENT_VIEW } from './ui/AgentSidebarView';
import { openAgentSidebarLeaf } from './ui/openAgentSidebar';
import { openAgentSettingsModal, renderAgentSettings } from './ui/renderAgentSettings';
import { t } from '../i18n/i18n';
import './ui/styles/agent.css';

export class AgentManager {
  private plugin: FullCalendarPlugin;
  public storage: AgentStorage;
  public logger: AgentAuditLogger;
  public bridge: AgentCalendarBridge;
  public specLoader: SpecLoader;
  private byokClient: AgentClient;
  public engine: AgentEngine;
  private managedSubsystem: ManagedAgentSubsystem | null = null;

  constructor(plugin: FullCalendarPlugin) {
    this.plugin = plugin;
    this.storage = new AgentStorage(plugin);
    this.logger = new AgentAuditLogger(this.storage);
    this.bridge = new AgentCalendarBridge(this.logger);
    this.specLoader = new SpecLoader(this.storage, this.bridge, this.logger);
    this.byokClient = new AgentClient(buildByokClientOptions(), this.logger);

    this.engine = new AgentEngine(
      this.resolveActiveClient(),
      this.storage,
      this.logger,
      this.bridge,
      this.specLoader
    );
    this.engine.setContextBudgetResolver(() => {
      const mode = PluginState.getSettings().agent?.mode ?? 'managed';
      if (mode !== 'managed') {
        return { tier: 'byok', lowBudgetRemaining: false };
      }
      const tier = this.getActiveManagedTier() ?? 'trial';
      const snap = this.getManagedSubsystem().usageService.getUsageSnapshot();
      const monthlyLow =
        snap && snap.totalCredits > 0
          ? snap.remainingCredits / snap.totalCredits < MANAGED_LOW_CREDIT_RATIO
          : false;
      const sameUtcDay = snap
        ? new Date(snap.syncedAt).toISOString().slice(0, 10) ===
          new Date().toISOString().slice(0, 10)
        : false;
      const effectiveDailyUsed =
        snap && typeof snap.dailyCreditsUsed === 'number'
          ? sameUtcDay
            ? snap.dailyCreditsUsed
            : 0
          : undefined;
      const dailyLow =
        snap &&
        typeof snap.dailyCreditsLimit === 'number' &&
        snap.dailyCreditsLimit > 0 &&
        typeof effectiveDailyUsed === 'number'
          ? (snap.dailyCreditsLimit - effectiveDailyUsed) / snap.dailyCreditsLimit <
            MANAGED_LOW_CREDIT_RATIO
          : false;
      return { tier, lowBudgetRemaining: monthlyLow || dailyLow };
    });
  }

  public getManagedSubsystem(): ManagedAgentSubsystem {
    if (!this.managedSubsystem) {
      this.managedSubsystem = createPluginManagedSubsystem(this.plugin.app, this.logger);
    }
    return this.managedSubsystem;
  }

  private resolveActiveClient(): IAgentClient {
    const mode = PluginState.getSettings().agent?.mode ?? 'managed';
    if (mode === 'managed') {
      return this.getManagedSubsystem().client;
    }
    return this.byokClient;
  }

  public async ensureReadyBeforeSend(): Promise<boolean> {
    const allSettings = PluginState.getSettings();
    const mode = allSettings.agent?.mode ?? 'managed';
    if (mode !== 'managed') {
      return true;
    }

    const subsystem = this.getManagedSubsystem();
    if (subsystem.activationService.hasActiveSession()) {
      return true;
    }

    return promptManagedOnboarding({
      app: this.plugin.app,
      accountService: subsystem.accountService,
      activationService: subsystem.activationService,
      onAcknowledgeTrial: async () => {
        await this.acknowledgeManagedOnboarding(false);
      },
      onSwitchToByok: async () => {
        await this.switchToByokAndOpenSettings();
      }
    });
  }

  private async acknowledgeManagedOnboarding(switchToByok = false): Promise<void> {
    const ops: SettingsOperation[] = [
      SettingsOps.set(['agent', 'managed', 'onboardingAcknowledged'], true)
    ];
    if (switchToByok) {
      ops.push(SettingsOps.set(['agent', 'mode'], 'byok'));
    }
    await PluginState.patchSettings(ops);
    this.updateSettings();
  }

  public openSettings(): void {
    openAgentSettingsModal(this.plugin, this.storage, this.logger, this.bridge);
  }

  public async switchToByokAndOpenSettings(): Promise<void> {
    await this.acknowledgeManagedOnboarding(true);
    this.openSettings();
  }

  private getActiveManagedTier(): ManagedPlanTier | null {
    const mode = PluginState.getSettings().agent?.mode ?? 'managed';
    if (mode !== 'managed') {
      return null;
    }
    const subsystem = this.getManagedSubsystem();
    const effective = resolveEffectiveManagedTier({
      hasActiveSession: subsystem.activationService.hasActiveSession(),
      localKind: subsystem.activationService.getLocalSessionKind(),
      snapshotTier: subsystem.usageService.getUsageSnapshot()?.planTier,
      syncedTier: PluginState.getSettings().agent?.managed?.planTier
    });
    return effective ?? 'trial';
  }

  private getManagedOnboardingOptions() {
    return {
      shouldShow: () => {
        const mode = PluginState.getSettings().agent?.mode ?? 'managed';
        if (mode !== 'managed') return false;
        return !this.getManagedSubsystem().activationService.hasActiveSession();
      },
      isTrialClaimedOnAnotherDevice: () =>
        this.getManagedSubsystem().accountService.isTrialClaimedOnAnotherDevice(),
      onStartTrial: async () => {
        const subsystem = this.getManagedSubsystem();
        const activated = await startTrialWithVerification(
          this.plugin.app,
          subsystem.accountService,
          () => undefined
        );
        if (activated) {
          await this.acknowledgeManagedOnboarding(false);
        }
        return activated;
      },
      onActivateLicense: async (rawKey: string) => {
        const subsystem = this.getManagedSubsystem();
        await subsystem.activationService.activateLicense(rawKey);
        await this.acknowledgeManagedOnboarding(false);
      },
      onSwitchToByok: async () => {
        await this.switchToByokAndOpenSettings();
      }
    };
  }

  private getPlanStripState(): { label: string; showUpgrade: boolean; isWarning: boolean } {
    const ag = PluginState.getSettings().agent;
    const mode = ag?.mode ?? 'managed';
    if (mode === 'byok') {
      return {
        label: t('agent.managed.statusBar.byok'),
        showUpgrade: false,
        isWarning: false
      };
    }

    const subsystem = this.getManagedSubsystem();
    if (!subsystem.activationService.hasActiveSession()) {
      if (subsystem.accountService.isTrialClaimedOnAnotherDevice()) {
        return {
          label: t('agent.managed.trialOnOtherDeviceStrip'),
          showUpgrade: true,
          isWarning: true
        };
      }
      return {
        label: t('agent.managed.statusBar.freePlanReady', {
          plan: getManagedPlanName('trial')
        }),
        showUpgrade: false,
        isWarning: false
      };
    }

    const snapshot = subsystem.usageService.getUsageSnapshot();
    if (!snapshot) {
      const tier =
        resolveEffectiveManagedTier({
          hasActiveSession: true,
          localKind: subsystem.activationService.getLocalSessionKind(),
          syncedTier: ag?.managed?.planTier
        }) ?? 'trial';
      return {
        label: t('agent.managed.statusBar.connected', { plan: getManagedPlanName(tier) }),
        showUpgrade: false,
        isWarning: false
      };
    }

    // The same balance and low threshold as the settings bar and the context budget.
    const ratio =
      snapshot.totalCredits > 0
        ? Math.max(0, Math.min(1, snapshot.remainingCredits / snapshot.totalCredits))
        : 0;
    const isLow = ratio < MANAGED_LOW_CREDIT_RATIO || snapshot.status !== 'active';

    return {
      label: t('agent.managed.statusBar.credits', {
        plan: getManagedPlanName(snapshot.planTier),
        credits: formatCompactNumber(snapshot.remainingCredits),
        percent: Math.round(ratio * 100)
      }),
      showUpgrade: snapshot.planTier === 'trial' && isLow,
      isWarning: isLow
    };
  }

  public async init(): Promise<void> {
    await this.storage.ensureDir();
    await this.engine.init();
    this.registerViewsAndCommands();
  }

  private registerViewsAndCommands(): void {
    this.plugin.registerView(
      FULL_CALENDAR_AGENT_VIEW,
      leaf =>
        new AgentSidebarView(
          leaf,
          this.plugin,
          this.engine,
          this.logger,
          this.bridge,
          undefined,
          () => this.ensureReadyBeforeSend(),
          {
            onOpenSettings: () => this.openSettings(),
            onSwitchToByok: () => this.switchToByokAndOpenSettings(),
            isManagedMode: () => (PluginState.getSettings().agent?.mode ?? 'managed') === 'managed',
            getManagedPlanTier: () => this.getActiveManagedTier(),
            getManagedUsageSnapshot: () =>
              this.managedSubsystem?.usageService.getUsageSnapshot() ?? null,
            managedOnboarding: this.getManagedOnboardingOptions(),
            getPlanStripState: () => this.getPlanStripState(),
            subscribePlanUpdates: listener => {
              const mode = PluginState.getSettings().agent?.mode ?? 'managed';
              if (mode !== 'managed' && !this.managedSubsystem) {
                return () => undefined;
              }
              return this.getManagedSubsystem().usageService.subscribe(() => listener());
            }
          }
        )
    );

    this.plugin.addRibbonIcon('bot', t('commands.openCalendarAgent'), async () => {
      await this.openSidebarView();
    });

    this.plugin.addCommand({
      id: 'full-calendar-agent-bar',
      name: t('commands.openCalendarAgent'),
      callback: async () => {
        await this.openSidebarView();
      }
    });

    const workspaceEvents = this.plugin.app.workspace as unknown as {
      on: (name: string, cb: () => void) => import('obsidian').EventRef;
    };
    this.plugin.registerEvent(
      workspaceEvents.on('full-calendar:settings-updated', () => {
        this.updateSettings();
      })
    );
  }

  public unload(): void {
    // Safe cleanup hook
  }

  public updateSettings(): void {
    this.byokClient.updateOptions(buildByokClientOptions());
    this.engine.setClient(this.resolveActiveClient());
    this.engine.notifySettingsUpdated();
  }

  public createWriteBar(
    containerEl: HTMLElement,
    onEventMutated?: () => void,
    onOpenSidebar?: (initialPrompt?: string) => void,
    parentComponent?: import('obsidian').Component
  ): AgentWriteBar {
    return new AgentWriteBar(
      containerEl,
      this.plugin.app,
      this.engine,
      this.logger,
      this.bridge,
      onEventMutated,
      onOpenSidebar ?? ((initialPrompt?: string) => void this.openSidebarView(initialPrompt)),
      parentComponent,
      () => this.ensureReadyBeforeSend(),
      () => this.openSettings(),
      () => this.switchToByokAndOpenSettings(),
      () => (PluginState.getSettings().agent?.mode ?? 'managed') === 'managed',
      () => this.getActiveManagedTier()
    );
  }

  public async openSidebarView(initialPrompt?: string): Promise<void> {
    await openAgentSidebarLeaf(this.plugin.app, initialPrompt);
  }

  public renderSettings(containerEl: HTMLElement, onClose?: () => void): void {
    renderAgentSettings(containerEl, this.plugin, this.storage, this.logger, this.bridge, onClose);
  }
}

export type {
  IAgentClient,
  StreamCallbacks,
  CompletionResult,
  ChatCompletionRequestConfig,
  ConnectionTestResult
} from './domain/contracts/IAgentClient';
export type {
  ChatMessage,
  EventProposal,
  AuditEntry,
  AgentSession,
  AgentSessionSummary
} from './types';
