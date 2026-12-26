import { App } from 'obsidian';
import { Calendar } from '@fullcalendar/core';
import FullCalendarPlugin from '../../main';
import { ViewEnhancer } from '../../core/ViewEnhancer';

export interface ViewContext {
  plugin: FullCalendarPlugin;
  app: App;
  containerEl: HTMLElement;
  contentEl: HTMLElement;
  inSidebar: boolean;
  readonly isMounting?: boolean;
  readonly isUnloaded?: boolean;

  get fullCalendarView(): Calendar | null;
  get viewEnhancer(): ViewEnhancer | null;

  // Method to trigger a full re-render (onOpen)
  refreshView(): Promise<void>;
  refreshEventSources?(): void;

  // Optional baseline slot & zoom hooks (implemented by CalendarView)
  getBaselineSlotOptions?: () => {
    slotDuration?: string;
    slotLabelInterval?: string;
    snapDuration?: string;
  } | null;
  resetZoom?: (options?: { keepMultiDayTimelineZoom?: boolean }) => void;
  applyZoomForCurrentView?: () => void;
}
