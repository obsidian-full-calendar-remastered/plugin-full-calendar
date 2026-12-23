# Daily-note Date Navigation

Calendar date labels are adapters between FullCalendar's rendered DOM and Obsidian's Daily
Notes and Page Preview APIs. The implementation intentionally separates read-only note
resolution from note creation so pointer movement cannot mutate the vault.

## Data flow

1. `renderCalendar` creates the date-link behavior with `createDailyNoteLinks`
   (`calendarDailyNoteLinks.ts`) from the **resolved** `openDailyNoteOnDateClick` render prop.
   That one value drives `navLinks`, the hover previews and the click fallback. FullCalendar
   renders its date labels as `a[data-navlink]`, makes them keyboard accessible, and never starts
   a selection or `dateClick` from them, for mouse or touch.
2. `navLinkDayClick` reads the day from the nearest `data-date` attribute
   (`getCalendarDayForElement` in `calendarDays.ts`) and calls `openDailyNoteFromCalendar`.
   FullCalendar writes `data-date` directly from its internal day marker, so it is the single
   source of truth for which day a label shows. The weather decorator uses the same helper.
   It resolves the element with `getEventTargetElement` (`utils/domUtils.ts`), which checks the
   node type instead of `instanceof Element`: elements of an Obsidian popout window belong to
   another window's `Element` class.
3. `openDailyNoteFromCalendar` owns the UI: it passes a `confirm` callback backed by
   `ConfirmModal` when `confirmBeforeCreatingDailyNote` is enabled, and shows a notice when
   opening or creating the note fails. The notice is built from the error: a
   `DailyNoteSourceError` already names its integration ("Daily Notes: …", "Journals: …",
   "Date links: …"); any other error is shown with its own message.
4. `openDailyNoteForDate` has no UI code. `resolveDateLinkNoteSource` picks the
   `DailyNoteSourceAdapter` from the `dateLinkNoteSource` setting: `daily-notes`, a named
   `journal`, or `auto` (Journals when exactly one journal is configured and there is no Daily
   Note calendar, Daily Notes otherwise). Adapters are built with the same
   `createDailyNoteSourceAdapter` factory the calendar providers use. An existing note opens in
   the current workspace leaf, or where Ctrl/Cmd asks (`Keymap.isModEvent`), like any Obsidian
   link. For a missing note it awaits `confirm(target, day)`, where
   `target` comes from the adapter's `describeMissingNote` (`{ source: 'daily-notes', path }` or
   `{ source: 'journals', journal }`), then calls the adapter's `createFileForDate` (no second
   lookup) and opens the file.
5. `createDailyNoteLinks` adds the hover preview to the date labels, from `dayHeaderDidMount`,
   `dayCellDidMount` and `slotLabelDidMount` (the day labels of timeline headers). FullCalendar
   does not link the header of a single-column time grid, so there it also makes the label a
   focusable link opened by click, Enter or Space.
6. A mouseover awaits `getDailyNoteForDate`, which only looks up existing notes. When a file
   exists and the pointer is still over the label, the calendar emits Obsidian's `hover-link`
   workspace event with the date element as `targetEl` and the calendar container as
   `hoverParent`.

## Behavioral invariants

- Hover resolution must never create a note.
- Creation must be delegated to the adapter (`obsidian-daily-notes-interface` or Journals); constructing paths in the
  calendar would bypass folder, format, template, and Periodic Notes compatibility.
- For Daily Notes, the dialog names the vault path built from the Daily Notes folder and format
  the way `obsidian-daily-notes-interface` builds it (`.md` added once, path normalized), so it
  names the file that `createDailyNote` writes. A Journals entry's path can depend on answers to
  the journal's creation questions, so its dialog names the journal and the day, never a "file".
- Full Calendar is the only one that asks before creating: it calls Journals' `ensureNote` with
  `confirm: false`, so a journal's own confirmation never appears a second time. Journals'
  creation questions still appear; dismissing one (`aborted`) is a cancellation, not an error.
- Full Calendar reads and writes Day journals only, on Journals 3.2+ (`writeType: 'day'`) as on
  Journals 2.x.
- Errors are typed (`DailyNoteSourceError` with `code` and `source`) and localized, and each
  message starts with its integration. Journals API error codes map to the matching message
  (`journal-not-found` → journal not found, `plugin-unloaded` → Journals stopped responding, …);
  other Journals errors are wrapped as `journalsRequestFailed` so they also say "Journals:".
  A failure inside `createDailyNote` (for example creating its folder) says "Daily Notes:" with
  the path and the reason. Unreadable Daily Notes settings are reported as such instead of
  failing with a `TypeError` (`getDailyNoteSettingsOrNull` is the one way to read them); a
  missing Daily Notes folder means "no notes yet", because `createDailyNote` creates the folder.
- Journal names are identities. `migrateJournalRename` updates every setting that names a
  journal (Journals calendars and the "Date links open" journal) when Journals reports a rename.
- An unavailable note source is reported on click (`noSourceAvailable`,
  `dailyNotesUnavailable`, `journalsMissing`, …). Hover stays silent.
- Days cross module boundaries as `YYYY-MM-DD` strings taken from FullCalendar's `data-date`.
  Converting a FullCalendar `Date` back to a day is unsafe: `moment(date)` uses the system
  timezone, and on days where DST starts at midnight the `Date` is 23:00 on the previous day.
- Only date-label elements are bound. Month cell bodies remain available to create events
  (or switch to Day view when `clickToCreateEventFromMonthView` is off), and right-button
  presses remain available to date navigation.
- Binding follows the existing opt-in `openDailyNoteOnDateClick` setting. Its default remains
  disabled, while an explicit user choice survives settings migration.
  `confirmBeforeCreatingDailyNote` defaults to enabled and can be turned off to keep silent
  creation.
- Page Preview is optional. Errors from the `hover-link` integration are isolated from the
  calendar renderer.

## Test coverage

`openDailyNote.test.ts` verifies existing-note opening, missing-note creation with a single
lookup, the pane the note opens in, the named errors (creation failure with path, unreadable
settings, unavailable sources), the missing-folder case, and the non-creating resolver used by
hover.
`openDailyNote.journals.test.ts` covers the automatic choice between Journals and Daily Notes,
explicit `dateLinkNoteSource` choices, and Journals errors that name Journals.
`openDailyNote.confirm.test.ts` covers the confirmation target and failure propagation.
`calendarDailyNoteLinks.test.ts` runs the real FullCalendar: pressing a day number by
mouse, touch or keyboard opens only the note, pressing the cell body still selects the day,
display timezones and DST-at-midnight days resolve to the visible day, only the resolved
setting (not the global one) controls the links, Ctrl/Cmd opens a new tab, the single-column
header is a focusable link, the dialog names what will be created, the notice names the failing
integration, a dismissed Journals question stays silent, and timeline day labels get previews.
`calendarDays.test.ts` resolves days from text nodes and from elements of another window (popout).
`calendarWeather.days.test.ts` verifies that forecasts land on the cell whose `data-date`
matches and that the request range comes from `datesSet` strings and today in the display
timezone.
`DailyNoteSourceAdapter.test.ts` covers the shared adapter selection, Journals error codes, the
path parity with `createDailyNote`, attributed creation failures and unreadable settings.
`JournalsBridge.test.ts` covers the Day-journal selector, `confirm: false`, and the mapping of
every Journals API error code. `JournalsSourceRename.test.ts` covers renames of calendars and of
the "Date links open" journal.
Settings migration tests verify the `openDailyNoteOnDateClick`,
`confirmBeforeCreatingDailyNote` and `dateLinkNoteSource` defaults and explicit preferences, and
the settings tests verify that a saved journal is marked "not found" only when Journals answered.
