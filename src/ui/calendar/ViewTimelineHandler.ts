import { Calendar, EventInput } from '@fullcalendar/core';
import { PluginState } from '../../core/PluginState';
import { FullCalendarSettings } from '../../types/settings';
import { toEventInput } from '../../core/interop';
import { CachedEvent } from '../../core/EventCache';
import { ViewContext } from './ViewContext';
import { isResourceTimelineView } from './views/ViewRegistry';

export function projectSubcategoryShadowEvents(mainEvents: EventInput[]): EventInput[] {
  const shadowEvents: EventInput[] = [];
  for (const event of mainEvents) {
    if (typeof event.resourceId === 'string' && event.resourceId.includes('::')) {
      const parentCategory = event.resourceId.split('::')[0];
      shadowEvents.push({
        ...event,
        id: `${event.id}-shadow`,
        resourceId: parentCategory,
        extendedProps: {
          ...event.extendedProps,
          isShadow: true,
          originalEventId: event.id
        },
        className: 'fc-event-shadow',
        editable: false,
        durationEditable: false,
        startEditable: false
      });
    }
  }
  return shadowEvents;
}

interface ResourceItem {
  id: string;
  title: string;
  parentId?: string;
  eventColor?: string;
  extendedProps?: Record<string, unknown>;
}

export class ViewTimelineHandler {
  public timelineResources: ResourceItem[] | null = null;
  private appliedCalendar: Calendar | null = null;
  private appliedResourcesSignature = '';
  private shadowGeneration = 0;

  constructor(private ctx: ViewContext) {}

  public resetState(): void {
    this.timelineResources = null;
    this.appliedCalendar = null;
    this.appliedResourcesSignature = '';
    this.shadowGeneration++;
  }

  public cancelPendingShadowEvents(): void {
    this.shadowGeneration++;
  }

  private getResourcesSignature(resources: ResourceItem[]): string {
    return JSON.stringify(
      resources.map(r => ({
        id: r.id,
        title: r.title,
        parentId: r.parentId ?? null,
        eventColor: r.eventColor ?? null
      }))
    );
  }

  public buildTimelineResources(options?: { forceEnable?: boolean }): ResourceItem[] {
    const resources: ResourceItem[] = [];
    const viewEnhancer = this.ctx.viewEnhancer;
    const config = viewEnhancer
      ? (viewEnhancer.getCalendarConfig() as FullCalendarSettings)
      : PluginState.getSettings();

    if (!options?.forceEnable && !config.enableAdvancedCategorization) {
      return resources;
    }

    const categorySettings = config.categorySettings || [];
    if (!viewEnhancer) {
      return resources;
    }

    const allCachedSources = PluginState.getCache().getAllEvents();
    const allSources =
      typeof viewEnhancer.getEnhancedData === 'function'
        ? viewEnhancer
            .getEnhancedData(allCachedSources, { suppressUnavailableNotice: true })
            .sources.map(src => {
              const sObj = src as { id?: string; events?: EventInput[] };
              const events = Array.isArray(sObj.events)
                ? sObj.events.map(ev => {
                    const ext = (ev.extendedProps ?? {}) as {
                      category?: string;
                      subCategory?: string;
                      originalEvent?: { category?: string; subCategory?: string };
                    };
                    return {
                      id: String(ev.id ?? ''),
                      event: {
                        category: ext.category ?? ext.originalEvent?.category,
                        subCategory: ext.subCategory ?? ext.originalEvent?.subCategory
                      }
                    };
                  })
                : [];
              return { id: sObj.id ?? '', events };
            })
        : viewEnhancer.getFilteredSources(allCachedSources, {
            suppressUnavailableNotice: true
          });
    const workspace = viewEnhancer.getActiveWorkspace();

    const isCategoryVisible = (name: string) => {
      if (!workspace?.categoryFilter) return true;
      const { mode, categories } = workspace.categoryFilter;
      if (mode === 'show-only' && categories.length === 0) return true;
      if (mode === 'show-only') return categories.includes(name);
      return !categories.includes(name);
    };

    const filteredCategorySettings = workspace?.categoryFilter
      ? categorySettings.filter(cat => isCategoryVisible(cat.name))
      : categorySettings;

    filteredCategorySettings.forEach((cat: { name: string; color: string }) => {
      resources.push({
        id: cat.name,
        title: cat.name,
        eventColor: cat.color,
        extendedProps: { isParent: true }
      });
    });

    const categoryMap = new Map<string, Set<string>>();
    for (const source of allSources) {
      for (const cachedEvent of source.events) {
        const { category, subCategory } = cachedEvent.event;
        if (category) {
          if (!isCategoryVisible(category)) continue;
          if (!categoryMap.has(category)) categoryMap.set(category, new Set());
          const sub = subCategory || '__NONE__';
          const subCategories = categoryMap.get(category);
          if (subCategories) {
            subCategories.add(sub);
          }
        }
      }
    }

    for (const [category, subCategories] of categoryMap.entries()) {
      if (!isCategoryVisible(category)) continue;
      if (!resources.find(r => r.id === category)) {
        resources.push({ id: category, title: category, extendedProps: { isParent: true } });
      }
      for (const subCategory of subCategories) {
        resources.push({
          id: `${category}::${subCategory}`,
          title: subCategory === '__NONE__' ? '(none)' : subCategory,
          parentId: category,
          extendedProps: {}
        });
      }
    }
    this.timelineResources = resources;
    return resources;
  }

  public generateShadowEvents(mainEvents: EventInput[], forceTimeline = false): EventInput[] {
    const shadowEvents: EventInput[] = [];
    const config = this.ctx.viewEnhancer
      ? (this.ctx.viewEnhancer.getCalendarConfig() as FullCalendarSettings)
      : PluginState.getSettings();

    if (!config.enableAdvancedCategorization) {
      return shadowEvents;
    }

    const currentView = this.ctx.fullCalendarView?.view?.type;
    if (!forceTimeline && currentView && !isResourceTimelineView(currentView)) {
      return shadowEvents;
    }

    return projectSubcategoryShadowEvents(mainEvents);
  }

  public addShadowEventsToView(onlyCalendarIds?: ReadonlySet<string>) {
    const fullCalendarView = this.ctx.fullCalendarView;
    const config = this.ctx.viewEnhancer
      ? (this.ctx.viewEnhancer.getCalendarConfig() as FullCalendarSettings)
      : PluginState.getSettings();

    if (
      !config.enableAdvancedCategorization ||
      !fullCalendarView ||
      !isResourceTimelineView(fullCalendarView.view?.type)
    ) {
      return;
    }

    this.shadowGeneration++;
    const gen = this.shadowGeneration;
    const cache = PluginState.getCache();
    const rawTargetSources = onlyCalendarIds
      ? cache.getEventsForCalendars(Array.from(onlyCalendarIds))
      : cache.getAllEvents();
    const viewEnhancer = this.ctx.viewEnhancer;
    const enhancedSources =
      viewEnhancer && typeof viewEnhancer.getEnhancedData === 'function'
        ? viewEnhancer.getEnhancedData(rawTargetSources, { suppressUnavailableNotice: true })
            .sources
        : null;
    const filteredSources = enhancedSources
      ? null
      : viewEnhancer
        ? viewEnhancer.getFilteredSources(rawTargetSources, {
            suppressUnavailableNotice: true
          })
        : rawTargetSources;

    const nextResources = this.buildTimelineResources();
    const nextSignature = this.getResourcesSignature(nextResources);
    if (
      fullCalendarView !== this.appliedCalendar ||
      nextSignature !== this.appliedResourcesSignature
    ) {
      fullCalendarView.setOption('resources', nextResources);
      this.appliedCalendar = fullCalendarView;
      this.appliedResourcesSignature = nextSignature;
    }

    const batchItems: { calendarId: string; shadowEvents: EventInput[] }[] = [];
    for (const source of fullCalendarView.getEventSources()) {
      const calendarId = source.id;
      if (onlyCalendarIds && !onlyCalendarIds.has(calendarId)) {
        continue;
      }
      let mainEvents: EventInput[];
      if (enhancedSources) {
        const matchedSource = enhancedSources.find(
          s => typeof s === 'object' && s !== null && 'id' in s && s.id === calendarId
        );
        if (!matchedSource) continue;
        mainEvents = Array.isArray((matchedSource as { events?: unknown }).events)
          ? (matchedSource as { events: EventInput[] }).events
          : [];
      } else {
        const cachedSource = filteredSources?.find(s => s.id === calendarId);
        if (!cachedSource) continue;
        mainEvents = cachedSource.events
          .map((e: CachedEvent) => toEventInput(e.id, e.event, config))
          .filter((e): e is EventInput => !!e);
      }

      const shadowEvents = this.generateShadowEvents(mainEvents, true);
      if (shadowEvents.length > 0) {
        batchItems.push({ calendarId, shadowEvents });
      }
    }

    if (batchItems.length === 0 || gen !== this.shadowGeneration) {
      return;
    }

    const applyShadows = () => {
      for (const { calendarId, shadowEvents } of batchItems) {
        for (const shadow of shadowEvents) {
          if (shadow.id && fullCalendarView.getEventById(String(shadow.id))) {
            continue;
          }
          fullCalendarView.addEvent(shadow, calendarId);
        }
      }
    };

    if (typeof fullCalendarView.batchRendering === 'function') {
      fullCalendarView.batchRendering(applyShadows);
    } else {
      applyShadows();
    }
  }

  public removeShadowEventsFromView() {
    const fullCalendarView = this.ctx.fullCalendarView;
    if (!fullCalendarView) {
      return;
    }

    const doRemove = () => {
      const seenIds = new Set<string>();
      const allEvents = fullCalendarView.getEvents();
      for (const event of allEvents) {
        if (!event.extendedProps.isShadow) continue;
        if (event.id) {
          if (seenIds.has(event.id)) continue;
          seenIds.add(event.id);
        }
        event.remove();
      }
    };

    if (typeof fullCalendarView.batchRendering === 'function') {
      fullCalendarView.batchRendering(doRemove);
    } else {
      doRemove();
    }
  }
}
