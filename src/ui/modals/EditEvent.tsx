/**
 * @file EditEvent.tsx
 * @brief React component for the "Create/Edit Event" modal form.
 *
 * @description
 * This file defines the `EditEvent` React component, which provides the form
 * for creating and editing events. It manages all form state, including title,
 * dates, times, recurrence rules, and associated calendar. It performs form
 * validation and calls a submit callback to persist changes.
 *
 * @license See LICENSE.md
 */

import { DateTime } from 'luxon';
import * as React from 'react';
import { useEffect, useRef, useState } from 'react';
import { CalendarInfo, OFCEvent } from '../../types';
import { AutocompleteInput } from '../components/forms/AutocompleteInput';
import { ReminderInput, ReminderSuggestion } from '../components/forms/ReminderInput';
import { parseSubcategoryTitle } from '../../features/category/categoryParser';
import { t } from '../../features/i18n/i18n';
import { setIcon, Platform } from 'obsidian';
import { PluginState } from '../../core/PluginState';
import {
  areKeyboardHintsVisible,
  areKeyboardShortcutsActive,
  registerKeyboardController,
  unregisterKeyboardController
} from '../../features/keyboard/keyboardSettings';
import { formatChord, isAltGraphEvent, isModChord } from '../../features/keyboard/keymap';
import {
  isEditableElement,
  isModalTopMost,
  isPlainEscapeEvent
} from '../../features/keyboard/guard';
import {
  resolveProviderSupportsMultiDay,
  resolveProviderSupportsRecurrence,
  resolveProviderSupportsTimedEvents,
  resolveProviderTaskSupport
} from '../../providers/Provider';
import { showNotice } from '../../utils/showNotice';
import {
  DEFAULT_TIMED_END_TIME,
  DEFAULT_TIMED_START_TIME,
  computeDefaultTimedEnd,
  isEndBeforeStart,
  normalizeTimeString,
  shiftEndDatePreservingSpan,
  toHtmlTimeInputValue
} from '../../utils/eventTimeUtils';
import { normalizeRRuleUntil } from '../../providers/utils/recurrenceRule';
import { isHttpLocationUrl, normalizeEventLocation } from '../../utils/eventLocation';
import { extractMeetingUrl } from '../../utils/meetingUrl';
import { openExternalUrl } from '../../utils/openExternalUrl';
import { EventAttendeesList } from './EventAttendeesList';

const Icon = ({ name }: { name: string }) => {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (ref.current) {
      setIcon(ref.current, name);
    }
  }, [name]);
  return <div ref={ref} className="edit-event-icon" />;
};

interface DayChoiceProps {
  code: string;
  label: string;
  isSelected: boolean;
  onClick: (code: string) => void;
}
const DayChoice = ({ code, label, isSelected, onClick }: DayChoiceProps) => (
  <button
    type="button"
    className={`ofc-day-choice-button ${isSelected ? 'is-selected' : ''}`}
    aria-pressed={isSelected}
    aria-label={label}
    title={label}
    onClick={() => onClick(code)}
  >
    <b>{label[0]}</b>
  </button>
);

const getDayMap = () => ({
  U: t('settings.weekdays.sunday'),
  M: t('settings.weekdays.monday'),
  T: t('settings.weekdays.tuesday'),
  W: t('settings.weekdays.wednesday'),
  R: t('settings.weekdays.thursday'),
  F: t('settings.weekdays.friday'),
  S: t('settings.weekdays.saturday')
});

const DaySelect = ({
  value: days,
  onChange
}: {
  value: string[];
  onChange: (days: string[]) => void;
}) => {
  const DAY_MAP = getDayMap();
  return (
    <div>
      {Object.entries(DAY_MAP).map(([code, label]) => (
        <DayChoice
          key={code}
          code={code}
          label={label}
          isSelected={days.includes(code)}
          onClick={() => {
            if (days.includes(code)) {
              if (days.length > 1) {
                onChange(days.filter(c => c !== code));
              }
            } else {
              onChange([code, ...days]);
            }
          }}
        />
      ))}
    </div>
  );
};

const WEEKDAY_CODES = ['U', 'M', 'T', 'W', 'R', 'F', 'S'] as const;
type WeekdayCode = (typeof WEEKDAY_CODES)[number];

function getDefaultWeekdayCode(isoDate: string): WeekdayCode {
  const dt = isoDate ? DateTime.fromISO(isoDate, { zone: 'utc' }) : DateTime.now();
  const validDt = dt.isValid ? dt : DateTime.now();
  return WEEKDAY_CODES[validDt.weekday % 7];
}

type RecurrenceType = 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'rrule';

interface EditEventProps {
  submit: (frontmatter: OFCEvent, calendarIndex: number) => Promise<void>;
  readonly calendars: {
    id: string;
    name: string;
    type: CalendarInfo['type'];
  }[];
  defaultCalendarIndex: number;
  initialEvent?: Partial<OFCEvent>;
  availableCategories?: string[];
  enableCategory: boolean;
  enableBackgroundEvents?: boolean;
  enableReminders: boolean; // ADD THIS
  open?: () => Promise<void>;
  deleteEvent?: () => Promise<void>;
  onAttemptEditInherited?: () => void;
  mode: 'create' | 'edit';
}

type EventCalendarOption = {
  value: string;
  label: string;
};

export function getEventCalendarOptions(
  calendars: EditEventProps['calendars']
): EventCalendarOption[] {
  return calendars.map(calendar => ({
    value: calendar.id,
    label: calendar.name
  }));
}

/**
 * Untouched -> pass `initialAlarms` through as-is (may hold more reminders than this single
 * field can show, e.g. popup + email - don't collapse them). Touched + empty but had a prior
 * alarm -> `[]` (explicit clear). Touched + empty, nothing prior -> `undefined` (no-op, not
 * "delete all reminders").
 */
export function computeSubmittedAlarms(
  supportsProviderNotifications: boolean,
  providerNotifyTouched: boolean,
  providerNotifyValue: number | string,
  initialAlarms: OFCEvent['alarms']
): OFCEvent['alarms'] {
  if (!supportsProviderNotifications || !providerNotifyTouched) {
    return initialAlarms;
  }
  if (providerNotifyValue !== '') {
    return [{ minutesBefore: Number(providerNotifyValue), action: 'DISPLAY' }];
  }
  return initialAlarms && initialAlarms.length > 0 ? [] : undefined;
}

function getInitialRecurrenceType(event?: Partial<OFCEvent>): RecurrenceType {
  if (event?.type === 'rrule') {
    return 'rrule';
  }
  if (event?.type !== 'recurring') {
    return 'none';
  }
  if (event.fcrDaily) {
    return 'daily';
  }
  if (event.daysOfWeek && event.daysOfWeek.length > 0) {
    return 'weekly';
  }
  if (event.month) {
    return 'yearly';
  }
  if (event.dayOfMonth || event.repeatOn) {
    return 'monthly';
  }
  return 'none';
}

export const EditEvent = ({
  initialEvent,
  submit,
  open,
  deleteEvent,
  calendars,
  defaultCalendarIndex,
  availableCategories = [],
  enableCategory,
  enableBackgroundEvents = false,
  enableReminders, // ADD THIS
  onAttemptEditInherited,
  mode
}: EditEventProps) => {
  const isChildOverride = Boolean(initialEvent?.recurringEventId || initialEvent?.recurrenceId);

  const disabledTooltip = t('modals.editEvent.tooltips.inheritedProperty'); // Update tooltip

  const initialStartDate = initialEvent
    ? initialEvent.type === 'single'
      ? initialEvent.date
      : initialEvent.type === 'recurring'
        ? initialEvent.startRecur
        : initialEvent.type === 'rrule'
          ? initialEvent.startDate
          : ''
    : '';
  const initialStartTime =
    initialEvent?.allDay === false ? toHtmlTimeInputValue(initialEvent.startTime) : '';
  const initialEndTime =
    initialEvent?.allDay === false ? toHtmlTimeInputValue(initialEvent.endTime) : '';
  const rawInitialEndDate =
    (initialEvent && 'endDate' in initialEvent && initialEvent.endDate) || initialStartDate || '';
  // Normalize legacy overnight/midnight-ended events (e.g., dragged 22:00 -> 00:00 with endDate: null)
  // so opening and saving them in the modal does not fail endBeforeStart validation.
  const initialEndDate =
    initialEvent?.allDay === false &&
    initialStartDate &&
    !(initialEvent && 'endDate' in initialEvent && initialEvent.endDate) &&
    initialStartTime &&
    initialEndTime &&
    isEndBeforeStart({
      startDate: initialStartDate,
      endDate: initialStartDate,
      allDay: false,
      startTime: initialStartTime,
      endTime: initialEndTime
    })
      ? DateTime.fromISO(initialStartDate, { zone: 'utc' }).plus({ days: 1 }).toISODate() ||
        rawInitialEndDate
      : rawInitialEndDate;
  const [date, setDate] = useState(initialStartDate || '');
  const [endDate, setEndDate] = useState(initialEndDate);
  const [startTime, setStartTime] = useState(initialStartTime);
  const [endTime, setEndTime] = useState(initialEndTime);
  const [title, setTitle] = useState(initialEvent?.title || '');
  const [category, setCategory] = useState(initialEvent?.category || '');
  const [location, setLocation] = useState(initialEvent?.location || '');
  const [description, setDescription] = useState(initialEvent?.description || '');
  const isRruleEvent = initialEvent?.type === 'rrule';
  const [recurrenceType, setRecurrenceType] = useState<RecurrenceType>(
    getInitialRecurrenceType(initialEvent)
  );
  const [allDay, setAllDay] = useState(initialEvent?.allDay || false);
  const [calendarIndex, setCalendarIndex] = useState(defaultCalendarIndex);
  const calendarOptions = getEventCalendarOptions(calendars);
  const initialWasTask = Boolean(
    (initialEvent?.type === 'single' &&
      ((initialEvent.completed !== undefined && initialEvent.completed !== null) ||
        initialEvent.isTask)) ||
    (initialEvent?.type === 'recurring' && initialEvent.isTask) ||
    (initialEvent?.type === 'rrule' && initialEvent.isTask)
  );
  const [isTask, setIsTask] = useState(initialWasTask);
  const [complete, setComplete] = useState(
    initialEvent?.type === 'single' && initialEvent.completed
  );
  const [daysOfWeek, setDaysOfWeek] = useState<string[]>(
    initialEvent?.type === 'recurring' ? initialEvent.daysOfWeek || [] : []
  );
  const [endRecur, setEndRecur] = useState(
    initialEvent?.type === 'recurring' ? initialEvent.endRecur : undefined
  );
  const [repeatInterval, setRepeatInterval] = useState(
    initialEvent?.type === 'recurring' ? initialEvent.repeatInterval || 1 : 1
  );
  // START ADDITION
  const [notifyValue, setNotifyValue] = useState(
    initialEvent?.notify?.value !== undefined ? initialEvent.notify.value : ''
  );
  const [providerNotifyValue, setProviderNotifyValue] = useState(
    initialEvent?.alarms?.[0]?.minutesBefore !== undefined
      ? initialEvent.alarms[0].minutesBefore
      : initialEvent?.notify?.value !== undefined
        ? initialEvent.notify.value
        : ''
  );
  // Value alone can't tell "untouched, pre-filled" from "touched, re-entered same number".
  const [providerNotifyTouched, setProviderNotifyTouched] = useState(false);
  // END ADDITION
  type MonthlyMode = 'dayOfMonth' | 'onThe';
  const getInitialMonthlyMode = (): MonthlyMode =>
    initialEvent?.type === 'recurring' && initialEvent.repeatOn ? 'onThe' : 'dayOfMonth';

  const [monthlyMode, setMonthlyMode] = useState<MonthlyMode>(getInitialMonthlyMode());
  const [repeatOnWeek, setRepeatOnWeek] = useState(
    initialEvent?.type === 'recurring' ? initialEvent.repeatOn?.week || 1 : 1
  );
  const [repeatOnWeekday, setRepeatOnWeekday] = useState(
    initialEvent?.type === 'recurring' ? initialEvent.repeatOn?.weekday || 0 : 0
  );
  // END ADDITION
  const initialDisplay: NonNullable<OFCEvent['display']> = initialEvent?.display ?? 'auto';
  const [display, setDisplay] = useState<NonNullable<OFCEvent['display']>>(initialDisplay);

  const modalWrapRef = useRef<HTMLDivElement>(null);
  const submitBtnRef = useRef<HTMLButtonElement>(null);
  const categoryWrapRef = useRef<HTMLDivElement>(null);
  const locationRef = useRef<HTMLInputElement>(null);
  const descriptionRef = useRef<HTMLTextAreaElement>(null);
  const calendarRef = useRef<HTMLSelectElement>(null);
  const startDateRef = useRef<HTMLInputElement>(null);
  const allDayRef = useRef<HTMLInputElement>(null);
  const reminderWrapRef = useRef<HTMLDivElement>(null);
  const advancedDetailsRef = useRef<HTMLDetailsElement>(null);
  const repeatsRef = useRef<HTMLSelectElement>(null);

  const titleRef = useRef<HTMLInputElement>(null);
  const endDateRef = useRef<HTMLInputElement>(null);
  const startTimeRef = useRef<HTMLInputElement>(null);
  const endTimeRef = useRef<HTMLInputElement>(null);
  const [isAltPeeking, setIsAltPeeking] = useState(false);
  const [kbdEnvTick, setKbdEnvTick] = useState(0);
  const [kbdWin, setKbdWin] = useState<Window | null>(() =>
    typeof window !== 'undefined' ? window : null
  );

  useEffect(() => {
    const win =
      modalWrapRef.current?.ownerDocument?.defaultView ??
      (typeof window !== 'undefined' ? window : null);
    setKbdWin(win);
    const bump = () => setKbdEnvTick(v => v + 1);
    const listener = { onKeyboardSettingsChanged: bump };
    registerKeyboardController(listener);
    win?.addEventListener('resize', bump);
    return () => {
      unregisterKeyboardController(listener);
      win?.removeEventListener('resize', bump);
    };
  }, []);

  void kbdEnvTick;
  const kbdEnabled = areKeyboardShortcutsActive(undefined, kbdWin);
  const isMac = Boolean(Platform?.isMacOS);
  const showKbdHints = areKeyboardHintsVisible(undefined, kbdWin);
  const kbdBadge = (chord: string): string | undefined =>
    kbdEnabled ? formatChord(chord, isMac) : undefined;
  // Tracks whether the user intentionally cleared endTime (or opened an existing open-ended timed event)
  // so we never fight them by fabricating an endTime on tab/blur.
  const endTimeManuallyClearedRef = useRef<boolean>(
    Boolean(mode === 'edit' && initialEvent?.allDay === false && !initialEndTime)
  );
  // Tracks an endDate that was auto-rolled across midnight so toggling All day ON -> OFF
  // cleanly reverts to the pre-roll date and restores the rolled date without invalid state.
  const endDateBeforeAutoRollRef = useRef<string | null>(null);
  const rolledEndDateBeforeAllDayRef = useRef<string | null>(null);
  useEffect(() => {
    if (titleRef.current) {
      titleRef.current.focus();
    }
  }, [titleRef]);

  const selectedCalendar = calendars[calendarIndex];
  const isSameCalendarEdit =
    mode === 'edit' && selectedCalendar.id === calendars[defaultCalendarIndex]?.id;
  const isInheritedFieldLocked = isChildOverride && (mode !== 'edit' || isSameCalendarEdit);
  const isDailyNoteCalendar =
    selectedCalendar.type === 'dailynote' || selectedCalendar.type === 'journals';
  const isCalDAVTaskCalendar = selectedCalendar.type === 'caldavtasks';
  const isGoogleTasksCalendar = selectedCalendar.type === 'googletasks';
  const provider = PluginState.getProviderRegistry().getInstance(selectedCalendar.id);
  const providerCapabilities = provider?.getCapabilities();
  const taskSupport = resolveProviderTaskSupport(providerCapabilities);
  const supportsTasks = taskSupport !== 'none';
  const isTaskOnlyCalendar = taskSupport === 'task-only';
  const effectiveIsTask =
    taskSupport === 'none' ? false : taskSupport === 'task-only' ? true : isTask;
  const isCalDAVEventTask = selectedCalendar.type === 'caldav' && effectiveIsTask;
  const providerSupportsRecurrence = resolveProviderSupportsRecurrence(
    providerCapabilities,
    effectiveIsTask
  );
  // Preserve an existing imported RRULE VTODO when editing on the same CalDAV Tasks calendar,
  // while keeping interactive recurrence selection disabled on non-recurring task providers.
  const canPreserveImportedCalDAVTaskRRule =
    isCalDAVTaskCalendar && isSameCalendarEdit && recurrenceType === 'rrule';
  const calendarSupportsRecurrence =
    (providerSupportsRecurrence &&
      !isDailyNoteCalendar &&
      !isGoogleTasksCalendar &&
      !isCalDAVTaskCalendar &&
      !isCalDAVEventTask &&
      selectedCalendar.type !== 'tasknotes' &&
      selectedCalendar.type !== 'tasks') ||
    canPreserveImportedCalDAVTaskRRule;
  const repeatsSelectDisabled =
    isChildOverride || isCalDAVTaskCalendar || !calendarSupportsRecurrence;
  const effectiveRecurrenceType: RecurrenceType = calendarSupportsRecurrence
    ? recurrenceType
    : 'none';
  const isRecurringSeries = effectiveRecurrenceType !== 'none';
  const isRecurring = isRecurringSeries && effectiveRecurrenceType !== 'rrule';
  const supportsRecurringTasksOnCalendar = resolveProviderSupportsRecurrence(
    providerCapabilities,
    true
  );
  const isRecurringOrOverrideContext =
    isRecurringSeries ||
    isChildOverride ||
    (isSameCalendarEdit && (initialEvent?.type === 'recurring' || initialEvent?.type === 'rrule'));
  const taskToggleDisabledByRecurrence =
    isRecurringOrOverrideContext && !supportsRecurringTasksOnCalendar;
  const effectiveSupportsMultiDay = resolveProviderSupportsMultiDay(
    providerCapabilities,
    effectiveIsTask
  );
  const effectiveSupportsTimedEvents = resolveProviderSupportsTimedEvents(providerCapabilities);
  const effectiveAllDay = !effectiveSupportsTimedEvents ? true : allDay;
  const useBooleanTaskCompletion = Boolean(
    provider &&
    'taskCompletionStyle' in provider &&
    (provider as { taskCompletionStyle: string }).taskCompletionStyle === 'boolean'
  );
  const supportsProviderNotifications = Boolean(providerCapabilities?.supportsAlarms);
  const reminderSuggestions: ReminderSuggestion[] = [
    { value: 0, label: t('modals.editEvent.fields.notification.presets.0m') },
    { value: 5, label: t('modals.editEvent.fields.notification.presets.5m') },
    { value: 10, label: t('modals.editEvent.fields.notification.presets.10m') },
    { value: 15, label: t('modals.editEvent.fields.notification.presets.15m') },
    { value: 30, label: t('modals.editEvent.fields.notification.presets.30m') },
    { value: 60, label: t('modals.editEvent.fields.notification.presets.1h') },
    { value: 120, label: t('modals.editEvent.fields.notification.presets.2h') },
    { value: 360, label: t('modals.editEvent.fields.notification.presets.6h') },
    { value: 720, label: t('modals.editEvent.fields.notification.presets.12h') },
    { value: 1440, label: t('modals.editEvent.fields.notification.presets.24h') },
    { value: 10080, label: t('modals.editEvent.fields.notification.presets.1w') }
  ];
  const recurringTooltip = isDailyNoteCalendar
    ? t('modals.editEvent.tooltips.dailyNoteRecurring')
    : isGoogleTasksCalendar
      ? t('modals.editEvent.tooltips.googleTaskRecurrence')
      : '';

  const revertAutoRolledEndDateIfSameDay = (nextStart: string, nextEnd: string) => {
    if (
      endDateBeforeAutoRollRef.current !== null &&
      nextStart.trim() &&
      nextEnd.trim() &&
      normalizeTimeString(nextEnd) >= normalizeTimeString(nextStart)
    ) {
      setEndDate(endDateBeforeAutoRollRef.current);
      endDateBeforeAutoRollRef.current = null;
    }
  };

  const applyDefaultEndTimeIfEmpty = (currentStartTime: string) => {
    if (!currentStartTime.trim() || endTime.trim() || endTimeManuallyClearedRef.current) {
      return;
    }
    const computed = computeDefaultTimedEnd(date, currentStartTime);
    if (!computed || (computed.crossedMidnight && !effectiveSupportsMultiDay)) {
      return;
    }
    setEndTime(computed.endTime);
    if (effectiveSupportsMultiDay && computed.endDate && (!endDate || endDate === date)) {
      endDateBeforeAutoRollRef.current = endDate || date;
      setEndDate(computed.endDate);
    }
  };

  const handleStartDateChange = (nextDate: string) => {
    const hadAutoRolledEndDate = endDateBeforeAutoRollRef.current !== null;
    if (hadAutoRolledEndDate && endDateBeforeAutoRollRef.current !== null) {
      endDateBeforeAutoRollRef.current = shiftEndDatePreservingSpan(
        date,
        endDateBeforeAutoRollRef.current,
        nextDate
      );
    }
    if (rolledEndDateBeforeAllDayRef.current !== null) {
      rolledEndDateBeforeAllDayRef.current = shiftEndDatePreservingSpan(
        date,
        rolledEndDateBeforeAllDayRef.current,
        nextDate
      );
    }

    // If startTime was entered before date and auto-rolled past midnight (e.g., 23:30 -> 00:30),
    // advance endDate to nextDate + 1 day once the user picks a start date.
    if (
      !date &&
      !endDate &&
      nextDate &&
      !effectiveAllDay &&
      effectiveSupportsMultiDay &&
      startTime.trim() &&
      endTime.trim() &&
      normalizeTimeString(endTime) < normalizeTimeString(startTime)
    ) {
      const nextDay = DateTime.fromISO(nextDate, { zone: 'utc' }).plus({ days: 1 }).toISODate();
      if (nextDay) {
        endDateBeforeAutoRollRef.current = nextDate;
        setEndDate(nextDay);
        setDate(nextDate);
        return;
      }
    }

    setEndDate(prevEndDate => {
      if (hadAutoRolledEndDate) {
        return shiftEndDatePreservingSpan(date, prevEndDate, nextDate);
      }
      if (!prevEndDate || prevEndDate === date) {
        return nextDate;
      }
      // Preserve an existing, explicit multi-day end date rather than overwriting it.
      return prevEndDate;
    });
    setDate(nextDate);
  };

  const handleEndDateChange = (nextEndDate: string) => {
    endDateBeforeAutoRollRef.current = null;
    rolledEndDateBeforeAllDayRef.current = null;
    setEndDate(nextEndDate);
  };

  const handleStartTimeChange = (nextStartTime: string) => {
    rolledEndDateBeforeAllDayRef.current = null;
    // Never overwrite an existing endTime or endDate when the user edits startTime.
    setStartTime(nextStartTime);
  };

  const handleStartTimeBlur = () => {
    if (effectiveAllDay) {
      return;
    }
    revertAutoRolledEndDateIfSameDay(startTime, endTime);
    applyDefaultEndTimeIfEmpty(startTime);
  };

  const handleEndTimeChange = (nextEndTime: string) => {
    rolledEndDateBeforeAllDayRef.current = null;
    endTimeManuallyClearedRef.current = nextEndTime.trim() === '';
    setEndTime(nextEndTime);
  };

  const handleEndTimeBlur = () => {
    if (effectiveAllDay) {
      return;
    }
    revertAutoRolledEndDateIfSameDay(startTime, endTime);
  };

  const handleAllDayChange = (checked: boolean) => {
    if (!effectiveSupportsTimedEvents) {
      return;
    }
    setAllDay(checked);
    if (checked) {
      if (endDateBeforeAutoRollRef.current !== null) {
        rolledEndDateBeforeAllDayRef.current = endDate || date;
        setEndDate(endDateBeforeAutoRollRef.current);
        endDateBeforeAutoRollRef.current = null;
      }
      return;
    }

    if (!startTime.trim()) {
      rolledEndDateBeforeAllDayRef.current = null;
      setStartTime(DEFAULT_TIMED_START_TIME);
      if (!endTime.trim() && !endTimeManuallyClearedRef.current) {
        setEndTime(DEFAULT_TIMED_END_TIME);
      }
    } else if (!endTime.trim()) {
      rolledEndDateBeforeAllDayRef.current = null;
      applyDefaultEndTimeIfEmpty(startTime);
    } else if (effectiveSupportsMultiDay && rolledEndDateBeforeAllDayRef.current !== null) {
      endDateBeforeAutoRollRef.current = endDate || date;
      setEndDate(rolledEndDateBeforeAllDayRef.current);
      rolledEndDateBeforeAllDayRef.current = null;
    }
  };

  const handleSubmit = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();

    if (!effectiveAllDay && !startTime.trim()) {
      showNotice(t('modals.editEvent.errors.startTimeRequired'));
      startTimeRef.current?.focus();
      return;
    }

    if (notifyValue !== '' && (Number(notifyValue) < 0 || Number(notifyValue) > 1440)) {
      showNotice(t('modals.editEvent.fields.notification.maxMinutesError', { max: 1440 }));
      return;
    }

    // Ensure pressing Enter without blurring behaves identically to clicking Save (which blurs first).
    let resolvedEndTime = endTime;
    let resolvedEndDate = endDate;
    if (
      !effectiveAllDay &&
      endDateBeforeAutoRollRef.current !== null &&
      startTime.trim() &&
      resolvedEndTime.trim() &&
      normalizeTimeString(resolvedEndTime) >= normalizeTimeString(startTime)
    ) {
      resolvedEndDate = endDateBeforeAutoRollRef.current;
    }
    if (
      !effectiveAllDay &&
      startTime.trim() &&
      !resolvedEndTime.trim() &&
      !endTimeManuallyClearedRef.current
    ) {
      const computed = computeDefaultTimedEnd(date, startTime);
      if (computed && (!computed.crossedMidnight || effectiveSupportsMultiDay)) {
        resolvedEndTime = computed.endTime;
        if (
          effectiveSupportsMultiDay &&
          computed.endDate &&
          (!resolvedEndDate || resolvedEndDate === date)
        ) {
          resolvedEndDate = computed.endDate;
        }
      }
    }

    const preservedUnsupportedEndDate =
      !effectiveSupportsMultiDay &&
      isSameCalendarEdit &&
      initialWasTask === effectiveIsTask &&
      initialEvent &&
      'endDate' in initialEvent &&
      initialEvent.endDate
        ? (() => {
            const shifted = shiftEndDatePreservingSpan(
              initialStartDate || '',
              initialEvent.endDate,
              date
            );
            return shifted && date && shifted > date ? shifted : null;
          })()
        : null;

    const effectiveEndDate = effectiveSupportsMultiDay
      ? resolvedEndDate || date
      : preservedUnsupportedEndDate || date;

    if (
      isEndBeforeStart({
        startDate: date,
        endDate: effectiveEndDate,
        allDay: effectiveAllDay,
        startTime: effectiveAllDay ? undefined : startTime,
        endTime: effectiveAllDay ? undefined : resolvedEndTime
      })
    ) {
      showNotice(t('modals.editEvent.errors.endBeforeStart'));
      if (effectiveSupportsMultiDay && date && effectiveEndDate && effectiveEndDate < date) {
        endDateRef.current?.focus();
      } else {
        endTimeRef.current?.focus();
      }
      return;
    }

    const normalizedEndDate = effectiveSupportsMultiDay
      ? effectiveEndDate && effectiveEndDate !== date
        ? effectiveEndDate
        : null
      : preservedUnsupportedEndDate;
    const normalizedComplete = complete
      ? useBooleanTaskCompletion
        ? true
        : typeof complete === 'string'
          ? complete
          : DateTime.now().toISO() || true
      : false;
    const completedValue: string | boolean | null | undefined = effectiveIsTask
      ? normalizedComplete
      : initialWasTask && (isSameCalendarEdit || selectedCalendar.type === 'local')
        ? null
        : undefined;

    const timeInfo = effectiveAllDay
      ? { allDay: true as const }
      : { allDay: false as const, startTime: startTime || '', endTime: resolvedEndTime || null };

    const effectiveTimezone =
      initialEvent?.timezone ||
      PluginState.getSettings().displayTimezone ||
      Intl.DateTimeFormat().resolvedOptions().timeZone;

    let eventData: Partial<OFCEvent>;

    if (effectiveRecurrenceType === 'rrule' && initialEvent?.type === 'rrule') {
      eventData = {
        type: 'rrule',
        startDate: date || initialEvent.startDate || '',
        endDate: normalizedEndDate,
        rrule: initialEvent.rrule
          ? normalizeRRuleUntil(initialEvent.rrule, effectiveAllDay, effectiveTimezone)
          : '',
        skipDates: initialEvent.skipDates || [],
        isTask: effectiveIsTask
      };
    } else if (effectiveRecurrenceType === 'none') {
      eventData = {
        type: 'single',
        date: date || '',
        endDate: normalizedEndDate,
        ...(completedValue !== undefined ? { completed: completedValue } : {})
      };
    } else {
      const recurringData: Partial<OFCEvent> & { type: 'recurring' } = {
        type: 'recurring',
        startRecur: date || undefined,
        endDate: normalizedEndDate,
        endRecur: endRecur,
        isTask: effectiveIsTask,
        skipDates:
          initialEvent?.type === 'recurring' || initialEvent?.type === 'rrule'
            ? initialEvent.skipDates || []
            : [],
        repeatInterval: repeatInterval > 1 ? repeatInterval : undefined
      };

      const startDateUnchanged = date === (initialStartDate || '');
      if (effectiveRecurrenceType === 'daily') {
        recurringData.fcrDaily = true;
      } else if (effectiveRecurrenceType === 'weekly') {
        const resolvedDays = daysOfWeek.length > 0 ? daysOfWeek : [getDefaultWeekdayCode(date)];
        recurringData.daysOfWeek = resolvedDays as ('U' | 'M' | 'T' | 'W' | 'R' | 'F' | 'S')[];
      } else if (effectiveRecurrenceType === 'monthly') {
        // START MODIFICATION
        if (monthlyMode === 'onThe') {
          recurringData.repeatOn = { week: repeatOnWeek, weekday: repeatOnWeekday };
          recurringData.dayOfMonth = undefined; // Ensure mutual exclusivity
        } else if (
          startDateUnchanged &&
          initialEvent?.type === 'recurring' &&
          initialEvent.dayOfMonth !== undefined
        ) {
          recurringData.dayOfMonth = initialEvent.dayOfMonth;
          recurringData.repeatOn = undefined;
        } else if (date) {
          recurringData.dayOfMonth = DateTime.fromISO(date).day;
          recurringData.repeatOn = undefined; // Ensure mutual exclusivity
        }
        // END MODIFICATION
      } else if (effectiveRecurrenceType === 'yearly') {
        if (
          startDateUnchanged &&
          initialEvent?.type === 'recurring' &&
          initialEvent.month !== undefined &&
          initialEvent.dayOfMonth !== undefined
        ) {
          recurringData.month = initialEvent.month;
          recurringData.dayOfMonth = initialEvent.dayOfMonth;
        } else if (date) {
          const dt = DateTime.fromISO(date);
          recurringData.month = dt.month;
          recurringData.dayOfMonth = dt.day;
        }
      }
      eventData = recurringData;
    }

    let parsedSubCategory: string | undefined;
    let parsedTitle: string;

    if (enableCategory) {
      const keepUncategorizedHyphenTitle =
        !category.trim() ||
        (mode === 'edit' &&
          Boolean(initialEvent) &&
          !initialEvent?.subCategory &&
          title === (initialEvent?.title || ''));
      if (keepUncategorizedHyphenTitle) {
        parsedSubCategory = undefined;
        parsedTitle = title;
      } else {
        // When advanced categorization is enabled, the title input contains "SubCategory - Title"
        // and the category is managed separately in the category input field
        const parsed = parseSubcategoryTitle(title);
        parsedSubCategory = parsed.subCategory;
        parsedTitle = parsed.title;
      }
    } else {
      // When advanced categorization is disabled, preserve existing subCategory on edit.
      parsedSubCategory = mode === 'edit' ? initialEvent?.subCategory : undefined;
      parsedTitle = title;
    }

    const finalEvent = {
      title: parsedTitle,
      category: category || undefined,
      display: display !== 'auto' ? display : initialEvent?.display === 'auto' ? 'auto' : undefined,
      subCategory: parsedSubCategory,
      location: location || undefined,
      description: description || undefined,
      ...(mode === 'edit' && initialEvent?.url !== undefined ? { url: initialEvent.url } : {}),
      ...(mode === 'edit' && initialEvent?.endReminder !== undefined
        ? { endReminder: initialEvent.endReminder }
        : {}),
      ...(mode === 'edit' && effectiveIsTask && initialEvent?.icalTask !== undefined
        ? { icalTask: initialEvent.icalTask }
        : {}),
      ...(mode === 'edit' && isSameCalendarEdit && initialEvent?.eventColor !== undefined
        ? { eventColor: initialEvent.eventColor }
        : {}),
      ...(mode === 'edit' && isSameCalendarEdit && initialEvent?.attendees !== undefined
        ? { attendees: initialEvent.attendees }
        : {}),

      notify: notifyValue !== '' ? { value: Number(notifyValue) } : undefined,
      alarms: computeSubmittedAlarms(
        supportsProviderNotifications,
        providerNotifyTouched,
        providerNotifyValue,
        initialEvent?.alarms
      ),
      ...timeInfo,
      ...eventData,
      ...(!effectiveAllDay && (initialEvent?.timezone || PluginState.getSettings().displayTimezone)
        ? { timezone: effectiveTimezone }
        : {})
    } as OFCEvent;

    await submit(finalEvent, calendarIndex);
  };

  const meetingUrl = extractMeetingUrl({
    location,
    description,
    url: initialEvent?.url
  });

  // Modal-scoped keyboard shortcuts (Mod+Enter/S save, Mod+Shift+Backspace delete,
  // Linux/GTK-style Alt+<key> mnemonics). Strict Alt && !Ctrl && !Meta keeps AltGr safe.
  const shortcutsRef = useRef<((e: KeyboardEvent) => void) | null>(null);
  shortcutsRef.current = (e: KeyboardEvent) => {
    if (e.defaultPrevented || !isModalTopMost(modalWrapRef.current)) {
      setIsAltPeeking(false);
      return;
    }
    if (e.key === 'Alt') {
      if (
        !e.ctrlKey &&
        !e.metaKey &&
        !isAltGraphEvent(e) &&
        !e.repeat &&
        !showKbdHints &&
        kbdEnabled
      ) {
        setIsAltPeeking(true);
      }
      return;
    }
    if (!e.altKey || isAltGraphEvent(e)) {
      setIsAltPeeking(false);
    }
    if (e.isComposing) return;

    const isMod = isModChord(e, isMac);
    const lowerKey = e.key.length === 1 ? e.key.toLowerCase() : e.key;

    if (isMod && !e.altKey && !e.shiftKey && (e.key === 'Enter' || lowerKey === 's')) {
      e.preventDefault();
      e.stopPropagation();
      submitBtnRef.current?.click();
      return;
    }

    if (
      deleteEvent &&
      ((isMod && !e.altKey && e.shiftKey && e.key === 'Backspace') ||
        (e.altKey &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.shiftKey &&
          e.key === 'Delete' &&
          !isEditableElement(e.target)))
    ) {
      e.preventDefault();
      e.stopPropagation();
      void deleteEvent();
      return;
    }

    // Alt+<letter> mnemonics (never fire on AltGr = Ctrl+Alt)
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;

    const isKey = (letter: string, code: string) => lowerKey === letter || e.code === code;

    if (isKey('a', 'KeyA')) {
      if (!isInheritedFieldLocked && effectiveSupportsTimedEvents) {
        e.preventDefault();
        e.stopPropagation();
        handleAllDayChange(!effectiveAllDay);
      }
    } else if (isKey('t', 'KeyT')) {
      if (supportsTasks && !isTaskOnlyCalendar && !taskToggleDisabledByRecurrence) {
        e.preventDefault();
        e.stopPropagation();
        setIsTask(prev => !prev);
      }
    } else if (isKey('x', 'KeyX')) {
      if (supportsTasks && effectiveIsTask && !isRecurringSeries) {
        e.preventDefault();
        e.stopPropagation();
        setComplete(prev =>
          !prev ? (useBooleanTaskCompletion ? true : DateTime.now().toISO()) : false
        );
      }
    } else if (isKey('o', 'KeyO')) {
      if (open) {
        e.preventDefault();
        e.stopPropagation();
        void open();
      }
    } else if (isKey('j', 'KeyJ')) {
      if (meetingUrl) {
        e.preventDefault();
        e.stopPropagation();
        openExternalUrl(meetingUrl);
      }
    } else if (isKey('r', 'KeyR')) {
      const details = advancedDetailsRef.current;
      if (details) {
        e.preventDefault();
        e.stopPropagation();
        const active = details.ownerDocument.activeElement;
        if (details.open && active && details.contains(active)) {
          details.open = false;
        } else {
          details.open = true;
          repeatsRef.current?.focus();
        }
      }
    } else if (isKey('d', 'KeyD')) {
      e.preventDefault();
      e.stopPropagation();
      startDateRef.current?.focus();
    } else if (isKey('s', 'KeyS')) {
      e.preventDefault();
      e.stopPropagation();
      if (startTimeRef.current && !startTimeRef.current.disabled) {
        startTimeRef.current.focus();
      } else {
        allDayRef.current?.focus();
      }
    } else if (isKey('c', 'KeyC')) {
      e.preventDefault();
      e.stopPropagation();
      calendarRef.current?.focus();
    } else if (isKey('l', 'KeyL')) {
      e.preventDefault();
      e.stopPropagation();
      locationRef.current?.focus();
    } else if (isKey('n', 'KeyN')) {
      e.preventDefault();
      e.stopPropagation();
      descriptionRef.current?.focus();
    } else if (isKey('g', 'KeyG')) {
      const catInput = categoryWrapRef.current?.querySelector<HTMLInputElement>('input');
      if (catInput) {
        e.preventDefault();
        e.stopPropagation();
        catInput.focus();
      }
    } else if (isKey('m', 'KeyM')) {
      const remInput = reminderWrapRef.current?.querySelector<HTMLInputElement>('input');
      if (remInput) {
        e.preventDefault();
        e.stopPropagation();
        remInput.focus();
      }
    }
  };

  useEffect(() => {
    if (!kbdEnabled) return;
    const doc = modalWrapRef.current?.ownerDocument ?? activeDocument;
    const win = doc.defaultView ?? window;
    const onKeyDown = (e: KeyboardEvent) => shortcutsRef.current?.(e);
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Alt' || e.key === 'AltGraph') setIsAltPeeking(false);
    };
    const onBlur = () => setIsAltPeeking(false);

    doc.addEventListener('keydown', onKeyDown);
    doc.addEventListener('keyup', onKeyUp);
    win.addEventListener('blur', onBlur);
    return () => {
      doc.removeEventListener('keydown', onKeyDown);
      doc.removeEventListener('keyup', onKeyUp);
      win.removeEventListener('blur', onBlur);
    };
  }, [kbdEnabled]);

  const modalClassName = [
    'full-calendar-edit-modal',
    showKbdHints ? 'ofc-kbd-hints-on' : '',
    isAltPeeking ? 'ofc-kbd-peek' : ''
  ]
    .filter(Boolean)
    .join(' ');

  const handleWrapperKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (isPlainEscapeEvent(e.nativeEvent) && !e.defaultPrevented && isEditableElement(e.target)) {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopImmediatePropagation?.();
      const win = modalWrapRef.current?.ownerDocument?.defaultView ?? window;
      if (e.target instanceof win.HTMLElement) {
        e.target.blur();
      }
      modalWrapRef.current?.focus();
    }
  };

  return (
    <div
      ref={modalWrapRef}
      tabIndex={-1}
      className={modalClassName}
      onKeyDown={handleWrapperKeyDown}
    >
      <form onSubmit={e => void handleSubmit(e)}>
        <div className="modal-header">
          <h2>
            {mode === 'edit' ? t('modals.editEvent.title.edit') : t('modals.editEvent.title.new')}
          </h2>
          {open && (
            <button
              type="button"
              className="mod-subtle"
              data-ofc-kbd={kbdBadge('Alt+o')}
              onClick={() => void open()}
            >
              {t('modals.editEvent.buttons.openNote')}
            </button>
          )}
        </div>

        <div className="premium-title-item">
          <div
            className={`ofc-premium-title-wrap ${isInheritedFieldLocked ? 'is-override-disabled' : ''}`}
            onClick={isInheritedFieldLocked ? onAttemptEditInherited : undefined}
            title={isInheritedFieldLocked ? disabledTooltip : ''}
          >
            <input
              ref={titleRef}
              type="text"
              value={title}
              placeholder={t('modals.editEvent.fields.title.placeholder') || 'Event Title'}
              required
              onChange={e => setTitle(e.target.value)}
              readOnly={isInheritedFieldLocked}
              className="ofc-premium-title-input"
            />
          </div>
        </div>

        <div className="ofc-premium-fields-row">
          {enableCategory && (
            <div className="premium-field-col" ref={categoryWrapRef}>
              <div
                className={`ofc-premium-input-wrap ${isInheritedFieldLocked ? 'is-override-disabled' : ''}`}
                onClick={isInheritedFieldLocked ? onAttemptEditInherited : undefined}
                title={
                  isInheritedFieldLocked
                    ? disabledTooltip
                    : kbdEnabled
                      ? `(${formatChord('Alt+g', isMac)})`
                      : ''
                }
              >
                <Icon name="tag" />
                <AutocompleteInput
                  id="category-autocomplete"
                  value={category}
                  onChange={setCategory}
                  suggestions={availableCategories}
                  placeholder={
                    t('modals.editEvent.fields.category.placeholder') || 'Category (optional)'
                  }
                  readOnly={isInheritedFieldLocked}
                />
              </div>
            </div>
          )}

          <div className="premium-field-col">
            <div className="ofc-premium-input-wrap">
              <Icon name="map-pin" />
              <input
                ref={locationRef}
                type="text"
                value={location}
                title={kbdEnabled ? `(${formatChord('Alt+l', isMac)})` : undefined}
                placeholder={t('modals.editEvent.fields.location.placeholder') || 'Add location...'}
                onChange={e => setLocation(e.target.value)}
              />
              {(() => {
                const normalizedLoc = normalizeEventLocation(location);
                if (!normalizedLoc || !isHttpLocationUrl(normalizedLoc)) {
                  return null;
                }
                return (
                  <button
                    type="button"
                    className="clickable-icon ofc-location-open-btn"
                    title={t('modals.editEvent.buttons.openLocationUrl')}
                    aria-label={t('modals.editEvent.buttons.openLocationUrl')}
                    onClick={() => openExternalUrl(normalizedLoc)}
                  >
                    <Icon name="external-link" />
                  </button>
                );
              })()}
            </div>
          </div>
        </div>

        {meetingUrl && (
          <div className="ofc-join-meeting-row">
            <button
              type="button"
              className="ofc-join-meeting-btn"
              data-ofc-kbd={kbdBadge('Alt+j')}
              onClick={() => openExternalUrl(meetingUrl)}
            >
              <Icon name="video" />
              <span>{t('modals.editEvent.buttons.joinMeeting')}</span>
            </button>
          </div>
        )}

        <div className="premium-field-full">
          <div className="ofc-premium-input-wrap ofc-premium-textarea-wrap">
            <Icon name="align-left" />
            <textarea
              ref={descriptionRef}
              value={description}
              title={kbdEnabled ? `(${formatChord('Alt+n', isMac)})` : undefined}
              placeholder={
                t('modals.editEvent.fields.description.placeholder') || 'Add description...'
              }
              onChange={e => setDescription(e.target.value)}
              rows={3}
            />
          </div>
        </div>

        {mode === 'edit' && isSameCalendarEdit && (
          <EventAttendeesList attendees={initialEvent?.attendees} />
        )}

        <div className="setting-item">
          <div className="setting-item-info">
            <div className="setting-item-name" data-ofc-kbd={kbdBadge('Alt+c')}>
              {t('modals.editEvent.fields.inCalendar.label')}
            </div>
          </div>
          <div className="setting-item-control">
            <select
              ref={calendarRef}
              value={calendars[calendarIndex]?.id || ''}
              onChange={e => {
                const nextIndex = calendars.findIndex(calendar => calendar.id === e.target.value);
                if (nextIndex !== -1) setCalendarIndex(nextIndex);
              }}
            >
              {calendarOptions.map(option => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="setting-item">
          <div className="setting-item-info">
            <div className="setting-item-name" data-ofc-kbd={kbdBadge('Alt+d')}>
              {t('modals.editEvent.fields.date.label')}
            </div>
          </div>
          <div className="setting-item-control">
            <div className="ofc-date-inputs-wrap">
              <input
                ref={startDateRef}
                type="date"
                value={date}
                required={
                  !isRecurring ||
                  (!date &&
                    ((recurrenceType === 'monthly' &&
                      monthlyMode === 'dayOfMonth' &&
                      !(
                        initialEvent?.type === 'recurring' && initialEvent.dayOfMonth !== undefined
                      )) ||
                      (recurrenceType === 'yearly' &&
                        !(
                          initialEvent?.type === 'recurring' &&
                          initialEvent.month !== undefined &&
                          initialEvent.dayOfMonth !== undefined
                        ))))
                }
                aria-label={t('modals.editEvent.fields.date.startLabel')}
                onChange={e => handleStartDateChange(e.target.value)}
              />
              {effectiveSupportsMultiDay && (
                <>
                  <span>➔</span>
                  <input
                    ref={endDateRef}
                    type="date"
                    value={endDate || date}
                    aria-label={t('modals.editEvent.fields.date.endLabel')}
                    title={
                      isRecurringSeries
                        ? t('modals.editEvent.tooltips.recurringEndDate')
                        : t('modals.editEvent.tooltips.endDate')
                    }
                    onChange={e => handleEndDateChange(e.target.value)}
                  />
                </>
              )}
            </div>
          </div>
        </div>

        <div className={`setting-item time-setting-item ${effectiveAllDay ? 'is-disabled' : ''}`}>
          <div className="setting-item-info">
            <div className="setting-item-name" data-ofc-kbd={kbdBadge('Alt+s')}>
              {t('modals.editEvent.fields.time.label')}
            </div>
          </div>
          <div className="setting-item-control time-group">
            <div className="ofc-time-inputs-wrap">
              <input
                ref={startTimeRef}
                type="time"
                value={effectiveAllDay ? '' : startTime}
                required={!effectiveAllDay}
                disabled={effectiveAllDay || !effectiveSupportsTimedEvents}
                onChange={e => handleStartTimeChange(e.target.value)}
                onBlur={handleStartTimeBlur}
              />
              <span>➔</span>
              <input
                ref={endTimeRef}
                type="time"
                value={effectiveAllDay ? '' : endTime}
                disabled={effectiveAllDay || !effectiveSupportsTimedEvents}
                onChange={e => handleEndTimeChange(e.target.value)}
                onBlur={handleEndTimeBlur}
              />
            </div>
            <label
              className={`all-day-toggle-label ${effectiveAllDay ? 'is-checked' : ''}`}
              title={isInheritedFieldLocked ? disabledTooltip : ''}
              data-ofc-kbd={kbdBadge('Alt+a')}
            >
              <input
                ref={allDayRef}
                type="checkbox"
                checked={effectiveAllDay}
                onChange={e => handleAllDayChange(e.target.checked)}
                disabled={isInheritedFieldLocked || !effectiveSupportsTimedEvents}
              />
              <span>{t('modals.editEvent.fields.options.allDay')}</span>
            </label>
          </div>
        </div>

        {supportsTasks ? (
          <div className="setting-item">
            <div className="setting-item-info">
              <div className="setting-item-name">{t('modals.editEvent.fields.options.label')}</div>
            </div>
            <div className="setting-item-control options-group">
              <label
                title={
                  isTaskOnlyCalendar
                    ? t('modals.editEvent.tooltips.taskOnlyCalendar')
                    : taskToggleDisabledByRecurrence
                      ? t('modals.editEvent.tooltips.caldavTaskRecurrence')
                      : t('modals.editEvent.tooltips.task')
                }
                data-ofc-kbd={kbdBadge('Alt+t')}
              >
                <input
                  type="checkbox"
                  checked={effectiveIsTask}
                  onChange={e => setIsTask(e.target.checked)}
                  disabled={isTaskOnlyCalendar || taskToggleDisabledByRecurrence}
                />
                <span> {t('modals.editEvent.fields.options.isTask')}</span>
              </label>
              {effectiveIsTask && (
                <label
                  title={
                    isRecurringSeries ? t('modals.editEvent.tooltips.recurringTaskCompletion') : ''
                  }
                  data-ofc-kbd={kbdBadge('Alt+x')}
                >
                  <input
                    type="checkbox"
                    checked={isRecurringSeries ? false : !!complete}
                    onChange={e =>
                      !isRecurringSeries &&
                      setComplete(
                        e.target.checked
                          ? useBooleanTaskCompletion
                            ? true
                            : DateTime.now().toISO()
                          : false
                      )
                    }
                    disabled={isRecurringSeries}
                  />
                  <span> {t('modals.editEvent.fields.options.completed')}</span>
                </label>
              )}
            </div>
          </div>
        ) : (
          mode === 'edit' &&
          initialWasTask &&
          isTask && (
            <div className="setting-item">
              <div className="setting-item-info">
                <div className="setting-item-name">
                  {t('modals.editEvent.fields.options.label')}
                </div>
                <div className="setting-item-description">
                  {t('modals.editEvent.tooltips.tasksUnsupportedOnCalendar')}
                </div>
              </div>
            </div>
          )
        )}

        {enableReminders && (
          <div
            className={`setting-item ofc-notify-setting-item ${supportsProviderNotifications ? 'has-dual-reminders' : ''}`}
          >
            <div className="setting-item-info">
              <div className="setting-item-name" data-ofc-kbd={kbdBadge('Alt+m')}>
                {t('modals.editEvent.fields.notification.label')}
              </div>
            </div>
            <div className="setting-item-control ofc-notify-group" ref={reminderWrapRef}>
              {(() => {
                const commonProps = {
                  suggestions: reminderSuggestions,
                  placeholder: t('modals.editEvent.fields.notification.placeholder'),
                  unitLabel: t('modals.editEvent.fields.notification.unitMinutes'),
                  clearAriaLabel: t('modals.editEvent.fields.notification.clear')
                };
                const obsidianInput = (
                  <ReminderInput
                    {...commonProps}
                    value={notifyValue}
                    onChange={setNotifyValue}
                    max={1440}
                    maxExceededMessage={t('modals.editEvent.fields.notification.maxMinutesError', {
                      max: 1440
                    })}
                    ariaLabel={t('modals.editEvent.fields.notification.obsidianLabel')}
                    title={t('modals.editEvent.fields.notification.obsidianTooltip')}
                  />
                );
                return supportsProviderNotifications ? (
                  <>
                    <div className="ofc-notify-field">
                      <span className="ofc-notify-field-label">
                        {t('modals.editEvent.fields.notification.obsidianLabel')}
                      </span>
                      {obsidianInput}
                    </div>
                    <div className="ofc-notify-field">
                      <span className="ofc-notify-field-label">
                        {t('modals.editEvent.fields.notification.providerLabel')}
                      </span>
                      <ReminderInput
                        {...commonProps}
                        value={providerNotifyValue}
                        onChange={val => {
                          setProviderNotifyValue(val);
                          setProviderNotifyTouched(true);
                        }}
                        ariaLabel={t('modals.editEvent.fields.notification.providerLabel')}
                        title={t('modals.editEvent.fields.notification.providerTooltip')}
                      />
                    </div>
                  </>
                ) : (
                  obsidianInput
                );
              })()}
            </div>
          </div>
        )}

        <details className="ofc-advanced-options-details" ref={advancedDetailsRef}>
          <summary data-ofc-kbd={kbdBadge('Alt+r')}>
            {t('modals.editEvent.advancedOptions') || 'Advanced Options'}
          </summary>
          <div className="ofc-advanced-options-content">
            {enableBackgroundEvents && (
              <div className="setting-item">
                <div
                  className="setting-item-info"
                  title={
                    t('modals.editEvent.fields.display.tooltip') ||
                    'Choose how this event appears on the calendar'
                  }
                >
                  <div className="setting-item-name">
                    {t('modals.editEvent.fields.display.label')}
                  </div>
                </div>
                <div
                  className={`setting-item-control ${isInheritedFieldLocked ? 'is-override-disabled' : ''}`}
                  onClick={isInheritedFieldLocked ? onAttemptEditInherited : undefined}
                  title={isInheritedFieldLocked ? disabledTooltip : ''}
                >
                  <select
                    value={display}
                    onChange={e => setDisplay(e.target.value as typeof display)}
                    disabled={isInheritedFieldLocked}
                  >
                    <option value="auto">
                      {t('modals.editEvent.fields.display.options.auto')}
                    </option>
                    <option value="background">
                      {t('modals.editEvent.fields.display.options.background')}
                    </option>
                    <option value="none">
                      {t('modals.editEvent.fields.display.options.none')}
                    </option>
                    {display !== 'auto' && display !== 'background' && display !== 'none' && (
                      <option value={display}>{display}</option>
                    )}
                  </select>
                </div>
              </div>
            )}

            <div className="setting-item">
              <div className="setting-item-info">
                <div className="setting-item-name">
                  {t('modals.editEvent.fields.repeats.label')}
                </div>
              </div>
              <div className="setting-item-control">
                <select
                  ref={repeatsRef}
                  value={effectiveRecurrenceType}
                  onChange={e => {
                    const nextRecurrence = e.target.value as RecurrenceType;
                    setRecurrenceType(nextRecurrence);
                    if (nextRecurrence === 'weekly' && daysOfWeek.length === 0) {
                      setDaysOfWeek([getDefaultWeekdayCode(date)]);
                    }
                  }}
                  disabled={repeatsSelectDisabled}
                  title={
                    isChildOverride
                      ? disabledTooltip
                      : isCalDAVTaskCalendar || isCalDAVEventTask
                        ? t('modals.editEvent.tooltips.caldavTaskRecurrence')
                        : recurringTooltip
                  }
                >
                  <option value="none">{t('modals.editEvent.fields.repeats.options.none')}</option>
                  {isRruleEvent && (
                    <option value="rrule">
                      {t('modals.editEvent.fields.repeats.options.custom')}
                    </option>
                  )}
                  <option value="daily">
                    {t('modals.editEvent.fields.repeats.options.daily')}
                  </option>
                  <option value="weekly">
                    {t('modals.editEvent.fields.repeats.options.weekly')}
                  </option>
                  <option value="monthly">
                    {t('modals.editEvent.fields.repeats.options.monthly')}
                  </option>
                  <option value="yearly">
                    {t('modals.editEvent.fields.repeats.options.yearly')}
                  </option>
                </select>
              </div>
            </div>
            {isRecurring && (
              <div className="setting-item">
                <div className="setting-item-info"></div>
                <div className="setting-item-control u-flex-align-center u-gap-8px">
                  <span>{t('modals.editEvent.fields.repeats.repeatEvery')}</span>
                  <input
                    type="number"
                    min="1"
                    value={repeatInterval}
                    onChange={e => setRepeatInterval(parseInt(e.target.value, 10) || 1)}
                    className="u-w-60px"
                  />
                  <span>
                    {recurrenceType === 'daily' &&
                      (repeatInterval > 1
                        ? t('modals.editEvent.fields.repeats.days')
                        : t('modals.editEvent.fields.repeats.day'))}
                    {recurrenceType === 'weekly' &&
                      (repeatInterval > 1
                        ? t('modals.editEvent.fields.repeats.weeks')
                        : t('modals.editEvent.fields.repeats.week'))}
                    {recurrenceType === 'monthly' &&
                      (repeatInterval > 1
                        ? t('modals.editEvent.fields.repeats.months')
                        : t('modals.editEvent.fields.repeats.month'))}
                    {recurrenceType === 'yearly' &&
                      (repeatInterval > 1
                        ? t('modals.editEvent.fields.repeats.years')
                        : t('modals.editEvent.fields.repeats.year'))}
                  </span>
                </div>
              </div>
            )}

            {isRecurring && (
              <>
                {recurrenceType === 'weekly' && (
                  <div className="setting-item">
                    <div className="setting-item-info">
                      <div className="setting-item-name">
                        {t('modals.editEvent.fields.repeats.repeatOn')}
                      </div>
                    </div>
                    <div className="setting-item-control">
                      <DaySelect value={daysOfWeek} onChange={setDaysOfWeek} />
                    </div>
                  </div>
                )}
                {recurrenceType === 'monthly' && date && (
                  <div className="setting-item">
                    <div className="setting-item-info"></div>
                    <div className="setting-item-control u-display-block">
                      <div>
                        <input
                          type="radio"
                          id="monthly-day-of-month"
                          name="monthly-mode"
                          value="dayOfMonth"
                          checked={monthlyMode === 'dayOfMonth'}
                          onChange={() => setMonthlyMode('dayOfMonth')}
                        />
                        <label htmlFor="monthly-day-of-month">
                          {' '}
                          {t('modals.editEvent.fields.repeats.onDay', {
                            day: DateTime.fromISO(date).day
                          })}
                        </label>
                      </div>
                      <div className="u-flex-align-center u-gap-8px u-mt-8px">
                        <input
                          type="radio"
                          id="monthly-on-the"
                          name="monthly-mode"
                          value="onThe"
                          checked={monthlyMode === 'onThe'}
                          onChange={() => setMonthlyMode('onThe')}
                        />
                        <label htmlFor="monthly-on-the">
                          {t('modals.editEvent.fields.repeats.onThe')}
                        </label>
                        <select
                          value={repeatOnWeek}
                          onChange={e => setRepeatOnWeek(parseInt(e.target.value, 10))}
                          disabled={monthlyMode !== 'onThe'}
                        >
                          <option value="1">
                            {t('modals.editEvent.fields.repeats.ordinal.first')}
                          </option>
                          <option value="2">
                            {t('modals.editEvent.fields.repeats.ordinal.second')}
                          </option>
                          <option value="3">
                            {t('modals.editEvent.fields.repeats.ordinal.third')}
                          </option>
                          <option value="4">
                            {t('modals.editEvent.fields.repeats.ordinal.fourth')}
                          </option>
                          <option value="-1">
                            {t('modals.editEvent.fields.repeats.ordinal.last')}
                          </option>
                        </select>
                        <select
                          value={repeatOnWeekday}
                          onChange={e => setRepeatOnWeekday(parseInt(e.target.value, 10))}
                          disabled={monthlyMode !== 'onThe'}
                        >
                          {[
                            t('settings.weekdays.sunday'),
                            t('settings.weekdays.monday'),
                            t('settings.weekdays.tuesday'),
                            t('settings.weekdays.wednesday'),
                            t('settings.weekdays.thursday'),
                            t('settings.weekdays.friday'),
                            t('settings.weekdays.saturday')
                          ].map((day, index) => (
                            <option key={index} value={index}>
                              {day}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>
                )}
                {recurrenceType === 'yearly' && date && (
                  <div className="setting-item">
                    <div className="setting-item-info"></div>
                    <div className="setting-item-control">
                      {t('modals.editEvent.fields.repeats.yearlyText', {
                        date: DateTime.fromISO(date).toFormat('MMMM d')
                      })}
                    </div>
                  </div>
                )}

                <div className="setting-item">
                  <div className="setting-item-info">
                    <div className="setting-item-name">
                      {t('modals.editEvent.fields.repeats.endRepeat')}
                    </div>
                  </div>
                  <div className="setting-item-control">
                    <input
                      type="date"
                      value={endRecur || ''}
                      onChange={e => setEndRecur(e.target.value || undefined)}
                    />
                  </div>
                </div>
              </>
            )}
          </div>
        </details>

        <div className="modal-footer">
          <div className="footer-actions-left">
            {deleteEvent && (
              <button
                type="button"
                className="mod-warning"
                data-ofc-kbd={kbdBadge('Mod+Shift+Backspace')}
                onClick={() => void deleteEvent()}
              >
                {t('modals.editEvent.buttons.delete') || 'Delete'}
              </button>
            )}
          </div>
          <div className="footer-actions-right">
            <button
              ref={submitBtnRef}
              type="submit"
              className="mod-cta"
              data-ofc-kbd={kbdBadge('Mod+Enter')}
            >
              {t('modals.editEvent.buttons.save') || 'Save Event'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
