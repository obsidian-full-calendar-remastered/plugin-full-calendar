import { App, normalizePath, TFile } from 'obsidian';
import { PluginState } from '../../core/PluginState';
import { OFCEvent } from '../../types';
import {
  normalizeLinkedNotesDirectory,
  sanitizeTitleForFilename
} from '../../providers/utils/noteUtils';
import { t } from '../i18n/i18n';

export function titleBasedLinkedNotePath(directory: string, event: OFCEvent): string {
  const baseFilename = sanitizeTitleForFilename(event.title || t('linkedNotes.untitledNote'));
  const normalizedDir = normalizeLinkedNotesDirectory(directory);
  const rawPath =
    !normalizedDir || normalizedDir === '/'
      ? `${baseFilename}.md`
      : `${normalizedDir}/${baseFilename}.md`;
  return normalizePath(rawPath);
}

/** Resolves name-based note identity without creating or modifying a file. */
export function getNameBasedLinkedNoteFile(app: App, event: OFCEvent): TFile | null {
  const settings = PluginState.getSettings();
  const directory = normalizeLinkedNotesDirectory(settings.linkedNotesDirectory);
  if (settings.linkedNoteLinkStrategy !== 'name' || !directory) {
    return null;
  }

  return app.vault.getFileByPath(titleBasedLinkedNotePath(directory, event));
}
