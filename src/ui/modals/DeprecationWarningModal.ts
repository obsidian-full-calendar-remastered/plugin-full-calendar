/**
 * @file DeprecationWarningModal.ts
 * @brief Modal dialog to warn users about deprecated calendar providers in their settings.
 * @license See LICENSE.md
 */

import { App, ButtonComponent, Modal, Setting } from 'obsidian';
import { t } from '../../features/i18n/i18n';

export interface DeprecatedSourceItem {
  name: string;
  typeName: string;
  message: string;
}

export class DeprecationWarningModal extends Modal {
  constructor(
    app: App,
    private deprecatedSources: DeprecatedSourceItem[]
  ) {
    super(app);
  }

  onOpen() {
    this.modalEl.addClass('full-calendar-deprecation-modal');
    const { contentEl } = this;

    contentEl.createEl('h2', { text: t('modals.deprecation.title') });

    contentEl.createEl('p', {
      text: t('modals.deprecation.intro')
    });

    const listEl = contentEl.createEl('ul');
    for (const source of this.deprecatedSources) {
      const li = listEl.createEl('li');
      li.createEl('strong', { text: `${source.name} ` });
      li.createSpan({
        text: t('modals.deprecation.providerItem', {
          typeName: source.typeName,
          message: source.message
        })
      });
    }

    contentEl.createEl('p', {
      text: t('modals.deprecation.footer')
    });

    new Setting(contentEl).addButton((btn: ButtonComponent) =>
      btn
        .setButtonText(t('global.dismiss'))
        .setCta()
        .onClick(() => {
          this.close();
        })
    );
  }

  onClose() {
    this.contentEl.empty();
  }
}
