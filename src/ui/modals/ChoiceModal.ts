import { App, ButtonComponent, Modal, Setting } from 'obsidian';

export interface ChoiceModalOption {
  name: string;
  desc: string;
  buttonText: string;
  onSelect: () => void;
}

export class ChoiceModal extends Modal {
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
    this.modalEl.addClass('full-calendar-confirm-modal');
    const { contentEl } = this;
    contentEl.createEl('h2', { text: this.config.title });
    contentEl.createEl('p', { text: this.config.description });

    for (const opt of this.config.options) {
      new Setting(contentEl)
        .setName(opt.name)
        .setDesc(opt.desc)
        .addButton((btn: ButtonComponent) =>
          btn
            .setButtonText(opt.buttonText)
            .setCta()
            .onClick(() => {
              this.close();
              opt.onSelect();
            })
        );
    }

    new Setting(contentEl).addButton((btn: ButtonComponent) =>
      btn.setButtonText(this.config.cancelText).onClick(() => this.close())
    );
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
