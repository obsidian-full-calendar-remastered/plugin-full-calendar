/**
 * @file NewDailyNoteModal.ts
 * @brief Confirmation dialog shown when a date link points to a missing daily note.
 *
 * @description
 * Mirrors Obsidian's own Daily Notes confirmation: it names the missing file and lets the
 * user create it or dismiss the dialog without touching the vault.
 *
 * @license See LICENSE.md
 */

import { App, ButtonComponent, Modal, Setting } from 'obsidian';

export class NewDailyNoteModal extends Modal {
  constructor(
    app: App,
    private readonly titleText: string,
    private readonly bodyText: string,
    private readonly onConfirm: () => void,
    private readonly confirmButtonText: string,
    private readonly cancelButtonText: string
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass('full-calendar-new-daily-note-modal');
    const { contentEl } = this;
    contentEl.createEl('h2', { text: this.titleText });
    contentEl.createEl('p', { text: this.bodyText });

    new Setting(contentEl)
      .addButton((btn: ButtonComponent) =>
        btn.setButtonText(this.cancelButtonText).onClick(() => this.close())
      )
      .addButton((btn: ButtonComponent) =>
        btn
          .setButtonText(this.confirmButtonText)
          .setCta()
          .onClick(() => {
            this.close();
            this.onConfirm();
          })
      );
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
