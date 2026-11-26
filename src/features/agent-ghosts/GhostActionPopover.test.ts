/**
 * @file GhostActionPopover.test.ts
 * @brief Unit tests for GhostActionPopover: batch-item schedule display, 0-selected disable, and Escape close.
 */

import type { BatchCreateProposal } from '../agent/types';
import { GhostActionPopover } from './GhostActionPopover';

const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
if (!proto.setText) {
  proto.setText = function (this: HTMLElement, val: string) {
    this.textContent = val;
  };
}
if (!proto.createDiv) {
  proto.createDiv = function (
    this: HTMLElement,
    opts?: { cls?: string; text?: string; attr?: Record<string, string> }
  ) {
    const el = document.createElement('div');
    if (opts?.cls) el.className = opts.cls;
    if (opts?.text) el.textContent = opts.text;
    if (opts?.attr) {
      for (const [k, v] of Object.entries(opts.attr)) {
        el.setAttribute(k, v);
      }
    }
    this.appendChild(el);
    return el;
  };
}
if (!proto.createSpan) {
  proto.createSpan = function (this: HTMLElement, opts?: { cls?: string; text?: string }) {
    const el = document.createElement('span');
    if (opts?.cls) el.className = opts.cls;
    if (opts?.text) el.textContent = opts.text;
    this.appendChild(el);
    return el;
  };
}
if (!proto.createEl) {
  proto.createEl = function (
    this: HTMLElement,
    tag: string,
    opts?: { cls?: string; text?: string; attr?: Record<string, string> }
  ) {
    const el = document.createElement(tag);
    if (opts?.cls) el.className = opts.cls;
    if (opts?.text) el.textContent = opts.text;
    if (opts?.attr) {
      for (const [k, v] of Object.entries(opts.attr)) {
        el.setAttribute(k, v);
      }
    }
    this.appendChild(el);
    return el;
  };
}

describe('GhostActionPopover', () => {
  test('displays specific batch item schedule, disables Approve when 0 selected, and closes on Escape', () => {
    const anchor = document.createElement('div');
    document.body.appendChild(anchor);

    const proposal: BatchCreateProposal = {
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
          cleanTitle: 'Alpha Session',
          eventData: {
            type: 'single',
            title: 'Alpha Session',
            date: '2026-12-01',
            endDate: null,
            allDay: false,
            startTime: '09:00',
            endTime: '10:00'
          }
        },
        {
          id: 'item-2',
          selected: false,
          calendarId: 'cal-1',
          cleanTitle: 'Beta Session',
          eventData: {
            type: 'single',
            title: 'Beta Session',
            date: '2026-12-20',
            endDate: null,
            allDay: true
          }
        }
      ]
    };

    const onClose = jest.fn();
    const popover = new GhostActionPopover({
      proposal,
      batchItemId: 'item-1',
      anchorEl: anchor,
      isDecoratedRealEvent: false,
      onApprove: jest.fn().mockResolvedValue(undefined),
      onReject: jest.fn().mockResolvedValue(undefined),
      onToggleBatchItem: (_pid, iid) => {
        const it = proposal.items.find(x => x.id === iid);
        if (it) it.selected = !it.selected;
      },
      onShowInChat: jest.fn(),
      onClose
    });

    popover.open();

    const popEl = document.body.querySelector<HTMLElement>('.ofc-ghost-popover');
    expect(popEl).not.toBeNull();
    expect(popEl?.querySelector('.ofc-ghost-popover-title')?.textContent).toBe('Alpha Session');
    expect(popEl?.querySelector('.ofc-ghost-popover-schedule')?.textContent).toContain('Dec 1');
    expect(popEl?.querySelector('.ofc-ghost-popover-schedule')?.textContent).not.toContain(
      'Dec 20'
    );

    const approveBtn = popEl?.querySelector<HTMLButtonElement>('.ofc-agent-btn-primary');
    expect(approveBtn?.disabled).toBe(false);

    const checkbox = popEl?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(checkbox?.checked).toBe(true);
    if (checkbox) {
      checkbox.checked = false;
      checkbox.dispatchEvent(new Event('change'));
    }
    expect(approveBtn?.disabled).toBe(true);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(document.body.querySelector('.ofc-ghost-popover')).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);

    anchor.remove();
  });
});
