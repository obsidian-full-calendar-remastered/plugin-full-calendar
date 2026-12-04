/**
 * @file GhostActionPopover.ts
 * @brief Anchored floating popover for inspecting and acting on a ghost or decorated proposal event.
 *
 * @license See LICENSE.md
 */

import { activeDocument, setIcon } from 'obsidian';
import { t } from '../i18n/i18n';
import type { EventProposal } from '../agent/types';
import {
  extractBatchItemDisplay,
  extractProposalHeadingTitle,
  extractProposalSchedule,
  formatDiffFieldValue,
  readProposalDisplayContext
} from '../agent/ui/proposalFormatters';

export interface GhostActionPopoverOptions {
  proposal: EventProposal;
  batchItemId?: string;
  anchorEl: HTMLElement;
  isDecoratedRealEvent: boolean;
  onApprove: (proposalId: string) => Promise<void>;
  onReject: (proposalId: string) => Promise<void>;
  onToggleBatchItem?: (proposalId: string, batchItemId: string) => void;
  onShowInChat: (proposalId: string) => void;
  onOpenOriginal?: () => void;
  onClose?: () => void;
}

export class GhostActionPopover {
  private popoverEl: HTMLElement | null = null;
  private doc: Document;
  private win: Window;
  private cleanupFns: (() => void)[] = [];
  private isBusy = false;

  constructor(private options: GhostActionPopoverOptions) {
    this.doc = options.anchorEl.ownerDocument ?? activeDocument ?? document;
    this.win = this.doc.defaultView ?? window;
  }

  public open(): void {
    this.close();

    const root = this.doc.body.createDiv({
      cls: 'ofc-ghost-popover',
      attr: {
        role: 'dialog',
        'aria-modal': 'false'
      }
    });
    this.popoverEl = root;

    this.renderContent(root);
    this.positionPopover(root, this.options.anchorEl);

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        this.close();
      }
    };
    const onPointerDown = (ev: PointerEvent) => {
      const target = ev.target as Node | null;
      if (target && !root.contains(target) && !this.options.anchorEl.contains(target)) {
        this.close();
      }
    };
    const onScrollOrResize = (ev: Event) => {
      const target = ev.target as Node | null;
      if (target && root.contains(target)) {
        return;
      }
      this.close();
    };

    this.doc.addEventListener('keydown', onKeyDown, true);
    this.doc.addEventListener('scroll', onScrollOrResize, true);
    this.win.addEventListener('resize', onScrollOrResize);
    // Defer outside click registration so the opening click itself does not close immediately
    const rafId = this.win.requestAnimationFrame(() => {
      this.doc.addEventListener('pointerdown', onPointerDown, true);
    });

    this.cleanupFns.push(() => {
      this.win.cancelAnimationFrame(rafId);
      this.doc.removeEventListener('keydown', onKeyDown, true);
      this.doc.removeEventListener('scroll', onScrollOrResize, true);
      this.win.removeEventListener('resize', onScrollOrResize);
      this.doc.removeEventListener('pointerdown', onPointerDown, true);
    });
  }

  public close(): void {
    for (const fn of this.cleanupFns) {
      fn();
    }
    this.cleanupFns = [];
    if (this.popoverEl) {
      this.popoverEl.remove();
      this.popoverEl = null;
      this.options.onClose?.();
    }
  }

  private renderContent(root: HTMLElement): void {
    const { proposal, batchItemId } = this.options;
    const ctx = readProposalDisplayContext();

    // Header
    const headerEl = root.createDiv({ cls: 'ofc-ghost-popover-header' });
    const metaEl = headerEl.createDiv({ cls: 'ofc-ghost-popover-meta' });
    metaEl.createSpan({
      cls: `ofc-ghost-popover-type is-${proposal.type.toLowerCase()}`,
      text: this.getTypeLabel(proposal)
    });
    if (proposal.calendarName) {
      metaEl.createSpan({
        cls: 'ofc-ghost-popover-cal',
        text: proposal.calendarName
      });
    }

    const closeBtn = headerEl.createEl('button', {
      cls: 'clickable-icon ofc-ghost-popover-close',
      attr: { type: 'button', 'aria-label': t('agent.ghosts.close') }
    });
    setIcon(closeBtn, 'x');
    closeBtn.addEventListener('click', () => this.close());

    // Title & Schedule
    const bodyEl = root.createDiv({ cls: 'ofc-ghost-popover-body' });
    const batchItem =
      proposal.type === 'BATCH_CREATE' && batchItemId
        ? proposal.items.find(i => i.id === batchItemId)
        : undefined;
    const batchItemDisplay = batchItem
      ? extractBatchItemDisplay(
          batchItem,
          ctx,
          t('agent.proposals.allDay'),
          t('agent.proposals.recurring')
        )
      : null;

    const title = batchItemDisplay?.title ?? extractProposalHeadingTitle(proposal, ctx);
    bodyEl.createDiv({ cls: 'ofc-ghost-popover-title', text: title });

    const scheduleText =
      batchItemDisplay?.schedule ??
      extractProposalSchedule(
        proposal,
        ctx,
        t('agent.proposals.allDay'),
        t('agent.proposals.recurring'),
        false
      );
    if (scheduleText) {
      bodyEl.createDiv({ cls: 'ofc-ghost-popover-schedule', text: scheduleText });
    }

    // Details (UPDATE diffs / DELETE reason / BATCH toggle)
    let onBatchSelectionChange: (() => void) | null = null;
    if (proposal.type === 'UPDATE') {
      const entries = Object.entries(proposal.changedFields || {});
      if (entries.length > 0) {
        const diffEl = bodyEl.createDiv({ cls: 'ofc-ghost-popover-diffs' });
        for (const [field, vals] of entries.slice(0, 5)) {
          const row = diffEl.createDiv({ cls: 'ofc-ghost-popover-diff-row' });
          row.createSpan({ cls: 'ofc-ghost-popover-diff-key', text: field });
          row.createSpan({
            cls: 'ofc-ghost-popover-diff-old',
            text: formatDiffFieldValue(field, vals.old, ctx)
          });
          row.createSpan({ cls: 'ofc-ghost-popover-diff-arrow', text: '→' });
          row.createSpan({
            cls: 'ofc-ghost-popover-diff-new',
            text: formatDiffFieldValue(field, vals.new, ctx)
          });
        }
      }
    } else if (proposal.type === 'DELETE' && proposal.reason) {
      bodyEl.createDiv({
        cls: 'ofc-ghost-popover-reason',
        text: proposal.reason
      });
    } else if (proposal.type === 'BATCH_CREATE' && batchItem) {
      if (this.options.onToggleBatchItem) {
        const toggleRow = bodyEl.createEl('label', { cls: 'ofc-ghost-popover-batch-toggle' });
        const cb = toggleRow.createEl('input', { attr: { type: 'checkbox' } });
        cb.checked = batchItem.selected;
        cb.addEventListener('change', () => {
          this.options.onToggleBatchItem?.(proposal.id, batchItem.id);
          onBatchSelectionChange?.();
        });
        toggleRow.createSpan({ text: t('agent.ghosts.includeInBatch') });
      }
    }

    // Actions
    const footerEl = root.createDiv({ cls: 'ofc-ghost-popover-footer' });
    const primaryActions = footerEl.createDiv({ cls: 'ofc-ghost-popover-actions' });

    const rejectBtn = primaryActions.createEl('button', {
      cls: 'ofc-agent-btn ofc-agent-btn-danger',
      text:
        proposal.type === 'BATCH_CREATE'
          ? t('agent.ghosts.rejectBatch')
          : t('agent.proposals.reject'),
      attr: { type: 'button' }
    });
    const approveBtn = primaryActions.createEl('button', {
      cls: 'ofc-agent-btn ofc-agent-btn-primary',
      text: t('agent.ghosts.approve'),
      attr: { type: 'button' }
    });

    const syncBatchApproveButton = () => {
      if (proposal.type !== 'BATCH_CREATE') {
        return;
      }
      const selectedCount = proposal.items.filter(i => i.selected).length;
      approveBtn.setText(t('agent.proposals.approveSelected', { count: selectedCount }));
      approveBtn.disabled = this.isBusy || selectedCount === 0;
    };
    onBatchSelectionChange = syncBatchApproveButton;
    syncBatchApproveButton();

    rejectBtn.addEventListener('click', () => {
      if (this.isBusy) return;
      this.isBusy = true;
      rejectBtn.disabled = true;
      approveBtn.disabled = true;
      void this.options.onReject(proposal.id).finally(() => {
        this.isBusy = false;
        this.close();
      });
    });

    approveBtn.addEventListener('click', () => {
      if (this.isBusy || approveBtn.disabled) return;
      this.isBusy = true;
      rejectBtn.disabled = true;
      approveBtn.disabled = true;
      void this.options.onApprove(proposal.id).finally(() => {
        this.isBusy = false;
        this.close();
      });
    });

    const secondaryLinks = footerEl.createDiv({ cls: 'ofc-ghost-popover-links' });
    const showInChatBtn = secondaryLinks.createEl('button', {
      cls: 'ofc-ghost-popover-link',
      text: t('agent.ghosts.showInChat'),
      attr: { type: 'button' }
    });
    showInChatBtn.addEventListener('click', () => {
      this.options.onShowInChat(proposal.id);
      this.close();
    });

    if (this.options.isDecoratedRealEvent && this.options.onOpenOriginal) {
      const openOriginalBtn = secondaryLinks.createEl('button', {
        cls: 'ofc-ghost-popover-link',
        text: t('agent.ghosts.openOriginal'),
        attr: { type: 'button' }
      });
      openOriginalBtn.addEventListener('click', () => {
        const cb = this.options.onOpenOriginal;
        this.close();
        cb?.();
      });
    }
  }

  private getTypeLabel(proposal: EventProposal): string {
    switch (proposal.type) {
      case 'CREATE':
        return t('agent.proposals.createBadge');
      case 'UPDATE':
        return t('agent.proposals.updateBadge');
      case 'DELETE':
        return t('agent.proposals.deleteBadge');
      case 'BATCH_CREATE':
        return t('agent.proposals.batchBadge', { count: proposal.items.length });
    }
  }

  private positionPopover(popover: HTMLElement, anchorEl: HTMLElement): void {
    const anchorRect = anchorEl.getBoundingClientRect();
    const popRect = popover.getBoundingClientRect();
    const vw = this.win.innerWidth;
    const vh = this.win.innerHeight;
    const margin = 10;

    // Prefer right of anchor; flip left if overflowing right edge
    let left = anchorRect.right + margin;
    if (left + popRect.width > vw - margin) {
      left = anchorRect.left - popRect.width - margin;
    }
    if (left < margin) {
      left = Math.max(margin, Math.min(vw - popRect.width - margin, anchorRect.left));
    }

    let top = anchorRect.top;
    if (top + popRect.height > vh - margin) {
      top = vh - popRect.height - margin;
    }
    if (top < margin) {
      top = margin;
    }

    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
  }
}
