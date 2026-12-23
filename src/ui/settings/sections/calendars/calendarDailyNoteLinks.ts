/**
 * @file calendarDailyNoteLinks.ts
 * @brief Daily-note date links for the calendar: FullCalendar nav-link clicks, hover previews,
 * and the click fallback for date labels FullCalendar does not render as links.
 *
 * @license See LICENSE.md
 */

import { Keymap, type App, type UserEvent } from 'obsidian';
import { t } from '../../../../features/i18n/i18n';
import { PluginState } from '../../../../core/PluginState';
import { PLUGIN_SLUG } from '../../../../types';
import {
  getDailyNoteForDate,
  openDailyNoteForDate
} from '../../../../features/daily-notes/openDailyNote';
import type { MissingNoteTarget } from '../../../../providers/dailynote/DailyNoteSourceAdapter';
import {
  describeErrorDetail,
  isDailyNoteSourceCancellation,
  isDailyNoteSourceError
} from '../../../../providers/dailynote/DailyNoteSourceError';
import { ConfirmModal } from '../../../modals/ConfirmModal';
import { showNotice } from '../../../../utils/showNotice';
import { getCalendarDayForElement } from './calendarDays';

/** Dialog text that says exactly what will be created, and by which integration. */
const describeCreation = (
  target: MissingNoteTarget,
  day: string
): { title: string; body: string } =>
  target.source === 'journals'
    ? {
        title: t('modals.newDailyNote.journalsTitle'),
        body: t('modals.newDailyNote.journalsMessage', { journal: target.journal, date: day })
      }
    : {
        title: t('modals.newDailyNote.title'),
        body: t('modals.newDailyNote.dailyNotesMessage', { path: target.path })
      };

const confirmDailyNoteCreation = (
  app: App,
  target: MissingNoteTarget,
  day: string
): Promise<boolean> =>
  new Promise(resolve => {
    new ConfirmModal(app, {
      ...describeCreation(target, day),
      confirmText: t('modals.newDailyNote.createButton'),
      cancelText: t('modals.newDailyNote.cancelButton'),
      tone: 'plain',
      cancelFirst: true,
      onConfirm: () => resolve(true),
      onCancel: () => resolve(false)
    }).open();
  });

/**
 * Why opening failed, in words the user can act on. Daily-note source errors already name their
 * integration ("Daily Notes: …", "Journals: …"); anything else is reported with its own message.
 */
const describeFailure = (error: unknown): string => {
  if (isDailyNoteSourceError(error)) return error.message;
  return t('notices.dateLinkUnexpectedError', { detail: describeErrorDetail(error) });
};

/**
 * Open the daily note of a `YYYY-MM-DD` day, asking before creating it when configured to.
 *
 * @param event The click or key press, so Ctrl/Cmd opens the note in a new tab like any
 *   Obsidian link.
 */
export const openDailyNoteFromCalendar = async (day: string, event?: UserEvent): Promise<void> => {
  const { app } = PluginState.getPlugin();
  const settings = PluginState.getSettings();
  try {
    await openDailyNoteForDate(app, day, settings, {
      confirm: settings.confirmBeforeCreatingDailyNote
        ? (target, targetDay) => confirmDailyNoteCreation(app, target, targetDay)
        : undefined,
      paneType: event ? Keymap.isModEvent(event) : false
    });
  } catch (error) {
    // Dismissing a dialog of the note source (e.g. a Journals question) is not a failure.
    if (isDailyNoteSourceCancellation(error)) return;
    console.error(`Full Calendar: date link could not open the note for ${day}`, error);
    showNotice(t('notices.dateLinkFailed', { date: day, reason: describeFailure(error) }));
  }
};

/** Open the daily note for the day of whatever element an event came from. */
const openDailyNoteForEvent = (event: UIEvent, target: EventTarget | null): void => {
  const day = getCalendarDayForElement(target);
  if (day) {
    void openDailyNoteFromCalendar(day, event as UserEvent);
  }
};

/**
 * Make a date label FullCalendar did not turn into a link (the header of a single-column time
 * grid) behave like one: clickable, focusable and opened with Enter or Space.
 */
const bindFallbackLink = (dateLabel: HTMLElement): void => {
  const isNavLink = (): boolean => dateLabel.hasAttribute('data-navlink');
  if (!isNavLink()) {
    dateLabel.setAttribute('role', 'link');
    dateLabel.setAttribute('tabindex', '0');
  }
  dateLabel.addEventListener('click', event => {
    if (!isNavLink()) {
      openDailyNoteForEvent(event, dateLabel);
    }
  });
  dateLabel.addEventListener('keydown', event => {
    if (!isNavLink() && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      openDailyNoteForEvent(event, dateLabel);
    }
  });
};

/**
 * Add the hover preview to a date label. Clicks belong to FullCalendar's `navLinks`, except on
 * labels it does not turn into links (see {@link bindFallbackLink}).
 */
const bindDateLabel = (el: HTMLElement, selector: string, containerEl: HTMLElement): void => {
  const dateLabel = el.querySelector<HTMLElement>(selector);
  if (!dateLabel || dateLabel.dataset.ofcDailyNoteBound === 'true') {
    return;
  }

  dateLabel.dataset.ofcDailyNoteBound = 'true';
  dateLabel.addClass('ofc-daily-note-link');
  bindFallbackLink(dateLabel);

  let isHovered = false;
  dateLabel.addEventListener('mouseleave', () => {
    isHovered = false;
  });
  dateLabel.addEventListener('mouseover', event => {
    isHovered = true;
    const day = getCalendarDayForElement(dateLabel);
    if (!day) {
      return;
    }
    void (async () => {
      try {
        const { app } = PluginState.getPlugin();
        // Hover must stay silent: an unavailable note source is reported on click instead.
        const file = await getDailyNoteForDate(app, day, PluginState.getSettings());
        // The lookup can be asynchronous; do not pop up after the pointer has left.
        if (!file || !isHovered) {
          return;
        }
        app.workspace.trigger('hover-link', {
          event,
          source: PLUGIN_SLUG,
          hoverParent: containerEl,
          targetEl: dateLabel,
          linktext: file.path,
          sourcePath: file.path
        });
      } catch {
        // Page Preview is optional; a preview failure must not affect date navigation.
      }
    })();
  });
};

export interface DailyNoteLinks {
  /** FullCalendar `navLinks` value; the one switch for every date-link behavior. */
  readonly enabled: boolean;
  /** FullCalendar `navLinkDayClick` handler. */
  handleNavLinkDayClick: (date: Date, jsEvent: UIEvent) => void;
  handleDayHeaderDidMount: (arg: { el: HTMLElement; view: { type: string } }) => void;
  handleDayCellDidMount: (arg: { el: HTMLElement }) => void;
  /** FullCalendar `slotLabelDidMount` handler: the day labels of timeline headers. */
  handleSlotLabelDidMount: (arg: { el: HTMLElement }) => void;
}

/**
 * Date-link behavior for one rendered calendar.
 *
 * @param enabled The resolved `openDailyNoteOnDateClick` for this calendar. Every date-link
 *   behavior (nav links, hover previews, the click fallback) follows this one value.
 */
export function createDailyNoteLinks(containerEl: HTMLElement, enabled: boolean): DailyNoteLinks {
  if (!enabled) {
    const noop = (): void => undefined;
    return {
      enabled,
      handleNavLinkDayClick: noop,
      handleDayHeaderDidMount: noop,
      handleDayCellDidMount: noop,
      handleSlotLabelDidMount: noop
    };
  }

  return {
    enabled,
    handleNavLinkDayClick: (_date, jsEvent) => openDailyNoteForEvent(jsEvent, jsEvent.target),
    handleDayHeaderDidMount: ({ el, view }) => {
      if (view.type.startsWith('timeGrid')) {
        bindDateLabel(el, '.fc-col-header-cell-cushion', containerEl);
      } else if (view.type.startsWith('list')) {
        bindDateLabel(el, '.fc-list-day-text', containerEl);
        bindDateLabel(el, '.fc-list-day-side-text', containerEl);
      }
    },
    handleDayCellDidMount: ({ el }) => {
      bindDateLabel(el, '.fc-daygrid-day-number', containerEl);
    },
    handleSlotLabelDidMount: ({ el }) => {
      // Only day labels are nav links; time-of-day labels are not dates to open.
      bindDateLabel(el, '.fc-timeline-slot-cushion[data-navlink]', containerEl);
    }
  };
}
