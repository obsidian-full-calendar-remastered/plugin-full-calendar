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

import { App, ButtonComponent, Modal, Setting } from 'obsidian';
import { t } from '../../features/i18n/i18n';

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
      this.modalEl.addClass('full-calendar-confirm-modal');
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
      btn.onClick(() => {
        this.confirmed = true;
        this.close();
        this.options.onConfirm();
      });
    };
    const addCancel = (btn: ButtonComponent): void => {
      btn.setButtonText(cancelText).onClick(() => this.close());
    };
    const setting = new Setting(contentEl);
    for (const addButton of cancelFirst ? [addCancel, addConfirm] : [addConfirm, addCancel]) {
      setting.addButton(addButton);
    }
  }

  onClose() {
    this.contentEl.empty();
    if (!this.confirmed) {
      this.options.onCancel?.();
    }
  }
}
