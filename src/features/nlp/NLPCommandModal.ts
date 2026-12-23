/**
 * @file NLPCommandModal.ts
 * @brief The FCR Command modal — a universal orchestrator for Full Calendar Remastered.
 *
 * @description
 * This modal is the single point of orchestration for the entire plugin. Users
 * can create events, navigate views, open settings, sync data, and manage
 * caches — all via natural language. As the user types, the NLP engine processes
 * the input in real-time and displays a structured preview of the parsed result
 * so the user sees exactly what will happen before confirming.
 *
 * @license See LICENSE.md
 */

import { App, Modal } from 'obsidian';
import { processNaturalLanguage } from './engine';
import { dispatchNLPAction, hasExplicitTime, getWritableCalendarNames } from './dispatcher';
import { resolveSmartCalendar } from './smartCalendar';
import { loadNLPPayload } from './loader';
import type { NLPActionObject, NLPPayload } from './types';
import { t } from '../i18n/i18n';
import { isPlainEscapeEvent } from '../keyboard/guard';
import { PluginState } from '../../core/PluginState';
import { normalizeNLPEventTitleWithCategories } from './titleCategorization';

const DEBOUNCE_MS = 120;

const INTENT_LABEL_KEYS: Record<string, string> = {
  CREATE_EVENT: 'nlp.intents.CREATE_EVENT',
  NEW_EVENT: 'nlp.intents.NEW_EVENT',
  NAVIGATE_DAY: 'nlp.intents.NAVIGATE_DAY',
  NAVIGATE_WEEK: 'nlp.intents.NAVIGATE_WEEK',
  NAVIGATE_MONTH: 'nlp.intents.NAVIGATE_MONTH',
  OPEN_CALENDAR: 'nlp.intents.OPEN_CALENDAR',
  OPEN_SIDEBAR: 'nlp.intents.OPEN_SIDEBAR',
  OPEN_SETTINGS: 'nlp.intents.OPEN_SETTINGS',
  OPEN_CHRONO: 'nlp.intents.OPEN_CHRONO',
  SHOW_CHANGELOG: 'nlp.intents.SHOW_CHANGELOG',
  SHOW_MILESTONES: 'nlp.intents.SHOW_MILESTONES',
  RESET_CACHE: 'nlp.intents.RESET_CACHE',
  REVALIDATE_REMOTE: 'nlp.intents.REVALIDATE_REMOTE',
  SYNC_ACTIVITYWATCH: 'nlp.intents.SYNC_ACTIVITYWATCH',
  GOTO_DATE: 'nlp.intents.GOTO_DATE'
};

const INTENT_DESC_KEYS: Record<string, string> = {
  OPEN_SETTINGS: 'nlp.descriptions.OPEN_SETTINGS',
  OPEN_CHRONO: 'nlp.descriptions.OPEN_CHRONO',
  SHOW_CHANGELOG: 'nlp.descriptions.SHOW_CHANGELOG',
  SHOW_MILESTONES: 'nlp.descriptions.SHOW_MILESTONES',
  RESET_CACHE: 'nlp.descriptions.RESET_CACHE',
  REVALIDATE_REMOTE: 'nlp.descriptions.REVALIDATE_REMOTE',
  SYNC_ACTIVITYWATCH: 'nlp.descriptions.SYNC_ACTIVITYWATCH'
};

function getIntentLabel(intent: string): string {
  const key = INTENT_LABEL_KEYS[intent];
  return key ? t(key) : intent;
}

function getIntentDescription(intent: string): string | null {
  const key = INTENT_DESC_KEYS[intent];
  return key ? t(key) : null;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function formatDate(iso: string): string {
  try {
    const [year, month, day] = iso.split('-').map(Number);
    const date = new Date(year, month - 1, day);
    return date.toLocaleDateString(undefined, {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });
  } catch {
    return iso;
  }
}

function formatTime(hours: number, minutes: number): string {
  const h = hours % 12 || 12;
  const m = pad(minutes);
  const meridiem = hours >= 12 ? 'PM' : 'AM';
  return `${h}:${m} ${meridiem}`;
}

export class NLPCommandModal extends Modal {
  #pluginId: string;
  #payload: NLPPayload | null = null;
  #debounceTimer: number | null = null;
  #previewContainer!: HTMLElement;
  #inputEl!: HTMLInputElement;
  #submitBtn!: HTMLButtonElement;
  #lastAction: NLPActionObject | null = null;

  constructor(app: App, pluginId: string) {
    super(app);
    this.#pluginId = pluginId;
  }

  onOpen(): void {
    const { contentEl, titleEl } = this;

    contentEl.setAttribute('tabindex', '-1');
    titleEl.setText(t('nlp.modalTitle'));
    contentEl.addClass('ofc-nlp-modal');

    // Load the NLP payload once on open
    void (async () => {
      this.#payload = await loadNLPPayload(this.app, this.#pluginId);
    })();

    // Input container
    const inputContainer = contentEl.createDiv({ cls: 'ofc-nlp-input-container' });
    this.#inputEl = inputContainer.createEl('input', {
      attr: { type: 'text', placeholder: t('nlp.placeholder') },
      cls: 'ofc-nlp-input'
    });
    this.#inputEl.focus();

    // Live preview area
    this.#previewContainer = contentEl.createDiv({ cls: 'ofc-nlp-preview' });
    this.#renderEmptyPreview();

    // Button bar
    const buttonBar = contentEl.createDiv({ cls: 'ofc-nlp-buttons' });

    const cancelBtn = buttonBar.createEl('button', {
      text: t('nlp.cancel'),
      cls: 'ofc-nlp-btn-cancel'
    });
    cancelBtn.addEventListener('click', () => this.close());

    this.#submitBtn = buttonBar.createEl('button', {
      text: t('nlp.submit'),
      cls: 'mod-cta ofc-nlp-btn-submit'
    });
    this.#submitBtn.disabled = true;
    this.#submitBtn.addEventListener('click', () => this.#handleSubmit());

    // Wire up live preview on input
    this.#inputEl.addEventListener('input', () => this.#schedulePreview());
    this.#inputEl.addEventListener('keydown', (e: KeyboardEvent) => {
      if (isPlainEscapeEvent(e)) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        this.#inputEl.blur();
        this.contentEl.focus();
        return;
      }
      if (e.key === 'Enter' && !this.#submitBtn.disabled) {
        e.preventDefault();
        this.#handleSubmit();
      }
    });
  }

  onClose(): void {
    if (this.#debounceTimer) {
      window.clearTimeout(this.#debounceTimer);
    }
    this.contentEl.empty();
  }

  #schedulePreview(): void {
    if (this.#debounceTimer) {
      window.clearTimeout(this.#debounceTimer);
    }
    this.#debounceTimer = window.setTimeout(() => this.#updatePreview(), DEBOUNCE_MS);
  }

  #updatePreview(): void {
    const rawInput = this.#inputEl.value.trim();

    if (!rawInput || !this.#payload) {
      this.#lastAction = null;
      this.#submitBtn.disabled = true;
      this.#renderEmptyPreview();
      return;
    }

    let action = processNaturalLanguage(rawInput, this.#payload);

    // Apply smart calendar resolution for the live preview
    if (action.intent === 'CREATE_EVENT') {
      action = resolveSmartCalendar(action, getWritableCalendarNames());
      const settings = PluginState.getSettings();
      action = {
        ...action,
        title: normalizeNLPEventTitleWithCategories(action.title, {
          enableAdvancedCategorization: settings.enableAdvancedCategorization,
          categoryNames: settings.categorySettings.map(category => category.name),
          payload: this.#payload
        })
      };
    }

    this.#lastAction = action;
    this.#submitBtn.disabled = false;
    this.#renderPreview(action);
  }

  #renderEmptyPreview(): void {
    this.#previewContainer.empty();
    this.#previewContainer.createDiv({
      cls: 'ofc-nlp-preview-empty',
      text: t('nlp.previewHint')
    });
  }

  #renderPreview(action: NLPActionObject): void {
    this.#previewContainer.empty();

    const card = this.#previewContainer.createDiv({ cls: 'ofc-nlp-preview-card' });

    // Intent badge
    const intentLabel = getIntentLabel(action.intent);
    card.createDiv({ cls: 'ofc-nlp-preview-intent', text: intentLabel });

    // Description for non-event intents
    const description = getIntentDescription(action.intent);
    if (description) {
      card.createDiv({ cls: 'ofc-nlp-preview-description', text: description });
    }

    if (action.intent === 'CREATE_EVENT') {
      this.#renderEventPreview(card, action);
    } else if (action.intent === 'GOTO_DATE') {
      // Show the computed target date
      const dateRow = card.createDiv({ cls: 'ofc-nlp-preview-row' });
      dateRow.createSpan({ cls: 'ofc-nlp-preview-label', text: t('nlp.preview.target') });
      dateRow.createSpan({ cls: 'ofc-nlp-preview-value', text: formatDate(action.date) });
    }

    // Matched rules indicator (compact)
    if (action.matchedRules.length > 0) {
      const rulesRow = card.createDiv({ cls: 'ofc-nlp-preview-rules' });
      rulesRow.createSpan({
        text: t('nlp.preview.patternsMatched', { count: action.matchedRules.length })
      });
    }
  }

  #renderEventPreview(card: HTMLElement, action: NLPActionObject): void {
    // Title
    if (action.title) {
      const titleRow = card.createDiv({ cls: 'ofc-nlp-preview-row' });
      titleRow.createSpan({ cls: 'ofc-nlp-preview-label', text: t('nlp.preview.title') });
      titleRow.createSpan({
        cls: 'ofc-nlp-preview-value ofc-nlp-preview-title',
        text: action.title
      });
    }

    // Date
    const dateRow = card.createDiv({ cls: 'ofc-nlp-preview-row' });
    dateRow.createSpan({ cls: 'ofc-nlp-preview-label', text: t('nlp.preview.date') });
    dateRow.createSpan({ cls: 'ofc-nlp-preview-value', text: formatDate(action.date) });

    // Time (only if explicit)
    if (hasExplicitTime(action)) {
      const timeRow = card.createDiv({ cls: 'ofc-nlp-preview-row' });
      timeRow.createSpan({ cls: 'ofc-nlp-preview-label', text: t('nlp.preview.time') });
      const endHour = action.endHours !== null ? action.endHours : (action.hours + 1) % 24;
      const endMinute = action.endMinutes !== null ? action.endMinutes : action.minutes;
      timeRow.createSpan({
        cls: 'ofc-nlp-preview-value',
        text: `${formatTime(action.hours, action.minutes)} → ${formatTime(endHour, endMinute)}`
      });
    } else {
      const timeRow = card.createDiv({ cls: 'ofc-nlp-preview-row' });
      timeRow.createSpan({ cls: 'ofc-nlp-preview-label', text: t('nlp.preview.time') });
      timeRow.createSpan({
        cls: 'ofc-nlp-preview-value ofc-nlp-preview-allday',
        text: t('nlp.preview.allDay')
      });
    }

    // Target calendar
    if (action.targetCalendar) {
      const calRow = card.createDiv({ cls: 'ofc-nlp-preview-row' });
      calRow.createSpan({ cls: 'ofc-nlp-preview-label', text: t('nlp.preview.calendar') });
      calRow.createSpan({ cls: 'ofc-nlp-preview-value', text: action.targetCalendar });
    }

    // Recurrence
    if (action.recurrence) {
      const recurRow = card.createDiv({ cls: 'ofc-nlp-preview-row' });
      recurRow.createSpan({ cls: 'ofc-nlp-preview-label', text: t('nlp.preview.recurrence') });
      let recurText = action.recurrence.freq.toLowerCase();
      if (action.recurrence.interval > 1) {
        recurText = `${t('nlp.preview.every')} ${action.recurrence.interval} ${recurText}`;
      }
      if (action.recurrence.byDay) {
        recurText += ` (${action.recurrence.byDay.join(', ')})`;
      }
      recurRow.createSpan({ cls: 'ofc-nlp-preview-value', text: recurText });
    }
  }

  #handleSubmit(): void {
    if (!this.#lastAction) {
      return;
    }
    const action = this.#lastAction;
    this.close();
    void dispatchNLPAction(action);
  }
}
