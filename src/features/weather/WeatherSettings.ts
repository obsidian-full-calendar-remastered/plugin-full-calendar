/**
 * @file WeatherSettings.ts
 * @brief Renders the weather settings section and configuration modal content.
 * @license See LICENSE.md
 */

import { Setting } from 'obsidian';
import { PluginState } from '../../core/PluginState';
import FullCalendarPlugin from '../../main';
import { geocodeCity } from './Weather';
import { t } from '../i18n/i18n';
import { createDescWithDocs } from '../../ui/settings/docsLinks';
import { SettingsModal } from '../../ui/modals/SettingsModal';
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

function createCoordinateSetting(
  parent: HTMLElement,
  nameKey: string,
  descKey: string,
  placeholderKey: string,
  settingField: 'weatherLatitude' | 'weatherLongitude',
  onChange: () => void
): void {
  new Setting(parent)
    .setName(t(nameKey))
    .setDesc(t(descKey))
    .addText(text => {
      const initialVal = PluginState.getSettings()[settingField];
      text
        .setPlaceholder(t(placeholderKey))
        .setValue(initialVal !== null && initialVal !== undefined ? String(initialVal) : '')
        .onChange(val => {
          const freshSettings = PluginState.getSettings();
          const parsed = parseFloat(val);
          if (!isNaN(parsed)) {
            freshSettings[settingField] = parsed;
            void PluginState.saveSettings(false);
          } else if (!val.trim()) {
            freshSettings[settingField] = null;
            void PluginState.saveSettings(false);
          }
        });

      text.inputEl.addEventListener('blur', () => {
        void (async () => {
          await PluginState.saveSettings();
          onChange();
        })();
      });
    });
}

async function resolveCityCoordinates(
  cityVal: string,
  updateStatusText: () => void,
  onChange: () => void
): Promise<void> {
  try {
    const coords = cityVal.trim() ? await geocodeCity(cityVal) : null;
    const activeSettings = PluginState.getSettings();
    if (
      activeSettings &&
      activeSettings.weatherInputMode === 'city' &&
      activeSettings.weatherCity === cityVal
    ) {
      if (coords) {
        activeSettings.weatherLatitude = coords.latitude;
        activeSettings.weatherLongitude = coords.longitude;
      } else {
        activeSettings.weatherLatitude = null;
        activeSettings.weatherLongitude = null;
      }
      updateStatusText();
      await PluginState.saveSettings();
      onChange();
    }
  } catch (e) {
    console.error('Weather geocoding failed', e);
    const activeSettings = PluginState.getSettings();
    if (
      activeSettings &&
      activeSettings.weatherInputMode === 'city' &&
      activeSettings.weatherCity === cityVal
    ) {
      activeSettings.weatherLatitude = null;
      activeSettings.weatherLongitude = null;
      updateStatusText();
      await PluginState.saveSettings();
      onChange();
    }
  }
}

export function renderWeatherSettingsContent(
  contentEl: HTMLElement,
  onChange: () => void
): () => void {
  let debounceTimeout: number | null = null;
  const clearPendingDebounce = () => {
    if (debounceTimeout !== null) {
      window.clearTimeout(debounceTimeout);
      debounceTimeout = null;
    }
  };

  new Setting(contentEl)
    .setName(t('settings.weather.modal.hideToggle.label'))
    .setDesc(
      createDescWithDocs(t('settings.weather.modal.hideToggle.description'), [
        {
          text: t('global.docs.weatherGuide'),
          path: 'user/features/weather/#step-4-hideshow-control'
        }
      ])
    )
    .addToggle(toggle => {
      toggle.setValue(PluginState.getSettings().weatherHide ?? false).onChange(async value => {
        PluginState.getSettings().weatherHide = value;
        await PluginState.saveSettings();
        onChange();
      });
    });

  new Setting(contentEl)
    .setName(t('settings.weather.modal.unit.label'))
    .setDesc(
      createDescWithDocs(t('settings.weather.modal.unit.description'), [
        {
          text: t('global.docs.weatherGuide'),
          path: 'user/features/weather/#step-3-set-temperature-unit'
        }
      ])
    )
    .addDropdown(dropdown => {
      dropdown
        .addOption('C', t('settings.weather.modal.unit.celsius'))
        .addOption('F', t('settings.weather.modal.unit.fahrenheit'))
        .setValue(PluginState.getSettings().weatherUnit || 'C')
        .onChange(async value => {
          PluginState.getSettings().weatherUnit = value as 'C' | 'F';
          await PluginState.saveSettings();
          onChange();
        });
    });

  const dynamicContainer = contentEl.createDiv();

  const renderDynamicSettings = () => {
    dynamicContainer.empty();
    const currentMode = PluginState.getSettings().weatherInputMode || 'city';

    if (currentMode === 'coords') {
      createCoordinateSetting(
        dynamicContainer,
        'settings.weather.modal.latitude.label',
        'settings.weather.modal.latitude.description',
        'settings.weather.modal.latitude.placeholder',
        'weatherLatitude',
        onChange
      );
      createCoordinateSetting(
        dynamicContainer,
        'settings.weather.modal.longitude.label',
        'settings.weather.modal.longitude.description',
        'settings.weather.modal.longitude.placeholder',
        'weatherLongitude',
        onChange
      );
      return;
    }

    const weatherSetting = new Setting(dynamicContainer)
      .setName(t('settings.weather.modal.city.label'))
      .setDesc(t('settings.weather.modal.city.description'));

    const statusParent = weatherSetting.descEl || weatherSetting.settingEl;
    const statusEl = statusParent.createDiv({ cls: 'ofc-weather-status' });

    const updateStatusText = () => {
      const activeSettings = PluginState.getSettings();
      if (!activeSettings) return;

      if (
        activeSettings.weatherLatitude !== null &&
        activeSettings.weatherLatitude !== undefined &&
        activeSettings.weatherLongitude !== null &&
        activeSettings.weatherLongitude !== undefined &&
        typeof activeSettings.weatherLatitude === 'number' &&
        typeof activeSettings.weatherLongitude === 'number'
      ) {
        statusEl.setText(
          t('settings.weather.modal.city.status.resolved', {
            latitude: activeSettings.weatherLatitude.toFixed(4),
            longitude: activeSettings.weatherLongitude.toFixed(4)
          })
        );
        statusEl.className = 'ofc-weather-status is-success';
      } else if (activeSettings.weatherCity) {
        statusEl.setText(t('settings.weather.modal.city.status.unresolved'));
        statusEl.className = 'ofc-weather-status is-warning';
      } else {
        statusEl.setText(t('settings.weather.modal.city.status.empty'));
        statusEl.className = 'ofc-weather-status is-muted';
      }
    };
    updateStatusText();

    weatherSetting.addText(text => {
      text
        .setPlaceholder(t('settings.weather.modal.city.placeholder'))
        .setValue(PluginState.getSettings().weatherCity || '')
        .onChange(val => {
          PluginState.getSettings().weatherCity = val;
          void PluginState.saveSettings();
          clearPendingDebounce();

          if (!val.trim()) {
            PluginState.getSettings().weatherLatitude = null;
            PluginState.getSettings().weatherLongitude = null;
            updateStatusText();
            void PluginState.saveSettings();
            onChange();
            return;
          }

          statusEl.setText(t('settings.weather.modal.city.status.resolving'));
          statusEl.className = 'ofc-weather-status is-accent';

          debounceTimeout = window.setTimeout(() => {
            debounceTimeout = null;
            void resolveCityCoordinates(val, updateStatusText, onChange);
          }, 1000);
        });

      text.inputEl.addEventListener('blur', () => {
        const val = text.getValue();
        clearPendingDebounce();
        void resolveCityCoordinates(val, updateStatusText, onChange);
      });
    });
  };

  new Setting(contentEl)
    .setName(t('settings.weather.modal.inputMode.label'))
    .setDesc(
      createDescWithDocs(t('settings.weather.modal.inputMode.description'), [
        {
          text: t('global.docs.weatherGuide'),
          path: 'user/features/weather/#step-4-set-location'
        }
      ])
    )
    .addDropdown(dropdown => {
      dropdown
        .addOption('city', t('settings.weather.modal.inputMode.city'))
        .addOption('coords', t('settings.weather.modal.inputMode.coords'))
        .setValue(PluginState.getSettings().weatherInputMode || 'city')
        .onChange(async value => {
          clearPendingDebounce();
          PluginState.getSettings().weatherInputMode = value as 'city' | 'coords';
          await PluginState.saveSettings();
          renderDynamicSettings();
          onChange();
        });
    });

  contentEl.appendChild(dynamicContainer);
  renderDynamicSettings();

  return () => {
    clearPendingDebounce();
    dynamicContainer.empty();
  };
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
          let cleanup: (() => void) | null = null;
          SettingsModal.open(
            plugin.app,
            {
              title: t('settings.weather.modal.title'),
              onClose: () => cleanup?.()
            },
            contentEl => {
              cleanup = renderWeatherSettingsContent(contentEl, () => {
                const nextStatus = getWeatherStatus();
                updateStatusBadge(statusBadgeEl, nextStatus.text, nextStatus.tone);
                rerender();
              });
            }
          );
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
