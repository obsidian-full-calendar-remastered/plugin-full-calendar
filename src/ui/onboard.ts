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
import { SettingsOps } from '../core/settings';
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
      try {
        const sources = Array.isArray(source) ? source : [source];
        await PluginState.patchSettings(
          sources.map(s => SettingsOps.upsertById('calendarSources', s))
        );
        await PluginState.getInternalAPI().openCalendar();
      } catch (err) {
        console.error('[Onboarding] Failed to add calendar source:', err);
      }
    })();
  });
}
