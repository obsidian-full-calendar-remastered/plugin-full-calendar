/**
 * @file KeyboardShortcutsModal.ts
 * @brief Interactive cheat sheet and shortcut remapper modal for Full Calendar.
 *
 * @description
 * Reads exclusively from `KEY_ACTIONS` and `resolveBindings(KEY_ACTIONS, overrides)` so the
 * cheat sheet, remapper, dispatcher, and hint overlays always stay in sync.
 *
 * @license See LICENSE.md
 */

import { App, ButtonComponent, Modal, Platform, Scope, ToggleComponent } from 'obsidian';
import { t } from '../../i18n/i18n';
import { ConfirmModal } from '../../../ui/modals/ConfirmModal';
import { createDocsLinksFragment } from '../../../ui/settings/docsLinks';
import {
  KEY_ACTION_GROUP_LABEL_KEYS,
  KEY_ACTION_GROUP_ORDER,
  KEY_ACTIONS,
  KeyAction,
  getKeyActionById
} from '../actions';
import {
  chordFromEvent,
  findConflicts,
  formatBinding,
  KeyConflict,
  resolveBindings,
  serializeBinding,
  parseBinding
} from '../keymap';
import { getKeyboardSettings, updateKeyboardSettings } from '../keyboardSettings';

const SEQUENCE_CAPTURE_WINDOW_MS = 800;

interface PendingConflict {
  actionId: string;
  proposedBinding: string;
  conflicts: KeyConflict[];
}

interface SettingTabController {
  open?: () => void;
  openTabById?: (id: string) => void;
  activeTab?: {
    searchComponent?: {
      setValue?: (value: string) => void;
      onChanged?: () => void;
    };
  };
}

export class KeyboardShortcutsModal extends Modal {
  private readonly isMac: boolean;
  private searchQuery = '';
  private listEl!: HTMLElement;
  private footerEl!: HTMLElement;

  private recordingActionId: string | null = null;
  private recordingChords: string[] = [];
  private recordingTimer: number | null = null;
  private recordingScope: Scope | null = null;
  private pendingConflict: PendingConflict | null = null;

  constructor(app: App) {
    super(app);
    this.isMac = Boolean(Platform.isMacOS);
  }

  public override onOpen(): void {
    const { contentEl, modalEl } = this;
    contentEl.empty();
    modalEl.addClass('ofc-kbd-modal');

    this.setTitle(t('keyboard.modal.title'));

    const searchInput = contentEl.createEl('input', {
      cls: 'ofc-kbd-modal-search',
      attr: {
        type: 'search',
        placeholder: t('keyboard.modal.searchPlaceholder'),
        'aria-label': t('keyboard.modal.searchPlaceholder')
      }
    });
    searchInput.addEventListener('input', () => {
      this.searchQuery = searchInput.value.trim().toLowerCase();
      this.renderList();
    });

    this.listEl = contentEl.createDiv({ cls: 'ofc-kbd-modal-list' });
    this.footerEl = contentEl.createDiv({ cls: 'ofc-kbd-modal-footer' });

    this.renderList();
    this.renderFooter();

    const tipEl = contentEl.createDiv({
      cls: 'ofc-kbd-modal-tip',
      text: t('keyboard.modal.altPeekTip')
    });
    tipEl.append(' ');
    tipEl.append(
      createDocsLinksFragment([
        {
          text: t('global.docs.keyboardShortcutsGuide'),
          path: 'user/features/keyboard-shortcuts/'
        }
      ])
    );
  }

  public override onClose(): void {
    this.stopRecording();
    this.pendingConflict = null;
    this.contentEl.empty();
  }

  private renderList(): void {
    this.listEl.empty();
    const settings = getKeyboardSettings();
    const resolved = resolveBindings(KEY_ACTIONS, settings.overrides);
    let renderedCount = 0;

    for (const group of KEY_ACTION_GROUP_ORDER) {
      const actions = KEY_ACTIONS.filter(a => a.group === group).filter(action =>
        this.matchesSearch(action, resolved[action.id] ?? [])
      );
      if (actions.length === 0) continue;

      const groupEl = this.listEl.createDiv({ cls: 'ofc-kbd-modal-group' });
      groupEl.createEl('h4', {
        cls: 'ofc-kbd-modal-group-title',
        text: t(KEY_ACTION_GROUP_LABEL_KEYS[group])
      });

      for (const action of actions) {
        renderedCount++;
        this.renderActionRow(groupEl, action, resolved[action.id] ?? [], settings.overrides);
      }
    }

    if (renderedCount === 0) {
      this.listEl.createDiv({
        cls: 'ofc-kbd-modal-empty',
        text: t('keyboard.modal.noMatches')
      });
    }
  }

  private matchesSearch(action: KeyAction, bindings: string[]): boolean {
    if (!this.searchQuery) return true;
    const label = t(action.labelKey).toLowerCase();
    if (label.includes(this.searchQuery) || action.id.toLowerCase().includes(this.searchQuery)) {
      return true;
    }
    return bindings.some(
      b =>
        b.toLowerCase().includes(this.searchQuery) ||
        formatBinding(b, this.isMac).toLowerCase().includes(this.searchQuery)
    );
  }

  private renderActionRow(
    container: HTMLElement,
    action: KeyAction,
    bindings: string[],
    overrides: Record<string, string[]>
  ): void {
    const row = container.createDiv({ cls: 'ofc-kbd-modal-row' });
    row.createDiv({
      cls: 'ofc-kbd-modal-label',
      text: t(action.labelKey)
    });

    const controls = row.createDiv({ cls: 'ofc-kbd-modal-controls' });
    const isRecording = this.recordingActionId === action.id;

    if (isRecording) {
      const preview =
        this.recordingChords.length > 0
          ? `${formatBinding(this.recordingChords.join(' '), this.isMac)}…`
          : t('keyboard.modal.pressKeys');
      controls.createSpan({ cls: 'ofc-kbd-recording', text: preview });
    } else if (bindings.length === 0) {
      controls.createSpan({ cls: 'ofc-kbd-unbound', text: t('keyboard.modal.unbound') });
    } else {
      for (const b of bindings) {
        controls.createEl('kbd', {
          cls: 'ofc-kbd-chip',
          text: formatBinding(b, this.isMac)
        });
      }
    }

    const editBtn = new ButtonComponent(controls);
    editBtn
      .setButtonText(isRecording ? t('global.cancel') : t('keyboard.modal.edit'))
      .onClick(() => {
        if (isRecording) {
          this.stopRecording();
          this.renderList();
        } else {
          this.startRecording(action.id);
        }
      });

    const isOverridden = Object.prototype.hasOwnProperty.call(overrides, action.id);
    if (isOverridden) {
      const resetBtn = new ButtonComponent(controls);
      resetBtn
        .setIcon('rotate-ccw')
        .setTooltip(t('keyboard.modal.resetOne'))
        .onClick(() => {
          void updateKeyboardSettings(kbd => {
            delete kbd.overrides[action.id];
          }).then(() => {
            this.pendingConflict = null;
            this.renderList();
          });
        });
    }

    if (isRecording) {
      container.createDiv({
        cls: 'ofc-kbd-modal-tip',
        text: t('keyboard.modal.replacesAllHint')
      });
    }

    if (this.pendingConflict && this.pendingConflict.actionId === action.id) {
      this.renderConflictBanner(container, this.pendingConflict);
    }
  }

  private renderConflictBanner(container: HTMLElement, conflict: PendingConflict): void {
    const otherIds = new Set<string>();
    for (const item of conflict.conflicts) {
      for (const id of item.actionIds) {
        if (id !== conflict.actionId) otherIds.add(id);
      }
    }
    const otherLabels = Array.from(otherIds)
      .map(id => {
        const act = getKeyActionById(id);
        return act ? t(act.labelKey) : id;
      })
      .join(', ');

    const banner = container.createDiv({ cls: 'ofc-kbd-conflict' });
    banner.createSpan({
      text: t('keyboard.modal.conflictWarning', {
        key: formatBinding(conflict.proposedBinding, this.isMac),
        action: otherLabels
      })
    });

    const actions = banner.createDiv({ cls: 'ofc-kbd-modal-controls' });
    new ButtonComponent(actions)
      .setButtonText(t('keyboard.modal.replace'))
      .setCta()
      .onClick(() => {
        void this.applyBinding(conflict.actionId, conflict.proposedBinding, Array.from(otherIds));
      });
    new ButtonComponent(actions).setButtonText(t('global.cancel')).onClick(() => {
      this.pendingConflict = null;
      this.renderList();
    });
  }

  private renderFooter(): void {
    this.footerEl.empty();

    const hintsWrap = this.footerEl.createDiv({ cls: 'ofc-kbd-modal-controls' });
    hintsWrap.createSpan({ text: t('keyboard.settings.showHints.label') });
    new ToggleComponent(hintsWrap).setValue(getKeyboardSettings().showHints).onChange(val => {
      void updateKeyboardSettings(kbd => {
        kbd.showHints = val;
      });
    });

    const buttonsWrap = this.footerEl.createDiv({ cls: 'ofc-kbd-modal-footer-actions' });

    new ButtonComponent(buttonsWrap)
      .setButtonText(t('keyboard.modal.openObsidianHotkeys'))
      .onClick(() => {
        this.openObsidianHotkeys();
      });

    new ButtonComponent(buttonsWrap)
      .setButtonText(t('keyboard.modal.resetAll'))
      .setDestructive()
      .onClick(() => {
        new ConfirmModal(this.app, {
          title: t('keyboard.modal.resetAllTitle'),
          body: t('keyboard.modal.resetAllBody'),
          confirmText: t('keyboard.modal.resetAll'),
          tone: 'warning',
          onConfirm: () => {
            void updateKeyboardSettings(kbd => {
              kbd.overrides = {};
            }).then(() => {
              this.pendingConflict = null;
              this.renderList();
            });
          }
        }).open();
      });
  }

  private startRecording(actionId: string): void {
    this.stopRecording();
    this.pendingConflict = null;
    this.recordingActionId = actionId;
    this.recordingChords = [];

    const scope = new Scope(this.app.scope);
    scope.register(null, null, (evt: KeyboardEvent) => {
      this.handleRecordedKeyDown(evt);
      return false;
    });
    this.recordingScope = scope;
    this.app.keymap.pushScope(scope);
    this.renderList();
  }

  private stopRecording(): void {
    if (this.recordingTimer !== null) {
      window.clearTimeout(this.recordingTimer);
      this.recordingTimer = null;
    }
    if (this.recordingScope) {
      this.app.keymap.popScope(this.recordingScope);
      this.recordingScope = null;
    }
    this.recordingActionId = null;
    this.recordingChords = [];
  }

  private handleRecordedKeyDown(evt: KeyboardEvent): void {
    evt.preventDefault();
    evt.stopPropagation();

    if (evt.repeat) return;

    const actionId = this.recordingActionId;
    if (!actionId) return;

    if (evt.key === 'Escape') {
      this.stopRecording();
      this.renderList();
      return;
    }

    if (evt.key === 'Backspace' && this.recordingChords.length === 0) {
      this.stopRecording();
      void updateKeyboardSettings(kbd => {
        kbd.overrides[actionId] = [];
      }).then(() => this.renderList());
      return;
    }

    const chord = chordFromEvent(evt, this.isMac);
    if (!chord) return;

    this.recordingChords.push(chord);
    if (this.recordingTimer !== null) {
      window.clearTimeout(this.recordingTimer);
      this.recordingTimer = null;
    }

    if (this.recordingChords.length >= 2) {
      const captured = this.recordingChords.join(' ');
      this.stopRecording();
      this.finishRecording(actionId, captured);
      return;
    }

    this.renderList();
    this.recordingTimer = window.setTimeout(() => {
      const captured = this.recordingChords.join(' ');
      this.stopRecording();
      this.finishRecording(actionId, captured);
    }, SEQUENCE_CAPTURE_WINDOW_MS);
  }

  private finishRecording(actionId: string, rawBinding: string): void {
    const parsed = parseBinding(rawBinding);
    if (!parsed) {
      this.renderList();
      return;
    }
    const normalized = serializeBinding(parsed);
    const settings = getKeyboardSettings();
    const candidateOverrides: Record<string, string[]> = {
      ...settings.overrides,
      [actionId]: [normalized]
    };
    const resolved = resolveBindings(KEY_ACTIONS, candidateOverrides);
    const conflicts = findConflicts(resolved).filter(c => c.actionIds.includes(actionId));

    if (conflicts.length > 0) {
      this.pendingConflict = { actionId, proposedBinding: normalized, conflicts };
      this.renderList();
      return;
    }

    void this.applyBinding(actionId, normalized, []);
  }

  private async applyBinding(
    actionId: string,
    normalizedBinding: string,
    conflictingActionIds: string[]
  ): Promise<void> {
    const parsedNew = parseBinding(normalizedBinding);
    const newFirstChord = parsedNew ? serializeBinding([parsedNew[0]]) : null;

    await updateKeyboardSettings(kbd => {
      const currentResolved = resolveBindings(KEY_ACTIONS, kbd.overrides);
      for (const otherId of conflictingActionIds) {
        if (otherId === actionId) continue;
        const kept = (currentResolved[otherId] ?? []).filter(existing => {
          if (existing === normalizedBinding) return false;
          const parsedExisting = parseBinding(existing);
          if (!parsedExisting || !newFirstChord || !parsedNew) return true;
          const existingFirst = serializeBinding([parsedExisting[0]]);
          if (
            parsedNew.length === 1 &&
            parsedExisting.length === 2 &&
            existingFirst === newFirstChord
          ) {
            return false;
          }
          if (
            parsedNew.length === 2 &&
            parsedExisting.length === 1 &&
            existingFirst === newFirstChord
          ) {
            return false;
          }
          return true;
        });
        kbd.overrides[otherId] = kept;
      }
      kbd.overrides[actionId] = [normalizedBinding];
    });

    this.pendingConflict = null;
    this.renderList();
  }

  private openObsidianHotkeys(): void {
    try {
      const setting = (this.app as unknown as { setting?: SettingTabController }).setting;
      if (!setting) return;
      this.close();
      setting.open?.();
      setting.openTabById?.('hotkeys');
      const search = setting.activeTab?.searchComponent;
      if (search?.setValue) {
        search.setValue('Full Calendar');
        search.onChanged?.();
      }
    } catch (err) {
      console.warn('Full Calendar: Unable to open Obsidian hotkeys tab', err);
    }
  }
}
