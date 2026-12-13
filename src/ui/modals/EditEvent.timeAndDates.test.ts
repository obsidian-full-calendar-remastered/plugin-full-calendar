/**
 * @jest-environment jsdom
 */
import * as React from 'react';
import { createRoot, Root } from 'react-dom/client';
import { act } from 'react';
import { EditEvent } from './EditEvent';
import { PluginState } from '../../core/PluginState';
import {
  CalendarProviderCapabilities,
  resolveProviderSupportsMultiDay
} from '../../providers/Provider';
import { OFCEvent } from '../../types';
import { showNotice } from '../../utils/showNotice';

jest.mock('../../utils/showNotice', () => ({
  showNotice: jest.fn()
}));

jest.mock('../../features/i18n/i18n', () => ({
  t: (key: string) => {
    const map: Record<string, string> = {
      'modals.editEvent.fields.date.label': 'Date',
      'modals.editEvent.fields.date.startLabel': 'Start date',
      'modals.editEvent.fields.date.endLabel': 'End date',
      'modals.editEvent.fields.time.label': 'Time',
      'modals.editEvent.fields.options.allDay': 'All day',
      'modals.editEvent.fields.options.isTask': 'Task',
      'modals.editEvent.tooltips.endDate':
        'Date this event ends (defaults to the start date for single-day events).',
      'modals.editEvent.errors.startTimeRequired': 'Please enter a start time for timed events.',
      'modals.editEvent.errors.endBeforeStart':
        'End date and time cannot be earlier than start date and time.'
    };
    return map[key] ?? key;
  }
}));

describe('resolveProviderSupportsMultiDay', () => {
  it('respects explicit supportsMultiDay and falls back cleanly', () => {
    expect(
      resolveProviderSupportsMultiDay({
        canCreate: true,
        canEdit: true,
        canDelete: true,
        supportsMultiDay: true
      })
    ).toBe(true);
    expect(
      resolveProviderSupportsMultiDay({
        canCreate: true,
        canEdit: true,
        canDelete: true,
        supportsMultiDay: false
      })
    ).toBe(false);
    expect(
      resolveProviderSupportsMultiDay({
        canCreate: true,
        canEdit: true,
        canDelete: true,
        taskSupport: 'task-only'
      })
    ).toBe(false);
    expect(
      resolveProviderSupportsMultiDay(
        {
          canCreate: true,
          canEdit: true,
          canDelete: true,
          supportsMultiDay: true,
          supportsTaskMultiDay: false
        },
        true
      )
    ).toBe(false);
    expect(resolveProviderSupportsMultiDay(null)).toBe(false);
  });
});

describe('EditEvent multi-day endDate, all-day toggle auto-fill, and time validation', () => {
  let container: HTMLDivElement;
  let root: Root;

  const mockCapabilitiesById = new Map<string, CalendarProviderCapabilities>();

  const setInputValue = async (input: HTMLInputElement, value: string) => {
    await act(async () => {
      const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
      if (descriptor && typeof descriptor.set === 'function') {
        descriptor.set.call(input, value);
      } else {
        input.value = value;
      }
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
  };

  const blurInput = async (input: HTMLInputElement) => {
    await act(async () => {
      input.dispatchEvent(new FocusEvent('blur', { bubbles: false }));
      input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
  };

  const changeSelectValue = async (select: HTMLSelectElement, value: string) => {
    await act(async () => {
      const descriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
      if (descriptor && typeof descriptor.set === 'function') {
        descriptor.set.call(select, value);
      } else {
        select.value = value;
      }
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
  };

  const clickCheckbox = async (checkbox: HTMLInputElement) => {
    await act(async () => {
      checkbox.click();
    });
  };

  const submitForm = async () => {
    const form = container.querySelector('form') as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
  };

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    mockCapabilitiesById.clear();
    jest.mocked(showNotice).mockReset();

    jest.spyOn(PluginState, 'getSettings').mockReturnValue({
      displayTimezone: 'UTC'
    } as ReturnType<typeof PluginState.getSettings>);

    jest.spyOn(PluginState, 'getProviderRegistry').mockReturnValue({
      getInstance: (id: string) => {
        const capabilities = mockCapabilitiesById.get(id);
        return capabilities ? { getCapabilities: () => capabilities } : undefined;
      }
    } as unknown as ReturnType<typeof PluginState.getProviderRegistry>);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    jest.restoreAllMocks();
  });

  const calendars = [
    { id: 'google_1', name: 'Google Calendar', type: 'google' as const },
    { id: 'gtasks_1', name: 'Google Tasks', type: 'googletasks' as const },
    { id: 'caldav_1', name: 'CalDAV Calendar', type: 'caldav' as const }
  ];

  const setupCapabilities = () => {
    mockCapabilitiesById.set('google_1', {
      canCreate: true,
      canEdit: true,
      canDelete: true,
      supportsMultiDay: true,
      taskSupport: 'optional'
    });
    mockCapabilitiesById.set('gtasks_1', {
      canCreate: true,
      canEdit: true,
      canDelete: true,
      supportsMultiDay: false,
      supportsTimedEvents: false,
      taskSupport: 'task-only'
    });
    mockCapabilitiesById.set('caldav_1', {
      canCreate: true,
      canEdit: true,
      canDelete: true,
      supportsMultiDay: true,
      supportsTaskMultiDay: false,
      supportsRecurrence: true,
      supportsRecurringTasks: false,
      taskSupport: 'optional'
    });
  };

  it('shows End Date defaulted to Start Date on multi-day calendars and hides it on single-day calendars', async () => {
    setupCapabilities();
    const submit = jest.fn<Promise<void>, [OFCEvent, number]>().mockResolvedValue(undefined);

    await act(async () => {
      root.render(
        React.createElement(EditEvent, {
          mode: 'create',
          calendars,
          defaultCalendarIndex: 0,
          enableCategory: false,
          enableReminders: false,
          initialEvent: {
            type: 'single',
            title: 'Conference',
            date: '2026-06-10',
            allDay: true
          },
          submit
        })
      );
    });

    const startInput = container.querySelector(
      'input[aria-label="Start date"]'
    ) as HTMLInputElement;
    const endInput = container.querySelector('input[aria-label="End date"]') as HTMLInputElement;
    expect(startInput.value).toBe('2026-06-10');
    expect(endInput).not.toBeNull();
    expect(endInput.value).toBe('2026-06-10');

    // Set a 3-day span
    await setInputValue(endInput, '2026-06-12');

    // Switch to Google Tasks (single-day only): End Date is hidden
    const calSelect = container.querySelector('select') as HTMLSelectElement;
    await changeSelectValue(calSelect, 'gtasks_1');
    expect(container.querySelector('input[aria-label="End date"]')).toBeNull();

    // Switch back to Google Calendar: previously entered End Date is preserved non-destructively
    await changeSelectValue(calSelect, 'google_1');
    const restoredEndInput = container.querySelector(
      'input[aria-label="End date"]'
    ) as HTMLInputElement;
    expect(restoredEndInput.value).toBe('2026-06-12');

    await submitForm();
    expect(submit).toHaveBeenCalledTimes(1);
    const submitted = submit.mock.calls[0][0];
    expect(submitted.type).toBe('single');
    if (submitted.type === 'single') {
      expect(submitted.date).toBe('2026-06-10');
      expect(submitted.endDate).toBe('2026-06-12');
    }
  });

  it('hides End Date on CalDAV calendars when Task is ticked (VTODO does not persist endDate)', async () => {
    setupCapabilities();
    const submit = jest.fn().mockResolvedValue(undefined);

    await act(async () => {
      root.render(
        React.createElement(EditEvent, {
          mode: 'create',
          calendars,
          defaultCalendarIndex: 2,
          enableCategory: false,
          enableReminders: false,
          initialEvent: {
            type: 'single',
            title: 'CalDAV Item',
            date: '2026-06-10',
            allDay: true
          },
          submit
        })
      );
    });

    expect(container.querySelector('input[aria-label="End date"]')).not.toBeNull();

    const taskLabel = Array.from(container.querySelectorAll('label')).find(
      label => label.textContent?.trim() === 'Task'
    );
    const taskCheckbox = taskLabel?.querySelector('input[type="checkbox"]') as HTMLInputElement;
    await clickCheckbox(taskCheckbox);

    expect(container.querySelector('input[aria-label="End date"]')).toBeNull();
  });

  it('auto-fills 09:00 -> 10:00 when unticking All day and never overwrites existing endTime on startTime edit', async () => {
    setupCapabilities();
    const submit = jest.fn<Promise<void>, [OFCEvent, number]>().mockResolvedValue(undefined);

    await act(async () => {
      root.render(
        React.createElement(EditEvent, {
          mode: 'edit',
          calendars,
          defaultCalendarIndex: 0,
          enableCategory: false,
          enableReminders: false,
          initialEvent: {
            type: 'single',
            title: 'Late Night Deploy',
            date: '2026-06-10',
            endDate: null,
            allDay: true
          },
          submit
        })
      );
    });

    const allDayCheckbox = container.querySelector(
      '.all-day-toggle-label input[type="checkbox"]'
    ) as HTMLInputElement;
    expect(allDayCheckbox.checked).toBe(true);

    // Untick All day -> auto-fills 09:00 -> 10:00
    await clickCheckbox(allDayCheckbox);

    const timeInputs = container.querySelectorAll<HTMLInputElement>('input[type="time"]');
    const startTimeInput = timeInputs[0];
    const endTimeInput = timeInputs[1];
    expect(startTimeInput.value).toBe('09:00');
    expect(endTimeInput.value).toBe('10:00');

    // Editing startTime when endTime is already populated MUST NOT overwrite endTime
    await setInputValue(startTimeInput, '08:30');
    await blurInput(startTimeInput);
    expect(endTimeInput.value).toBe('10:00');

    await submitForm();
    expect(submit).toHaveBeenCalledTimes(1);
    const submitted = submit.mock.calls[0][0];
    expect(submitted.allDay).toBe(false);
    if (!submitted.allDay && submitted.type === 'single') {
      expect(submitted.date).toBe('2026-06-10');
      expect(submitted.endDate).toBeNull();
      expect(submitted.startTime).toBe('08:30');
      expect(submitted.endTime).toBe('10:00');
    }
  });

  it('never overwrites existing endTime or endDate when editing startTime on an existing timed event', async () => {
    setupCapabilities();
    const submit = jest.fn<Promise<void>, [OFCEvent, number]>().mockResolvedValue(undefined);

    await act(async () => {
      root.render(
        React.createElement(EditEvent, {
          mode: 'edit',
          calendars,
          defaultCalendarIndex: 0,
          enableCategory: false,
          enableReminders: false,
          initialEvent: {
            type: 'single',
            title: 'Workshop',
            date: '2026-06-10',
            endDate: null,
            allDay: false,
            startTime: '10:00',
            endTime: '14:00'
          },
          submit
        })
      );
    });

    const timeInputs = container.querySelectorAll<HTMLInputElement>('input[type="time"]');
    const startTimeInput = timeInputs[0];
    const endTimeInput = timeInputs[1];
    const endDateInput = container.querySelector(
      'input[aria-label="End date"]'
    ) as HTMLInputElement;

    // Move startTime earlier -> endTime stays 14:00
    await setInputValue(startTimeInput, '09:30');
    await blurInput(startTimeInput);
    expect(endTimeInput.value).toBe('14:00');
    expect(endDateInput.value).toBe('2026-06-10');

    // Move startTime later -> endTime still stays 14:00
    await setInputValue(startTimeInput, '12:00');
    await blurInput(startTimeInput);
    expect(endTimeInput.value).toBe('14:00');

    // Even transiently clearing startTime and re-entering -> endTime still stays 14:00
    await setInputValue(startTimeInput, '');
    await setInputValue(startTimeInput, '11:00');
    await blurInput(startTimeInput);
    expect(endTimeInput.value).toBe('14:00');

    await submitForm();
    expect(submit).toHaveBeenCalledTimes(1);
    const submitted = submit.mock.calls[0][0];
    if (!submitted.allDay && submitted.type === 'single') {
      expect(submitted.startTime).toBe('11:00');
      expect(submitted.endTime).toBe('14:00');
      expect(submitted.endDate).toBeNull();
    }
  });

  it('auto-fills endTime (+1h with midnight rollover) on startTime blur ONLY when endTime is empty, and respects manually cleared endTime', async () => {
    setupCapabilities();
    const submit = jest.fn<Promise<void>, [OFCEvent, number]>().mockResolvedValue(undefined);

    await act(async () => {
      root.render(
        React.createElement(EditEvent, {
          mode: 'create',
          calendars,
          defaultCalendarIndex: 0,
          enableCategory: false,
          enableReminders: false,
          initialEvent: {
            type: 'single',
            title: 'Late Deploy',
            date: '2026-06-10',
            allDay: false
          },
          submit
        })
      );
    });

    const timeInputs = container.querySelectorAll<HTMLInputElement>('input[type="time"]');
    const startTimeInput = timeInputs[0];
    const endTimeInput = timeInputs[1];
    const endDateInput = container.querySelector(
      'input[aria-label="End date"]'
    ) as HTMLInputElement;

    // Intermediate typing keystrokes do not prematurely lock in endTime
    await setInputValue(startTimeInput, '23:05');
    expect(endTimeInput.value).toBe('');
    await setInputValue(startTimeInput, '23:58');
    expect(endTimeInput.value).toBe('');

    // On blur with empty endTime -> fills 00:58 and rolls End Date to 2026-06-11
    await blurInput(startTimeInput);
    expect(endTimeInput.value).toBe('00:58');
    expect(endDateInput.value).toBe('2026-06-11');

    // Editing startTime again does NOT clobber the now-populated endTime
    await setInputValue(startTimeInput, '23:45');
    await blurInput(startTimeInput);
    expect(endTimeInput.value).toBe('00:58');
    expect(endDateInput.value).toBe('2026-06-11');

    // Manually clearing endTime prevents blur from fighting the user and re-filling it
    await setInputValue(endTimeInput, '');
    await setInputValue(startTimeInput, '22:00');
    await blurInput(startTimeInput);
    expect(endTimeInput.value).toBe('');
  });

  it('blocks submission with a clear notice when timed startTime is empty or end precedes start', async () => {
    setupCapabilities();
    const submit = jest.fn().mockResolvedValue(undefined);

    await act(async () => {
      root.render(
        React.createElement(EditEvent, {
          mode: 'edit',
          calendars,
          defaultCalendarIndex: 0,
          enableCategory: false,
          enableReminders: false,
          initialEvent: {
            type: 'single',
            title: 'Timed Event',
            date: '2026-06-10',
            endDate: null,
            allDay: false,
            startTime: '10:00',
            endTime: '11:00'
          },
          submit
        })
      );
    });

    const timeInputs = container.querySelectorAll<HTMLInputElement>('input[type="time"]');
    const startTimeInput = timeInputs[0];
    const endTimeInput = timeInputs[1];

    // Clear startTime and submit -> blocked with startTimeRequired notice
    await setInputValue(startTimeInput, '');
    await submitForm();
    expect(submit).not.toHaveBeenCalled();
    expect(showNotice).toHaveBeenCalledWith('Please enter a start time for timed events.');

    // Restore startTime=14:00, manually set endTime=13:00 on same day -> blocked with endBeforeStart notice
    jest.mocked(showNotice).mockReset();
    await setInputValue(startTimeInput, '14:00');
    await setInputValue(endTimeInput, '13:00');
    await submitForm();
    expect(submit).not.toHaveBeenCalled();
    expect(showNotice).toHaveBeenCalledWith(
      'End date and time cannot be earlier than start date and time.'
    );
  });

  it('preserves explicit multi-day End Date when Start Date changes, keeps single-day End Date synced, and normalizes single-day endDate to null', async () => {
    setupCapabilities();
    const submit = jest.fn<Promise<void>, [OFCEvent, number]>().mockResolvedValue(undefined);

    await act(async () => {
      root.render(
        React.createElement(EditEvent, {
          mode: 'edit',
          calendars,
          defaultCalendarIndex: 0,
          enableCategory: false,
          enableReminders: false,
          initialEvent: {
            type: 'single',
            title: 'Trip',
            date: '2026-06-01',
            endDate: '2026-06-05',
            allDay: true
          },
          submit
        })
      );
    });

    const startInput = container.querySelector(
      'input[aria-label="Start date"]'
    ) as HTMLInputElement;
    const endInput = container.querySelector('input[aria-label="End date"]') as HTMLInputElement;

    // Move start date from June 1 to June 3 -> explicit multi-day End Date stays June 5
    await setInputValue(startInput, '2026-06-03');
    expect(endInput.value).toBe('2026-06-05');

    // Now make it single-day (End Date = Start Date)
    await setInputValue(endInput, '2026-06-03');
    // Moving Start Date on a single-day event keeps End Date synced -> submits endDate: null
    await setInputValue(startInput, '2026-06-10');
    expect(endInput.value).toBe('2026-06-10');
    await submitForm();
    expect(submit).toHaveBeenCalledTimes(1);
    const submitted = submit.mock.calls[0][0];
    if (submitted.type === 'single') {
      expect(submitted.date).toBe('2026-06-10');
      expect(submitted.endDate).toBeNull();
    }
  });

  it('handles startTime entered before date without false validation error, preserves multi-day endDate/endTime across blank startTime, and reverts auto-rolled endDate on re-ticking All day', async () => {
    setupCapabilities();
    const submit = jest.fn<Promise<void>, [OFCEvent, number]>().mockResolvedValue(undefined);

    // 1. Empty New Event modal: enter late-night startTime BEFORE start date
    await act(async () => {
      root.render(
        React.createElement(EditEvent, {
          mode: 'create',
          calendars,
          defaultCalendarIndex: 0,
          enableCategory: false,
          enableReminders: false,
          initialEvent: { type: 'single', title: 'Late Create', allDay: false },
          submit
        })
      );
    });

    const startInput = container.querySelector(
      'input[aria-label="Start date"]'
    ) as HTMLInputElement;
    const endDateInput = container.querySelector(
      'input[aria-label="End date"]'
    ) as HTMLInputElement;
    const timeInputs = container.querySelectorAll<HTMLInputElement>('input[type="time"]');
    await setInputValue(timeInputs[0], '23:30');
    await blurInput(timeInputs[0]);
    expect(timeInputs[1].value).toBe('00:30');

    await setInputValue(startInput, '2026-06-10');
    expect(endDateInput.value).toBe('2026-06-11');

    // Re-ticking All day reverts auto-rolled endDate back to 2026-06-10 (stays 1-day)
    const allDayCheckbox = container.querySelector(
      '.all-day-toggle-label input[type="checkbox"]'
    ) as HTMLInputElement;
    await clickCheckbox(allDayCheckbox);
    expect(endDateInput.value).toBe('2026-06-10');

    // Unticking All day again cleanly restores the overnight endDate (never gets stuck invalid)
    await clickCheckbox(allDayCheckbox);
    expect(endDateInput.value).toBe('2026-06-11');
    await submitForm();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(showNotice).not.toHaveBeenCalled();

    // 2. Transiently clearing startTime on a 3-day timed event leaves endDate and endTime untouched
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      root.render(
        React.createElement(EditEvent, {
          mode: 'edit',
          calendars,
          defaultCalendarIndex: 0,
          enableCategory: false,
          enableReminders: false,
          initialEvent: {
            type: 'single',
            title: '3-Day Hackathon',
            date: '2026-06-01',
            endDate: '2026-06-03',
            allDay: false,
            startTime: '09:00',
            endTime: '17:00'
          },
          submit
        })
      );
    });

    const timeInputs2 = container.querySelectorAll<HTMLInputElement>('input[type="time"]');
    const endDateInput2 = container.querySelector(
      'input[aria-label="End date"]'
    ) as HTMLInputElement;
    await setInputValue(timeInputs2[0], '');
    await setInputValue(timeInputs2[0], '10:00');
    await blurInput(timeInputs2[0]);
    expect(endDateInput2.value).toBe('2026-06-03');
    expect(timeInputs2[1].value).toBe('17:00');
  });

  it('preserves existing endDate on same-calendar edit of a CalDAV VTODO task', async () => {
    setupCapabilities();
    const submit = jest.fn<Promise<void>, [OFCEvent, number]>().mockResolvedValue(undefined);

    await act(async () => {
      root.render(
        React.createElement(EditEvent, {
          mode: 'edit',
          calendars,
          defaultCalendarIndex: 2,
          enableCategory: false,
          enableReminders: false,
          initialEvent: {
            type: 'single',
            title: 'Multi-day VTODO',
            date: '2026-06-01',
            endDate: '2026-06-05',
            allDay: true,
            completed: false
          },
          submit
        })
      );
    });

    expect(container.querySelector('input[aria-label="End date"]')).toBeNull();
    // Moving start date shifts preserved VTODO endDate instead of leaving a backwards endDate < date
    const startInput = container.querySelector(
      'input[aria-label="Start date"]'
    ) as HTMLInputElement;
    await setInputValue(startInput, '2026-06-10');
    await submitForm();
    expect(submit).toHaveBeenCalledTimes(1);
    const submitted = submit.mock.calls[0][0];
    if (submitted.type === 'single') {
      expect(submitted.date).toBe('2026-06-10');
      expect(submitted.endDate).toBe('2026-06-14');
    }
  });

  it('normalizes legacy midnight-ended events (22:00 -> 00:00, endDate: null) so they can be saved without false error', async () => {
    setupCapabilities();
    const submit = jest.fn<Promise<void>, [OFCEvent, number]>().mockResolvedValue(undefined);

    await act(async () => {
      root.render(
        React.createElement(EditEvent, {
          mode: 'edit',
          calendars,
          defaultCalendarIndex: 0,
          enableCategory: false,
          enableReminders: false,
          initialEvent: {
            type: 'single',
            title: 'Late Study',
            date: '2026-06-10',
            endDate: null,
            allDay: false,
            startTime: '22:00',
            endTime: '00:00'
          },
          submit
        })
      );
    });

    const endDateInput = container.querySelector(
      'input[aria-label="End date"]'
    ) as HTMLInputElement;
    expect(endDateInput.value).toBe('2026-06-11');
    await submitForm();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(showNotice).not.toHaveBeenCalled();
  });

  it('covers Google Tasks all-day enforcement (#7), multi-day timed CalDAV VTODO edits (#8a), Weekly default weekday (#12), H:mm / AM-PM inputs (#14), CalDAV recurrenceId overrides (#16), and startTime state cleanups (#19)', async () => {
    setupCapabilities();
    const submit = jest.fn<Promise<void>, [OFCEvent, number]>().mockResolvedValue(undefined);

    // 1. Google Tasks (#7): forces allDay=true without requiring startTime
    await act(async () => {
      root.render(
        React.createElement(EditEvent, {
          mode: 'create',
          calendars,
          defaultCalendarIndex: 1, // Google Tasks
          enableCategory: false,
          enableReminders: false,
          initialEvent: { type: 'single', title: 'Buy Milk', date: '2026-06-10', allDay: false },
          submit
        })
      );
    });
    const allDayCheckbox = container.querySelector(
      '.all-day-toggle-label input[type="checkbox"]'
    ) as HTMLInputElement;
    expect(allDayCheckbox.checked).toBe(true);
    expect(allDayCheckbox.disabled).toBe(true);
    await submitForm();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0][0].allDay).toBe(true);

    // 2. Multi-day timed CalDAV VTODO (#8a) + unpadded/12h times (#14): saves cleanly without false endBeforeStart error
    submit.mockClear();
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      root.render(
        React.createElement(EditEvent, {
          mode: 'edit',
          calendars,
          defaultCalendarIndex: 2, // CalDAV
          enableCategory: false,
          enableReminders: false,
          initialEvent: {
            type: 'single',
            title: 'Timed Multi-day VTODO',
            date: '2026-05-10',
            endDate: '2026-05-12',
            allDay: false,
            startTime: '2:00 PM',
            endTime: '9:00',
            completed: false
          },
          submit
        })
      );
    });
    const vtodoTimes = container.querySelectorAll<HTMLInputElement>('input[type="time"]');
    expect(vtodoTimes[0].value).toBe('14:00');
    expect(vtodoTimes[1].value).toBe('09:00');
    await submitForm();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(showNotice).not.toHaveBeenCalled();

    // 3. Existing open-ended timed event (#19c): blurring startTime does NOT fabricate endTime
    submit.mockClear();
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      root.render(
        React.createElement(EditEvent, {
          mode: 'edit',
          calendars,
          defaultCalendarIndex: 0,
          enableCategory: false,
          enableReminders: false,
          initialEvent: {
            type: 'single',
            title: 'Open Ended',
            date: '2026-06-10',
            endDate: null,
            allDay: false,
            startTime: '23:30',
            endTime: null
          },
          submit
        })
      );
    });
    const openTimes = container.querySelectorAll<HTMLInputElement>('input[type="time"]');
    await blurInput(openTimes[0]);
    expect(openTimes[1].value).toBe('');
    await submitForm();
    expect(submit).toHaveBeenCalledTimes(1);
    if (!submit.mock.calls[0][0].allDay) {
      expect(submit.mock.calls[0][0].endTime).toBeNull();
    }

    // 4. Auto-rolled tomorrow endDate (#19b) reverts when user changes 23:30 -> 13:30..14:30,
    //    and Enter-submit (#19a) + Weekly default weekday (#12) populate cleanly
    submit.mockClear();
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      root.render(
        React.createElement(EditEvent, {
          mode: 'create',
          calendars,
          defaultCalendarIndex: 0,
          enableCategory: false,
          enableReminders: false,
          initialEvent: {
            type: 'single',
            title: 'Daytime Correction',
            date: '2026-06-10', // Wednesday ('W')
            allDay: false
          },
          submit
        })
      );
    });
    const corrTimes = container.querySelectorAll<HTMLInputElement>('input[type="time"]');
    const corrEndDate = container.querySelector('input[aria-label="End date"]') as HTMLInputElement;
    await setInputValue(corrTimes[0], '23:30');
    await blurInput(corrTimes[0]);
    expect(corrEndDate.value).toBe('2026-06-11');

    // Correct to 13:30 -> 14:30 same day: endDate reverts back to 2026-06-10 on blur
    await setInputValue(corrTimes[0], '13:30');
    await setInputValue(corrTimes[1], '14:30');
    await blurInput(corrTimes[1]);
    expect(corrEndDate.value).toBe('2026-06-10');

    // Switch Repeats to Weekly without clicking any weekday chip -> auto-selects Wednesday ('W')
    const selects = container.querySelectorAll<HTMLSelectElement>('select');
    const repeatsSelect = selects[selects.length - 1];
    await changeSelectValue(repeatsSelect, 'weekly');
    await submitForm();
    expect(submit).toHaveBeenCalledTimes(1);
    const weeklySubmitted = submit.mock.calls[0][0];
    expect(weeklySubmitted.type).toBe('recurring');
    if (weeklySubmitted.type === 'recurring') {
      expect(weeklySubmitted.daysOfWeek).toEqual(['W']);
      expect(weeklySubmitted.endDate).toBeNull();
    }

    // 5. CalDAV recurrenceId override (#16) disables Title, All day, and Repeats
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      root.render(
        React.createElement(EditEvent, {
          mode: 'edit',
          calendars,
          defaultCalendarIndex: 2,
          enableCategory: false,
          enableReminders: false,
          initialEvent: {
            type: 'single',
            title: 'CalDAV Override',
            date: '2026-06-12',
            endDate: null,
            allDay: false,
            startTime: '10:00',
            endTime: '11:00',
            uid: 'series-1',
            recurrenceId: '2026-06-10T10:00:00Z'
          },
          submit
        })
      );
    });
    const titleInput = container.querySelector('.ofc-premium-title-input') as HTMLInputElement;
    const allSelects = container.querySelectorAll<HTMLSelectElement>('select');
    expect(titleInput.readOnly).toBe(true);
    expect(allSelects[allSelects.length - 1].disabled).toBe(true);
    // Task checkbox is ALSO disabled on CalDAV recurrence overrides / recurring series (Gatekeeper #2)
    const overrideTaskLabel = Array.from(container.querySelectorAll('label')).find(
      label => label.textContent?.trim() === 'Task'
    );
    const overrideTaskCheckbox = overrideTaskLabel?.querySelector(
      'input[type="checkbox"]'
    ) as HTMLInputElement;
    expect(overrideTaskCheckbox.disabled).toBe(true);
  });

  it('renders multi-day endDate, flexible times, omitted endTime, and View series cleanly in EventDetails (#25) and handles zero-duration TaskNotes (#11)', async () => {
    const { EventDetails } = await import('./EventDetails');
    const { computeMinutes } = await import('../../providers/tasknotes/TaskNotesMapper');

    expect(computeMinutes('09:00', '09:00')).toBeNull();
    expect(computeMinutes('23:00', '01:00')).toBe(120);

    await act(async () => {
      root.render(
        React.createElement(EventDetails, {
          calendarName: 'Subscribed ICS',
          onClose: jest.fn(),
          event: {
            type: 'recurring',
            title: 'Multi-day Summit',
            startRecur: '2028-05-10',
            endDate: '2028-05-12',
            daysOfWeek: ['W'],
            allDay: false,
            startTime: '9:00',
            endTime: null,
            skipDates: []
          }
        })
      );
    });

    expect(container.textContent).not.toContain('Invalid DateTime');
    expect(container.textContent).not.toMatch(/9:00.*-\s*View series/);
    expect(container.textContent).toContain('2028');

    const viewSeriesAction = container.querySelector('.event-details-action') as HTMLElement;
    await act(async () => {
      viewSeriesAction.click();
    });
    expect(container.querySelectorAll('.ofc-upcoming-instances li').length).toBeGreaterThan(0);
  });
});
