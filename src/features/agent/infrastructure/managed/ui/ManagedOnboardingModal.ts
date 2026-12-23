/**
 * @file ManagedOnboardingModal.ts
 * @brief First-use disclosure modal for Managed AI (GDPR, Zero Data Retention, Free Trial, Plans, and BYOK choice).
 *
 * @license See LICENSE.md
 */

import { type App, Modal } from 'obsidian';
import { t } from '../../../../i18n/i18n';
import { openExternalUrl } from '../../../../../utils/openExternalUrl';
import { showNotice } from '../../../../../utils/showNotice';
import { isNormalizedAgentError } from '../../../domain/AgentError';
import {
  type IManagedAccountService,
  type IManagedActivationService,
  MANAGED_PLAN_CATALOG,
  getPricingPlanUrl
} from '../protocol/managedTypes';
import { startTrialWithVerification } from './ExternalVerificationModal';
import {
  formatCredits,
  formatPlanPrice,
  getManagedPlanEstimate,
  getManagedPlanName,
  getPaidPlanValues,
  getTrialClaimedElsewhereValues
} from './managedPlanLabels';

export interface ManagedOnboardingModalOptions {
  app: App;
  accountService: IManagedAccountService;
  activationService?: IManagedActivationService;
  onAcknowledgeTrial: () => Promise<void>;
  onSwitchToByok: () => Promise<void>;
}

/**
 * Displays a one-time onboarding modal on the user's first Managed AI prompt,
 * clearly disclosing GDPR compliance, Zero Data Retention (ZDR), the
 * free trial, paid plan options ($7 Pro / $11 Power), and the BYOK alternative.
 */
export function promptManagedOnboarding(options: ManagedOnboardingModalOptions): Promise<boolean> {
  return new Promise<boolean>(resolve => {
    const modal = new ManagedOnboardingModal(options, resolve);
    modal.open();
  });
}

class ManagedOnboardingModal extends Modal {
  private readonly options: ManagedOnboardingModalOptions;
  private readonly resolveOutcome: (proceed: boolean) => void;
  private settled = false;

  constructor(options: ManagedOnboardingModalOptions, resolveOutcome: (proceed: boolean) => void) {
    super(options.app);
    this.options = options;
    this.resolveOutcome = resolveOutcome;
  }

  private finish(proceed: boolean): void {
    if (this.settled) return;
    this.settled = true;
    this.resolveOutcome(proceed);
    this.close();
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('ofc-managed-onboarding-modal');

    contentEl.createEl('h2', { text: t('agent.managed.onboarding.title') });

    const intro = contentEl.createDiv({ cls: 'ofc-managed-status-panel' });
    intro.createEl('p', {
      cls: 'ofc-managed-status-line',
      text: t('agent.managed.onboarding.gdprHeadline')
    });
    intro.createEl('p', {
      cls: 'ofc-managed-status-sub',
      text: t('agent.managed.onboarding.gdprBody')
    });

    const trialClaimedElsewhere = this.options.accountService.isTrialClaimedOnAnotherDevice();
    if (trialClaimedElsewhere) {
      intro.createEl('p', {
        cls: 'ofc-managed-status-line',
        text: t('agent.managed.trialClaimedOtherDeviceDesc', getTrialClaimedElsewhereValues())
      });
    }

    const trialCredits = formatCredits(MANAGED_PLAN_CATALOG.trial.grantCredits);
    const detailsList = contentEl.createEl('ul', { cls: 'ofc-managed-onboarding-list' });
    if (!trialClaimedElsewhere) {
      detailsList.createEl('li', {
        text: t('agent.managed.onboarding.trialBullet', {
          plan: getManagedPlanName('trial'),
          price: formatPlanPrice('trial'),
          credits: trialCredits,
          estimate: getManagedPlanEstimate('trial')
        })
      });
    }
    detailsList.createEl('li', {
      text: t('agent.managed.onboarding.paidBullet', getPaidPlanValues())
    });
    detailsList.createEl('li', {
      text: t('agent.managed.onboarding.byokBullet')
    });

    const activationService = this.options.activationService;
    let activateBtn: HTMLButtonElement | null = null;
    let licenseInput: HTMLInputElement | null = null;
    if (activationService) {
      const licenseRow = contentEl.createDiv({ cls: 'ofc-managed-onboarding-license' });
      licenseInput = licenseRow.createEl('input', {
        attr: {
          type: 'password',
          placeholder: t('agent.managed.onboarding.licensePlaceholder')
        }
      });
      activateBtn = licenseRow.createEl('button', {
        cls: trialClaimedElsewhere ? 'mod-cta' : '',
        text: t('agent.managed.onboarding.activateAndContinue')
      });
    }

    const btnRow = contentEl.createDiv({ cls: 'modal-button-container' });

    const trialBtn = trialClaimedElsewhere
      ? null
      : btnRow.createEl('button', {
          cls: 'mod-cta',
          text: t('agent.managed.onboarding.startTrialAndContinue')
        });

    const upgradeBtn = trialClaimedElsewhere
      ? btnRow.createEl('button', {
          text: t('agent.managed.upgradeTo', { plan: getManagedPlanName('pro') })
        })
      : null;
    upgradeBtn?.addEventListener('click', () => {
      openExternalUrl(getPricingPlanUrl('pro'));
    });

    const byokBtn = btnRow.createEl('button', {
      text: t('agent.managed.onboarding.switchToByok')
    });

    const setBusy = (busy: boolean) => {
      if (trialBtn) trialBtn.disabled = busy;
      if (activateBtn) activateBtn.disabled = busy;
      byokBtn.disabled = busy;
    };

    if (activationService && activateBtn && licenseInput) {
      const activeButton = activateBtn;
      const keyInput = licenseInput;
      activeButton.addEventListener('click', () => {
        void (async () => {
          const rawKey = keyInput.value.trim();
          if (!rawKey) {
            showNotice(t('agent.welcome.enterLicenseNotice'));
            return;
          }
          setBusy(true);
          activeButton.setText(t('agent.managed.onboarding.activatingKey'));
          try {
            await activationService.activateLicense(rawKey);
            await this.options.onAcknowledgeTrial();
            showNotice(t('agent.welcome.licenseActivatedNotice'));
            this.finish(true);
          } catch (err) {
            const msg =
              err instanceof Error ? err.message : t('agent.welcome.unableToActivateLicense');
            showNotice(msg);
            setBusy(false);
            activeButton.setText(t('agent.managed.onboarding.activateAndContinue'));
          }
        })();
      });
    }

    trialBtn?.addEventListener('click', () => {
      void (async () => {
        setBusy(true);
        trialBtn.setText(t('agent.welcome.activatingTrial'));
        try {
          const activated = await startTrialWithVerification(
            this.app,
            this.options.accountService,
            () => undefined
          );
          if (activated) {
            await this.options.onAcknowledgeTrial();
            this.finish(true);
            return;
          }
          setBusy(false);
          trialBtn.setText(t('agent.managed.onboarding.startTrialAndContinue'));
        } catch (err) {
          const msg =
            isNormalizedAgentError(err) && err.code === 'trial_registration_blocked'
              ? t('agent.managed.trialClaimedOtherDeviceDesc', getTrialClaimedElsewhereValues())
              : err instanceof Error
                ? err.message
                : t('agent.welcome.unableToStartTrial');
          showNotice(msg);
          setBusy(false);
          trialBtn.setText(t('agent.managed.onboarding.startTrialAndContinue'));
        }
      })();
    });

    byokBtn.addEventListener('click', () => {
      setBusy(true);
      void (async () => {
        try {
          await this.options.onSwitchToByok();
          this.finish(false);
        } finally {
          setBusy(false);
        }
      })();
    });

    const cancelBtn = btnRow.createEl('button', { text: t('global.cancel') });
    cancelBtn.addEventListener('click', () => {
      this.finish(false);
    });
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.settled) {
      this.settled = true;
      this.resolveOutcome(false);
    }
  }
}
