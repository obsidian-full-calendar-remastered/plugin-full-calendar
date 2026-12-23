import type { Menu } from 'obsidian';
import { PluginState } from '../../core/PluginState';
import { DEFAULT_SETTINGS, FullCalendarSettings } from '../../types/settings';
import {
  clearTrackedMenu,
  digitIndexFromEvent,
  getTrackedMenu,
  MENU_HINTS_CLASS,
  MENU_INDEX_ATTR,
  trackMenu
} from './menuTracker';

function createFakeMenu(itemCount: number, disabledIndices: number[] = []) {
  let onHideCb: (() => void) | null = null;
  const dom = document.createElement('div');
  dom.className = 'menu';

  const items: HTMLElement[] = [];
  for (let i = 0; i < itemCount; i++) {
    const item = document.createElement('div');
    item.className = disabledIndices.includes(i) ? 'menu-item is-disabled' : 'menu-item';
    item.textContent = `Item ${i}`;
    dom.appendChild(item);
    items.push(item);
  }
  document.body.appendChild(dom);

  const menu = {
    dom,
    hide: jest.fn(() => {
      dom.remove();
      onHideCb?.();
    }),
    onHide: jest.fn((cb: () => void) => {
      onHideCb = cb;
    })
  } as unknown as Menu;

  return { menu, dom, items, triggerHide: () => onHideCb?.() };
}

describe('menuTracker', () => {
  let settings: FullCalendarSettings;

  beforeEach(() => {
    document.body.innerHTML = '';
    clearTrackedMenu();
    settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as FullCalendarSettings;
    PluginState.setSettings(settings);
  });

  afterEach(() => {
    clearTrackedMenu();
  });

  it('numbers the first 10 enabled items as 1-9 then 0 and toggles hints class', () => {
    const { menu, dom, items, triggerHide } = createFakeMenu(12, [2]);
    trackMenu(menu, 'workspace');

    const tracked = getTrackedMenu();
    expect(tracked).not.toBeNull();
    expect(tracked?.source).toBe('workspace');
    expect(tracked?.items).toHaveLength(10);
    expect(dom.classList.contains(MENU_HINTS_CLASS)).toBe(true);

    // Disabled item (index 2) is skipped
    expect(items[0].getAttribute(MENU_INDEX_ATTR)).toBe('1');
    expect(items[1].getAttribute(MENU_INDEX_ATTR)).toBe('2');
    expect(items[2].getAttribute(MENU_INDEX_ATTR)).toBeNull();
    expect(items[3].getAttribute(MENU_INDEX_ATTR)).toBe('3');
    expect(items[9].getAttribute(MENU_INDEX_ATTR)).toBe('9');
    expect(items[10].getAttribute(MENU_INDEX_ATTR)).toBe('0');
    expect(items[11].getAttribute(MENU_INDEX_ATTR)).toBeNull();

    triggerHide();
    expect(getTrackedMenu()).toBeNull();
  });

  it('omits hints class when showHints is false but still tracks items', () => {
    settings.keyboard.showHints = false;
    const { menu, dom } = createFakeMenu(3);
    trackMenu(menu, 'views');

    expect(dom.classList.contains(MENU_HINTS_CLASS)).toBe(false);
    expect(getTrackedMenu()?.items).toHaveLength(3);
  });

  it('clears tracked menu when its DOM element is detached', () => {
    const { menu, dom } = createFakeMenu(2);
    trackMenu(menu, 'timeline');
    expect(getTrackedMenu()).not.toBeNull();

    dom.remove();
    expect(getTrackedMenu()).toBeNull();
  });

  it('degrades gracefully for native menus without a DOM element', () => {
    const nativeMenu = {
      hide: jest.fn(),
      onHide: jest.fn()
    } as unknown as Menu;
    trackMenu(nativeMenu, 'navigate');
    expect(getTrackedMenu()?.el).toBeNull();
    expect(getTrackedMenu()?.items).toEqual([]);
  });

  it('maps unmodified digit keys and numpad keys to 0-based indices', () => {
    expect(digitIndexFromEvent(new KeyboardEvent('keydown', { key: '1', code: 'Digit1' }))).toBe(0);
    expect(digitIndexFromEvent(new KeyboardEvent('keydown', { key: '9', code: 'Digit9' }))).toBe(8);
    expect(digitIndexFromEvent(new KeyboardEvent('keydown', { key: '0', code: 'Digit0' }))).toBe(9);
    expect(digitIndexFromEvent(new KeyboardEvent('keydown', { key: '3', code: 'Numpad3' }))).toBe(
      2
    );
    expect(digitIndexFromEvent(new KeyboardEvent('keydown', { key: '2', code: 'KeyA' }))).toBe(1);
    expect(
      digitIndexFromEvent(new KeyboardEvent('keydown', { key: '1', code: 'Digit1', altKey: true }))
    ).toBeNull();
    expect(
      digitIndexFromEvent(
        new KeyboardEvent('keydown', { key: '1', code: 'Digit1', shiftKey: true })
      )
    ).toBeNull();
    // Non-US Shift-shifted number row (e.g. Czech '+' on Digit1) still selects item 1
    expect(
      digitIndexFromEvent(
        new KeyboardEvent('keydown', { key: '+', code: 'Digit1', shiftKey: true })
      )
    ).toBe(0);
    expect(
      digitIndexFromEvent(new KeyboardEvent('keydown', { key: 'a', code: 'KeyA' }))
    ).toBeNull();
  });

  it('isolates tracked menus by ownerDocument for popout windows', () => {
    const { menu } = createFakeMenu(2);
    trackMenu(menu, 'workspace');
    expect(getTrackedMenu(document)).not.toBeNull();

    const otherDoc = document.implementation.createHTMLDocument('Popout');
    expect(getTrackedMenu(otherDoc)).toBeNull();
  });

  it('skips non-interactive .is-label items when numbering menu shortcuts', () => {
    const { menu, items } = createFakeMenu(3);
    items[0].classList.add('is-label');
    trackMenu(menu, 'eventContext');

    const tracked = getTrackedMenu();
    expect(items[0].getAttribute(MENU_INDEX_ATTR)).toBeNull();
    expect(items[1].getAttribute(MENU_INDEX_ATTR)).toBe('1');
    expect(items[2].getAttribute(MENU_INDEX_ATTR)).toBe('2');
    expect(tracked?.items).toEqual([items[1], items[2]]);
  });
});
