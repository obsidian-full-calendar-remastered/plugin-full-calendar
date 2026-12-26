# Calendar Workspaces

Workspaces allow you to save and switch between customized calendar setups. A workspace captures your current calendar configuration so you can quickly jump between different contexts like Planning, Personal, or Team.

---

## What is Saved in a Workspace

- **Calendar Sources**: Selected calendars (e.g. [Local Folder](../calendars/local.md), [Daily Notes](../calendars/dailynote.md), [Journals](../calendars/journals.md), [CalDAV](../calendars/caldav.md), [Google Calendar](../calendars/gcal.md)).
- **Default Calendar**: Which calendar is pre-selected when creating an event while using this workspace.
- **Filters**: [Category overrides](../events/categories.md), tasks visibility, and all‑day event toggles.
- **Display Options**: View type (Month, Week, Day, List, [Timeline](timeline_view.md), or **Rolling Multi-Unit Views** such as Multi-Week, Multi-Day, Multi-List, and Timeline Custom Span), week start day, and time grid settings.
- **Default Date**: The start date loaded by default—supports relative date anchors (`today`, `tomorrow`, `yesterday`, `thisWeek`, `nextWeek`, `thisMonth`), sliding offsets (`+1d`, `-1w`), or absolute ISO dates (`YYYY-MM-DD`) via preset suggestions and an interactive calendar picker with a Reset-to-Today button. `thisWeek` and `nextWeek` align to the workspace or calendar **Start Week On** (`firstDay`) setting in the configured display timezone.

---

## Creating and Managing Workspaces

1. Configure the calendar view to your liking (enable sources, choose filters, set options).
2. Click the workspace switcher in the header and choose **Save as Workspace**.
3. Provide a name (e.g., "Planning", "Deep Work").
4. Select it from the workspace switcher dropdown in the header to load it instantly.

### Workspace Default Open Date

Each workspace can specify a relative or fixed date anchor to jump to whenever the workspace is activated:

- **Relative Date Anchors & Sliding Offsets**: Enter dynamic keywords (`today`, `tomorrow`, `yesterday`, `thisWeek`, `thisMonth`) or sliding offsets (`+1d`, `-1w`, `+1m`, `-1y`) so your workspace always opens on a rolling planning window. Preset suggestions are offered inline via a native autocomplete list.
- **Interactive Calendar Picker & ISO Dates**: Pick a fixed project kickoff, exam week, or milestone date (`YYYY-MM-DD`) directly from the built-in calendar popover button.
- **Reset to Today**: Click the **Reset to Today** button to immediately revert the workspace to open on today's current date.
- **Dynamic View Alignment**: When switching workspaces, Full Calendar resolves the configured anchor dynamically and smoothly navigates to the target date while honoring the workspace's custom view type (Month, Week, Day, Timeline).

### Workspace Default Calendar

Each workspace can designate its own default calendar for new events:

- **Targeted Creation:** When creating an event via slot-click or [FCR Command](../features/nlp.md) while inside the workspace, the creation modal pre-selects that calendar.
- **Visibility Protection:** If the configured default calendar is excluded by the workspace's **Visible Calendars** list, Full Calendar safely skips it and falls back to the first visible writable source so new events never land in an invisible calendar.
- **Global Inheritance:** Leaving this option set to *Use global default* inherits the [global default calendar](../settings/sources.md#global-source-settings).

> [!TIP]
> You can set a **Default Workspace** in the plugin settings to load your favorite configuration automatically on startup.

---

## Advanced Bases Filtering

For power users, workspaces can be integrated with Obsidian **Bases** query files. Point a workspace to a `.base` file, and Full Calendar will dynamically filter event notes and override layout settings.

### Setting Up Bases Integration

1. Go to **Settings** → **Organization** → **Workspaces**.
2. Click **Edit** on your chosen workspace.
3. In the **Bases Query Path** field, enter the relative path to your `.base` file (e.g., `queries/planning.base`).
4. Click **Save**.

---

## The `.base` File Structure

A `.base` file is a YAML document with two optional top-level sections: `filters` and `settings`.

```yaml
filters:
  # Advanced logical event filters
  and:
    - 'file.inFolder("Projects/Phoenix")'
    - 'file.hasTag("meeting")'
    - 'priority >= 3'
settings:
  # Workspace layout and view overrides
  slotMinTime: "08:00"
  slotMaxTime: "18:00"
  weekends: false
```

### 1. Filters Syntax (`filters`)

Filters are evaluated against each calendar event file in your vault. They support nesting using logical operators:

| Operator | Description | Example |
| :--- | :--- | :--- |
| `and` | All nested conditions must evaluate to `true` | `and: [ 'file.ext == "md"', 'priority > 2' ]` |
| `or` | At least one nested condition must evaluate to `true` | `or: [ 'file.hasTag("work")', 'file.hasTag("urgent")' ]` |
| `not` / `!` | Negates nested blocks (`not`) or individual statements (`!`) | `not: [ 'status == "completed"' ]` or `'!file.hasTag("archive")'` |

#### Built-in File Properties
- **Tags**: `file.hasTag("tag_name")` checks if the note contains the tag (with or without `#`, single or double quotes) and matches hierarchical nested tags (e.g. `file.hasTag("work")` matches `#work/project`).
- **Folders**: `file.inFolder("folder/path")` checks if the note path starts with the normalized directory.
- **Extension**: `file.ext == "md"` (or `!=`) checks the file extension.

#### Context Variables
You can filter events based on calendar and category properties provided at runtime (`==`, `=`, or `!=`):
- `file.calendarId == "id"` (e.g. `file.calendarId == "local_1"`)
- `file.calendarName == "name"` (e.g. `file.calendarName == "Personal"`)
- `file.category == "category"` (e.g. `file.category == "Wellness"`)
- `file.subCategory == "subCategory"` (e.g. `file.subCategory == "Gym"`)

#### Frontmatter Metadata Properties
You can filter by any custom YAML frontmatter property:
- **Existence check**: Specify the property name alone (e.g. `status` or `priority`), or negate with `!priority`.
- **Equality & inequality comparisons** (`==`, `=`, `!=`): Compares string (single- or double-quoted), number, or boolean values.
  - `status == "done"` / `status != 'archived'` (String)
  - `isTask == true` (Boolean)
  - `priority == 3` (Number)
- **Numeric comparisons** (`>`, `<`, `>=`, `<=`): Only match valid numeric values (`null`, empty strings, and booleans are not coerced to `0`).
  - `priority > 3`
  - `difficulty <= 2`

---

### 2. Workspace & View Overrides (`settings`)

You can customize almost all [Full Calendar Configuration](../settings/fc_config.md) options per workspace by adding them to the `settings:` block inside your `.base` file:

#### View Configuration
- `defaultView`: Override `desktop` and/or `mobile` initial view (e.g., `{ desktop: "dayGridMultiWeek" }`). Partial overrides preserve the other platform's workspace default.
- `defaultDate`: Override initial date anchor (`today`, `thisWeek`, `nextWeek`, `thisMonth`, `+1d`, or `YYYY-MM-DD`).
- `multiWeekCount`: Week count (`2–8`) for `dayGridMultiWeek`.
- `multiDayCount`: Day count (`2–7`) for `timeGridMultiDay`.
- `listSpan`: Custom span object (`{ unit: "week" | "day", count: number }`) for `listMulti` (`1–12w` or `1–60d`).
- `timelineSpan`: Custom span object (`{ unit: "week" | "day", count: number }`) for `resourceTimelineMulti` (`1–12w` or `1–31d`).
- `firstDay`: Starts the week on a specific day (`0` for Sunday, `1` for Monday, etc.).
- `timeFormat24h`: Toggle 24-hour time format (`true` / `false`).
- `displayTimezone`: Set a custom timezone (e.g., `America/New_York`).
- `clickToCreateEventFromMonthView`: Toggle creating events directly by clicking month slots.

#### Time & Slot Settings
- `slotMinTime`: Earliest time to display in day/week views (e.g., `"06:00"`).
- `slotMaxTime`: Latest time to display in day/week views (e.g., `"22:00"`).
- `slotDuration`: Grid slot duration (e.g., `"00:30:00"`).
- `slotLabelInterval`: Label interval (e.g., `"01:00:00"`).
- `snapDuration`: Drag, resize, and selection snap interval (e.g., `"00:15:00"`). Must evenly divide `slotDuration`.
- `allDaySlot`: Show/hide all-day event row (`true` / `false`).
- `allDaySlotMode`: Display mode for the week/day all-day row (`"capped"`, `"full"`, or `"hidden"`; default `"capped"`). `"capped"` limits the row to 5 rows with `+more`; `"hidden"` hides it (same as `allDaySlot: false`).

#### Layout & Appearance
- `weekends`: Show/hide weekends (`true` / `false`).
- `weekNumbers`: Show/hide week numbers (`true` / `false`).
- `dimEndedEvents`: Dim timed events once they have ended (`true` / `false`).
- `hiddenDays`: Hide specific days (e.g., `[0, 6]` to hide weekends).
- `dayMaxEvents`: Max events displayed per day in month view (e.g., `3`, or `true` for unlimited).
- `enableBackgroundEvents`: Show/hide background events (`true` / `false`).
- `showEventInStatusBar`: Show currently active event in Obsidian status bar (`true` / `false`).
- `highlightCurrentOrNextEvent`: Highlight the current active event (`true` / `false`).
- `categorySettings`: Custom category color palette overrides:
  ```yaml
  categorySettings:
    - name: Work
      color: "#ff0000"
    - name: Wellness
      color: "#00ff00"
  ```
- `weatherHide`: Hide the weather widget for this workspace (`true` / `false`).

---

## Under the Hood

> [!NOTE]
> **Performance Optimization**
>
> To ensure instantaneous workspace switching, the workspace's `.base` file is parsed asynchronously when you open the calendar or switch workspaces. The parsed filter tree is cached in memory, ensuring that even with thousands of events, filtering remains fast and layout settings apply without lag.

## Troubleshooting

See the **[Central Troubleshooting Guide](../guides/troubleshooting.md#workspaces)** for help with missing events, category coloring overrides, or YAML formatting issues.
