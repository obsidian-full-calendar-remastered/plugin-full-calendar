/**
 * @file WeatherSettings.ts
 * @brief Renders the weather settings section and configuration modal content.
 * @license See LICENSE.md
 */

import { Setting } from 'obsidian';
import { showNotice } from '../../utils/showNotice';
import { PluginState } from '../../core/PluginState';
import { SettingsOps } from '../../core/settings';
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
      const [minBound, maxBound] = settingField === 'weatherLatitude' ? [-90, 90] : [-180, 180];
      text
        .setPlaceholder(t(placeholderKey))
        .setValue(initialVal !== null && initialVal !== undefined ? String(initialVal) : '')
        .onChange(val => {
          if (!val.trim()) {
            void PluginState.patchSettings([SettingsOps.set(settingField, null)], {
              immediate: false
            });
            return;
          }
          const parsed = Number(val);
          if (Number.isFinite(parsed) && parsed >= minBound && parsed <= maxBound) {
            void PluginState.patchSettings([SettingsOps.set(settingField, parsed)], {
              immediate: false
            });
          }
        });

      text.inputEl.addEventListener('blur', () => {
        const raw = text.getValue().trim();
        if (raw) {
          const parsed = Number(raw);
          if (!Number.isFinite(parsed) || parsed < minBound || parsed > maxBound) {
            const liveVal = PluginState.getSettings()[settingField];
            text.setValue(liveVal !== null && liveVal !== undefined ? String(liveVal) : '');
            showNotice(
              `Invalid coordinate. Expected a number between ${minBound} and ${maxBound}.`
            );
            return;
          }
        }
        void (async () => {
          await PluginState.flushDebouncedSave();
          onChange();
        })();
      });
    });
}

let geocodeRequestSeq = 0;

async function resolveCityCoordinates(
  cityVal: string,
  updateStatusText: () => void,
  onChange: () => void
): Promise<void> {
  const seq = ++geocodeRequestSeq;
  try {
    const coords = cityVal.trim() ? await geocodeCity(cityVal) : null;
    if (seq !== geocodeRequestSeq) {
      return;
    }
    const activeSettings = PluginState.getSettings();
    if (
      activeSettings &&
      activeSettings.weatherInputMode === 'city' &&
      activeSettings.weatherCity === cityVal
    ) {
      await PluginState.patchSettings([
        SettingsOps.set('weatherLatitude', coords ? coords.latitude : null),
        SettingsOps.set('weatherLongitude', coords ? coords.longitude : null)
      ]);
      updateStatusText();
      onChange();
    }
  } catch (e) {
    if (seq !== geocodeRequestSeq) {
      return;
    }
    console.error('Weather geocoding failed', e);
    const activeSettings = PluginState.getSettings();
    if (
      activeSettings &&
      activeSettings.weatherInputMode === 'city' &&
      activeSettings.weatherCity === cityVal
    ) {
      await PluginState.patchSettings([
        SettingsOps.set('weatherLatitude', null),
        SettingsOps.set('weatherLongitude', null)
      ]);
      updateStatusText();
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
        await PluginState.patchSettings([SettingsOps.set('weatherHide', value)]);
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
          await PluginState.patchSettings([SettingsOps.set('weatherUnit', value)]);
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
          clearPendingDebounce();

          if (!val.trim()) {
            void PluginState.patchSettings([
              SettingsOps.set('weatherCity', val),
              SettingsOps.set('weatherLatitude', null),
              SettingsOps.set('weatherLongitude', null)
            ]);
            updateStatusText();
            onChange();
            return;
          }

          const cityChanged = val !== PluginState.getSettings().weatherCity;
          void PluginState.patchSettings(
            cityChanged
              ? [
                  SettingsOps.set('weatherCity', val),
                  SettingsOps.set('weatherLatitude', null),
                  SettingsOps.set('weatherLongitude', null)
                ]
              : [SettingsOps.set('weatherCity', val)],
            { immediate: false }
          );
          statusEl.setText(t('settings.weather.modal.city.status.resolving'));
          statusEl.className = 'ofc-weather-status is-accent';

          debounceTimeout = window.setTimeout(() => {
            debounceTimeout = null;
            void resolveCityCoordinates(val, updateStatusText, onChange);
          }, 1000);
        });

      text.inputEl.addEventListener('blur', () => {
        const val = text.getValue();
        const cur = PluginState.getSettings();
        if (
          val.trim() &&
          cur.weatherCity === val &&
          typeof cur.weatherLatitude === 'number' &&
          typeof cur.weatherLongitude === 'number'
        ) {
          return;
        }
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
          await PluginState.patchSettings([SettingsOps.set('weatherInputMode', value)]);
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
          await PluginState.patchSettings([SettingsOps.set('weatherHide', !showWeather)]);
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
              onClose: () => {
                cleanup?.();
                void PluginState.flushDebouncedSave();
                rerender();
              }
            },
            contentEl => {
              cleanup = renderWeatherSettingsContent(contentEl, () => {
                if (statusBadgeEl.isConnected) {
                  const nextStatus = getWeatherStatus();
                  updateStatusBadge(statusBadgeEl, nextStatus.text, nextStatus.tone);
                } else {
                  rerender();
                }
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
