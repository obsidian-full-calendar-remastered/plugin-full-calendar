import { showNotice } from '../../utils/showNotice';
import { reconcileAllDaySlotLayers } from '../../ui/calendar/CalendarViewConfigResolver';
/**
 * @file WorkspaceManager.ts
 * @brief Centralizes workspace-related logic for the Full Calendar view.
 *
 * @description
 * This class acts as a middleware between the EventCache and the CalendarView.
 * It is responsible for taking the raw data from the cache and applying all
 * active workspace settings (view configurations, source filters, category filters)
 * to produce the final, ready-to-render data for the calendar.
 *
 * This decouples the complex business logic of workspaces from the view layer,
 * simplifying the CalendarView into a pure renderer.
 *
 * @license See LICENSE.md
 */

import { FullCalendarSettings, WorkspaceSettings } from '../../types/settings';
import { EventInput, EventSourceInput } from '@fullcalendar/core';
import { OFCEventSource, CachedEvent } from '../../core/EventCache';
import { toEventInput } from '../../core/interop';
import { TFile, normalizePath, parseYaml } from 'obsidian';
import { evaluateBaseFilter, BaseFile } from './bases/BasesFilterEvaluator';
import { PluginState } from '../../core/PluginState';
import { getCalendarColors } from '../../ui/calendar/utils';
import { normalizeVaultPath } from '../../utils/vaultPathUtils';
import {
  isResourceTimelineView,
  pickViewSpans,
  sanitizeViewForCategorization
} from '../../ui/calendar/views/ViewRegistry';
import { createTitleFilterPredicate } from './titleFilter';

export class WorkspaceManager {
  private settings: FullCalendarSettings;
  private cachedBasesData: (BaseFile & { settings?: Partial<WorkspaceSettings> }) | null = null;
  private cachedBasesQueryPath: string | null = null;

  constructor(settings: FullCalendarSettings) {
    this.settings = settings;
  }

  /**
   * Asynchronously loads and parses the active workspace's Bases query file,
   * caching the parsed filter tree in memory.
   */
  public async loadBasesFilter(): Promise<void> {
    const workspace = this.getActiveWorkspace();
    const rawQueryPath = workspace?.basisQueryPath;
    const queryPath = rawQueryPath ? normalizePath(normalizeVaultPath(rawQueryPath)) : undefined;

    if (!queryPath) {
      this.cachedBasesData = null;
      this.cachedBasesQueryPath = null;
      return;
    }

    if (queryPath === this.cachedBasesQueryPath) {
      return; // Already loaded/cached
    }

    try {
      const app = PluginState.getPlugin().app;
      const file = app.vault.getAbstractFileByPath(queryPath);
      if (file instanceof TFile) {
        const content = await app.vault.read(file);
        const baseData = parseYaml(content) as BaseFile & { settings?: Partial<WorkspaceSettings> };
        this.cachedBasesData = baseData || null;
        this.cachedBasesQueryPath = queryPath;
      } else {
        this.cachedBasesData = null;
        this.cachedBasesQueryPath = null;
      }
    } catch (e) {
      console.error('Failed to load active workspace Bases filter:', e);
      this.cachedBasesData = null;
      this.cachedBasesQueryPath = null;
    }
  }

  public invalidateBasesCache(): void {
    this.cachedBasesData = null;
    this.cachedBasesQueryPath = null;
  }

  public async reloadBasesFilter(): Promise<void> {
    this.invalidateBasesCache();
    await this.loadBasesFilter();
  }

  /**
   * Updates the manager's internal copy of the plugin settings.
   * This should be called whenever the settings are saved.
   * @param newSettings The latest plugin settings.
   */
  public updateSettings(newSettings: FullCalendarSettings): void {
    this.settings = newSettings;
    if ((this.getActiveWorkspace()?.basisQueryPath ?? null) !== this.cachedBasesQueryPath) {
      this.invalidateBasesCache();
    }
  }

  // ====================================================================
  //                         CONFIGURATION METHODS
  // ====================================================================

  /**
   * Gets the active workspace object from settings.
   * @returns The active WorkspaceSettings object, or null if none is active.
   */
  public getActiveWorkspace(): WorkspaceSettings | null {
    if (!this.settings.activeWorkspace) return null;
    return this.settings.workspaces.find(w => w.id === this.settings.activeWorkspace) || null;
  }

  /**
   * Applies active workspace settings to the base calendar configuration.
   * @returns A partial settings object with workspace overrides applied.
   */
  public getCalendarConfig(): Partial<FullCalendarSettings> {
    const workspace = this.getActiveWorkspace();
    if (!workspace) {
      const reconciled = reconcileAllDaySlotLayers(this.settings);
      if (
        this.settings.allDaySlot !== reconciled.allDaySlot ||
        this.settings.allDaySlotMode !== reconciled.allDaySlotMode
      ) {
        return { ...this.settings, ...reconciled };
      }
      return this.settings;
    }

    const workspaceSettings = { ...this.settings };

    // Resolve combined config, prioritizing overrides inside the .base file settings block
    const activeConfig = { ...workspace };
    if (this.cachedBasesData?.settings) {
      const baseSettings = this.cachedBasesData.settings;
      Object.assign(activeConfig, baseSettings);
      if (baseSettings.defaultView) {
        activeConfig.defaultView = {
          ...workspace.defaultView,
          ...baseSettings.defaultView
        };
      }
      if ((activeConfig.defaultDate as unknown) instanceof Date) {
        const dt = activeConfig.defaultDate as unknown as Date;
        activeConfig.defaultDate = Number.isNaN(dt.getTime())
          ? undefined
          : dt.toISOString().slice(0, 10);
      }
    }

    // Apply view overrides
    if (activeConfig.defaultView?.desktop || activeConfig.defaultView?.mobile) {
      workspaceSettings.initialView = {
        desktop: activeConfig.defaultView.desktop || this.settings.initialView?.desktop,
        mobile: activeConfig.defaultView.mobile || this.settings.initialView?.mobile
      };
    }

    // Apply scalar overrides from activeConfig
    const scalarOverrideKeys = [
      'defaultDate',
      'defaultCalendarId',
      'businessHours',
      'slotMinTime',
      'slotMaxTime',
      'allDaySlot',
      'allDaySlotMode',
      'timeGridDayHeaderFormat',
      'weekends',
      'hiddenDays',
      'dayMaxEvents',
      'firstDay',
      'timeFormat24h',
      'clickToCreateEventFromMonthView',
      'displayTimezone',
      'enableAdvancedCategorization',
      'enableBackgroundEvents',
      'showEventInStatusBar',
      'highlightCurrentOrNextEvent',
      'dimEndedEvents',
      'weekNumbers',
      'categorySettings',
      'slotDuration',
      'slotLabelInterval',
      'snapDuration',
      'headerToolbar',
      'footerToolbar',
      'height',
      'weatherHide'
    ] as const;

    const targetRecord = workspaceSettings as unknown as Record<string, unknown>;
    const sourceRecord = activeConfig as unknown as Record<string, unknown>;
    for (const key of scalarOverrideKeys) {
      if (sourceRecord[key] !== undefined) {
        targetRecord[key] = sourceRecord[key];
      }
    }

    // Stepwise 3-layer reconciliation across unmerged global -> workspace -> .base settings.
    const reconciledAllDay = reconcileAllDaySlotLayers(
      this.settings,
      workspace,
      this.cachedBasesData?.settings
    );
    workspaceSettings.allDaySlot = reconciledAllDay.allDaySlot;
    workspaceSettings.allDaySlotMode = reconciledAllDay.allDaySlotMode;

    // Apply rolling view span overrides
    Object.assign(workspaceSettings, pickViewSpans(activeConfig));

    if (!workspaceSettings.enableAdvancedCategorization && workspaceSettings.initialView) {
      const desktop = workspaceSettings.initialView.desktop;
      const mobile = workspaceSettings.initialView.mobile;
      if (isResourceTimelineView(desktop) || isResourceTimelineView(mobile)) {
        workspaceSettings.initialView = {
          desktop: sanitizeViewForCategorization(desktop, false, false) || 'timeGridWeek',
          mobile: sanitizeViewForCategorization(mobile, false, true) || 'timeGrid3Days'
        };
      }
    }

    return workspaceSettings;
  }

  // ====================================================================
  //                      DATA TRANSFORMATION METHODS
  // ====================================================================

  /**
   * Filters a list of all calendar sources based on the active workspace's
   * `visibleCalendars` setting.
   * @param sources An array of all OFCEventSource objects from the cache.
   * @returns A filtered array of OFCEventSource objects.
   */
  public filterCalendarSources(
    sources: OFCEventSource[],
    options?: { suppressUnavailableNotice?: boolean }
  ): OFCEventSource[] {
    const workspace = this.getActiveWorkspace();
    if (!workspace) return sources;

    const selected = (workspace.visibleCalendars ?? []).map(String);
    if (selected.length === 0) return sources;

    const selectedSet = new Set(selected);
    const filtered = sources.filter(source => selectedSet.has(String(source.id)));

    if (!options?.suppressUnavailableNotice && filtered.length === 0 && selected.length > 0) {
      showNotice(
        'The active workspace is filtering for calendars that are not available. Check workspace settings.',
        5000 // 5-second notice
      );
      // Do NOT fall back. An empty filter result means an empty calendar.
    }
    return filtered;
  }

  /**
   * Filters a list of events based on the active workspace's category filter.
   * @param events An array of EventInput objects for a single calendar source.
   * @param workspaceSettings The resolved settings overrides for the active workspace.
   * @returns A filtered array of EventInput objects.
   */
  private filterEventsByCategory(
    events: EventInput[],
    workspaceSettings: FullCalendarSettings
  ): EventInput[] {
    if (!workspaceSettings.enableAdvancedCategorization) {
      return events;
    }

    const workspace = this.getActiveWorkspace();
    if (!workspace?.categoryFilter) return events;

    const { mode, categories } = workspace.categoryFilter;
    if (mode === 'show-only' && categories.length === 0) {
      return events;
    }

    const knownCategories = new Set(workspaceSettings.categorySettings?.map(c => c.name) ?? []);

    return events.filter(event => {
      const props = event.extendedProps as
        { category?: string; originalEvent?: { category?: string } } | undefined;
      const fromExtended = props?.category || props?.originalEvent?.category;
      let category: string | undefined = fromExtended;

      if (!category && typeof event.resourceId === 'string') {
        const rid = event.resourceId;
        if (rid.includes('::') || knownCategories.has(rid)) {
          category = rid;
        }
      }

      if (!category) {
        return mode === 'hide';
      }

      const mainCategory = category.includes('::') ? category.split('::')[0] : category;

      if (mode === 'show-only') {
        return categories.includes(mainCategory);
      }
      return !categories.includes(mainCategory);
    });
  }

  /**
   * The main data transformation pipeline. Takes all sources from the cache
   * and returns a final, filtered list of EventSourceInput arrays for rendering.
   * @param allSources The complete, unfiltered list of sources from EventCache.
   * @returns An array of EventSourceInput objects ready for FullCalendar.
   */
  public getFilteredEventSources(
    allSources: OFCEventSource[],
    options?: { suppressUnavailableNotice?: boolean }
  ): EventSourceInput[] {
    const filteredSources = this.filterCalendarSources(allSources, options);
    const workspaceSettings = this.getCalendarConfig() as FullCalendarSettings;
    const includeByTitle = createTitleFilterPredicate(
      undefined,
      this.getActiveWorkspace()?.titleFilter
    );

    const sources = filteredSources.map(({ events, editable, color, id }): EventSourceInput => {
      // Apply Bases query filter on events first if active and loaded
      const basesFilter = this.cachedBasesData?.filters;
      let filteredCachedEvents = events;
      if (basesFilter) {
        const app = PluginState.getPlugin().app;
        filteredCachedEvents = events.filter(e => {
          const eventDetails = PluginState.getCache().store.getEventDetails(e.id);
          const path = eventDetails?.location?.path;
          if (!path) return true; // Keep events without file paths by default

          const calendarId = eventDetails?.calendarId;
          const calendarName = calendarId
            ? workspaceSettings.calendarSources.find(s => s.id === calendarId)?.name
            : undefined;

          const file = app.vault.getAbstractFileByPath(path);
          if (file instanceof TFile) {
            return evaluateBaseFilter(basesFilter, file, app.metadataCache, {
              calendarId,
              calendarName,
              category: e.event.category,
              subCategory: e.event.subCategory
            });
          }
          return true;
        });
      }

      const titleFilteredEvents = includeByTitle
        ? filteredCachedEvents.filter((e: CachedEvent) => includeByTitle(e.event))
        : filteredCachedEvents;

      const mainEvents = titleFilteredEvents
        .map((e: CachedEvent) => toEventInput(e.id, e.event, workspaceSettings))
        .filter((e): e is EventInput => !!e);

      const filteredEvents = this.filterEventsByCategory(mainEvents, workspaceSettings);

      return {
        id,
        events: filteredEvents,
        editable,
        ...getCalendarColors(color)
      };
    });
    return sources;
  }
}
