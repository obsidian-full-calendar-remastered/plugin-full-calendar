import { showNotice } from '../../utils/showNotice';
import { PluginState } from '../../core/PluginState';
import { Setting } from 'obsidian';
import FullCalendarPlugin from '../../main';
import { createDescWithDocs } from '../../ui/settings/docsLinks';
import { TaskNotesIntegrationSettingsModal } from './TaskNotesIntegrationSettingsModal';
import { t } from '../../features/i18n/i18n';
import { appendStatusBadge, attachSearchKeywords } from '../../ui/settings/settingUiHelpers';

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

          new TaskNotesIntegrationSettingsModal(plugin, onChange).open();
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
