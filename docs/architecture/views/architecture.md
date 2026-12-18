# Views Architecture

This page describes how calendar views are rendered, controlled, and filtered.

## Core Components

- **View Integration**: [`src/ui/view.ts`](file:///d:/Codes/plugin-full-calendar/src/ui/view.ts) manages the leaf lifecycles and initializes the presenter.
- **View & Span SSOT Registry**: [`src/ui/calendar/views/ViewRegistry.ts`](file:///d:/Codes/plugin-full-calendar/src/ui/calendar/views/ViewRegistry.ts) defines view families, span clamping/normalization, shorthand duration resolution (`resolveEmbeddedViewAndSpans`, `pickInheritedEmbeddedSpans`), categorization fallbacks, and the universal dual-step navigation law (`resolveNavigationSteps`).
- **Config Precedence Resolver**: [`src/ui/calendar/CalendarViewConfigResolver.ts`](file:///d:/Codes/plugin-full-calendar/src/ui/calendar/CalendarViewConfigResolver.ts) merges view overrides, active workspace / `.base` config, and global settings via `RESOLVED_CALENDAR_KEYS` and `resolveViewSpans`.
- **Live Settings Synchronizer**: [`src/ui/calendar/ViewSettingsHandler.ts`](file:///d:/Codes/plugin-full-calendar/src/ui/calendar/ViewSettingsHandler.ts) reacts to `'full-calendar:settings-updated'`, ignores UI-only saves (such as sidebar state) via `computeSettingsFingerprint`, awaits `.base` reloads, and either applies in-place FullCalendar option updates or triggers `refreshView()` when transitioning into/out of onboarding (first non-test source added or all removed), changing workspace identity, `initialView`, `defaultDate`, or `enableAdvancedCategorization` (`false → true`).
- **Search & Timeline Handlers**: [`src/ui/calendar/ViewSearchHandler.ts`](file:///d:/Codes/FCR/plugin-full-calendar/src/ui/calendar/ViewSearchHandler.ts) guards `eventsSet` re-entrancy (`isApplyingFilter`) while preserving and restoring original `'auto'` / `'background'` event display values; [`src/ui/calendar/ViewTimelineHandler.ts`](file:///d:/Codes/plugin-full-calendar/src/ui/calendar/ViewTimelineHandler.ts) diffs resource signatures (`appliedResourcesSignature`) against `.base`-filtered `ViewEnhancer` data before updating timeline resources/shadows.
- **Date Anchor Resolver**: [`src/features/common/date/DateAnchorResolver.ts`](file:///d:/Codes/plugin-full-calendar/src/features/common/date/DateAnchorResolver.ts) resolves relative tokens (`thisWeek`/`this-week`, `nextWeek`/`next-week`, `thisMonth`/`this-month`), `firstDay`-aligned week starts, relative offsets (`+1d`, `-2w`), timezone-aware `now`, and YAML-parsed `Date` objects.
- **Presentation Enhancer**: [`src/core/ViewEnhancer.ts`](file:///d:/Codes/plugin-full-calendar/src/core/ViewEnhancer.ts) intercepts raw events and shapes them for presentation.
- **Workspace Manager**: [`src/features/workspaces/WorkspaceManager.ts`](file:///d:/Codes/plugin-full-calendar/src/features/workspaces/WorkspaceManager.ts) resolves active configurations (including deep-merged `.base` overrides) and applies filters.
- **Advanced Query Evaluator**: [`src/features/workspaces/bases/BasesFilterEvaluator.ts`](file:///d:/Codes/plugin-full-calendar/src/features/workspaces/bases/BasesFilterEvaluator.ts) recursively parses and evaluates Obsidian Bases filters against note metadata.

---

## Design Boundaries

- View code is a "dumb" renderer focused on FullCalendar lifecycle and callbacks.
- On initialization (`onOpen`), `CalendarView` mounts its DOM frame and FullCalendar UI synchronously (<50ms) without blocking on event cache population or Bases filter loading.
- A top loading shimmer bar and a floating spinning status badge ("Syncing calendar events...") inform the user of background event population, automatically fading out upon completion.
- [`ViewEnhancer`](file:///d:/Codes/plugin-full-calendar/src/core/ViewEnhancer.ts) and [`WorkspaceManager`](file:///d:/Codes/plugin-full-calendar/src/features/workspaces/WorkspaceManager.ts) decouple data shaping and view configuration overrides from the presentation layer.
- Core event state is owned by the [`EventCache`](file:///d:/Codes/plugin-full-calendar/src/core/EventCache.ts), never by the views. `EventCache.populate()` uses in-flight promise locking to deduplicate concurrent sync requests.

---

## Data Flow: Workspace Bases Query Filtering

When a workspace is activated or refreshed:

```mermaid
sequenceDiagram
    participant View as CalendarView
    participant Enhancer as ViewEnhancer
    participant Manager as WorkspaceManager
    participant Vault as Obsidian Vault
    participant Evaluator as BasesFilterEvaluator

    View->>Enhancer: loadBasesFilter()
    Enhancer->>Manager: loadBasesFilter()
    Manager->>Vault: read(basisQueryPath)
    Vault-->>Manager: YAML content
    Note over Manager: Parse and cache filters

    View->>Enhancer: getEnhancedData(allSources)
    Enhancer->>Manager: getFilteredEventSources(allSources)
    loop For each CachedEvent
        Manager->>Evaluator: evaluateBaseFilter(cachedFilter, file)
        Evaluator-->>Manager: boolean (match)
    end
    Manager-->>Enhancer: filtered event sources
    Enhancer-->>View: enhanced data package
    Note over View: Render on screen
```

### Live Updates

If a `.base` query file is edited in the workspace, Obsidian emits `vault.on('modify')` (note: `metadataCache.on('changed')` only indexes `.md` files). [`src/main.ts`](file:///d:/Codes/plugin-full-calendar/src/main.ts) detects when `file.path === activeWorkspace.basisQueryPath` and triggers `'full-calendar:settings-updated'`. [`ViewSettingsHandler`](file:///d:/Codes/plugin-full-calendar/src/ui/calendar/ViewSettingsHandler.ts) awaits `viewEnhancer.reloadBasesFilter()` before resolving `CalendarViewConfigResolver`, ensuring filters and `.base` layout/span overrides apply atomically without a stale pre-reload flash.

---

## Rolling Views & Universal Dual-Step Navigation

Rolling multi-unit views (`dayGridMultiWeek`, `timeGridMultiDay` unifying `timeGrid3Days`, `listMulti`, `resourceTimelineMulti`) and dual-step navigation (`<< | < | Today | > | >>`) follow strict SSOT invariants:

- **Canonical View & Span SSOT ([`ViewRegistry.ts`](file:///d:/Codes/plugin-full-calendar/src/ui/calendar/views/ViewRegistry.ts))**: All view family predicates (`getViewFamily`), span bounds (`2–8` weeks, `2–7` days, `1–12w`/`1–60d` list, `1–12w`/`1–31d` timeline), shorthand parsing (`4w`, `5d`, `14d`, `1d`, `1w`), `layout.views` selective inheritance (`pickInheritedEmbeddedSpans`), and categorization sanitization live in one module.
- **Universal Dual-Step Law (`resolveNavigationSteps`)**:
  - Multi-unit views (`count > 1`) step `±1 unit` on `<`/`>` (`dateIncrement`) and `±count units` on `<<`/`>>` (`cal.incrementDate`).
  - Single-unit views (`count === 1`) step `±1 unit` on `<`/`>` and `±1 parentUnit` (`day → week → month → year`) on `<<`/`>>`.
- **FullCalendar v6 Live View Mutation Invariant**: `@fullcalendar/core` `buildViewSpecs` ignores `cal.setOption('views', ...)`. Dynamic span updates in [`calendar.ts`](file:///d:/Codes/plugin-full-calendar/src/ui/settings/sections/calendars/calendar.ts) call `cal.resetOptions({ views: nextViews }, ['views'])`.
- **Hidden-Day `Today` Parity**: `syncRollingTodayButtonState` mirrors FullCalendar's `DateProfileGenerator.buildRangeFromDuration` rule — only shifting the expected `currentStart` anchor past hidden days when 100% of `[expectedStart, expectedStart + span)` is hidden — and `updateNavigationButtonTooltips` keeps `.fc-prev-button`/`.fc-next-button` `title` and `aria-label` synchronized across all toolbars.
- **Toolbar Visibility Boundary**: Default `Views ▾` stays at its 4 standard items (`Month`, `Week`/`3 Days`, `Day`, `List`) unless the active workspace or embed configures a rolling view/span.
- **Verification**: Verified by [`ViewRegistry.test.ts`](file:///d:/Codes/plugin-full-calendar/src/ui/calendar/views/ViewRegistry.test.ts), [`CalendarDualStepNavigation.test.ts`](file:///d:/Codes/plugin-full-calendar/src/ui/settings/sections/calendars/CalendarDualStepNavigation.test.ts), [`WorkspaceModal.test.ts`](file:///d:/Codes/plugin-full-calendar/src/features/workspaces/ui/WorkspaceModal.test.ts), and [`CalendarRollingViews.integration.test.ts`](file:///d:/Codes/plugin-full-calendar/src/ui/settings/sections/calendars/CalendarRollingViews.integration.test.ts) (unmocked `@fullcalendar/*@6.1.22` in JSDOM).

---

## Related Documentation

- [Calendar Cockpit Architecture](calendar-sidebar-architecture.md)
- [Calendar Cockpit User Guide](../../user/views/calendar-cockpit.md)
- [Workspaces](../../user/views/workspaces.md)
- [Timeline View Usage](../../user/views/timeline_view.md)

