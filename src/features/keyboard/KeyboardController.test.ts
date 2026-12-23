import { App, type Menu, Platform } from 'obsidian';
import { PluginState } from '../../core/PluginState';
import { DEFAULT_SETTINGS, FullCalendarSettings } from '../../types/settings';
import { KeyboardController } from './KeyboardController';
import type { KeyboardHost } from './actions';
import {
  areKeyboardHintsVisible,
  areKeyboardShortcutsActive,
  isDesktopKeyboardEnvironment,
  updateKeyboardSettings
} from './keyboardSettings';
import { clearTrackedMenu, getTrackedMenu, MENU_HINTS_CLASS, trackMenu } from './menuTracker';
import { renderKeyboardSettings } from './ui/renderKeyboardSettings';
import { migrateAndSanitizeSettings } from '../../ui/settings/utilsSettings';
import { ViewSettingsHandler } from '../../ui/calendar/ViewSettingsHandler';
import { setupCalendarNavigationGestures } from '../../ui/settings/sections/calendars/calendarInteractions';
import type { ViewContext } from '../../ui/calendar/ViewContext';
import type { ResolvedCalendarProps } from '../../ui/calendar/CalendarViewConfigResolver';
import type FullCalendarPlugin from '../../main';

function createFakeHost(rootEl: HTMLElement, active = true) {
  const today = jest.fn();
  const changeView = jest.fn();
  const stepZoom = jest.fn(() => true);
  const host: KeyboardHost = {
    app: {} as App,
    plugin: {} as FullCalendarPlugin,
    rootEl,
    isActive: () => active,
    getCalendar: () =>
      ({ today, changeView, prev: jest.fn(), next: jest.fn() }) as unknown as ReturnType<
        KeyboardHost['getCalendar']
      >,
    showWorkspaceSwitcher: jest.fn(),
    openAnalysis: jest.fn(),
    showDateNavigation: jest.fn(),
    triggerCoarseJump: jest.fn(() => true),
    stepZoom,
    isCockpitAvailable: () => true,
    setCockpitCollapsed: jest.fn(() => true),
    toggleCockpit: jest.fn(() => true),
    modifyEvent: jest.fn(async () => true)
  };
  return { host, today, changeView, stepZoom };
}

function mountController(host: KeyboardHost): {
  controller: KeyboardController;
  unmount: () => void;
} {
  const cleanups: Array<() => void> = [];
  const controller = new KeyboardController(host);
  controller.register = (cb: () => void) => {
    cleanups.push(cb);
  };
  controller.registerDomEvent = (
    el: EventTarget,
    type: string,
    cb: EventListenerOrEventListenerObject,
    opts?: AddEventListenerOptions | boolean
  ) => {
    el.addEventListener(type, cb, opts);
    cleanups.push(() => el.removeEventListener(type, cb, opts));
  };
  controller.onload();
  return {
    controller,
    unmount: () => {
      controller.onunload();
      while (cleanups.length > 0) {
        cleanups.pop()!();
      }
    }
  };
}

describe('KeyboardController', () => {
  let settings: FullCalendarSettings;
  let rootEl: HTMLElement;

  beforeEach(() => {
    jest.useFakeTimers();
    document.body.innerHTML = '';
    rootEl = document.createElement('div');
    rootEl.className = 'ofc-calendar-view-container';
    document.body.appendChild(rootEl);

    settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as FullCalendarSettings;
    PluginState.setSettings(settings);
    PluginState.setPersistData(jest.fn(async () => {}));
    (Platform as { isMobile: boolean }).isMobile = false;
    (Platform as { isPhone?: boolean }).isPhone = false;
    (Platform as { isTablet?: boolean }).isTablet = false;
    (Platform as { isMacOS: boolean }).isMacOS = false;
  });

  afterEach(() => {
    clearTrackedMenu();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('ignores keys when view is inactive, input focused, or modal open', () => {
    const { host, changeView } = createFakeHost(rootEl, false);
    const inactive = mountController(host);

    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'w', bubbles: true, cancelable: true })
    );
    expect(changeView).not.toHaveBeenCalled();
    inactive.unmount();

    const activeFake = createFakeHost(rootEl, true);
    const active = mountController(activeFake.host);

    const input = document.createElement('input');
    input.type = 'text';
    rootEl.appendChild(input);
    input.focus();
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'w', bubbles: true, cancelable: true })
    );
    expect(activeFake.changeView).not.toHaveBeenCalled();
    input.remove();

    const modal = document.createElement('div');
    modal.className = 'modal-container';
    document.body.appendChild(modal);
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'w', bubbles: true, cancelable: true })
    );
    expect(activeFake.changeView).not.toHaveBeenCalled();
    modal.remove();

    active.unmount();
  });

  it('dispatches handled keys, calls preventDefault, and filters non-repeatable repeats', () => {
    const { host, changeView, stepZoom } = createFakeHost(rootEl, true);
    const mounted = mountController(host);

    const evt = new KeyboardEvent('keydown', { key: 'w', bubbles: true, cancelable: true });
    document.dispatchEvent(evt);
    expect(evt.defaultPrevented).toBe(true);
    expect(changeView).toHaveBeenCalledWith('timeGridWeek');

    changeView.mockClear();
    const repeatEvt = new KeyboardEvent('keydown', {
      key: 'w',
      repeat: true,
      bubbles: true,
      cancelable: true
    });
    document.dispatchEvent(repeatEvt);
    expect(changeView).not.toHaveBeenCalled();

    const repeatZoom = new KeyboardEvent('keydown', {
      key: '-',
      repeat: true,
      bubbles: true,
      cancelable: true
    });
    document.dispatchEvent(repeatZoom);
    expect(stepZoom).toHaveBeenCalledWith(-1);

    mounted.unmount();
  });

  it('supports sequence buffers and timeout', () => {
    settings.keyboard.overrides = { 'view.day': ['z d'] };
    const { host, changeView } = createFakeHost(rootEl, true);
    const mounted = mountController(host);

    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', bubbles: true, cancelable: true })
    );
    expect(rootEl.querySelector('.ofc-kbd-pending')).not.toBeNull();
    expect(changeView).not.toHaveBeenCalled();

    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'd', bubbles: true, cancelable: true })
    );
    expect(changeView).toHaveBeenCalledWith('timeGridDay');
    expect(rootEl.querySelector('.ofc-kbd-pending')).toBeNull();

    changeView.mockClear();
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', bubbles: true, cancelable: true })
    );
    jest.advanceTimersByTime(1100);
    expect(rootEl.querySelector('.ofc-kbd-pending')).toBeNull();
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'd', bubbles: true, cancelable: true })
    );
    expect(rootEl.querySelector('.ofc-kbd-pending')).toBeNull();

    mounted.unmount();
  });

  it('paintHints is idempotent and updates cleanly on override change', async () => {
    const prevBtn = document.createElement('button');
    prevBtn.className = 'fc-prev-button';
    prevBtn.setAttribute('title', 'Previous week');
    rootEl.appendChild(prevBtn);

    const { host } = createFakeHost(rootEl, true);
    const mounted = mountController(host);

    mounted.controller.paintHints();
    mounted.controller.paintHints();
    expect(prevBtn.getAttribute('data-ofc-kbd')).toBe('←');
    expect(prevBtn.getAttribute('title')).toBe('Previous week (←)');

    // Simulate external tooltip rewrite by updateNavigationButtonTooltips
    prevBtn.setAttribute('title', 'Previous day');
    mounted.controller.paintHints();
    expect(prevBtn.getAttribute('title')).toBe('Previous day (←)');

    // Update override and ensure hint updates without accumulating suffix
    await updateKeyboardSettings(kbd => {
      kbd.overrides['nav.prev'] = ['p'];
    });
    expect(prevBtn.getAttribute('data-ofc-kbd')).toBe('P');
    expect(prevBtn.getAttribute('aria-keyshortcuts')).toBe('p');
    expect(prevBtn.getAttribute('title')).toBe('Previous day (P)');

    // Element with no base title/aria-label/text must not double-append on repeated paint
    const bareBtn = document.createElement('button');
    bareBtn.className = 'fc-next-button';
    rootEl.appendChild(bareBtn);
    mounted.controller.paintHints();
    mounted.controller.paintHints();
    expect(bareBtn.getAttribute('title')).toBe('→');

    mounted.unmount();
  });

  it('shows Alt-peek immediately while held, keeps it on repeat and Alt combos, and skips modals/showHints', () => {
    settings.keyboard.showHints = false;
    const { host } = createFakeHost(rootEl, true);
    const mounted = mountController(host);

    const modal = document.createElement('div');
    modal.className = 'modal-container';
    document.body.appendChild(modal);

    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Alt', altKey: true, bubbles: true })
    );
    expect(rootEl.classList.contains('ofc-kbd-peek')).toBe(false);

    modal.remove();
    // Instant peek on first Alt keydown (no timer advance needed)
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Alt', altKey: true, bubbles: true })
    );
    expect(rootEl.classList.contains('ofc-kbd-peek')).toBe(true);

    // Repeat Alt keydowns while holding keep peek visible
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Alt', altKey: true, repeat: true, bubbles: true })
    );
    expect(rootEl.classList.contains('ofc-kbd-peek')).toBe(true);

    // Alt combinations keep peek visible while Alt is held
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: '1', code: 'Digit1', altKey: true, bubbles: true })
    );
    expect(rootEl.classList.contains('ofc-kbd-peek')).toBe(true);

    // Releasing Alt removes peek
    document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', bubbles: true }));
    expect(rootEl.classList.contains('ofc-kbd-peek')).toBe(false);

    // When showHints is true, Alt never adds peek class
    settings.keyboard.showHints = true;
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Alt', altKey: true, bubbles: true })
    );
    expect(rootEl.classList.contains('ofc-kbd-peek')).toBe(false);

    mounted.unmount();
  });

  it('toggles, switches, and selects numbered items inside tracked dropdown menus', () => {
    const createMenu = () => {
      let onHideCb: (() => void) | null = null;
      const dom = document.createElement('div');
      dom.className = 'menu';
      const itemClicks = [jest.fn(), jest.fn(), jest.fn()];
      itemClicks.forEach((fn, i) => {
        const el = document.createElement('div');
        el.className = 'menu-item';
        el.textContent = `Option ${i + 1}`;
        el.addEventListener('click', fn);
        dom.appendChild(el);
      });
      document.body.appendChild(dom);
      const hide = jest.fn(() => {
        dom.remove();
        onHideCb?.();
      });
      const menu = {
        dom,
        hide,
        onHide: jest.fn((cb: () => void) => {
          onHideCb = cb;
        })
      } as unknown as Menu;
      return { menu, hide, itemClicks };
    };

    const { host } = createFakeHost(rootEl, true);
    const showWorkspaceSwitcherSpy = jest.spyOn(host, 'showWorkspaceSwitcher');
    const mounted = mountController(host);

    // 1. Same shortcut (Shift+W) closes workspace menu without reopening it
    const first = createMenu();
    trackMenu(first.menu, 'workspace');
    const toggleEvt = new KeyboardEvent('keydown', {
      key: 'W',
      code: 'KeyW',
      shiftKey: true,
      bubbles: true,
      cancelable: true
    });
    window.dispatchEvent(toggleEvt);
    expect(toggleEvt.defaultPrevented).toBe(true);
    expect(first.hide).toHaveBeenCalledTimes(1);
    expect(showWorkspaceSwitcherSpy).not.toHaveBeenCalled();

    // 2. Digit '2' clicks the second item
    const second = createMenu();
    trackMenu(second.menu, 'workspace');
    const digitEvt = new KeyboardEvent('keydown', {
      key: '2',
      code: 'Digit2',
      bubbles: true,
      cancelable: true
    });
    window.dispatchEvent(digitEvt);
    expect(digitEvt.defaultPrevented).toBe(true);
    expect(second.itemClicks[1]).toHaveBeenCalledTimes(1);
    second.menu.hide();

    // 3. Another shortcut ('v') closes workspace menu and clicks Views button
    const viewsBtn = document.createElement('button');
    viewsBtn.className = 'fc-views-button';
    Object.defineProperty(viewsBtn, 'offsetParent', { value: rootEl });
    const viewsClick = jest.fn();
    viewsBtn.addEventListener('click', viewsClick);
    rootEl.appendChild(viewsBtn);

    const third = createMenu();
    trackMenu(third.menu, 'workspace');
    const switchEvt = new KeyboardEvent('keydown', {
      key: 'v',
      code: 'KeyV',
      bubbles: true,
      cancelable: true
    });
    window.dispatchEvent(switchEvt);
    expect(switchEvt.defaultPrevented).toBe(true);
    expect(third.hide).toHaveBeenCalledTimes(1);
    expect(viewsClick).toHaveBeenCalledTimes(1);

    // 4. Escape passes through untouched
    const fourth = createMenu();
    trackMenu(fourth.menu, 'workspace');
    const escEvt = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true
    });
    window.dispatchEvent(escEvt);
    expect(escEvt.defaultPrevented).toBe(false);
    expect(fourth.hide).not.toHaveBeenCalled();
    fourth.menu.hide();

    mounted.unmount();
  });

  it('cycles focused events with arrows / Shift+J/K, toggles task checkbox with x, and blurs on Esc', () => {
    const ev1 = document.createElement('div');
    ev1.className = 'fc-event';
    ev1.tabIndex = 0;
    Object.defineProperty(ev1, 'offsetParent', { value: rootEl });
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    const checkClick = jest.fn();
    checkbox.addEventListener('click', checkClick);
    ev1.appendChild(checkbox);

    const ev2 = document.createElement('div');
    ev2.className = 'fc-event';
    ev2.tabIndex = 0;
    Object.defineProperty(ev2, 'offsetParent', { value: rootEl });

    rootEl.appendChild(ev1);
    rootEl.appendChild(ev2);

    const { host } = createFakeHost(rootEl, true);
    const mounted = mountController(host);
    mounted.controller.registerEventEl({ id: 'e1' } as never, ev1);
    mounted.controller.registerEventEl({ id: 'e2' } as never, ev2);

    // ArrowDown when no event is focused must pass through (not intercepted)
    const downUnfocused = new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      bubbles: true,
      cancelable: true
    });
    document.dispatchEvent(downUnfocused);
    expect(downUnfocused.defaultPrevented).toBe(false);

    // Shift+J focuses first event even when unfocused
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'J', shiftKey: true, bubbles: true, cancelable: true })
    );
    expect(document.activeElement).toBe(ev1);

    // ArrowDown cycles to next event when already focused
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
    );
    expect(document.activeElement).toBe(ev2);

    // ArrowUp cycles back to ev1
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })
    );
    expect(document.activeElement).toBe(ev1);

    // 'x' clicks task checkbox on focused event
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true })
    );
    expect(checkClick).toHaveBeenCalledTimes(1);

    // Esc blurs focused event
    const escBlur = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true
    });
    document.dispatchEvent(escBlur);
    expect(escBlur.defaultPrevented).toBe(true);
    expect(document.activeElement).not.toBe(ev1);

    mounted.unmount();
  });

  it('step-backward Escape blurs focused textarea (Agent chat) and passes through when nothing focused or modal open', () => {
    const textarea = document.createElement('textarea');
    rootEl.appendChild(textarea);
    textarea.focus();

    const { host } = createFakeHost(rootEl, true);
    const mounted = mountController(host);

    // 1. Escape inside textarea blurs it and stops propagation
    const escInput = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true
    });
    textarea.dispatchEvent(escInput);
    expect(escInput.defaultPrevented).toBe(true);
    expect(document.activeElement).not.toBe(textarea);

    // 2. Escape when nothing inside rootEl is focused passes through (compact cockpit dismiss)
    const escFree = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true
    });
    document.dispatchEvent(escFree);
    expect(escFree.defaultPrevented).toBe(false);

    // 3. Escape when an overlay modal is open passes through to the modal
    textarea.focus();
    const modal = document.createElement('div');
    modal.className = 'modal-container';
    document.body.appendChild(modal);
    const escModal = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true
    });
    textarea.dispatchEvent(escModal);
    expect(escModal.defaultPrevented).toBe(false);
    modal.remove();

    mounted.unmount();
  });
});

describe('keyboard settings persistence & ViewSettingsHandler fingerprint', () => {
  it('preserves keyboard settings through migrateAndSanitizeSettings', () => {
    const raw: Record<string, unknown> = {
      ...(JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as FullCalendarSettings),
      keyboard: {
        enabled: true,
        showHints: false,
        overrides: { 'nav.today': ['h'] }
      }
    };
    const { settings } = migrateAndSanitizeSettings(raw);
    expect(settings.keyboard.showHints).toBe(false);
    expect(settings.keyboard.overrides).toEqual({ 'nav.today': ['h'] });
  });

  it('excludes keyboard from ViewSettingsHandler settings fingerprint', () => {
    const handler = new ViewSettingsHandler(
      { app: { workspace: { on: jest.fn(), offref: jest.fn() } } } as unknown as ViewContext,
      () => null
    );
    const base = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as FullCalendarSettings;
    const modified = {
      ...base,
      keyboard: { enabled: false, showHints: false, overrides: { 'nav.today': ['x'] } }
    };
    const renderConfig = { initialView: { desktop: 'timeGridWeek' } } as ResolvedCalendarProps;
    handler.recordMountedState(base, renderConfig);

    // Trigger computeSettingsFingerprint indirectly by checking private method via cast
    const fp1 = (
      handler as unknown as { computeSettingsFingerprint(s: FullCalendarSettings): string }
    ).computeSettingsFingerprint(base);
    const fp2 = (
      handler as unknown as { computeSettingsFingerprint(s: FullCalendarSettings): string }
    ).computeSettingsFingerprint(modified);
    expect(fp1).toBe(fp2);
  });

  it('skips legacy arrow-key handler when shouldSkipKeyboardNavigation returns true', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const next = jest.fn();
    const prev = jest.fn();
    const { teardown } = setupCalendarNavigationGestures({
      containerEl: container,
      getCalendar: () => ({ next, prev }) as unknown as ReturnType<KeyboardHost['getCalendar']>,
      interactionDocument: document,
      shouldSkipKeyboardNavigation: () => true
    });

    const evt = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true
    });
    container.dispatchEvent(evt);
    expect(next).not.toHaveBeenCalled();
    expect(prev).not.toHaveBeenCalled();
    expect(evt.defaultPrevented).toBe(false);

    teardown();
    container.remove();
  });

  it('disables keyboard shortcuts, hints, menu numbering, and settings on tablet, mobile, and sub-1024px viewports', () => {
    const restorePlatform = () => {
      (Platform as { isMobile: boolean }).isMobile = false;
      (Platform as { isPhone?: boolean }).isPhone = false;
      (Platform as { isTablet?: boolean }).isTablet = false;
    };

    try {
      const desktopWin = { innerWidth: 1280 } as Window;
      const tabletWin = { innerWidth: 800 } as Window;

      expect(isDesktopKeyboardEnvironment(desktopWin)).toBe(true);
      expect(areKeyboardShortcutsActive(undefined, desktopWin)).toBe(true);
      expect(areKeyboardHintsVisible(undefined, desktopWin)).toBe(true);

      // Sub-1024px viewport disables everything
      expect(isDesktopKeyboardEnvironment(tabletWin)).toBe(false);
      expect(areKeyboardShortcutsActive(undefined, tabletWin)).toBe(false);
      expect(areKeyboardHintsVisible(undefined, tabletWin)).toBe(false);

      // Platform.isTablet = true disables everything even on wide viewport
      (Platform as { isTablet?: boolean }).isTablet = true;
      expect(isDesktopKeyboardEnvironment(desktopWin)).toBe(false);

      // renderKeyboardSettings renders nothing on tablet/mobile
      const settingsContainer = document.createElement('div');
      renderKeyboardSettings(settingsContainer, {} as App);
      expect(settingsContainer.childNodes.length).toBe(0);

      // menuTracker skips numbering and hints class on tablet/mobile
      const menuDom = document.createElement('div');
      menuDom.className = 'menu';
      const item = document.createElement('div');
      item.className = 'menu-item';
      menuDom.appendChild(item);
      document.body.appendChild(menuDom);
      const fakeMenu = {
        dom: menuDom,
        hide: jest.fn(),
        onHide: jest.fn()
      } as unknown as Menu;
      trackMenu(fakeMenu, 'workspace');
      expect(menuDom.classList.contains(MENU_HINTS_CLASS)).toBe(false);
      expect(getTrackedMenu()?.items).toEqual([]);
      clearTrackedMenu();

      // KeyboardController paints no hints and ignores keys on tablet
      const rootEl = document.createElement('div');
      rootEl.className = 'ofc-calendar-view-container';
      const prevBtn = document.createElement('button');
      prevBtn.className = 'fc-prev-button';
      rootEl.appendChild(prevBtn);
      document.body.appendChild(rootEl);
      const { host, changeView } = createFakeHost(rootEl, true);
      const mounted = mountController(host);
      mounted.controller.paintHints();
      expect(rootEl.classList.contains('ofc-kbd-hints-on')).toBe(false);
      expect(prevBtn.getAttribute('data-ofc-kbd')).toBeNull();
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'w', bubbles: true, cancelable: true })
      );
      expect(changeView).not.toHaveBeenCalled();
      mounted.unmount();
    } finally {
      restorePlatform();
    }
  });

  it('keeps open menus open for requiresFocusedEvent keys and Space', () => {
    const rootEl = document.createElement('div');
    rootEl.className = 'ofc-calendar-view-container';
    document.body.appendChild(rootEl);

    const menuDom = document.createElement('div');
    menuDom.className = 'menu';
    const item = document.createElement('div');
    item.className = 'menu-item';
    menuDom.appendChild(item);
    document.body.appendChild(menuDom);
    const hide = jest.fn(() => menuDom.remove());
    const menu = {
      dom: menuDom,
      hide,
      onHide: jest.fn()
    } as unknown as Menu;
    trackMenu(menu, 'views');

    const { host } = createFakeHost(rootEl, true);
    const mounted = mountController(host);

    for (const key of ['e', 'o', 'x', ' ']) {
      const evt = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      window.dispatchEvent(evt);
      expect(evt.defaultPrevented).toBe(false);
    }
    expect(hide).not.toHaveBeenCalled();

    clearTrackedMenu();
    mounted.unmount();
  });

  it('deduplicates multi-day event segments during Shift+J / ArrowDown focus cycling', () => {
    document.body.innerHTML = '';
    const rootEl = document.createElement('div');
    rootEl.className = 'ofc-calendar-view-container';
    document.body.appendChild(rootEl);

    const makeSeg = (id: string) => {
      const el = document.createElement('div');
      el.className = 'fc-event';
      el.tabIndex = 0;
      el.setAttribute('data-event-id', id);
      Object.defineProperty(el, 'offsetParent', { value: rootEl });
      rootEl.appendChild(el);
      return el;
    };
    const multi1 = makeSeg('multi');
    const multi2 = makeSeg('multi');
    const single = makeSeg('single');

    const { host } = createFakeHost(rootEl, true);
    const mounted = mountController(host);
    mounted.controller.registerEventEl({ id: 'multi' } as never, multi1);
    mounted.controller.registerEventEl({ id: 'multi' } as never, multi2);
    mounted.controller.registerEventEl({ id: 'single' } as never, single);

    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'J', shiftKey: true, bubbles: true, cancelable: true })
    );
    expect(document.activeElement).toBe(multi1);

    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
    );
    expect(document.activeElement).toBe(single);

    mounted.unmount();
  });

  it('cancels Alt-peek on AltGraph keyup and ignores composing Escape', () => {
    document.body.innerHTML = '';
    const localSettings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as FullCalendarSettings;
    localSettings.keyboard.showHints = false;
    PluginState.setSettings(localSettings);

    const rootEl = document.createElement('div');
    rootEl.className = 'ofc-calendar-view-container';
    const textarea = document.createElement('textarea');
    rootEl.appendChild(textarea);
    document.body.appendChild(rootEl);

    const { host } = createFakeHost(rootEl, true);
    const mounted = mountController(host);

    // Start peek with lone Alt, cancel with AltGraph keyup
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Alt', altKey: true, bubbles: true, cancelable: true })
    );
    expect(rootEl.classList.contains('ofc-kbd-peek')).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keyup', { key: 'AltGraph', bubbles: true }));
    expect(rootEl.classList.contains('ofc-kbd-peek')).toBe(false);

    // Composing Escape inside textarea must not blur it
    textarea.focus();
    const composingEsc = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true
    });
    Object.defineProperty(composingEsc, 'isComposing', { value: true });
    textarea.dispatchEvent(composingEsc);
    expect(composingEsc.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(textarea);

    mounted.unmount();
  });
});
