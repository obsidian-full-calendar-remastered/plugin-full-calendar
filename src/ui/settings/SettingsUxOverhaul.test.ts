/**
 * @jest-environment jsdom
 */

// Polyfill Obsidian DOM helpers for JSDOM
const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
if (!proto.empty) {
  proto.empty = function (this: HTMLElement) {
    this.innerHTML = '';
  };
}
if (!proto.setText) {
  proto.setText = function (this: HTMLElement, text: string) {
    this.textContent = text;
  };
}
if (!proto.addClass) {
  proto.addClass = function (this: HTMLElement, cls: string) {
    this.classList.add(cls);
  };
}
if (!proto.removeClass) {
  proto.removeClass = function (this: HTMLElement, cls: string) {
    this.classList.remove(cls);
  };
}
if (!proto.toggleClass) {
  proto.toggleClass = function (this: HTMLElement, cls: string, force?: boolean) {
    this.classList.toggle(cls, force);
  };
}
if (!proto.createEl) {
  proto.createEl = function (
    this: HTMLElement,
    tag: string,
    options?:
      string | { text?: string; cls?: string; href?: string; attr?: Record<string, unknown> }
  ) {
    const el = document.createElement(tag);
    if (typeof options === 'string') {
      el.className = options;
    } else {
      if (options?.text) el.textContent = options.text;
      if (options?.cls) el.className = options.cls;
      if (options?.href) el.setAttribute('href', options.href);
      if (options?.attr) {
        for (const [k, v] of Object.entries(options.attr)) {
          el.setAttribute(k, String(v));
        }
      }
    }
    this.appendChild(el);
    return el;
  };
}
if (!proto.createDiv) {
  proto.createDiv = function (this: HTMLElement, options?: { cls?: string; text?: string }) {
    return (this as unknown as { createEl: (tag: string, opts?: unknown) => HTMLElement }).createEl(
      'div',
      options
    );
  };
}
if (!proto.createSpan) {
  proto.createSpan = function (this: HTMLElement, options?: { cls?: string; text?: string }) {
    return (this as unknown as { createEl: (tag: string, opts?: unknown) => HTMLElement }).createEl(
      'span',
      options
    );
  };
}
if (!proto.setCssProps) {
  proto.setCssProps = function (this: HTMLElement, props: Record<string, string>) {
    Object.assign(this.style, props);
  };
}

const targetWindow = window as unknown as Record<string, unknown>;
if (!targetWindow.createFragment) {
  targetWindow.createFragment = () => document.createDocumentFragment();
}
if (!targetWindow.createEl) {
  targetWindow.createEl = (
    tag: string,
    options?: { cls?: string; text?: string; href?: string; attr?: Record<string, unknown> }
  ) => {
    const el = document.createElement(tag);
    if (options?.cls) el.className = options.cls;
    if (options?.text) el.textContent = options.text;
    if (options?.href) el.setAttribute('href', options.href);
    if (options?.attr) {
      for (const [k, v] of Object.entries(options.attr)) {
        el.setAttribute(k, String(v));
      }
    }
    return el;
  };
}

jest.mock('./changelogs/changelog.css', () => ({}));
jest.mock('obsidian-daily-notes-interface', () => ({
  getDailyNoteSettings: jest
    .fn()
    .mockReturnValue({ folder: 'Daily', format: 'YYYY-MM-DD', template: '' })
}));

jest.mock('obsidian', () => {
  class MockModal {
    contentEl = document.createElement('div');
    titleEl = document.createElement('div');
    modalEl = document.createElement('div');
    constructor(public app: unknown) {
      this.modalEl.appendChild(this.titleEl);
      this.modalEl.appendChild(this.contentEl);
    }
    open() {
      this.onOpen();
    }
    close() {
      this.onClose();
    }
    onOpen() {}
    onClose() {}
  }

  class MockSetting {
    settingEl: HTMLElement;
    nameEl: HTMLElement;
    descEl: HTMLElement;
    controlEl: HTMLElement;

    constructor(public containerEl: HTMLElement) {
      this.settingEl = document.createElement('div');
      this.settingEl.className = 'setting-item';
      this.containerEl.appendChild(this.settingEl);

      const infoEl = document.createElement('div');
      infoEl.className = 'setting-item-info';
      this.settingEl.appendChild(infoEl);

      this.nameEl = document.createElement('div');
      this.nameEl.className = 'setting-item-name';
      infoEl.appendChild(this.nameEl);

      this.descEl = document.createElement('div');
      this.descEl.className = 'setting-item-description';
      infoEl.appendChild(this.descEl);

      this.controlEl = document.createElement('div');
      this.controlEl.className = 'setting-item-control';
      this.settingEl.appendChild(this.controlEl);
    }

    setName(name: string) {
      this.nameEl.textContent = name;
      return this;
    }

    setDesc(desc: unknown) {
      if (typeof desc === 'string') {
        this.descEl.textContent = desc;
      } else if (desc instanceof Node) {
        this.descEl.appendChild(desc);
      }
      return this;
    }

    setHeading() {
      this.settingEl.classList.add('setting-item-heading');
      return this;
    }

    setDisabled(disabled: boolean) {
      this.settingEl.classList.toggle('is-disabled', disabled);
      return this;
    }

    setClass(cls: string) {
      this.settingEl.classList.add(cls);
      return this;
    }

    addToggle(cb: (t: unknown) => unknown) {
      const toggleEl = document.createElement('div');
      toggleEl.className = 'checkbox-container';
      let currentVal = false;
      let changeHandler: ((val: boolean) => void) | null = null;
      toggleEl.addEventListener('click', () => {
        currentVal = !currentVal;
        toggleEl.classList.toggle('is-enabled', currentVal);
        changeHandler?.(currentVal);
      });
      this.controlEl.appendChild(toggleEl);
      const toggle = {
        setValue: (val: boolean) => {
          currentVal = val;
          toggleEl.classList.toggle('is-enabled', val);
          return toggle;
        },
        onChange: (fn: (val: boolean) => void) => {
          changeHandler = fn;
          return toggle;
        }
      };
      cb(toggle);
      return this;
    }

    addText(cb: (t: unknown) => unknown) {
      const inputEl = document.createElement('input');
      inputEl.type = 'text';
      this.controlEl.appendChild(inputEl);
      let changeHandler: ((val: string) => void) | null = null;
      inputEl.addEventListener('input', () => changeHandler?.(inputEl.value));
      const text = {
        inputEl,
        setValue: (val: string) => {
          inputEl.value = val;
          return text;
        },
        setPlaceholder: (val: string) => {
          inputEl.placeholder = val;
          return text;
        },
        onChange: (fn: (val: string) => void) => {
          changeHandler = fn;
          return text;
        }
      };
      cb(text);
      return this;
    }

    addTextArea(cb: (t: unknown) => unknown) {
      const inputEl = document.createElement('textarea');
      this.controlEl.appendChild(inputEl);
      const text = {
        inputEl,
        setPlaceholder: () => text,
        setValue: (val: string) => {
          inputEl.value = val;
          return text;
        },
        onChange: () => text
      };
      cb(text);
      return this;
    }

    addDropdown(cb: (d: unknown) => unknown) {
      const select = document.createElement('select');
      this.controlEl.appendChild(select);
      let changeHandler: ((val: string) => void) | null = null;
      select.addEventListener('change', () => changeHandler?.(select.value));
      const dropdown = {
        selectEl: select,
        addOption: (val: string, label: string) => {
          const opt = document.createElement('option');
          opt.value = val;
          opt.textContent = label;
          select.appendChild(opt);
          return dropdown;
        },
        addOptions: (opts: Record<string, string>) => {
          Object.entries(opts).forEach(([val, label]) => dropdown.addOption(val, label));
          return dropdown;
        },
        setValue: (val: string) => {
          select.value = val;
          return dropdown;
        },
        getValue: () => select.value,
        onChange: (fn: (val: string) => void) => {
          changeHandler = fn;
          return dropdown;
        }
      };
      cb(dropdown);
      return this;
    }

    addButton(cb: (b: unknown) => unknown) {
      const btn = document.createElement('button');
      this.controlEl.appendChild(btn);
      const button = {
        buttonEl: btn,
        setButtonText: (text: string) => {
          btn.textContent = text;
          return button;
        },
        setIcon: (icon: string) => {
          btn.dataset.icon = icon;
          return button;
        },
        setClass: (cls: string) => {
          btn.classList.add(cls);
          return button;
        },
        setCta: () => {
          btn.classList.add('mod-cta');
          return button;
        },
        setDisabled: (disabled: boolean) => {
          btn.disabled = disabled;
          return button;
        },
        setTooltip: (tooltip: string) => {
          btn.title = tooltip;
          return button;
        },
        onClick: (fn: (e: MouseEvent) => unknown) => {
          btn.onclick = (e: MouseEvent) => fn(e);
          return button;
        }
      };
      cb(button);
      return this;
    }

    addExtraButton(cb: (b: unknown) => unknown) {
      const btnEl = document.createElement('button');
      btnEl.type = 'button';
      btnEl.className = 'clickable-icon extra-setting-button';
      this.controlEl.appendChild(btnEl);
      const button = {
        setTooltip: (tooltip: string) => {
          btnEl.title = tooltip;
          return button;
        },
        setIcon: (icon: string) => {
          btnEl.dataset.icon = icon;
          return button;
        },
        onClick: (fn: (e: MouseEvent) => unknown) => {
          btnEl.onclick = (e: MouseEvent) => fn(e);
          return button;
        }
      };
      cb(button);
      return this;
    }
  }

  return {
    App: class {},
    Modal: MockModal,
    Notice: class {},
    PluginSettingTab: class {},
    Setting: MockSetting,
    TFile: class {},
    TFolder: class {},
    ToggleComponent: class {},
    DropdownComponent: class {},
    setIcon: (el: HTMLElement, icon: string) => {
      el.dataset.icon = icon;
    },
    getLanguage: () => 'en',
    normalizePath: (p: string) => p,
    requestUrl: jest.fn()
  };
});

import enJson from '../../features/i18n/locales/en.json';
import { deepClone } from '../../core/SettingsPersistence';
import { DEFAULT_SETTINGS, type FullCalendarSettings } from '../../types/settings';
import { PluginState } from '../../core/PluginState';
import { FullCalendarSettingTab } from './SettingsTab';
import { renderAppearanceSettings } from './sections/renderAppearance';
import { renderGeneralSettings, renderAboutAndDiagnostics } from './sections/renderGeneral';
import { renderRemindersSettings } from '../../features/notifications/ui/renderReminders';
import { renderBreakTimerSettings } from '../../features/break_timer/ui/renderBreakTimerSettings';
import { renderCategorizationSettings } from '../../features/category/ui/renderCategorization';
import { renderLinkedNotesSection } from '../../features/linked-notes/ui/renderLinkedNotes';
import { renderTasksIntegrationSettings } from '../../providers/tasks/renderTasksIntegration';
import { toDocsUrl } from './docsLinks';
import { createSettingsCard } from './settingUiHelpers';
import type FullCalendarPlugin from '../../main';
import type { ProviderRegistry } from '../../providers/ProviderRegistry';
import type EventCache from '../../core/EventCache';

const flushAsync = () => new Promise(resolve => setTimeout(resolve, 150));

async function waitForSettingsRender(containerEl: HTMLElement): Promise<void> {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (containerEl.querySelector('.full-calendar-settings-footer')) {
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

function createMockPlugin(overrides?: Partial<FullCalendarSettings>): FullCalendarPlugin {
  const settings: FullCalendarSettings = {
    ...deepClone(DEFAULT_SETTINGS),
    ...overrides
  };

  const mockPlugin = {
    manifest: { id: 'full-calendar-remastered', version: '0.13.8' },
    app: {
      workspace: {
        updateOptions: jest.fn(),
        on: jest.fn(),
        off: jest.fn()
      },
      vault: {
        getAllLoadedFiles: jest.fn().mockReturnValue([]),
        getMarkdownFiles: jest.fn().mockReturnValue([]),
        getAbstractFileByPath: jest.fn().mockReturnValue(null)
      },
      metadataCache: {
        getFileCache: jest.fn().mockReturnValue(null)
      }
    }
  } as unknown as FullCalendarPlugin;

  PluginState.setPlugin(mockPlugin);
  PluginState.setSettings(settings);
  PluginState.setSaveSettings(jest.fn().mockResolvedValue(undefined));
  PluginState.setProviderRegistry({
    getAllSources: jest.fn().mockReturnValue(settings.calendarSources),
    getProviderById: jest.fn().mockReturnValue(undefined),
    getInstance: jest.fn().mockReturnValue(null)
  } as unknown as ProviderRegistry);
  PluginState.setCache({
    getAllCategories: jest.fn().mockReturnValue([]),
    getAllEvents: jest.fn().mockReturnValue([])
  } as unknown as EventCache);

  return mockPlugin;
}

describe('Settings UX Overhaul', () => {
  beforeEach(() => {
    PluginState.clear();
  });

  it('uses zero em-dashes in all 5 category descriptions', () => {
    const categories = enJson.settings.categories;
    for (const key of Object.keys(categories) as (keyof typeof categories)[]) {
      expect(categories[key].description).not.toContain('\u2014');
    }
  });

  it('shows empty-vault quick start banner only when 0 calendars exist and jumps to Calendars on CTA click', async () => {
    const plugin = createMockPlugin({ calendarSources: [] });
    const tab = new FullCalendarSettingTab(plugin.app, plugin, PluginState.getProviderRegistry());
    tab.containerEl = document.createElement('div');
    tab.display();
    await waitForSettingsRender(tab.containerEl);

    const noticeEl = tab.containerEl.querySelector('.full-calendar-initial-setup-notice');
    expect(noticeEl).not.toBeNull();
    const ctaBtn = noticeEl?.querySelector('button.mod-cta') as HTMLButtonElement | null;
    expect(ctaBtn).not.toBeNull();
    ctaBtn?.click();
    await waitForSettingsRender(tab.containerEl);

    const activeTabBtn = tab.containerEl.querySelector('.full-calendar-settings-tab.is-active');
    expect(activeTabBtn?.textContent).toBe('Calendars');

    // Now test with 1 calendar source: banner must NOT appear
    const pluginWithSource = createMockPlugin({
      calendarSources: [
        { id: 'local_1', type: 'local', name: 'Work', color: '#000', directory: 'cal' }
      ]
    });
    const tabWithSource = new FullCalendarSettingTab(
      pluginWithSource.app,
      pluginWithSource,
      PluginState.getProviderRegistry()
    );
    tabWithSource.containerEl = document.createElement('div');
    tabWithSource.display();
    await waitForSettingsRender(tabWithSource.containerEl);

    expect(
      tabWithSource.containerEl.querySelector('.full-calendar-initial-setup-notice')
    ).toBeNull();
  });

  it('folds enabled sub-settings by default, auto-expands on enable, and toggles via chevron', async () => {
    const plugin = createMockPlugin({
      enableDefaultReminder: true,
      defaultReminderMinutes: 15,
      breakTimer: { enabled: false, intervalMins: 45, idleThresholdMins: 15, breakDurationSecs: 30 }
    });
    const expandedState = new Map<string, boolean>();
    const container = document.createElement('div');
    const card = createSettingsCard(container, { heading: 'Reminders and timers' });

    renderRemindersSettings(card.itemsEl, plugin, jest.fn(), expandedState);
    renderBreakTimerSettings(card.itemsEl, plugin, jest.fn(), expandedState);

    // 1. Default reminder is enabled, so it starts folded with summary pill & visible chevron
    const reminderGroup = card.itemsEl.querySelector('[data-foldable-id="defaultReminder"]');
    const reminderDrawer = reminderGroup?.querySelector('.ofc-foldable-drawer');
    const reminderChevron = reminderGroup?.querySelector('.ofc-fold-chevron') as HTMLButtonElement;
    expect(reminderDrawer?.classList.contains('is-collapsed')).toBe(true);
    expect(reminderChevron?.classList.contains('is-hidden')).toBe(false);
    expect(reminderGroup?.textContent).toContain('15 min before event');

    // Clicking chevron unfolds it
    reminderChevron.click();
    expect(reminderDrawer?.classList.contains('is-collapsed')).toBe(false);

    // 2. Break timer is disabled, so toggling it ON auto-expands its drawer
    const breakGroup = card.itemsEl.querySelector('[data-foldable-id="breakTimer"]');
    const breakDrawer = breakGroup?.querySelector('.ofc-foldable-drawer');
    const breakToggle = breakGroup?.querySelector('.checkbox-container') as HTMLElement;
    expect(breakDrawer?.classList.contains('is-collapsed')).toBe(true);

    breakToggle.click();
    await flushAsync();
    expect(PluginState.getSettings().breakTimer.enabled).toBe(true);
    expect(breakDrawer?.classList.contains('is-collapsed')).toBe(false);
  });

  it('keeps weekday pills and Show weekends toggle synchronized in Appearance -> Day visibility', async () => {
    const plugin = createMockPlugin({ weekends: true, hiddenDays: [] });
    const container = document.createElement('div');
    renderAppearanceSettings(container, plugin, jest.fn(), new Map());

    const pills = Array.from(container.querySelectorAll<HTMLButtonElement>('.ofc-weekday-pill'));
    expect(pills).toHaveLength(7);

    // Deselect Sunday (0) and Saturday (6) via pills -> weekends should become false
    const sunPill = container.querySelector<HTMLButtonElement>('.ofc-weekday-pill[data-day="0"]');
    const satPill = container.querySelector<HTMLButtonElement>('.ofc-weekday-pill[data-day="6"]');
    sunPill?.click();
    satPill?.click();
    await flushAsync();

    expect(PluginState.getSettings().weekends).toBe(false);
    expect(PluginState.getSettings().hiddenDays).toEqual([]);

    // Re-select Saturday (6) -> weekends becomes true, Sunday (0) remains in hiddenDays
    satPill?.click();
    await flushAsync();
    expect(PluginState.getSettings().weekends).toBe(true);
    expect(PluginState.getSettings().hiddenDays).toEqual([0]);
  });

  it("orders General bottom section with About & diagnostics (debug first, milestones second) before What's New", async () => {
    const plugin = createMockPlugin({
      calendarSources: [
        { id: 'local_1', type: 'local', name: 'Work', color: '#000', directory: 'cal' }
      ]
    });
    const tab = new FullCalendarSettingTab(plugin.app, plugin, PluginState.getProviderRegistry());
    tab.containerEl = document.createElement('div');
    tab.display();
    await waitForSettingsRender(tab.containerEl);

    const panel = tab.containerEl.querySelector('.full-calendar-settings-panel') as HTMLElement;
    const text = panel.textContent || '';
    const debugIdx = text.indexOf('Enable load debug timing');
    const milestonesIdx = text.indexOf('Milestones');
    const whatsNewIdx = text.indexOf("What's New");

    expect(debugIdx).toBeGreaterThan(-1);
    expect(milestonesIdx).toBeGreaterThan(debugIdx);
    expect(whatsNewIdx).toBeGreaterThan(milestonesIdx);
    expect(panel.querySelector('.full-calendar-whats-new-container')).not.toBeNull();
  });

  it('fixes double "Learn more:" bug in Categorization and renders Linked Notes in Organization', () => {
    const plugin = createMockPlugin();
    const tab = new FullCalendarSettingTab(plugin.app, plugin, PluginState.getProviderRegistry());
    const container = document.createElement('div');

    renderCategorizationSettings(container, tab, jest.fn());
    renderLinkedNotesSection(container, plugin, jest.fn());

    const text = container.textContent || '';
    expect(text).not.toContain('Learn more:  Learn more:');
    expect(text).toContain('Event linked notes');
  });

  it('renders Obsidian Tasks integration even when no Tasks calendar source exists', () => {
    const plugin = createMockPlugin({ calendarSources: [] });
    const container = document.createElement('div');
    renderTasksIntegrationSettings(container, plugin, jest.fn());

    expect(container.textContent).toContain('Obsidian Tasks Integration');
    expect(container.textContent).toContain('Add a calendar source first');
  });

  it('indexes modal keywords and auto-unfolds matching foldable sub-settings during search', async () => {
    const plugin = createMockPlugin({
      breakTimer: { enabled: true, intervalMins: 60, idleThresholdMins: 30, breakDurationSecs: 30 },
      calendarSources: [
        { id: 'local_1', type: 'local', name: 'Work', color: '#000', directory: 'cal' }
      ]
    });
    const tab = new FullCalendarSettingTab(plugin.app, plugin, PluginState.getProviderRegistry());
    tab.containerEl = document.createElement('div');
    tab.display();
    await flushAsync();

    // Search for "fahrenheit" (inside Weather modal keywords) -> should match Weather in Appearance
    const searchInput = tab.containerEl.querySelector(
      '.full-calendar-settings-search-input'
    ) as HTMLInputElement;
    searchInput.value = 'fahrenheit';
    searchInput.dispatchEvent(new Event('input'));
    await new Promise(resolve => setTimeout(resolve, 120));

    expect(tab.containerEl.textContent).toContain('Weather forecast');

    // Search for "idle" (inside folded Break Timer drawer) -> should auto-unfold drawer
    searchInput.value = 'idle';
    searchInput.dispatchEvent(new Event('input'));
    await new Promise(resolve => setTimeout(resolve, 120));

    const breakDrawer = tab.containerEl.querySelector(
      '[data-foldable-id="breakTimer"] .ofc-foldable-drawer'
    );
    expect(breakDrawer?.classList.contains('is-search-open')).toBe(true);
  });

  it('supports programmatic openCategory deep-linking', async () => {
    const plugin = createMockPlugin();
    const tab = new FullCalendarSettingTab(plugin.app, plugin, PluginState.getProviderRegistry());
    tab.containerEl = document.createElement('div');
    tab.openCategory('appearance');
    await flushAsync();

    const activeTabBtn = tab.containerEl.querySelector('.full-calendar-settings-tab.is-active');
    expect(activeTabBtn?.textContent).toBe('Appearance');
    expect(tab.containerEl.textContent).toContain('Weather forecast');
  });

  it('renders General & Diagnostics without throwing', () => {
    const plugin = createMockPlugin();
    const container = document.createElement('div');
    renderGeneralSettings(container, plugin, jest.fn());
    renderAboutAndDiagnostics(container, plugin);
    expect(container.textContent).toContain('Time and regional format');
    expect(container.textContent).toContain('About and diagnostics');
  });

  it('enables the daily-note confirmation only while date links are on', () => {
    const plugin = createMockPlugin();
    PluginState.getSettings().openDailyNoteOnDateClick = false;
    const container = document.createElement('div');
    renderGeneralSettings(container, plugin, jest.fn());
    const row = (name: string) =>
      Array.from(container.querySelectorAll<HTMLElement>('.setting-item')).find(el =>
        el.textContent?.includes(name)
      )!;
    const confirmRow = row('Confirm before creating a daily note');
    const sourceRow = row('Date links open');

    expect(confirmRow.classList.contains('is-disabled')).toBe(true);
    expect(sourceRow.classList.contains('is-disabled')).toBe(true);
    row('Open daily note on date click').querySelector<HTMLElement>('.checkbox-container')!.click();
    expect(confirmRow.classList.contains('is-disabled')).toBe(false);
    expect(sourceRow.classList.contains('is-disabled')).toBe(false);
  });

  it('saves the date-link note source as a typed setting', () => {
    const plugin = createMockPlugin();
    PluginState.getSettings().openDailyNoteOnDateClick = true;
    const container = document.createElement('div');
    renderGeneralSettings(container, plugin, jest.fn());
    const select = Array.from(container.querySelectorAll<HTMLElement>('.setting-item'))
      .find(el => el.textContent?.includes('Date links open'))!
      .querySelector('select')!;

    expect(Array.from(select.options).map(option => option.textContent)).toEqual([
      'Auto',
      'Daily Notes'
    ]);
    select.value = 'daily-notes';
    select.dispatchEvent(new Event('change'));
    expect(PluginState.getSettings().dateLinkNoteSource).toEqual({ kind: 'daily-notes' });
  });

  describe('a saved date-link journal', () => {
    const journalOptionText = async (journals: unknown): Promise<string[]> => {
      const plugin = createMockPlugin({
        openDailyNoteOnDateClick: true,
        dateLinkNoteSource: { kind: 'journal', journalId: 'Work' }
      });
      (plugin.app as unknown as { plugins: unknown }).plugins = {
        getPlugin: (id: string) => (id === 'journals' ? journals : null)
      };
      const container = document.createElement('div');
      renderGeneralSettings(container, plugin, jest.fn());
      await flushAsync();
      const select = Array.from(container.querySelectorAll<HTMLElement>('.setting-item'))
        .find(el => el.textContent?.includes('Date links open'))!
        .querySelector('select')!;
      return Array.from(select.options).map(option => option.textContent ?? '');
    };
    const legacyJournals = (names: string[]) => {
      const journals = names.map(name => ({
        name,
        type: 'day',
        get: jest.fn(),
        getNotePath: jest.fn(),
        open: jest.fn()
      }));
      return {
        journals,
        getJournal: (name: string) => journals.find(journal => journal.name === name),
        index: { getAllPaths: () => [], getForPath: () => null }
      };
    };

    it('is not called "not found" while Journals is not available to ask', async () => {
      expect(await journalOptionText(null)).toEqual(['Auto', 'Daily Notes', 'Journal: Work']);
    });

    it('is called "not found" only when Journals lists its journals without it', async () => {
      expect(await journalOptionText(legacyJournals(['Personal']))).toEqual([
        'Auto',
        'Daily Notes',
        'Journal: Work (not found in Journals)',
        'Journal: Personal'
      ]);
    });

    it('is listed once when Journals reports it', async () => {
      expect(await journalOptionText(legacyJournals(['Work', 'Personal']))).toEqual([
        'Auto',
        'Daily Notes',
        'Journal: Work',
        'Journal: Personal'
      ]);
    });
  });

  it('preserves clickable doc links and status badges when highlighting search matches', async () => {
    const plugin = createMockPlugin();
    const tab = new FullCalendarSettingTab(plugin.app, plugin, PluginState.getProviderRegistry());
    tab.containerEl = document.createElement('div');
    tab.display();
    await waitForSettingsRender(tab.containerEl);

    const searchInput = tab.containerEl.querySelector(
      '.full-calendar-settings-search-input'
    ) as HTMLInputElement;
    searchInput.value = 'milestones';
    searchInput.dispatchEvent(new Event('input'));
    await new Promise(resolve => setTimeout(resolve, 120));

    const badges = tab.containerEl.querySelectorAll('.ofc-setting-status-badge');
    const docLinks = tab.containerEl.querySelectorAll('a.ofc-doc-link');
    const marks = tab.containerEl.querySelectorAll('mark');

    expect(badges.length).toBeGreaterThan(0);
    expect(docLinks.length).toBeGreaterThan(0);
    expect(marks.length).toBeGreaterThan(0);
    expect(Array.from(marks).some(m => m.textContent?.toLowerCase() === 'milestones')).toBe(true);
  });

  it('normalizes MkDocs documentation URLs with trailing slashes before anchors', () => {
    expect(toDocsUrl('user/features/availability')).toBe(
      'https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/features/availability/'
    );
    expect(toDocsUrl('/user/features/availability#configuration-settings')).toBe(
      'https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/features/availability/#configuration-settings'
    );
    expect(toDocsUrl('user/features/weather/#step-3-set-temperature-unit')).toBe(
      'https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/features/weather/#step-3-set-temperature-unit'
    );
  });
});
