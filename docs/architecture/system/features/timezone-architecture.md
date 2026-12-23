# Timezone Architecture

!!! abstract "Timezone contract"
    Timezone logic must preserve event meaning across three zones: source timezone (event authority), display timezone (user view), and system timezone (runtime host). Any drift between these boundaries is a correctness bug.

## Core model

| Zone | Ownership | Usage |
|---|---|---|
| SourceTZ | Provider/event payload | Persisted event meaning and recurrence authority. |
| DisplayTZ | User setting | Calendar rendering and user-facing edits. |
| SystemTZ | Host environment | Runtime baseline and fallback behavior only. |

`TimeEngine` (`src/core/TimeEngine.ts`) backed by pure stateless modules in `src/core/time/` is the **Single Source of Truth (SSOT)** for all timezone, DST, wall-clock, recurrence canonicalization/expansion, and FullCalendar coordinate-projection logic:

| Module | Responsibility |
|---|---|
| `src/core/time/TimezoneResolver.ts` | `WINDOWS_TO_IANA`, `classifyTimezone`, `toLuxonZoneName`, `isExplicitFloatingTimezone`, `resolveSourceZone`, `resolveEffectiveTimezonePure`. |
| `src/core/time/WallClockCodec.ts` | `parseWallTimeParts`, `parseFlexibleTime`, UTC `CivilDate` helpers (`addCivilDays`, `diffCivilDays`), `toSeriesLocalDate`, `recurrenceIdToMasterDate`, `computeRecurringEventDuration`. |
| `src/core/time/ICalLineScanner.ts` | Pure RFC 5545 line unfolding, single/multi-colon `TZID` quoting & `%3A` encoding/decoding, semicolon-joined `DTSTART;...;RRULE:...` splitting, multi-value `EXDATE` expansion. |
| `src/core/time/RecurrenceCanonicalizer.ts` | Single `recurring -> RRULE` translator (`buildRecurringRuleString`), global `normalizeRRuleUntil`, series DTSTART anchor policy (`resolveSeriesAnchorDate`: open-ended `recurring` series anchor at January 1 of the current year for grid, kernel, and Agent alike), and pure in-memory `canonicalizeEventTiming`. |
| `src/core/time/RecurrenceExpander.ts` | Pure `FloatingWallClock` `prepareWallClockRRule`, unified `expandEventOccurrences` (closed or `halfOpen` window overlap), and `getUpcomingOccurrences`. Consumed by `TimeEngine`, `EventDetails`, `AvailabilityService`, ChronoAnalyser, and the Calendar Agent's `getEvents()`. |
| `src/core/time/FullCalendarTimeBridge.ts` | FullCalendar `parse` + `expand` patches (`_ofcIsDateOnly` pure UTC path), `applyEventTimingToInput`, `invertEndpointsToFrontmatter`, `extractTimingFromEventApi`, `getEventInstanceDate`, `getEventDayDelta`. |

`EventEnhancer.enhance()` runs `TimeEngine.canonicalizeEventTiming` **strictly in-memory on read** (never modifying notes on disk during load/sync). `EventEnhancer.prepareForStorage()` persists cleaned timing fields only when the user explicitly creates or edits an event. `interop.ts` is a thin presentation adapter with zero `rrule` imports and zero timezone math.

Thin backward-compatible re-export shims remain at `src/utils/timezoneUtils.ts`, `src/utils/eventTimeUtils.ts`, `src/providers/utils/recurrenceRule.ts`, and `src/features/timezone/Timezone.ts`.

## RRULE patch architecture

The `FullCalendarTimeBridge.patchRRuleTimezoneExpansion` patch wraps both `recurringTypes[0].parse` and `.expand` using a `WeakMap` keyed by plugin instance:

!!! warning "Patch intent"
    The patch avoids system-timezone leakage, splits multi-value `EXDATE` lines before `parseMarker`, returns pure UTC midnight markers for all-day series (`_ofcIsDateOnly: true`, fixing midnight-DST spring-forward shifts such as `America/Havana` `2026-03-08`), and preserves source-zone recurrence semantics for timed series.

For [fixed offsets](../../../user/events/timezones.md) and multi-colon `TZID`s, `encodeRRuleTzid` escapes **all** colons as `%3A` strictly in FullCalendar's internal `DTSTART` and `EXDATE` strings. `decodeRRuleTzid` restores them before resolving the source zone. The escape never goes into ICS exports. For all-day series, `applyEventTimingToInput` emits bare `DTSTART:YYYYMMDD` / `EXDATE:YYYYMMDD` with no `;TZID=` and ignores any stale `timezone` in frontmatter.

For root cause details, fix strategy, and regression coverage, see the dedicated devlog: [RRULE Timezone Date-Shift Fix](../../dev-logs/devlog_rrule_timezone_patch.md).

This behavior exists to prevent day/weekday drift around DST and timezone boundary transitions when `DTSTART;TZID=...` forms are not correctly handled upstream.

## ICS and Timezone Normalization

Timezone handling includes comprehensive normalization of IANA, UTC, fixed-offset, and Windows timezone identifiers during ICS, Google, Outlook, and CalDAV ingestion. `src/utils/timezoneUtils.ts` serves as the pure leaf Single Source of Truth (`WINDOWS_TO_IANA`, `sanitizeTimezoneInput`, `classifyTimezone`, `normalizeTimezone`, and `toLuxonZoneName`), mapping Windows timezone IDs directly from the Unicode CLDR `windowsZones.xml` table (territory "001") and stripping quotes or display-name offset prefixes. Unmapped custom `TZID`s (e.g., Outlook `"Customized Time Zone"`) retain their parsed `VTIMEZONE` fixed offset (`UTC±H`) via `extractICalPropertyTimezone` so subsequent edits never fall back to the host OS timezone.

### Floating Event Time Preservation

RFC 5545 specifies that date-time values without a `TZID` parameter and without a trailing `Z` are *floating*—they are not bound to any global timezone offset (for example, "take medication at 08:00" regardless of travel):
* `icsToOFC` and `vtodo.ts` inspect properties via `extractICalPropertyTimezone` for the absence of `tzid` parameters and UTC indicators.
* Floating events and tasks leave `event.timezone` as `undefined` rather than coercing them into UTC or system time.
* Floating timed `RRULE` `UNTIL` values preserve floating local time (`YYYYMMDDTHHMMSS` without `Z`) per RFC 5545 §3.3.10.
* This ensures nominal clock times (e.g. 09:00 - 10:00) remain static without unexpected 1-hour or multi-hour shifts across display or host timezone transitions.

## ICS timezone serialization on write paths

All outgoing iCalendar serialization routes through the unified toolkit in `src/providers/utils/icalendar.ts` (`createDateTimeProperty`, `icalUtcNow`, `icalUtcFromDateTime`, `addICalRecurrenceRule`, `extractICalPropertyTimezone`, `readICalRecurrenceId`, `serializeICalendar`), enforcing RFC 5545 §3.2.19 (`Z` vs `TZID` vs floating), §3.3.10 (`RRULE` `UNTIL` alignment), §3.8.4.4 (master-zone `RECURRENCE-ID` preservation on overrides), and §3.8.7 (UTC metadata timestamps):
* Named non-UTC timezones explicitly set the `tzid` parameter alongside `ical.Time#timezone` (normalized via `classifyTimezone`), while UTC values emit `…Z` without `TZID`.
* `serializeICalendar` calls `ensureVTimezones` (`src/features/timezone/vtimezone.ts`) to generate and prepend RFC 5545 §3.6.5 `VTIMEZONE` components for every `TZID` referenced across `VEVENT` and `VTODO` properties. `buildVTimezone` derives observances from the platform's IANA tzdb with yearly `RRULE` generalization, cross-month `24:00` split rules (e.g., `Africa/Cairo`), historical transitions, fractional-second offsets (`±HH:MM:SS`), and `X-LIC-LOCATION`.
* This prevents strict CalDAV servers that do not resolve IANA names internally (such as Synology Calendar / DAViCal) from indexing `DTSTART;TZID=…` local times as UTC and shifting events by the UTC offset.

## Invariants for contributors

- Never mix local date getters into UTC reconstruction steps for patched recurrence output.
- Keep source-zone authority for recurring interpretation.
- Validate changes against timezone and DST-focused tests before merging.
- Update architecture docs for any timezone-path behavior change.

## Integration anchors

- `src/utils/timezoneUtils.ts`
- `src/features/timezone/Timezone.ts`
- `src/features/timezone/vtimezone.ts`
- `src/providers/utils/icalendar.ts`
- `src/core/EventEnhancer.ts`
- `src/core/interop.ts`
- `src/providers/ics/ics.ts`
- `src/providers/caldav/CalDAVProvider.ts`
