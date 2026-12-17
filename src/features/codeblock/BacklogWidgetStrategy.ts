import {
  EmbeddedWidgetStrategy,
  EmbeddedWidgetInstance,
  WidgetContext,
  EmbeddedBlockRegistry
} from './EmbeddedBlockRegistry';
import { EmbeddedTaskBacklog } from '../task-backlogs/EmbeddedTaskBacklog';
import FullCalendarPlugin from '../../main';

export class BacklogWidgetStrategy implements EmbeddedWidgetStrategy {
  constructor(private plugin: FullCalendarPlugin) {}

  async render(
    el: HTMLElement,
    config: Record<string, unknown>,
    ctx: WidgetContext
  ): Promise<EmbeddedWidgetInstance> {
    // Apply styling container class
    el.addClass('ofc-embedded-backlog-container');

    const backlogWidget = new EmbeddedTaskBacklog(this.plugin, el, config, callback => {
      ctx.onUpdate(callback);
    });

    backlogWidget.load();

    return {
      updateSize() {
        // Size updates are handled by standard CSS layout
      },
      async refresh() {
        await backlogWidget.refresh();
      },
      destroy: () => {
        backlogWidget.unload();
      }
    };
  }
}

export function registerBacklogStrategy(plugin: FullCalendarPlugin): void {
  if (!EmbeddedBlockRegistry.has('backlog')) {
    EmbeddedBlockRegistry.register('backlog', new BacklogWidgetStrategy(plugin));
  }
}
