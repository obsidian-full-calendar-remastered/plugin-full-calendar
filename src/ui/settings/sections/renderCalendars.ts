/**
 * @file renderCalendars.ts
 * @brief Renders the calendar management section of the settings tab.
 * @license See LICENSE.md
 */

import { PluginState } from '../../../core/PluginState';
import { Setting } from 'obsidian';
import * as ReactDOM from 'react-dom/client';
import React, { createElement, RefObject } from 'react';
import { addCalendarButton, type FullCalendarSettingTab } from '../SettingsTab';
import { CalendarSettings, CalendarSettingsRef } from './calendars/CalendarSetting';
import { CalendarInfo } from '../../../types/calendar_settings';
import { t } from '../../../features/i18n/i18n';
import { createDescWithDocs, createDocsLinksFragment } from '../docsLinks';
import { listWritableCalendars } from '../../../utils/writableCalendars';
import { createSettingsCard } from '../settingUiHelpers';

export function renderCalendarManagement(
  containerEl: HTMLElement,
  tab: FullCalendarSettingTab,
  calendarSettingsRef: RefObject<CalendarSettingsRef>,
  options?: { isSearchMode?: boolean }
): void {
  const plugin = tab.plugin;
  const isSearchMode = Boolean(options?.isSearchMode);

  // Card 1: Default calendar for new events (compact, always visible at the top)
  const defaultCalendarCard = createSettingsCard(containerEl, {
    heading: t('settings.calendars.defaultSectionTitle')
  });

  new Setting(defaultCalendarCard.itemsEl)
    .setName(t('settings.calendars.defaultCalendar.label'))
    .setDesc(
      createDescWithDocs(t('settings.calendars.defaultCalendar.description'), [
        {
          text: t('global.docs.calendarSourcesSettings'),
          path: 'user/settings/sources/#global-source-settings'
        }
      ])
    )
    .addDropdown(dropdown => {
      dropdown.addOption('', t('settings.calendars.defaultCalendar.firstAvailable'));
      listWritableCalendars().forEach(calendar => {
        dropdown.addOption(calendar.id, calendar.name || calendar.id);
      });

      dropdown.setValue(PluginState.getSettings().defaultCalendarId ?? '');
      dropdown.onChange(async value => {
        PluginState.getSettings().defaultCalendarId = value || null;
        await PluginState.saveSettings();
      });
    });

  // Card 2: Manage calendars (can grow tall, placed below compact default selector)
  const sourcesCard = createSettingsCard(containerEl, {
    heading: t('settings.calendars.title'),
    desc: createDocsLinksFragment([
      {
        text: t('global.docs.calendarSourcesSettings'),
        path: 'user/settings/sources/#source-management'
      },
      { text: t('global.docs.calendarTypes'), path: 'user/calendars/' }
    ])
  });

  if (!isSearchMode) {
    const sourcesListItem = sourcesCard.itemsEl.createDiv({ cls: 'ofc-calendar-sources-host' });
    const root = ReactDOM.createRoot(sourcesListItem);
    tab.registerReactRoot(root);
    root.render(
      createElement(CalendarSettings, {
        ref: calendarSettingsRef as React.Ref<CalendarSettings>,
        sources: PluginState.getProviderRegistry().getAllSources(),
        plugin: plugin,
        submit: (settings: CalendarInfo[]): void => {
          void (async () => {
            PluginState.getSettings().calendarSources = settings;
            await PluginState.saveSettings();
          })();
        }
      })
    );
  }

  addCalendarButton(
    plugin,
    sourcesCard.itemsEl,
    (source: CalendarInfo | CalendarInfo[]): void => {
      const sources = Array.isArray(source) ? source : [source];
      calendarSettingsRef.current?.addSources(sources);
    },
    () => calendarSettingsRef.current?.getUsedDirectories() ?? []
  );

  new Setting(sourcesCard.itemsEl).setDesc(
    createDocsLinksFragment(
      [
        { text: t('settings.calendars.docs.fullNote'), path: 'user/calendars/local/' },
        { text: t('settings.calendars.docs.dailyNote'), path: 'user/calendars/dailynote/' },
        { text: t('settings.calendars.docs.journals'), path: 'user/calendars/journals/' },
        { text: t('settings.calendars.docs.ics'), path: 'user/calendars/ics/' },
        { text: t('settings.calendars.docs.caldav'), path: 'user/calendars/caldav/' },
        {
          text: t('settings.calendars.docs.caldavTasks'),
          path: 'user/calendars/caldav-tasks/'
        },
        { text: t('settings.calendars.docs.google'), path: 'user/calendars/gcal/' },
        { text: t('settings.calendars.docs.googleTasks'), path: 'user/calendars/gtasks/' },
        { text: t('settings.calendars.docs.outlook'), path: 'user/calendars/outlook/' },
        {
          text: t('settings.calendars.docs.tasks'),
          path: 'user/calendars/tasks-plugin-integration/'
        },
        { text: t('settings.calendars.docs.bases'), path: 'user/calendars/bases/' },
        { text: t('settings.calendars.docs.taskNotes'), path: 'user/calendars/tasknotes/' },
        { text: t('settings.calendars.docs.holidays'), path: 'user/calendars/holidays/' }
      ],
      t('settings.calendars.docs.providerGuides')
    )
  );
}
