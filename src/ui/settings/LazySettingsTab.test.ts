/**
 * @jest-environment jsdom
 */

const mockRenderSettings = jest.fn();
const mockActualTabConstructor = jest.fn();

jest.mock('./SettingsTab', () => ({
  FullCalendarSettingTab: class MockFullCalendarSettingTab {
    containerEl!: HTMLElement;
    constructor(...args: unknown[]) {
      mockActualTabConstructor(...args);
    }
    renderSettings(): void {
      mockRenderSettings(this.containerEl);
    }
    hide(): void {}
    showChangelog(): void {}
    showMilestones(): void {}
    openCategory(): void {}
  }
}));

jest.mock('obsidian', () => ({
  PluginSettingTab: class MockPluginSettingTab {
    app: unknown;
    plugin: unknown;
    containerEl: HTMLElement = document.createElement('div');
    constructor(app: unknown, plugin: unknown) {
      this.app = app;
      this.plugin = plugin;
    }
  }
}));

import type { App, Setting, SettingDefinitionRender, SettingGroup } from 'obsidian';
import type FullCalendarPlugin from '../../main';
import type { ProviderRegistry } from '../../providers/ProviderRegistry';
import { LazySettingsTab } from './LazySettingsTab';

describe('LazySettingsTab', () => {
  beforeEach(() => {
    mockRenderSettings.mockClear();
    mockActualTabConstructor.mockClear();
  });

  it('does not define a deprecated own display() method', () => {
    expect(Object.prototype.hasOwnProperty.call(LazySettingsTab.prototype, 'display')).toBe(false);
  });

  it('returns a non-empty non-searchable declarative render item without eagerly loading SettingsTab', () => {
    const app = {} as App;
    const plugin = { manifest: { name: 'Full Calendar Remastered' } } as FullCalendarPlugin;
    const registry = {} as ProviderRegistry;
    const tab = new LazySettingsTab(app, plugin, registry);

    const definitions = tab.getSettingDefinitions();
    expect(definitions).toHaveLength(1);

    const rootItem = definitions[0] as SettingDefinitionRender;
    expect(rootItem.id).toBe('full-calendar-settings-root');
    expect(rootItem.name).toBe('Full Calendar Remastered');
    expect(rootItem.searchable).toBe(false);
    expect(typeof rootItem.render).toBe('function');
    expect(mockActualTabConstructor).not.toHaveBeenCalled();
  });

  it('hides the placeholder row and lazy-loads FullCalendarSettingTab when render runs', async () => {
    const app = {} as App;
    const plugin = { manifest: { name: 'Full Calendar Remastered' } } as FullCalendarPlugin;
    const registry = {} as ProviderRegistry;
    const tab = new LazySettingsTab(app, plugin, registry);

    const [rootItem] = tab.getSettingDefinitions() as SettingDefinitionRender[];
    const settingEl = document.createElement('div');
    const hideSpy = jest.spyOn(settingEl, 'hide');
    const mockSetting = { settingEl } as unknown as Setting;
    const mockGroup = {} as SettingGroup;

    rootItem.render(mockSetting, mockGroup);
    expect(hideSpy).toHaveBeenCalledTimes(1);

    await new Promise(resolve => setTimeout(resolve, 0));
    expect(mockActualTabConstructor).toHaveBeenCalledTimes(1);
    expect(mockRenderSettings).toHaveBeenCalledWith(tab.containerEl);
  });
});
