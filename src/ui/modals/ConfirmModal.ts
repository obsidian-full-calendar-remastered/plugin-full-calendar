/**
 * @file ConfirmModal.ts
 * @brief A modal dialog for confirming user actions within the Full Calendar plugin.
 *
 * @example
 * ```typescript
 * new ConfirmModal(app, {
 *   title: t('agent.sidebar.confirmDeleteTitle'),
 *   body: t('agent.sidebar.confirmDeleteBody'),
 *   confirmText: t('agent.sidebar.confirmDeleteBtn'),
 *   onConfirm: () => {
 *     // Handle confirmation logic here
 *   }
 * }).open();
 * ```
 *
 * @license See LICENSE.md
 */

import { App, ButtonComponent, Modal, Platform, Setting } from 'obsidian';
import { t } from '../../features/i18n/i18n';
import {
  areKeyboardHintsVisible,
  areKeyboardShortcutsActive
} from '../../features/keyboard/keyboardSettings';
import { formatChord, isModChord } from '../../features/keyboard/keymap';

export interface ConfirmModalOptions {
  title: string;
  body: string;
  /** Label of the confirm button. Required so every dialog names its own action. */
  confirmText: string;
  /** Label of the cancel button; defaults to the shared translated "Cancel". */
  cancelText?: string;
  /**
   * `warning` (default) uses the plugin's warning styling, `destructive` also marks the confirm
   * button as dangerous, and `plain` keeps the native modal look.
   */
  tone?: 'plain' | 'warning' | 'destructive';
  /** Render the cancel button before the confirm button. */
  cancelFirst?: boolean;
  onConfirm: () => void;
  /** Called when the modal closes in any way other than the confirm button. */
  onCancel?: () => void;
}

export class ConfirmModal extends Modal {
  private confirmed = false;
  private confirmBtnEl: HTMLButtonElement | null = null;
  private cancelBtnEl: HTMLButtonElement | null = null;
  private keydownHandler: ((evt: KeyboardEvent) => void) | null = null;

  constructor(
    app: App,
    private options: ConfirmModalOptions
  ) {
    super(app);
  }

  onOpen() {
    const {
      title,
      body,
      confirmText,
      cancelText = t('global.cancel'),
      tone = 'warning',
      cancelFirst = false
    } = this.options;
    if (tone !== 'plain') {
      this.modalEl?.addClass('full-calendar-confirm-modal');
    }
    const ownerWin = this.contentEl.ownerDocument?.defaultView ?? null;
    const kbdActive = areKeyboardShortcutsActive(undefined, ownerWin);
    const showHints = areKeyboardHintsVisible(undefined, ownerWin);
    if (showHints) {
      this.modalEl?.addClass('ofc-kbd-hints-on');
    }

    const { contentEl } = this;
    contentEl.createEl('h2', { text: title });
    contentEl.createEl('p', { text: body });

    const addConfirm = (btn: ButtonComponent): void => {
      btn.setButtonText(confirmText);
      if (tone === 'destructive') {
        btn.buttonEl.addClass('mod-warning');
      } else {
        btn.setCta();
      }
      if (kbdActive) {
        btn.buttonEl.setAttribute(
          'data-ofc-kbd',
          formatChord('Mod+Enter', Boolean(Platform.isMacOS))
        );
      }
      this.confirmBtnEl = btn.buttonEl;
      btn.onClick(() => {
        this.confirmed = true;
        this.close();
        this.options.onConfirm();
      });
    };
    const addCancel = (btn: ButtonComponent): void => {
      this.cancelBtnEl = btn.buttonEl;
      btn.setButtonText(cancelText).onClick(() => this.close());
    };
    const setting = new Setting(contentEl);
    for (const addButton of cancelFirst ? [addCancel, addConfirm] : [addConfirm, addCancel]) {
      setting.addButton(addButton);
    }

    const focusTarget = tone === 'destructive' ? this.cancelBtnEl : this.confirmBtnEl;
    if (focusTarget) {
      const rafWin = ownerWin ?? (typeof window !== 'undefined' ? window : null);
      if (rafWin && typeof rafWin.requestAnimationFrame === 'function') {
        rafWin.requestAnimationFrame(() => focusTarget.focus());
      } else {
        focusTarget.focus();
      }
    }

    if (kbdActive) {
      const isMac = Boolean(Platform.isMacOS);
      const triggerConfirm = () => this.confirmBtnEl?.click();
      if (this.scope) {
        this.scope.register(['Mod'], 'Enter', () => {
          triggerConfirm();
          return false;
        });
      } else {
        this.keydownHandler = (evt: KeyboardEvent) => {
          if (isModChord(evt, isMac) && !evt.altKey && !evt.shiftKey && evt.key === 'Enter') {
            evt.preventDefault();
            evt.stopPropagation();
            triggerConfirm();
          }
        };
        (this.modalEl ?? this.contentEl).addEventListener('keydown', this.keydownHandler);
      }
    }
  }

  onClose() {
    if (this.keydownHandler) {
      (this.modalEl ?? this.contentEl).removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
    this.confirmBtnEl = null;
    this.cancelBtnEl = null;
    this.contentEl.empty();
    if (!this.confirmed) {
      this.options.onCancel?.();
    }
  }
}
