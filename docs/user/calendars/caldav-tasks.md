# CalDAV Tasks

**CalDAV Tasks** connects task collections stored as standard iCalendar `VTODO` resources on CalDAV servers (such as Fastmail, Nextcloud, or Radicale). It is separate from the regular [CalDAV calendar](caldav.md) source so a task collection is never treated as an appointment calendar.

!!! warning "iCloud Reminders are not supported"
    Apple migrated upgraded iCloud Reminders (iOS 13 / macOS Catalina and later) into a private CloudKit store that no longer syncs via CalDAV. Any remaining `Reminders ⚠️` collection returned by `caldav.icloud.com` is an empty legacy placeholder and will not sync with the Apple Reminders app. Use a standard CalDAV task provider (such as Fastmail or Nextcloud) instead.

## Configuration

1. Open **Settings → Full Calendar → Calendar Sources**.
2. Select **CalDAV Tasks**, then add the source.
3. Enter your CalDAV server domain or URL (e.g. `caldav.fastmail.com` or `https://caldav.fastmail.com/`), username, and password. Alternatively, check **Manual collection URL** if you want to enter a direct collection URL.
4. Click **Find Calendars & Tasks**. Full Calendar uses standard CalDAV auto-discovery (RFC 5397 / RFC 4791) to discover your task collections.
5. Select the task lists you want to sync (e.g. *Habits*, *Work*, *Personal*) and click **Import Selected**.
6. For Fastmail, use your Fastmail address and an app password. For Nextcloud or self-hosted servers, use an app password or your server credentials.

Passwords follow Full Calendar's existing CalDAV credential handling. When Obsidian SecretStorage is available, the saved password is removed from plugin settings and is not displayed in the calendar-source row.

## Mapping and synchronization

| VTODO data | Full Calendar behavior |
| --- | --- |
| `DTSTART` | Preferred calendar placement |
| `DUE` without `DTSTART` | Calendar placement; retained as a due value, not an event end |
| No usable date | Unified Task Backlog |
| `STATUS:COMPLETED` or `COMPLETED` | Completed task |
| `PERCENT-COMPLETE:100` | Completed task |
| `NEEDS-ACTION` / `IN-PROCESS` | Active task |
| `CANCELLED` | Kept out of the active calendar/backlog |
| `LOCATION` | Location shown in the event/task editor and preserved on write-back |
| `RRULE` | Parsed for display and preserved during ordinary edits |

Date-only, floating date/time, UTC, and `TZID` values are supported. When both `DTSTART` and `DUE` exist, moving the task shifts both while retaining their interval. Full Calendar does not invent a duration for a due-only reminder.

The source supports:

- Read and refresh without title/date-based duplication.
- Create with a stable UID and conditional `PUT`.
- Edit title, date/time, description, location, and completion.
- Complete and reopen using `STATUS` plus `COMPLETED`.
- Delete the exact CalDAV resource URL.
- ETag conflict protection on updates.
- Undated task creation and drag scheduling through the Task Backlog.

Updates fetch and patch the original `VTODO`. Unmapped properties, including vendor extensions and existing recurrence rules, are retained.

## Limitations

- Existing `RRULE` data is displayed and preserved, but creating/changing recurrence and editing or completing one recurring instance are not yet supported.
- Cancelled tasks are not rendered because the shared task model has no separate cancelled visual state.
- Server-side sync tokens are not yet used; refreshes query the VTODO collection and reconcile stable href/UID/ETag identity.

## Troubleshooting

- **iCloud Reminders (`Reminders ⚠️`) not syncing:** Apple migrated upgraded iCloud Reminders (iOS 13 / macOS Catalina and later) to a private CloudKit store that does not sync over CalDAV. Any remaining `Reminders ⚠️` collection on `caldav.icloud.com` is an empty legacy placeholder.
- **Authentication failed (401):** verify the username and app-specific password.
- **Permission denied (403):** the account can read the collection but cannot perform the requested operation.
- **Not a calendar collection:** use the direct task-list collection URL rather than an account or principal root.
- **No VTODO capability:** choose a collection that advertises or contains `VTODO` tasks.
- **Conflict (409/412):** refresh first; the task changed remotely after it was loaded.
- **Malformed iCalendar:** the invalid resource is skipped while other tasks continue loading.
