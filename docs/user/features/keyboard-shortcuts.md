# Keyboard Shortcuts

Full Calendar Remastered is **keyboard-first**: almost every toolbar control, view switch, cockpit panel, and event action can be driven without touching the mouse. Shortcuts are active only when a calendar view is focused and are designed never to interfere with typing.

## Quick start

- Press `?` in the calendar view to open the **Keyboard shortcuts** cheat sheet and remapper.
- Press `/` to focus the toolbar event search box.
- Press `t` to jump back to today.
- Hold `Alt` (when key hints are hidden) to peek at on-screen key badges while held.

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
| Collapse/expand all sections (`panel.toggleAllSections`) | `Shift+C` | Toggles all cockpit sections at once |

### Events

| Action | Default | Notes |
| --- | --- | --- |
| New event (`event.new`) | `c`, `n` | Also available globally via existing `New Event` command |
| Quick add (NLP) (`event.quickAdd`) | `q` | Also available globally via existing `FCR Command` |
| Focus first visible event (`event.focusFirst`) | `f` | Focuses the first non-shadow event in view |
| Focus next visible event (`event.focusNext`) | `↓`, `Shift+J` | Repeatable; `↓` only cycles when an event is already focused |
| Focus previous visible event (`event.focusPrev`) | `↑`, `Shift+K` | Repeatable; `↑` only cycles when an event is already focused |
| Open focused event (`event.open`) | `e` | `Enter` also opens focused events natively |
| Open focused event note (`event.openNote`) | `o` | Opens (or creates) the linked note |
| Toggle focused task done (`event.toggleDone`) | `x` | Toggles checkbox on focused task events |
| Open focused event menu (`event.contextMenu`) | `Shift+F10`, `Menu` | Opens/closes the event context menu (digits `1`–`9`/`0` pick items) |
| Delete focused event (`event.delete`) | `Delete` | Opens confirmation dialog; skips read-only/shadow/ghost events |
| Move focused event earlier (`event.moveEarlier`) | `Alt+↑` | Repeatable; moves timed event by `snapDuration` (falls back to `slotDuration`) |
| Move focused event later (`event.moveLater`) | `Alt+↓` | Repeatable; moves timed event by `snapDuration` (falls back to `slotDuration`) |
| Move focused event to previous day (`event.movePrevDay`) | `Alt+←` | Repeatable; works for timed and all-day events |
| Move focused event to next day (`event.moveNextDay`) | `Alt+→` | Repeatable; works for timed and all-day events |
| Shorten focused event (`event.shorten`) | `Alt+Shift+↑` | Repeatable; timed events only, by `snapDuration` (falls back to `slotDuration`) |
| Lengthen focused event (`event.lengthen`) | `Alt+Shift+↓` | Repeatable; timed events only, by `snapDuration` (falls back to `slotDuration`) |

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
- When hints are turned off, hold `Alt` while viewing the calendar to **peek** at them immediately until you release `Alt`.
- Keyboard shortcuts, on-screen key badges, and the **Keyboard shortcuts** settings card are desktop/laptop-only: they are automatically disabled on phones, tablets, touch-only devices, and viewports smaller than `1024px`. Toolbar badges are also hidden in narrow desktop split panes.

## Dropdown menus

When a toolbar dropdown menu (**Workspace**, **View**, **More**, **Timeline**, or **Navigate**) is open:

- Press the **same shortcut** again (e.g. `Shift+W` while Workspace is open) to close the menu.
- Press any **other shortcut** (e.g. `v` or `d` while Workspace is open) to close the current menu and run that shortcut immediately.
- Press `1`–`9` (or `0` for the 10th item) to select a menu item directly without using the mouse. When key mapping hints are enabled, numbered badges appear on the right side of each menu item.
- `Arrow` keys, `Enter`, `Tab`, `Home`, `End`, and `Esc` continue to work normally.

## Customizing key mappings

Open the remapper by pressing `?` in the calendar view or via **Settings → General → Keyboard shortcuts → Customize shortcuts…**.

- **Filter** actions by name, action ID, or key in the search box.
- **Record a shortcut:** click **Edit** on a row, then press a single key chord (e.g. `Shift+W`) or a two-key sequence within **0.8 seconds** (e.g. `g` then `d`).
  - Recording **replaces all keys** for that action (a hint is shown while recording).
  - Press `Esc` to cancel recording.
  - Press `Backspace` before pressing any key to **unbind** the action.
  - Key-repeat is ignored while recording so holding a key never records an accidental double-tap sequence.
- **Conflict detection:** both internal duplicates/prefix ambiguities and **Obsidian global hotkey overlaps** (reading both your customized and default Obsidian hotkeys) are detected automatically.
  - Overlapping active shortcuts show a summary banner at the top of the `?` modal and an inline warning beneath each affected row explaining whether it overrides Obsidian whenever the calendar is focused or only when an event is focused.
  - When recording a custom shortcut that overlaps an Obsidian hotkey, you'll be asked to confirm (**Use anyway** / **Replace & use**) or **Cancel**.
- **Reset:** click the reset icon (↺) on an overridden row to restore its default, or **Reset all** to clear every override.
- **Keyboard navigation inside `?`:** press `/` to focus search, `↑`/`↓` to move across rows, and `Esc` to clear a non-empty filter (or close when empty).

Only your overrides are persisted in `data.json`, so future default improvements apply cleanly to untouched shortcuts.

## Step-backward `Escape`

Pressing `Esc` always cancels or steps back one layer at a time:

1. **Inner popup / search filter:** closes an open dropdown (such as reminder presets) or clears a non-empty search box (toolbar search, Task Backlog search, or `?` modal filter).
2. **Focused input or control:** blurs the focused text box (Calendar Agent chat, search input, notes field, etc.), event, or cockpit control so calendar shortcuts work again immediately.
3. **Modal or overlay:** closes the active modal, menu, or compact cockpit overlay.

## When shortcuts are inactive

To guarantee shortcuts never steal typing or break overlays, the dispatcher and Alt-peek are disabled whenever:

- Focus or the event target is inside an `<input>` (other than checkbox/radio/button/range/etc.), `<textarea>`, `<select>`, `[contenteditable]`, or a CodeMirror editor (`.cm-editor`).
- An Obsidian modal (`.modal-container`), menu (`.menu`), suggestion popup (`.suggestion-container`), or open DatePicker (`.flatpickr-calendar.open`) is present.
- An IME composition (`isComposing`) is in progress.
- A different pane/leaf is active (works cleanly when both main and sidebar calendar views are open, and across popout windows).
- `Ctrl`, `Meta`, or `Alt` modifiers are held and don't match a binding — Obsidian global hotkeys pass through normally.

`AltGr` on Windows reports `Ctrl+Alt`; exact modifier matching ensures `AltGr` combinations never trigger `Alt+…` shortcuts.

## Working with events from the keyboard

1. Press `f` (or `Shift+J`/`Shift+K` or `Tab`) to focus an event. Focused events show a `:focus-visible` accent outline.
2. Cycle between visible events with `↓`/`↑` or `Shift+J`/`Shift+K`. Press `Esc` to unfocus the event.
3. Press `Enter` or `e` to open the event, `o` to open/create its linked note, or `x` to toggle completion on task events.
4. Press `Shift+F10` or the `Menu` key to open the event's full context menu (press again to close, or `1`–`9`/`0` to select an item directly).
5. Press `Delete` to delete the focused event through a confirmation modal (uses the exact same delete path as the context menu). Read-only, shadow, and ghost events are skipped. For recurring events, the dialog explicitly notes that only the selected occurrence will be deleted.
6. Use `Alt+↑/↓/←/→` to move or `Alt+Shift+↑/↓` to resize editable events. Read-only, shadow, and ghost events are skipped. Recurring events open the same reschedule dialog as drag-and-drop (the event snaps back visually until you confirm).

## Modal shortcuts (mouse-free editing)

### Create / Edit Event modal

Standard `Mod+…` and Linux/GTK-style `Alt+<key>` mnemonics work anywhere in the form (strict `Alt` without `Ctrl` keeps Windows `AltGr` safe):

| Shortcut | Action |
| --- | --- |
| `Mod+Enter` / `Mod+S` | Save event |
| `Mod+Shift+Backspace` / `Alt+Delete` | Delete event (when editing) |
| `Alt+A` | Toggle All day |
| `Alt+T` | Toggle Task |
| `Alt+X` | Toggle Completed |
| `Alt+O` | Open linked note |
| `Alt+J` | Join meeting link |
| `Alt+R` | Expand Advanced Options & focus Repeats (or collapse when inside) |
| `Alt+D` / `Alt+S` | Focus Date / Start Time |
| `Alt+C` / `Alt+G` / `Alt+L` / `Alt+N` / `Alt+M` | Focus Calendar / Category / Location / Description / Notification |

When **Show key mapping hints** is off, hold `Alt` inside the modal to peek at all badges immediately.

### Event Details modal

- `o` — Open linked note
- `j` — Join meeting
- `u` — Open location URL
- `s` — Toggle upcoming recurring series instances
- `q` / `Esc` — Close

### Confirm & Choice dialogs

- **Confirm modals** (e.g. Delete): auto-focus **Cancel** for destructive actions (and Confirm otherwise); press `Mod+Enter` to confirm.
- **Choice modals** (Recurring Delete / Reschedule): press `1`–`9` to choose an option immediately, or `↑`/`↓`/`j`/`k` to move focus and `Enter` to select.

## Cockpit keyboard navigation

- **Mini Calendar grid:** full roving `tabindex` — use `←`/`→`/`↑`/`↓` (±1 day / ±1 week), `PageUp`/`PageDown` (±1 month), `Home`/`End` (week start/end), `t` (today), and `Enter`/`Space` to jump.
- **Up Next cards:** focusable with `Tab`; press `Enter`/`Space` to jump to the event's date.

## Global hotkeys via Obsidian

Every action (except **New event** and **Quick add**, which already have dedicated commands) is mirrored as an Obsidian command palette entry (`Full Calendar: …`). You can bind global `Mod+…` hotkeys to them in **Settings → Hotkeys** — there is also a **Global hotkeys in Obsidian** button inside the `?` modal.

## Non-US keyboard layouts

Letters match the character printed on the key (`e.key`). For digits and core punctuation (`0–9`, `-`, `=`, `/`, `[`, `]`), the matcher also falls back to the physical key position (`e.code`). This ensures shortcuts like `Alt+1`–`Alt+4` work reliably on layouts such as Czech (where the number row produces `ě š č…`) or AZERTY, and with macOS `Option+digit`.

## Settings

Under **Settings → General → Keyboard shortcuts**:

- **Enable calendar keyboard shortcuts** — turns the view-scoped keyboard layer on or off. When turned off, the calendar falls back to basic fixed arrow-key navigation.
- **Show key mapping hints** — shows or hides dynamic CSS badges next to supported buttons. When off, hold `Alt` to peek.
- **Customize key mappings** — opens the searchable cheat sheet and remapper modal.

See also: [Commands and Shortcuts](../guides/commands-and-shortcuts.md) | [Interactions and Gestures](interactions.md) | [Display & Behavior Settings](../settings/fc_config.md)
