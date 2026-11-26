/**
 * @file ProposalActionExecutor.test.ts
 * @brief Unit tests for shared ProposalActionExecutor: hash recomputation, permanent failure matching, and double-click guard.
 */

import { computeProposalApprovalHash } from '../domain/crypto/sha256';
import type { AgentCalendarBridge } from '../tools/AgentCalendarBridge';
import type { BatchCreateProposal, CreateEventProposal } from '../types';
import type { AgentEngine } from './AgentEngine';
import {
  isPermanentProposalFailureMessage,
  ProposalActionExecutor
} from './ProposalActionExecutor';

function makeBatchProposal(): BatchCreateProposal {
  const base: BatchCreateProposal = {
    id: 'batch-1',
    type: 'BATCH_CREATE',
    status: 'PENDING',
    createdAt: 1000,
    calendarId: 'cal-1',
    calendarName: 'Work',
    items: [
      {
        id: 'item-1',
        selected: true,
        calendarId: 'cal-1',
        cleanTitle: 'One',
        eventData: {
          type: 'single',
          title: 'One',
          date: '2026-12-01',
          endDate: null,
          allDay: true
        }
      },
      {
        id: 'item-2',
        selected: true,
        calendarId: 'cal-1',
        cleanTitle: 'Two',
        eventData: {
          type: 'single',
          title: 'Two',
          date: '2026-12-02',
          endDate: null,
          allDay: true
        }
      }
    ]
  };
  base.approvalHash = computeProposalApprovalHash(base);
  return base;
}

describe('ProposalActionExecutor', () => {
  test('toggleBatchItem recomputes approvalHash so subsequent approveProposal passes live hash check', async () => {
    const proposal = makeBatchProposal();
    const initialHash = proposal.approvalHash;

    const commitProposal = jest.fn((id: string, _cal?: string, expectedHash?: string) => {
      const liveHash = computeProposalApprovalHash(proposal);
      if (expectedHash !== liveHash) {
        return Promise.resolve({
          success: false,
          message: 'Proposal arguments changed after preview. Approval invalidated for safety.'
        });
      }
      proposal.status = 'APPROVED';
      return Promise.resolve({ success: true, message: `Committed ${id}` });
    });

    const engine = {
      getProposals: () => [proposal],
      notifyProposalSelectionChanged: jest.fn(),
      notifyProposalUpdated: jest.fn(),
      saveCurrentSession: jest.fn().mockResolvedValue(undefined)
    } as unknown as AgentEngine;

    const bridge = {
      getProposal: (id: string) => (id === proposal.id ? proposal : undefined),
      commitProposal,
      rejectProposal: jest.fn(),
      isProposalActionable: () => true
    } as unknown as AgentCalendarBridge;

    const executor = new ProposalActionExecutor({
      engine,
      bridge,
      originPanelId: 'panel-a'
    });

    executor.toggleBatchItem(proposal.id, 'item-2');
    expect(proposal.items[1].selected).toBe(false);
    expect(proposal.approvalHash).not.toBe(initialHash);
    expect(proposal.approvalHash).toBe(computeProposalApprovalHash(proposal));

    const res = await executor.approveProposal(proposal.id);
    expect(res.success).toBe(true);
    expect(commitProposal).toHaveBeenCalledTimes(1);
  });

  test('isPermanentProposalFailureMessage recognizes changed after preview and other terminal errors', () => {
    expect(
      isPermanentProposalFailureMessage(
        'Proposal arguments changed after preview. Approval invalidated for safety.'
      )
    ).toBe(true);
    expect(isPermanentProposalFailureMessage('Proposal expired (5-minute limit).')).toBe(true);
    expect(isPermanentProposalFailureMessage('Target event no longer exists.')).toBe(true);
    expect(isPermanentProposalFailureMessage('Network timeout')).toBe(false);
  });

  test('deduplicates concurrent approveProposal calls for the same proposalId', async () => {
    const proposal: CreateEventProposal = {
      id: 'create-1',
      type: 'CREATE',
      status: 'PENDING',
      createdAt: 1000,
      calendarId: 'cal-1',
      calendarName: 'Work',
      cleanTitle: 'Sync',
      eventData: {
        type: 'single',
        title: 'Sync',
        date: '2026-12-01',
        endDate: null,
        allDay: true
      }
    };

    let resolveCommit!: (val: { success: boolean; message?: string }) => void;
    const commitProposal = jest.fn(
      () =>
        new Promise<{ success: boolean; message?: string }>(resolve => {
          resolveCommit = resolve;
        })
    );

    const engine = {
      getProposals: () => [proposal],
      notifyProposalUpdated: jest.fn(),
      saveCurrentSession: jest.fn().mockResolvedValue(undefined)
    } as unknown as AgentEngine;

    const bridge = {
      getProposal: () => proposal,
      commitProposal,
      rejectProposal: jest.fn()
    } as unknown as AgentCalendarBridge;

    const executor = new ProposalActionExecutor({
      engine,
      bridge,
      originPanelId: 'panel-a'
    });

    const first = executor.approveProposal(proposal.id);
    const second = await executor.approveProposal(proposal.id);
    expect(second.success).toBe(false);
    expect(commitProposal).toHaveBeenCalledTimes(1);

    resolveCommit({ success: true });
    const firstResult = await first;
    expect(firstResult.success).toBe(true);
  });

  test('rejectProposal does not emit REJECTED when bridge.rejectProposal returns false', async () => {
    const notifyProposalUpdated = jest.fn();
    const saveCurrentSession = jest.fn().mockResolvedValue(undefined);
    const engine = {
      getProposals: () => [],
      notifyProposalUpdated,
      saveCurrentSession
    } as unknown as AgentEngine;
    const bridge = {
      rejectProposal: jest.fn().mockReturnValue(false)
    } as unknown as AgentCalendarBridge;

    const executor = new ProposalActionExecutor({
      engine,
      bridge,
      originPanelId: 'panel-a'
    });

    await executor.rejectProposal('already-applied-id');
    expect(notifyProposalUpdated).not.toHaveBeenCalled();
    expect(saveCurrentSession).not.toHaveBeenCalled();
  });

  test('approveProposal respects bridge.isProposalInFlight cross-panel lock', async () => {
    const commitProposal = jest.fn();
    const engine = {
      getProposals: () => [],
      notifyProposalUpdated: jest.fn(),
      saveCurrentSession: jest.fn()
    } as unknown as AgentEngine;
    const bridge = {
      isProposalInFlight: jest.fn().mockReturnValue(true),
      commitProposal
    } as unknown as AgentCalendarBridge;

    const executor = new ProposalActionExecutor({
      engine,
      bridge,
      originPanelId: 'panel-b'
    });

    const res = await executor.approveProposal('p-1');
    expect(res.success).toBe(false);
    expect(commitProposal).not.toHaveBeenCalled();
  });

  test('approveAllPending catch block marks permanent thrown error as non-actionable FAILED', async () => {
    const proposal: CreateEventProposal = {
      id: 'create-throw',
      type: 'CREATE',
      status: 'PENDING',
      createdAt: 1000,
      calendarId: 'cal-1',
      calendarName: 'Work',
      cleanTitle: 'Sync',
      eventData: {
        type: 'single',
        title: 'Sync',
        date: '2026-12-01',
        endDate: null,
        allDay: true
      }
    };

    const notifyProposalUpdated = jest.fn();
    const onItemResult = jest.fn();
    const engine = {
      getProposals: () => [proposal],
      notifyProposalUpdated,
      saveCurrentSession: jest.fn().mockResolvedValue(undefined)
    } as unknown as AgentEngine;
    const bridge = {
      getProposal: () => undefined,
      commitProposal: jest.fn().mockRejectedValue(new Error('Target event no longer exists.')),
      isProposalActionable: () => true
    } as unknown as AgentCalendarBridge;

    const executor = new ProposalActionExecutor({
      engine,
      bridge,
      originPanelId: 'panel-a'
    });

    const summary = await executor.approveAllPending([proposal], undefined, onItemResult);
    expect(summary).toEqual({ applied: 0, failed: 1 });
    expect(notifyProposalUpdated).toHaveBeenCalledWith(
      'create-throw',
      'FAILED',
      'Target event no longer exists.',
      'panel-a'
    );
    expect(onItemResult).toHaveBeenCalledWith(proposal, {
      success: false,
      message: 'Target event no longer exists.',
      status: 'FAILED',
      actionable: false
    });
  });
});
