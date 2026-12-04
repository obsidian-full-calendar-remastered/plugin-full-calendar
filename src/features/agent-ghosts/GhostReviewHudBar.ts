/**
 * @file GhostReviewHudBar.ts
 * @brief Floating calendar-canvas Review HUD bar; mounts only when pendingCount > 0 and unmounts completely at 0.
 *
 * @license See LICENSE.md
 */

import { setIcon } from 'obsidian';
import { t } from '../i18n/i18n';

export interface GhostReviewHudState {
  pendingCount: number;
  offScreenCount: number;
  hidden: boolean;
}

export interface GhostReviewHudBarCallbacks {
  onPrev: () => void;
  onNext: () => void;
  onToggleHidden: () => void;
  onApproveAll: (onProgress: (current: number, total: number) => void) => Promise<void>;
  onRejectAll: () => Promise<void>;
}

export class GhostReviewHudBar {
  private barEl: HTMLElement | null = null;
  private countEl: HTMLElement | null = null;
  private prevBtn: HTMLButtonElement | null = null;
  private nextBtn: HTMLButtonElement | null = null;
  private toggleBtn: HTMLButtonElement | null = null;
  private rejectAllBtn: HTMLButtonElement | null = null;
  private approveAllBtn: HTMLButtonElement | null = null;
  private isBusy = false;
  private lastState: GhostReviewHudState = { pendingCount: 0, offScreenCount: 0, hidden: false };

  constructor(
    private hostEl: HTMLElement,
    private callbacks: GhostReviewHudBarCallbacks
  ) {}

  public isMounted(): boolean {
    return this.barEl !== null && this.barEl.isConnected;
  }

  public update(state: GhostReviewHudState): void {
    this.lastState = state;
    if (state.pendingCount <= 0) {
      this.unmount();
      return;
    }

    if (!this.barEl || !this.barEl.isConnected) {
      this.mount();
    }

    this.renderState(state);
  }

  public destroy(): void {
    this.unmount();
  }

  private mount(): void {
    this.unmount();

    const bar = this.hostEl.createDiv({ cls: 'ofc-ghost-hud-bar' });
    this.hostEl.classList.add('ofc-has-ghost-hud');
    this.barEl = bar;

    const statusGroup = bar.createDiv({ cls: 'ofc-ghost-hud-status' });
    const iconEl = statusGroup.createSpan({ cls: 'ofc-ghost-hud-icon' });
    setIcon(iconEl, 'sparkles');
    this.countEl = statusGroup.createSpan({ cls: 'ofc-ghost-hud-count' });

    const navGroup = bar.createDiv({ cls: 'ofc-ghost-hud-nav' });
    this.prevBtn = navGroup.createEl('button', {
      cls: 'clickable-icon ofc-ghost-hud-icon-btn',
      attr: {
        type: 'button',
        'aria-label': t('agent.ghosts.prevProposal'),
        title: t('agent.ghosts.prevProposal')
      }
    });
    setIcon(this.prevBtn, 'chevron-left');
    this.prevBtn.addEventListener('click', () => this.callbacks.onPrev());

    this.nextBtn = navGroup.createEl('button', {
      cls: 'clickable-icon ofc-ghost-hud-icon-btn',
      attr: {
        type: 'button',
        'aria-label': t('agent.ghosts.nextProposal'),
        title: t('agent.ghosts.nextProposal')
      }
    });
    setIcon(this.nextBtn, 'chevron-right');
    this.nextBtn.addEventListener('click', () => this.callbacks.onNext());

    this.toggleBtn = navGroup.createEl('button', {
      cls: 'clickable-icon ofc-ghost-hud-icon-btn',
      attr: {
        type: 'button',
        'aria-label': t('agent.ghosts.toggleVisibility'),
        title: t('agent.ghosts.toggleVisibility')
      }
    });
    setIcon(this.toggleBtn, 'eye');
    this.toggleBtn.addEventListener('click', () => this.callbacks.onToggleHidden());

    const actionGroup = bar.createDiv({ cls: 'ofc-ghost-hud-actions' });
    this.rejectAllBtn = actionGroup.createEl('button', {
      cls: 'ofc-agent-btn ofc-agent-btn-danger ofc-ghost-hud-btn',
      text: t('agent.proposals.rejectAll'),
      attr: { type: 'button' }
    });
    this.approveAllBtn = actionGroup.createEl('button', {
      cls: 'ofc-agent-btn ofc-agent-btn-primary ofc-ghost-hud-btn',
      attr: { type: 'button' }
    });

    this.rejectAllBtn.addEventListener('click', () => {
      void this.handleRejectAll();
    });
    this.approveAllBtn.addEventListener('click', () => {
      void this.handleApproveAll();
    });
  }

  private unmount(): void {
    this.hostEl.classList.remove('ofc-has-ghost-hud');
    if (this.barEl) {
      this.barEl.remove();
      this.barEl = null;
    }
    this.countEl = null;
    this.prevBtn = null;
    this.nextBtn = null;
    this.toggleBtn = null;
    this.rejectAllBtn = null;
    this.approveAllBtn = null;
  }

  private renderState(state: GhostReviewHudState): void {
    if (this.countEl) {
      const base =
        state.pendingCount === 1
          ? t('agent.ghosts.pendingCountSingle')
          : t('agent.ghosts.pendingCount', { count: state.pendingCount });
      const label =
        state.offScreenCount > 0
          ? `${base} · ${t('agent.ghosts.offScreenCount', { count: state.offScreenCount })}`
          : base;
      this.countEl.setText(label);
    }

    if (this.toggleBtn) {
      setIcon(this.toggleBtn, state.hidden ? 'eye-off' : 'eye');
      this.toggleBtn.classList.toggle('is-active', state.hidden);
    }

    if (this.isBusy) {
      return;
    }

    if (this.approveAllBtn) {
      this.approveAllBtn.setText(
        state.pendingCount > 1
          ? t('agent.proposals.approveAll', { count: state.pendingCount })
          : t('agent.ghosts.approve')
      );
      this.approveAllBtn.disabled = false;
    }
    if (this.rejectAllBtn) {
      this.rejectAllBtn.setText(
        state.pendingCount > 1 ? t('agent.proposals.rejectAll') : t('agent.proposals.reject')
      );
      this.rejectAllBtn.disabled = false;
    }
  }

  private async handleApproveAll(): Promise<void> {
    if (this.isBusy || this.lastState.pendingCount <= 0) {
      return;
    }
    this.isBusy = true;
    if (this.approveAllBtn) this.approveAllBtn.disabled = true;
    if (this.rejectAllBtn) this.rejectAllBtn.disabled = true;

    try {
      await this.callbacks.onApproveAll((current, total) => {
        this.approveAllBtn?.setText(t('agent.proposals.applyingProgress', { current, total }));
      });
    } finally {
      this.isBusy = false;
      if (this.lastState.pendingCount > 0) {
        this.renderState(this.lastState);
      } else {
        this.unmount();
      }
    }
  }

  private async handleRejectAll(): Promise<void> {
    if (this.isBusy || this.lastState.pendingCount <= 0) {
      return;
    }
    this.isBusy = true;
    if (this.approveAllBtn) this.approveAllBtn.disabled = true;
    if (this.rejectAllBtn) this.rejectAllBtn.disabled = true;

    try {
      await this.callbacks.onRejectAll();
    } finally {
      this.isBusy = false;
      if (this.lastState.pendingCount > 0) {
        this.renderState(this.lastState);
      } else {
        this.unmount();
      }
    }
  }
}
