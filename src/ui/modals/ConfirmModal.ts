/**
 * @file ConfirmModal.ts
 * @brief A modal dialog for confirming user actions within the Full Calendar plugin.
 *
 * @description
 * This modal displays a customizable title and body text, and provides two buttons:
 * - "Yes, open parent": Confirms the action and triggers the provided callback.
 * - "Cancel": Closes the modal without taking further action.
 *
 * @remarks
 * This modal is styled with the `full-calendar-confirm-modal` CSS class.
 *
 * @example
 * ```typescript
 * new ConfirmModal(app, "Confirm Action", "Are you sure you want to proceed?", () => {
 *   // Handle confirmation logic here
 * }).open();
 * ```
 *
 * @license See LICENSE.md
 */

import { App, ButtonComponent, Modal, Setting } from 'obsidian';

export interface ConfirmModalOptions {
  /** `warning` applies the red confirmation style; `plain` keeps the native modal look. */
  variant?: 'warning' | 'plain';
  /** Render the cancel button before the confirm button. */
  cancelFirst?: boolean;
}

export class ConfirmModal extends Modal {
  constructor(
    app: App,
    private titleText: string,
    private bodyText: string,
    private onConfirm: () => void,
    private confirmButtonText = 'Yes, open parent',
    private cancelButtonText = 'Cancel',
    private isDestructive = false,
    private options: ConfirmModalOptions = {}
  ) {
    super(app);
  }

  onOpen() {
    const { variant = 'warning', cancelFirst = false } = this.options;
    if (variant === 'warning') {
      this.modalEl.addClass('full-calendar-confirm-modal');
    }
    const { contentEl } = this;
    contentEl.createEl('h2', { text: this.titleText });
    contentEl.createEl('p', { text: this.bodyText });

    const setting = new Setting(contentEl);
    const addConfirm = (btn: ButtonComponent): void => {
      btn.setButtonText(this.confirmButtonText);
      if (this.isDestructive) {
        btn.buttonEl.addClass('mod-warning');
      } else {
        btn.setCta();
      }
      btn.onClick(() => {
        this.close();
        this.onConfirm();
      });
    };
    const addCancel = (btn: ButtonComponent): void => {
      btn.setButtonText(this.cancelButtonText).onClick(() => this.close());
    };
    if (cancelFirst) {
      setting.addButton(addCancel).addButton(addConfirm);
    } else {
      setting.addButton(addConfirm).addButton(addCancel);
    }
  }

  onClose() {
    this.contentEl.empty();
  }
}
