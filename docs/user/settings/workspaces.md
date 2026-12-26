# Workspaces Settings

!!! abstract "Philosophy"
    Create focused planning environments. Workspaces allow you to save sets of visible calendars, category filters, and view overrides that you can switch between instantly.

## Managing Workspaces

Access these settings in **Settings → Organization → Workspaces**.

*   **Active Workspace**: Choose which workspace is currently active. Selecting `None` reverts to your global default settings.
*   **Workspace List**: Add, rename, or delete workspace profiles.

## Workspace Configuration Overrides

Each workspace can store its own set of display and filtering rules:

*   **View Defaults**: Set a specific initial view (Desktop/Mobile) and default date (e.g., `today`, `thisWeek`, `nextWeek`, `thisMonth`, `+1d`) for when this workspace is activated. Selecting a rolling multi-unit view reveals contextual span controls:
    *   **Multi-Week (`dayGridMultiWeek`)**: Display `2–8` consecutive weeks (default `4`), sliding 1 week or jumping a full span at a time.
    *   **Multi-Day (`timeGridMultiDay`)**: Display `2–7` rolling days (default `3`), sliding 1 day or jumping a full span at a time.
    *   **Multi-List (`listMulti`)**: Display `1–12` weeks or `1–60` days in list format.
    *   **Timeline Custom Span (`resourceTimelineMulti`)**: Display `1–12` weeks or `1–31` days in Timeline format (requires [Advanced Categorization](categories.md)).
    *   To keep the calendar toolbar uncluttered, the `Views ▾` menu keeps its standard 4 views (`Month`, `Week`/`3 Days`, `Day`, `List`) by default and surfaces configured rolling views dynamically when active in the current workspace.
*   **Visible Calendars**: Choose a subset of your [Calendar Sources](sources.md) to display.
*   **Default Calendar**: Override which calendar is pre-selected when creating an event in this workspace. Defaults to *Use global default*, which falls back to the [global setting](sources.md#global-source-settings). A calendar hidden by **Visible Calendars** is skipped, so new events never land somewhere this workspace cannot show them.
*   **Category Filtering**: 
    *   **Show Only**: Display only events matching the selected categories.
    *   **Hide**: Display all events *except* those matching the selected categories.
*   <span id="title-filtering"></span>**Title Filtering**: Hide or show-only events matching title patterns (one per line) within this workspace, independent of Advanced Categorization (when active, matching events are also excluded from the Calendar Sidebar and Status Bar):

    | Pattern Syntax | Matching Behavior | Example |
    | :--- | :--- | :--- |
    | Plain text | Exact case-insensitive title match | `Office` |
    | Wildcard (`*`) | Case-insensitive glob match | `*Working Location*`, `OOO*` |
    | Regex (`/body/flags`) | Regular expression (`g`/`y`/`d` flags stripped) | `/^Standup\b/i` |

*   **Business Hours Override**: Define custom business hours specific to this planning context.
*   **View Constraints**: Override global `slotMinTime`, `slotMaxTime`, `slotDuration`, `slotLabelInterval`, `snapDuration`, `weekNumbers`, `dimEndedEvents`, and header formats. Leave slot label interval or snap duration unset to inherit global settings, or explicitly select **Auto** / **Match grid slot** to override a custom global value for this workspace.

## UI Integration

*   **Command Palette**: Use the command [`Full Calendar: Switch Workspace`](../guides/commands-and-shortcuts.md) to jump between profiles without opening settings.
*   **FCR Command**: Trigger workspace switches via [natural language](../features/nlp.md) (e.g., `switch to Work workspace`).

---

[Advanced Categorization](categories.md) · [Reminders](reminders.md) · [Back to Index](index.md)
