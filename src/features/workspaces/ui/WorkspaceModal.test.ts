/**
 * @file WorkspaceModal.test.ts
 * @brief Unit tests for WorkspaceModal save/cancel deep-clone and rolling span preservation.
 */

interface CreateElOpts {
  cls?: string;
  text?: string;
  attr?: Record<string, string>;
}

const installDomHelpers = () => {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  if (!proto.empty) {
    proto.empty = function (this: HTMLElement) {
      this.innerHTML = '';
      return this;
    };
  }
  if (!proto.addClass) {
    proto.addClass = function (this: HTMLElement, cls: string) {
      for (const token of cls.split(/\s+/).filter(Boolean)) {
        this.classList.add(token);
      }
      return this;
    };
  }
  if (!proto.removeClass) {
    proto.removeClass = function (this: HTMLElement, cls: string) {
      for (const token of cls.split(/\s+/).filter(Boolean)) {
        this.classList.remove(token);
      }
      return this;
    };
  }
  if (!proto.createEl) {
    proto.createEl = function (
      this: HTMLElement,
      tag: string,
      opts?: CreateElOpts,
      cb?: (el: HTMLElement) => void
    ) {
      const el = document.createElement(tag);
      if (opts?.cls) {
        for (const token of opts.cls.split(/\s+/).filter(Boolean)) {
          el.classList.add(token);
        }
      }
      if (opts?.text !== undefined) {
        el.textContent = opts.text;
      }
      if (opts?.attr) {
        for (const [k, v] of Object.entries(opts.attr)) {
          el.setAttribute(k, v);
        }
      }
      this.appendChild(el);
      cb?.(el);
      return el;
    };
  }
  if (!proto.createDiv) {
    proto.createDiv = function (
      this: HTMLElement,
      opts?: CreateElOpts,
      cb?: (el: HTMLElement) => void
    ) {
      return (
        this as unknown as {
          createEl: (t: string, o?: CreateElOpts, c?: (e: HTMLElement) => void) => HTMLElement;
        }
      ).createEl('div', opts, cb);
    };
  }
};

installDomHelpers();

jest.mock(
  'obsidian',
  () => {
    class MockTextComponent {
      inputEl: HTMLInputElement;
      private changeCb?: (value: string) => void;
      constructor(parent: HTMLElement) {
        this.inputEl = document.createElement('input');
        this.inputEl.type = 'text';
        parent.appendChild(this.inputEl);
        this.inputEl.addEventListener('input', () => {
          this.changeCb?.(this.inputEl.value);
        });
      }
      setPlaceholder(placeholder: string): this {
        this.inputEl.placeholder = placeholder;
        return this;
      }
      setValue(value: string): this {
        this.inputEl.value = value;
        return this;
      }
      getValue(): string {
        return this.inputEl.value;
      }
      onChange(cb: (value: string) => void): this {
        this.changeCb = cb;
        return this;
      }
    }

    class MockDropdownComponent {
      selectEl: HTMLSelectElement;
      private changeCb?: (value: string) => void;
      constructor(parent: HTMLElement) {
        this.selectEl = document.createElement('select');
        parent.appendChild(this.selectEl);
        this.selectEl.addEventListener('change', () => {
          this.changeCb?.(this.selectEl.value);
        });
      }
      addOption(value: string, display: string): this {
        const opt = document.createElement('option');
        opt.value = value;
        opt.textContent = display;
        this.selectEl.appendChild(opt);
        return this;
      }
      setValue(value: string): this {
        this.selectEl.value = value;
        return this;
      }
      onChange(cb: (value: string) => void): this {
        this.changeCb = cb;
        return this;
      }
    }

    class MockToggleComponent {
      private value = false;
      private changeCb?: (value: boolean) => void;
      setValue(value: boolean): this {
        this.value = value;
        return this;
      }
      onChange(cb: (value: boolean) => void): this {
        this.changeCb = cb;
        return this;
      }
    }

    class MockExtraButtonComponent {
      extraSettingsEl: HTMLButtonElement;
      constructor(parent: HTMLElement) {
        this.extraSettingsEl = document.createElement('button');
        this.extraSettingsEl.type = 'button';
        parent.appendChild(this.extraSettingsEl);
      }
      setIcon(icon: string): this {
        this.extraSettingsEl.dataset.icon = icon;
        return this;
      }
      setTooltip(tooltip: string): this {
        this.extraSettingsEl.title = tooltip;
        return this;
      }
      onClick(cb: () => void): this {
        this.extraSettingsEl.addEventListener('click', cb);
        return this;
      }
    }

    class MockSetting {
      settingEl: HTMLElement;
      controlEl: HTMLElement;
      private nameEl: HTMLElement;
      constructor(containerEl: HTMLElement) {
        this.settingEl = document.createElement('div');
        this.settingEl.className = 'setting-item';
        this.nameEl = document.createElement('div');
        this.nameEl.className = 'setting-item-name';
        this.controlEl = document.createElement('div');
        this.controlEl.className = 'setting-item-control';
        this.settingEl.appendChild(this.nameEl);
        this.settingEl.appendChild(this.controlEl);
        containerEl.appendChild(this.settingEl);
      }
      setName(name: string): this {
        this.nameEl.textContent = name;
        this.settingEl.dataset.settingName = name;
        return this;
      }
      setDesc(): this {
        return this;
      }
      setClass(cls: string): this {
        this.settingEl.classList.add(cls);
        return this;
      }
      addText(cb: (text: MockTextComponent) => void): this {
        cb(new MockTextComponent(this.controlEl));
        return this;
      }
      addDropdown(cb: (dropdown: MockDropdownComponent) => void): this {
        cb(new MockDropdownComponent(this.controlEl));
        return this;
      }
      addToggle(cb: (toggle: MockToggleComponent) => void): this {
        cb(new MockToggleComponent());
        return this;
      }
      addExtraButton(cb: (btn: MockExtraButtonComponent) => void): this {
        cb(new MockExtraButtonComponent(this.controlEl));
        return this;
      }
    }

    class MockModal {
      app: unknown;
      contentEl: HTMLElement;
      constructor(app: unknown) {
        this.app = app;
        this.contentEl = document.createElement('div');
      }
      open() {
        (this as unknown as { onOpen: () => void }).onOpen();
      }
      close() {
        (this as unknown as { onClose: () => void }).onClose();
      }
    }

    return {
      App: jest.fn(),
      Modal: MockModal,
      Setting: MockSetting,
      DropdownComponent: MockDropdownComponent,
      TextComponent: MockTextComponent,
      ToggleComponent: MockToggleComponent
    };
  },
  { virtual: true }
);

jest.mock('../../../core/PluginState', () => ({
  PluginState: {
    getSettings: () => ({
      enableAdvancedCategorization: false,
      categorySettings: []
    }),
    getProviderRegistry: () => ({
      getAllSources: () => []
    })
  }
}));

jest.mock('../../../utils/writableCalendars', () => ({
  listWritableCalendars: () => []
}));

jest.mock('../../i18n/i18n', () => ({
  t: (key: string) => key
}));

import { WorkspaceModal } from './WorkspaceModal';
import type FullCalendarPlugin from '../../../main';
import type { WorkspaceSettings } from '../../../types/settings';

describe('WorkspaceModal', () => {
  const mockPlugin = { app: {} } as unknown as FullCalendarPlugin;

  const findSettingDropdown = (root: HTMLElement, settingKey: string): HTMLSelectElement => {
    const settingEl = root.querySelector<HTMLElement>(`[data-setting-name="${settingKey}"]`);
    const select = settingEl?.querySelector<HTMLSelectElement>('select');
    if (!select) {
      throw new Error(`Dropdown not found for setting: ${settingKey}`);
    }
    return select;
  };

  const changeSelect = (select: HTMLSelectElement, value: string) => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  };

  it('does not mutate caller original nested objects when cancelled', () => {
    const original: WorkspaceSettings = {
      id: 'ws-1',
      name: 'Work',
      defaultView: { desktop: 'dayGridMonth', mobile: 'timeGrid3Days' },
      listSpan: { unit: 'week', count: 3 }
    };
    const onSave = jest.fn();

    const modal = new WorkspaceModal(mockPlugin, original, false, onSave);
    modal.open();

    const desktopSelect = findSettingDropdown(
      modal.contentEl,
      'modals.workspace.fields.desktopView.label'
    );
    changeSelect(desktopSelect, 'dayGridMultiWeek');

    const cancelBtn = modal.contentEl.querySelector<HTMLButtonElement>(
      '.ofc-workspace-modal-buttons button:not(.mod-cta)'
    );
    expect(cancelBtn).not.toBeNull();
    cancelBtn?.click();

    expect(onSave).not.toHaveBeenCalled();
    expect(original.defaultView).toEqual({ desktop: 'dayGridMonth', mobile: 'timeGrid3Days' });
    expect(original.listSpan).toEqual({ unit: 'week', count: 3 });
  });

  it('preserves explicitly edited span after switching view away and clears it on cross click', () => {
    const original: WorkspaceSettings = {
      id: 'ws-2',
      name: 'Ops',
      defaultView: { desktop: 'dayGridMonth' }
    };
    const onSave = jest.fn<void, [WorkspaceSettings]>();

    const modal = new WorkspaceModal(mockPlugin, original, false, onSave);
    modal.open();

    const desktopSelect = findSettingDropdown(
      modal.contentEl,
      'modals.workspace.fields.desktopView.label'
    );
    changeSelect(desktopSelect, 'dayGridMultiWeek');

    const multiWeekSelect = findSettingDropdown(
      modal.contentEl,
      'modals.workspace.fields.multiWeekCount.label'
    );
    changeSelect(multiWeekSelect, '6');

    changeSelect(desktopSelect, 'dayGridMonth');

    const saveBtn = modal.contentEl.querySelector<HTMLButtonElement>(
      '.ofc-workspace-modal-buttons button.mod-cta'
    );
    saveBtn?.click();

    expect(onSave).toHaveBeenCalledTimes(1);
    const saved = onSave.mock.calls[0][0];
    expect(saved.defaultView?.desktop).toBe('dayGridMonth');
    expect(saved.multiWeekCount).toBe(6);

    // Re-open with saved workspace, click the clear extra-button, and verify it clears
    const onSaveCleared = jest.fn<void, [WorkspaceSettings]>();
    const modal2 = new WorkspaceModal(mockPlugin, saved, false, onSaveCleared);
    modal2.open();

    const spanSetting = modal2.contentEl.querySelector<HTMLElement>(
      '[data-setting-name="modals.workspace.fields.multiWeekCount.label"]'
    );
    const clearBtn = spanSetting?.querySelector<HTMLButtonElement>('button[data-icon="cross"]');
    expect(clearBtn).not.toBeNull();
    clearBtn?.click();

    modal2.contentEl
      .querySelector<HTMLButtonElement>('.ofc-workspace-modal-buttons button.mod-cta')
      ?.click();

    expect(onSaveCleared).toHaveBeenCalledTimes(1);
    expect(onSaveCleared.mock.calls[0][0].multiWeekCount).toBeUndefined();
  });

  it('does not leave sticky span pollution when transiently previewing a rolling view without editing span', () => {
    const original: WorkspaceSettings = {
      id: 'ws-3',
      name: 'Clean',
      defaultView: { desktop: 'timeGridWeek' }
    };
    const onSave = jest.fn<void, [WorkspaceSettings]>();

    const modal = new WorkspaceModal(mockPlugin, original, false, onSave);
    modal.open();

    const desktopSelect = findSettingDropdown(
      modal.contentEl,
      'modals.workspace.fields.desktopView.label'
    );
    changeSelect(desktopSelect, 'dayGridMultiWeek');
    changeSelect(desktopSelect, 'timeGridWeek');

    modal.contentEl
      .querySelector<HTMLButtonElement>('.ofc-workspace-modal-buttons button.mod-cta')
      ?.click();

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0].multiWeekCount).toBeUndefined();
  });

  it('initializes default span when saving with a rolling view selected', () => {
    const original: WorkspaceSettings = {
      id: 'ws-4',
      name: 'Rolling',
      defaultView: {}
    };
    const onSave = jest.fn<void, [WorkspaceSettings]>();

    const modal = new WorkspaceModal(mockPlugin, original, false, onSave);
    modal.open();

    const desktopSelect = findSettingDropdown(
      modal.contentEl,
      'modals.workspace.fields.desktopView.label'
    );
    changeSelect(desktopSelect, 'dayGridMultiWeek');

    modal.contentEl
      .querySelector<HTMLButtonElement>('.ofc-workspace-modal-buttons button.mod-cta')
      ?.click();

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0].defaultView?.desktop).toBe('dayGridMultiWeek');
    expect(onSave.mock.calls[0][0].multiWeekCount).toBe(4);
  });

  it('preserves listSpan count=1 for listMulti without clamping up to 2', () => {
    const original: WorkspaceSettings = {
      id: 'ws-5',
      name: 'Daily List',
      defaultView: { desktop: 'listMulti' },
      listSpan: { unit: 'day', count: 1 }
    };
    const onSave = jest.fn<void, [WorkspaceSettings]>();

    const modal = new WorkspaceModal(mockPlugin, original, false, onSave);
    modal.open();

    const listSpanSetting = modal.contentEl.querySelector<HTMLElement>(
      '[data-setting-name="modals.workspace.fields.listSpan.label"]'
    );
    const countInput = listSpanSetting?.querySelector<HTMLInputElement>('input');
    expect(countInput?.value).toBe('1');

    modal.contentEl
      .querySelector<HTMLButtonElement>('.ofc-workspace-modal-buttons button.mod-cta')
      ?.click();

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0].listSpan).toEqual({ unit: 'day', count: 1 });
  });
});
