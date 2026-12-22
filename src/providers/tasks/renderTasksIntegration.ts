import { PluginState } from '../../core/PluginState';
import { Setting } from 'obsidian';
import FullCalendarPlugin from '../../main';
import { t } from '../../features/i18n/i18n';
import { createDescWithDocs } from '../../ui/settings/docsLinks';
import { SettingsModal } from '../../ui/modals/SettingsModal';
import { showNotice } from '../../utils/showNotice';
import { appendStatusBadge, attachSearchKeywords } from '../../ui/settings/settingUiHelpers';
import { TasksBacklogDateTarget, TasksDateTarget, TasksDisplayFormat } from '../../types/settings';

export function renderTasksIntegrationSettingsContent(
  contentEl: HTMLElement,
  onChange: () => void
): void {
  const settings = PluginState.getSettings().tasksIntegration;

  new Setting(contentEl)
    .setName(t('settings.tasksIntegration.backlogDateTarget.label'))
    .setDesc(
      createDescWithDocs(t('settings.tasksIntegration.backlogDateTarget.description'), [
        {
          text: t('global.docs.tasksIntegration'),
          path: 'user/calendars/tasks-plugin-integration/#integration-settings'
        }
      ])
    )
    .addDropdown(dropdown => {
      dropdown
        .addOption('scheduledDate', t('settings.tasksIntegration.backlogDateTarget.scheduled'))
        .addOption('startDate', t('settings.tasksIntegration.backlogDateTarget.start'))
        .addOption('dueDate', t('settings.tasksIntegration.backlogDateTarget.due'))
        .setValue(settings.backlogDateTarget)
        .onChange(async value => {
          PluginState.getSettings().tasksIntegration.backlogDateTarget =
            value as TasksBacklogDateTarget;
          await PluginState.saveSettings();
          const registry = PluginState.getProviderRegistry();
          for (const provider of registry.getActiveProviders()) {
            const maybeBacklog = provider as unknown as {
              taskService?: { invalidateUndatedCache?: () => void };
              refreshTaskBacklogItems?: () => Promise<unknown>;
            };
            maybeBacklog.taskService?.invalidateUndatedCache?.();
            if (provider.type === 'caldavtasks') {
              void maybeBacklog.refreshTaskBacklogItems?.();
            }
          }
          registry.refreshBacklogViews();
          onChange();
        });
    });

  new Setting(contentEl)
    .setName(t('settings.tasksIntegration.calendarDisplayDateTarget.label'))
    .setDesc(t('settings.tasksIntegration.calendarDisplayDateTarget.description'))
    .addDropdown(dropdown => {
      dropdown
        .addOption('scheduledDate', t('settings.tasksIntegration.backlogDateTarget.scheduled'))
        .addOption('startDate', t('settings.tasksIntegration.backlogDateTarget.start'))
        .addOption('dueDate', t('settings.tasksIntegration.backlogDateTarget.due'))
        .setValue(settings.calendarDisplayDateTarget)
        .onChange(async value => {
          PluginState.getSettings().tasksIntegration.calendarDisplayDateTarget =
            value as TasksDateTarget;
          await PluginState.saveSettings();
          const registry = PluginState.getProviderRegistry();
          for (const source of registry.getAllSources()) {
            if (
              source.id &&
              (source.type === 'tasks' || source.type === 'caldav' || source.type === 'caldavtasks')
            ) {
              registry.reloadProviderNow(source.id);
            }
          }
          onChange();
        });
    });

  new Setting(contentEl)
    .setName(t('settings.tasksIntegration.openEditModalAfterBacklogDrop.label'))
    .setDesc(t('settings.tasksIntegration.openEditModalAfterBacklogDrop.description'))
    .addToggle(toggle => {
      toggle.setValue(settings.openEditModalAfterBacklogDrop).onChange(async value => {
        PluginState.getSettings().tasksIntegration.openEditModalAfterBacklogDrop = value;
        await PluginState.saveSettings();
        onChange();
      });
    });

  new Setting(contentEl)
    .setName(t('settings.tasksIntegration.includeGlobalQueryInBacklog.label'))
    .setDesc(
      createDescWithDocs(t('settings.tasksIntegration.includeGlobalQueryInBacklog.description'), [
        {
          text: t('global.docs.tasksIntegration'),
          path: 'user/calendars/tasks-plugin-integration/#supported-global-query-syntax'
        }
      ])
    )
    .addToggle(toggle => {
      toggle.setValue(settings.includeGlobalQueryInBacklog ?? false).onChange(async value => {
        PluginState.getSettings().tasksIntegration.includeGlobalQueryInBacklog = value;
        await PluginState.saveSettings();
        PluginState.getProviderRegistry().refreshBacklogViews();
        onChange();
      });
    });

  new Setting(contentEl)
    .setName(t('settings.tasksIntegration.backlogQuery.label'))
    .setDesc(t('settings.tasksIntegration.backlogQuery.description'))
    .addTextArea(text => {
      text
        .setPlaceholder(t('settings.tasksIntegration.backlogQuery.placeholder'))
        .setValue(settings.backlogQuery ?? '')
        .onChange(value => {
          PluginState.getSettings().tasksIntegration.backlogQuery = value;
          void (async () => {
            await PluginState.saveSettings(false);
            PluginState.getProviderRegistry().refreshBacklogViews();
            onChange();
          })();
        });
      text.inputEl.rows = 6;
      text.inputEl.cols = 50;
      text.inputEl.addClass('u-w-full');
    });

  new Setting(contentEl)
    .setName(t('settings.tasksIntegration.taskDisplayFormat.label'))
    .setDesc(
      createDescWithDocs(t('settings.tasksIntegration.taskDisplayFormat.description'), [
        {
          text: t('global.docs.tasksIntegration'),
          path: 'user/calendars/tasks-plugin-integration/#time-blocking-syntax'
        }
      ])
    )
    .addDropdown(dropdown => {
      dropdown
        .addOption('standard', t('settings.tasksIntegration.taskDisplayFormat.standard'))
        .addOption('dayPlanner', t('settings.tasksIntegration.taskDisplayFormat.dayPlanner'))
        .setValue(settings.taskDisplayFormat ?? 'dayPlanner')
        .onChange(async value => {
          PluginState.getSettings().tasksIntegration.taskDisplayFormat =
            value as TasksDisplayFormat;
          await PluginState.saveSettings();
          onChange();
        });
    });
}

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
          SettingsModal.open(
            plugin.app,
            { title: t('settings.tasksIntegration.modal.title') },
            contentEl => renderTasksIntegrationSettingsContent(contentEl, onChange)
          );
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
