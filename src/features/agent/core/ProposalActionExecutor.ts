/**
 * @file ProposalActionExecutor.ts
 * @brief Shared approval/rejection/batch-toggle executor that keeps AgentEngine, bridge, and session state in sync.
 *
 * @license See LICENSE.md
 */

import { showNotice } from '../../../utils/showNotice';
import { t } from '../../i18n/i18n';
import { computeProposalApprovalHash } from '../domain/crypto/sha256';
import type { AgentCalendarBridge } from '../tools/AgentCalendarBridge';
import type { EventProposal, ProposalStatus } from '../types';
import type { AgentEngine } from './AgentEngine';

export interface ProposalActionExecutorOptions {
  engine: AgentEngine;
  bridge: AgentCalendarBridge;
  originPanelId: string;
  onEventMutated?: () => void;
}

export function isPermanentProposalFailureMessage(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('expired') ||
    lower.includes('not found') ||
    lower.includes('no longer exists') ||
    lower.includes('changed since preview') ||
    lower.includes('changed after preview') ||
    lower.includes('categorization is disabled') ||
    lower.includes('already executed')
  );
}

export class ProposalActionExecutor {
  private inFlightIds = new Set<string>();

  constructor(private options: ProposalActionExecutorOptions) {}

  public isInFlight(proposalId: string): boolean {
    return (
      this.inFlightIds.has(proposalId) ||
      Boolean(this.options.bridge.isProposalInFlight?.(proposalId))
    );
  }

  public async approveProposal(
    proposalId: string,
    overrideCalendarId?: string,
    expectedApprovalHash?: string
  ): Promise<{
    success: boolean;
    message?: string;
    status?: ProposalStatus;
    actionable?: boolean;
  }> {
    if (this.isInFlight(proposalId)) {
      return { success: false, message: 'Proposal is already being applied.' };
    }

    const proposal =
      this.options.bridge.getProposal?.(proposalId) ??
      this.options.engine.getProposals().find(p => p.id === proposalId);

    if (!proposal) {
      const msg = t('agent.notices.failedToApply', { error: 'Proposal not found' });
      showNotice(msg);
      return { success: false, message: msg, status: 'FAILED', actionable: false };
    }

    const expectedHash =
      expectedApprovalHash ??
      proposal.approvalHash ??
      computeProposalApprovalHash(proposal, overrideCalendarId);

    this.inFlightIds.add(proposalId);
    try {
      const res = await this.options.bridge.commitProposal(
        proposalId,
        overrideCalendarId,
        expectedHash
      );

      if (res.success) {
        showNotice(t('agent.notices.eventApplied'));
        this.options.engine.notifyProposalUpdated?.(
          proposalId,
          'APPROVED',
          undefined,
          this.options.originPanelId
        );
        await this.options.engine.saveCurrentSession();
        this.options.onEventMutated?.();
        return { ...res, status: 'APPROVED', actionable: false };
      }

      showNotice(res.message);
      const stillActionable = this.options.bridge.getProposal
        ? Boolean(this.options.bridge.getProposal(proposalId))
        : true;
      const isPermanent = isPermanentProposalFailureMessage(res.message || '') || !stillActionable;
      const nextStatus: ProposalStatus = isPermanent ? 'FAILED' : 'PENDING';
      this.options.engine.notifyProposalUpdated?.(
        proposalId,
        nextStatus,
        res.message,
        this.options.originPanelId
      );
      if (!stillActionable || isPermanent) {
        await this.options.engine.saveCurrentSession();
      }
      return { ...res, status: nextStatus, actionable: !isPermanent };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showNotice(t('agent.notices.failedToApply', { error: msg }));
      const stillActionable = this.options.bridge.getProposal
        ? Boolean(this.options.bridge.getProposal(proposalId))
        : true;
      const isPermanent = isPermanentProposalFailureMessage(msg) || !stillActionable;
      const nextStatus: ProposalStatus = isPermanent ? 'FAILED' : 'PENDING';
      this.options.engine.notifyProposalUpdated?.(
        proposalId,
        nextStatus,
        msg,
        this.options.originPanelId
      );
      return { success: false, message: msg, status: nextStatus, actionable: !isPermanent };
    } finally {
      this.inFlightIds.delete(proposalId);
    }
  }

  public async rejectProposal(proposalId: string): Promise<void> {
    if (this.isInFlight(proposalId)) {
      return;
    }

    this.inFlightIds.add(proposalId);
    try {
      const rejected = this.options.bridge.rejectProposal(proposalId);
      if (!rejected) {
        return;
      }
      showNotice(t('agent.notices.proposalRejected'));
      this.options.engine.notifyProposalUpdated?.(
        proposalId,
        'REJECTED',
        undefined,
        this.options.originPanelId
      );
      await this.options.engine.saveCurrentSession();
    } finally {
      this.inFlightIds.delete(proposalId);
    }
  }

  public toggleBatchItem(proposalId: string, itemId: string): void {
    const proposal =
      this.options.bridge.getProposal?.(proposalId) ??
      this.options.engine.getProposals().find(p => p.id === proposalId);

    if (!proposal || proposal.type !== 'BATCH_CREATE') {
      return;
    }

    const item = proposal.items.find(i => i.id === itemId);
    if (!item) {
      return;
    }

    item.selected = !item.selected;
    proposal.approvalHash = computeProposalApprovalHash(proposal);
    this.options.engine.notifyProposalSelectionChanged?.(proposalId, this.options.originPanelId);
  }

  public async approveAllPending(
    proposalsToApply?: EventProposal[],
    onProgress?: (current: number, total: number) => void,
    onItemResult?: (
      proposal: EventProposal,
      result: { success: boolean; message?: string; status: ProposalStatus; actionable: boolean }
    ) => void
  ): Promise<{ applied: number; failed: number }> {
    const pending = proposalsToApply ?? this.getActionablePending();
    if (pending.length === 0) {
      return { applied: 0, failed: 0 };
    }

    let applied = 0;
    let failed = 0;

    for (let i = 0; i < pending.length; i++) {
      onProgress?.(i + 1, pending.length);
      const proposal = pending[i];
      if (this.inFlightIds.has(proposal.id)) {
        continue;
      }

      const expectedHash = proposal.approvalHash ?? computeProposalApprovalHash(proposal);
      this.inFlightIds.add(proposal.id);
      try {
        const res = await this.options.bridge.commitProposal(proposal.id, undefined, expectedHash);
        if (res.success) {
          applied++;
          this.options.engine.notifyProposalUpdated?.(
            proposal.id,
            'APPROVED',
            undefined,
            this.options.originPanelId
          );
          onItemResult?.(proposal, { success: true, status: 'APPROVED', actionable: false });
        } else {
          failed++;
          const msg = res.message || '';
          const stillActionable = this.options.bridge.getProposal
            ? Boolean(this.options.bridge.getProposal(proposal.id))
            : true;
          const isPermanent = isPermanentProposalFailureMessage(msg) || !stillActionable;
          const nextStatus: ProposalStatus = isPermanent ? 'FAILED' : 'PENDING';
          this.options.engine.notifyProposalUpdated?.(
            proposal.id,
            nextStatus,
            msg,
            this.options.originPanelId
          );
          onItemResult?.(proposal, {
            success: false,
            message: msg,
            status: nextStatus,
            actionable: !isPermanent
          });
        }
      } catch (err) {
        failed++;
        const msg = err instanceof Error ? err.message : String(err);
        const stillActionable = this.options.bridge.getProposal
          ? Boolean(this.options.bridge.getProposal(proposal.id))
          : true;
        const isPermanent = isPermanentProposalFailureMessage(msg) || !stillActionable;
        const nextStatus: ProposalStatus = isPermanent ? 'FAILED' : 'PENDING';
        this.options.engine.notifyProposalUpdated?.(
          proposal.id,
          nextStatus,
          msg,
          this.options.originPanelId
        );
        onItemResult?.(proposal, {
          success: false,
          message: msg,
          status: nextStatus,
          actionable: !isPermanent
        });
      } finally {
        this.inFlightIds.delete(proposal.id);
      }
    }

    await this.options.engine.saveCurrentSession();
    if (applied > 0) {
      this.options.onEventMutated?.();
    }

    if (failed === 0) {
      showNotice(
        t('agent.proposals.bulkAppliedSummary', {
          applied,
          total: pending.length
        })
      );
    } else {
      showNotice(
        t('agent.proposals.bulkAppliedPartial', {
          applied,
          total: pending.length,
          failed
        })
      );
    }

    return { applied, failed };
  }

  public async rejectAllPending(
    proposalsToReject?: EventProposal[],
    onItemRejected?: (proposal: EventProposal) => void
  ): Promise<number> {
    const pending = proposalsToReject ?? this.getActionablePending();
    if (pending.length === 0) {
      return 0;
    }

    for (const proposal of pending) {
      this.options.bridge.rejectProposal(proposal.id);
      this.options.engine.notifyProposalUpdated?.(
        proposal.id,
        'REJECTED',
        undefined,
        this.options.originPanelId
      );
      onItemRejected?.(proposal);
    }

    await this.options.engine.saveCurrentSession();
    showNotice(t('agent.proposals.bulkRejectedSummary', { count: pending.length }));
    return pending.length;
  }

  private getActionablePending(): EventProposal[] {
    return this.options.engine.getProposals().filter(p => {
      if (p.status !== 'PENDING' && p.status !== 'FAILED') {
        return false;
      }
      return this.options.bridge.isProposalActionable?.(p) ?? p.status === 'PENDING';
    });
  }
}
