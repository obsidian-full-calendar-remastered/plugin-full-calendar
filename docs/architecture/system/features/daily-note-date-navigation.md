# Daily-note Date Navigation

Calendar date labels are adapters between FullCalendar's rendered DOM and Obsidian's Daily
Notes and Page Preview APIs. The implementation intentionally separates read-only note
resolution from note creation so pointer movement cannot mutate the vault.

## Data flow

1. `renderCalendar` passes `openDailyNoteOnDateClick` to FullCalendar as `navLinks`. FullCalendar
   renders its date labels as `a[data-navlink]`, makes them keyboard accessible, and never starts
   a selection or `dateClick` from them, for mouse or touch.
2. `navLinkDayClick` converts the date with `formatCalendarDay`, which reads the day in the
   calendar's display timezone, and calls `openDailyNoteFromCalendar`.
3. `openDailyNoteFromCalendar` owns the UI: it passes a `confirm` callback backed by
   `ConfirmModal` when `confirmBeforeCreatingDailyNote` is enabled, and shows a notice when
   opening or creating the note fails.
4. `openDailyNoteForDate` has no UI code. It resolves notes through the same
   `DailyNoteSourceAdapter` implementations as the calendar providers: Journals when exactly one
   journal is configured and there is no Daily Note calendar, Daily Notes otherwise. An existing
   note opens in the current workspace leaf. For a missing note it awaits `confirm(fileName)`, if
   given, then awaits the adapter's creation and opens the resulting `TFile`.
5. `bindDailyNoteLink` adds the hover preview to the date labels, from `dayHeaderDidMount` and
   `dayCellDidMount`. FullCalendar does not link the header of a single-day view, so this helper
   also handles the click there.
6. A mouseover awaits `getDailyNoteForDate`, which only looks up existing notes. When a file
   exists and the pointer is still over the label, the calendar emits Obsidian's `hover-link`
   workspace event with the date element as `targetEl` and the calendar container as
   `hoverParent`.

## Behavioral invariants

- Hover resolution must never create a note.
- Creation must be delegated to the adapter (`obsidian-daily-notes-interface` or Journals); constructing paths in the
  calendar would bypass folder, format, template, and Periodic Notes compatibility.
- For Daily Notes, the dialog's file name comes from `getDailyNoteSettings().format`, so it names
  the file that `createDailyNote` writes. Journals does not expose the name of a missing note,
  so the dialog names the day.
- A missing or unloaded Daily Notes integration is a no-op, not an event-creation fallback.
- Days cross module boundaries as `YYYY-MM-DD` strings. Reading a FullCalendar `Date` with
  `moment(date)` would use the system timezone and could open a neighboring day.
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

`openDailyNote.test.ts` verifies existing-note opening, missing-note creation, unavailable
plugin handling, and the non-creating resolver used by hover.
`openDailyNote.journals.test.ts` covers the choice between Journals and Daily Notes.
`openDailyNote.confirm.test.ts` covers the confirmation callback and failure propagation.
`calendarWeather.dailyNoteLink.test.ts` runs the real FullCalendar: pressing a day number by
mouse or touch opens only the note, pressing the cell body still selects the day, and display
timezones resolve to the visible day.
Settings migration tests verify the `openDailyNoteOnDateClick` and
`confirmBeforeCreatingDailyNote` defaults and explicit preferences.
