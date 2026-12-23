import { DateTime } from 'luxon';
import { TFile } from 'obsidian';
import { getDateFromFile } from 'obsidian-daily-notes-interface';
import type { EventSourceInput, EventInput } from '@fullcalendar/core';
import { PluginState } from '../../core/PluginState';
import { ViewEnhancer } from '../../core/ViewEnhancer';
import { EventFilterCriteria, EventSortCriteria } from '../../core/EventFilterSortEngine';
import type { ViewConfig } from './CodeBlockProcessor';
import type { InternalAPI } from '../../api/FullCalendarAPI';
import type { FullCalendarSettings, TitleFilterSettings } from '../../types/settings';
import { toEventInput } from '../../core/interop';
import type { CachedEvent } from '../../core/EventCache';
import { getCalendarColors } from '../../ui/calendar/utils';
import {
  applyRelativeOffset,
  getNowInTimezone,
  resolveDateAnchor
} from '../common/date/DateAnchorResolver';
import {
  isResourceTimelineView,
  pickViewSpans,
  resolveEmbeddedViewAndSpans
} from '../../ui/calendar/views/ViewRegistry';
import { resolveEffectiveTimezone } from '../timezone/Timezone';
import { projectSubcategoryShadowEvents } from '../../ui/calendar/ViewTimelineHandler';

export function parseRelativeOffset(offsetStr: string, baseDate: DateTime): DateTime {
  return applyRelativeOffset(offsetStr, baseDate) ?? baseDate;
}

export function getEventSources(
  config: ViewConfig,
  sourcePath: string,
  internalAPI: InternalAPI,
  options?: {
    enhancer?: ViewEnhancer;
    activeViewType?: string;
    suppressUnavailableNotice?: boolean;
  }
): { sources: EventSourceInput[]; initialDate?: string } {
  const enhancer = options?.enhancer ?? new ViewEnhancer(PluginState.getSettings());
  const allCachedSources = PluginState.getCache().getAllEvents();
  const hasSingleProjectionApis =
    typeof enhancer.getFilteredSources === 'function' &&
    typeof enhancer.getCalendarConfig === 'function';
  let sources: EventSourceInput[];
  let calendarConfig: Partial<FullCalendarSettings>;
  if (hasSingleProjectionApis) {
    const rawFiltered = enhancer.getFilteredSources(allCachedSources, {
      suppressUnavailableNotice: options?.suppressUnavailableNotice ?? true
    });
    calendarConfig = enhancer.getCalendarConfig();
    sources = rawFiltered.map(({ id, editable, color }) => ({
      id,
      events: [],
      editable,
      ...getCalendarColors(color)
    }));
  } else {
    const enhanced = enhancer.getEnhancedData(allCachedSources, {
      suppressUnavailableNotice: options?.suppressUnavailableNotice ?? true
    });
    sources = enhanced.sources;
    calendarConfig = enhanced.config;
  }
  const settings: FullCalendarSettings = {
    ...PluginState.getSettings(),
    ...calendarConfig
  };

  let filteredSources = sources;
  const resolvedCalendarIds: string[] = [];
  if (config.calendars && config.calendars.length > 0) {
    const calendarSources = PluginState.getSettings().calendarSources || [];
    filteredSources = sources.filter(s => {
      const sId = typeof s === 'object' && s !== null && 'id' in s ? (s.id as string) : '';
      const sourceMeta = calendarSources.find(src => src.id === sId);

      const isMatch = config.calendars?.some((target: string) => {
        // 1. Priority: Match by user-defined name
        if (sourceMeta && sourceMeta.name === target) {
          return true;
        }
        // 2. Fallback: Match by exact ID directly
        if (sId === target) {
          return true;
        }
        return false;
      });

      if (isMatch) {
        resolvedCalendarIds.push(sId);
        return true;
      }
      return false;
    });
  }

  // Parse Date Range Offsets & initialDate
  const nowInZone = getNowInTimezone(resolveEffectiveTimezone(settings.displayTimezone));
  let initialDate: string | undefined = undefined;
  let baseDate: DateTime = nowInZone.startOf('day');
  if (config.defaultDate && config.defaultDate !== 'auto') {
    const resolvedAnchor = resolveDateAnchor(
      config.defaultDate,
      nowInZone,
      true,
      settings.firstDay ?? 0
    );
    if (resolvedAnchor) {
      initialDate = resolvedAnchor;
      const parsed = DateTime.fromISO(resolvedAnchor, { zone: nowInZone.zone });
      if (parsed.isValid) baseDate = parsed.startOf('day');
    }
  } else {
    const file = PluginState.getPlugin().app.vault.getAbstractFileByPath(sourcePath);
    if (file instanceof TFile) {
      const dailyNoteDate = getDateFromFile(file, 'day');
      if (dailyNoteDate) {
        initialDate = dailyNoteDate.format('YYYY-MM-DD');
        const parsed = DateTime.fromISO(initialDate, { zone: nowInZone.zone });
        if (parsed.isValid) baseDate = parsed.startOf('day');
      }
    }
  }

  let startMillis: number | undefined;
  let endMillis: number | undefined;
  if (config.startOffset) {
    startMillis = parseRelativeOffset(config.startOffset, baseDate).toMillis();
  }
  if (config.endOffset) {
    endMillis = parseRelativeOffset(config.endOffset, baseDate).endOf('day').toMillis();
  }

  // Build central criteria
  const inheritedTitleFilter =
    config.inheritFilters !== false ? enhancer.getActiveWorkspace?.()?.titleFilter : undefined;
  const rawTitleFilter = config.titleFilter;
  const structuredTitleFilter: TitleFilterSettings | undefined =
    rawTitleFilter && typeof rawTitleFilter === 'object' && Array.isArray(rawTitleFilter.patterns)
      ? {
          mode: rawTitleFilter.mode === 'show-only' ? 'show-only' : 'hide',
          patterns: rawTitleFilter.patterns.filter((p): p is string => typeof p === 'string')
        }
      : undefined;
  const effectiveTitleFilter = structuredTitleFilter ?? inheritedTitleFilter;

  const criteria: EventFilterCriteria = {
    calendarIds: config.calendars && config.calendars.length > 0 ? resolvedCalendarIds : undefined,
    categories: config.categories,
    subCategories: config.subCategories,
    isCompleted: config.completed,
    isTask: config.isTask,
    excludeAllDayTasks: config.excludeAllDayTasks,
    ...(effectiveTitleFilter && { titleFilter: effectiveTitleFilter }),
    ...(config.pathFilter && { filePathSubstring: config.pathFilter }),
    ...(config.tagFilter && { tags: [config.tagFilter] }),
    ...((startMillis !== undefined || endMillis !== undefined) && {
      dateRange: { startMillis, endMillis }
    }),
    ...(config.textSearch && {
      textSearch: { query: config.textSearch, mode: 'default' }
    })
  };

  // Build sort criteria
  const sorts: EventSortCriteria[] = [];
  if (config.sortBy) {
    sorts.push({
      field: config.sortBy,
      order: config.sortOrder || 'asc'
    });
  }

  let queried = internalAPI.getEvents(criteria, sorts);

  // Apply custom string titleFilter substring check if defined
  if (typeof rawTitleFilter === 'string' && rawTitleFilter.length > 0) {
    const lowerFilter = rawTitleFilter.toLowerCase();
    queried = queried.filter(q => q.title.toLowerCase().includes(lowerFilter));
  }

  const { resolvedView } = resolveEmbeddedViewAndSpans(
    config.view,
    config.duration,
    pickViewSpans(config)
  );
  const isTimelineView = options?.activeViewType
    ? isResourceTimelineView(options.activeViewType)
    : isResourceTimelineView(resolvedView);
  const eventMappingSettings = isTimelineView
    ? { ...settings, enableAdvancedCategorization: true }
    : settings;

  // Map back to EventInput elements per source
  filteredSources = filteredSources.map(s => {
    if (typeof s === 'object' && s !== null && 'events' in s && Array.isArray(s.events)) {
      const sId = typeof s === 'object' && s !== null && 'id' in s ? (s.id as string) : '';
      const sourceEvents = queried
        .filter(q => q.calendarId === sId)
        .map(q => {
          const cached = q.rawEvent as CachedEvent | undefined;
          if (cached) {
            const id = cached.id || q.id;
            const ofcEvent = cached.event;
            return toEventInput(id, ofcEvent, eventMappingSettings);
          }
          return null;
        })
        .filter((e): e is EventInput => e !== null);

      return {
        ...s,
        events: sourceEvents
      };
    }
    return s;
  });

  // Add shadow events for subcategories if this is a timeline view so they show up on the parent category rows too.
  if (isTimelineView) {
    filteredSources = filteredSources.map(s => {
      if (typeof s === 'object' && s !== null && 'events' in s && Array.isArray(s.events)) {
        const shadowEvents = projectSubcategoryShadowEvents(s.events);
        return {
          ...s,
          events: [...s.events, ...shadowEvents]
        };
      }
      return s;
    });
  }

  return { sources: filteredSources, initialDate };
}
