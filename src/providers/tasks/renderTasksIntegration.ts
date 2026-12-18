import { PluginState } from '../../core/PluginState';
import { Setting } from 'obsidian';
import FullCalendarPlugin from '../../main';
import { t } from '../../features/i18n/i18n';
import { createDescWithDocs } from '../../ui/settings/docsLinks';
import { TasksIntegrationSettingsModal } from './TasksIntegrationSettingsModal';
import { showNotice } from '../../utils/showNotice';
import { appendStatusBadge, attachSearchKeywords } from '../../ui/settings/settingUiHelpers';

export function renderTasksIntegrationSettings(
  containerEl: HTMLElement,
  plugin: FullCalendarPlugin,
  onChange: () => void
): void {
  const hasTasksCalendar = PluginState.getSettings().calendarSources.some(
    source => source.type === 'tasks'
  );

  const setting = new Setting(containerEl)
    .setName(t('settings.tasksIntegration.title'))
    .setDesc(
      createDescWithDocs(
        hasTasksCalendar
          ? t('settings.tasksIntegration.description')
          : t('settings.tasksIntegration.descriptionMissingSource'),
        [
          {
            text: t('global.docs.tasksIntegration'),
            path: 'user/calendars/tasks-plugin-integration/#integration-settings'
          }
        ]
      )
    )
    .addExtraButton(button => {
      button
        .setIcon('gear')
        .setTooltip(t('settings.tasksIntegration.configButton'))
        .onClick(() => {
          if (!hasTasksCalendar) {
            showNotice(t('notices.tasks.addSourceFirst'));
            return;
          }
          new TasksIntegrationSettingsModal(plugin, onChange).open();
        });
    });

  appendStatusBadge(
    setting,
    hasTasksCalendar
      ? t('settings.integrations.status.configured')
      : t('settings.integrations.status.addSourceFirst'),
    hasTasksCalendar ? 'success' : 'muted'
  );
  attachSearchKeywords(setting, [
    'tasks',
    'backlog',
    'scheduled',
    'due',
    'start date',
    'day planner',
    'global query'
  ]);
}
