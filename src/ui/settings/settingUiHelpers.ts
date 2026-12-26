/**
 * @file settingUiHelpers.ts
 * @brief Shared UI primitives for settings cards, smart foldable sub-settings drawers,
 * live status badges, search keyword indexing, and interactive weekday pill strips.
 * @license See LICENSE.md
 */

import { DropdownComponent, setIcon, Setting } from 'obsidian';
import { t } from '../../features/i18n/i18n';
import { showNotice } from '../../utils/showNotice';
import { parseDurationToMinutes } from '../calendar/calendarSlotConfig';

export type StatusTone = 'success' | 'warning' | 'muted';

export interface SettingsCardElements {
  sectionEl: HTMLElement;
  cardEl: HTMLElement;
  itemsEl: HTMLElement;
}

export interface FoldableSettingOptions {
  id: string;
  expandedState: Map<string, boolean>;
  name: string;
  desc: string | DocumentFragment;
  isEnabled: () => boolean;
  getSummary: () => string;
  onToggle: (enabled: boolean) => Promise<void>;
  searchKeywords?: string[];
  renderChildren: (drawerItemsEl: HTMLElement, refreshSummary: () => void) => void;
}

export interface WeekdayPillsOptions {
  firstDay: number;
  selectedDays: Set<number>;
  minSelected?: number;
  onChange: (nextSelectedSorted: number[]) => Promise<void> | void;
}

export const WEEKDAY_FULL_KEYS = [
  'settings.weekdays.sunday',
  'settings.weekdays.monday',
  'settings.weekdays.tuesday',
  'settings.weekdays.wednesday',
  'settings.weekdays.thursday',
  'settings.weekdays.friday',
  'settings.weekdays.saturday'
] as const;

export const WEEKDAY_SHORT_KEYS = [
  'settings.weekdaysShort.sun',
  'settings.weekdaysShort.mon',
  'settings.weekdaysShort.tue',
  'settings.weekdaysShort.wed',
  'settings.weekdaysShort.thu',
  'settings.weekdaysShort.fri',
  'settings.weekdaysShort.sat'
] as const;

/**
 * Creates a native-styled grouped settings card with an optional heading and description.
 */
export function createSettingsCard(
  containerEl: HTMLElement,
  options?: { heading?: string; desc?: DocumentFragment | string; cls?: string }
): SettingsCardElements {
  const sectionEl = containerEl.createDiv({ cls: 'ofc-settings-card-section' });

  if (options?.heading) {
    const headerEl = sectionEl.createDiv({ cls: 'ofc-settings-card-header' });
    const headingSetting = new Setting(headerEl).setName(options.heading).setHeading();
    headingSetting.settingEl.dataset.cardHeading = 'true';
    if (options.desc) {
      headingSetting.setDesc(options.desc);
    }
  }

  const cardEl = sectionEl.createDiv({ cls: 'ofc-settings-card' });
  if (options?.cls) {
    options.cls
      .split(/\s+/)
      .filter(Boolean)
      .forEach(cls => cardEl.classList.add(cls));
  }

  const itemsEl = cardEl.createDiv({ cls: 'ofc-settings-card-items' });
  return { sectionEl, cardEl, itemsEl };
}

/**
 * Appends a live status badge below a setting description.
 */
export function appendStatusBadge(
  setting: Setting,
  text: string,
  tone: StatusTone = 'muted'
): HTMLElement {
  const parent = setting.descEl || setting.settingEl;
  const badgeEl = parent.createDiv({ cls: `ofc-setting-status-badge is-${tone}` });
  badgeEl.textContent = text;
  return badgeEl;
}

/**
 * Updates an existing status badge's text and visual tone in place.
 */
export function updateStatusBadge(badgeEl: HTMLElement, text: string, tone: StatusTone): void {
  badgeEl.textContent = text;
  badgeEl.classList.remove('is-success', 'is-warning', 'is-muted');
  badgeEl.classList.add(`is-${tone}`);
}

/**
 * Attaches hidden search keywords to a setting row so settings search can index modal/sub-options.
 */
export function attachSearchKeywords(setting: Setting, keywords: string[]): void {
  const normalized = keywords
    .map(k => k.trim())
    .filter(Boolean)
    .join(' ');
  if (normalized) {
    setting.settingEl.dataset.searchKeywords = normalized;
  }
}

/**
 * Renders a master-toggle setting with a live summary pill, chevron, and foldable sub-settings drawer.
 * Starts folded when already enabled; auto-expands when toggled OFF -> ON.
 */
export function createFoldableSetting(
  itemsEl: HTMLElement,
  options: FoldableSettingOptions
): Setting {
  const foldGroupEl = itemsEl.createDiv({ cls: 'ofc-foldable-group' });
  foldGroupEl.dataset.foldableId = options.id;

  const parentSetting = new Setting(foldGroupEl).setName(options.name).setDesc(options.desc);

  if (options.searchKeywords && options.searchKeywords.length > 0) {
    attachSearchKeywords(parentSetting, options.searchKeywords);
  }

  const pillParent = parentSetting.nameEl || parentSetting.descEl || parentSetting.settingEl;
  const summaryPillEl = pillParent.createSpan({ cls: 'ofc-setting-status-pill' });

  const chevronBtn = parentSetting.controlEl.createEl('button', {
    cls: 'clickable-icon extra-setting-button ofc-fold-chevron',
    attr: { type: 'button' }
  });
  if (typeof setIcon === 'function') {
    setIcon(chevronBtn, 'chevron-right');
  } else {
    chevronBtn.textContent = '▸';
  }

  parentSetting.addToggle(toggle => {
    toggle.setValue(options.isEnabled());
    toggle.onChange(async val => {
      options.expandedState.set(options.id, val);
      await options.onToggle(val);
      syncDrawerDom();
    });
  });

  const drawerEl = foldGroupEl.createDiv({ cls: 'ofc-foldable-drawer' });
  const drawerItemsEl = drawerEl.createDiv({ cls: 'ofc-foldable-drawer-items' });

  const refreshSummary = (): void => {
    const enabled = options.isEnabled();
    summaryPillEl.textContent = options.getSummary();
    summaryPillEl.classList.toggle('is-active', enabled);
    summaryPillEl.classList.toggle('is-muted', !enabled);
  };

  const syncVisibilityState = (): void => {
    const enabled = options.isEnabled();
    const isExpanded = enabled && Boolean(options.expandedState.get(options.id));

    chevronBtn.classList.toggle('is-hidden', !enabled);
    chevronBtn.classList.toggle('is-open', isExpanded);
    chevronBtn.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
    chevronBtn.setAttribute(
      'aria-label',
      isExpanded ? t('settings.common.collapseSubsettings') : t('settings.common.expandSubsettings')
    );

    drawerEl.classList.toggle('is-collapsed', !isExpanded);
    refreshSummary();
  };

  const syncDrawerDom = (): void => {
    drawerItemsEl.empty();
    if (options.isEnabled()) {
      options.renderChildren(drawerItemsEl, refreshSummary);
    }
    syncVisibilityState();
  };

  const toggleFold = (): void => {
    if (!options.isEnabled()) {
      return;
    }
    const next = !(options.expandedState.get(options.id) === true);
    options.expandedState.set(options.id, next);
    syncVisibilityState();
  };

  chevronBtn.addEventListener('click', toggleFold);
  summaryPillEl.addEventListener('click', toggleFold);

  syncDrawerDom();
  return parentSetting;
}

/**
 * Renders 7 interactive weekday pill buttons ordered from `firstDay` (0=Sun..6=Sat).
 */
export function renderWeekdayPills(
  controlEl: HTMLElement,
  options: WeekdayPillsOptions
): { refresh: (nextSelected: Set<number>) => void } {
  const minSelected = options.minSelected ?? 1;
  let currentSelected = new Set<number>(options.selectedDays);

  const stripEl = controlEl.createDiv({
    cls: 'ofc-weekday-pills',
    attr: { role: 'group' }
  });

  const startDay = ((options.firstDay % 7) + 7) % 7;
  const buttonMap = new Map<number, HTMLButtonElement>();

  const updateButtonStates = (): void => {
    buttonMap.forEach((btn, day) => {
      const isSelected = currentSelected.has(day);
      btn.classList.toggle('is-selected', isSelected);
      btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
    });
  };

  for (let offset = 0; offset < 7; offset++) {
    const day = (startDay + offset) % 7;
    const fullName = t(WEEKDAY_FULL_KEYS[day]);
    const shortName = t(WEEKDAY_SHORT_KEYS[day]);

    const btn = stripEl.createEl('button', {
      cls: 'ofc-weekday-pill',
      text: shortName,
      attr: {
        type: 'button',
        title: fullName,
        'aria-label': fullName,
        'data-day': String(day)
      }
    });

    btn.addEventListener('click', () => {
      const next = new Set<number>(currentSelected);
      if (next.has(day)) {
        if (next.size <= minSelected) {
          showNotice(t('settings.appearance.dayVisibility.minOneDayNotice'));
          return;
        }
        next.delete(day);
      } else {
        next.add(day);
      }
      currentSelected = next;
      updateButtonStates();
      void options.onChange(Array.from(next).sort((a, b) => a - b));
    });

    buttonMap.set(day, btn);
  }

  updateButtonStates();

  return {
    refresh: (nextSelected: Set<number>) => {
      currentSelected = new Set<number>(nextSelected);
      updateButtonStates();
    }
  };
}

const CALENDAR_TYPE_LABEL_KEYS: Record<string, string> = {
  local: 'modals.workspace.calendarTypes.local',
  dailynote: 'modals.workspace.calendarTypes.dailyNotes',
  ical: 'modals.workspace.calendarTypes.ics',
  caldav: 'modals.workspace.calendarTypes.caldav',
  google: 'modals.workspace.calendarTypes.google',
  outlook: 'modals.workspace.calendarTypes.outlook'
};

export function formatCalendarSourceLabel(source: {
  id: string;
  name?: string;
  type: string;
}): string {
  if (source.type === 'journals') {
    return source.name ?? '';
  }
  const key = CALENDAR_TYPE_LABEL_KEYS[source.type];
  if (key) {
    return `${t(key)} ${source.name ?? ''}`;
  }
  return `${source.type}: ${source.name || source.id}`;
}

/**
 * Formats a duration string (e.g. `"00:15:00"`, `"01:00:00"`, `"02:00:00"`) into a localized label.
 */
export function formatSlotDurationLabel(duration: string): string {
  const mins = parseDurationToMinutes(duration);
  if (mins === 120) {
    return t('settings.appearance.viewTimeRange.durationLabels.hours2');
  }
  if (mins === 60) {
    return t('settings.appearance.viewTimeRange.durationLabels.hour1');
  }
  if (mins !== null) {
    return t('settings.appearance.viewTimeRange.durationLabels.minutes', { count: mins });
  }
  return duration;
}

/**
 * Rebuilds a dependent slot dropdown (`slotLabelInterval` or `snapDuration`) with base options
 * plus compatible duration presets, safely tolerating minimal mock `DropdownComponent`s.
 */
export function populateSlotDependentDropdown(
  dropdown: DropdownComponent | null,
  options: {
    compatibleDurations: string[];
    baseOptions: [string, string][];
    selectedValue: string;
    fallbackValue: string;
  }
): string {
  if (!dropdown) {
    return options.fallbackValue;
  }
  dropdown.selectEl?.replaceChildren();
  for (const [value, label] of options.baseOptions) {
    dropdown.addOption(value, label);
  }
  for (const value of options.compatibleDurations) {
    dropdown.addOption(value, formatSlotDurationLabel(value));
  }
  const isBaseValue = options.baseOptions.some(([val]) => val === options.selectedValue);
  const nextValue =
    isBaseValue || options.compatibleDurations.includes(options.selectedValue)
      ? options.selectedValue
      : options.fallbackValue;
  dropdown.setValue(nextValue);
  return nextValue;
}
