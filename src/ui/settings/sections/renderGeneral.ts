/**
 * @file renderGeneral.ts
 * @brief Renders the general settings section of the plugin settings tab.
 * @license See LICENSE.md
 */

import { PluginState } from '../../../core/PluginState';
import { Setting } from 'obsidian';
import FullCalendarPlugin from '../../../main';
import { applyPluginLanguage, t } from '../../../features/i18n/i18n';
import type { InterfaceLanguage } from '../../../types/settings';
import { createDescWithDocs } from '../docsLinks';
import { renderWeatherSettings } from '../../../features/weather/WeatherSettings';
import { showLoadDebugLogModal } from '../../modals/showLoadDebugLogModal';

const INITIAL_VIEW_OPTIONS = {
  DESKTOP: {
    timeGridDay: 'settings.viewOptions.day',
    timeGridWeek: 'settings.viewOptions.week',
    dayGridMonth: 'settings.viewOptions.month',
    listWeek: 'settings.viewOptions.list'
  },
  MOBILE: {
    dayGridMonth: 'settings.viewOptions.month',
    timeGrid3Days: 'settings.viewOptions.threeDays',
    timeGridDay: 'settings.viewOptions.day',
    listWeek: 'settings.viewOptions.list'
  }
};

export function renderGeneralSettings(
  containerEl: HTMLElement,
  _plugin: FullCalendarPlugin,
  _rerender: () => void
): void {
  new Setting(containerEl)
    .setName(t('settings.general.interfaceLanguage.label'))
    .setDesc(t('settings.general.interfaceLanguage.description'))
    .addDropdown(dropdown => {
      dropdown.addOption('auto', t('settings.general.interfaceLanguage.options.auto'));
      dropdown.addOption('en', 'English');
      dropdown.addOption('ru', 'Русский');
      dropdown.setValue(PluginState.getSettings().interfaceLanguage ?? 'auto');
      dropdown.onChange(async value => {
        const nextLanguage = value as InterfaceLanguage;
        PluginState.getSettings().interfaceLanguage = nextLanguage;
        await applyPluginLanguage(_plugin.app, _plugin.manifest.id, nextLanguage);
        await PluginState.saveSettings();
        _rerender();
      });
    });

  const desktopViewOptions: { [key: string]: string } = { ...INITIAL_VIEW_OPTIONS.DESKTOP };
  if (PluginState.getSettings().enableAdvancedCategorization) {
    desktopViewOptions['resourceTimelineWeek'] = 'settings.viewOptions.timelineWeek';
    desktopViewOptions['resourceTimelineDay'] = 'settings.viewOptions.timelineDay';
  }

  new Setting(containerEl)
    .setName(t('settings.general.desktopInitialView.label'))
    .setDesc(
      createDescWithDocs(t('settings.general.desktopInitialView.description'), [
        { text: t('global.docs.displayAndBehavior'), path: 'user/settings/fc_config' },
        { text: t('global.docs.viewsGuide'), path: 'user/views/' }
      ])
    )
    .addDropdown(dropdown => {
      Object.entries(desktopViewOptions).forEach(([value, labelKey]) => {
        dropdown.addOption(value, t(labelKey));
      });
      dropdown.setValue(PluginState.getSettings().initialView.desktop);
      dropdown.onChange(async initialView => {
        PluginState.getSettings().initialView.desktop = initialView;
        await PluginState.saveSettings();
      });
    });

  new Setting(containerEl)
    .setName(t('settings.general.mobileInitialView.label'))
    .setDesc(
      createDescWithDocs(t('settings.general.mobileInitialView.description'), [
        { text: t('global.docs.displayAndBehavior'), path: 'user/settings/fc_config' },
        { text: t('global.docs.viewsGuide'), path: 'user/views/' }
      ])
    )
    .addDropdown(dropdown => {
      Object.entries(INITIAL_VIEW_OPTIONS.MOBILE).forEach(([value, labelKey]) => {
        dropdown.addOption(value, t(labelKey));
      });
      dropdown.setValue(PluginState.getSettings().initialView.mobile);
      dropdown.onChange(async initialView => {
        PluginState.getSettings().initialView.mobile = initialView;
        await PluginState.saveSettings();
      });
    });

  new Setting(containerEl)
    .setName(t('settings.general.displayTimezone.label'))
    .setDesc(
      createDescWithDocs(t('settings.general.displayTimezone.description'), [
        { text: t('global.docs.timezoneSupport'), path: 'user/events/timezones' }
      ])
    )
    .addDropdown(dropdown => {
      const timezones = Intl.supportedValuesOf('timeZone'); // ['Europe/Bucharest', 'Europe/Zagreb'];
      timezones.forEach(tz => {
        dropdown.addOption(tz, tz);
      });
      dropdown.setValue(
        PluginState.getSettings().displayTimezone ||
          Intl.DateTimeFormat().resolvedOptions().timeZone
      );
      dropdown.onChange(async newTimezone => {
        PluginState.getSettings().displayTimezone = newTimezone;
        await PluginState.saveSettings();
      });
    });

  new Setting(containerEl)
    .setName(t('settings.general.clickToCreateEvent.label'))
    .setDesc(
      createDescWithDocs(t('settings.general.clickToCreateEvent.description'), [
        { text: t('global.docs.interactionsAndGestures'), path: 'user/features/interactions' },
        { text: t('global.docs.eventManagement'), path: 'user/events/manage' }
      ])
    )
    .addToggle(toggle => {
      toggle.setValue(PluginState.getSettings().clickToCreateEventFromMonthView);
      toggle.onChange(async val => {
        PluginState.getSettings().clickToCreateEventFromMonthView = val;
        await PluginState.saveSettings();
      });
    });

  new Setting(containerEl)
    .setName(t('settings.general.openDailyNoteOnDateClick.label'))
    .setDesc(
      createDescWithDocs(t('settings.general.openDailyNoteOnDateClick.description'), [
        { text: t('settings.calendars.docs.dailyNote'), path: 'user/calendars/dailynote' }
      ])
    )
    .addToggle(toggle => {
      toggle.setValue(PluginState.getSettings().openDailyNoteOnDateClick);
      toggle.onChange(async val => {
        PluginState.getSettings().openDailyNoteOnDateClick = val;
        await PluginState.saveSettings();
      });
    });

  new Setting(containerEl)
    .setName(t('settings.general.loadDebugTiming.label'))
    .setDesc(t('settings.general.loadDebugTiming.description'))
    .addButton(button => {
      button.setButtonText(
        t('settings.general.loadDebugTiming.viewLog') || 'Run & view load debug benchmark'
      );
      button.onClick(() => {
        void showLoadDebugLogModal(_plugin.app);
      });
    });

  // Render modular Weather Settings
  renderWeatherSettings(containerEl, _plugin, _rerender);
}
