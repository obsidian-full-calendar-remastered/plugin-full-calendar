# Keyboard Shortcuts

Full Calendar Remastered is **keyboard-first**: almost every toolbar control, view switch, cockpit panel, and event action can be driven without touching the mouse. Shortcuts are active only when a calendar view is focused and are designed never to interfere with typing.

## Quick start

- Press `?` in the calendar view to open the **Keyboard shortcuts** cheat sheet and remapper.
- Press `/` to focus the toolbar event search box.
- Press `t` to jump back to today.
- Hold `Alt` briefly (when key hints are hidden) to peek at on-screen key badges.

## Default shortcuts

All bindings below come directly from the single-source-of-truth action registry (`KEY_ACTIONS`). Every shortcut can be remapped or unbound.

### Navigation

| Action | Default | Notes |
| --- | --- | --- |
| Previous period (`nav.prev`) | `←`, `k` | Repeatable; clicks `<` |
| Next period (`nav.next`) | `→`, `j` | Repeatable; clicks `>` |
| Jump backward (`nav.prevJump`) | `Shift+←` | Repeatable; coarse jump (`<<`) |
| Jump forward (`nav.nextJump`) | `Shift+→` | Repeatable; coarse jump (`>>`) |
| Go to today (`nav.today`) | `t` | Jumps to today / current rolling window |
| Go to date menu (`nav.goto`) | `g` | Opens the date navigation menu |

### Views & zoom

| Action | Default | Notes |
| --- | --- | --- |
| Day view (`view.day`) | `d` | Switches to `timeGridDay` |
| Week view (`view.week`) | `w` | Switches to `timeGridWeek` |
| Month view (`view.month`) | `m` | Switches to `dayGridMonth` |
| List view (`view.list`) | `a` | Switches to `listWeek` |
| Open views menu (`view.menu`) | `v` | Opens the View dropdown (or `More` on compact layouts) |
| Open timeline menu (`view.timeline`) | `Shift+V` | Opens the Timeline dropdown when resource views are enabled |
| Zoom in time slots (`view.zoomIn`) | `=`, `+` | Repeatable; supported time-grid/timeline views |
| Zoom out time slots (`view.zoomOut`) | `-` | Repeatable; supported time-grid/timeline views |

### Panels & cockpit

| Action | Default | Notes |
| --- | --- | --- |
| Switch workspace (`panel.workspace`) | `Shift+W` | Opens the Workspace dropdown |
| Search events (`panel.search`) | `/` | Expands and focuses the toolbar search input |
| Open ChronoAnalyser (`panel.analysis`) | `Shift+A` | Desktop only |
| Toggle cockpit sidebar (`panel.cockpit`) | `[` | Collapses or expands the left cockpit |
| Toggle cockpit section 1–4 (`panel.section1`–`4`) | `Alt+1` … `Alt+4` | Expands cockpit if collapsed, then toggles that section |
| Focus Calendar Agent input (`panel.agent`) | `i` | Expands cockpit and Agent section, focuses chat box |
| Refresh cockpit (`panel.refresh`) | `Shift+R` | Triggers cockpit refresh |

### Events

| Action | Default | Notes |
| --- | --- | --- |
| New event (`event.new`) | `c`, `n` | Also available globally via existing `New Event` command |
| Quick add (NLP) (`event.quickAdd`) | `q` | Also available globally via existing `FCR Command` |
| Focus first visible event (`event.focusFirst`) | `f` | Focuses the first non-shadow event in view |
| Open focused event (`event.open`) | `e` | `Enter` also opens focused events natively |
| Open focused event menu (`event.contextMenu`) | `Shift+F10`, `Menu` | Opens the full event context menu |
| Delete focused event (`event.delete`) | `Delete` | Opens confirmation dialog; skips read-only/shadow/ghost events |
| Move focused event earlier (`event.moveEarlier`) | `Alt+↑` | Repeatable; moves timed event by one `slotDuration` |
| Move focused event later (`event.moveLater`) | `Alt+↓` | Repeatable; moves timed event by one `slotDuration` |
| Move focused event to previous day (`event.movePrevDay`) | `Alt+←` | Repeatable; works for timed and all-day events |
| Move focused event to next day (`event.moveNextDay`) | `Alt+→` | Repeatable; works for timed and all-day events |
| Shorten focused event (`event.shorten`) | `Alt+Shift+↑` | Repeatable; timed events only |
| Lengthen focused event (`event.lengthen`) | `Alt+Shift+↓` | Repeatable; timed events only |

### Help & hints

| Action | Default | Notes |
| --- | --- | --- |
| Open keyboard shortcuts (`help.shortcuts`) | `?` | Opens the searchable cheat sheet & remapper |
| Toggle key mapping hints (`help.toggleHints`) | `Shift+H` | Toggles on-screen badges immediately |

## Key mapping hints

- Supported toolbar buttons, the cockpit toggle, section headers, and the refresh button show a compact dynamic badge next to them (for example `⇧W` next to **Workspace**).
- Tooltips (`title` attributes) always include the active shortcut (for example `Previous week (←)`).
- Hints are rendered purely via CSS (`data-ofc-kbd`) and update automatically whenever you remap a shortcut — no calendar re-render occurs.
- Toggle hints on or off in **Settings → General → Keyboard shortcuts → Show key mapping hints**, or press `Shift+H`.
- When hints are turned off, hold `Alt` briefly (~300 ms) while viewing the calendar to **peek** at them until you release `Alt`.
- Badges are automatically hidden on mobile devices.

## Customizing key mappings

Open the remapper by pressing `?` in the calendar view or via **Settings → General → Keyboard shortcuts → Customize shortcuts…**.

- **Filter** actions by name, action ID, or key in the search box.
- **Record a shortcut:** click **Edit** on a row, then press a single key chord (e.g. `Shift+W`) or a two-key sequence within **0.8 seconds** (e.g. `g` then `d`).
  - Recording **replaces all keys** for that action (a hint is shown while recording).
  - Press `Esc` to cancel recording.
  - Press `Backspace` before pressing any key to **unbind** the action.
  - Key-repeat is ignored while recording so holding a key never records an accidental double-tap sequence.
- **Conflict detection:** both exact duplicates and prefix-vs-sequence ambiguities (such as `g` vs `g d`) are flagged inline with a **Replace** option.
- **Reset:** click the reset icon (↺) on an overridden row to restore its default, or **Reset all** to clear every override.

Only your overrides are persisted in `data.json`, so future default improvements apply cleanly to untouched shortcuts.

## When shortcuts are inactive

To guarantee shortcuts never steal typing or break overlays, the dispatcher and Alt-peek are disabled whenever:

- Focus or the event target is inside an `<input>` (other than checkbox/radio/button/range/etc.), `<textarea>`, `<select>`, `[contenteditable]`, or a CodeMirror editor (`.cm-editor`).
- An Obsidian modal (`.modal-container`), menu (`.menu`), suggestion popup (`.suggestion-container`), or open DatePicker (`.flatpickr-calendar.open`) is present.
- An IME composition (`isComposing`) is in progress.
- A different pane/leaf is active (works cleanly when both main and sidebar calendar views are open, and across popout windows).
- `Ctrl`, `Meta`, or `Alt` modifiers are held and don't match a binding — Obsidian global hotkeys pass through normally.

`AltGr` on Windows reports `Ctrl+Alt`; exact modifier matching ensures `AltGr` combinations never trigger `Alt+…` shortcuts.

## Working with events from the keyboard

1. Press `Tab` (enabled via FullCalendar's `eventInteractive`) or `f` to focus an event. Focused events show a `:focus-visible` accent outline.
2. Press `Enter` or `e` to open the event.
3. Press `Shift+F10` or the `Menu` key to open the event's full context menu (linked note, mark done, duplicate, etc.).
4. Press `Delete` to delete the focused event through a confirmation modal (uses the exact same delete path as the context menu). Read-only, shadow, and ghost events are skipped. For recurring events, the dialog explicitly notes that only the selected occurrence will be deleted.
5. Use `Alt+↑/↓/←/→` to move or `Alt+Shift+↑/↓` to resize editable events. Read-only, shadow, and ghost events are skipped. Recurring events open the same reschedule dialog as drag-and-drop (the event snaps back visually until you confirm).

## Global hotkeys via Obsidian

Every action (except **New event** and **Quick add**, which already have dedicated commands) is mirrored as an Obsidian command palette entry (`Full Calendar: …`). You can bind global `Mod+…` hotkeys to them in **Settings → Hotkeys** — there is also a **Global hotkeys in Obsidian** button inside the `?` modal.

## Non-US keyboard layouts

Letters match the character printed on the key (`e.key`). For digits and core punctuation (`0–9`, `-`, `=`, `/`, `[`, `]`), the matcher also falls back to the physical key position (`e.code`). This ensures shortcuts like `Alt+1`–`Alt+4` work reliably on layouts such as Czech (where the number row produces `ě š č…`) or AZERTY, and with macOS `Option+digit`.

## Settings

Under **Settings → General → Keyboard shortcuts**:

- **Enable calendar keyboard shortcuts** — turns the view-scoped keyboard layer on or off. When turned off, the calendar falls back to basic fixed arrow-key navigation.
- **Show key mapping hints** — shows or hides dynamic CSS badges next to supported buttons. When off, hold `Alt` briefly to peek.
- **Customize key mappings** — opens the searchable cheat sheet and remapper modal.

See also: [Commands and Shortcuts](../guides/commands-and-shortcuts.md) | [Interactions and Gestures](interactions.md) | [Display & Behavior Settings](../settings/fc_config.md)
