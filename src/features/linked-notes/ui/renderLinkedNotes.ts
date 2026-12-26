/**
 * @file renderLinkedNotes.ts
 * @brief Renders the Event Linked Notes section and modal configuration UI for the Organization settings tab.
 * @license See LICENSE.md
 */

import { PluginState } from '../../../core/PluginState';
import { SettingsOps } from '../../../core/settings';
import { Setting, TFolder } from 'obsidian';
import FullCalendarPlugin from '../../../main';
import { t } from '../../i18n/i18n';
import { createDescWithDocs } from '../../../ui/settings/docsLinks';
import { SettingsModal } from '../../../ui/modals/SettingsModal';
import {
  appendStatusBadge,
  attachSearchKeywords,
  createSettingsCard
} from '../../../ui/settings/settingUiHelpers';

function getLinkedNotesStatusSummary(): string {
  const s = PluginState.getSettings();
  const folder = s.linkedNotesDirectory
    ? t('settings.calendars.linkedNotes.statusFolder', { folder: s.linkedNotesDirectory })
    : t('settings.general.linkedNotesDirectory.vaultRoot');
  const strategy =
    s.linkedNoteLinkStrategy === 'name'
      ? t('settings.calendars.linkedNotes.statusStrategyName')
      : t('settings.calendars.linkedNotes.statusStrategyDeadline');
  const parts = [folder, strategy];
  if (s.enableLinkedNoteTemplatesPreset) {
    const count = (s.linkedNoteTemplatesPresets || []).length;
    parts.push(t('settings.calendars.linkedNotes.statusPresetsCount', { count }));
  }
  return parts.join(' · ');
}

/**
 * Renders the Event Linked Notes card (used inside the Organization tab).
 */
export function renderLinkedNotesSection(
  containerEl: HTMLElement,
  plugin: FullCalendarPlugin,
  rerender: () => void
): void {
  const card = createSettingsCard(containerEl, {
    heading: t('settings.calendars.linkedNotes.title')
  });

  const setting = new Setting(card.itemsEl)
    .setName(t('settings.calendars.linkedNotes.title'))
    .setDesc(
      createDescWithDocs(t('settings.calendars.linkedNotes.description'), [
        {
          text: t('settings.calendars.linkedNotes.learnMore'),
          path: 'user/features/event-linked-notes/'
        },
        { text: t('global.docs.noteTemplates'), path: 'user/features/templates/' },
        { text: t('global.docs.troubleshooting'), path: 'user/guides/troubleshooting/' }
      ])
    )
    .addExtraButton(button => {
      button
        .setIcon('gear')
        .setTooltip(t('settings.calendars.linkedNotes.configButton'))
        .onClick(() => {
          SettingsModal.open(
            plugin.app,
            {
              title: t('settings.calendars.linkedNotes.title'),
              headerDesc: t('settings.calendars.linkedNotes.description'),
              docsLinks: [
                {
                  text: t('settings.calendars.linkedNotes.learnMore'),
                  path: 'user/features/event-linked-notes/'
                },
                { text: t('global.docs.noteTemplates'), path: 'user/features/templates/' },
                { text: t('global.docs.troubleshooting'), path: 'user/guides/troubleshooting/' }
              ],
              onClose: () => {
                void PluginState.flushDebouncedSave();
                rerender();
              }
            },
            (modalContentEl, rerenderModal) => {
              renderLinkedNotesSettingsContent(modalContentEl, plugin, () => {
                rerenderModal();
              });
            }
          );
        });
    });

  appendStatusBadge(setting, getLinkedNotesStatusSummary(), 'muted');
  attachSearchKeywords(setting, [
    'linked notes',
    'directory',
    'folder',
    'template',
    'presets',
    'deadline',
    'strategy'
  ]);
}

/**
 * Renders the internal Linked Notes settings controls (used inside the common SettingsModal).
 */
export function renderLinkedNotesSettingsContent(
  containerEl: HTMLElement,
  plugin: FullCalendarPlugin,
  rerenderModal: () => void
): void {
  new Setting(containerEl)
    .setName(t('settings.general.linkedNotesDirectory.label'))
    .setDesc(
      createDescWithDocs(t('settings.general.linkedNotesDirectory.description'), [
        {
          text: t('settings.calendars.linkedNotes.learnMore'),
          path: 'user/features/event-linked-notes/#1-linked-notes-directory'
        }
      ])
    )
    .addDropdown(dropdown => {
      const folders = plugin.app.vault
        .getAllLoadedFiles()
        .filter((f): f is TFolder => f instanceof TFolder)
        .map(f => f.path);

      dropdown.addOption('', t('settings.general.linkedNotesDirectory.vaultRoot'));
      folders
        .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))
        .forEach(dir => {
          dropdown.addOption(dir, dir);
        });

      dropdown.setValue(PluginState.getSettings().linkedNotesDirectory || '');
      dropdown.onChange(async value => {
        await PluginState.patchSettings([SettingsOps.set('linkedNotesDirectory', value)]);
        rerenderModal();
      });
    });

  new Setting(containerEl)
    .setName(t('settings.general.linkedNoteLinkStrategy.label'))
    .setDesc(
      createDescWithDocs(t('settings.general.linkedNoteLinkStrategy.description'), [
        {
          text: t('settings.calendars.linkedNotes.learnMore'),
          path: 'user/features/event-linked-notes/#2-linked-note-link-strategy'
        }
      ])
    )
    .addDropdown(dropdown => {
      dropdown
        .addOption('deadline', t('settings.general.linkedNoteLinkStrategy.deadline'))
        .addOption('name', t('settings.general.linkedNoteLinkStrategy.name'))
        .setValue(PluginState.getSettings().linkedNoteLinkStrategy || 'deadline')
        .onChange(async value => {
          await PluginState.patchSettings([SettingsOps.set('linkedNoteLinkStrategy', value)]);
          rerenderModal();
        });
    });

  if (!PluginState.getSettings().enableLinkedNoteTemplatesPreset) {
    new Setting(containerEl)
      .setName(t('settings.general.linkedNoteTemplate.label'))
      .setDesc(
        createDescWithDocs(t('settings.general.linkedNoteTemplate.description'), [
          {
            text: t('settings.calendars.linkedNotes.learnMore'),
            path: 'user/features/event-linked-notes/#3-linked-note-template'
          },
          {
            text: t('global.docs.noteTemplates'),
            path: 'user/features/templates/#supported-placeholders'
          }
        ])
      )
      .addTextArea(text => {
        text
          .setPlaceholder(t('settings.general.linkedNoteTemplate.placeholder'))
          .setValue(PluginState.getSettings().linkedNoteTemplate || '')
          .onChange(value => {
            void PluginState.patchSettings([SettingsOps.set('linkedNoteTemplate', value)], {
              immediate: false
            });
          });
        text.inputEl.rows = 8;
        text.inputEl.cols = 50;
        text.inputEl.addClass('u-w-full');
      });
  }

  new Setting(containerEl)
    .setName(t('settings.general.enableLinkedNoteTemplatesPreset.label'))
    .setDesc(
      createDescWithDocs(t('settings.general.enableLinkedNoteTemplatesPreset.description'), [
        {
          text: t('settings.calendars.linkedNotes.learnMore'),
          path: 'user/features/event-linked-notes/#4-template-presets-power-users'
        }
      ])
    )
    .addToggle(toggle => {
      toggle
        .setValue(PluginState.getSettings().enableLinkedNoteTemplatesPreset || false)
        .onChange(async value => {
          await PluginState.patchSettings([
            SettingsOps.set('enableLinkedNoteTemplatesPreset', value)
          ]);
          rerenderModal();
        });
    });

  if (PluginState.getSettings().enableLinkedNoteTemplatesPreset) {
    const presetContainer = containerEl.createDiv({ cls: 'ofc-settings-preset-container' });

    const presets = PluginState.getSettings().linkedNoteTemplatesPresets || [];

    presets.forEach(presetPath => {
      const filename = presetPath.split('/').pop() || presetPath;
      new Setting(presetContainer)
        .setName(filename)
        .setDesc(presetPath)
        .addButton(button => {
          button
            .setButtonText(t('settings.general.linkedNoteTemplatesPresets.removeButton'))
            .setClass('mod-warning')
            .onClick(async () => {
              await PluginState.patchSettings([
                SettingsOps.removeListItem('linkedNoteTemplatesPresets', presetPath)
              ]);
              rerenderModal();
            });
        });
    });

    const markdownFiles = plugin.app.vault.getMarkdownFiles();
    const markdownPaths = markdownFiles.map(f => f.path);
    const availablePaths = markdownPaths.filter(p => !presets.includes(p));

    new Setting(presetContainer)
      .setName(t('settings.general.linkedNoteTemplatesPresets.addLabel'))
      .setDesc(t('settings.general.linkedNoteTemplatesPresets.addDesc'))
      .addDropdown(dropdown => {
        dropdown.addOption('', t('settings.general.linkedNoteTemplatesPresets.addPlaceholder'));
        availablePaths
          .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))
          .forEach(p => {
            dropdown.addOption(p, p);
          });

        dropdown.onChange(async value => {
          if (value) {
            await PluginState.patchSettings([
              SettingsOps.addListItem('linkedNoteTemplatesPresets', value)
            ]);
            rerenderModal();
          }
        });
      });
  }
}
