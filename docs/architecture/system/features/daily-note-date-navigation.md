# Daily-note Date Navigation

Calendar date labels are adapters between FullCalendar's rendered DOM and Obsidian's Daily
Notes and Page Preview APIs. The implementation intentionally separates read-only note
resolution from note creation so pointer movement cannot mutate the vault.

## Data flow

1. FullCalendar calls `dayHeaderDidMount` for time-grid and list headers and
   `dayCellDidMount` for month-grid cells.
2. `renderCalendar` selects only `.fc-col-header-cell-cushion` or
   `.fc-daygrid-day-number`. It marks the element as bound so repeated renders cannot attach
   duplicate listeners.
3. Primary-button `pointerdown` and `mousedown` on the date label stop propagation, because
   FullCalendar starts day selection on pointer press, before any `click` fires. The left
   click also stops propagation and calls `openDailyNoteForDate`.
4. `openDailyNoteForDate` resolves the note through `obsidian-daily-notes-interface`. An
   existing file opens in the current workspace leaf. When no file exists and
   `confirmBeforeCreatingDailyNote` is enabled, a `NewDailyNoteModal` shows the expected file
   name and asks whether to create it; only the **Create** action calls `createDailyNote`,
   then opens the resulting `TFile`. With the setting disabled, creation happens directly.
5. A mouseover calls `getDailyNoteForDate`, which only searches the daily-note index. When a
   file exists, the calendar emits Obsidian's `hover-link` workspace event with the date
   element as `targetEl` and the calendar container as `hoverParent`.

## Behavioral invariants

- Hover resolution must never call `createDailyNote`.
- Creation must be delegated to `obsidian-daily-notes-interface`; constructing paths in the
  calendar would bypass folder, format, template, and Periodic Notes compatibility.
- The dialog's file name comes from `getDailyNoteSettings().format`, so it names the same
  file that `createDailyNote` writes.
- A missing or unloaded Daily Notes integration is a no-op, not an event-creation fallback.
- Only date-label cushions are bound. Month cell bodies remain available to create events,
  and right-button presses remain available to date navigation.
- Binding follows the existing opt-in `openDailyNoteOnDateClick` setting. Its default remains
  disabled, while an explicit user choice survives settings migration.
  `confirmBeforeCreatingDailyNote` defaults to enabled and can be turned off to keep silent
  creation.
- Page Preview is optional. Errors from the `hover-link` integration are isolated from the
  calendar renderer.

## Test coverage

`openDailyNote.test.ts` verifies existing-note opening, missing-note creation, unavailable
plugin handling, and the non-creating resolver used by hover.
`openDailyNote.confirm.test.ts` covers the confirmation dialog: create, dismiss, disabled
confirmation, and existing-note bypass. `calendarWeather.dailyNoteLink.test.ts` verifies that
primary presses on the label do not bubble to the day cell, right clicks and cell-body
clicks still reach FullCalendar, and the current confirmation preference is forwarded.
Settings migration tests verify the `openDailyNoteOnDateClick` and
`confirmBeforeCreatingDailyNote` defaults and explicit preferences.
