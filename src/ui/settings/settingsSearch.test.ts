/**
 * @jest-environment jsdom
 */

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
  proto.createDiv = function (
    this: HTMLElement,
    options?: string | { cls?: string; text?: string }
  ) {
    return (this as unknown as { createEl: (tag: string, opts?: unknown) => HTMLElement }).createEl(
      'div',
      options
    );
  };
}
if (!proto.createSpan) {
  proto.createSpan = function (
    this: HTMLElement,
    options?: string | { cls?: string; text?: string }
  ) {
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
      const toggle = {
        setValue: () => toggle,
        onChange: () => toggle
      };
      cb(toggle);
      return this;
    }

    addText(cb: (t: unknown) => unknown) {
      const inputEl = document.createElement('input');
      this.controlEl.appendChild(inputEl);
      const text = {
        inputEl,
        setValue: () => text,
        setPlaceholder: () => text,
        onChange: () => text
      };
      cb(text);
      return this;
    }

    addTextArea(cb: (t: unknown) => unknown) {
      const inputEl = document.createElement('textarea');
      inputEl.addClass = (cls: string) => inputEl.classList.add(cls);
      this.controlEl.appendChild(inputEl);
      const text = {
        inputEl,
        setValue: () => text,
        setPlaceholder: () => text,
        onChange: () => text
      };
      cb(text);
      return this;
    }

    addDropdown(cb: (d: unknown) => unknown) {
      const select = document.createElement('select');
      this.controlEl.appendChild(select);
      const dropdown = {
        addOption: () => dropdown,
        addOptions: () => dropdown,
        setValue: () => dropdown,
        getValue: () => '',
        onChange: () => dropdown
      };
      cb(dropdown);
      return this;
    }

    addButton(cb: (b: unknown) => unknown) {
      const btn = document.createElement('button');
      this.controlEl.appendChild(btn);
      const button = {
        buttonEl: btn,
        setButtonText: (t: string) => {
          btn.textContent = t;
          return button;
        },
        setIcon: () => button,
        setClass: () => button,
        setCta: () => button,
        setDisabled: () => button,
        setTooltip: () => button,
        onClick: (fn: (e: MouseEvent) => unknown) => {
          btn.onclick = e => fn(e);
          return button;
        }
      };
      cb(button);
      return this;
    }

    addExtraButton(cb: (b: unknown) => unknown) {
      const btn = document.createElement('button');
      this.controlEl.appendChild(btn);
      const button = {
        setTooltip: () => button,
        setIcon: () => button,
        onClick: (fn: (e: MouseEvent) => unknown) => {
          btn.onclick = e => fn(e);
          return button;
        }
      };
      cb(button);
      return this;
    }
  }

  return {
    App: class {},
    Modal: class {},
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

import { deepClone } from '../../core/SettingsPersistence';
import {
  DEFAULT_SETTINGS,
  createDefaultWorkspace,
  type FullCalendarSettings
} from '../../types/settings';
import { PluginState } from '../../core/PluginState';
import { FullCalendarSettingTab } from './SettingsTab';
import {
  boundedDamerauLevenshtein,
  extractCleanSettingDescription,
  extractCleanSettingTitle,
  scoreSettingCandidate
} from './settingsSearch';
import type FullCalendarPlugin from '../../main';
import type { ProviderRegistry } from '../../providers/ProviderRegistry';
import type EventCache from '../../core/EventCache';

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
    manifest: { id: 'full-calendar-remastered', version: '0.14.0' },
    app: {
      workspace: { updateOptions: jest.fn(), on: jest.fn(), off: jest.fn() },
      vault: {
        getAllLoadedFiles: jest.fn().mockReturnValue([]),
        getMarkdownFiles: jest.fn().mockReturnValue([]),
        getAbstractFileByPath: jest.fn().mockReturnValue(null)
      },
      metadataCache: { getFileCache: jest.fn().mockReturnValue(null) }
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

describe('settingsSearch fuzzy priority scorer', () => {
  it('handles Damerau-Levenshtein adjacent transpositions and typo edits', () => {
    expect(boundedDamerauLevenshtein('waether', 'weather', 2)).toBe(1);
    expect(boundedDamerauLevenshtein('remidner', 'reminder', 2)).toBe(1);
    expect(boundedDamerauLevenshtein('catgeory', 'category', 2)).toBe(1);
    expect(boundedDamerauLevenshtein('xyzabc', 'weather', 2)).toBeGreaterThan(2);
  });

  it('ranks title matches significantly higher than description mentions and supports fuzzy typos & abbreviations', () => {
    const titleMatch = scoreSettingCandidate('waether', {
      title: 'Weather forecast',
      description: 'Display weather icons on calendar days.',
      keywords: 'temperature celsius fahrenheit',
      categoryLabel: 'Appearance',
      sectionHeading: ''
    });

    const descOnlyMatch = scoreSettingCandidate('weather', {
      title: 'Sidebar modules',
      description: 'Configure mini month and weather modules in the sidebar.',
      keywords: '',
      categoryLabel: 'Appearance',
      sectionHeading: ''
    });

    const abbrevMatch = scoreSettingCandidate('wknd', {
      title: 'Show weekends',
      description: 'Toggle Saturday and Sunday columns.',
      keywords: '',
      categoryLabel: 'Appearance',
      sectionHeading: ''
    });

    const initialsMatch = scoreSettingCandidate('eln', {
      title: 'Event linked notes',
      description: 'Create vault notes linked to calendar events.',
      keywords: '',
      categoryLabel: 'Organization',
      sectionHeading: ''
    });

    const unrelated = scoreSettingCandidate('weather', {
      title: 'Add new workspace',
      description: 'Create a new calendar workspace.',
      keywords: '',
      categoryLabel: 'Organization',
      sectionHeading: 'Workspaces'
    });

    expect(titleMatch.matched).toBe(true);
    expect(descOnlyMatch.matched).toBe(true);
    expect(titleMatch.score).toBeGreaterThan(descOnlyMatch.score);
    expect(abbrevMatch.matched).toBe(true);
    expect(initialsMatch.matched).toBe(true);
    expect(unrelated.matched).toBe(false);
  });

  it('strips status pills from titles and Learn more doc links from descriptions', () => {
    const titleEl = document.createElement('div');
    titleEl.append('Weather forecast');
    const pill = document.createElement('span');
    pill.className = 'ofc-setting-status-pill';
    pill.textContent = 'Off';
    titleEl.appendChild(pill);

    expect(extractCleanSettingTitle(titleEl)).toBe('Weather forecast');

    const descEl = document.createElement('div');
    descEl.append('Configure linked notes. Learn more: ');
    const link = document.createElement('a');
    link.className = 'ofc-doc-link';
    link.textContent = 'Troubleshooting';
    descEl.appendChild(link);

    expect(extractCleanSettingDescription(descEl, 'Learn more: ')).toBe('Configure linked notes.');
  });
});

describe('SettingsTab layout & priority fuzzy search UI', () => {
  beforeEach(() => {
    PluginState.clear();
  });

  it('removes the top filler header sentence and orders Organization as Event linked notes -> Workspaces -> Advanced categorization', async () => {
    const holidaysWs = createDefaultWorkspace('Holidays');
    const plugin = createMockPlugin({
      workspaces: [holidaysWs],
      calendarSources: [
        { id: 'local_1', type: 'local', name: 'Personal', color: '#123456', directory: 'cal' }
      ]
    });
    const tab = new FullCalendarSettingTab(plugin.app, plugin, PluginState.getProviderRegistry());
    tab.containerEl = document.createElement('div');
    tab.openCategory('organization');
    await waitForSettingsRender(tab.containerEl);

    // 1. Redundant "Switch between focused setting groups..." header is completely gone
    expect(tab.containerEl.querySelector('.full-calendar-settings-header')).toBeNull();
    expect(tab.containerEl.textContent).not.toContain('Switch between focused setting groups');

    // 2. Organization card headings appear in exact 3-card order with zero trailing rogue sections
    const cardHeadings = Array.from(
      tab.containerEl.querySelectorAll('.ofc-settings-card-header .setting-item-name')
    ).map(el => el.textContent?.trim());

    expect(cardHeadings).toEqual([
      'Event linked notes',
      'Workspaces',
      'Advanced categorization and Timeline'
    ]);
  });

  it('renders flat priority-ranked search results with zero unrelated items, headings, or changelog noise, and exits on tab/pill click or Escape', async () => {
    const holidaysWs = createDefaultWorkspace('Holidays');
    const plugin = createMockPlugin({
      workspaces: [holidaysWs],
      breakTimer: { enabled: true, intervalMins: 60, idleThresholdMins: 15, breakDurationSecs: 30 },
      calendarSources: [
        { id: 'local_1', type: 'local', name: 'Personal', color: '#123456', directory: 'cal' }
      ]
    });
    const tab = new FullCalendarSettingTab(plugin.app, plugin, PluginState.getProviderRegistry());
    tab.containerEl = document.createElement('div');
    tab.openCategory('organization');
    await waitForSettingsRender(tab.containerEl);

    const searchInput = tab.containerEl.querySelector(
      '.full-calendar-settings-search-input'
    ) as HTMLInputElement;

    // 1. Fuzzy typo query "waether" finds "Weather forecast" with zero category intros, card headers, or unrelated workspaces
    searchInput.value = 'waether';
    searchInput.dispatchEvent(new Event('input'));
    await new Promise(resolve => setTimeout(resolve, 140));

    const contentEl = tab.containerEl.querySelector(
      '.full-calendar-settings-content'
    ) as HTMLElement;
    expect(contentEl.querySelectorAll('.full-calendar-settings-category-intro')).toHaveLength(0);
    expect(contentEl.querySelectorAll('.ofc-settings-card-header')).toHaveLength(0);
    expect(contentEl.querySelector('.full-calendar-whats-new-container')).toBeNull();
    expect(contentEl.textContent).toContain('Weather forecast');
    expect(contentEl.textContent).not.toContain('Holidays');

    // 2. Searching "idle" unfolds Break timer drawer and prunes non-matching sibling sub-settings ("Work interval")
    searchInput.value = 'idle';
    searchInput.dispatchEvent(new Event('input'));
    await new Promise(resolve => setTimeout(resolve, 140));

    expect(contentEl.textContent).toContain('Idle reset threshold');
    expect(contentEl.textContent).not.toContain('Work interval');

    // 3. Clicking the category breadcrumb pill exits search and navigates directly to that category
    const categoryPill = contentEl.querySelector('.ofc-search-category-pill') as HTMLButtonElement;
    expect(categoryPill).not.toBeNull();
    categoryPill.click();
    await waitForSettingsRender(tab.containerEl);

    const activeTab = tab.containerEl.querySelector('.full-calendar-settings-tab.is-active');
    expect(activeTab?.textContent).toBe('General');

    // 4. Pressing Escape inside active search input clears query and restores normal category view
    const refreshedSearchInput = tab.containerEl.querySelector(
      '.full-calendar-settings-search-input'
    ) as HTMLInputElement;
    refreshedSearchInput.value = 'linked notes';
    refreshedSearchInput.dispatchEvent(new Event('input'));
    await new Promise(resolve => setTimeout(resolve, 140));
    expect(tab.containerEl.querySelector('.ofc-settings-search-results-card')).not.toBeNull();

    refreshedSearchInput.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    );
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(tab.containerEl.querySelector('.ofc-settings-search-results-card')).toBeNull();
    expect(tab.containerEl.querySelector('.full-calendar-settings-category-intro')).not.toBeNull();
  });
});
