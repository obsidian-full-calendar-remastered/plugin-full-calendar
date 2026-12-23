import { ISidebarModule, SidebarContext } from '../types';
import { t } from '../../i18n/i18n';
import { PluginState } from '../../../core/PluginState';
import { CollapsibleSection } from '../components/CollapsibleSection';
import { SidebarStateStore } from '../SidebarStateStore';
import {
  fetchWeatherForecast,
  formatTemp,
  HourlyForecast,
  WeatherInfo
} from '../../weather/Weather';
import { OFCEvent } from '../../../types';
import { resolveEventBaseColor } from '../../../core/interop';
import {
  createTitleFilterPredicate,
  getActiveWorkspaceTitleFilter
} from '../../workspaces/titleFilter';

interface UpcomingItem {
  id: string;
  title: string;
  start: Date;
  end: Date | null;
  allDay: boolean;
  calendarId?: string;
  location?: string;
  sourceEvent: OFCEvent;
}

export class UpNextWeatherModule implements ISidebarModule {
  public readonly id = 'up-next';
  public readonly title = 'Up Next';
  public readonly icon = 'clock';
  public readonly defaultCollapsed = false;

  private context!: SidebarContext;
  private section!: CollapsibleSection;
  private store!: SidebarStateStore;
  private listEl!: HTMLElement;
  private weatherData: Record<string, WeatherInfo> | null = null;
  private weatherFetchPromise: Promise<void> | null = null;
  private timeTickListener: (() => void) | null = null;
  private isDestroyed = false;
  private refreshSeq = 0;

  constructor(store: SidebarStateStore) {
    this.store = store;
  }

  private formatLocalISODate(d: Date): string {
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  public mount(containerEl: HTMLElement, context: SidebarContext): void {
    this.isDestroyed = false;
    this.context = context;

    this.section = new CollapsibleSection(containerEl, {
      id: this.id,
      title: this.title,
      icon: this.icon,
      store: this.store,
      defaultCollapsed: this.defaultCollapsed
    });

    const bodyEl = this.section.getBodyEl();
    this.listEl = bodyEl.createDiv({ cls: 'ofc-upnext-list' });

    try {
      const cache = PluginState.getCache() as unknown as
        { on?: (eventType: 'time-tick', cb: () => void) => () => void } | null | undefined;
      if (typeof cache?.on === 'function') {
        this.timeTickListener = cache.on('time-tick', () => {
          if (!this.isDestroyed) {
            void this.refreshData();
          }
        });
      }
    } catch {
      // EventCache not initialized yet
    }

    void this.refreshData();
  }

  public onCacheUpdate(): void {
    void this.refreshData();
  }

  public onDateChange(): void {
    void this.refreshData();
  }

  private async refreshData(): Promise<void> {
    if (this.isDestroyed || !this.listEl) return;

    const seq = ++this.refreshSeq;
    const initialItems = this.getUpcomingItems();
    this.section.setBadge(initialItems.length > 0 ? String(initialItems.length) : null);
    this.renderItems(initialItems);

    await this.ensureWeatherData();
    if (this.isDestroyed || seq !== this.refreshSeq || !this.listEl) {
      return;
    }

    const latestItems = this.getUpcomingItems();
    this.section.setBadge(latestItems.length > 0 ? String(latestItems.length) : null);
    this.renderItems(latestItems);
  }

  private getUpcomingItems(): UpcomingItem[] {
    const items: UpcomingItem[] = [];
    try {
      const cache = PluginState.getCache();
      if (!cache) return items;

      const now = new Date();
      const endOfWindow = new Date(now.getTime() + 24 * 60 * 60 * 1000); // Next 24 hours
      const includeByTitle = createTitleFilterPredicate(
        undefined,
        getActiveWorkspaceTitleFilter(PluginState.getSettings())
      );

      // 1. Try occurrences from time engine
      try {
        const occurrences = cache.getOccurrenceCache();
        if (occurrences && occurrences.length > 0) {
          occurrences.forEach(occ => {
            if (includeByTitle && !includeByTitle(occ.event)) return;
            const startDate = occ.start.toJSDate();
            const endDate = occ.end.toJSDate();

            if (endDate < now) return;
            if (startDate > endOfWindow) return;

            const calendarId = cache.store.getEventDetails(occ.id)?.calendarId;

            items.push({
              id: occ.id,
              title: occ.event.title,
              start: startDate,
              end: endDate,
              allDay: Boolean(occ.event.allDay),
              calendarId,
              location: occ.event.location,
              sourceEvent: occ.event
            });
          });
        }
      } catch {
        // Fallback to store if occurrences not yet populated
      }

      // 2. If occurrences aren't built yet (e.g. cold cache in tests), scan store single events
      if (items.length === 0 && !cache.initialized && cache.store) {
        const rawEvents = cache.store.getAllEvents();
        rawEvents.forEach(item => {
          const ev = item.event;
          if (ev.type !== 'single' || !ev.date || !ev.title) return;
          if (includeByTitle && !includeByTitle(ev)) return;

          const normalizeTime = (timeStr: string) =>
            timeStr.split(':').length >= 3 ? timeStr : `${timeStr}:00`;
          const dateStr =
            ev.allDay || !ev.startTime
              ? `${ev.date}T00:00:00`
              : `${ev.date}T${normalizeTime(ev.startTime)}`;
          const startDate = new Date(dateStr);
          if (isNaN(startDate.getTime())) return;

          const endDate = ev.allDay
            ? new Date(`${ev.endDate || ev.date}T23:59:59`)
            : ev.endTime
              ? new Date(`${ev.endDate || ev.date}T${normalizeTime(ev.endTime)}`)
              : new Date(startDate.getTime() + 60 * 60 * 1000);

          if (endDate < now || startDate > endOfWindow) return;

          items.push({
            id: item.id || ev.id || `${ev.title}_${ev.date}`,
            title: ev.title,
            start: startDate,
            end: endDate,
            allDay: Boolean(ev.allDay),
            calendarId: item.calendarId,
            location: ev.location,
            sourceEvent: ev
          });
        });
      }

      // Sort chronologically
      items.sort((a, b) => a.start.getTime() - b.start.getTime());
    } catch {
      // Return empty gracefully
    }

    return items.slice(0, 5); // Display top 5 upcoming items
  }

  private async ensureWeatherData(): Promise<void> {
    const settings = PluginState.getSettings();
    const { weatherHide, weatherLatitude, weatherLongitude } = settings;
    if (weatherHide) {
      this.weatherData = null;
      return;
    }
    if (
      weatherLatitude === null ||
      weatherLatitude === undefined ||
      weatherLongitude === null ||
      weatherLongitude === undefined
    ) {
      return;
    }

    if (this.weatherFetchPromise) {
      await this.weatherFetchPromise;
      return;
    }

    const fetchPromise = (async () => {
      try {
        const now = new Date();
        const todayStr = this.formatLocalISODate(now);
        const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
        const tomorrowStr = this.formatLocalISODate(tomorrow);

        const data = await fetchWeatherForecast(
          weatherLatitude,
          weatherLongitude,
          todayStr,
          tomorrowStr
        );
        if (data) {
          this.weatherData = data;
        }
      } catch {
        // Weather failure is non-blocking
      } finally {
        this.weatherFetchPromise = null;
      }
    })();

    this.weatherFetchPromise = fetchPromise;
    await fetchPromise;
  }

  private renderItems(items: UpcomingItem[]): void {
    this.listEl.empty();

    if (items.length === 0) {
      const emptyEl = this.listEl.createDiv({ cls: 'ofc-upnext-empty' });
      emptyEl.createSpan({ text: t('ui.sidebar.noUpcomingToday') });
      return;
    }

    const now = new Date();
    const settings = PluginState.getSettings();
    const unit = settings.weatherUnit || 'C';

    items.forEach(item => {
      const card = this.listEl.createDiv({ cls: 'ofc-upnext-card' });

      // Left accent color bar based on per-event color -> category color -> calendar color
      const colorBar = card.createDiv({ cls: 'ofc-upnext-color-indicator' });
      const calColor = item.calendarId
        ? settings.calendarSources.find(c => c.id === item.calendarId)?.color
        : undefined;
      const barColor = resolveEventBaseColor(item.sourceEvent, calColor, settings);
      if (barColor) {
        colorBar.style.backgroundColor = barColor;
      }

      const contentBox = card.createDiv({ cls: 'ofc-upnext-content' });

      // Title & Status
      const topRow = contentBox.createDiv({ cls: 'ofc-upnext-top-row' });
      const titleEl = topRow.createSpan({ cls: 'ofc-upnext-title', text: item.title });
      titleEl.setAttribute('title', item.title);

      // Relative timing pill
      const timePill = topRow.createSpan({ cls: 'ofc-upnext-time-pill' });
      const diffMins = Math.round((item.start.getTime() - now.getTime()) / 60000);

      if (item.allDay) {
        timePill.setText(t('ui.sidebar.allDay'));
      } else if (diffMins <= 0 && (!item.end || item.end > now)) {
        timePill.setText(t('ui.sidebar.now'));
        timePill.addClass('is-ongoing');
      } else if (diffMins > 0 && diffMins < 60) {
        timePill.setText(t('ui.sidebar.inMinutes', { minutes: diffMins }));
        timePill.addClass('is-soon');
      } else {
        timePill.setText(this.formatTime(item.start));
      }

      // Bottom Row: Time details & Weather
      const bottomRow = contentBox.createDiv({ cls: 'ofc-upnext-bottom-row' });
      const timeRangeText = item.allDay
        ? t('ui.sidebar.allDay')
        : `${this.formatTime(item.start)}${item.end ? ` - ${this.formatTime(item.end)}` : ''}`;
      bottomRow.createSpan({ cls: 'ofc-upnext-time-range', text: timeRangeText });

      // Weather forecast for this event time
      const forecast = this.getHourlyWeatherForDate(item.start);
      if (forecast) {
        const weatherChip = bottomRow.createSpan({ cls: 'ofc-upnext-weather-chip' });
        weatherChip.createSpan({ cls: 'ofc-upnext-weather-emoji', text: forecast.emoji });
        weatherChip.createSpan({
          cls: 'ofc-upnext-weather-temp',
          text: formatTemp(forecast.temp, unit)
        });

        if (forecast.precipProb > 40) {
          const rainWarn = weatherChip.createSpan({
            cls: 'ofc-upnext-weather-rain-warn',
            text: `🌧️ ${forecast.precipProb}%`
          });
          rainWarn.setAttribute(
            'title',
            t('ui.weather.precipitationProbability', { percent: forecast.precipProb })
          );
        }
      }

      // Card click / keyboard interaction: jumps to date and highlights
      card.setAttribute('role', 'button');
      card.setAttribute('tabindex', '0');
      card.addEventListener('click', () => {
        this.context.gotoDate(item.start);
      });
      card.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          this.context.gotoDate(item.start);
        }
      });
    });
  }

  private formatTime(d: Date): string {
    const is24h = PluginState.getSettings().timeFormat24h;
    if (is24h) {
      return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
    }
    const h = d.getHours() % 12 || 12;
    const m = d.getMinutes().toString().padStart(2, '0');
    const ampm = d.getHours() >= 12 ? 'pm' : 'am';
    return `${h}:${m}${ampm}`;
  }

  private getHourlyWeatherForDate(date: Date): HourlyForecast | null {
    if (!this.weatherData || PluginState.getSettings().weatherHide) return null;

    const dateStr = this.formatLocalISODate(date);
    const dayData = this.weatherData[dateStr];
    if (!dayData || !dayData.hourly || dayData.hourly.length === 0) return null;

    const targetHour = date.getHours();
    // HourlyForecast.time may be "HH:mm" or "YYYY-MM-DDTHH:mm"
    const matched = dayData.hourly.find(h => {
      const timePart = h.time.includes('T') ? h.time.split('T')[1] : h.time;
      const matchHour = parseInt(timePart?.split(':')[0] || '-1', 10);
      return matchHour === targetHour;
    });

    return matched || dayData.hourly[0] || null;
  }

  public setCollapsed(collapsed: boolean): void {
    this.section.setCollapsed(collapsed);
  }

  public isCollapsed(): boolean {
    return this.section.getIsCollapsed();
  }

  public destroy(): void {
    this.isDestroyed = true;
    this.refreshSeq++;
    if (this.timeTickListener) {
      const cache = PluginState.getCache() as
        { off?: (eventType: 'time-tick', cb: () => void) => void } | null | undefined;
      cache?.off?.('time-tick', this.timeTickListener);
      this.timeTickListener = null;
    }
    this.section.destroy();
  }
}
