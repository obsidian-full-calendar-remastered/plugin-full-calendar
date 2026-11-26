/**
 * @file GhostReviewHudBar.test.ts
 * @brief Unit tests for GhostReviewHudBar ensuring zero DOM footprint at 0 pending proposals.
 */

import { t } from '../i18n/i18n';
import { GhostReviewHudBar } from './GhostReviewHudBar';

// Minimal Obsidian DOM polyfills for jsdom
const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
if (!proto.setText) {
  proto.setText = function (this: HTMLElement, val: string) {
    this.textContent = val;
  };
}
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

describe('GhostReviewHudBar', () => {
  test('does not mount DOM when pendingCount is 0 and removes completely when returning to 0', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const onPrev = jest.fn();
    const onNext = jest.fn();
    const onToggleHidden = jest.fn();
    const onApproveAll = jest.fn().mockResolvedValue(undefined);
    const onRejectAll = jest.fn().mockResolvedValue(undefined);

    const hud = new GhostReviewHudBar(host, {
      onPrev,
      onNext,
      onToggleHidden,
      onApproveAll,
      onRejectAll
    });

    hud.update({ pendingCount: 0, offScreenCount: 0, hidden: false });
    expect(hud.isMounted()).toBe(false);
    expect(host.querySelector('.ofc-ghost-hud-bar')).toBeNull();

    hud.update({ pendingCount: 1, offScreenCount: 0, hidden: false });
    expect(hud.isMounted()).toBe(true);
    expect(host.querySelector('.ofc-ghost-hud-count')?.textContent).toBe(
      t('agent.ghosts.pendingCountSingle')
    );

    hud.update({ pendingCount: 3, offScreenCount: 1, hidden: false });
    expect(hud.isMounted()).toBe(true);
    expect(host.querySelector('.ofc-ghost-hud-bar')).not.toBeNull();
    expect(host.querySelector('.ofc-ghost-hud-count')?.textContent).toContain(
      t('agent.ghosts.pendingCount', { count: 3 })
    );

    const navButtons = host.querySelectorAll<HTMLButtonElement>('.ofc-ghost-hud-nav button');
    expect(navButtons).toHaveLength(3);
    navButtons[0]?.click();
    navButtons[1]?.click();
    navButtons[2]?.click();
    expect(onPrev).toHaveBeenCalledTimes(1);
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(onToggleHidden).toHaveBeenCalledTimes(1);

    hud.update({ pendingCount: 0, offScreenCount: 0, hidden: false });
    expect(hud.isMounted()).toBe(false);
    expect(host.querySelector('.ofc-ghost-hud-bar')).toBeNull();

    hud.destroy();
    host.remove();
  });
});
