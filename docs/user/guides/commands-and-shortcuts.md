# Commands and Shortcuts

This page lists user-facing commands and high-value shortcuts.

## Command Palette Commands

Open command palette with Ctrl/Cmd + P and search for these commands:

- **`Full Calendar: New Event`** — The **[Natural Language Orchestrator](../features/nlp.md)**. Use this for almost everything: creating events, navigating views, and syncing data.
- `Full Calendar: Open Calendar` — opens the main [Calendar View](../views/index.md)
- `Full Calendar: Open in sidebar` — opens the [Sidebar View](../views/index.md)
- `Full Calendar: Reset Event Cache` — performs a deep reload (see [Data Integrity](../reference/data_integrity.md))
- `Full Calendar: Revalidate remote calendars` — refreshes [Remote Sources](../calendars/index.md)
- `Full Calendar: Open Chrono Analyser (Desktop Only)` — launches the [Chrono Analyser](../chrono_analyser/introduction.md)

Conditional command:

- `Open tasks backlog` (appears when a [Tasks provider](../calendars/tasks-plugin-integration.md) is configured)

## Shortcuts and Fast Actions

Full Calendar includes a configurable, keyboard-first shortcut layer with dynamic on-screen key hints and a conflict-safe remapper. See **[Keyboard Shortcuts](../features/keyboard-shortcuts.md)** for the full table and customization guide.

Highlights:

- `?`: open the searchable **Keyboard shortcuts** cheat sheet and remapper.
- `←` / `→` (or `k` / `j`): fine step (`<` / `>`); `Shift` + `←` / `→`: coarse jump (`<<` / `>>`). Configurable when keyboard shortcuts are enabled.
- `t`: go to today; `g`: go to date menu; `d` / `w` / `m` / `a`: switch views; `=` / `-`: zoom time grid.
- `/`: focus toolbar event search; `Shift+W`: switch workspace; `[`: toggle left cockpit; `i`: focus Calendar Agent.
- `c` / `n`: new event; `q`: quick add (NLP); `f`: focus first event; `e` / `Enter`: open; `Shift+F10` / `Menu`: context menu; `Delete`: confirm delete; `Alt+arrows` / `Alt+Shift+↑/↓`: move or resize editable events.
- `Shift+H`: toggle key mapping hints (or hold `Alt` briefly to peek when hints are hidden).
- Shortcuts never fire while typing in text fields/editors or when modals, menus, or date pickers are open.
- Every keyboard action is also mirrored as an Obsidian command (`Full Calendar: …`) so you can bind global `Mod+…` hotkeys in **Settings → Hotkeys** (New Event and FCR Command reuse their existing commands).
- Ctrl/Cmd + click on an event: [open the event's source note](../events/manage.md).
- Ctrl/Cmd + mouse wheel: [zoom time grid](../views/index.md) in supported calendar views.
- Right-click on an event: open [event context menu](../events/hover_context.md).
- Right-click on date/view area: open [date navigation](../views/index.md) context menu.

## Where this behavior comes from

These interactions are defined in the calendar view implementation and command registration.  
See [Interactions and Gestures](../features/interactions.md)  |   [Event Management](../events/manage.md)  | [Troubleshooting](troubleshooting.md)  
