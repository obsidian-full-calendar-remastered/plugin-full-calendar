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
import { isPlainEscapeEvent } from '../guard';
import { getKeyboardSettings, updateKeyboardSettings } from '../keyboardSettings';
import {
  findAllObsidianConflicts,
  findObsidianConflictsForBinding,
  ObsidianHotkeyConflict
} from '../obsidianHotkeys';

const SEQUENCE_CAPTURE_WINDOW_MS = 800;

interface PendingConflict {
  actionId: string;
  proposedBinding: string;
  conflicts: KeyConflict[];
  obsidianConflicts: ObsidianHotkeyConflict[];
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
  private searchInput!: HTMLInputElement;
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
    contentEl.setAttribute('tabindex', '-1');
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
    this.searchInput = searchInput;
    searchInput.addEventListener('input', () => {
      this.searchQuery = searchInput.value.trim().toLowerCase();
      this.renderList();
    });

    this.listEl = contentEl.createDiv({ cls: 'ofc-kbd-modal-list' });
    this.footerEl = contentEl.createDiv({ cls: 'ofc-kbd-modal-footer' });

    contentEl.addEventListener('keydown', this.handleModalKeyDown);

    this.renderList();
    this.renderFooter();
    searchInput.focus();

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
    this.contentEl.removeEventListener('keydown', this.handleModalKeyDown);
    this.stopRecording();
    this.pendingConflict = null;
    this.contentEl.empty();
  }

  private readonly handleModalKeyDown = (evt: KeyboardEvent): void => {
    if (this.recordingActionId) return;

    const target = evt.target;
    const isInSearch = target === this.searchInput;

    if (evt.key === '/' && !isInSearch && !evt.ctrlKey && !evt.metaKey && !evt.altKey) {
      evt.preventDefault();
      this.searchInput.focus();
      this.searchInput.select();
      return;
    }

    if (isPlainEscapeEvent(evt)) {
      if (isInSearch && this.searchInput.value) {
        evt.preventDefault();
        evt.stopPropagation();
        evt.stopImmediatePropagation();
        this.searchInput.value = '';
        this.searchQuery = '';
        this.renderList();
        this.searchInput.focus();
        return;
      }
      if (isInSearch) {
        evt.preventDefault();
        evt.stopPropagation();
        evt.stopImmediatePropagation();
        this.searchInput.blur();
        this.contentEl.focus();
        return;
      }
    }

    if (evt.key === 'ArrowDown' || evt.key === 'ArrowUp') {
      const editButtons = Array.from(
        this.listEl.querySelectorAll<HTMLButtonElement>('.ofc-kbd-modal-row button')
      );
      const focusable: HTMLElement[] = [this.searchInput, ...editButtons];
      if (focusable.length <= 1) return;

      const active = this.contentEl.ownerDocument.activeElement as HTMLElement | null;
      const currentIdx = active ? focusable.indexOf(active) : -1;
      const delta = evt.key === 'ArrowDown' ? 1 : -1;

      const nextIdx =
        currentIdx === -1
          ? delta > 0
            ? 1
            : focusable.length - 1
          : (currentIdx + delta + focusable.length) % focusable.length;

      evt.preventDefault();
      const next = focusable[nextIdx];
      next.focus();
      next.scrollIntoView?.({ block: 'nearest' });
    }
  };

  private renderList(): void {
    this.listEl.empty();
    const settings = getKeyboardSettings();
    const resolved = resolveBindings(KEY_ACTIONS, settings.overrides);
    const obsidianMap = findAllObsidianConflicts(this.app, resolved, this.isMac);
    const overlappingActionCount = Object.keys(obsidianMap).length;

    if (overlappingActionCount > 0) {
      const summary = this.listEl.createDiv({ cls: 'ofc-kbd-obsidian-summary' });
      summary.createSpan({
        text: t('keyboard.modal.obsidianSummary', { count: overlappingActionCount })
      });
      new ButtonComponent(summary)
        .setButtonText(t('keyboard.modal.openObsidianHotkeys'))
        .onClick(() => {
          this.openObsidianHotkeys();
        });
    }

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
        this.renderActionRow(
          groupEl,
          action,
          resolved[action.id] ?? [],
          settings.overrides,
          obsidianMap[action.id] ?? []
        );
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
    overrides: Record<string, string[]>,
    obsidianConflicts: ObsidianHotkeyConflict[]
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

    if (obsidianConflicts.length > 0 && !isRecording) {
      const commandLabels = this.formatObsidianCommands(obsidianConflicts);
      const noteKey = action.requiresFocusedEvent
        ? 'keyboard.modal.obsidianRowOverrideFocusedEvent'
        : 'keyboard.modal.obsidianRowOverride';
      container.createDiv({
        cls: 'ofc-kbd-obsidian-note',
        text: t(noteKey, { commands: commandLabels })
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

  private formatObsidianCommands(conflicts: readonly ObsidianHotkeyConflict[]): string {
    const unique = new Set<string>();
    for (const c of conflicts) {
      unique.add(`${formatBinding(c.binding, this.isMac)} (${c.commandName})`);
    }
    return Array.from(unique).join(', ');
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

    const hasInternal = otherIds.size > 0;
    const hasObsidian = conflict.obsidianConflicts.length > 0;
    const commandLabels = this.formatObsidianCommands(conflict.obsidianConflicts);
    const keyLabel = formatBinding(conflict.proposedBinding, this.isMac);

    let message: string;
    let confirmLabel: string;
    if (hasInternal && hasObsidian) {
      message = t('keyboard.modal.obsidianAndInternalConflictWarning', {
        key: keyLabel,
        action: otherLabels,
        commands: commandLabels
      });
      confirmLabel = t('keyboard.modal.replaceAndUse');
    } else if (hasObsidian) {
      message = t('keyboard.modal.obsidianConflictWarning', {
        key: keyLabel,
        commands: commandLabels
      });
      confirmLabel = t('keyboard.modal.useAnyway');
    } else {
      message = t('keyboard.modal.conflictWarning', {
        key: keyLabel,
        action: otherLabels
      });
      confirmLabel = t('keyboard.modal.replace');
    }

    const banner = container.createDiv({ cls: 'ofc-kbd-conflict' });
    banner.createSpan({ text: message });

    const actions = banner.createDiv({ cls: 'ofc-kbd-modal-controls' });
    new ButtonComponent(actions)
      .setButtonText(confirmLabel)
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
    const win = this.contentEl.ownerDocument.defaultView ?? window;
    if (this.recordingTimer !== null) {
      win.clearTimeout(this.recordingTimer);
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

    const win = this.contentEl.ownerDocument.defaultView ?? window;
    this.recordingChords.push(chord);
    if (this.recordingTimer !== null) {
      win.clearTimeout(this.recordingTimer);
      this.recordingTimer = null;
    }

    if (this.recordingChords.length >= 2) {
      const captured = this.recordingChords.join(' ');
      this.stopRecording();
      this.finishRecording(actionId, captured);
      return;
    }

    this.renderList();
    this.recordingTimer = win.setTimeout(() => {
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
    const obsidianConflicts = findObsidianConflictsForBinding(this.app, normalized, this.isMac);

    if (conflicts.length > 0 || obsidianConflicts.length > 0) {
      this.pendingConflict = {
        actionId,
        proposedBinding: normalized,
        conflicts,
        obsidianConflicts
      };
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
