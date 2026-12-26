# Parameter Reference

This page provides the complete technical specification of the parameters, filters, layout cascading, and custom styling rules available in the `fc-calendar` codeblock.

!!! tip "Looking for a Quickstart?"
    If you are new to code blocks or want simple copy-paste recipes, check out the **[Beginner Quickstart Guide](index.md#quickstart-embed-in-3-steps)**.

---

## Layout & View Config

These parameters control the appearance, density, and layout structure of the calendar and widgets:

| Parameter | Type | Allowed Values | Description | Cross-Link / Context |
|---|---|---|---|---|
| `type` / `widget` | `string` | `calendar`, `weather`, `analysis`, `backlog` | The strategy class to render (default: `calendar`). | [Widget Engine](../../architecture/views/embedded_widgets.md) |
| `view` | `string` | `dayGridMonth`, `dayGridMultiWeek`, `timeGridWeek`, `timeGridMultiDay`, `timeGrid3Days`, `timeGridDay`, `listWeek`, `listMulti`, `resourceTimelineDay`, `resourceTimelineWeek`, `resourceTimelineMulti` | The [FullCalendar view](../views/index.md) style to load. | [Timeline View](../views/timeline_view.md) |
| `duration` | `string` | `4w`, `5d`, `14d`, `1d`, `1w` (or `{ unit, count }`) | Shorthand span for rolling views. Automatically selects the matching multi-unit view when `view` is omitted or targets a single-unit family view. | [Workspaces](../views/workspaces.md) |
| `multiWeekCount` | `number` | `2` to `8` | Explicit week count for `dayGridMultiWeek` (default `4`). | [Workspaces](../views/workspaces.md) |
| `multiDayCount` | `number` | `2` to `7` | Explicit day count for `timeGridMultiDay` (default `3`). | [Workspaces](../views/workspaces.md) |
| `listSpan` | `object` | `{ unit: 'week' \| 'day', count: number }` | Explicit span for `listMulti` (`1–12` weeks or `1–60` days). | [Workspaces](../views/workspaces.md) |
| `timelineSpan` | `object` | `{ unit: 'week' \| 'day', count: number }` | Explicit span for `resourceTimelineMulti` (`1–12` weeks or `1–31` days). | [Timeline View](../views/timeline_view.md) |
| `height` | `string` | `400px`, `100%`, `fit` | Visual height. `fit` collapses/expands the widget dynamically. | [Sizing Engine](../../architecture/views/embedded_widgets.md) |
| `width` | `string` | `100%`, `350px` | Visual width. Columns stack vertically on screens <= 600px. | [Mobile Layouts](#architecture-performance) |
| `defaultDate` | `string` | `auto`, `today`, `tomorrow`, `yesterday`, `thisWeek`, `nextWeek`, `thisMonth`, `+1d`, `-2w`, `YYYY-MM-DD` | Reference date (`firstDay`-aligned for week anchors). `auto` checks for the active [Daily Note](../calendars/dailynote.md). | [Time Engine](../../architecture/system/interop.md) |
| `header` | `boolean` | `true`, `false` | Hides both top and bottom navigation bars. | [Display Settings](../settings/fc_config.md) |
| `zoomLevel` | `number` | `0` to `4` | Density multiplier for the timeline timeslots. | [Zoom Settings](../settings/fc_config.md) |
| `slotDuration` | `string` | `00:15:00`, `00:30:00` | Custom agenda row time block size. | [Display Settings](../settings/fc_config.md#view-constraints-limits) |
| `slotLabelInterval` | `string` | `01:00:00`, `02:00:00`, `auto` | Grid line label occurrence frequency. Use `"auto"` to override a custom global value back to Auto. | [Display Settings](../settings/fc_config.md#view-constraints-limits) |
| `snapDuration` | `string` | `00:05:00`, `00:15:00`, `auto` | Drag, resize, and selection snap interval (must evenly divide `slotDuration`). Use `"auto"` to override a custom global value back to Match grid slot. | [Display Settings](../settings/fc_config.md#view-constraints-limits) |
| `slotMinTime` | `string` | `06:00:00`, `08:00:00` | First visible time slot in the calendar. | [Display Settings](../settings/fc_config.md) |
| `slotMaxTime` | `string` | `22:00:00`, `23:00:00` | Last visible time slot in the calendar. | [Display Settings](../settings/fc_config.md) |
| `allDaySlot` | `boolean` | `true`, `false` | Shows or hides the all-day event row in week/day time-grid views. | [Display Settings](../settings/fc_config.md) |
| `allDaySlotMode` | `string` | `capped`, `full`, `hidden` | Controls the week/day all-day row display mode (default: `capped`): `capped` limits to 5 rows with `+more`, `full` shows all all-day events, and `hidden` hides the row (equivalent to `allDaySlot: false`). | [Display Settings](../settings/fc_config.md) |
| `weekNumbers` | `boolean` | `true`, `false` | Shows or hides week numbers in week, day, and month views. | [Display Settings](../settings/fc_config.md#view-constraints-limits) |
| `dimEndedEvents` | `boolean` | `true`, `false` | Dims timed events after they have ended. | [Display Settings](../settings/fc_config.md#interaction-ui) |
| `weather` | `boolean` | `true`, `false` | Displays weather forecast icons inline. | [Weather Forecasts](../features/weather.md) |
| `inheritFilters` | `boolean` | `true`, `false` | Toggles parent-to-child filter cascading. | [Dashboard Layouts](#dashboard-layouts-inheritance) |

---

## Query Filters

These parameters query the [Event Cache](../../architecture/system/eventcache.md) to dynamically select which events are displayed:

| Parameter | Type | Description | Cross-Link |
|---|---|---|---|
| `calendars` | `string[]` | Specific calendar source IDs or user-configured names. | [Sources Configuration](../settings/sources.md) |
| `categories` | `string[]` | Filter events matching specific high-level category names. | [Category Settings](../settings/categories.md) |
| `completed` | `boolean` | Filter checklist tasks by status (`true` = completed, `false` = open). | [Tasks Integration](../calendars/tasks-plugin-integration.md) |
| `isTask` | `boolean` | If `true`, includes checklist tasks only. If `false`, includes standard events only. | [Task Backlog](../features/tasks-backlog.md) |
| `tagFilter` | `string` | Filters by tag string matching (e.g. `#work` or `project-blue`). | [Local Note Calendars](../calendars/local.md) |
| `pathFilter` | `string` | Limits events to notes residing under a specific subfolder path. | [Event Linked Notes](../features/event-linked-notes.md) |
| `textSearch` | `string` | Substring match against titles, descriptions, and inline notes. | [Interactions & Gestures](../features/interactions.md) |
| `titleFilter` | `string` | Regex-friendly substring filter matching event titles. | [NLP Smart Matching](../features/nlp.md) |
| `startOffset` | `string` | Relative start date sliding range offset (e.g., `-7d`, `-1m`). | [Relative Offsets](#relative-date-offsets) |
| `endOffset` | `string` | Relative end date sliding range offset (e.g., `+7d`, `+2w`). | [Relative Offsets](#relative-date-offsets) |

---

## Sorting Engine

Applied to list, agenda, and timeline views:

| Parameter | Type | Allowed Values | Description | Cross-Link |
|---|---|---|---|---|
| `sortBy` | `string` | `start`, `end`, `title`, `category`, `priority` | Field to sort events. | [Sorting Engine](../../architecture/system/event-filtering-sorting.md) |
| `sortOrder` | `string` | `asc`, `desc` | Ordering direction (default: `asc`). | [Workspace Settings](../settings/workspaces.md) |

---

## Relative Date Offsets

Offsets calculate relative windows relative to the `defaultDate`. Supported units:
*   `d`: Days
*   `w`: Weeks
*   `m`: Months
*   `y`: Years

!!! example "Relative Range Configurations"
    === "Weekly Window"
        Show a bi-weekly window centered around the active note:
        ```yaml
        defaultDate: auto
        startOffset: -7d
        endOffset: +7d
        ```
    === "Monthly Planner"
        Show events from the beginning of this month up to the next two months:
        ```yaml
        defaultDate: today
        startOffset: -0m
        endOffset: +2m
        ```

---

## Dashboard Layouts & Inheritance

You can combine multiple widgets inside a single codeblock by defining a `layout` object with an `orientation` (`horizontal` or `vertical`) and an array of `views`:

*   **Filter Cascading**: Child views automatically inherit all parent query settings when `inheritFilters` is `true` (default). Individual views can override specific parameters.
*   **Selective Rolling Span Cascading**: Top-level `duration` and rolling span fields (`multiWeekCount`, `multiDayCount`, `listSpan`, `timelineSpan`) only cascade to child views that match that rolling view (or omit `view`), so explicit single-unit child views (such as `timeGridWeek`, `listWeek`, or `resourceTimelineWeek`) stay unchanged.
*   **Inheritance Override**: To isolate a child view from parent settings entirely, set `inheritFilters: false` directly on that view.

---

## Scoped Custom Styling (`styles`)

Local custom styles can be specified under the `styles` property. They are safely applied as inline custom properties to prevent leakage:

*   `--fc-event-bg-color`: Event background color (e.g. `"#7b2cbf"`).
*   `--fc-event-border-color`: Event border color (e.g. `"#9d4edd"`).
*   `--fc-event-text-color`: Text color inside event blocks (e.g. `"#ffffff"`).
*   `--fc-border-color`: Grid line color (e.g. `rgba(255,255,255,0.1)`).
*   `--fc-today-bg-color`: Today's cell background highlight (e.g. `rgba(123,44,191,0.05)`).
*   `fontSize`: Font size inside the widget (e.g. `"12px"`).
*   `borderRadius`: Corner roundness of event blocks (e.g. `"6px"`).

---

## Architecture & Performance

*   **Lazy Rendering**: An [IntersectionObserver](../../architecture/system/performance.md) defers rendering until the container is within `100px` of the viewport.
*   **Dynamic Resize**: A root [ResizeObserver](../../architecture/views/embedded_widgets.md) listens to pane resizing and panel splitting to reflow widget dimensions automatically.
*   **Mobile Responsiveness**: Horizontal columns automatically stack vertically when screen width is <= 600px.
---

[Overview](index.md) · [Deep Dive Parameter Specs](deep_dive.md) · [Dashboard Showcase](showcase.md) · [Widget Architecture](../../architecture/views/embedded_widgets.md)
