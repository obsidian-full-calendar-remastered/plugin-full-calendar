/**
 * @file calendarWeather.ts
 * @brief Weather forecast fetching and header/cell weather DOM injection for the calendar.
 *
 * @license See LICENSE.md
 */

import { activeDocument, type App } from 'obsidian';
import { t } from '../../../../features/i18n/i18n';
import { PluginState } from '../../../../core/PluginState';
import {
  fetchWeatherForecast,
  type WeatherInfo,
  formatTempRange,
  addDaysToIsoDate
} from '../../../../features/weather/Weather';
import { WeatherDetailModal } from '../../../../features/weather/WeatherDetailModal';
import { resolveEffectiveTimezone } from '../../../../features/timezone/Timezone';
import { getNowInTimezone } from '../../../../features/common/date/DateAnchorResolver';
import type { ExtraRenderProps } from './calendar';
import { getCalendarDayForElement, getCalendarDayFromRangeString } from './calendarDays';

/** How far around today the forecast API is queried, in days. */
const FORECAST_DAYS_BEFORE_TODAY = 3;
const FORECAST_DAYS_AFTER_TODAY = 14;

export function createWeatherDecorator(
  containerEl: HTMLElement,
  settings?: ExtraRenderProps
): {
  handleDayHeaderDidMount: (arg: { el: HTMLElement; view: { type: string } }) => void;
  handleDayCellDidMount: (arg: { el: HTMLElement }) => void;
  handleViewChangeAndFetchWeather: (range: { startStr: string; endStr: string }) => Promise<void>;
} {
  let pendingHeaders: { dateStr: string; el: HTMLElement }[] = [];
  let pendingCells: { dateStr: string; el: HTMLElement }[] = [];
  let activeForecast: Record<string, WeatherInfo> | null = null;

  const injectHeaderWeather = (el: HTMLElement, dateStr: string, data: WeatherInfo) => {
    if (el.querySelector('.ofc-weather-panel')) {
      return;
    }

    const currentSettings = PluginState.getSettings();
    const unit = currentSettings?.weatherUnit === 'F' ? 'F' : 'C';

    const innerEl = el.querySelector('.fc-scrollgrid-sync-inner') || el;
    const panelEl = innerEl.createDiv({ cls: 'ofc-weather-panel' });

    const emojiTempEl = panelEl.createDiv({ cls: 'ofc-weather-emoji-temp' });
    emojiTempEl.createSpan({ cls: 'ofc-weather-emoji' }).setText(data.emoji);
    emojiTempEl
      .createSpan({ cls: 'ofc-weather-temp' })
      .setText(formatTempRange(data.minTemp, data.maxTemp, unit));

    panelEl.createDiv({ cls: 'ofc-weather-desc' }).setText(data.desc);

    panelEl.addEventListener('click', e => {
      e.stopPropagation();
      const doc = el?.ownerDocument || activeDocument;
      interface PopoutWindow {
        app: App;
      }
      const activeApp =
        (doc?.defaultView as unknown as PopoutWindow | null)?.app ||
        (window as unknown as PopoutWindow).app;
      if (activeApp) {
        new WeatherDetailModal(activeApp, dateStr, data).open();
      }
    });
  };

  const injectUnconfiguredHeaderWeather = (el: HTMLElement, isFirst: boolean) => {
    if (el.querySelector('.ofc-weather-panel')) {
      return;
    }

    const innerEl = el.querySelector('.fc-scrollgrid-sync-inner') || el;
    const panelEl = innerEl.createDiv({ cls: 'ofc-weather-panel is-unconfigured' });

    const emojiTempEl = panelEl.createDiv({ cls: 'ofc-weather-emoji-temp' });
    emojiTempEl.createSpan({ cls: 'ofc-weather-emoji' }).setText('🌤️❓');

    if (isFirst) {
      emojiTempEl.createSpan({ cls: 'ofc-weather-temp' }).setText(t('ui.weather.configure'));
      panelEl.createDiv({ cls: 'ofc-weather-desc' }).setText(t('ui.weather.setLocation'));
    } else {
      emojiTempEl.createSpan({ cls: 'ofc-weather-temp' }).setText(t('ui.weather.setup'));
      panelEl.createDiv({ cls: 'ofc-weather-desc' }).setText(t('ui.weather.clickToConfigure'));
    }

    panelEl.addEventListener('click', e => {
      e.stopPropagation();
      try {
        PluginState.openSettingsCategory('appearance');
        return;
      } catch {
        // Fallback when PluginState settings callback is not registered
      }
      const doc = el?.ownerDocument || activeDocument;
      interface ObsidianAppWindow {
        app: App & { setting?: { open: () => void; openTabById: (id: string) => void } };
      }
      const activeApp =
        (doc?.defaultView as unknown as ObsidianAppWindow | null)?.app ||
        (window as unknown as ObsidianAppWindow).app;
      if (activeApp && activeApp.setting) {
        activeApp.setting.open();
        activeApp.setting.openTabById('full-calendar-remastered');
      }
    });
  };

  const injectCellWeather = (el: HTMLElement, dateStr: string, data: WeatherInfo) => {
    const topEl = el.querySelector('.fc-daygrid-day-top');
    if (!topEl) return;

    if (topEl.querySelector('.ofc-weather-month-emoji')) {
      return;
    }

    const emojiEl = topEl.createSpan({ cls: 'ofc-weather-month-emoji' });
    emojiEl.setText(data.emoji);

    emojiEl.addEventListener('click', e => {
      e.stopPropagation();
      const doc = el?.ownerDocument || activeDocument;
      interface PopoutWindow {
        app: App;
      }
      const activeApp =
        (doc?.defaultView as unknown as PopoutWindow | null)?.app ||
        (window as unknown as PopoutWindow).app;
      if (activeApp) {
        new WeatherDetailModal(activeApp, dateStr, data).open();
      }
    });

    emojiEl.addEventListener('mousedown', e => {
      e.stopPropagation();
    });
    emojiEl.addEventListener('pointerdown', e => {
      e.stopPropagation();
    });
  };

  const handleViewChangeAndFetchWeather = async (range: { startStr: string; endStr: string }) => {
    const pluginSettings = PluginState.getSettings();
    if (settings?.weatherHide || pluginSettings.weatherHide) {
      pendingHeaders = [];
      pendingCells = [];
      return;
    }

    if (pluginSettings.weatherLatitude === null || pluginSettings.weatherLongitude === null) {
      pendingHeaders = [];
      pendingCells = [];
      return;
    }

    const latitude = pluginSettings.weatherLatitude ?? 50.088;
    const longitude = pluginSettings.weatherLongitude ?? 14.4208;

    // Days are compared as `YYYY-MM-DD` strings in the calendar's display timezone, the same
    // keys FullCalendar writes on each day element (`data-date`).
    const viewStart = getCalendarDayFromRangeString(range.startStr);
    const viewEnd = addDaysToIsoDate(getCalendarDayFromRangeString(range.endStr), -1);
    const today = getNowInTimezone(resolveEffectiveTimezone(settings?.timeZone)).toISODate();
    if (!today) return;
    const windowStart = addDaysToIsoDate(today, -FORECAST_DAYS_BEFORE_TODAY);
    const windowEnd = addDaysToIsoDate(today, FORECAST_DAYS_AFTER_TODAY);

    const startStr = viewStart < windowStart ? windowStart : viewStart;
    const endStr = viewEnd > windowEnd ? windowEnd : viewEnd;
    if (startStr > endStr) {
      return;
    }

    const forecast = await fetchWeatherForecast(latitude, longitude, startStr, endStr);

    if (forecast) {
      activeForecast = forecast;

      pendingHeaders.forEach(({ dateStr, el }) => {
        if (forecast[dateStr]) {
          injectHeaderWeather(el, dateStr, forecast[dateStr]);
        }
      });
      pendingHeaders = [];

      pendingCells.forEach(({ dateStr, el }) => {
        if (forecast[dateStr]) {
          injectCellWeather(el, dateStr, forecast[dateStr]);
        }
      });
      pendingCells = [];
    }
  };

  const handleDayHeaderDidMount = (arg: { el: HTMLElement; view: { type: string } }) => {
    const pluginSettings = PluginState.getSettings();
    if (settings?.weatherHide || pluginSettings.weatherHide) {
      return;
    }
    const dateStr = getCalendarDayForElement(arg.el);
    if (!dateStr) {
      return;
    }
    const isUnconfigured =
      pluginSettings.weatherLatitude === null || pluginSettings.weatherLongitude === null;
    if (isUnconfigured) {
      const isFirst = pendingHeaders.length === 0;
      pendingHeaders.push({ dateStr, el: arg.el });
      injectUnconfiguredHeaderWeather(arg.el, isFirst);
      return;
    }
    if (activeForecast && activeForecast[dateStr]) {
      injectHeaderWeather(arg.el, dateStr, activeForecast[dateStr]);
    } else {
      pendingHeaders.push({ dateStr, el: arg.el });
    }
  };

  const handleDayCellDidMount = (arg: { el: HTMLElement }) => {
    const pluginSettings = PluginState.getSettings();
    if (
      settings?.weatherHide ||
      pluginSettings.weatherHide ||
      pluginSettings.weatherLatitude === null ||
      pluginSettings.weatherLongitude === null
    ) {
      return;
    }
    const dateStr = getCalendarDayForElement(arg.el);
    if (!dateStr) {
      return;
    }
    if (activeForecast && activeForecast[dateStr]) {
      injectCellWeather(arg.el, dateStr, activeForecast[dateStr]);
    } else {
      pendingCells.push({ dateStr, el: arg.el });
    }
  };

  return {
    handleDayHeaderDidMount,
    handleDayCellDidMount,
    handleViewChangeAndFetchWeather
  };
}
