/**
 * @file ManagedOnboardingModal.ts
 * @brief First-use disclosure modal for Managed AI (GDPR, Zero Data Retention, Free Trial, Plans, and BYOK choice).
 *
 * @license See LICENSE.md
 */

import { type App, Modal } from 'obsidian';
import { t } from '../../../../i18n/i18n';
import { showNotice } from '../../../../../utils/showNotice';
import {
  type IManagedAccountService,
  type IManagedActivationService,
  MANAGED_PLAN_CATALOG
} from '../protocol/managedTypes';
import { startTrialWithVerification } from './ExternalVerificationModal';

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

    const trialCredits = MANAGED_PLAN_CATALOG.trial.grantWtc.toLocaleString('en-US');
    const detailsList = contentEl.createEl('ul', { cls: 'ofc-managed-onboarding-list' });
    detailsList.createEl('li', {
      text: t('agent.managed.onboarding.trialBullet', {
        credits: trialCredits,
        estimate: MANAGED_PLAN_CATALOG.trial.estimatedRequestsLabel
      })
    });
    detailsList.createEl('li', {
      text: t('agent.managed.onboarding.paidBullet')
    });
    detailsList.createEl('li', {
      text: t('agent.managed.onboarding.byokBullet')
    });

    const activationService = this.options.activationService;
    if (activationService) {
      const licenseRow = contentEl.createDiv({ cls: 'ofc-managed-onboarding-license' });
      const licenseInput = licenseRow.createEl('input', {
        attr: {
          type: 'password',
          placeholder: t('agent.managed.onboarding.licensePlaceholder')
        }
      });
      const activateBtn = licenseRow.createEl('button', {
        text: t('agent.managed.onboarding.activateAndContinue')
      });
      activateBtn.addEventListener('click', () => {
        void (async () => {
          const rawKey = licenseInput.value.trim();
          if (!rawKey) {
            showNotice(t('agent.welcome.enterLicenseNotice'));
            return;
          }
          activateBtn.disabled = true;
          activateBtn.setText(t('agent.managed.onboarding.activatingKey'));
          try {
            await activationService.activateLicense(rawKey);
            await this.options.onAcknowledgeTrial();
            showNotice(t('agent.welcome.licenseActivatedNotice'));
            this.finish(true);
          } catch (err) {
            const msg =
              err instanceof Error ? err.message : t('agent.welcome.unableToActivateLicense');
            showNotice(msg);
            activateBtn.disabled = false;
            activateBtn.setText(t('agent.managed.onboarding.activateAndContinue'));
          }
        })();
      });
    }

    const btnRow = contentEl.createDiv({ cls: 'modal-button-container' });

    const trialBtn = btnRow.createEl('button', {
      cls: 'mod-cta',
      text: t('agent.managed.onboarding.startTrialAndContinue')
    });
    trialBtn.addEventListener('click', () => {
      void (async () => {
        trialBtn.disabled = true;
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
          trialBtn.disabled = false;
          trialBtn.setText(t('agent.managed.onboarding.startTrialAndContinue'));
        } catch (err) {
          const msg = err instanceof Error ? err.message : t('agent.welcome.unableToStartTrial');
          showNotice(msg);
          trialBtn.disabled = false;
          trialBtn.setText(t('agent.managed.onboarding.startTrialAndContinue'));
        }
      })();
    });

    const byokBtn = btnRow.createEl('button', {
      text: t('agent.managed.onboarding.switchToByok')
    });
    byokBtn.addEventListener('click', () => {
      byokBtn.disabled = true;
      trialBtn.disabled = true;
      void (async () => {
        try {
          await this.options.onSwitchToByok();
          this.finish(false);
        } finally {
          byokBtn.disabled = false;
          trialBtn.disabled = false;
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
