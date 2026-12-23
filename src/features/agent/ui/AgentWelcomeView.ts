/**
 * @file AgentWelcomeView.ts
 * @brief Empty-state welcome screen with frictionless 2-card onboarding and starter prompt cards.
 *
 * @license See LICENSE.md
 */

import { setIcon } from 'obsidian';
import { openExternalUrl } from '../../../utils/openExternalUrl';
import { showNotice } from '../../../utils/showNotice';
import { t } from '../../i18n/i18n';
import { isNormalizedAgentError } from '../domain/AgentError';
import {
  MANAGED_PLAN_CATALOG,
  getPricingPlanUrl
} from '../infrastructure/managed/protocol/managedTypes';
import {
  formatCredits,
  getManagedPlanEstimate,
  getManagedPlanName,
  getTrialClaimedElsewhereValues
} from '../infrastructure/managed/ui/managedPlanLabels';

interface StarterItem {
  label: string;
  prompt: string;
  autoSend: boolean;
}

export interface AgentWelcomeOnboardingOptions {
  shouldShow: () => boolean;
  isTrialClaimedOnAnotherDevice?: () => boolean;
  onStartTrial: () => Promise<boolean>;
  onActivateLicense: (key: string) => Promise<void>;
  onSwitchToByok: () => Promise<void>;
}

export interface AgentWelcomeViewOptions {
  compact: boolean;
  onSendPrompt: (prompt: string) => void;
  onFillPrompt: (prompt: string) => void;
  onboarding?: AgentWelcomeOnboardingOptions;
  onRefreshView?: () => void;
}

export class AgentWelcomeView {
  private rootEl: HTMLElement;

  constructor(containerEl: HTMLElement, options: AgentWelcomeViewOptions) {
    if (!options.compact && options.onboarding?.shouldShow()) {
      this.rootEl = containerEl.createDiv({
        cls: 'ofc-agent-welcome ofc-agent-welcome-onboarding'
      });
      this.renderOnboarding(options, options.onboarding);
    } else if (options.compact) {
      this.rootEl = containerEl.createDiv({ cls: 'ofc-agent-welcome ofc-agent-welcome-compact' });
      this.renderCompact(options);
    } else {
      this.rootEl = containerEl.createDiv({ cls: 'ofc-agent-welcome' });
      this.renderFull(options);
    }
  }

  public remove(): void {
    this.rootEl.remove();
  }

  private getStarters(): StarterItem[] {
    return [
      {
        label: t('agent.suggestions.today'),
        prompt: t('agent.suggestions.todayPrompt'),
        autoSend: true
      },
      {
        label: t('agent.suggestions.rescheduleAfternoon'),
        prompt: t('agent.suggestions.rescheduleAfternoonPrompt'),
        autoSend: true
      },
      {
        label: t('agent.suggestions.checkWeather'),
        prompt: t('agent.suggestions.checkWeatherPrompt'),
        autoSend: true
      },
      {
        label: t('agent.suggestions.analyzeTime'),
        prompt: t('agent.suggestions.analyzeTimePrompt'),
        autoSend: true
      },
      {
        label: t('agent.suggestions.addEvent'),
        prompt: t('agent.suggestions.addEventPrompt'),
        autoSend: false
      },
      {
        label: t('agent.suggestions.importUrl'),
        prompt: t('agent.suggestions.importUrlPrompt'),
        autoSend: false
      }
    ];
  }

  private bindStarterClick(
    el: HTMLElement,
    item: StarterItem,
    options: AgentWelcomeViewOptions
  ): void {
    el.addEventListener('click', () => {
      options.onFillPrompt(item.prompt);
    });
  }

  private renderOnboarding(
    options: AgentWelcomeViewOptions,
    onboarding: AgentWelcomeOnboardingOptions
  ): void {
    const headerRow = this.rootEl.createDiv({ cls: 'ofc-agent-welcome-header' });
    const iconBadge = headerRow.createSpan({ cls: 'ofc-agent-welcome-icon' });
    setIcon(iconBadge, 'sparkles');
    headerRow.createEl('h3', {
      cls: 'ofc-agent-welcome-title',
      text: t('agent.welcome.chooseModeTitle')
    });

    this.rootEl.createEl('p', {
      cls: 'ofc-agent-welcome-subtitle',
      text: t('agent.welcome.chooseModeSubtitle')
    });

    const grid = this.rootEl.createDiv({ cls: 'ofc-agent-onboarding-grid' });
    const trialCredits = formatCredits(MANAGED_PLAN_CATALOG.trial.grantCredits);

    const trialClaimedElsewhere = Boolean(onboarding.isTrialClaimedOnAnotherDevice?.());

    // Card 1: Start Instantly (or License Activation when trial was already claimed on another device)
    const instantCard = grid.createDiv({
      cls: 'ofc-agent-onboarding-card ofc-agent-onboarding-card-featured'
    });
    const instantTop = instantCard.createDiv({ cls: 'ofc-agent-onboarding-card-top' });
    instantTop.createSpan({
      cls: 'ofc-agent-onboarding-badge',
      text: trialClaimedElsewhere
        ? t('agent.managed.licenseActivationName')
        : t('agent.welcome.recommended')
    });
    instantCard.createEl('h4', {
      cls: 'ofc-agent-onboarding-card-title',
      text: trialClaimedElsewhere
        ? t('agent.managed.activateKey')
        : t('agent.welcome.startInstantly')
    });
    instantCard.createEl('p', {
      cls: 'ofc-agent-onboarding-card-desc',
      text: trialClaimedElsewhere
        ? t('agent.managed.trialClaimedOtherDeviceDesc', getTrialClaimedElsewhereValues())
        : t('agent.welcome.trialCardDesc', {
            credits: trialCredits,
            estimate: getManagedPlanEstimate('trial')
          })
    });
    if (!trialClaimedElsewhere) {
      instantCard.createEl('p', {
        cls: 'ofc-agent-onboarding-card-meta',
        text: t('agent.welcome.trialCardMeta')
      });
    }

    const startBtn = trialClaimedElsewhere
      ? null
      : instantCard.createEl('button', {
          cls: 'mod-cta ofc-agent-onboarding-btn',
          text: t('agent.welcome.startFreeTrial'),
          attr: { type: 'button' }
        });

    const licenseToggle = trialClaimedElsewhere
      ? null
      : instantCard.createEl('button', {
          cls: 'ofc-agent-onboarding-link',
          text: t('agent.welcome.alreadyHaveLicense'),
          attr: { type: 'button' }
        });
    const licenseRow = instantCard.createDiv({
      cls: trialClaimedElsewhere
        ? 'ofc-agent-onboarding-license'
        : 'ofc-agent-onboarding-license is-hidden'
    });
    const licenseInput = licenseRow.createEl('input', {
      attr: {
        type: 'password',
        placeholder: t('agent.welcome.pasteLicensePlaceholder')
      }
    });
    const activateKeyBtn = licenseRow.createEl('button', {
      cls: trialClaimedElsewhere
        ? 'mod-cta ofc-agent-btn'
        : 'ofc-agent-btn ofc-agent-btn-secondary',
      text: t('agent.welcome.activate'),
      attr: { type: 'button' }
    });
    const upgradePlanLink = trialClaimedElsewhere
      ? instantCard.createEl('button', {
          cls: 'ofc-agent-onboarding-link',
          text: t('agent.managed.upgradeTo', { plan: getManagedPlanName('pro') }),
          attr: { type: 'button' }
        })
      : null;
    upgradePlanLink?.addEventListener('click', () => {
      openExternalUrl(getPricingPlanUrl('pro'));
    });

    // Card 2: Bring Your Own Key (Free Forever)
    const byokCard = grid.createDiv({ cls: 'ofc-agent-onboarding-card' });
    const byokTop = byokCard.createDiv({ cls: 'ofc-agent-onboarding-card-top' });
    byokTop.createSpan({
      cls: 'ofc-agent-onboarding-badge ofc-agent-onboarding-badge-free',
      text: t('agent.welcome.freeForever')
    });
    byokCard.createEl('h4', {
      cls: 'ofc-agent-onboarding-card-title',
      text: t('agent.welcome.byokTitle')
    });
    byokCard.createEl('p', {
      cls: 'ofc-agent-onboarding-card-desc',
      text: t('agent.welcome.byokDesc')
    });
    byokCard.createEl('p', {
      cls: 'ofc-agent-onboarding-card-meta',
      text: t('agent.welcome.byokMeta')
    });

    const byokBtn = byokCard.createEl('button', {
      cls: 'ofc-agent-onboarding-btn',
      text: t('agent.welcome.useMyOwnKey'),
      attr: { type: 'button' }
    });

    const setBusy = (busy: boolean) => {
      if (startBtn) startBtn.disabled = busy;
      activateKeyBtn.disabled = busy;
      byokBtn.disabled = busy;
    };

    startBtn?.addEventListener('click', () => {
      void (async () => {
        setBusy(true);
        startBtn.setText(t('agent.welcome.activatingTrial'));
        try {
          const activated = await onboarding.onStartTrial();
          if (activated) {
            options.onRefreshView?.();
            return;
          }
          setBusy(false);
          startBtn.setText(t('agent.welcome.startFreeTrial'));
        } catch (err) {
          const msg =
            isNormalizedAgentError(err) && err.code === 'trial_registration_blocked'
              ? t('agent.managed.trialClaimedOtherDeviceDesc', getTrialClaimedElsewhereValues())
              : err instanceof Error
                ? err.message
                : t('agent.welcome.unableToStartTrial');
          showNotice(msg);
          setBusy(false);
          startBtn.setText(t('agent.welcome.startFreeTrial'));
        }
      })();
    });

    licenseToggle?.addEventListener('click', () => {
      licenseRow.classList.toggle('is-hidden');
      if (!licenseRow.classList.contains('is-hidden')) {
        licenseInput.focus();
      }
    });

    const submitLicense = () => {
      void (async () => {
        const rawKey = licenseInput.value.trim();
        if (!rawKey) {
          showNotice(t('agent.welcome.enterLicenseNotice'));
          return;
        }
        setBusy(true);
        activateKeyBtn.setText(t('agent.welcome.activating'));
        try {
          await onboarding.onActivateLicense(rawKey);
          showNotice(t('agent.welcome.licenseActivatedNotice'));
          options.onRefreshView?.();
        } catch (err) {
          showNotice(
            err instanceof Error ? err.message : t('agent.welcome.unableToActivateLicense')
          );
          setBusy(false);
          activateKeyBtn.setText(t('agent.welcome.activate'));
        }
      })();
    };

    activateKeyBtn.addEventListener('click', submitLicense);
    licenseInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitLicense();
      }
    });

    byokBtn.addEventListener('click', () => {
      void (async () => {
        setBusy(true);
        try {
          await onboarding.onSwitchToByok();
          options.onRefreshView?.();
        } finally {
          setBusy(false);
        }
      })();
    });
  }

  private renderFull(options: AgentWelcomeViewOptions): void {
    const headerRow = this.rootEl.createDiv({ cls: 'ofc-agent-welcome-header' });
    const iconBadge = headerRow.createSpan({ cls: 'ofc-agent-welcome-icon' });
    setIcon(iconBadge, 'sparkles');
    headerRow.createEl('h3', {
      cls: 'ofc-agent-welcome-title',
      text: t('agent.welcome.greeting')
    });

    this.rootEl.createEl('p', {
      cls: 'ofc-agent-welcome-subtitle',
      text: t('agent.welcome.subtitle')
    });

    const listEl = this.rootEl.createDiv({ cls: 'ofc-agent-welcome-list' });
    for (const item of this.getStarters()) {
      const cardBtn = listEl.createEl('button', {
        cls: 'ofc-agent-welcome-card',
        attr: {
          type: 'button',
          'data-autosend': item.autoSend ? 'true' : 'false'
        }
      });
      cardBtn.createSpan({ text: item.label });
      this.bindStarterClick(cardBtn, item, options);
    }
  }

  private renderCompact(options: AgentWelcomeViewOptions): void {
    this.rootEl.createDiv({
      cls: 'ofc-agent-welcome-compact-title',
      text: t('agent.welcome.greeting')
    });

    const row = this.rootEl.createDiv({ cls: 'ofc-agent-welcome-compact-row' });
    for (const item of this.getStarters().slice(0, 5)) {
      const pillBtn = row.createEl('button', {
        cls: 'ofc-agent-pill',
        text: item.label,
        attr: {
          type: 'button',
          'data-autosend': item.autoSend ? 'true' : 'false'
        }
      });
      this.bindStarterClick(pillBtn, item, options);
    }
  }
}
