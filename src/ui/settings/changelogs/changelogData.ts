// src/ui/changelogs/changelogData.ts

export interface Change {
  type: 'notice' | 'new' | 'fix' | 'improvement';
  title: string;
  description: string;
}

export interface Version {
  version: string;
  changes: Change[];
}

// Add new versions to the TOP of this array.
export const changelogData: Version[] = [
  {
    version: '0.13.8',
    changes: [
      {
        type: 'notice',
        title: 'BETA: Overhauled AI Calendar Agent',
        description:
          'Start instantly with a signup-free 1,000,000-credit trial (or optional Pro/Power plans (**Use code `BETAFCR` for 50% off**)) via our stateless GDPR & Zero Data Retention EU endpoints, or stay 100% free with BYOK. Includes real-time SSE streaming, collapsible step traces, docked live activity bar, and instant sync across the [Cockpit HUD and Right Sidebar](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/features/agent/).'
      },
      {
        type: 'notice',
        title: 'Google & Outlook OAuth Server Migrated from Vercel to Cloudflare Workers',
        description:
          'Due to increasing traffic, the built-in Google and Microsoft Outlook OAuth handshake server has been migrated from Vercel to Cloudflare Workers. Token exchanges remain strictly stateless and in-memory only—see [Issue #367](https://github.com/obsidian-full-calendar-remastered/plugin-full-calendar/issues/367), [Outbound Network Requests](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/reference/network_requests/), and the [Privacy Policy](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/legal/privacy-policy/#intermediary-server-usage) for full details.'
      },
      {
        type: 'new',
        title: '[Agent] Visual Ghost Cards & On-Grid AI Proposal Review',
        description:
          'Preview AI schedule additions, reschedules, metadata edits, and deletions directly on the calendar grid as interactive [Ghost Cards](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/features/agent/#visual-ghost-cards-on-grid-reviews) with linked move highlights, hover approve/reject buttons, diff popovers, and a floating bottom-center Review HUD bar.'
      },
      {
        type: 'new',
        title: '[Agent] Inline Chrono Analytics, Weather & Plugin Docs Tools',
        description:
          'Ask the [Calendar Agent](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/features/agent/#inline-chrono-analytics-weather-plugin-help-tools) to analyze your time with interactive inline Chrono charts, check hourly/daily weather forecasts alongside upcoming plans, or search cached plugin documentation offline.'
      },
      {
        type: 'new',
        title: 'Workspaces Relative Date Anchors & Russian (ru) Locale',
        description:
          'Configure workspace [default open dates](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/views/workspaces/#workspace-default-open-date) with relative keywords (`today`, `thisWeek`, `thisMonth`) and offsets (`+1d`, `-1w`), plus complete [Russian (`ru`)](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/features/i18n/) UI and NLP localization and `slotMinTime`/`slotMaxTime` support in `fc-calendar` embeds.'
      },
      {
        type: 'improvement',
        title: 'Mobile & Narrow Calendar Layouts',
        description:
          'Overhauled [narrow and mobile views](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/features/interactions/#mobile-navigation) with colored per-day month dots, DST-safe day-by-day agenda browsing with a `+` create button, two-row top toolbar, safe-area bottom clearance, and auto-collapsed dismissible [Cockpit overlays](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/views/calendar-cockpit/#responsive-device-tier-strategy).'
      },
      {
        type: 'improvement',
        title: 'Safe OAuth Reconnection & Live Linked-Note Indexing',
        description:
          'Migrated OAuth handshakes to Cloudflare Workers with dedicated Reconnect buttons and account-mismatch protection for [Google](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/gcal/#reconnecting-an-existing-account) and [Outlook](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/outlook/#reconnecting-an-existing-account), and enabled live re-indexing when changing the [Linked Notes directory](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/features/event-linked-notes/).'
      },
      {
        type: 'fix',
        title: 'CalDAV Alarms, Tasks Scheduling & Agent Reliability',
        description:
          'Removed the 7-day [CalDAV alarm](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/features/reminders/#calendar-provider-reminders) cap and isolated invalid VALARMs, honored timed backlog drops and task checkbox time-block placement for [Obsidian Tasks](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/tasks-plugin-integration/), restored embedded timegrid height, and added optional BYOK temperature auto-healing for Claude and o1/o3 models.'
      }
    ]
  },
  {
    version: '0.13.7',
    changes: [
      {
        type: 'new',
        title: 'Calendar Cockpit Left Panel',
        description:
          'Introduced an integrated, collapsible [Calendar Cockpit](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/views/calendar-cockpit/) featuring a persistent mini-month navigator with heatmap indicators, chronological upcoming event stream with hourly weather forecasts, and [drag-and-drop task backlog timeblocking](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/views/calendar-cockpit/#3-task-backlog--drag-to-schedule-taskbacklogmodule) onto the grid.'
      },
      {
        type: 'new',
        title: 'Bring-Your-Own-Key (BYOK) Calendar Agent',
        description:
          'Converse with your schedule using a private [BYOK Calendar Agent](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/features/agent/) supporting cloud (OpenAI, OpenRouter, Groq, DeepSeek) and local offline models (Ollama, LM Studio) with strict write-approval proposal cards, web schedule scraping, OS keychain security, and a docked Cockpit HUD.'
      },
      {
        type: 'new',
        title: 'CalDAV Auto-Discovery',
        description:
          'Standard RFC 5397 / RFC 4791 [CalDAV auto-discovery](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/caldav/#fastmail) for Fastmail, Nextcloud, and [Apple Reminders](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/caldav-tasks/) collections, querying principal endpoints and calendar home sets for one-click setup.'
      },
      {
        type: 'new',
        title: 'Daily Note Date Header Previews',
        description:
          'Direct click navigation to daily notes from calendar headers and instant [hover preview](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/features/interactions/#date-links-and-daily-notes) via Obsidian Page Preview popovers without creating missing files.'
      },
      {
        type: 'new',
        title: 'Workspace Default Date Picker',
        description:
          'Select workspace [default open dates](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/views/workspaces/#workspace-default-open-date) with an interactive date picker and a one-click Reset-to-Today button in the workspace configuration modal.'
      },
      {
        type: 'improvement',
        title: 'Display Mode & Non-Destructive Reminder Sync',
        description:
          'Persisted display modes across [Google](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/gcal/#feature-notes) (ofc-display) and [ICS/CalDAV](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/ics/#read-only-and-timezone-behavior) (X-OFC-DISPLAY), switched Google updates to HTTP PATCH to protect attendees and conferencing metadata, and preserved unedited alarms.'
      },
      {
        type: 'improvement',
        title: 'Startup & Render Performance Optimizations',
        description:
          'Eliminated O(N x V) daily notes identity bottleneck in IdentifierMapManager removing a 12.4s startup freeze, added [atomic Stage 1 rendering](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/architecture/system/performance/#single-atomic-render-pass--intermediate-emission-suppression), and supportsSecondStage provider contracts.'
      },
      {
        type: 'fix',
        title: 'Recurrence Generator & Outlook/ICS Timezone Fixes',
        description:
          'Modular RFC 5545 [recurrence engine](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/events/recurring/) for Google Calendar (daily, weekly, monthly, yearly, all-day), preserved floating event times in [ICS](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/ics/#read-only-and-timezone-behavior), and mapped [Outlook mailbox timezones](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/outlook/#what-this-source-supports).'
      }
    ]
  },
  {
    version: '0.13.6',
    changes: [
      {
        type: 'new',
        title: 'Journals Calendar Provider',
        description:
          'Connect multiple Day journals with official [Journals 3.2+ API](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/journals/) support, template heading discovery, and legacy 2.x fallback.'
      },
      {
        type: 'new',
        title: 'Dedicated CalDAV Tasks Provider',
        description:
          'Manage [CalDAV tasks (VTODO)](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/caldav-tasks/) with Apple Reminders compatibility, task backlog integration, and ETag conflict safety.'
      },
      {
        type: 'new',
        title: 'Workspace Default Calendar',
        description:
          'Designate a [default calendar per workspace](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/views/workspaces/#workspace-default-calendar) for targeted new event creation that respects visible calendar filters.'
      },
      {
        type: 'new',
        title: 'Open Location URLs & Linked Note Hover Preview',
        description:
          'Launch meeting or map URLs directly via the [context menu](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/events/hover_context/#right-click-context-menu) and preview linked notes with Obsidian Page Preview.'
      },
      {
        type: 'improvement',
        title: 'Lossless Drag & Resize & Rescheduling Isolation',
        description:
          'Preserve multiline descriptions, locations, and frontmatter during [drag and resize](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/events/manage/#moving-events), and isolate single-event recurring overrides without rule leakage.'
      },
      {
        type: 'improvement',
        title: 'Authoritative Timezones & Startup Performance',
        description:
          'Unified [authoritative timezone resolution](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/events/timezones/#how-timezones-are-handled) across all subsystems, non-blocking instant UI mounting, and built-in load profiling diagnostics.'
      },
      {
        type: 'fix',
        title: 'Mobile Google OAuth & Recurring Task Completion',
        description:
          'Automatic [copy-paste fallback](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/gcal/#feature-notes) when iOS popups are blocked, and fixed recurring task checkbox completion on the calendar view.'
      }
    ]
  },
  {
    version: '0.13.5',
    changes: [
      {
        type: 'new',
        title: 'Availability Sharing',
        description:
          '[Publish free/busy schedules](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/features/availability/) as local Markdown or a secret client-side GitHub Gist viewer.'
      },
      {
        type: 'new',
        title: 'ICS Export Filters',
        description:
          '[Export](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/features/ics-export/) a specific date range, filter by daily time window, exclude weekends or all-day items, and narrow by category.'
      },
      {
        type: 'new',
        title: 'Linked Note template Presets',
        description:
          '[Customise BreakTimer](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/features/break-timer/) to remind you to take breaks, with cute cat animation inspired by [zokuzoku/cat-gatekeeper](https://github.com/zokuzoku/cat-gatekeeper)'
      },
      {
        type: 'new',
        title: 'BreakTimer Animation',
        description:
          '[Choose between templates](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/features/event-linked-notes/#4-template-presets-power-users) for linked notes.'
      },
      {
        type: 'improvement',
        title: 'Mobile UX Refresh',
        description:
          'Month view is more compact, supported time-grid views pinch-to-zoom, and mobile layout switching moved into the More menu.'
      },
      {
        type: 'fix',
        title: 'Google Scope Preservation',
        description:
          'Google Calendar and Google Tasks now preserve merged OAuth scopes when accounts are reauthorized.'
      },
      {
        type: 'fix',
        title: 'Linked Note bug fixes',
        description:
          'Template presets now preserve custom frontmatter and linked notes reuse open tabs when opened from the calendar.'
      }
    ]
  },
  {
    version: '0.13.4',
    changes: [
      {
        type: 'new',
        title: 'HOT: Unified Task Backlog across Tasks, CalDAV, and Google Tasks',
        description:
          'Backlog is now provider-agnostic with better drag scheduling/unscheduling and improved sync consistency across [Tasks](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/tasks-plugin-integration/), [CalDAV](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/caldav/), and [Google Tasks](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/gtasks/).'
      },
      {
        type: 'new',
        title: 'Google Tasks Two-Way Sync',
        description:
          'Added first-class [Google Tasks](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/gtasks/) provider support, including task scheduling, completion sync, and backlog integration.'
      },
      {
        type: 'new',
        title: 'Holidays Calendar Provider',
        description:
          'Introduced configurable [Holidays calendar](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/holidays/) support for regional holiday overlays in your views.'
      },
      {
        type: 'new',
        title: 'Embedded Widgets + Dashboard Showcases',
        description:
          'Added unified [embedded widget](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/embeds/index/) architecture for weather/backlog/analytics-style calendar codeblocks and dashboards.'
      },
      {
        type: 'new',
        title: 'Weather Forecast UX and Reliability',
        description:
          'Expanded [weather forecasts](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/features/weather/) with richer display and stronger caching/offline behavior.'
      },
      {
        type: 'improvement',
        title: 'Recurring Overrides on External Calendars',
        description:
          'Improved [recurring event override](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/events/recurring/) behavior for remote providers with safer instance mutation and reminder sync.'
      },
      {
        type: 'improvement',
        title: 'Developer API and Local Server Enhancements',
        description:
          'Enhanced [API & CLI](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/features/api/) workflows with stronger local-server and credential handling foundations.'
      },
      {
        type: 'fix',
        title: 'Task Placement, Linked Notes, and VTODO Stability',
        description:
          'Fixed backlog/task placement edge cases, linked-note duplication/race conditions, and improved CalDAV VTODO synchronization reliability.'
      }
    ]
  },
  {
    version: '0.13.2',
    changes: [
      {
        type: 'new',
        title: 'HOT: Link unique notes to Remote events with templates, metadata, and UI controls',
        description:
          'Added automatic [linked note](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/features/event-linked-notes/) creation for events with templates, metadata linking, and seamless integration across providers with UI controls. Supports [CalDAV](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/caldav/), [Google](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/gcal/), [Outlook](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/outlook/)'
      },
      {
        type: 'new',
        title: 'HOT-beta: Unified Reminders & FCR Companion for OS native notifications',
        description:
          'Introducing [centralized reminder engine](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/features/reminders/) with [FCR Reminder Companion App](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/features/fcr-reminder/) integration, including background sync, manual sync command, and improved reliability even when obsidian is not running.'
      },
      {
        type: 'new',
        title: 'ChronoAnalyser Demo for easy onboarding',
        description:
          'Introduced [ChronoAnalyser](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/chrono_analyser/introduction/) demo and added dynamic [i18n](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/features/i18n/)/[NLP](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/features/nlp/) asset loading with remote synchronization and automatic version-based refresh.'
      },
      {
        type: 'new',
        title: 'Tasks Global Query Filtering',
        description:
          'Added support for [Obsidian Tasks](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/tasks-plugin-integration/#supported-global-query-syntax) global query in backlog, enabling advanced filtering (tags, folders, priority, regex) via new setting.'
      },
      {
        type: 'new',
        title:
          '[CalDAV](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/caldav/) VTODO Support',
        description:
          'Extended [CalDAV](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/caldav/) to support tasks (VTODO) with improved fetching and consistency.'
      },
      {
        type: 'improvement',
        title:
          '[Timezone](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/architecture/system/features/timezone-architecture/) Handling (ICS/[CalDAV](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/caldav/))',
        description:
          'Improved [timezone](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/architecture/system/features/timezone-architecture/) accuracy for events with correct TZID handling and consistent UTC/local serialization.'
      },
      {
        type: 'improvement',
        title:
          '[Event Cache](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/architecture/system/eventcache/) & UI Refresh',
        description:
          'Optimized calendar refresh behavior to avoid full reloads, improving performance and visual stability during updates.'
      },
      {
        type: 'fix',
        title:
          '[Google](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/gcal/) & [Outlook](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/outlook/) Settings Issues',
        description:
          'Fixed provider settings state inconsistencies affecting calendar configuration and updates.'
      },
      {
        type: 'fix',
        title:
          '[Daily Note](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/calendars/dailynote/) Notify Serialization',
        description:
          'Resolved issue where reminder metadata was incorrectly stored as object strings.'
      },
      {
        type: 'fix',
        title: 'Instance Initialization & Sync',
        description:
          'Fixed issues where [calendar instances](https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/architecture/calendars/architecture/) and sources were not updating correctly during initialization.'
      }
    ]
  },
  {
    version: '0.13.1',
    changes: [
      {
        type: 'improvement',
        title: 'Provider Lifecycle & Cleanup',
        description:
          'Added optional `teardown` method for CalendarProvider and ensured proper cleanup before registry reinitialization and shutdown to improve lifecycle stability.'
      },
      {
        type: 'improvement',
        title: 'Obsidian Community Lint & Document Handling',
        description:
          'Resolved lint issues and improved document handling in `getCalendarColors` and `renderCalendar` for more robust rendering behavior.'
      },
      {
        type: 'fix',
        title: 'Cache & Update Queue Stability',
        description:
          'Fixed `clearUpdateQueue` and improved update flush logic in CacheSubscriptionManager, ensuring correct handling of recurring child event deletions and burst update consistency.'
      },
      {
        type: 'fix',
        title: 'CalDAV Recurring Sync Collisions',
        description:
          'Resolved recurring sync-key collisions by using recurring event IDs instead of UID for RRULE events, preventing conflicts between series parents and RECURRENCE-ID exceptions. Includes regression test for yearly RRULE + exception scenarios. ([#260](https://github.com/obsidian-full-calendar-remastered/plugin-full-calendar/issues/260))'
      },
      {
        type: 'fix',
        title: 'TaskNotes Sync & Stability',
        description:
          'Stabilized provider-driven updates and drag/toggle sync. Improvements include: ignoring unclaimed file watcher updates, recovering missing provider-session mappings from cache, normalizing persistent IDs, coalescing burst updates, ignoring stale payloads, preferring canonical cache state, and ensuring scheduled changes remain authoritative even if time estimate persistence fails.'
      }
    ]
  }
];
