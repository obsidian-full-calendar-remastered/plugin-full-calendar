import { App, ButtonComponent, Modal, Setting } from 'obsidian';
import {
  areKeyboardHintsVisible,
  areKeyboardShortcutsActive
} from '../../features/keyboard/keyboardSettings';
import { digitIndexFromEvent } from '../../features/keyboard/menuTracker';

export interface ChoiceModalOption {
  name: string;
  desc: string;
  buttonText: string;
  onSelect: () => void;
}

export class ChoiceModal extends Modal {
  private keydownHandler: ((evt: KeyboardEvent) => void) | null = null;

  constructor(
    app: App,
    private readonly config: {
      title: string;
      description: string;
      cancelText: string;
      options: ChoiceModalOption[];
    }
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl?.addClass('full-calendar-confirm-modal');
    const ownerWin = this.contentEl.ownerDocument?.defaultView ?? null;
    const kbdActive = areKeyboardShortcutsActive(undefined, ownerWin);
    const showHints = areKeyboardHintsVisible(undefined, ownerWin);
    if (showHints) {
      this.modalEl?.addClass('ofc-kbd-hints-on');
    }

    const { contentEl } = this;
    contentEl.createEl('h2', { text: this.config.title });
    contentEl.createEl('p', { text: this.config.description });

    const optionBtns: HTMLButtonElement[] = [];
    this.config.options.forEach((opt, index) => {
      new Setting(contentEl)
        .setName(opt.name)
        .setDesc(opt.desc)
        .addButton((btn: ButtonComponent) => {
          btn
            .setButtonText(opt.buttonText)
            .setCta()
            .onClick(() => {
              this.close();
              opt.onSelect();
            });
          if (kbdActive && index < 10) {
            btn.buttonEl.setAttribute('data-ofc-kbd', String((index + 1) % 10));
          }
          optionBtns.push(btn.buttonEl);
        });
    });

    let cancelBtn: HTMLButtonElement | null = null;
    new Setting(contentEl).addButton((btn: ButtonComponent) => {
      btn.setButtonText(this.config.cancelText).onClick(() => this.close());
      cancelBtn = btn.buttonEl;
    });

    if (optionBtns[0]) {
      const rafWin = ownerWin ?? (typeof window !== 'undefined' ? window : null);
      if (rafWin && typeof rafWin.requestAnimationFrame === 'function') {
        rafWin.requestAnimationFrame(() => optionBtns[0].focus());
      } else {
        optionBtns[0].focus();
      }
    }

    if (kbdActive) {
      const focusOrder: HTMLButtonElement[] = cancelBtn ? [...optionBtns, cancelBtn] : optionBtns;
      this.keydownHandler = (evt: KeyboardEvent) => {
        const digitIdx = digitIndexFromEvent(evt);
        if (digitIdx !== null && digitIdx < optionBtns.length) {
          evt.preventDefault();
          evt.stopPropagation();
          optionBtns[digitIdx].click();
          return;
        }
        if (evt.ctrlKey || evt.metaKey || evt.altKey) return;
        const lower = evt.key.length === 1 ? evt.key.toLowerCase() : evt.key;
        if (lower === 'ArrowDown' || lower === 'j' || lower === 'ArrowUp' || lower === 'k') {
          if (focusOrder.length === 0) return;
          evt.preventDefault();
          evt.stopPropagation();
          const active = contentEl.ownerDocument.activeElement as HTMLButtonElement | null;
          const currentIdx = active ? focusOrder.indexOf(active) : -1;
          const delta = lower === 'ArrowDown' || lower === 'j' ? 1 : -1;
          const nextIdx =
            currentIdx === -1
              ? delta > 0
                ? 0
                : focusOrder.length - 1
              : (currentIdx + delta + focusOrder.length) % focusOrder.length;
          focusOrder[nextIdx].focus();
        }
      };
      (this.modalEl ?? this.contentEl).addEventListener('keydown', this.keydownHandler);
    }
  }

  onClose(): void {
    if (this.keydownHandler) {
      (this.modalEl ?? this.contentEl).removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
    this.contentEl.empty();
  }
}
