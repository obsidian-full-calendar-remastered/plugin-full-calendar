# Timezone Architecture

!!! abstract "Timezone contract"
    Timezone logic must preserve event meaning across three zones: source timezone (event authority), display timezone (user view), and system timezone (runtime host). Any drift between these boundaries is a correctness bug.

## Core model

| Zone | Ownership | Usage |
|---|---|---|
| SourceTZ | Provider/event payload | Persisted event meaning and recurrence authority. |
| DisplayTZ | User setting | Calendar rendering and user-facing edits. |
| SystemTZ | Host environment | Runtime baseline and fallback behavior only. |

`EventEnhancer` applies read-path normalization (`enhance`) and write-path reversal (`prepareForStorage`) so core state stays canonical while providers receive source-appropriate payloads.

## RRULE patch architecture

The codebase includes a non-trivial recurrence patch path to compensate for timezone detection weaknesses in upstream FullCalendar RRULE handling.

!!! warning "Patch intent"
    The patch avoids system-timezone leakage and preserves source-zone recurrence semantics by reconstructing recurrence expansion with UTC-safe operations.

For [fixed offsets](../../../user/events/timezones.md), `formatRRuleDate` escapes the colon in a TZID such as `UTC+5:45` as `%3A` in FullCalendar's internal `DTSTART` and `EXDATE` strings. This keeps rrule.js from splitting the offset at the property delimiter. `patchRRuleTimezoneExpansion` restores the colon before resolving the source zone. The escape never goes into ICS exports. For all-day series, `toEventInput` anchors dates to the display zone and ignores any source timezone in frontmatter.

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
