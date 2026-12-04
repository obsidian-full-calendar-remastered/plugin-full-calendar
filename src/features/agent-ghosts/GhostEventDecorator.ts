/**
 * @file GhostEventDecorator.ts
 * @brief DOM decoration, hover quick-actions, paired highlighting, and focus pulse for ghost & target events.
 *
 * @license See LICENSE.md
 */

import type { EventApi } from '@fullcalendar/core';
import { setIcon } from 'obsidian';
import { t } from '../i18n/i18n';
import type { GhostEventMeta, InPlaceDecoration } from './types';

export interface GhostDecoratorCallbacks {
  onApprove: (proposalId: string) => void;
  onReject: (proposalId: string) => void;
  onToggleBatchItem: (proposalId: string, batchItemId: string) => void;
  onHoverChange: (proposalId: string | null) => void;
  isBusy?: (proposalId: string) => boolean;
}

const DECORATED_CLASSES = [
  'ofc-ghost-decorated',
  'ofc-ghost-delete',
  'ofc-ghost-update-origin',
  'ofc-ghost-update-inplace'
];

export function escapeAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, '\\$&');
}

export class GhostEventDecorator {
  private pulseTimer: number | null = null;
  private decoratedListeners = new WeakMap<HTMLElement, { enter: () => void; leave: () => void }>();

  constructor(private callbacks: GhostDecoratorCallbacks) {}

  public decorateGhostElement(event: EventApi, el: HTMLElement): void {
    const meta = event.extendedProps?.ofcGhost as GhostEventMeta | undefined;
    if (!meta) {
      return;
    }

    el.setAttribute('data-ghost-proposal-id', meta.proposalId);
    if (meta.batchItemId) {
      el.setAttribute('data-ghost-batch-item-id', meta.batchItemId);
    }

    const mountTarget = this.resolveMountTarget(el);
    mountTarget
      .querySelectorAll('.ofc-ghost-badge, .ofc-ghost-hover-actions')
      .forEach(n => n.remove());

    mountTarget.createSpan({ cls: 'ofc-ghost-badge', text: meta.badgeText });

    this.appendHoverActions(mountTarget, {
      proposalId: meta.proposalId,
      batchItemId: meta.batchItemId,
      selected: meta.selected,
      selectedCount: meta.selectedCount
    });

    this.attachHoverListeners(el, meta.proposalId);
  }

  public applyInPlaceDecorations(
    containerEl: HTMLElement,
    decorations: Map<string, InPlaceDecoration>,
    hidden: boolean
  ): void {
    this.clearInPlaceDecorations(containerEl);
    if (hidden || decorations.size === 0) {
      return;
    }

    const eventEls = containerEl.querySelectorAll<HTMLElement>('[data-event-id]');
    eventEls.forEach(el => {
      const eventId = el.getAttribute('data-event-id');
      if (!eventId) {
        return;
      }
      const decoration = decorations.get(eventId);
      if (!decoration) {
        return;
      }
      this.applySingleInPlaceDecoration(el, decoration);
    });
  }

  public applyInPlaceDecorationToElement(
    el: HTMLElement,
    eventId: string,
    decorations: Map<string, InPlaceDecoration>,
    hidden: boolean
  ): void {
    if (hidden) {
      return;
    }
    const decoration = decorations.get(eventId);
    if (!decoration) {
      return;
    }
    this.applySingleInPlaceDecoration(el, decoration);
  }

  public clearInPlaceDecorations(containerEl: HTMLElement): void {
    const decorated = containerEl.querySelectorAll<HTMLElement>('.ofc-ghost-decorated');
    decorated.forEach(el => {
      DECORATED_CLASSES.forEach(cls => el.classList.remove(cls));
      el.classList.remove('is-ghost-highlighted', 'is-ghost-pulsing');
      el.removeAttribute('data-ghost-proposal-id');
      el.removeAttribute('data-ghost-related-ids');
      el.querySelectorAll('.ofc-ghost-overlay-badge, .ofc-ghost-hover-actions').forEach(n =>
        n.remove()
      );
      const listeners = this.decoratedListeners.get(el);
      if (listeners) {
        el.removeEventListener('mouseenter', listeners.enter);
        el.removeEventListener('mouseleave', listeners.leave);
        this.decoratedListeners.delete(el);
      }
    });
  }

  public setHighlightedProposal(containerEl: HTMLElement, proposalId: string | null): void {
    containerEl
      .querySelectorAll<HTMLElement>('.is-ghost-highlighted')
      .forEach(el => el.classList.remove('is-ghost-highlighted'));

    if (!proposalId) {
      return;
    }

    const escaped = escapeAttrValue(proposalId);
    containerEl
      .querySelectorAll<HTMLElement>(
        `[data-ghost-proposal-id="${escaped}"], [data-ghost-related-ids~="${escaped}"]`
      )
      .forEach(el => el.classList.add('is-ghost-highlighted'));
  }

  public pulseProposal(containerEl: HTMLElement, proposalId: string): void {
    if (this.pulseTimer !== null) {
      window.clearTimeout(this.pulseTimer);
      this.pulseTimer = null;
    }

    containerEl
      .querySelectorAll<HTMLElement>('.is-ghost-pulsing')
      .forEach(el => el.classList.remove('is-ghost-pulsing'));

    const escaped = escapeAttrValue(proposalId);
    const targets = containerEl.querySelectorAll<HTMLElement>(
      `[data-ghost-proposal-id="${escaped}"], [data-ghost-related-ids~="${escaped}"]`
    );
    targets.forEach(el => el.classList.add('is-ghost-pulsing'));

    if (targets.length > 0) {
      this.pulseTimer = window.setTimeout(() => {
        this.pulseTimer = null;
        targets.forEach(el => el.classList.remove('is-ghost-pulsing'));
      }, 1400);
    }
  }

  public destroy(): void {
    if (this.pulseTimer !== null) {
      window.clearTimeout(this.pulseTimer);
      this.pulseTimer = null;
    }
  }

  private resolveMountTarget(el: HTMLElement): HTMLElement {
    // FullCalendar list view renders each event as a <tr>; injecting div/span directly inside <tr> is invalid HTML.
    if (el.tagName === 'TR') {
      return (
        el.querySelector<HTMLElement>('.fc-list-event-title') ??
        (el.lastElementChild as HTMLElement | null) ??
        el
      );
    }
    return el;
  }

  private applySingleInPlaceDecoration(el: HTMLElement, decoration: InPlaceDecoration): void {
    DECORATED_CLASSES.forEach(cls => el.classList.remove(cls));
    el.classList.add('ofc-ghost-decorated', `ofc-ghost-${decoration.kind}`);
    el.setAttribute('data-ghost-proposal-id', decoration.proposalId);
    if (decoration.relatedProposalIds && decoration.relatedProposalIds.length > 0) {
      el.setAttribute('data-ghost-related-ids', decoration.relatedProposalIds.join(' '));
    } else {
      el.removeAttribute('data-ghost-related-ids');
    }

    const mountTarget = this.resolveMountTarget(el);
    mountTarget
      .querySelectorAll('.ofc-ghost-overlay-badge, .ofc-ghost-hover-actions')
      .forEach(n => n.remove());

    const badge = mountTarget.createSpan({
      cls: 'ofc-ghost-overlay-badge',
      text: decoration.badgeText
    });
    if (decoration.detailText) {
      badge.setAttribute('title', decoration.detailText);
    }

    this.appendHoverActions(mountTarget, { proposalId: decoration.proposalId });
    this.attachHoverListeners(el, decoration.proposalId);
  }

  private attachHoverListeners(el: HTMLElement, proposalId: string): void {
    const existing = this.decoratedListeners.get(el);
    if (existing) {
      el.removeEventListener('mouseenter', existing.enter);
      el.removeEventListener('mouseleave', existing.leave);
    }

    const enter = () => this.callbacks.onHoverChange(proposalId);
    const leave = () => this.callbacks.onHoverChange(null);
    el.addEventListener('mouseenter', enter);
    el.addEventListener('mouseleave', leave);
    this.decoratedListeners.set(el, { enter, leave });
  }

  private appendHoverActions(
    mountTarget: HTMLElement,
    target: {
      proposalId: string;
      batchItemId?: string;
      selected?: boolean;
      selectedCount?: number;
    }
  ): void {
    const actionsEl = mountTarget.createDiv({ cls: 'ofc-ghost-hover-actions' });

    if (target.batchItemId) {
      this.createActionButton(
        actionsEl,
        'ofc-ghost-hover-btn ofc-ghost-hover-toggle',
        target.selected ? 'check-square' : 'square',
        target.selected ? t('agent.ghosts.skipBatchItem') : t('agent.ghosts.includeBatchItem'),
        () => {
          if (target.batchItemId) {
            this.callbacks.onToggleBatchItem(target.proposalId, target.batchItemId);
          }
        }
      );
    }

    const isBatch = Boolean(target.batchItemId);
    const batchCount = target.selectedCount ?? 0;
    const approveLabel = isBatch
      ? t('agent.proposals.approveSelected', { count: batchCount })
      : t('agent.ghosts.approve');
    const approveDisabled = isBatch && batchCount === 0;

    const approveBtn = this.createActionButton(
      actionsEl,
      'ofc-ghost-hover-btn ofc-ghost-hover-approve',
      'check',
      approveLabel,
      () => {
        if (this.callbacks.isBusy?.(target.proposalId) || approveBtn.disabled) {
          return;
        }
        approveBtn.disabled = true;
        rejectBtn.disabled = true;
        this.callbacks.onApprove(target.proposalId);
      }
    );
    approveBtn.disabled = approveDisabled;

    const rejectLabel = isBatch ? t('agent.ghosts.rejectBatch') : t('agent.proposals.reject');
    const rejectBtn = this.createActionButton(
      actionsEl,
      'ofc-ghost-hover-btn ofc-ghost-hover-reject',
      'x',
      rejectLabel,
      () => {
        if (this.callbacks.isBusy?.(target.proposalId) || rejectBtn.disabled) {
          return;
        }
        approveBtn.disabled = true;
        rejectBtn.disabled = true;
        this.callbacks.onReject(target.proposalId);
      }
    );
  }

  private createActionButton(
    parentEl: HTMLElement,
    className: string,
    iconName: string,
    ariaLabel: string,
    onAction: () => void
  ): HTMLButtonElement {
    const btn = parentEl.createEl('button', {
      cls: className,
      attr: {
        type: 'button',
        'aria-label': ariaLabel,
        title: ariaLabel
      }
    });
    setIcon(btn, iconName);

    const stopOnly = (ev: Event) => {
      ev.stopPropagation();
    };
    btn.addEventListener('pointerdown', stopOnly);
    btn.addEventListener('mousedown', stopOnly);
    btn.addEventListener('click', ev => {
      ev.preventDefault();
      ev.stopPropagation();
      onAction();
    });

    return btn;
  }
}
