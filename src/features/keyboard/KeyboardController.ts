/**
 * @file KeyboardController.ts
 * @brief View-scoped keyboard dispatcher, sequence buffer, Alt-peek, and idempotent hint painter.
 *
 * @license See LICENSE.md
 */

import type { EventApi } from '@fullcalendar/core';
import { Component, Platform } from 'obsidian';
import {
  getKeyActionById,
  KEY_ACTIONS,
  KeyAction,
  KeyActionContext,
  FocusedEventInfo,
  KeyboardHost
} from './actions';
import { isEditableOrOverlayActive, shouldIgnoreKeyEvent } from './guard';
import {
  formatBinding,
  matchesChord,
  parseBinding,
  ParsedBinding,
  resolveBindings,
  toAriaKeyShortcuts
} from './keymap';
import {
  getKeyboardSettings,
  KeyboardSettingsListener,
  registerKeyboardController,
  unregisterKeyboardController
} from './keyboardSettings';
import './keyboard.css';

const SEQUENCE_TIMEOUT_MS = 1000;
const ALT_PEEK_DELAY_MS = 300;
const KBD_ATTR = 'data-ofc-kbd';
const KBD_SUFFIX_ATTR = 'data-ofc-kbd-suffix';
const ARIA_SHORTCUTS_ATTR = 'aria-keyshortcuts';
const HINTS_ON_CLASS = 'ofc-kbd-hints-on';
const PEEK_CLASS = 'ofc-kbd-peek';

interface CompiledBinding {
  action: KeyAction;
  raw: string;
  chords: ParsedBinding;
}

export class KeyboardController extends Component implements KeyboardSettingsListener {
  private readonly host: KeyboardHost;
  private readonly eventElMap = new WeakMap<HTMLElement, EventApi>();
  private readonly paintedElements = new Set<Element>();

  private isMac: boolean;
  private compiledBindings: CompiledBinding[] = [];
  private resolvedMap: Record<string, string[]> = {};

  private pendingFirstChord: string | null = null;
  private pendingTimer: number | null = null;
  private pendingChipEl: HTMLElement | null = null;

  private altPeekTimer: number | null = null;
  private isPeeking = false;

  private observer: MutationObserver | null = null;
  private paintRaf: number | null = null;
  private isPaintingHints = false;

  constructor(host: KeyboardHost) {
    super();
    this.host = host;
    this.isMac = Boolean(Platform.isMacOS);
    this.rebuildBindings();
  }

  public override onload(): void {
    const doc = this.host.rootEl.ownerDocument;
    const win = doc.defaultView ?? window;

    this.registerDomEvent(doc, 'keydown', this.handleKeyDown);
    this.registerDomEvent(doc, 'keyup', this.handleKeyUp);
    this.registerDomEvent(win, 'blur', this.cancelAltPeek);

    registerKeyboardController(this);

    if (typeof MutationObserver !== 'undefined') {
      this.observer = new MutationObserver(records => {
        if (this.isPaintingHints) return;
        const shouldRepaint = records.some(r => {
          if (r.type === 'attributes') {
            return r.target instanceof Element && this.paintedElements.has(r.target);
          }
          return true;
        });
        if (shouldRepaint) {
          this.schedulePaintHints();
        }
      });
      this.observer.observe(this.host.rootEl, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['title']
      });
      this.register(() => {
        this.observer?.disconnect();
        this.observer = null;
      });
    }

    this.schedulePaintHints();
  }

  public override onunload(): void {
    unregisterKeyboardController(this);
    this.clearSequence();
    this.cancelAltPeek();
    if (this.paintRaf !== null) {
      const win = this.host.rootEl.ownerDocument.defaultView ?? window;
      win.cancelAnimationFrame(this.paintRaf);
      this.paintRaf = null;
    }
    this.clearPaintedHints();
  }

  public onKeyboardSettingsChanged(): void {
    this.rebuildBindings();
    this.paintHints();
  }

  public registerEventEl(api: EventApi, el: HTMLElement): void {
    this.eventElMap.set(el, api);
  }

  public runAction(id: string): boolean {
    const action = getKeyActionById(id);
    if (!action) return false;
    try {
      const result = action.run(this.createActionContext());
      return result !== false;
    } catch (err) {
      console.error(`Full Calendar: Keyboard action "${id}" failed`, err);
      return false;
    }
  }

  public paintHints(): void {
    const root = this.host.rootEl;
    if (!root || this.isPaintingHints) return;
    this.isPaintingHints = true;
    try {
      const settings = getKeyboardSettings();
      const showHints = settings.enabled && settings.showHints && !Platform.isMobile;
      root.classList.toggle(HINTS_ON_CLASS, showHints);

      const nextElements = new Set<Element>();

      if (settings.enabled) {
        for (const action of KEY_ACTIONS) {
          if (!action.hintTarget) continue;
          const bindings = this.resolvedMap[action.id];
          if (!bindings || bindings.length === 0) continue;

          const target =
            typeof action.hintTarget === 'function'
              ? action.hintTarget(root)
              : root.querySelector(action.hintTarget);
          if (!target) continue;

          nextElements.add(target);
          const formatted = formatBinding(bindings[0], this.isMac);
          const ariaValue = toAriaKeyShortcuts(bindings, this.isMac);

          if (target.getAttribute(KBD_ATTR) !== formatted) {
            target.setAttribute(KBD_ATTR, formatted);
          }
          if (ariaValue) {
            if (target.getAttribute(ARIA_SHORTCUTS_ATTR) !== ariaValue) {
              target.setAttribute(ARIA_SHORTCUTS_ATTR, ariaValue);
            }
          } else if (target.hasAttribute(ARIA_SHORTCUTS_ATTR)) {
            target.removeAttribute(ARIA_SHORTCUTS_ATTR);
          }

          this.applyTitleHint(target, formatted);
        }
      }

      // Clean up stale hints on elements that are no longer bound or targeted.
      for (const prevEl of this.paintedElements) {
        if (!nextElements.has(prevEl)) {
          this.stripHintFromElement(prevEl);
        }
      }
      this.paintedElements.clear();
      for (const el of nextElements) {
        this.paintedElements.add(el);
      }
    } finally {
      this.isPaintingHints = false;
    }
  }

  private schedulePaintHints(): void {
    if (this.paintRaf !== null) return;
    const win = this.host.rootEl.ownerDocument.defaultView ?? window;
    this.paintRaf = win.requestAnimationFrame(() => {
      this.paintRaf = null;
      this.paintHints();
    });
  }

  private applyTitleHint(el: Element, formattedKey: string): void {
    const parenSuffix = ` (${formattedKey})`;
    const currentTitle = el.getAttribute('title') ?? '';
    const prevSuffix = el.getAttribute(KBD_SUFFIX_ATTR) ?? '';

    if (currentTitle === formattedKey) {
      if (prevSuffix !== formattedKey) {
        el.setAttribute(KBD_SUFFIX_ATTR, formattedKey);
      }
      return;
    }

    let baseTitle = currentTitle;
    if (baseTitle.endsWith(parenSuffix)) {
      if (prevSuffix !== parenSuffix) {
        el.setAttribute(KBD_SUFFIX_ATTR, parenSuffix);
      }
      return;
    }

    if (prevSuffix && baseTitle.endsWith(prevSuffix)) {
      baseTitle = baseTitle.slice(0, -prevSuffix.length);
    } else if (!baseTitle) {
      baseTitle = el.getAttribute('aria-label') || el.textContent?.trim() || '';
    }

    const nextSuffix = baseTitle ? parenSuffix : formattedKey;
    const nextTitle = baseTitle ? `${baseTitle}${parenSuffix}` : formattedKey;
    if (currentTitle !== nextTitle) {
      el.setAttribute('title', nextTitle);
    }
    if (prevSuffix !== nextSuffix) {
      el.setAttribute(KBD_SUFFIX_ATTR, nextSuffix);
    }
  }

  private stripHintFromElement(el: Element): void {
    el.removeAttribute(KBD_ATTR);
    el.removeAttribute(ARIA_SHORTCUTS_ATTR);
    const prevSuffix = el.getAttribute(KBD_SUFFIX_ATTR);
    if (prevSuffix) {
      const title = el.getAttribute('title') ?? '';
      if (title.endsWith(prevSuffix)) {
        el.setAttribute('title', title.slice(0, -prevSuffix.length));
      }
      el.removeAttribute(KBD_SUFFIX_ATTR);
    }
  }

  private clearPaintedHints(): void {
    for (const el of this.paintedElements) {
      this.stripHintFromElement(el);
    }
    this.paintedElements.clear();
  }

  private rebuildBindings(): void {
    const settings = getKeyboardSettings();
    this.resolvedMap = resolveBindings(KEY_ACTIONS, settings.overrides);
    const compiled: CompiledBinding[] = [];
    for (const action of KEY_ACTIONS) {
      const list = this.resolvedMap[action.id] ?? [];
      for (const raw of list) {
        const chords = parseBinding(raw);
        if (chords) {
          compiled.push({ action, raw, chords });
        }
      }
    }
    this.compiledBindings = compiled;
  }

  private readonly handleKeyDown = (evt: KeyboardEvent): void => {
    const settings = getKeyboardSettings();
    if (!settings.enabled || !this.host.isActive()) {
      this.cancelAltPeek();
      this.clearSequence();
      return;
    }

    const doc = this.host.rootEl.ownerDocument;

    // Alt-peek: lone Alt held for 300ms temporarily reveals key hints (never over inputs/overlays).
    if (evt.key === 'Alt' && !evt.ctrlKey && !evt.metaKey && !evt.shiftKey && !evt.repeat) {
      if (isEditableOrOverlayActive(evt, doc)) {
        this.cancelAltPeek();
        return;
      }
      if (!Platform.isMobile && !settings.showHints && !this.altPeekTimer && !this.isPeeking) {
        const win = doc.defaultView ?? window;
        this.altPeekTimer = win.setTimeout(() => {
          this.altPeekTimer = null;
          this.isPeeking = true;
          this.host.rootEl.classList.add(PEEK_CLASS);
        }, ALT_PEEK_DELAY_MS);
      }
      return;
    }

    // Any non-Alt key cancels peek.
    this.cancelAltPeek();

    if (shouldIgnoreKeyEvent(evt, doc)) {
      return;
    }

    if (evt.key === 'Escape' && this.pendingFirstChord !== null) {
      this.clearSequence();
      evt.preventDefault();
      evt.stopPropagation();
      return;
    }

    // If a sequence prefix is active, try matching the second chord first.
    if (this.pendingFirstChord !== null) {
      const pending = this.pendingFirstChord;
      const secondMatches = this.compiledBindings.filter(
        b =>
          b.chords.length === 2 &&
          this.matchesStoredFirstChord(b, pending) &&
          matchesChord(evt, b.chords[1], this.isMac)
      );
      this.clearSequence();
      if (secondMatches.length > 0) {
        this.executeMatches(evt, secondMatches);
        return;
      }
      // Fall through so pressing an unrelated key still works normally.
    }

    // Check if this event starts a 2-chord sequence.
    const sequenceStarters = this.compiledBindings.filter(
      b => b.chords.length === 2 && matchesChord(evt, b.chords[0], this.isMac)
    );
    if (sequenceStarters.length > 0) {
      const prefixLabel = sequenceStarters[0].raw.split(/\s+/)[0];
      this.startSequence(prefixLabel);
      evt.preventDefault();
      evt.stopPropagation();
      return;
    }

    // Match single-chord bindings.
    const singleMatches = this.compiledBindings.filter(
      b => b.chords.length === 1 && matchesChord(evt, b.chords[0], this.isMac)
    );
    if (singleMatches.length === 0) {
      return;
    }

    this.executeMatches(evt, singleMatches);
  };

  private readonly handleKeyUp = (evt: KeyboardEvent): void => {
    if (evt.key === 'Alt') {
      this.cancelAltPeek();
    }
  };

  private readonly cancelAltPeek = (): void => {
    if (this.altPeekTimer !== null) {
      const win = this.host.rootEl.ownerDocument.defaultView ?? window;
      win.clearTimeout(this.altPeekTimer);
      this.altPeekTimer = null;
    }
    if (this.isPeeking) {
      this.isPeeking = false;
      this.host.rootEl.classList.remove(PEEK_CLASS);
    }
  };

  private matchesStoredFirstChord(binding: CompiledBinding, storedFirst: string): boolean {
    return binding.raw.split(/\s+/)[0] === storedFirst;
  }

  private startSequence(prefix: string): void {
    this.clearSequence();
    this.pendingFirstChord = prefix;
    const win = this.host.rootEl.ownerDocument.defaultView ?? window;
    this.pendingTimer = win.setTimeout(() => {
      this.clearSequence();
    }, SEQUENCE_TIMEOUT_MS);

    const chip = this.host.rootEl.ownerDocument.createElement('div');
    chip.className = 'ofc-kbd-pending';
    chip.setAttribute('role', 'status');
    chip.setAttribute('aria-live', 'polite');
    chip.textContent = `${formatBinding(prefix, this.isMac)}…`;
    this.host.rootEl.appendChild(chip);
    this.pendingChipEl = chip;
  }

  private clearSequence(): void {
    this.pendingFirstChord = null;
    if (this.pendingTimer !== null) {
      const win = this.host.rootEl.ownerDocument.defaultView ?? window;
      win.clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    if (this.pendingChipEl) {
      this.pendingChipEl.remove();
      this.pendingChipEl = null;
    }
  }

  private executeMatches(evt: KeyboardEvent, matches: CompiledBinding[]): void {
    const ctx = this.createActionContext();
    for (const match of matches) {
      if (evt.repeat && !match.action.repeatable) {
        return;
      }
      try {
        const result = match.action.run(ctx);
        if (result !== false) {
          evt.preventDefault();
          evt.stopPropagation();
          return;
        }
      } catch (err) {
        console.error(`Full Calendar: Keyboard action "${match.action.id}" failed`, err);
        return;
      }
    }
  }

  private createActionContext(): KeyActionContext {
    return {
      host: this.host,
      clickButton: selector => this.clickButton(selector),
      focusedEvent: () => this.getFocusedEvent()
    };
  }

  private clickButton(selector: string): boolean {
    const matches = Array.from(this.host.rootEl.querySelectorAll<HTMLButtonElement>(selector));
    const btn = matches.find(el => el.offsetParent !== null && !el.disabled);
    if (!btn) return false;
    const rect = btn.getBoundingClientRect();
    const win = this.host.rootEl.ownerDocument.defaultView ?? window;
    const ev = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      clientX: rect.left,
      clientY: rect.bottom,
      view: win
    });
    btn.dispatchEvent(ev);
    return true;
  }

  private getFocusedEvent(): FocusedEventInfo | null {
    const active = this.host.rootEl.ownerDocument.activeElement;
    if (!active) return null;
    const eventEl = active.closest<HTMLElement>('.fc-event');
    if (!eventEl || !this.host.rootEl.contains(eventEl)) return null;
    const api = this.eventElMap.get(eventEl);
    if (!api) return null;
    return { api, el: eventEl };
  }
}
