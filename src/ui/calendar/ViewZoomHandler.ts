import { ViewContext } from './ViewContext';
import {
  applyResolvedSlotOptionsToCalendar,
  isMultiDayTimelineView,
  parseDurationToMinutes,
  resolveViewSlotOptions,
  type SlotOptionsInput
} from './calendarSlotConfig';
import { isMultiDayTimeGridPinchZoomSupported } from './views/ViewRegistry';

const TIMELINE_MULTI_DAY_LEVELS = [
  { slotDuration: '06:00:00', slotLabelInterval: '06:00:00' },
  { slotDuration: '04:00:00', slotLabelInterval: '04:00:00' },
  { slotDuration: '02:00:00', slotLabelInterval: '02:00:00' }, // Default
  { slotDuration: '01:00:00', slotLabelInterval: '01:00:00' }
];

export const VIEW_ZOOM_CONFIG: {
  [viewPrefix: string]: {
    defaultIndex: number;
    levels: { slotDuration: string; slotLabelInterval: string }[];
  };
} = {
  timeGrid: {
    defaultIndex: 1,
    levels: [
      { slotDuration: '01:00:00', slotLabelInterval: '01:00:00' },
      { slotDuration: '00:30:00', slotLabelInterval: '01:00:00' }, // Default
      { slotDuration: '00:15:00', slotLabelInterval: '00:30:00' },
      { slotDuration: '00:05:00', slotLabelInterval: '00:15:00' }
    ]
  },
  resourceTimelineWeek: {
    defaultIndex: 2, // Start more zoomed out
    levels: TIMELINE_MULTI_DAY_LEVELS
  },
  resourceTimelineMulti: {
    defaultIndex: 2, // Start more zoomed out for multi-week timelines
    levels: TIMELINE_MULTI_DAY_LEVELS
  },
  resourceTimeline: {
    defaultIndex: 1, // Same as timeGrid, for resourceTimelineDay
    levels: [
      { slotDuration: '01:00:00', slotLabelInterval: '01:00:00' },
      { slotDuration: '00:30:00', slotLabelInterval: '01:00:00' }, // Default
      { slotDuration: '00:15:00', slotLabelInterval: '00:30:00' },
      { slotDuration: '00:05:00', slotLabelInterval: '00:15:00' }
    ]
  }
};

export function findBestZoomConfigKey(viewType: string): string | null {
  let bestMatchKey: string | null = null;
  for (const key in VIEW_ZOOM_CONFIG) {
    if (viewType.startsWith(key)) {
      if (!bestMatchKey || key.length > bestMatchKey.length) {
        bestMatchKey = key;
      }
    }
  }
  return bestMatchKey;
}

export class ViewZoomHandler {
  public zoomIndexByView: { [viewType: string]: number } = {};

  private touchStartDistance = 0;
  private touchStartZoomIndex = 0;
  private touchStartFromBaseline = false;
  private isPinching = false;
  private currentConfigKey: string | null = null;

  constructor(private ctx: ViewContext) {}

  public findBestZoomConfigKey(viewType: string): string | null {
    return findBestZoomConfigKey(viewType);
  }

  private getBaselineSlotOptions(): SlotOptionsInput | undefined {
    return this.ctx.getBaselineSlotOptions?.() ?? undefined;
  }

  private applyResolvedSlotOptions(
    viewType: string,
    zoomOverride?: { slotDuration: string; slotLabelInterval: string }
  ): void {
    const fullCalendarView = this.ctx.fullCalendarView;
    if (!fullCalendarView) {
      return;
    }
    const resolved = resolveViewSlotOptions(viewType, this.getBaselineSlotOptions(), {
      zoomOverride
    });
    applyResolvedSlotOptionsToCalendar(fullCalendarView, resolved);
  }

  /**
   * Computes a directional starting index when zooming from an unindexed custom baseline
   * (e.g. `00:20:00` or `00:10:00`), preventing skipped levels or zoom deadlocks.
   */
  private resolveDirectionalStartIndex(configKey: string, direction: 1 | -1): number | null {
    const config = VIEW_ZOOM_CONFIG[configKey];
    const baseline = this.getBaselineSlotOptions();
    if (isMultiDayTimelineView(configKey) || !baseline?.slotDuration) {
      const next = config.defaultIndex + direction;
      return next >= 0 && next < config.levels.length ? next : null;
    }

    const baselineMins = parseDurationToMinutes(baseline.slotDuration);
    if (baselineMins === null) {
      const next = config.defaultIndex + direction;
      return next >= 0 && next < config.levels.length ? next : null;
    }

    if (direction === 1) {
      // First strictly finer level (< baselineMins)
      for (let i = 0; i < config.levels.length; i++) {
        const levelMins = parseDurationToMinutes(config.levels[i].slotDuration);
        if (levelMins !== null && levelMins < baselineMins) {
          return i;
        }
      }
      return null;
    }

    // Last strictly coarser level (> baselineMins)
    for (let i = config.levels.length - 1; i >= 0; i--) {
      const levelMins = parseDurationToMinutes(config.levels[i].slotDuration);
      if (levelMins !== null && levelMins > baselineMins) {
        return i;
      }
    }
    return null;
  }

  private resolveNearestBaselineIndex(configKey: string): number {
    const config = VIEW_ZOOM_CONFIG[configKey];
    const baseline = this.getBaselineSlotOptions();
    if (isMultiDayTimelineView(configKey) || !baseline?.slotDuration) {
      return config.defaultIndex;
    }
    const baselineMins = parseDurationToMinutes(baseline.slotDuration);
    if (baselineMins === null) {
      return config.defaultIndex;
    }
    let bestIdx = config.defaultIndex;
    let bestDiff = Number.POSITIVE_INFINITY;
    for (let i = 0; i < config.levels.length; i++) {
      const levelMins = parseDurationToMinutes(config.levels[i].slotDuration);
      if (levelMins === null) continue;
      const diff = Math.abs(levelMins - baselineMins);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  public resetZoom(options?: { keepMultiDayTimelineZoom?: boolean }): void {
    if (!options?.keepMultiDayTimelineZoom) {
      this.zoomIndexByView = {};
      return;
    }
    delete this.zoomIndexByView.timeGrid;
    delete this.zoomIndexByView.resourceTimeline;
  }

  public handleWheelZoom(event: WheelEvent): void {
    const fullCalendarView = this.ctx.fullCalendarView;
    if (!fullCalendarView || !(event.ctrlKey || event.metaKey)) {
      return;
    }

    const viewType = fullCalendarView.view.type;
    const configKey = this.findBestZoomConfigKey(viewType);

    if (!configKey) {
      return; // This view type doesn't support zooming.
    }

    event.preventDefault();
    this.stepZoom(event.deltaY < 0 ? 1 : -1);
  }

  public stepZoom(direction: 1 | -1): boolean {
    const fullCalendarView = this.ctx.fullCalendarView;
    if (!fullCalendarView) {
      return false;
    }

    const viewType = fullCalendarView.view.type;
    const configKey = this.findBestZoomConfigKey(viewType);
    if (!configKey) {
      return false;
    }

    const config = VIEW_ZOOM_CONFIG[configKey];
    const maxZoom = config.levels.length - 1;
    const storedZoom = this.zoomIndexByView[configKey];

    let newIndex: number;
    if (storedZoom === undefined) {
      const target = this.resolveDirectionalStartIndex(configKey, direction);
      if (target === null) {
        return true;
      }
      newIndex = target;
    } else {
      newIndex = storedZoom;
      if (direction === 1 && storedZoom < maxZoom) {
        newIndex++;
      } else if (direction === -1 && storedZoom > 0) {
        newIndex--;
      }
    }

    if (newIndex !== storedZoom) {
      this.zoomIndexByView[configKey] = newIndex;
      const newZoomLevels = config.levels[newIndex];
      this.applyResolvedSlotOptions(viewType, newZoomLevels);
    }
    return true;
  }

  public applyZoomForView(viewType: string): void {
    const configKey = this.findBestZoomConfigKey(viewType);
    if (configKey) {
      const config = VIEW_ZOOM_CONFIG[configKey];
      const storedIndex = this.zoomIndexByView[configKey];
      const zoomOverride = storedIndex !== undefined ? config.levels[storedIndex] : undefined;
      this.applyResolvedSlotOptions(viewType, zoomOverride);
      return;
    }
    this.applyResolvedSlotOptions(viewType, undefined);
  }

  public handleTouchStart(event: TouchEvent): void {
    const fullCalendarView = this.ctx.fullCalendarView;
    if (!fullCalendarView || event.touches.length !== 2) {
      this.isPinching = false;
      return;
    }

    const viewType = fullCalendarView.view.type;
    if (!isMultiDayTimeGridPinchZoomSupported(viewType)) {
      return;
    }

    const configKey = this.findBestZoomConfigKey(viewType);
    if (!configKey) {
      return;
    }

    this.currentConfigKey = configKey;
    this.touchStartFromBaseline = this.zoomIndexByView[configKey] === undefined;
    this.touchStartZoomIndex =
      this.zoomIndexByView[configKey] ?? this.resolveNearestBaselineIndex(configKey);

    const t1 = event.touches[0];
    const t2 = event.touches[1];
    const dx = t2.clientX - t1.clientX;
    const dy = t2.clientY - t1.clientY;
    this.touchStartDistance = Math.sqrt(dx * dx + dy * dy);
    this.isPinching = this.touchStartDistance > 10;
  }

  public handleTouchMove(event: TouchEvent): void {
    if (!this.isPinching || event.touches.length !== 2 || !this.currentConfigKey) {
      return;
    }

    const fullCalendarView = this.ctx.fullCalendarView;
    if (!fullCalendarView) {
      return;
    }

    // Prevent default scroll/zoom behaviors on the device
    event.preventDefault();

    const t1 = event.touches[0];
    const t2 = event.touches[1];
    const dx = t2.clientX - t1.clientX;
    const dy = t2.clientY - t1.clientY;
    const currentDistance = Math.sqrt(dx * dx + dy * dy);

    const config = VIEW_ZOOM_CONFIG[this.currentConfigKey];
    const maxZoom = config.levels.length - 1;

    // Threshold for changing zoom level (in pixels of pinch distance)
    const threshold = 50;
    const deltaDistance = currentDistance - this.touchStartDistance;
    const steps = Math.round(deltaDistance / threshold);

    const currentIndex = this.zoomIndexByView[this.currentConfigKey];
    if (steps === 0 && currentIndex === undefined) {
      return;
    }

    let newIndex: number;
    if (this.touchStartFromBaseline && currentIndex === undefined) {
      const dir: 1 | -1 = steps > 0 ? 1 : -1;
      const firstStep = this.resolveDirectionalStartIndex(this.currentConfigKey, dir);
      if (firstStep === null) {
        return;
      }
      newIndex = firstStep + (steps - dir);
      this.touchStartZoomIndex = firstStep - dir;
      this.touchStartFromBaseline = false;
    } else {
      newIndex = this.touchStartZoomIndex + steps;
    }

    if (newIndex < 0) {
      newIndex = 0;
    } else if (newIndex > maxZoom) {
      newIndex = maxZoom;
    }

    if (newIndex !== currentIndex) {
      this.zoomIndexByView[this.currentConfigKey] = newIndex;
      const newZoomLevels = config.levels[newIndex];
      this.applyResolvedSlotOptions(fullCalendarView.view.type, newZoomLevels);
    }
  }

  public handleTouchEnd(event: TouchEvent): void {
    if (event.touches.length < 2) {
      this.isPinching = false;
      this.touchStartFromBaseline = false;
      this.currentConfigKey = null;
    }
  }
}
