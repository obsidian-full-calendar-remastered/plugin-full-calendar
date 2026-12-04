/**
 * @file onboard.ts
 * @brief Renders the onboarding screen for users without configured calendars.
 *
 * @description
 * Displays a message and a button prompting users to create their first calendar
 * when no calendar sources are configured. Integrates with the plugin's settings
 * and activates the calendar view after creation.
 *
 * @license See LICENSE.md
 */

import { PluginState } from '../core/PluginState';
import { t } from '../features/i18n/i18n';
import { CalendarInfo } from '../types';
import FullCalendarPlugin from '../main';
import { addCalendarButton } from './settings/SettingsTab';

export function renderOnboarding(plugin: FullCalendarPlugin, el: HTMLElement) {
  const nocal = el.createDiv('full-calendar-onboarding-container');
  const notice = nocal.createDiv();
  notice.createEl('h1').textContent = t('ui.onboarding.noCalendarsTitle');
  notice.createEl('p').textContent = t('ui.onboarding.noCalendarsDesc');

  const container = notice.createDiv();
  addCalendarButton(plugin, container, (source: CalendarInfo | CalendarInfo[]) => {
    void (async () => {
      const { calendarSources } = PluginState.getSettings();
      const sources = Array.isArray(source) ? source : [source];
      calendarSources.push(...sources);
      await PluginState.saveSettings();
      await PluginState.getInternalAPI().openCalendar();
    })();
  });
}
