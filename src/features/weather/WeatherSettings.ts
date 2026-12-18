/**
 * @file WeatherSettings.ts
 * @brief Renders the weather settings section of the plugin settings tab.
 * @license See LICENSE.md
 */

import { Setting } from 'obsidian';
import { PluginState } from '../../core/PluginState';
import FullCalendarPlugin from '../../main';
import { WeatherSettingsModal } from './WeatherSettingsModal';
import { t } from '../i18n/i18n';
import { createDescWithDocs } from '../../ui/settings/docsLinks';
import {
  appendStatusBadge,
  attachSearchKeywords,
  updateStatusBadge,
  type StatusTone
} from '../../ui/settings/settingUiHelpers';

function getWeatherStatus(): { text: string; tone: StatusTone } {
  const currentSettings = PluginState.getSettings();
  if (!currentSettings) {
    return { text: t('settings.weather.status.noLocation'), tone: 'warning' };
  }

  if (currentSettings.weatherHide) {
    return { text: t('settings.weather.status.hidden'), tone: 'muted' };
  }

  if (
    currentSettings.weatherLatitude !== null &&
    currentSettings.weatherLatitude !== undefined &&
    currentSettings.weatherLongitude !== null &&
    currentSettings.weatherLongitude !== undefined &&
    typeof currentSettings.weatherLatitude === 'number' &&
    typeof currentSettings.weatherLongitude === 'number'
  ) {
    const modeText =
      currentSettings.weatherInputMode === 'coords'
        ? t('settings.weather.modal.inputMode.coords')
        : currentSettings.weatherCity || t('settings.weather.status.cityFallback');
    return {
      text: t('settings.weather.status.enabled', {
        mode: modeText,
        latitude: currentSettings.weatherLatitude.toFixed(4),
        longitude: currentSettings.weatherLongitude.toFixed(4)
      }),
      tone: 'success'
    };
  }

  return { text: t('settings.weather.status.noLocation'), tone: 'warning' };
}

export function renderWeatherSettings(
  containerEl: HTMLElement,
  plugin: FullCalendarPlugin,
  rerender: () => void
): void {
  const weatherSetting = new Setting(containerEl)
    .setName(t('settings.weather.label'))
    .setDesc(
      createDescWithDocs(t('settings.weather.description'), [
        { text: t('global.docs.weatherGuide'), path: 'user/features/weather/' }
      ])
    )
    .addToggle(toggle => {
      toggle
        .setValue(!(PluginState.getSettings().weatherHide ?? false))
        .onChange(async showWeather => {
          PluginState.getSettings().weatherHide = !showWeather;
          await PluginState.saveSettings();
          const nextStatus = getWeatherStatus();
          updateStatusBadge(statusBadgeEl, nextStatus.text, nextStatus.tone);
        });
    })
    .addExtraButton(button => {
      button
        .setIcon('gear')
        .setTooltip(t('settings.weather.configTooltip'))
        .onClick(() => {
          new WeatherSettingsModal(plugin, () => {
            const nextStatus = getWeatherStatus();
            updateStatusBadge(statusBadgeEl, nextStatus.text, nextStatus.tone);
            rerender();
          }).open();
        });
    });

  const initialStatus = getWeatherStatus();
  const statusBadgeEl = appendStatusBadge(weatherSetting, initialStatus.text, initialStatus.tone);

  attachSearchKeywords(weatherSetting, [
    'weather',
    'forecast',
    'celsius',
    'fahrenheit',
    'temperature',
    'city',
    'latitude',
    'longitude',
    'coordinates',
    'open-meteo'
  ]);
}
