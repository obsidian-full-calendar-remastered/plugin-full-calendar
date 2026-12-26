import { showNotice } from '../../utils/showNotice';
import { Menu } from 'obsidian';
import { PluginState } from '../../core/PluginState';
import { SettingsOps } from '../../core/settings';
import { t } from '../../features/i18n/i18n';
import { trackMenu } from '../../features/keyboard/menuTracker';
import { ViewContext } from './ViewContext';

export class ViewUIHandler {
  constructor(private ctx: ViewContext) {}

  public getWorkspaceSwitcherText(): string {
    const activeWorkspace = this.ctx.viewEnhancer?.getActiveWorkspace();
    if (!activeWorkspace) {
      return `${t('ui.view.workspace.switcherLabel')} ▾`;
    }

    const maxLength = PluginState.isMobile() ? 8 : 12;
    const name =
      activeWorkspace.name.length > maxLength
        ? `${activeWorkspace.name.substring(0, maxLength)}...`
        : activeWorkspace.name;

    return `${name} ▾`;
  }

  public showWorkspaceSwitcher(ev?: MouseEvent) {
    const menu = new Menu();

    menu.addItem(item => {
      item
        .setTitle(t('ui.view.buttons.defaultView'))
        .setIcon(PluginState.getSettings().activeWorkspace === null ? 'check' : '')
        .onClick(async () => {
          await this.switchToWorkspace(null);
        });
    });

    if (PluginState.getSettings().workspaces.length > 0) {
      menu.addSeparator();

      PluginState.getSettings().workspaces.forEach(workspace => {
        menu.addItem(item => {
          item
            .setTitle(workspace.name)
            .setIcon(PluginState.getSettings().activeWorkspace === workspace.id ? 'check' : '')
            .onClick(async () => {
              await this.switchToWorkspace(workspace.id);
            });
        });
      });
    }

    if (ev) {
      menu.showAtMouseEvent(ev);
    } else {
      const rect = this.ctx.containerEl.getBoundingClientRect();
      menu.showAtPosition({
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2
      });
    }
    trackMenu(menu, 'workspace');
  }

  public async switchToWorkspace(workspaceId: string | null) {
    if (PluginState.getSettings().activeWorkspace === workspaceId) {
      return;
    }
    await PluginState.patchSettings([SettingsOps.set('activeWorkspace', workspaceId)]);

    if (!this.ctx.fullCalendarView) {
      void this.ctx.refreshView();
    }
  }

  public async activateChronoAnalyser(): Promise<void> {
    if (PluginState.isMobile()) {
      showNotice(t('ui.view.errors.chronoAnalyserDesktopOnly'));
      return;
    }
    try {
      const { activateAnalysisView } = await import('../../chrono_analyser/AnalysisView');
      await activateAnalysisView(this.ctx.app);
    } catch (err) {
      console.error('Full Calendar: Failed to activate Chrono Analyser view', err);
      showNotice(t('ui.view.errors.chronoAnalyserFailed'));
    }
  }
}
