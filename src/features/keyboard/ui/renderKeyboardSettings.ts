/**
 * @file renderKeyboardSettings.ts
 * @brief Renders the Keyboard shortcuts settings card inside the General settings category.
 *
 * @license See LICENSE.md
 */

import { App, Setting } from 'obsidian';
import { t } from '../../i18n/i18n';
import { createSettingsCard } from '../../../ui/settings/settingUiHelpers';
import { createDescWithDocs } from '../../../ui/settings/docsLinks';
import { openKeyboardShortcutsModal } from '../actions';
import {
  getKeyboardSettings,
  isDesktopKeyboardEnvironment,
  updateKeyboardSettings
} from '../keyboardSettings';

export function renderKeyboardSettings(containerEl: HTMLElement, app: App): void {
  if (!isDesktopKeyboardEnvironment(containerEl.ownerDocument?.defaultView)) {
    return;
  }
  const card = createSettingsCard(containerEl, {
    heading: t('keyboard.settings.heading')
  });

  const current = getKeyboardSettings();

  new Setting(card.itemsEl)
    .setName(t('keyboard.settings.enabled.label'))
    .setDesc(
      createDescWithDocs(t('keyboard.settings.enabled.description'), [
        {
          text: t('global.docs.keyboardShortcutsGuide'),
          path: 'user/features/keyboard-shortcuts/'
        }
      ])
    )
    .addToggle(toggle => {
      toggle.setValue(current.enabled);
      toggle.onChange(val => {
        void updateKeyboardSettings(kbd => {
          kbd.enabled = val;
        });
      });
    });

  new Setting(card.itemsEl)
    .setName(t('keyboard.settings.showHints.label'))
    .setDesc(
      createDescWithDocs(t('keyboard.settings.showHints.description'), [
        {
          text: t('global.docs.keyboardShortcutsGuide'),
          path: 'user/features/keyboard-shortcuts/#key-mapping-hints'
        }
      ])
    )
    .addToggle(toggle => {
      toggle.setValue(current.showHints);
      toggle.onChange(val => {
        void updateKeyboardSettings(kbd => {
          kbd.showHints = val;
        });
      });
    });

  new Setting(card.itemsEl)
    .setName(t('keyboard.settings.customize.label'))
    .setDesc(
      createDescWithDocs(t('keyboard.settings.customize.description'), [
        {
          text: t('global.docs.keyboardShortcutsGuide'),
          path: 'user/features/keyboard-shortcuts/#customizing-key-mappings'
        }
      ])
    )
    .addButton(btn => {
      btn.setButtonText(t('keyboard.settings.customize.button')).onClick(() => {
        void openKeyboardShortcutsModal(app);
      });
    });
}
