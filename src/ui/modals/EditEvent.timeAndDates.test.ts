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
      taskSupport: 'task-only'
    });
    mockCapabilitiesById.set('caldav_1', {
      canCreate: true,
      canEdit: true,
      canDelete: true,
      supportsMultiDay: true,
      supportsTaskMultiDay: false,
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

  it('auto-fills 09:00 -> 10:00 when unticking All day and rolls endDate forward when startTime overflows midnight', async () => {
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

    // Change startTime to 23:58 -> endTime becomes 00:58 and End Date rolls to 2026-06-11
    await setInputValue(startTimeInput, '23:58');

    const endDateInput = container.querySelector(
      'input[aria-label="End date"]'
    ) as HTMLInputElement;
    expect(endTimeInput.value).toBe('00:58');
    expect(endDateInput.value).toBe('2026-06-11');

    await submitForm();
    expect(submit).toHaveBeenCalledTimes(1);
    const submitted = submit.mock.calls[0][0];
    expect(submitted.allDay).toBe(false);
    if (!submitted.allDay && submitted.type === 'single') {
      expect(submitted.date).toBe('2026-06-10');
      expect(submitted.endDate).toBe('2026-06-11');
      expect(submitted.startTime).toBe('23:58');
      expect(submitted.endTime).toBe('00:58');
    }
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

  it('shifts End Date preserving multi-day span when Start Date changes, and normalizes single-day endDate to null', async () => {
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
            endDate: '2026-06-03',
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

    // Move start date from June 1 to June 10 -> End Date moves from June 3 to June 12
    await setInputValue(startInput, '2026-06-10');
    expect(endInput.value).toBe('2026-06-12');

    // Now make it single-day (End Date = Start Date) -> submits endDate: null
    await setInputValue(endInput, '2026-06-10');
    await submitForm();
    expect(submit).toHaveBeenCalledTimes(1);
    const submitted = submit.mock.calls[0][0];
    if (submitted.type === 'single') {
      expect(submitted.date).toBe('2026-06-10');
      expect(submitted.endDate).toBeNull();
    }
  });

  it('handles startTime entered before date without false validation error, preserves multi-day span across blank startTime, preserves zero-duration, and reverts auto-rolled endDate on re-ticking All day', async () => {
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

    // 2. Transiently clearing startTime on a 3-day timed event preserves its multi-day span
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
    expect(endDateInput2.value).toBe('2026-06-03');
    expect(timeInputs2[1].value).toBe('18:00');

    // 3. Zero-duration event keeps zero duration when startTime changes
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
            title: 'Milestone',
            date: '2026-06-05',
            endDate: null,
            allDay: false,
            startTime: '10:00',
            endTime: '10:00'
          },
          submit
        })
      );
    });

    const timeInputs3 = container.querySelectorAll<HTMLInputElement>('input[type="time"]');
    await setInputValue(timeInputs3[0], '11:00');
    expect(timeInputs3[1].value).toBe('11:00');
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
});
