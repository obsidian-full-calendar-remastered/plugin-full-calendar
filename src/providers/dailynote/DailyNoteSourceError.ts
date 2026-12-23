/**
 * @file DailyNoteSourceError.ts
 * @brief Typed, localized errors for the daily-note sources (Daily Notes and Journals) and the
 * calendar's date links.
 *
 * @description
 * Every message names where it comes from ("Daily Notes: …", "Journals: …", "Date links: …"), so a
 * notice tells the user which integration failed and what to check. Callers can branch on
 * {@link DailyNoteSourceError.code} and {@link DailyNoteSourceError.source} instead of parsing
 * text.
 *
 * @license See LICENSE.md
 */

import { t } from '../../features/i18n/i18n';

export type DailyNoteSourceName = 'daily-notes' | 'journals' | 'date-links';

// Keys are written out in full so the i18n checker can see that they are used.
const ERRORS = {
  dailyNotesUnavailable: {
    source: 'daily-notes',
    key: 'dailyNoteSources.errors.dailyNotesUnavailable'
  },
  dailyNotesSettingsUnavailable: {
    source: 'daily-notes',
    key: 'dailyNoteSources.errors.dailyNotesSettingsUnavailable'
  },
  dailyNotesCreateFailed: {
    source: 'daily-notes',
    key: 'dailyNoteSources.errors.dailyNotesCreateFailed'
  },
  dailyNotesCreateFailedWithReason: {
    source: 'daily-notes',
    key: 'dailyNoteSources.errors.dailyNotesCreateFailedWithReason'
  },
  journalsMissing: { source: 'journals', key: 'dailyNoteSources.errors.journalsMissing' },
  journalsUnsupported: { source: 'journals', key: 'dailyNoteSources.errors.journalsUnsupported' },
  journalsApiGone: { source: 'journals', key: 'dailyNoteSources.errors.journalsApiGone' },
  journalNotSelected: { source: 'journals', key: 'dailyNoteSources.errors.journalNotSelected' },
  journalUnavailable: { source: 'journals', key: 'dailyNoteSources.errors.journalUnavailable' },
  journalEntryUnresolved: {
    source: 'journals',
    key: 'dailyNoteSources.errors.journalEntryUnresolved'
  },
  journalCreateFailed: { source: 'journals', key: 'dailyNoteSources.errors.journalCreateFailed' },
  journalCreateCancelled: {
    source: 'journals',
    key: 'dailyNoteSources.errors.journalCreateCancelled'
  },
  journalsRequestFailed: {
    source: 'journals',
    key: 'dailyNoteSources.errors.journalsRequestFailed'
  },
  noSourceAvailable: { source: 'date-links', key: 'dailyNoteSources.errors.noSourceAvailable' }
} as const satisfies Record<string, { source: DailyNoteSourceName; key: string }>;

export type DailyNoteSourceErrorCode = keyof typeof ERRORS;

export class DailyNoteSourceError extends Error {
  readonly source: DailyNoteSourceName;

  constructor(
    readonly code: DailyNoteSourceErrorCode,
    readonly params: Record<string, string> = {},
    options: { cause?: unknown } = {}
  ) {
    super(t(ERRORS[code].key, params));
    this.name = 'DailyNoteSourceError';
    this.source = ERRORS[code].source;
    if (options.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

export function isDailyNoteSourceError(error: unknown): error is DailyNoteSourceError {
  return error instanceof DailyNoteSourceError;
}

/** The user dismissed a dialog of the note source; nothing failed and nothing should be reported. */
export function isDailyNoteSourceCancellation(error: unknown): boolean {
  return isDailyNoteSourceError(error) && error.code === 'journalCreateCancelled';
}

/**
 * A readable one-line detail for any thrown value: the message of an `Error` or of an error-like
 * object, the value itself for strings, and the error's name when the message is empty.
 */
export function describeErrorDetail(error: unknown): string {
  if (typeof error === 'string') return error;
  const { message, name } = (error ?? {}) as { message?: unknown; name?: unknown };
  if (typeof message === 'string' && message.trim()) return message;
  if (typeof name === 'string' && name.trim()) return name;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}
