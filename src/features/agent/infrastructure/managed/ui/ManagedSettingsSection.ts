/**
 * @file ManagedSettingsSection.ts
 * @brief Settings UI for Managed AI plan overview, WTC balance transparency, free trial, and Paddle activation.
 *
 * @license See LICENSE.md
 */

import { type App, Setting } from 'obsidian';
import { microcreditsToWtc } from '../../../domain/Usage';
import { bindAsyncButtonAction } from '../../../ui/uiButtonUtils';
import { openExternalUrl } from '../../../../../utils/openExternalUrl';
import { showNotice } from '../../../../../utils/showNotice';
import type { ManagedAgentSettings } from '../../../../../types/settings';
import {
  type AccountUsageSnapshot,
  type IManagedAccountService,
  type IManagedActivationService,
  type IManagedUsageService,
  MANAGED_PLAN_CATALOG,
  type ManagedPlanSpec,
  getBuildEnvironment,
  getPricingPlanUrl
} from '../protocol/managedTypes';
import { startTrialWithVerification } from './ExternalVerificationModal';

export interface ManagedSettingsSectionDeps {
  app: App;
  accountService: IManagedAccountService;
  activationService: IManagedActivationService;
  usageService: IManagedUsageService;
  getManagedSettings: () => ManagedAgentSettings;
  saveSettings: () => Promise<void>;
  onStateChanged?: () => void;
}

const PLAN_CARDS: ManagedPlanSpec[] = [
  MANAGED_PLAN_CATALOG.trial,
  MANAGED_PLAN_CATALOG.pro,
  MANAGED_PLAN_CATALOG.power
];

function formatNumber(n: number): string {
  return n.toLocaleString('en-US');
}

export function renderManagedSettingsSection(
  containerEl: HTMLElement,
  deps: ManagedSettingsSectionDeps
): void {
  containerEl.empty();

  // 0. No-Paywall Pledge & Transparency Note
  const pledgeEl = containerEl.createDiv({ cls: 'ofc-managed-pledge' });
  pledgeEl.createEl('strong', { text: 'No-paywall pledge: ' });
  pledgeEl.createSpan({
    text: '100% of features work free with any OpenAI-compatible key (cloud or local). Subscribing covers your managed EU AI usage and directly funds Full Calendar Remastered development.'
  });

  // 1. Visual Plan & Free Trial Comparison Grid
  const plansGrid = containerEl.createDiv({ cls: 'ofc-managed-plans-grid' });
  const activeTier =
    deps.usageService.getUsageSnapshot()?.planTier ?? deps.getManagedSettings().planTier;

  for (const plan of PLAN_CARDS) {
    const isActivePlan = activeTier === plan.id && deps.activationService.hasActiveSession();
    const card = plansGrid.createDiv({
      cls: isActivePlan
        ? 'ofc-managed-plan-card ofc-managed-plan-card-active'
        : 'ofc-managed-plan-card'
    });

    const header = card.createDiv({ cls: 'ofc-managed-plan-header' });
    header.createSpan({ cls: 'ofc-managed-plan-title', text: plan.title });
    header.createSpan({ cls: 'ofc-managed-plan-price', text: plan.priceLabel });

    card.createDiv({ cls: 'ofc-managed-plan-allowance', text: plan.allowanceSummary });
    card.createDiv({ cls: 'ofc-managed-plan-estimate', text: plan.estimatedRequestsLabel });

    const list = card.createEl('ul', { cls: 'ofc-managed-plan-features' });
    for (const item of plan.details) {
      list.createEl('li', { text: item });
    }

    if (plan.id === 'pro' || plan.id === 'power') {
      const ctaBtn = card.createEl('button', {
        cls: plan.id === 'pro' ? 'mod-cta ofc-managed-plan-cta' : 'ofc-managed-plan-cta',
        text: isActivePlan ? 'Current plan' : `Upgrade to ${plan.title}`,
        attr: { type: 'button' }
      });
      ctaBtn.disabled = isActivePlan;
      if (!isActivePlan) {
        const planId = plan.id;
        ctaBtn.addEventListener('click', () => {
          openExternalUrl(getPricingPlanUrl(planId));
        });
      }
    }
  }

  // 2. Live Account & Credit Balance Banner
  const statusContainer = containerEl.createDiv({ cls: 'ofc-managed-status-panel' });
  const renderSummary = (snapshot: AccountUsageSnapshot | null) => {
    statusContainer.empty();
    const meta = deps.getManagedSettings();

    if (!deps.activationService.hasActiveSession() || !snapshot) {
      const trialCreditsStr = formatNumber(MANAGED_PLAN_CATALOG.trial.grantWtc);
      statusContainer.createEl('p', {
        cls: 'ofc-managed-status-line',
        text: meta.planTier
          ? `Configured plan: ${meta.planTier}. Click "Refresh balance" or activate a license key below.`
          : `No active session yet. Click "Start free trial" below for ${trialCreditsStr} free credits or paste a license key.`
      });
      statusContainer.createEl('p', {
        cls: 'ofc-managed-status-sub',
        text: 'Credit weights: 1 uncached input token = 1 credit · 1 cached input token = 0.1 credits · 1 output token = 4 credits.'
      });
      return;
    }

    const remainingWtc = microcreditsToWtc(snapshot.remainingMicrocredits);
    const totalWtc = microcreditsToWtc(snapshot.totalMicrocredits);

    statusContainer.createEl('p', {
      cls: 'ofc-managed-status-line',
      text: `Active plan: ${snapshot.planTier.toUpperCase()} (${snapshot.status}) · Remaining credits: ${formatNumber(remainingWtc)} / ${formatNumber(totalWtc)}`
    });
    statusContainer.createEl('p', {
      cls: 'ofc-managed-status-sub',
      text: `Billing period: ${snapshot.periodStart.slice(0, 10)} to ${snapshot.periodEnd.slice(0, 10)} · Tokens used — uncached input: ${formatNumber(snapshot.uncachedInputTokensUsed)}, cached input: ${formatNumber(snapshot.cachedInputTokensUsed)}, output: ${formatNumber(snapshot.outputTokensUsed)} (4x rate).`
    });
  };

  renderSummary(deps.usageService.getUsageSnapshot());

  // 3. Free trial registration (hidden when a trial or paid license session is already active)
  if (!deps.activationService.hasActiveSession()) {
    new Setting(containerEl)
      .setName('Free trial')
      .setDesc(
        `Activate your one-time ${formatNumber(MANAGED_PLAN_CATALOG.trial.grantWtc)}-credit lifetime free trial on this device.`
      )
      .addButton(btn => {
        btn.setCta();
        bindAsyncButtonAction(
          btn,
          {
            idleText: 'Start free trial',
            busyText: 'Registering...',
            fallbackError: 'Unable to start trial.'
          },
          async () => {
            const activated = await startTrialWithVerification(
              deps.app,
              deps.accountService,
              () => undefined
            );
            if (activated) {
              deps.onStateChanged?.();
              renderManagedSettingsSection(containerEl, deps);
            }
          }
        );
      });
  }

  // 4. License key activation (Pro $7 / Power $11)
  let rawLicenseInput = '';
  const currentMasked = deps.getManagedSettings().licenseKeyMasked;
  new Setting(containerEl)
    .setName('License key activation')
    .setDesc(
      currentMasked
        ? `Active license: ${currentMasked}. Paste a new key to switch plans or devices.`
        : 'Paste your Pro ($7/mo) or Power ($11/mo) license key from your purchase email.'
    )
    .addText(text => {
      text.inputEl.type = 'password';
      text.setPlaceholder('Paste license key').onChange(val => {
        rawLicenseInput = val.trim();
      });
    })
    .addButton(btn => {
      bindAsyncButtonAction(
        btn,
        {
          idleText: 'Activate key',
          busyText: 'Activating...',
          fallbackError: 'Activation failed.'
        },
        async () => {
          if (!rawLicenseInput) {
            showNotice('Please enter your license key.');
            return;
          }
          await deps.activationService.activateLicense(rawLicenseInput);
          rawLicenseInput = '';
          showNotice('Device activated successfully.');
          deps.onStateChanged?.();
          renderManagedSettingsSection(containerEl, deps);
        }
      );
    });

  // 5. Usage sync & deactivation (deactivation only applies to multi-device paid plans)
  const canDeactivateDevice =
    deps.activationService.hasActiveSession() && (activeTier === 'pro' || activeTier === 'power');
  const syncSetting = new Setting(containerEl)
    .setName('Account synchronization')
    .setDesc(
      canDeactivateDevice
        ? 'Refresh server-authoritative credit balance or release this device activation.'
        : 'Refresh server-authoritative credit balance.'
    )
    .addButton(btn => {
      bindAsyncButtonAction(
        btn,
        {
          idleText: 'Refresh balance',
          fallbackError: 'Unable to refresh balance.'
        },
        async () => {
          const fresh = await deps.usageService.refreshUsage();
          renderSummary(fresh);
          showNotice('Balance refreshed.');
        }
      );
    });

  if (canDeactivateDevice) {
    syncSetting.addButton(btn => {
      btn.setClass('mod-warning');
      bindAsyncButtonAction(
        btn,
        {
          idleText: 'Deactivate device',
          fallbackError: 'Deactivation failed.'
        },
        async () => {
          await deps.activationService.deactivateDevice();
          showNotice('Device deactivated and local credentials cleared.');
          deps.onStateChanged?.();
          renderManagedSettingsSection(containerEl, deps);
        }
      );
    });
  }

  // 6. Non-production gateway override (hidden in production builds)
  if (getBuildEnvironment() !== 'production') {
    new Setting(containerEl)
      .setName('Staging gateway endpoint')
      .setDesc('Non-production builds only. Production builds always use the official gateway.')
      .addText(text => {
        text
          .setPlaceholder('https://staging-gateway.full-calendar-remastered.in')
          .setValue(deps.getManagedSettings().gatewayUrl || '')
          .onChange(async val => {
            deps.getManagedSettings().gatewayUrl = val.trim();
            await deps.saveSettings();
          });
      });
  }
}
