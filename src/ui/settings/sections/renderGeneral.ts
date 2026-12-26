/**
 * @file renderGeneral.ts
 * @brief Renders the general settings section of the plugin settings tab.
 * @license See LICENSE.md
 */

import { PluginState } from '../../../core/PluginState';
import { SettingsOps } from '../../../core/settings';
import { Setting } from 'obsidian';
import FullCalendarPlugin from '../../../main';
import { t } from '../../../features/i18n/i18n';
import { createDescWithDocs } from '../docsLinks';
import { showLoadDebugLogModal } from '../../modals/showLoadDebugLogModal';
import { getMilestoneCards } from '../../../features/milestones/milestones';
import {
  WEEKDAY_FULL_KEYS,
  appendStatusBadge,
  attachSearchKeywords,
  createSettingsCard
} from '../settingUiHelpers';
import { normalizeDateLinkNoteSource, type DateLinkNoteSource } from '../../../types/settings';
import { loadJournalsCatalog } from '../../../providers/journals/JournalsBridge';

const NOTE_SOURCE_AUTO = 'auto';
const NOTE_SOURCE_DAILY_NOTES = 'daily-notes';
const NOTE_SOURCE_JOURNAL_PREFIX = 'journal:';

const toNoteSourceOption = (source: DateLinkNoteSource): string =>
  source.kind === 'journal' ? `${NOTE_SOURCE_JOURNAL_PREFIX}${source.journalId}` : source.kind;

const fromNoteSourceOption = (value: string): DateLinkNoteSource =>
  normalizeDateLinkNoteSource(
    value.startsWith(NOTE_SOURCE_JOURNAL_PREFIX)
      ? { kind: 'journal', journalId: value.slice(NOTE_SOURCE_JOURNAL_PREFIX.length) }
      : { kind: value }
  );

/**
 * "Date links open" dropdown: Auto, Daily Notes, or one of the Journals Day journals. Journals are
 * listed asynchronously; a saved journal is marked as not found only when Journals answered and
 * did not list it, so the choice is never silently replaced or wrongly flagged.
 */
function renderDateLinkNoteSourceSetting(
  containerEl: HTMLElement,
  plugin: FullCalendarPlugin
): Setting {
  return new Setting(containerEl)
    .setName(t('settings.general.dateLinkNoteSource.label'))
    .setDesc(
      createDescWithDocs(t('settings.general.dateLinkNoteSource.description'), [
        {
          text: t('settings.calendars.docs.dailyNote'),
          path: 'user/calendars/dailynote/#which-notes-date-links-open'
        }
      ])
    )
    .addDropdown(dropdown => {
      const saved = PluginState.getSettings().dateLinkNoteSource;
      dropdown.addOption(NOTE_SOURCE_AUTO, t('settings.general.dateLinkNoteSource.options.auto'));
      dropdown.addOption(
        NOTE_SOURCE_DAILY_NOTES,
        t('settings.general.dateLinkNoteSource.options.dailyNotes')
      );
      if (saved.kind === 'journal') {
        dropdown.addOption(
          toNoteSourceOption(saved),
          t('settings.general.dateLinkNoteSource.options.journal', { journal: saved.journalId })
        );
      }
      dropdown.setValue(toNoteSourceOption(saved));
      dropdown.onChange(async value => {
        await PluginState.patchSettings([
          SettingsOps.set('dateLinkNoteSource', fromNoteSourceOption(value))
        ]);
      });

      void loadJournalsCatalog(plugin.app)
        .then(catalog => {
          if (catalog.state === 'error') {
            console.warn(
              'Full Calendar: could not list Journals Day journals for date links.',
              catalog.error
            );
          }
          // Without an answer from Journals, nothing is known about the saved journal.
          if (catalog.state !== 'ready') return;
          const names = catalog.journals.map(j => j.name);
          for (const name of names) {
            if (saved.kind === 'journal' && saved.journalId === name) continue;
            dropdown.addOption(
              toNoteSourceOption({ kind: 'journal', journalId: name }),
              t('settings.general.dateLinkNoteSource.options.journal', { journal: name })
            );
          }
          if (saved.kind === 'journal' && !names.includes(saved.journalId)) {
            const option = Array.from(dropdown.selectEl.options).find(
              item => item.value === toNoteSourceOption(saved)
            );
            if (option) {
              option.text = t('settings.general.dateLinkNoteSource.options.journalNotFound', {
                journal: saved.journalId
              });
            }
          }
        })
        .catch((error: unknown) => {
          // Updating the dropdown failed (for example, the settings tab closed meanwhile).
          console.warn('Full Calendar: could not update the date-link journal list.', error);
        });
    });
}

const INITIAL_VIEW_OPTIONS = {
  DESKTOP: {
    timeGridDay: 'settings.viewOptions.day',
    timeGridWeek: 'settings.viewOptions.week',
    timeGridMultiDay: 'settings.viewOptions.multiDay',
    dayGridMonth: 'settings.viewOptions.month',
    dayGridMultiWeek: 'settings.viewOptions.multiWeek',
    listWeek: 'settings.viewOptions.list',
    listMulti: 'settings.viewOptions.multiList'
  },
  MOBILE: {
    dayGridMonth: 'settings.viewOptions.month',
    timeGrid3Days: 'settings.viewOptions.threeDays',
    timeGridDay: 'settings.viewOptions.day',
    timeGridMultiDay: 'settings.viewOptions.multiDay',
    listWeek: 'settings.viewOptions.list',
    listMulti: 'settings.viewOptions.multiList'
  }
};

export function renderGeneralSettings(
  containerEl: HTMLElement,
  plugin: FullCalendarPlugin,
  _rerender: () => void
): void {
  const desktopViewOptions: { [key: string]: string } = { ...INITIAL_VIEW_OPTIONS.DESKTOP };
  if (PluginState.getSettings().enableAdvancedCategorization) {
    desktopViewOptions['resourceTimelineWeek'] = 'settings.viewOptions.timelineWeek';
    desktopViewOptions['resourceTimelineDay'] = 'settings.viewOptions.timelineDay';
    desktopViewOptions['resourceTimelineMulti'] = 'settings.viewOptions.timelineMulti';
  }

  // Card 1: Core default views & interactions (unheaded top card)
  const coreCard = createSettingsCard(containerEl);

  new Setting(coreCard.itemsEl)
    .setName(t('settings.general.desktopInitialView.label'))
    .setDesc(
      createDescWithDocs(t('settings.general.desktopInitialView.description'), [
        {
          text: t('global.docs.displayAndBehavior'),
          path: 'user/settings/fc_config/#interaction-ui'
        },
        { text: t('global.docs.viewsGuide'), path: 'user/views/#view-and-analysis-matrix' }
      ])
    )
    .addDropdown(dropdown => {
      Object.entries(desktopViewOptions).forEach(([value, labelKey]) => {
        dropdown.addOption(value, t(labelKey));
      });
      dropdown.setValue(PluginState.getSettings().initialView.desktop);
      dropdown.onChange(async initialView => {
        await PluginState.patchSettings([SettingsOps.set(['initialView', 'desktop'], initialView)]);
      });
    });

  new Setting(coreCard.itemsEl)
    .setName(t('settings.general.mobileInitialView.label'))
    .setDesc(
      createDescWithDocs(t('settings.general.mobileInitialView.description'), [
        {
          text: t('global.docs.displayAndBehavior'),
          path: 'user/settings/fc_config/#interaction-ui'
        },
        {
          text: t('global.docs.interactionsAndGestures'),
          path: 'user/features/interactions/#mobile-navigation-gesture-handling'
        }
      ])
    )
    .addDropdown(dropdown => {
      Object.entries(INITIAL_VIEW_OPTIONS.MOBILE).forEach(([value, labelKey]) => {
        dropdown.addOption(value, t(labelKey));
      });
      dropdown.setValue(PluginState.getSettings().initialView.mobile);
      dropdown.onChange(async initialView => {
        await PluginState.patchSettings([SettingsOps.set(['initialView', 'mobile'], initialView)]);
      });
    });

  new Setting(coreCard.itemsEl)
    .setName(t('settings.general.clickToCreateEvent.label'))
    .setDesc(
      createDescWithDocs(t('settings.general.clickToCreateEvent.description'), [
        {
          text: t('global.docs.interactionsAndGestures'),
          path: 'user/features/interactions/#mouse-and-trackpad'
        },
        { text: t('global.docs.eventManagement'), path: 'user/events/manage/' }
      ])
    )
    .addToggle(toggle => {
      toggle.setValue(PluginState.getSettings().clickToCreateEventFromMonthView);
      toggle.onChange(async val => {
        await PluginState.patchSettings([SettingsOps.set('clickToCreateEventFromMonthView', val)]);
      });
    });

  new Setting(coreCard.itemsEl)
    .setName(t('settings.general.openDailyNoteOnDateClick.label'))
    .setDesc(
      createDescWithDocs(t('settings.general.openDailyNoteOnDateClick.description'), [
        {
          text: t('settings.calendars.docs.dailyNote'),
          path: 'user/calendars/dailynote/#navigation-to-daily-notes'
        },
        {
          text: t('global.docs.interactionsAndGestures'),
          path: 'user/features/interactions/#date-links-and-daily-notes'
        }
      ])
    )
    .addToggle(toggle => {
      toggle.setValue(PluginState.getSettings().openDailyNoteOnDateClick);
      toggle.onChange(async val => {
        const pending = PluginState.patchSettings([
          SettingsOps.set('openDailyNoteOnDateClick', val)
        ]);
        syncDateLinkSettings();
        await pending;
      });
    });

  const confirmSetting = new Setting(coreCard.itemsEl)
    .setName(t('settings.general.confirmBeforeCreatingDailyNote.label'))
    .setDesc(
      createDescWithDocs(t('settings.general.confirmBeforeCreatingDailyNote.description'), [
        {
          text: t('settings.calendars.docs.dailyNote'),
          path: 'user/calendars/dailynote/#click-behavior'
        }
      ])
    )
    .addToggle(toggle => {
      toggle.setValue(PluginState.getSettings().confirmBeforeCreatingDailyNote);
      toggle.onChange(async val => {
        await PluginState.patchSettings([SettingsOps.set('confirmBeforeCreatingDailyNote', val)]);
      });
    });
  const noteSourceSetting = renderDateLinkNoteSourceSetting(coreCard.itemsEl, plugin);
  // These only apply to date links, so they follow the date-link toggle.
  const syncDateLinkSettings = (): void => {
    const disabled = !PluginState.getSettings().openDailyNoteOnDateClick;
    confirmSetting.setDisabled(disabled);
    noteSourceSetting.setDisabled(disabled);
  };
  syncDateLinkSettings();

  // Card 2: Time & regional format (unified locale card)
  const regionalCard = createSettingsCard(containerEl, {
    heading: t('settings.general.timeAndRegionalTitle')
  });

  new Setting(regionalCard.itemsEl)
    .setName(t('settings.appearance.firstDay.label'))
    .setDesc(
      createDescWithDocs(t('settings.appearance.firstDay.description'), [
        { text: t('global.docs.displayAndBehavior'), path: 'user/settings/fc_config/#time-dates' }
      ])
    )
    .addDropdown(dropdown => {
      WEEKDAY_FULL_KEYS.forEach((dayKey, code) => {
        dropdown.addOption(code.toString(), t(dayKey));
      });
      dropdown.setValue(PluginState.getSettings().firstDay.toString());
      dropdown.onChange(async codeAsString => {
        await PluginState.patchSettings([SettingsOps.set('firstDay', Number(codeAsString))]);
      });
    });

  new Setting(regionalCard.itemsEl)
    .setName(t('settings.appearance.timeFormat24h.label'))
    .setDesc(
      createDescWithDocs(t('settings.appearance.timeFormat24h.description'), [
        { text: t('global.docs.displayAndBehavior'), path: 'user/settings/fc_config/#time-dates' }
      ])
    )
    .addToggle(toggle => {
      toggle.setValue(PluginState.getSettings().timeFormat24h);
      toggle.onChange(async val => {
        await PluginState.patchSettings([SettingsOps.set('timeFormat24h', val)]);
      });
    });

  new Setting(regionalCard.itemsEl)
    .setName(t('settings.appearance.viewTimeRange.timeGridDayHeaderFormat.label'))
    .setDesc(
      createDescWithDocs(
        t('settings.appearance.viewTimeRange.timeGridDayHeaderFormat.description'),
        [
          {
            text: t('global.docs.displayAndBehavior'),
            path: 'user/settings/fc_config/#time-dates'
          }
        ]
      )
    )
    .addDropdown(dropdown => {
      dropdown.addOption(
        'auto',
        t('settings.appearance.viewTimeRange.timeGridDayHeaderFormat.options.auto')
      );
      dropdown.addOption(
        'ddmm-day',
        t('settings.appearance.viewTimeRange.timeGridDayHeaderFormat.options.ddmmDay')
      );
      dropdown.addOption(
        'mmdd-day',
        t('settings.appearance.viewTimeRange.timeGridDayHeaderFormat.options.mmddDay')
      );
      dropdown.addOption(
        'day-ddmm',
        t('settings.appearance.viewTimeRange.timeGridDayHeaderFormat.options.dayDdmm')
      );
      dropdown.addOption(
        'day-mmdd',
        t('settings.appearance.viewTimeRange.timeGridDayHeaderFormat.options.dayMmdd')
      );
      dropdown.addOption(
        'ddmmyyyy-day',
        t('settings.appearance.viewTimeRange.timeGridDayHeaderFormat.options.ddmmyyyyDay')
      );
      dropdown.addOption(
        'mmddyyyy-day',
        t('settings.appearance.viewTimeRange.timeGridDayHeaderFormat.options.mmddyyyyDay')
      );

      dropdown.setValue(PluginState.getSettings().timeGridDayHeaderFormat || 'auto');
      dropdown.onChange(async value => {
        await PluginState.patchSettings([SettingsOps.set('timeGridDayHeaderFormat', value)]);
      });
    });

  const englishDateFormatSetting = new Setting(regionalCard.itemsEl)
    .setName(t('settings.general.englishDateFormat.label'))
    .setDesc(
      createDescWithDocs(t('settings.general.englishDateFormat.description'), [
        {
          text: t('global.docs.displayAndBehavior'),
          path: 'user/settings/fc_config/#time-dates'
        }
      ])
    )
    .addDropdown(dropdown => {
      dropdown.addOption('auto', t('settings.general.englishDateFormat.options.auto'));
      dropdown.addOption('en-US', t('settings.general.englishDateFormat.options.enUs'));
      dropdown.addOption('en-GB', t('settings.general.englishDateFormat.options.enGb'));
      dropdown.setValue(PluginState.getSettings().englishDateFormat || 'auto');
      dropdown.onChange(async value => {
        await PluginState.patchSettings([
          SettingsOps.set(
            'englishDateFormat',
            value === 'en-US' || value === 'en-GB' ? value : 'auto'
          )
        ]);
      });
    });
  attachSearchKeywords(englishDateFormatSetting, [
    'locale',
    'region',
    'date format',
    'en-gb',
    'en-us',
    'uk',
    'british',
    'day-first'
  ]);

  new Setting(regionalCard.itemsEl)
    .setName(t('settings.general.displayTimezone.label'))
    .setDesc(
      createDescWithDocs(t('settings.general.displayTimezone.description'), [
        { text: t('global.docs.timezoneSupport'), path: 'user/events/timezones/#display-timezone' }
      ])
    )
    .addDropdown(dropdown => {
      const timezones = Intl.supportedValuesOf('timeZone');
      timezones.forEach(tz => {
        dropdown.addOption(tz, tz);
      });
      dropdown.setValue(
        PluginState.getSettings().displayTimezone ||
          Intl.DateTimeFormat().resolvedOptions().timeZone
      );
      dropdown.onChange(async newTimezone => {
        await PluginState.patchSettings([SettingsOps.set('displayTimezone', newTimezone)]);
      });
    });
}

export function renderAboutAndDiagnostics(
  containerEl: HTMLElement,
  plugin: FullCalendarPlugin
): void {
  const aboutCard = createSettingsCard(containerEl, {
    heading: t('settings.general.aboutAndDiagnosticsTitle')
  });

  // 1. Diagnostics first
  const debugSetting = new Setting(aboutCard.itemsEl)
    .setName(t('settings.general.loadDebugTiming.label'))
    .setDesc(
      createDescWithDocs(t('settings.general.loadDebugTiming.description'), [
        {
          text: t('global.docs.troubleshooting'),
          path: 'user/guides/troubleshooting/#slow-startup-profiling'
        }
      ])
    )
    .addButton(button => {
      button.setButtonText(
        t('settings.general.loadDebugTiming.viewLog') || 'Run & view load debug benchmark'
      );
      button.onClick(() => {
        void showLoadDebugLogModal(plugin.app);
      });
    });
  attachSearchKeywords(debugSetting, ['benchmark', 'startup', 'performance', 'timing', 'profiler']);

  // 2. Milestones second
  const cards = getMilestoneCards();
  const unlockedCount = cards.filter(c => c.unlocked).length;
  const milestonesSetting = new Setting(aboutCard.itemsEl)
    .setName(t('settings.appearance.milestones.label'))
    .setDesc(
      createDescWithDocs(t('settings.appearance.milestones.description'), [
        { text: t('global.docs.milestonesGuide'), path: 'user/features/milestones/' }
      ])
    )
    .addExtraButton(button => {
      button
        .setIcon('gear')
        .setTooltip(t('settings.appearance.milestones.openButton'))
        .onClick(() => {
          PluginState.showMilestones();
        });
    });
  appendStatusBadge(
    milestonesSetting,
    t('settings.appearance.milestones.statusSummary', {
      unlocked: unlockedCount,
      total: cards.length
    }),
    unlockedCount > 0 ? 'success' : 'muted'
  );
  attachSearchKeywords(milestonesSetting, ['milestones', 'achievements', 'progress', 'trophies']);
}
