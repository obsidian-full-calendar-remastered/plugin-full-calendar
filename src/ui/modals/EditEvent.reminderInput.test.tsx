/**
 * @jest-environment jsdom
 */
import * as React from 'react';
import { createRoot, Root } from 'react-dom/client';
import { act } from 'react';
import { EditEvent } from './EditEvent';
import { sanitizeReminderDigits } from '../components/forms/ReminderInput';
import { PluginState } from '../../core/PluginState';
import { CalendarProviderCapabilities } from '../../providers/Provider';
import { OFCEvent } from '../../types';
import { showNotice } from '../../utils/showNotice';

jest.mock('../../utils/showNotice', () => ({
  showNotice: jest.fn()
}));

jest.mock('../../features/i18n/i18n', () => ({
  t: (key: string, params?: Record<string, string | number>) => {
    const map: Record<string, string> = {
      'modals.editEvent.fields.notification.label': 'Notify',
      'modals.editEvent.fields.notification.obsidianLabel': 'Obsidian',
      'modals.editEvent.fields.notification.providerLabel': 'Calendar provider',
      'modals.editEvent.fields.notification.placeholder': 'Minutes before (e.g. 15)',
      'modals.editEvent.fields.notification.unitMinutes': 'min',
      'modals.editEvent.fields.notification.clear': 'Clear reminder',
      'modals.editEvent.fields.notification.maxMinutesError': `Obsidian reminder must be between 0 and ${params?.max ?? 1440} minutes.`,
      'modals.editEvent.fields.notification.presets.0m': 'At time of event',
      'modals.editEvent.fields.notification.presets.5m': '5 minutes',
      'modals.editEvent.fields.notification.presets.10m': '10 minutes',
      'modals.editEvent.fields.notification.presets.15m': '15 minutes',
      'modals.editEvent.fields.notification.presets.30m': '30 minutes',
      'modals.editEvent.fields.notification.presets.1h': '1 hour',
      'modals.editEvent.fields.notification.presets.2h': '2 hours',
      'modals.editEvent.fields.notification.presets.6h': '6 hours',
      'modals.editEvent.fields.notification.presets.12h': '12 hours',
      'modals.editEvent.fields.notification.presets.24h': '24 hours',
      'modals.editEvent.fields.notification.presets.1w': '1 week'
    };
    return map[key] ?? key;
  }
}));

describe('sanitizeReminderDigits', () => {
  it('keeps clean non-negative integer strings and strips non-digits and redundant leading zeros', () => {
    expect(sanitizeReminderDigits('')).toBe('');
    expect(sanitizeReminderDigits('0')).toBe('0');
    expect(sanitizeReminderDigits('00')).toBe('0');
    expect(sanitizeReminderDigits('015')).toBe('15');
    expect(sanitizeReminderDigits('45m')).toBe('45');
    expect(sanitizeReminderDigits('-30.5')).toBe('305');
  });
});

describe('EditEvent smart Notify combobox (dropdown suggestions + custom input)', () => {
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

  const focusAndClickInput = async (input: HTMLInputElement) => {
    await act(async () => {
      input.focus();
      input.dispatchEvent(new MouseEvent('click', { bubbles: true }));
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
        const caps = mockCapabilitiesById.get(id);
        return caps ? { getCapabilities: () => caps } : undefined;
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

  it('renders a single sleek combobox without sub-labels or Preset <select> for local-only calendars', async () => {
    mockCapabilitiesById.set('local_1', {
      canCreate: true,
      canEdit: true,
      canDelete: true,
      supportsAlarms: false,
      supportsMultiDay: true
    });

    const submit = jest.fn<Promise<void>, [OFCEvent, number]>().mockResolvedValue(undefined);

    await act(async () => {
      root.render(
        React.createElement(EditEvent, {
          mode: 'create',
          calendars: [{ id: 'local_1', name: 'Local Notes', type: 'local' }],
          defaultCalendarIndex: 0,
          enableCategory: false,
          enableReminders: true,
          initialEvent: {
            type: 'single',
            title: 'Focus Block',
            date: '2026-12-18',
            allDay: false,
            startTime: '10:00',
            endTime: '11:00'
          },
          submit
        })
      );
    });

    const notifyGroup = container.querySelector('.ofc-notify-group') as HTMLElement;
    expect(notifyGroup).not.toBeNull();
    expect(notifyGroup.querySelector('select')).toBeNull();
    expect(notifyGroup.querySelectorAll('.ofc-notify-field-label')).toHaveLength(0);

    const inputs = notifyGroup.querySelectorAll<HTMLInputElement>('input.ofc-reminder-input');
    expect(inputs).toHaveLength(1);

    // Clicking the input opens preset suggestions capped at 1440 min (no 1-week 10080 option)
    await focusAndClickInput(inputs[0]);
    const listbox = notifyGroup.querySelector('[role="listbox"]');
    expect(listbox).not.toBeNull();
    const options = Array.from(notifyGroup.querySelectorAll<HTMLButtonElement>('[role="option"]'));
    expect(options.some(opt => opt.textContent?.includes('15 minutes'))).toBe(true);
    expect(options.some(opt => opt.textContent?.includes('10080'))).toBe(false);

    // Pick "15 minutes" from dropdown
    const fifteenMinOption = options.find(opt => opt.textContent?.includes('15 minutes'));
    await act(async () => {
      fifteenMinOption?.click();
    });

    expect(inputs[0].value).toBe('15');
    expect(notifyGroup.querySelector('[role="listbox"]')).toBeNull();

    // Now type a custom minute value (45) directly into the same input
    await setInputValue(inputs[0], '45');
    expect(inputs[0].value).toBe('45');

    await submitForm();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0][0].notify).toEqual({ value: 45 });
  });

  it('renders dual comboboxes for alarm-capable calendars, supports keyboard selection, clearing, andEscape isolation', async () => {
    mockCapabilitiesById.set('google_1', {
      canCreate: true,
      canEdit: true,
      canDelete: true,
      supportsAlarms: true,
      supportsMultiDay: true
    });

    const submit = jest.fn<Promise<void>, [OFCEvent, number]>().mockResolvedValue(undefined);

    await act(async () => {
      root.render(
        React.createElement(EditEvent, {
          mode: 'edit',
          calendars: [{ id: 'google_1', name: 'PhD Schedule', type: 'google' }],
          defaultCalendarIndex: 0,
          enableCategory: false,
          enableReminders: true,
          initialEvent: {
            type: 'single',
            title: 'Traditional Christmas party',
            date: '2026-12-17',
            allDay: false,
            startTime: '19:00',
            endTime: '20:00',
            notify: { value: 30 },
            alarms: [{ minutesBefore: 10, action: 'DISPLAY' }]
          },
          submit
        })
      );
    });

    const notifyGroup = container.querySelector('.ofc-notify-group') as HTMLElement;
    expect(notifyGroup.querySelector('select')).toBeNull();

    const labels = Array.from(notifyGroup.querySelectorAll('.ofc-notify-field-label')).map(el =>
      el.textContent?.trim()
    );
    expect(labels).toEqual(['Obsidian', 'Calendar provider']);

    const obsidianInput = notifyGroup.querySelector(
      'input[aria-label="Obsidian"]'
    ) as HTMLInputElement;
    const providerInput = notifyGroup.querySelector(
      'input[aria-label="Calendar provider"]'
    ) as HTMLInputElement;
    expect(obsidianInput.value).toBe('30');
    expect(providerInput.value).toBe('10');

    // Clicking provider input EVEN WHEN pre-filled shows ALL suggestions (including 1 week = 10080 min)
    await focusAndClickInput(providerInput);
    const providerCombobox = providerInput.closest('.ofc-reminder-combobox') as HTMLElement;
    const providerOptions = Array.from(
      providerCombobox.querySelectorAll<HTMLButtonElement>('[role="option"]')
    );
    expect(providerOptions.length).toBeGreaterThanOrEqual(10);
    expect(providerOptions.some(opt => opt.textContent?.includes('1 week'))).toBe(true);

    // Escape closes the dropdown and stops propagation so the parent Obsidian modal does not close
    const modalEscapeSpy = jest.fn();
    container.addEventListener('keydown', modalEscapeSpy);
    await act(async () => {
      providerInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(providerCombobox.querySelector('[role="listbox"]')).toBeNull();
    expect(modalEscapeSpy).not.toHaveBeenCalled();
    container.removeEventListener('keydown', modalEscapeSpy);

    // Keyboard navigation: ArrowDown opens dropdown on matching index (10m = index 2), ArrowDown moves to 15m (index 3), Enter selects 15m without submitting form
    await act(async () => {
      providerInput.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
      );
    });
    await act(async () => {
      providerInput.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
      );
    });
    await act(async () => {
      providerInput.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      );
    });
    expect(providerInput.value).toBe('15');
    expect(submit).not.toHaveBeenCalled();

    // Clear Obsidian reminder with the inline clear button
    const obsidianCombobox = obsidianInput.closest('.ofc-reminder-combobox') as HTMLElement;
    const clearBtn = obsidianCombobox.querySelector('.ofc-reminder-clear-btn') as HTMLButtonElement;
    expect(clearBtn).not.toBeNull();
    await act(async () => {
      clearBtn.click();
    });
    expect(obsidianInput.value).toBe('');

    await submitForm();
    expect(submit).toHaveBeenCalledTimes(1);
    const submitted = submit.mock.calls[0][0];
    expect(submitted.notify).toBeUndefined();
    expect(submitted.alarms).toEqual([{ minutesBefore: 15, action: 'DISPLAY' }]);
  });

  it('flips dropdown upward when near the bottom of modal-content and blocks Obsidian notify > 1440', async () => {
    mockCapabilitiesById.set('local_1', {
      canCreate: true,
      canEdit: true,
      canDelete: true
    });

    const modalContent = document.createElement('div');
    modalContent.className = 'modal-content';
    container.appendChild(modalContent);
    const modalRoot = createRoot(modalContent);

    jest.spyOn(modalContent, 'getBoundingClientRect').mockReturnValue({
      top: 50,
      bottom: 600,
      left: 0,
      right: 500,
      width: 500,
      height: 550,
      x: 0,
      y: 50,
      toJSON: () => ({})
    });

    const submit = jest.fn<Promise<void>, [OFCEvent, number]>().mockResolvedValue(undefined);

    await act(async () => {
      modalRoot.render(
        React.createElement(EditEvent, {
          mode: 'create',
          calendars: [{ id: 'local_1', name: 'Local', type: 'local' }],
          defaultCalendarIndex: 0,
          enableCategory: false,
          enableReminders: true,
          initialEvent: {
            type: 'single',
            title: 'Late Review',
            date: '2026-12-18',
            allDay: true
          },
          submit
        })
      );
    });

    const combobox = modalContent.querySelector('.ofc-reminder-combobox') as HTMLElement;
    jest.spyOn(combobox, 'getBoundingClientRect').mockReturnValue({
      top: 490,
      bottom: 525,
      left: 120,
      right: 480,
      width: 360,
      height: 35,
      x: 120,
      y: 490,
      toJSON: () => ({})
    });

    const input = combobox.querySelector('input.ofc-reminder-input') as HTMLInputElement;
    await focusAndClickInput(input);

    const dropdown = combobox.querySelector('.ofc-reminder-dropdown') as HTMLElement;
    expect(dropdown).not.toBeNull();
    expect(dropdown.classList.contains('is-drop-up')).toBe(true);

    // Outside click closes dropdown
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(combobox.querySelector('.ofc-reminder-dropdown')).toBeNull();

    // Custom input exceeding 1440 on Obsidian reminder shows notice and blocks submit
    await setInputValue(input, '2000');
    const form = modalContent.querySelector('form') as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(showNotice).toHaveBeenCalledWith(
      'Obsidian reminder must be between 0 and 1440 minutes.'
    );
    expect(submit).not.toHaveBeenCalled();

    await act(async () => {
      modalRoot.unmount();
    });
  });
});
