/**
 * @file ManagedSettingsSection.ts
 * @brief Settings UI for Managed AI plan overview, credit balance progress, free plan, and Paddle activation.
 *
 * @license See LICENSE.md
 */

import { type App, Setting } from 'obsidian';
import { t } from '../../../../i18n/i18n';
import { bindAsyncButtonAction } from '../../../ui/uiButtonUtils';
import { openExternalUrl } from '../../../../../utils/openExternalUrl';
import { setCssProps } from '../../../../../utils/domUtils';
import { showNotice } from '../../../../../utils/showNotice';
import { PluginState } from '../../../../../core/PluginState';
import { SettingsOps } from '../../../../../core/settings';
import type { ManagedAgentSettings } from '../../../../../types/settings';
import {
  type AccountUsageSnapshot,
  type IManagedAccountService,
  type IManagedActivationService,
  type IManagedUsageService,
  MANAGED_LOW_CREDIT_RATIO,
  MANAGED_PLAN_CATALOG,
  MANAGED_PLAN_ORDER,
  STAGING_GATEWAY_URL,
  getManagedUpgradeTarget,
  getPricingPlanUrl
} from '../protocol/managedTypes';
import { resolveEffectiveManagedTier } from '../identity/ManagedSessionStore';
import { startTrialWithVerification } from './ExternalVerificationModal';
import {
  formatCompactNumber,
  formatCredits,
  getCreditRateValues,
  getManagedPlanAllowance,
  getManagedPlanDetails,
  getManagedPlanEstimate,
  getManagedPlanName,
  getManagedPlanPriceLabel,
  getManagedStatusLabel,
  getPaidPlanValues,
  getTrialClaimedElsewhereValues
} from './managedPlanLabels';

declare const __FCR_BUILD_ENV__: 'production' | 'staging' | undefined;

export interface ManagedSettingsSectionDeps {
  app: App;
  accountService: IManagedAccountService;
  activationService: IManagedActivationService;
  usageService: IManagedUsageService;
  getManagedSettings: () => ManagedAgentSettings;
  saveSettings: () => Promise<void>;
  setGatewayUrl?: (gatewayUrl: string) => Promise<void>;
  onStateChanged?: () => void;
}

export function renderManagedSettingsSection(
  containerEl: HTMLElement,
  deps: ManagedSettingsSectionDeps
): void {
  containerEl.empty();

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
  const isPaidActive =
    hasSession && (activeTier === 'pro' || activeTier === 'power' || localKind === 'paid');
  const trialClaimedElsewhere = deps.accountService.isTrialClaimedOnAnotherDevice();
  const canReconnectLocalTrial = deps.accountService.canReconnectTrialOnThisDevice();

  containerEl.addClass('ofc-managed-section');

  // 1. TOP: Active Account, Credit Balance Bar & Quick Sync Actions
  const accountCardEl = containerEl.createDiv({ cls: 'ofc-managed-account-card' });

  const renderAccountCard = (snapshot: AccountUsageSnapshot | null) => {
    accountCardEl.empty();
    const currentlyActive = deps.activationService.hasActiveSession();

    if (!currentlyActive || !snapshot) {
      const displayPlan = activeTier ?? (canReconnectLocalTrial ? 'trial' : undefined);
      const topRow = accountCardEl.createDiv({ cls: 'ofc-managed-account-header' });
      topRow.createDiv({
        cls: 'ofc-managed-account-title',
        text: trialClaimedElsewhere
          ? t('agent.managed.trialClaimedOtherDeviceStatus', getTrialClaimedElsewhereValues())
          : displayPlan
            ? t('agent.managed.account.configuredPlan', { plan: getManagedPlanName(displayPlan) })
            : t('agent.managed.account.startWithFreeCredits', {
                credits: formatCredits(MANAGED_PLAN_CATALOG.trial.grantCredits)
              })
      });

      if (canReconnectLocalTrial) {
        const actions = topRow.createDiv({ cls: 'ofc-managed-account-actions' });
        const refreshBtn = actions.createEl('button', {
          cls: 'ofc-managed-inline-btn',
          text: t('agent.managed.refreshBalance'),
          attr: { type: 'button' }
        });
        refreshBtn.addEventListener('click', () => {
          void (async () => {
            refreshBtn.disabled = true;
            try {
              const fresh = await deps.usageService.refreshUsage();
              showNotice(t('agent.managed.balanceRefreshedNotice'));
              if (fresh.planTier !== activeTier) {
                deps.onStateChanged?.();
                renderManagedSettingsSection(containerEl, deps);
              } else {
                renderAccountCard(fresh);
              }
            } catch (err) {
              showNotice(
                err instanceof Error ? err.message : t('agent.managed.unableToRefreshBalance')
              );
            } finally {
              refreshBtn.disabled = false;
            }
          })();
        });
      }

      const subRow = accountCardEl.createDiv({ cls: 'ofc-managed-account-meta' });
      subRow.createSpan({ text: t('agent.managed.account.creditRates', getCreditRateValues()) });
      return;
    }

    const totalCredits = snapshot.totalCredits;
    const remainingCredits = snapshot.remainingCredits;
    const usedPct =
      totalCredits > 0
        ? Math.min(
            100,
            Math.max(0, Math.round(((totalCredits - remainingCredits) / totalCredits) * 100))
          )
        : 0;
    const remainingPct = Math.max(0, 100 - usedPct);
    const tierName = getManagedPlanName(snapshot.planTier);
    const canDeactivateDevice =
      localKind === 'paid' ||
      (!localKind && (snapshot.planTier === 'pro' || snapshot.planTier === 'power'));

    const headerRow = accountCardEl.createDiv({ cls: 'ofc-managed-account-header' });
    const badgeGroup = headerRow.createDiv({ cls: 'ofc-managed-badge-group' });
    badgeGroup.createSpan({
      cls: 'ofc-managed-plan-pill',
      text: t('agent.managed.account.planPill', { plan: tierName })
    });
    badgeGroup.createSpan({
      cls:
        snapshot.status === 'active'
          ? 'ofc-managed-status-pill is-active'
          : 'ofc-managed-status-pill is-warn',
      text: getManagedStatusLabel(snapshot.status)
    });

    const actions = headerRow.createDiv({ cls: 'ofc-managed-account-actions' });
    const refreshBtn = actions.createEl('button', {
      cls: 'ofc-managed-inline-btn',
      text: t('agent.managed.refreshBalance'),
      attr: { type: 'button' }
    });
    refreshBtn.addEventListener('click', () => {
      void (async () => {
        refreshBtn.disabled = true;
        try {
          const fresh = await deps.usageService.refreshUsage();
          showNotice(t('agent.managed.balanceRefreshedNotice'));
          if (fresh.planTier !== activeTier) {
            deps.onStateChanged?.();
            renderManagedSettingsSection(containerEl, deps);
          } else {
            renderAccountCard(fresh);
          }
        } catch (err) {
          if (!deps.activationService.hasActiveSession()) {
            deps.onStateChanged?.();
            renderManagedSettingsSection(containerEl, deps);
          }
          showNotice(
            err instanceof Error ? err.message : t('agent.managed.unableToRefreshBalance')
          );
        } finally {
          refreshBtn.disabled = false;
        }
      })();
    });

    // Free users compare plans in the cards below; paid users get the next plan up here.
    const upgradeTarget = isPaidActive ? getManagedUpgradeTarget(snapshot.planTier) : null;
    if (upgradeTarget) {
      const upBtn = actions.createEl('button', {
        cls: 'ofc-managed-inline-btn mod-cta',
        text: t('agent.managed.upgradeTo', { plan: getManagedPlanName(upgradeTarget) }),
        attr: { type: 'button' }
      });
      upBtn.addEventListener('click', () => openExternalUrl(getPricingPlanUrl(upgradeTarget)));
    }

    if (canDeactivateDevice) {
      const deactBtn = actions.createEl('button', {
        cls: 'ofc-managed-inline-btn mod-warning',
        text: t('agent.managed.deactivateDevice'),
        attr: { type: 'button' }
      });
      deactBtn.addEventListener('click', () => {
        void (async () => {
          deactBtn.disabled = true;
          try {
            await deps.activationService.deactivateDevice();
            showNotice(t('agent.managed.deviceDeactivatedNotice'));
            deps.onStateChanged?.();
            renderManagedSettingsSection(containerEl, deps);
          } catch (err) {
            showNotice(err instanceof Error ? err.message : t('agent.managed.deactivationFailed'));
          } finally {
            deactBtn.disabled = false;
          }
        })();
      });
    }

    const balanceRow = accountCardEl.createDiv({ cls: 'ofc-managed-balance-row' });
    balanceRow.createEl('strong', {
      text: t('agent.managed.account.creditsRemaining', {
        remaining: formatCredits(remainingCredits),
        total: formatCredits(totalCredits)
      })
    });
    balanceRow.createSpan({
      cls: 'ofc-managed-reset-label',
      text: t('agent.managed.account.resetsOn', { date: snapshot.periodEnd.slice(0, 10) })
    });

    const barTrack = accountCardEl.createDiv({ cls: 'ofc-managed-credit-track' });
    const barFill = barTrack.createDiv({
      cls:
        remainingPct < MANAGED_LOW_CREDIT_RATIO * 100
          ? 'ofc-managed-credit-fill is-low'
          : 'ofc-managed-credit-fill'
    });
    setCssProps(barFill, { '--ofc-credit-fill': `${remainingPct}%` });

    const metaRow = accountCardEl.createDiv({ cls: 'ofc-managed-account-meta' });
    if (
      typeof snapshot.dailyCreditsUsed === 'number' &&
      typeof snapshot.dailyCreditsLimit === 'number'
    ) {
      metaRow.createSpan({
        text: t('agent.managed.account.todayUsage', {
          used: formatCredits(snapshot.dailyCreditsUsed),
          limit: formatCredits(snapshot.dailyCreditsLimit)
        })
      });
    } else {
      // Without today's figures from the gateway, the plan's nominal daily cap could be wrong
      // (new subscriptions start lower), so only the context size is shown.
      metaRow.createSpan({
        text: t('agent.managed.account.compactionContext', {
          context: formatCompactNumber(
            MANAGED_PLAN_CATALOG[snapshot.planTier].compactionContextTokens
          )
        })
      });
    }

    const rates = getCreditRateValues();
    const tooltipLines = [
      t('agent.managed.account.billingCycle', {
        start: snapshot.periodStart.slice(0, 10),
        end: snapshot.periodEnd.slice(0, 10)
      }),
      t('agent.managed.account.uncachedTokens', {
        count: formatCredits(snapshot.uncachedInputTokensUsed),
        rate: rates.uncached
      }),
      t('agent.managed.account.cachedTokens', {
        count: formatCredits(snapshot.cachedInputTokensUsed),
        rate: rates.cached
      }),
      t('agent.managed.account.outputTokens', {
        count: formatCredits(snapshot.outputTokensUsed),
        rate: rates.output,
        multiplier: rates.multiplier
      }),
      t('agent.managed.account.ratesIdentical')
    ].join('\n');

    const infoBtn = metaRow.createSpan({
      cls: 'ofc-managed-info-tip',
      text: t('agent.managed.account.tokenBreakdownToggle'),
      attr: {
        title: tooltipLines,
        role: 'button',
        tabindex: '0',
        'aria-expanded': 'false'
      }
    });

    const breakdownBox = accountCardEl.createDiv({ cls: 'ofc-managed-breakdown' });
    breakdownBox.hidden = true;
    for (const line of tooltipLines.split('\n')) {
      breakdownBox.createDiv({ text: line });
    }
    const toggleBreakdown = () => {
      const nextHidden = !breakdownBox.hidden;
      breakdownBox.hidden = nextHidden;
      infoBtn.setAttr('aria-expanded', nextHidden ? 'false' : 'true');
    };
    infoBtn.addEventListener('click', toggleBreakdown);
    infoBtn.addEventListener('keydown', evt => {
      if (evt.key === 'Enter' || evt.key === ' ') {
        evt.preventDefault();
        toggleBreakdown();
      }
    });
  };

  renderAccountCard(cachedSnapshot);

  // 2. Plan comparison cards — ONLY shown to unactivated & Free users (hidden for paid Pro/Power!)
  if (!isPaidActive) {
    const pledgeEl = containerEl.createDiv({ cls: 'ofc-managed-pledge' });
    pledgeEl.createEl('strong', { text: t('agent.managed.pledgeLabel') });
    pledgeEl.createSpan({ text: t('agent.managed.pledgeBody') });

    const plansGrid = containerEl.createDiv({ cls: 'ofc-managed-plans-grid' });
    for (const tier of MANAGED_PLAN_ORDER) {
      const planName = getManagedPlanName(tier);
      const isActivePlan = activeTier === tier && hasSession;
      const card = plansGrid.createDiv({
        cls: isActivePlan
          ? 'ofc-managed-plan-card ofc-managed-plan-card-active'
          : 'ofc-managed-plan-card'
      });

      const header = card.createDiv({ cls: 'ofc-managed-plan-header' });
      header.createSpan({ cls: 'ofc-managed-plan-title', text: planName });
      header.createSpan({ cls: 'ofc-managed-plan-price', text: getManagedPlanPriceLabel(tier) });

      card.createDiv({ cls: 'ofc-managed-plan-allowance', text: getManagedPlanAllowance(tier) });
      card.createDiv({ cls: 'ofc-managed-plan-estimate', text: getManagedPlanEstimate(tier) });

      const list = card.createEl('ul', { cls: 'ofc-managed-plan-features' });
      for (const item of getManagedPlanDetails(tier)) {
        list.createEl('li', { text: item });
      }

      if (tier === 'pro' || tier === 'power') {
        const ctaBtn = card.createEl('button', {
          cls: tier === 'pro' ? 'mod-cta ofc-managed-plan-cta' : 'ofc-managed-plan-cta',
          text: isActivePlan
            ? t('agent.managed.currentPlan')
            : t('agent.managed.upgradeTo', { plan: planName }),
          attr: { type: 'button' }
        });
        ctaBtn.disabled = isActivePlan;
        if (!isActivePlan) {
          ctaBtn.addEventListener('click', () => {
            openExternalUrl(getPricingPlanUrl(tier));
          });
        }
      }
    }
  }

  // 3. Free plan activation (only when unactivated)
  if (!hasSession && !trialClaimedElsewhere) {
    new Setting(containerEl)
      .setName(t('agent.managed.freePlanName'))
      .setDesc(
        t('agent.managed.freePlanDesc', {
          credits: formatCredits(MANAGED_PLAN_CATALOG.trial.grantCredits)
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

  // 4. License key activation (collapsed cleanly for active paid users!)
  const renderLicenseInput = (targetEl: HTMLElement, currentMasked?: string) => {
    let rawLicenseInput = '';
    new Setting(targetEl)
      .setName(t('agent.managed.licenseActivationName'))
      .setDesc(
        currentMasked
          ? t('agent.managed.licenseActivationDescActive', { masked: currentMasked })
          : t('agent.managed.licenseActivationDescEmpty', getPaidPlanValues())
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
  };

  const currentMasked = isPaidActive ? deps.getManagedSettings().licenseKeyMasked : undefined;
  if (isPaidActive) {
    const details = containerEl.createEl('details', { cls: 'ofc-managed-license-details' });
    details.createEl('summary', {
      text: currentMasked
        ? t('agent.managed.account.activeLicenseSummary', { masked: currentMasked })
        : t('agent.managed.account.changeLicenseKey')
    });
    renderLicenseInput(details, currentMasked);
  } else {
    renderLicenseInput(containerEl, undefined);
  }

  // 5. Non-production gateway override (hidden in production builds)
  if ((typeof __FCR_BUILD_ENV__ !== 'undefined' ? __FCR_BUILD_ENV__ : 'staging') !== 'production') {
    new Setting(containerEl)
      .setName(t('agent.managed.stagingGatewayName'))
      .setDesc(t('agent.managed.stagingGatewayDesc'))
      .addText(text => {
        text
          .setPlaceholder(STAGING_GATEWAY_URL)
          .setValue(deps.getManagedSettings().gatewayUrl || '')
          .onChange(async val => {
            const trimmed = val.trim();
            if (deps.setGatewayUrl) {
              await deps.setGatewayUrl(trimmed);
            } else {
              await PluginState.patchSettings(
                [SettingsOps.set(['agent', 'managed', 'gatewayUrl'], trimmed)],
                { immediate: false }
              );
            }
          });
      });
  }
}
