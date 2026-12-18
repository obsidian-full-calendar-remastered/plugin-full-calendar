import { PluginState } from '../../core/PluginState';
import { Modal, Setting } from 'obsidian';
import FullCalendarPlugin from '../../main';
import { t } from '../../features/i18n/i18n';
import { TasksBacklogDateTarget, TasksDateTarget, TasksDisplayFormat } from '../../types/settings';
import { createDescWithDocs } from '../../ui/settings/docsLinks';

export class TasksIntegrationSettingsModal extends Modal {
  constructor(
    private plugin: FullCalendarPlugin,
    private onChange: () => void
  ) {
    super(plugin.app);
  }

  onOpen(): void {
    this.contentEl.empty();
    this.titleEl.setText(t('settings.tasksIntegration.modal.title'));

    const settings = PluginState.getSettings().tasksIntegration;

    new Setting(this.contentEl)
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
            this.onChange();
          });
      });

    new Setting(this.contentEl)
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
                (source.type === 'tasks' ||
                  source.type === 'caldav' ||
                  source.type === 'caldavtasks')
              ) {
                registry.reloadProviderNow(source.id);
              }
            }
            this.onChange();
          });
      });

    new Setting(this.contentEl)
      .setName(t('settings.tasksIntegration.openEditModalAfterBacklogDrop.label'))
      .setDesc(t('settings.tasksIntegration.openEditModalAfterBacklogDrop.description'))
      .addToggle(toggle => {
        toggle.setValue(settings.openEditModalAfterBacklogDrop).onChange(async value => {
          PluginState.getSettings().tasksIntegration.openEditModalAfterBacklogDrop = value;
          await PluginState.saveSettings();
          this.onChange();
        });
      });

    new Setting(this.contentEl)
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
          this.onChange();
        });
      });

    new Setting(this.contentEl)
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
              this.onChange();
            })();
          });
        text.inputEl.rows = 6;
        text.inputEl.cols = 50;
        text.inputEl.addClass('u-w-full');
      });

    new Setting(this.contentEl)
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
            this.onChange();
          });
      });
  }

  onClose(): void {
    void PluginState.flushDebouncedSave();
    this.contentEl.empty();
  }
}
