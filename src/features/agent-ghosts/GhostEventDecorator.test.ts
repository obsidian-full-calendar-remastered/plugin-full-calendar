/**
 * @file GhostEventDecorator.test.ts
 * @brief Unit tests for GhostEventDecorator: listWeek TR handling, CSS.escape fallback, and paired hover sync.
 */

import type { EventApi } from '@fullcalendar/core';
import { escapeAttrValue, GhostEventDecorator } from './GhostEventDecorator';

const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
if (!proto.createDiv) {
  proto.createDiv = function (this: HTMLElement, opts?: { cls?: string }) {
    const el = document.createElement('div');
    if (opts?.cls) el.className = opts.cls;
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

describe('GhostEventDecorator', () => {
  test('mounts badges and hover actions inside .fc-list-event-title when el is a TR', () => {
    const decorator = new GhostEventDecorator({
      onApprove: jest.fn(),
      onReject: jest.fn(),
      onToggleBatchItem: jest.fn(),
      onHoverChange: jest.fn()
    });

    const table = document.createElement('table');
    const tbody = document.createElement('tbody');
    const tr = document.createElement('tr');
    tr.className = 'fc-list-event';
    const timeTd = document.createElement('td');
    timeTd.className = 'fc-list-event-time';
    const titleTd = document.createElement('td');
    titleTd.className = 'fc-list-event-title';
    tr.appendChild(timeTd);
    tr.appendChild(titleTd);
    tbody.appendChild(tr);
    table.appendChild(tbody);

    const fakeEvent = {
      extendedProps: {
        ofcGhost: {
          proposalId: 'prop-1',
          kind: 'create',
          badgeText: '+ New'
        }
      }
    } as unknown as EventApi;

    decorator.decorateGhostElement(fakeEvent, tr);

    expect(tr.querySelector(':scope > .ofc-ghost-badge')).toBeNull();
    expect(tr.querySelector(':scope > .ofc-ghost-hover-actions')).toBeNull();
    expect(titleTd.querySelector('.ofc-ghost-badge')).not.toBeNull();
    expect(titleTd.querySelector('.ofc-ghost-hover-actions')).not.toBeNull();

    decorator.destroy();
  });

  test('setHighlightedProposal works without CSS.escape and highlights paired origin + dest', () => {
    const decorator = new GhostEventDecorator({
      onApprove: jest.fn(),
      onReject: jest.fn(),
      onToggleBatchItem: jest.fn(),
      onHoverChange: jest.fn()
    });

    const container = document.createElement('div');
    const origin = document.createElement('div');
    origin.setAttribute('data-ghost-proposal-id', 'prop"quoted');
    const dest = document.createElement('div');
    dest.setAttribute('data-ghost-proposal-id', 'prop"quoted');
    container.appendChild(origin);
    container.appendChild(dest);

    expect(escapeAttrValue('prop"quoted')).toBe('prop\\"quoted');
    decorator.setHighlightedProposal(container, 'prop"quoted');

    expect(origin.classList.contains('is-ghost-highlighted')).toBe(true);
    expect(dest.classList.contains('is-ghost-highlighted')).toBe(true);

    decorator.setHighlightedProposal(container, null);
    expect(origin.classList.contains('is-ghost-highlighted')).toBe(false);
    expect(dest.classList.contains('is-ghost-highlighted')).toBe(false);

    decorator.destroy();
  });
});
