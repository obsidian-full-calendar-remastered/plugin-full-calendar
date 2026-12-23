# Devlog: RRULE Timezone Date-Shift Fix

This page documents a recurring-event timezone bug that shifted events by one day in some system timezone combinations, and how we fixed it in plugin code.

## Summary

A weekly recurring ICS event with `DTSTART;TZID=...` could appear on the wrong date (for example, Saturday instead of Friday) when both the plugin display timezone and system timezone were set to `Asia/Shanghai`.

The event payload itself was correct. The shift happened during recurrence expansion.

## Affected Libraries and Versions

From this plugin version context:

- FullCalendar core: `@fullcalendar/core` `^6.1.18`
- FullCalendar rrule plugin: `@fullcalendar/rrule` `^6.1.18` (installed `6.1.18`)
- rrule.js library: `rrule` `^2.8.1` (installed `2.8.1`)

## Root Cause

In `@fullcalendar/rrule` `6.1.18`, `analyzeRRuleString()` only checks `DTSTART:` with this regex style:

- `\b(DTSTART:)([^\n]*)`

It does not match `DTSTART;TZID=...:`.

Because timezone detection is then treated as unspecified, expansion can go through a path that applies `dateEnv.toDate(...)` before marker creation. For timezone-aware RRULE text, this can produce marker dates with shifted calendar-day semantics.

## Symptom Pattern

- Parsed ICS start/end and RRULE are correct.
- Event cache and EventInput generation are correct.
- First wrong value appears in recurrence expansion output.
- Wrong calendar day is then preserved into rendered events.

## Plugin-Side Fix (Current SSOT Location)

Files:

- `src/core/time/FullCalendarTimeBridge.ts` (implementation)
- `src/core/TimeEngine.ts` (SSOT façade)
- `src/features/timezone/Timezone.ts` (backward-compatible re-export shim)

Function:

- `patchRRuleTimezoneExpansion(...)`

What changed:

1. Wraps both `recurringTypes[0].parse` and `recurringTypes[0].expand` using a `WeakMap` keyed by plugin instance (preventing double-wrapping).
2. Unfolds lines, splits semicolon-joined `DTSTART;...;RRULE:...`, and splits multi-value `EXDATE` lines into single-value lines before FullCalendar's `parseMarker`.
3. Tags all-day (`VALUE=DATE` / `allDay`) series with `_ofcIsDateOnly: true` and returns pure UTC midnight DateMarkers (eliminating midnight-DST spring-forward shifts such as `America/Havana` `2026-03-08`).
4. For zoned timed series, clears `tzid` during `between()`, aligns UTC `UNTIL` tokens into source-zone wall-clock time, clears internal `_cache`, and projects each occurrence via Luxon into UTC-field FullCalendar DateMarkers.
5. Encodes/decodes all colons (`%3A`) globally via `ICalLineScanner` so fixed offsets and multi-colon `TZID`s never fail in `rrule.js`.

## Why UTC Getters Matter

Using local getters (`getFullYear/getDate`) on recurrence Date objects can leak system timezone effects and shift weekday/date. Using UTC getters keeps reconstruction stable across environments.

## Regression Coverage

Test file:

- `src/features/timezone/Timezone.test.ts`

Key checks:

- The Asia/Shanghai weekly case remains on Friday.
- Fallback to original behavior still works when `tzid` is missing.

The test is intended to prevent this date-shift bug from silently returning.

## Notes for Future Maintenance

- If upgrading `@fullcalendar/rrule`, re-check whether `DTSTART;TZID=...` detection is fixed upstream.
- Keep this patch until upstream behavior is verified safe for all timezone combinations.
- Re-run timezone recurrence tests whenever FullCalendar or rrule dependencies change.
