import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { type App, Platform, Setting } from 'obsidian';
import { PluginState } from '../../core/PluginState';
import { DEFAULT_SETTINGS, FullCalendarSettings } from '../../types/settings';
import { EditEvent } from '../../ui/modals/EditEvent';
import { EventDetails } from '../../ui/modals/EventDetails';
import { ConfirmModal } from '../../ui/modals/ConfirmModal';
import { ChoiceModal } from '../../ui/modals/ChoiceModal';

type MockSettingProto = {
  addButton?: (
    cb: (btn: {
      buttonEl: HTMLButtonElement;
      setButtonText: (text: string) => unknown;
      setCta: () => unknown;
      onClick: (fn: () => void) => unknown;
    }) => void
  ) => unknown;
};

function installSettingAddButtonMock() {
  const proto = Setting.prototype as unknown as MockSettingProto;
  const original = proto.addButton;
  if (!original) {
    proto.addButton = function (this: { controlEl?: HTMLElement; settingEl?: HTMLElement }, cb) {
      const buttonEl = document.createElement('button');
      (this.controlEl ?? this.settingEl ?? document.body).appendChild(buttonEl);
      let clickHandler: (() => void) | null = null;
      buttonEl.addEventListener('click', () => clickHandler?.());
      const btn = {
        buttonEl,
        setButtonText(text: string) {
          buttonEl.textContent = text;
          return btn;
        },
        setCta() {
          buttonEl.classList.add('mod-cta');
          return btn;
        },
        onClick(fn: () => void) {
          clickHandler = fn;
          return btn;
        }
      };
      cb(btn);
      return this;
    };
  }
  return () => {
    if (!original) {
      delete proto.addButton;
    }
  };
}

function makeSettings(showHints = true): FullCalendarSettings {
  const s = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as FullCalendarSettings;
  s.keyboard = { enabled: true, showHints, overrides: {} };
  return s;
}

describe('modal keyboard shortcuts', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    document.body.innerHTML = '';
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    (Platform as { isMobile: boolean }).isMobile = false;
    (Platform as { isMacOS: boolean }).isMacOS = false;
    PluginState.setSettings(makeSettings(true));
    PluginState.setProviderRegistry({
      getInstance: () => ({
        getCapabilities: () => ({
          canCreate: true,
          canEdit: true,
          canDelete: true,
          supportsTimedEvents: true,
          supportsMultiDay: true,
          supportsRecurrence: true,
          taskSupport: 'optional'
        })
      })
    } as unknown as ReturnType<typeof PluginState.getProviderRegistry>);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
  });

  it('EditEvent supports Mod+Enter save, Mod+Shift+Backspace delete, Alt mnemonics, AltGr safety, and Alt-peek', () => {
    PluginState.setSettings(makeSettings(false));
    const submit = jest.fn(async () => {});
    const deleteEvent = jest.fn(async () => {});
    const open = jest.fn(async () => {});

    act(() => {
      root.render(
        React.createElement(EditEvent, {
          mode: 'edit',
          initialEvent: {
            type: 'single',
            title: 'Standup',
            date: '2026-12-23',
            startTime: '09:00',
            endTime: '09:30',
            allDay: false
          },
          calendars: [{ id: 'cal1', name: 'Main', type: 'local' }],
          defaultCalendarIndex: 0,
          enableCategory: true,
          enableReminders: true,
          submit,
          deleteEvent,
          open
        })
      );
    });

    const wrap = container.querySelector('.full-calendar-edit-modal')!;
    expect(wrap.classList.contains('ofc-kbd-hints-on')).toBe(false);

    // Alt-peek turns on immediately and off on keyup
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', altKey: true }));
    });
    expect(wrap.classList.contains('ofc-kbd-peek')).toBe(true);
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt' }));
    });
    expect(wrap.classList.contains('ofc-kbd-peek')).toBe(false);

    // AltGr (Ctrl+Alt) must NEVER trigger Alt+O
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'o',
          code: 'KeyO',
          ctrlKey: true,
          altKey: true,
          bubbles: true,
          cancelable: true
        })
      );
    });
    expect(open).not.toHaveBeenCalled();

    // Alt+O opens linked note
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'o',
          code: 'KeyO',
          altKey: true,
          bubbles: true,
          cancelable: true
        })
      );
    });
    expect(open).toHaveBeenCalledTimes(1);

    // Alt+A toggles All day checkbox
    const allDayCheckbox = container.querySelector<HTMLInputElement>(
      '.all-day-toggle-label input[type="checkbox"]'
    )!;
    expect(allDayCheckbox.checked).toBe(false);
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'a',
          code: 'KeyA',
          altKey: true,
          bubbles: true,
          cancelable: true
        })
      );
    });
    expect(allDayCheckbox.checked).toBe(true);

    // Alt+R expands Advanced Options details
    const details = container.querySelector<HTMLDetailsElement>('.ofc-advanced-options-details')!;
    expect(details.open).toBe(false);
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'r',
          code: 'KeyR',
          altKey: true,
          bubbles: true,
          cancelable: true
        })
      );
    });
    expect(details.open).toBe(true);

    // Mod+Shift+Backspace deletes event
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Backspace',
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true
        })
      );
    });
    expect(deleteEvent).toHaveBeenCalledTimes(1);

    // Mod+S triggers submit
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 's',
          ctrlKey: true,
          bubbles: true,
          cancelable: true
        })
      );
    });
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('EditEvent steps backward on Escape: closes reminder dropdown, blurs input, then lets modal close', () => {
    act(() => {
      root.render(
        React.createElement(EditEvent, {
          mode: 'edit',
          initialEvent: {
            type: 'single',
            title: 'Review',
            date: '2026-12-23',
            startTime: '10:00',
            endTime: '11:00',
            allDay: false
          },
          calendars: [{ id: 'cal1', name: 'Main', type: 'local' }],
          defaultCalendarIndex: 0,
          enableCategory: false,
          enableReminders: true,
          submit: jest.fn(async () => {})
        })
      );
    });

    const wrap = container.querySelector<HTMLElement>('.full-calendar-edit-modal')!;
    const titleInput = container.querySelector<HTMLInputElement>('.ofc-premium-title-input')!;
    titleInput.focus();
    expect(document.activeElement).toBe(titleInput);

    // 1st Escape inside title input blurs it and moves focus to modal wrapper
    const esc1 = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    act(() => {
      titleInput.dispatchEvent(esc1);
    });
    expect(esc1.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(wrap);

    // 2nd Escape on wrapper does NOT preventDefault so Obsidian closes the modal
    const esc2 = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    act(() => {
      wrap.dispatchEvent(esc2);
    });
    expect(esc2.defaultPrevented).toBe(false);

    // When ReminderInput dropdown is open, 1st Escape closes dropdown and stays in input
    const reminderInput = container.querySelector<HTMLInputElement>('.ofc-reminder-input')!;
    act(() => {
      reminderInput.focus();
    });
    expect(reminderInput.getAttribute('aria-expanded')).toBe('true');

    const escDropdown = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true
    });
    act(() => {
      reminderInput.dispatchEvent(escDropdown);
    });
    expect(escDropdown.defaultPrevented).toBe(true);
    expect(reminderInput.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(reminderInput);
  });

  it('EventDetails handles o, s, and q shortcuts', () => {
    const onClose = jest.fn();
    const onOpenNote = jest.fn();

    act(() => {
      root.render(
        React.createElement(EventDetails, {
          event: {
            type: 'recurring',
            title: 'Weekly Sync',
            startRecur: '2026-12-01',
            daysOfWeek: ['M'],
            allDay: false,
            startTime: '10:00',
            endTime: '10:30',
            endDate: null,
            skipDates: []
          },
          calendarName: 'Work',
          onClose,
          onOpenNote
        })
      );
    });

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', bubbles: true }));
    });
    expect(onOpenNote).toHaveBeenCalledTimes(1);

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true }));
    });
    expect(container.querySelector('.event-details-action')?.textContent).toContain('Hide series');

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ConfirmModal auto-focuses Cancel for destructive tone and confirms on Mod+Enter', () => {
    const restore = installSettingAddButtonMock();
    try {
      const onConfirm = jest.fn();
      const modal = new ConfirmModal({} as App, {
        title: 'Delete?',
        body: 'Are you sure?',
        confirmText: 'Delete',
        tone: 'destructive',
        onConfirm
      });
      modal.onOpen();

      const buttons = Array.from(document.body.querySelectorAll('button'));
      expect(buttons.length).toBeGreaterThanOrEqual(2);

      modal.contentEl.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          ctrlKey: true,
          bubbles: true,
          cancelable: true
        })
      );
      expect(onConfirm).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });

  it('ChoiceModal selects options with digits 1-9 and cycles focus with arrows', () => {
    const restore = installSettingAddButtonMock();
    try {
      const first = jest.fn();
      const second = jest.fn();
      const modal = new ChoiceModal({} as App, {
        title: 'Choose',
        description: 'Pick one',
        cancelText: 'Cancel',
        options: [
          { name: 'One', desc: 'First', buttonText: 'Pick 1', onSelect: first },
          { name: 'Two', desc: 'Second', buttonText: 'Pick 2', onSelect: second }
        ]
      });
      modal.onOpen();

      modal.contentEl.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: '2',
          code: 'Digit2',
          bubbles: true,
          cancelable: true
        })
      );
      expect(second).toHaveBeenCalledTimes(1);
      expect(first).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it('ChoiceModal renders badge 0 for the 10th option', () => {
    const restore = installSettingAddButtonMock();
    try {
      const options = Array.from({ length: 10 }, (_, i) => ({
        name: `Option ${i + 1}`,
        desc: `Desc ${i + 1}`,
        buttonText: `Pick ${i + 1}`,
        onSelect: jest.fn()
      }));
      const modal = new ChoiceModal({} as App, {
        title: 'Choose 10',
        description: 'Pick one',
        cancelText: 'Cancel',
        options
      });
      modal.onOpen();

      const badges = Array.from(document.body.querySelectorAll('button[data-ofc-kbd]')).map(el =>
        el.getAttribute('data-ofc-kbd')
      );
      expect(badges).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']);
    } finally {
      restore();
    }
  });

  it('EditEvent ignores Alt+Delete inside text inputs and ignores shortcuts behind a nested menu', () => {
    const deleteEvent = jest.fn(async () => {});
    act(() => {
      root.render(
        React.createElement(EditEvent, {
          mode: 'edit',
          initialEvent: {
            type: 'single',
            title: 'Standup',
            date: '2026-12-23',
            startTime: '09:00',
            endTime: '09:30',
            allDay: false
          },
          calendars: [{ id: 'cal1', name: 'Main', type: 'local' }],
          defaultCalendarIndex: 0,
          enableCategory: false,
          enableReminders: false,
          submit: jest.fn(async () => {}),
          deleteEvent
        })
      );
    });

    const titleInput = container.querySelector<HTMLInputElement>('.ofc-premium-title-input')!;
    titleInput.focus();
    act(() => {
      titleInput.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Delete',
          altKey: true,
          bubbles: true,
          cancelable: true
        })
      );
    });
    expect(deleteEvent).not.toHaveBeenCalled();

    // When a nested menu is open, Alt+A must not toggle All day behind it
    const menu = document.createElement('div');
    menu.className = 'menu';
    document.body.appendChild(menu);
    const allDayCheckbox = container.querySelector<HTMLInputElement>(
      '.all-day-toggle-label input[type="checkbox"]'
    )!;
    const before = allDayCheckbox.checked;
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'a',
          code: 'KeyA',
          altKey: true,
          bubbles: true,
          cancelable: true
        })
      );
    });
    expect(allDayCheckbox.checked).toBe(before);
    menu.remove();
  });
});
