/**
 * @file ViewSettingsHandler.ts
 * @brief Handles live updates to calendar views when plugin settings are changed.
 * @license See LICENSE.md
 */

import { EventRef, Workspace } from 'obsidian';
import { FullCalendarSettings } from '../../types/settings';
import { ViewContext } from './ViewContext';
import {
  resolveCalendarRenderConfig,
  syncMutableRenderConfig,
  ResolvedCalendarProps
} from './CalendarViewConfigResolver';
import { buildTimeFormatOptions } from './calendarLocale';

type WorkspaceWithCustomEvents = Workspace & {
  on(
    name: 'full-calendar:settings-updated',
    callback: (settings: FullCalendarSettings) => void,
    ctx?: unknown
  ): EventRef;
};

export class ViewSettingsHandler {
  private eventRef: EventRef | null = null;
  private updateSeq = 0;
  private mountedWorkspaceId: string | null = null;
  private mountedWorkspaceName: string | null = null;
  private mountedInitialView = 'null';
  private mountedDefaultDate: string | null = null;
  private mountedFingerprint = '';
  private hasPendingUpdateDuringMount = false;

  constructor(
    private ctx: ViewContext,
    private getRenderConfig: () => ResolvedCalendarProps | null
  ) {}

  private computeSettingsFingerprint(settings: FullCalendarSettings): string {
    const {
      sidebarConfig: _sidebarConfig,
      keyboard: _keyboard,
      taskBacklogLastProviderId: _taskBacklogLastProviderId,
      caldavTaskInboxLastCalendarId: _caldavTaskInboxLastCalendarId,
      ...calendarRelevant
    } = settings;
    return JSON.stringify(calendarRelevant);
  }

  public recordMountedState(
    settings: FullCalendarSettings,
    renderConfig: ResolvedCalendarProps
  ): void {
    this.mountedWorkspaceId = settings.activeWorkspace;
    this.mountedWorkspaceName =
      settings.workspaces.find(w => w.id === settings.activeWorkspace)?.name ?? null;
    this.mountedInitialView = JSON.stringify(renderConfig.initialView ?? null);
    this.mountedDefaultDate = renderConfig.defaultDate ?? null;
    this.mountedFingerprint = this.computeSettingsFingerprint(settings);
  }

  public consumePendingUpdateDuringMount(): boolean {
    const pending = this.hasPendingUpdateDuringMount;
    this.hasPendingUpdateDuringMount = false;
    return pending;
  }

  public unregister(): void {
    if (this.eventRef) {
      this.ctx.app.workspace.offref(this.eventRef);
      this.eventRef = null;
    }
  }

  /**
   * Registers the event listener for plugin settings changes.
   */
  public register(): void {
    const customWorkspace = this.ctx.app.workspace as WorkspaceWithCustomEvents;

    this.eventRef = customWorkspace.on('full-calendar:settings-updated', updatedSettings => {
      void (async () => {
        if (this.ctx.isUnloaded) {
          return;
        }
        if (this.ctx.isMounting) {
          this.hasPendingUpdateDuringMount = true;
          return;
        }
        const cal = this.ctx.fullCalendarView;
        const renderConfig = this.getRenderConfig();
        const viewEnhancer = this.ctx.viewEnhancer;
        if (!cal || !renderConfig || !viewEnhancer) {
          if (updatedSettings.calendarSources.some(s => s.type !== 'FOR_TEST_ONLY')) {
            void this.ctx.refreshView();
          }
          return;
        }

        const nextFingerprint = this.computeSettingsFingerprint(updatedSettings);
        const hasBasisQuery = Boolean(viewEnhancer.getActiveWorkspace()?.basisQueryPath);
        if (!hasBasisQuery && nextFingerprint === this.mountedFingerprint) {
          return;
        }

        const seq = ++this.updateSeq;
        const prevCategorization = Boolean(renderConfig.enableAdvancedCategorization);
        const prevDateLinks = Boolean(renderConfig.openDailyNoteOnDateClick);
        viewEnhancer.updateSettings(updatedSettings);

        if (hasBasisQuery) {
          await viewEnhancer.reloadBasesFilter();
          if (this.ctx.isUnloaded || seq !== this.updateSeq || this.ctx.fullCalendarView !== cal) {
            return;
          }
        }
        this.mountedFingerprint = nextFingerprint;

        const calendarConfig = viewEnhancer.getCalendarConfig();
        const resolvedProps = resolveCalendarRenderConfig(calendarConfig, updatedSettings, {
          forceNarrow: this.ctx.inSidebar
        });

        const nextWorkspaceId = updatedSettings.activeWorkspace;
        const nextWorkspaceName =
          updatedSettings.workspaces.find(w => w.id === nextWorkspaceId)?.name ?? null;
        const nextInitialView = JSON.stringify(resolvedProps.initialView ?? null);
        const nextDefaultDate = resolvedProps.defaultDate ?? null;

        if (
          !updatedSettings.calendarSources.some(s => s.type !== 'FOR_TEST_ONLY') ||
          (!prevCategorization && Boolean(resolvedProps.enableAdvancedCategorization)) ||
          prevDateLinks !== Boolean(resolvedProps.openDailyNoteOnDateClick) ||
          nextWorkspaceId !== this.mountedWorkspaceId ||
          nextWorkspaceName !== this.mountedWorkspaceName ||
          nextInitialView !== this.mountedInitialView ||
          nextDefaultDate !== this.mountedDefaultDate
        ) {
          this.recordMountedState(updatedSettings, resolvedProps);
          void this.ctx.refreshView();
          return;
        }

        const prevSlotDuration = renderConfig.slotDuration;
        const prevSlotLabelInterval = renderConfig.slotLabelInterval;
        const prevSnapDuration = renderConfig.snapDuration;

        // Mutate the original config reference so callbacks/closures see the new settings
        syncMutableRenderConfig(renderConfig, resolvedProps);

        const slotGridChanged =
          prevSlotDuration !== resolvedProps.slotDuration ||
          prevSlotLabelInterval !== resolvedProps.slotLabelInterval;
        const snapChanged = prevSnapDuration !== resolvedProps.snapDuration;

        const calWithHelpers = cal as unknown as {
          resetOptions?: (opts: Record<string, unknown>, changedKeys?: string[]) => void;
          updateCurrentOrNextEventHighlight?: () => void;
          refreshMobileAgenda?: () => void;
          refreshDynamicViewsAndToolbar?: () => void;
          applyLiveOptions?: (
            nextProps: ResolvedCalendarProps,
            options?: { applySlotOptions?: boolean }
          ) => void;
        };

        if (typeof calWithHelpers.applyLiveOptions === 'function') {
          if (slotGridChanged) {
            this.ctx.resetZoom?.({ keepMultiDayTimelineZoom: true });
          }
          calWithHelpers.applyLiveOptions(renderConfig, { applySlotOptions: false });
          if (slotGridChanged || snapChanged) {
            this.ctx.applyZoomForCurrentView?.();
          }
        } else {
          // Fallback for minimal mock calendars in unit tests
          cal.setOption('timeZone', resolvedProps.timeZone);
          cal.setOption('firstDay', resolvedProps.firstDay);
          const timeFormats = buildTimeFormatOptions(resolvedProps.timeFormat24h);
          cal.setOption('eventTimeFormat', timeFormats.eventTimeFormat);
          cal.setOption('slotLabelFormat', timeFormats.slotLabelFormat);
          cal.setOption('businessHours', resolvedProps.businessHours);
          cal.setOption('weekends', resolvedProps.weekends ?? true);
          cal.setOption('hiddenDays', resolvedProps.hiddenDays ?? []);
          if (typeof calWithHelpers.resetOptions === 'function') {
            calWithHelpers.resetOptions({ dayMaxEvents: resolvedProps.dayMaxEvents ?? true }, [
              'dayMaxEvents'
            ]);
          } else {
            cal.setOption('dayMaxEvents', resolvedProps.dayMaxEvents ?? true);
          }
          cal.setOption('slotMinTime', resolvedProps.slotMinTime ?? '00:00:00');
          cal.setOption('slotMaxTime', resolvedProps.slotMaxTime ?? '24:00:00');
          cal.setOption('allDaySlot', resolvedProps.allDaySlot ?? true);
          cal.setOption('weekNumbers', Boolean(resolvedProps.weekNumbers));

          calWithHelpers.refreshDynamicViewsAndToolbar?.();
          cal.render();
          calWithHelpers.updateCurrentOrNextEventHighlight?.();
          calWithHelpers.refreshMobileAgenda?.();
        }

        this.ctx.refreshEventSources?.();
      })();
    });
  }
}
