import { App, Platform } from 'obsidian';
import { PluginState } from '../../core/PluginState';
import { DEFAULT_SETTINGS, FullCalendarSettings } from '../../types/settings';
import { KeyboardController } from './KeyboardController';
import type { KeyboardHost } from './actions';
import { updateKeyboardSettings } from './keyboardSettings';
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
    (Platform as { isMacOS: boolean }).isMacOS = false;
  });

  afterEach(() => {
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

  it('does not trigger Alt-peek when a modal is open', () => {
    settings.keyboard.showHints = false;
    const { host } = createFakeHost(rootEl, true);
    const mounted = mountController(host);

    const modal = document.createElement('div');
    modal.className = 'modal-container';
    document.body.appendChild(modal);

    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Alt', altKey: true, bubbles: true })
    );
    jest.advanceTimersByTime(400);
    expect(rootEl.classList.contains('ofc-kbd-peek')).toBe(false);

    modal.remove();
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Alt', altKey: true, bubbles: true })
    );
    jest.advanceTimersByTime(400);
    expect(rootEl.classList.contains('ofc-kbd-peek')).toBe(true);

    document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', bubbles: true }));
    expect(rootEl.classList.contains('ofc-kbd-peek')).toBe(false);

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
});
