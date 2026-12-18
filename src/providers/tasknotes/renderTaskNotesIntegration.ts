import { showNotice } from '../../utils/showNotice';
import { PluginState } from '../../core/PluginState';
import { Setting } from 'obsidian';
import FullCalendarPlugin from '../../main';
import { createDescWithDocs } from '../../ui/settings/docsLinks';
import { SettingsModal } from '../../ui/modals/SettingsModal';
import { t } from '../../features/i18n/i18n';
import { appendStatusBadge, attachSearchKeywords } from '../../ui/settings/settingUiHelpers';

type TaskNotesDispatchMode = 'search' | 'create';

export function renderTaskNotesIntegrationSettingsContent(
  contentEl: HTMLElement,
  onChange: () => void
): void {
  let selectedSourceId: string | null = null;

  const renderContent = () => {
    contentEl.empty();

    const taskNotesSources = PluginState.getSettings().calendarSources.filter(
      source => source.type === 'tasknotes'
    );

    if (taskNotesSources.length === 0) {
      contentEl.createEl('p', {
        text: t('settings.tasknotesIntegration.noSource')
      });
      return;
    }

    if (!selectedSourceId || !taskNotesSources.some(source => source.id === selectedSourceId)) {
      selectedSourceId = taskNotesSources[0].id;
    }

    if (taskNotesSources.length > 1) {
      new Setting(contentEl)
        .setName(t('settings.tasknotesIntegration.source.label'))
        .setDesc(t('settings.tasknotesIntegration.source.description'))
        .addDropdown(dropdown => {
          taskNotesSources.forEach(source => {
            dropdown.addOption(source.id, source.name || source.id);
          });

          dropdown.setValue(selectedSourceId || taskNotesSources[0].id).onChange(value => {
            selectedSourceId = value;
            renderContent();
          });
        });
    }

    const currentSource = taskNotesSources.find(source => source.id === selectedSourceId);
    if (!currentSource || currentSource.type !== 'tasknotes') {
      return;
    }

    const currentMode = currentSource.dispatchMode || 'search';

    new Setting(contentEl)
      .setName(t('settings.tasknotesIntegration.dispatchMode.label'))
      .setDesc(
        createDescWithDocs(t('settings.tasknotesIntegration.dispatchMode.description'), [
          {
            text: t('settings.tasknotesIntegration.docsLink'),
            path: 'user/calendars/tasknotes/#nlp-endpoint-modes'
          }
        ])
      )
      .addDropdown(dropdown => {
        dropdown
          .addOption('search', t('settings.tasknotesIntegration.dispatchMode.options.search'))
          .addOption('create', t('settings.tasknotesIntegration.dispatchMode.options.create'))
          .setValue(currentMode)
          .onChange(async value => {
            const mode = value as TaskNotesDispatchMode;
            const settings = PluginState.getSettings();
            const source = settings.calendarSources.find(s => s.id === currentSource.id);

            if (!source || source.type !== 'tasknotes') {
              return;
            }

            source.dispatchMode = mode;
            await PluginState.saveSettings();
            onChange();
          });
      });
  };

  renderContent();
}

export function renderTaskNotesIntegrationSettings(
  containerEl: HTMLElement,
  plugin: FullCalendarPlugin,
  onChange: () => void
): void {
  const hasTaskNotesCalendar = PluginState.getSettings().calendarSources.some(
    source => source.type === 'tasknotes'
  );

  const setting = new Setting(containerEl)
    .setName(t('settings.tasknotesIntegration.title'))
    .setDesc(
      createDescWithDocs(
        hasTaskNotesCalendar
          ? t('settings.tasknotesIntegration.descriptionConfigured')
          : t('settings.tasknotesIntegration.descriptionMissingSource'),
        [{ text: t('settings.tasknotesIntegration.docsLink'), path: 'user/calendars/tasknotes/' }]
      )
    )
    .addExtraButton(button => {
      button
        .setIcon('gear')
        .setTooltip(t('settings.tasknotesIntegration.configButton'))
        .onClick(() => {
          if (!hasTaskNotesCalendar) {
            showNotice(t('notices.tasknotes.addSourceFirst'));
            return;
          }

          SettingsModal.open(
            plugin.app,
            { title: t('settings.tasknotesIntegration.modal.title') },
            contentEl => renderTaskNotesIntegrationSettingsContent(contentEl, onChange)
          );
        });
    });

  appendStatusBadge(
    setting,
    hasTaskNotesCalendar
      ? t('settings.integrations.status.configured')
      : t('settings.integrations.status.addSourceFirst'),
    hasTaskNotesCalendar ? 'success' : 'muted'
  );
  attachSearchKeywords(setting, ['tasknotes', 'nlp', 'dispatch']);
}
