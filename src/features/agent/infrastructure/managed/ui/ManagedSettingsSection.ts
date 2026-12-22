/**
 * @file ManagedSettingsSection.ts
 * @brief Settings UI for Managed AI plan overview, WTC balance transparency, free trial, and Paddle activation.
 *
 * @license See LICENSE.md
 */

import { type App, Setting } from 'obsidian';
import { t } from '../../../../i18n/i18n';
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
  getPricingPlanUrl
} from '../protocol/managedTypes';

declare const __FCR_BUILD_ENV__: 'production' | 'staging' | undefined;
import { resolveEffectiveManagedTier } from '../identity/ManagedSessionStore';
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
  pledgeEl.createEl('strong', { text: t('agent.managed.pledgeLabel') });
  pledgeEl.createSpan({
    text: t('agent.managed.pledgeBody')
  });

  // 1. Visual Plan & Free Trial Comparison Grid
  const plansGrid = containerEl.createDiv({ cls: 'ofc-managed-plans-grid' });
  const hasSession = deps.activationService.hasActiveSession();
  const localKind = deps.activationService.getLocalSessionKind();
  const cachedSnapshot = deps.usageService.getUsageSnapshot();
  const syncedTier = deps.getManagedSettings().planTier;
  const activeTier = resolveEffectiveManagedTier({
    hasActiveSession: hasSession,
    localKind,
    snapshotTier: cachedSnapshot?.planTier,
    syncedTier
  });

  for (const plan of PLAN_CARDS) {
    const isActivePlan = activeTier === plan.id && hasSession;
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
        text: isActivePlan
          ? t('agent.managed.currentPlan')
          : t('agent.managed.upgradeTo', { plan: plan.title }),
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
  const trialClaimedElsewhere = deps.accountService.isTrialClaimedOnAnotherDevice();
  const canReconnectLocalTrial = deps.accountService.canReconnectTrialOnThisDevice();
  const statusContainer = containerEl.createDiv({ cls: 'ofc-managed-status-panel' });
  const renderSummary = (snapshot: AccountUsageSnapshot | null) => {
    statusContainer.empty();
    const currentlyActive = deps.activationService.hasActiveSession();

    if (!currentlyActive || !snapshot) {
      const trialCreditsStr = formatNumber(MANAGED_PLAN_CATALOG.trial.grantWtc);
      const displayPlan = activeTier ?? (canReconnectLocalTrial ? 'trial' : undefined);
      statusContainer.createEl('p', {
        cls: 'ofc-managed-status-line',
        text: trialClaimedElsewhere
          ? t('agent.managed.trialClaimedOtherDeviceStatus')
          : displayPlan
            ? t('agent.managed.configuredPlanStatus', { plan: displayPlan })
            : t('agent.managed.noActiveSessionStatus', { credits: trialCreditsStr })
      });
      statusContainer.createEl('p', {
        cls: 'ofc-managed-status-sub',
        text: t('agent.managed.creditWeights')
      });
      return;
    }

    const remainingWtc = microcreditsToWtc(snapshot.remainingMicrocredits);
    const totalWtc = microcreditsToWtc(snapshot.totalMicrocredits);

    statusContainer.createEl('p', {
      cls: 'ofc-managed-status-line',
      text: t('agent.managed.activePlanStatus', {
        plan: snapshot.planTier.toUpperCase(),
        status: snapshot.status,
        remaining: formatNumber(remainingWtc),
        total: formatNumber(totalWtc)
      })
    });
    statusContainer.createEl('p', {
      cls: 'ofc-managed-status-sub',
      text: t('agent.managed.billingPeriodStatus', {
        start: snapshot.periodStart.slice(0, 10),
        end: snapshot.periodEnd.slice(0, 10),
        uncached: formatNumber(snapshot.uncachedInputTokensUsed),
        cached: formatNumber(snapshot.cachedInputTokensUsed),
        output: formatNumber(snapshot.outputTokensUsed)
      })
    });
  };

  renderSummary(deps.usageService.getUsageSnapshot());

  // 3. Free trial registration (hidden when a session is active or the vault's trial is already claimed on another device)
  if (!deps.activationService.hasActiveSession() && !trialClaimedElsewhere) {
    new Setting(containerEl)
      .setName(t('agent.managed.freeTrialName'))
      .setDesc(
        t('agent.managed.freeTrialDesc', {
          credits: formatNumber(MANAGED_PLAN_CATALOG.trial.grantWtc)
        })
      )
      .addButton(btn => {
        btn.setCta();
        bindAsyncButtonAction(
          btn,
          {
            idleText: t('agent.welcome.startFreeTrial'),
            busyText: t('agent.managed.registering'),
            fallbackError: t('agent.managed.unableToStartTrial')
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
  const currentMasked =
    hasSession &&
    (localKind === 'paid' || (!localKind && (activeTier === 'pro' || activeTier === 'power')))
      ? deps.getManagedSettings().licenseKeyMasked
      : undefined;
  new Setting(containerEl)
    .setName(t('agent.managed.licenseActivationName'))
    .setDesc(
      currentMasked
        ? t('agent.managed.licenseActivationDescActive', { masked: currentMasked })
        : t('agent.managed.licenseActivationDescEmpty')
    )
    .addText(text => {
      text.inputEl.type = 'password';
      text.setPlaceholder(t('agent.welcome.pasteLicensePlaceholder')).onChange(val => {
        rawLicenseInput = val.trim();
      });
    })
    .addButton(btn => {
      bindAsyncButtonAction(
        btn,
        {
          idleText: t('agent.managed.activateKey'),
          busyText: t('agent.welcome.activating'),
          fallbackError: t('agent.managed.activationFailed')
        },
        async () => {
          if (!rawLicenseInput) {
            showNotice(t('agent.managed.enterYourLicenseNotice'));
            return;
          }
          await deps.activationService.activateLicense(rawLicenseInput);
          rawLicenseInput = '';
          showNotice(t('agent.managed.deviceActivatedNotice'));
          deps.onStateChanged?.();
          renderManagedSettingsSection(containerEl, deps);
        }
      );
    });

  // 5. Usage sync & deactivation (only shown when this device has a session or can reconnect its own trial)
  if (hasSession || canReconnectLocalTrial) {
    const canDeactivateDevice =
      hasSession &&
      (localKind === 'paid' || (!localKind && (activeTier === 'pro' || activeTier === 'power')));
    const syncSetting = new Setting(containerEl)
      .setName(t('agent.managed.accountSyncName'))
      .setDesc(
        canDeactivateDevice
          ? t('agent.managed.accountSyncDescDeactivate')
          : t('agent.managed.accountSyncDescRefresh')
      )
      .addButton(btn => {
        bindAsyncButtonAction(
          btn,
          {
            idleText: t('agent.managed.refreshBalance'),
            fallbackError: t('agent.managed.unableToRefreshBalance')
          },
          async () => {
            const wasActive = deps.activationService.hasActiveSession();
            try {
              const fresh = await deps.usageService.refreshUsage();
              showNotice(t('agent.managed.balanceRefreshedNotice'));
              if (!wasActive || fresh.planTier !== activeTier) {
                deps.onStateChanged?.();
                renderManagedSettingsSection(containerEl, deps);
              } else {
                renderSummary(fresh);
              }
            } catch (err) {
              if (wasActive && !deps.activationService.hasActiveSession()) {
                deps.onStateChanged?.();
                renderManagedSettingsSection(containerEl, deps);
              }
              throw err;
            }
          }
        );
      });

    if (canDeactivateDevice) {
      syncSetting.addButton(btn => {
        btn.setClass('mod-warning');
        bindAsyncButtonAction(
          btn,
          {
            idleText: t('agent.managed.deactivateDevice'),
            fallbackError: t('agent.managed.deactivationFailed')
          },
          async () => {
            await deps.activationService.deactivateDevice();
            showNotice(t('agent.managed.deviceDeactivatedNotice'));
            deps.onStateChanged?.();
            renderManagedSettingsSection(containerEl, deps);
          }
        );
      });
    }
  }

  // 6. Non-production gateway override (hidden in production builds)
  if ((typeof __FCR_BUILD_ENV__ !== 'undefined' ? __FCR_BUILD_ENV__ : 'staging') !== 'production') {
    new Setting(containerEl)
      .setName(t('agent.managed.stagingGatewayName'))
      .setDesc(t('agent.managed.stagingGatewayDesc'))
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
