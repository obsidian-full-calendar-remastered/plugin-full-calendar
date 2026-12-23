# What's New in Full Calendar (Remastered)

This page highlights the latest **major features and improvements** to help you get the most out of the plugin.  
For a detailed version-by-version breakdown, see the [Changelog](changelog.md).

## ⌨️ Keyboard-First Navigation & Key Mapping Hints

Drive nearly every calendar control, view switch, cockpit panel, and event action directly from the keyboard — without memorizing bindings or cluttering the UI.

- **Single-Key, Modifier & Sequence Shortcuts:** Use Google Calendar–style defaults (`t` today, `d`/`w`/`m`/`a` views, `/` search, `Shift+W` workspace, `[` cockpit, `i` Calendar Agent, `Alt+arrows` to move events, `Delete` to confirm delete) or remap anything to single chords or 2-key sequences.
- **Dynamic On-Screen Key Hints & Alt-Peek:** Compact CSS badges appear next to supported buttons and update immediately when you remap. Hide them with `Shift+H` or the setting toggle — and hold `Alt` briefly anytime to peek.
- **Searchable Remapper (`?`):** Press `?` in the calendar view to filter actions, record new shortcuts with conflict detection (including sequence prefixes), reset one or all, or jump straight to Obsidian's global Hotkeys.
- **Typing-Safe & Layout-Aware:** Never fires inside inputs, editors, modals, menus, date pickers, or IME composition. Uses physical `e.code` fallback for non-US layouts (e.g. Czech number row) and safely ignores Windows `AltGr`.
- **Command Palette Mirroring:** Actions are exposed as Obsidian commands so you can bind global `Mod+…` hotkeys in **Settings → Hotkeys**.

➡️ Learn more about **[Keyboard Shortcuts](user/features/keyboard-shortcuts.md)**.

---

## 🤖 Calendar Agent (Managed AI & BYOK)

Chat with your schedule, analyze your time, and review AI-proposed edits directly on your calendar grid. The agent never reads your vault notes, and every calendar change requires your approval.

- **Managed AI or Free BYOK:** Start with a signup-free **1,000,000-credit trial** (or optional Pro/Power plans) on our Zero Data Retention EU gateway, or use your own API key (**BYOK**) with OpenAI, OpenRouter, Groq, DeepSeek, Ollama, or LM Studio.
- **Visual Ghost Cards & Review HUD:** Preview AI-suggested new events, moves (with origin/destination highlights), edits, and deletions right on the grid with 1-click `✓` / `✕` buttons, diff popovers, and bulk **Approve/Reject All**.
- **Synced Across Views:** Live streaming responses and step traces stay in sync across the Left Cockpit HUD, Right Sidebar, and Command Modal, with tamper-proof approval cards.
- **Inline Chrono, Weather, Docs & Web Import:** View [Chrono Analyser](user/chrono_analyser/introduction.md) charts and weather forecasts in chat, search plugin docs offline, or turn public web schedules into batch event checklists.
- **Private by Design:** Your API keys and tokens stay in your OS keychain, and chat logs stay inside `.obsidian/plugins/full-calendar-remastered/agent/`.

➡️ Learn more about **[Calendar Agent](user/features/agent.md)**.

---

## 🚀 Calendar Cockpit (Left Command Panel)

Turn wide desktop screens into a collapsible command panel next to your main calendar.

- **Mini Month Navigator:** Always-visible 7×6 month picker with event activity dots and two-way date sync.
- **Up Next & Hourly Weather:** 24-hour upcoming event list with live countdown badges (`Now`, `in 15m`) and hourly weather warnings.
- **Drag-to-Grid Task Backlog:** Drag unscheduled tasks from the left panel straight onto time slots to schedule them.
- **Collapsible Resizer:** Drag to resize between 200px and 520px, or double-click the divider to collapse and reopen.

➡️ Learn more about **[Calendar Cockpit](user/views/calendar-cockpit.md)**.

---

## 📔 First-Class Journals Calendar Provider

Use the **Obsidian Journals** community plugin alongside core Daily Notes.

- **Multiple Journals:** Add separate Day journals (e.g., Work, Personal) as their own calendar sources with custom headings and colors.
- **Journals 3.2+ & 2.x Support:** Uses the official Journals 3.2+ API (with automatic rename tracking and heading discovery) and falls back cleanly for 2.x.
- **No Empty Files:** Only creates journal notes (using your Journals template and date format) when you actually add events.

➡️ Learn more about **[Journals Calendar](user/calendars/journals.md)**.

---

## 🗓️ Dedicated CalDAV Tasks (VTODO) & Two-Way Sync

Manage CalDAV events and `VTODO` tasks across iCloud, Fastmail, Nextcloud, and self-hosted servers with full two-way sync.

- **Separate Task Collections:** Add `VTODO` task lists separately from appointment calendars while keeping server properties and alarms intact.
- **Task Backlog Integration:** Undated CalDAV tasks appear in the [Task Backlog](user/features/tasks-backlog.md) for drag-and-drop scheduling.
- **Safe Sync & Validation:** Checks calendar URLs with `PROPFIND` during setup and uses ETag headers so you do not overwrite changes from other devices.

➡️ Learn more about **[CalDAV Tasks](user/calendars/caldav-tasks.md)** and **[CalDAV Calendar](user/calendars/caldav.md)**.

---

## 🌍 Availability Sharing & ICS Export Filters

Share when you are free without exposing private event details, and export filtered `.ics` files.

- **Markdown & Secret Gist Sharing:** Save a free/busy summary note in your vault or publish an anonymous GitHub Gist web link.
- **Range & Time Filters:** Filter exports by date range, daily hours, weekends, all-day events, and categories.

➡️ Learn more about **[Availability Sharing](user/features/availability.md)** and **[ICS Export](user/features/ics-export.md)**.

---

## 📱 Mobile & Narrow Layout Experience

Use your calendar comfortably on phones, tablets, and narrow Obsidian panes.

- **Compact Month & Dots:** Shows up to 4 colored dots per day (`+` for overflow) and prevents narrow panes from collapsing to 0px.
- **Day-by-Day Mobile Agenda:** Browse your schedule day by day with a quick `+` button to create events.
- **Pinch-to-Zoom & Clean Toolbars:** Pinch to zoom time-grid views, switch layouts from the More menu, and auto-collapse Cockpit overlays on small screens.

➡️ Learn more about **[Mobile Navigation](user/features/interactions.md#mobile-navigation)**.

---

## ✅ Google Tasks Integration

Manage tasks right next to your events with built-in **Google Tasks** support.

- **Two-Way Sync:** Schedule, move, and complete Google Tasks directly from Full Calendar.
- **Works with Task Backlog:** Undated Google Tasks show up in the [Task Backlog](user/features/tasks-backlog.md) for drag-and-drop planning.
- **Same Google Account:** Keeps merged OAuth permissions so Google Calendar and Google Tasks work together on one login.

➡️ Learn more about **[Google Tasks](user/calendars/gtasks.md)**.

---

## 🎉 Holidays Calendar

See regional holidays directly on your calendar so you can plan around them.

- **Regional Holiday Feeds:** Add local holiday observances across month, week, and day views.
- **Works Like Any Calendar:** Toggle and filter holiday calendars alongside your other sources.

➡️ Learn more about **[Holidays Calendar](user/calendars/holidays.md)**.

---

## 🧩 Embedded Calendars & Widgets

Put interactive calendars and widgets directly inside your Obsidian notes and dashboards.

- **In-Note Embeds:** Render `fc-calendar` blocks, weather, backlog, and analytics inside any markdown note.
- **Custom Time Ranges:** Set `slotMinTime`, `slotMaxTime`, and view layouts with isolated CSS so events line up accurately.

➡️ Learn more about **[Embedded Calendars](user/embeds/index.md)**.

---

## 🌤️ Weather Forecast Integration

See live Open-Meteo weather forecasts inside your daily, weekly, and monthly views.

- **No API Key Needed:** Type any city or region in settings to look up coordinates automatically.
- **Built Into Views:** Shows weather emojis, temperatures, and forecasts in Day/Week headers and compact emojis in Month cells.
- **Fast View Switching:** Keeps forecasts in memory so switching dates or views stays instant.

➡️ Learn more about **[Weather Forecast Integration](user/features/weather.md)**.

---

## 📋 Unified Task Backlog

View and schedule unscheduled tasks from all your sources in one sidebar panel.

- **All Your Tasks in One Place:** Combines Obsidian Tasks, CalDAV `VTODO`, and Google Tasks in a single list.
- **Drag-and-Drop Scheduling:** Drag tasks onto timed or all-day slots (or drag back to unschedule) with Obsidian Tasks global query filtering.
- **Quick Create & Linked Notes:** Create remote tasks from the backlog or open a linked note for any task in one click.

➡️ Learn more about **[Task Backlog](user/features/tasks-backlog.md)**.

---

## 🔗 Event Linked Notes

Link dedicated Obsidian notes to your local and remote calendar events (Google, CalDAV, ICS, Outlook).

- **Automatic Note Linking:** Tracks event-to-note links using `fc-event-uid` and `fc-calendar-id` frontmatter and updates right away when you change folder settings.
- **Custom Note Templates:** Set target folders and note templates per calendar while keeping your existing frontmatter intact.
- **Quick Access:** Create or open linked notes from the event modal, hover preview, or right-click menu.

➡️ Learn more about **[Event Linked Notes](user/features/event-linked-notes.md)**.

---

## 🚀 NLP & Milestones System

Full Calendar now features an advanced Natural Language Processing (NLP) engine for smarter event parsing, along with a brand new Milestones system to track and reward your productivity achievements. We've also deeply integrated TaskNotes to keep your workflows seamless.

➡️ Learn more about **[NLP](user/features/nlp.md)**, **[Milestones](user/features/milestones.md)**, and **[TaskNotes](user/calendars/tasknotes.md)**.

---

## 📧 Outlook Integration

You can now synchronize your Outlook calendars directly into Obsidian. This integration comes with full recurrence support and improved metadata/frontmatter handling.

➡️ Learn more about **[Outlook Integration](user/calendars/outlook.md)**.

---

## 📡 ActivityWatch Sync

ActivityWatch now has a dedicated sync engine that can turn local activity data into calendar blocks with continuity-aware updates, auto-sync scheduling, and dynamic title templating. 

➡️ Learn more about **[ActivityWatch Sync](user/calendars/activitywatch.md)**.

---

## 🌐 Multi-Language Support

Full Calendar now supports multiple languages! The UI will automatically switch based on your Obsidian language setting. Developers can contribute new translations using the i18n system with type-safe keys. 

➡️ Learn more about [i18n documentation](user/features/i18n.md).

---

## ✔️ Tasks Integration Reimagined

The integration with the **Obsidian Tasks plugin** has been completely overhauled for maximum performance and reliability. It's now faster, safer, and more intuitive than ever.

- **Live Sync with Tasks Cache:** No more slow vault scans. The calendar now syncs directly with the Tasks plugin's live cache for instant updates.
- **Surgical Edits:** Modifying a task (e.g., scheduling or completing it) no longer rewrites the entire line. The plugin surgically updates only the necessary parts, preserving your custom metadata like links, tags, and comments.
- **Robust Drag-and-Drop:** Drag tasks from the backlog or between dates with confidence. The new provider ensures that scheduling is reliable and predictable.
- **Seamless Experience:** Create, update, and complete tasks directly from the calendar. All changes are powered by the Tasks plugin's own engine for data integrity.

➡️ Learn more about [Tasks Integration](user/calendars/tasks-plugin-integration.md).

---

## 🔔 Event Reminder System

Never miss an important meeting again! The new **[Event Reminder System](user/features/reminders.md)** brings native desktop notifications to Full Calendar. Get notified 10 minutes before your events start, and optionally before they end.

- **Smart Notifications:** Native desktop notifications work across all operating systems
- **Flexible Timing:** 10-minute advance warning with optional end-time reminders
- **Universal Support:** Works with all calendar sources - local notes, Google Calendar, CalDAV, and ICS feeds
- **Privacy-First:** All reminder processing happens locally in your vault

➡️ Enable notifications in Settings → General → Event Notifications. [Learn more](user/features/reminders.md).

---

## 🧩 Calendar Workspaces

Create and switch between tailored calendar setups with Workspaces. Save your selected sources, filters (categories, tasks, all‑day), and view preferences (month/week/day/timeline) into named workspaces like "Planning" or "Deep Work" and swap in a click. Optimized to apply changes incrementally for fast transitions.

- Save sources, filters, and display preferences per workspace
- Quick switcher in the calendar header and command palette support
- Optional default workspace on startup

➡️ See how to use it: [Workspaces](user/views/workspaces.md)

---

## 🗓️ Google Calendar Integration

Full Calendar now supports **two-way sync with Google Calendar**! Connect your Google account to create, modify, and delete events (including recurring events) directly in Obsidian. OAuth 2.0 authentication, calendar selection, and automatic token refresh are all built-in.

- **Seamless Sync:** Events created in Obsidian appear instantly in Google Calendar, and vice versa.
- **Recurring Events:** Full support for recurring events and per-instance overrides.
- **Advanced Categories:** Google Calendar events can use category coloring and sub-category organization for powerful visual management.
- **Multi-Account Multi-Calendar:** Now supports multiple calendars across different Google Accounts.

➡️ **[Learn how to set up OAUTH2.0 for Google Calendar Sync](user/calendars/gcal.md)**

---

## 🏷️ Timeline View for Categories & Projects

Visualize your schedule by category and sub-category with the new **Timeline View**! This advanced view organizes events into horizontal lanes, making it perfect for project management, resource planning, and complex schedules.

- **Hierarchical Lanes:** Events are grouped by category and sub-category, with expandable/collapsible groups.
- **Drag-and-Drop:** Move events between lanes to change their category or sub-category instantly.
- **Shadow Events:** Parent categories can show aggregate shadow events for a quick overview.
- **Custom Colors:** Color-code categories and sub-categories for instant recognition.
- **Works with All Sources:** Timeline View supports local, remote, and Google Calendar events.

➡️ **[See Timeline View Usage](user/views/timeline_view.md)**

---

## 🎨 Powerful Advanced Categories & Coloring

Supercharge your calendar's organization with Advanced Categories! This new system allows you to override a calendar's default color for specific events based on a category prefix in the event's title. It's the foundation for many powerful features to come.

-   **Universal Organization:** Works for local and remote calendars. An event from Google Calendar titled `Work - Project Deadline` will be colored correctly in Obsidian.
-   **Sub-Categories:** Organize even further with a `Category - SubCategory - Title` format.
-   **Smart Setup:** When you enable the feature, the plugin can automatically categorize your existing events based on their folder structure.
-   **Autocomplete Editor:** The event editor now has a dedicated "Category" field with autocomplete suggestions for all your existing categories, ensuring consistency.

➡️ **[Learn how to set up Advanced Categories](user/events/categories.md)**

---

## ✨ Recurring Events Reimagined

The entire recurring event system has been rebuilt from the ground up to be more powerful, intuitive, and safe.

- **Per-Instance Editing:** Drag, resize, or rename a single occurrence of a recurring event without affecting the entire series. The plugin automatically creates a smart "override" that is linked to the parent.
- **Recurring Tasks That Work:** Check off a single instance of a recurring task as "done." It will be crossed out for that day only, leaving future occurrences ready for action.
- **Safe Deletion:** When deleting a recurring event, you'll now be asked whether you want to delete just that one instance, or the entire series (including any overrides you've made).

➡️ **[Learn more about Recurring Events & Overrides](user/events/recurring.md)**

---

## 🧠 Chrono Analyser Dashboard

Unlock powerful insights into your time with Chrono Analyser! Chrono Analyser is a built-in dashboard that transforms your calendar events into actionable analytics.

- **Proactive Insights Engine:** Automatically analyzes your calendar history and highlights trends, habits, and summaries.
- **Interactive Charting:** Explore your data visually with pie, sunburst, time-series, and activity pattern charts.
- **Persona & Group Analysis:** Create custom insight groups (e.g., "Productivity", "Routine") for tailored analysis.
- **All Sources Supported:** Works with Full Note, Daily Note, Google Calendar, CalDAV, and ICS calendars.
- **Real-Time Filtering:** Instantly filter by category, project, or date range.

➡️ **[Learn more about Chrono Analyser](user/chrono_analyser/introduction.md)**

---

## 🌍 Robust Timezone Support

Travel and collaborate across timezones with confidence. Full Calendar is now fully timezone-aware, ensuring your events always appear at the correct local time, no matter where you are.

-   **Display Timezone:** Set a specific timezone for your calendar view, independent of your system's timezone. Perfect for planning trips or coordinating with remote teams.
-   **Automatic Conversion:** Events from all sources (local notes, daily notes, and remote calendars like Google Calendar) are automatically converted to your chosen display timezone.
-   **DST Safe:** All conversions are Daylight Saving Time aware, so you never have to worry about "fall back" or "spring forward" bugs again.

➡️ **[Read more about Timezone Support](user/events/timezones.md)**

---

##  🖌️ Redesigned Event Editor

The event editor has been completely redesigned from the ground up for a cleaner, more intuitive experience.

-   **Two-Column Layout:** A polished layout makes it easier to find and edit the fields you need.
-   **Logical Grouping:** Date, time, and recurrence options are logically grouped for faster editing.
-   **Dedicated Actions:** Buttons for Save, Delete, and Open Note are neatly organized in the footer.