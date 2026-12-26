# Display & Behavior Settings

!!! abstract "Philosophy"
    Tune the visual experience and interaction logic of your calendar. These settings impact how time is represented and how you interact with the calendar grid.

![Settings screenshot](../../assets/settings/settings.png)

## Time & Dates

*   **24-Hour Time**: Toggle between AM/PM and 24h military time.

    !!! tip "System Locale & Environment Override"
        Many underlying date and time format properties (like 24-hour display and day/month/year order) are inherited directly from your operating system's locale settings via Obsidian.
        
        If you want to use the **English interface** but force **24-hour time** and the **day/month/year (DD/MM/YYYY)** formatting on Linux or macOS, you can launch Obsidian with the `LANG` environment variable set to `en_DK.UTF-8`:
        
        ```bash
        LANG=en_DK.UTF-8 obsidian
        ```
        
        For more details and community discussion on this setup, see [GitHub Issue #272, Comment 4529803759](https://github.com/obsidian-full-calendar-remastered/plugin-full-calendar/issues/272#issuecomment-4529803759).

*   **First Day of Week**: Choose which day (Sunday, Monday, etc.) starts your week view.

    ![Change First Day of Week](../../assets/settings/change-week-start.gif)

*   **Display Timezone**: Anchor the entire calendar to a specific timezone. Defaults to your system timezone. See [Timezone Support](../events/timezones.md).
*   **English Date Format**: When Obsidian is set to English, choose whether regional date formats follow your system/Obsidian language automatically (**Auto**, default) or are locked to **US English (`en-US`)** or **UK English (`en-GB`)**.
*   **Header Date Format**: Choose how dates appear in column headers (e.g., `Wed 4/9`, `Wed 9/4`). Set to **Auto** (default) to follow your resolved regional date format.

## View Constraints & Limits

These settings allow you to focus on your active hours and clean up the UI:

*   **Slot Min/Max Time**: Set the start and end of the visible day (e.g., `08:00` to `20:00`).
*   **Time Grid Slot Duration**: Set the interval of each grid row in week and day views. Defaults to **Default (30 min)** (no redundant override is stored in `data.json`, letting FullCalendar use its native 30-minute default). Other presets include `5 min`, `10 min`, `15 min`, `20 min`, and `1 hour`.
*   **Time Axis Label Interval**: Control how often hour/time labels appear along the vertical axis. Set to **Auto** (default) or choose a compatible multiple of the active slot duration.
*   **Drag and Selection Snap Interval**: Set the drag, resize, and selection snap step in week and day views. Set to **Match grid slot** (default) or choose a compatible divisor of the active slot duration (also used by keyboard move/resize shortcuts). Multi-day resource timelines are automatically guarded against sub-hour snap intervals.
*   **Show Weekends**: Toggle the visibility of Saturday and Sunday.
*   **Hidden Days**: Precisely hide specific days of the week (0=Sun, 1=Mon, etc.).
*   **All-day row (week/day views)**: Choose how the all-day event row is displayed in week and day time-grid views — **Capped (5 rows, +more)** (default), **Full (show all)**, or **Hidden**.
*   **Day Max Events**: In Month view, limit the number of events shown per day before showing a "+ more" link.
*   **Show Week Numbers**: Display week numbers in week, day, and month views (enabled by default; ISO week numbering applies automatically when week starts on Monday with `en-GB` / European locales). Clicking a week number jumps to that week when **Open daily note on date click** is enabled.

## Interaction & UI

*   **Click to Create Event (Month View)**: If enabled, clicking an empty date cell in month view immediately opens the [event creation modal](../events/manage.md).
*   **Keyboard shortcuts** (under **General**): Enable or disable view-scoped calendar shortcuts, toggle dynamic on-screen key mapping hints (with `Alt`-peek when off), and open the searchable remapper modal. See [Keyboard Shortcuts](../features/keyboard-shortcuts.md).
*   **Open daily note on date click**: Make calendar date labels act as daily-note links. See [Daily Note Calendar](../calendars/dailynote.md#navigation-to-daily-notes).
*   **Confirm before creating a daily note**: When a date link points to a note that does not exist yet, ask for confirmation before creating it. Disable to create missing daily notes silently. Available only while **Open daily note on date click** is enabled.
*   **Milestones and Progress**: Open the milestones page from Appearance to review read-only progress cards and unlock status. See [Milestones and Progress](../features/milestones.md).
*   **Initial View (Desktop/Mobile)**: Define which [view mode](../views/index.md) (e.g., `timeGridWeek`, `listMonth`) the plugin opens by default on different devices.
*   **Show Event in Status Bar**: Display the current or upcoming event in the Obsidian [status bar](../features/statusbar.md). See: [Status Bar Integration](../features/statusbar.md).
*   **Highlight Current/Next Event**: Visually emphasize the event happening now or starting soon.
*   **Dim Ended Events**: Automatically dim timed events after they end across day, week, list, and mobile agenda views (enabled by default). Status refreshes every 60 seconds; timed events with no explicit end time are treated as lasting 1 hour. Theme authors can customize the styling via `.ofc-event-ended` and `--ofc-ended-event-opacity`.
*   **Enable Live Preview Event Decoration**: Toggle Live Preview editor decorations on or off. Disabling this option completely turns off CodeMirror event pills and header cards, allowing you to edit raw markdown task items (`- [ ]`) and daily notes without visual replacement.
*   **Run & View Load Debug Benchmark**: Run an on-demand benchmark measuring startup, stage loading, and individual calendar provider execution timing. Opens a copyable report modal with zero ongoing background overhead.

## Global Overrides

*   **Business Hours**: Define your working hours and days. If enabled, non-business hours will be visually dimmed in the calendar grid.
*   **Background Events**: Enable or disable the rendering of background-style events (e.g., from ActivityWatch).

---

[Calendar Sources](sources.md) · [Advanced Categorization](categories.md) · [Back to Index](index.md)