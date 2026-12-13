/**
 * @jest-environment jsdom
 */
import * as React from 'react';
import { createRoot, Root } from 'react-dom/client';
import { act } from 'react';
import { EditEvent } from './EditEvent';
import { PluginState } from '../../core/PluginState';
import { CalendarProviderCapabilities, resolveProviderTaskSupport } from '../../providers/Provider';
import { OFCEvent } from '../../types';

jest.mock('../../features/i18n/i18n', () => ({
  t: (key: string) => {
    const map: Record<string, string> = {
      'modals.editEvent.fields.options.label': 'Options',
      'modals.editEvent.fields.options.isTask': 'Task',
      'modals.editEvent.fields.options.completed': 'Completed',
      'modals.editEvent.fields.repeats.options.none': 'None',
      'modals.editEvent.fields.repeats.options.custom': 'Custom (RRULE)',
      'modals.editEvent.fields.repeats.options.daily': 'Daily',
      'modals.editEvent.tooltips.task':
        'Adds a checkbox to this event so you can track and complete it as a task.',
      'modals.editEvent.tooltips.taskOnlyCalendar':
        'Items in this calendar are always tasks and include a completion checkbox.',
      'modals.editEvent.tooltips.tasksUnsupportedOnCalendar':
        'This calendar does not support tasks. Moving this item here will remove its task checkbox and completion status.',
      'modals.editEvent.tooltips.googleTaskRecurrence':
        'Google Tasks only supports single (non-recurring) tasks.',
      'modals.editEvent.tooltips.recurringTaskCompletion':
        'Completion for recurring tasks can be toggled on individual instances in the calendar view.'
    };
    return map[key] ?? key;
  }
}));

describe('resolveProviderTaskSupport', () => {
  it('uses explicit provider capabilities and fails closed when capabilities are absent', () => {
    expect(
      resolveProviderTaskSupport({
        canCreate: true,
        canEdit: true,
        canDelete: true,
        taskSupport: 'none'
      })
    ).toBe('none');
    expect(
      resolveProviderTaskSupport({
        canCreate: true,
        canEdit: true,
        canDelete: true,
        taskSupport: 'optional'
      })
    ).toBe('optional');
    expect(
      resolveProviderTaskSupport({
        canCreate: true,
        canEdit: true,
        canDelete: true,
        taskSupport: 'task-only'
      })
    ).toBe('task-only');
    expect(resolveProviderTaskSupport(null)).toBe('none');
    expect(resolveProviderTaskSupport(undefined)).toBe('none');
  });
});

describe('EditEvent task controls, tooltips, calendar switching, and rrule preservation', () => {
  let container: HTMLDivElement;
  let root: Root;

  const mockCapabilitiesById = new Map<string, CalendarProviderCapabilities>();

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

  const makeSubmitMock = () =>
    jest.fn<Promise<void>, [OFCEvent, number]>().mockResolvedValue(undefined);

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    mockCapabilitiesById.clear();

    jest.spyOn(PluginState, 'getProviderRegistry').mockReturnValue({
      getInstance: (id: string) => {
        const caps = mockCapabilitiesById.get(id);
        return caps ? { getCapabilities: () => caps } : undefined;
      }
    } as unknown as ReturnType<typeof PluginState.getProviderRegistry>);

    jest.spyOn(PluginState, 'getSettings').mockReturnValue({
      displayTimezone: 'UTC'
    } as unknown as ReturnType<typeof PluginState.getSettings>);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    jest.restoreAllMocks();
  });

  it('renders a "Task" checkbox with hover tooltip for optional-task calendars like Google Calendar', async () => {
    mockCapabilitiesById.set('google_1', {
      canCreate: true,
      canEdit: true,
      canDelete: true,
      taskSupport: 'optional'
    });

    await act(async () => {
      root.render(
        React.createElement(EditEvent, {
          submit: makeSubmitMock(),
          calendars: [{ id: 'google_1', name: 'Google Primary', type: 'google' }],
          defaultCalendarIndex: 0,
          enableCategory: false,
          enableReminders: false,
          mode: 'create'
        })
      );
    });

    const optionsGroup = container.querySelector('.options-group');
    expect(optionsGroup).not.toBeNull();
    const label = optionsGroup?.querySelector('label');
    expect(label?.textContent?.trim()).toBe('Task');
    expect(label?.getAttribute('title')).toBe(
      'Adds a checkbox to this event so you can track and complete it as a task.'
    );
    const checkbox = label?.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
    expect(checkbox?.disabled).toBe(false);
    expect(checkbox?.checked).toBe(false);
  });

  it('hides the Task option row for calendars with taskSupport "none" (e.g. Outlook) and omits completed on create', async () => {
    mockCapabilitiesById.set('outlook_1', {
      canCreate: true,
      canEdit: true,
      canDelete: true,
      taskSupport: 'none'
    });

    const submit = makeSubmitMock();
    await act(async () => {
      root.render(
        React.createElement(EditEvent, {
          submit,
          initialEvent: {
            title: 'Client Sync',
            type: 'single',
            date: '2026-06-15',
            allDay: true,
            endDate: null
          },
          calendars: [{ id: 'outlook_1', name: 'Work Outlook', type: 'outlook' }],
          defaultCalendarIndex: 0,
          enableCategory: false,
          enableReminders: false,
          mode: 'create'
        })
      );
    });

    expect(container.querySelector('.options-group')).toBeNull();
    await submitForm();

    expect(submit).toHaveBeenCalledTimes(1);
    const submitted = submit.mock.calls[0][0];
    expect(submitted.type).toBe('single');
    expect(submitted).not.toHaveProperty('completed');
  });

  it('locks Task checked on frame 0 and disables recurrence for Google Tasks', async () => {
    mockCapabilitiesById.set('gtasks_1', {
      canCreate: true,
      canEdit: true,
      canDelete: true,
      taskSupport: 'task-only'
    });

    await act(async () => {
      root.render(
        React.createElement(EditEvent, {
          submit: makeSubmitMock(),
          calendars: [{ id: 'gtasks_1', name: 'My Google Tasks', type: 'googletasks' }],
          defaultCalendarIndex: 0,
          enableCategory: false,
          enableReminders: false,
          mode: 'create'
        })
      );
    });

    const label = container.querySelector('.options-group label');
    expect(label?.textContent?.trim()).toBe('Task');
    expect(label?.getAttribute('title')).toBe(
      'Items in this calendar are always tasks and include a completion checkbox.'
    );
    const checkbox = label?.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
    expect(checkbox?.checked).toBe(true);
    expect(checkbox?.disabled).toBe(true);

    const selects = Array.from(container.querySelectorAll('select'));
    const repeatSelect = selects.find(s =>
      Array.from(s.options).some(opt => opt.value === 'daily')
    );
    expect(repeatSelect?.disabled).toBe(true);
    expect(repeatSelect?.getAttribute('title')).toBe(
      'Google Tasks only supports single (non-recurring) tasks.'
    );
  });

  it('preserves isTask and completion timestamp when browsing Local -> Outlook -> Local in calendar dropdown', async () => {
    mockCapabilitiesById.set('local_1', {
      canCreate: true,
      canEdit: true,
      canDelete: true,
      taskSupport: 'optional'
    });
    mockCapabilitiesById.set('outlook_1', {
      canCreate: true,
      canEdit: true,
      canDelete: true,
      taskSupport: 'none'
    });

    const completedAt = '2026-06-15T10:30:00.000Z';
    const submit = makeSubmitMock();

    await act(async () => {
      root.render(
        React.createElement(EditEvent, {
          submit,
          initialEvent: {
            title: 'Finish Spec',
            type: 'single',
            date: '2026-06-15',
            endDate: null,
            allDay: true,
            completed: completedAt
          },
          calendars: [
            { id: 'local_1', name: 'Local Notes', type: 'local' },
            { id: 'outlook_1', name: 'Work Outlook', type: 'outlook' }
          ],
          defaultCalendarIndex: 0,
          enableCategory: false,
          enableReminders: false,
          mode: 'edit'
        })
      );
    });

    const calendarSelect = container.querySelector('select') as HTMLSelectElement;

    // Browse to Outlook: shows warning hint that task state will be dropped.
    await changeSelectValue(calendarSelect, 'outlook_1');
    expect(container.querySelector('.options-group')).toBeNull();
    expect(container.textContent).toContain(
      'This calendar does not support tasks. Moving this item here will remove its task checkbox and completion status.'
    );

    // Switch back to Local: task state and completion timestamp must still be intact.
    await changeSelectValue(calendarSelect, 'local_1');
    const checkboxes = container.querySelectorAll('.options-group input[type="checkbox"]');
    expect((checkboxes[0] as HTMLInputElement).checked).toBe(true);
    expect((checkboxes[1] as HTMLInputElement).checked).toBe(true);

    await submitForm();
    const submitted = submit.mock.calls[0][0];
    expect(submitted.type).toBe('single');
    if (submitted.type === 'single') {
      expect(submitted.completed).toBe(completedAt);
    }
  });

  it('hides the unsupported-tasks warning banner if the user already unchecked Task before switching to Outlook', async () => {
    mockCapabilitiesById.set('local_1', {
      canCreate: true,
      canEdit: true,
      canDelete: true,
      taskSupport: 'optional'
    });
    mockCapabilitiesById.set('outlook_1', {
      canCreate: true,
      canEdit: true,
      canDelete: true,
      taskSupport: 'none'
    });

    await act(async () => {
      root.render(
        React.createElement(EditEvent, {
          submit: makeSubmitMock(),
          initialEvent: {
            title: 'Unchecked Task',
            type: 'single',
            date: '2026-06-15',
            endDate: null,
            allDay: true,
            completed: false
          },
          calendars: [
            { id: 'local_1', name: 'Local Notes', type: 'local' },
            { id: 'outlook_1', name: 'Work Outlook', type: 'outlook' }
          ],
          defaultCalendarIndex: 0,
          enableCategory: false,
          enableReminders: false,
          mode: 'edit'
        })
      );
    });

    const taskCheckbox = container.querySelector(
      '.options-group input[type="checkbox"]'
    ) as HTMLInputElement;
    await clickCheckbox(taskCheckbox);

    const calendarSelect = container.querySelector('select') as HTMLSelectElement;
    await changeSelectValue(calendarSelect, 'outlook_1');
    expect(container.textContent).not.toContain('This calendar does not support tasks.');
  });

  it('does not leave isTask stuck true when browsing Local (plain) -> Google Tasks -> Local', async () => {
    mockCapabilitiesById.set('local_1', {
      canCreate: true,
      canEdit: true,
      canDelete: true,
      taskSupport: 'optional'
    });
    mockCapabilitiesById.set('gtasks_1', {
      canCreate: true,
      canEdit: true,
      canDelete: true,
      taskSupport: 'task-only'
    });

    const submit = makeSubmitMock();

    await act(async () => {
      root.render(
        React.createElement(EditEvent, {
          submit,
          initialEvent: {
            title: 'Lunch',
            type: 'single',
            date: '2026-06-15',
            endDate: null,
            allDay: true
          },
          calendars: [
            { id: 'local_1', name: 'Local Notes', type: 'local' },
            { id: 'gtasks_1', name: 'Google Tasks', type: 'googletasks' }
          ],
          defaultCalendarIndex: 0,
          enableCategory: false,
          enableReminders: false,
          mode: 'create'
        })
      );
    });

    const calendarSelect = container.querySelector('select') as HTMLSelectElement;
    await changeSelectValue(calendarSelect, 'gtasks_1');
    expect(
      (container.querySelector('.options-group input[type="checkbox"]') as HTMLInputElement).checked
    ).toBe(true);

    await changeSelectValue(calendarSelect, 'local_1');
    expect(
      (container.querySelector('.options-group input[type="checkbox"]') as HTMLInputElement).checked
    ).toBe(false);

    await submitForm();
    const submitted = submit.mock.calls[0][0];
    expect(submitted.type).toBe('single');
    expect(submitted).not.toHaveProperty('completed');
  });

  it('displays Custom (RRULE), disables Completed, and preserves type "rrule" when editing a recurring Google task, while cleanly converting to single if moved to Google Tasks', async () => {
    mockCapabilitiesById.set('google_1', {
      canCreate: true,
      canEdit: true,
      canDelete: true,
      taskSupport: 'optional'
    });
    mockCapabilitiesById.set('gtasks_1', {
      canCreate: true,
      canEdit: true,
      canDelete: true,
      taskSupport: 'task-only'
    });

    const submit = makeSubmitMock();
    await act(async () => {
      root.render(
        React.createElement(EditEvent, {
          submit,
          initialEvent: {
            uid: 'gcal_master_1',
            title: 'Weekly Review',
            type: 'rrule',
            startDate: '2026-06-15',
            endDate: null,
            allDay: false,
            startTime: '09:00',
            endTime: '09:30',
            rrule: 'RRULE:FREQ=WEEKLY;BYDAY=MO',
            skipDates: ['2026-06-22'],
            isTask: true
          },
          calendars: [
            { id: 'google_1', name: 'Google Primary', type: 'google' },
            { id: 'gtasks_1', name: 'Google Tasks', type: 'googletasks' }
          ],
          defaultCalendarIndex: 0,
          enableCategory: false,
          enableReminders: false,
          mode: 'edit'
        })
      );
    });

    const selects = Array.from(container.querySelectorAll('select'));
    const calendarSelect = selects[0];
    const repeatSelect = selects.find(s =>
      Array.from(s.options).some(opt => opt.value === 'rrule')
    ) as HTMLSelectElement;
    expect(repeatSelect.value).toBe('rrule');

    const checkboxes = container.querySelectorAll('.options-group input[type="checkbox"]');
    expect((checkboxes[0] as HTMLInputElement).checked).toBe(true);
    expect((checkboxes[1] as HTMLInputElement).disabled).toBe(true);

    // Move to Google Tasks (single-event-only): Repeats drops to 'none' (disabled) and Completed becomes enabled.
    await changeSelectValue(calendarSelect, 'gtasks_1');
    expect(repeatSelect.value).toBe('none');
    expect(repeatSelect.disabled).toBe(true);
    const gtasksCheckboxes = container.querySelectorAll('.options-group input[type="checkbox"]');
    expect((gtasksCheckboxes[1] as HTMLInputElement).disabled).toBe(false);

    // Submitting to Google Tasks emits type: 'single' instead of crashing with type: 'rrule'.
    await submitForm();
    expect(submit).toHaveBeenCalledTimes(1);
    const movedSubmitted = submit.mock.calls[0][0];
    expect(movedSubmitted.type).toBe('single');
    if (movedSubmitted.type === 'single') {
      expect(movedSubmitted.completed).toBe(false);
    }

    // Switching back to Google restores 'rrule' non-destructively and submits type: 'rrule'.
    await changeSelectValue(calendarSelect, 'google_1');
    expect(repeatSelect.value).toBe('rrule');

    await submitForm();
    expect(submit).toHaveBeenCalledTimes(2);
    const rruleSubmitted = submit.mock.calls[1][0];
    expect(rruleSubmitted.type).toBe('rrule');
    if (rruleSubmitted.type === 'rrule') {
      expect(rruleSubmitted.rrule).toBe('RRULE:FREQ=WEEKLY;BYDAY=MO');
      expect(rruleSubmitted.skipDates).toEqual(['2026-06-22']);
      expect(rruleSubmitted.isTask).toBe(true);
    }
  });
});
