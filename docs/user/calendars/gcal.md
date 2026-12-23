# Google Calendar Two-Way Sync

Easily add, edit, and delete events from your private Google Calendar directly in Obsidian using **OAuth 2.0 authentication**.

!!! success "Verified Integration"
    Full Calendar Remastered is an officially verified Google integration. You can now connect your accounts directly without creating your own Google Cloud credentials.

Calendars automatically refresh every **5 minutes**. To manually refresh calendars, run the [FCR Command](../features/nlp.md): `refresh calendars` or use the command `Full Calendar: Revalidate remote calendars`.

!!! tip "Power Up with Categories"
    Google Calendar events fully support [Advanced Categories](../events/categories.md). Use a title like `Personal - Doctor` to automatically apply your "Personal" color and styling.


---

## Quick Start: Connecting Your Account

1.  Open [Full Calendar Settings](../settings/index.md) → [Calendar Sources](../settings/sources.md).
2.  Click **Add Source** and select **Google Calendar**.
3.  Click **Login with Google**. This will open your default browser.
4.  Follow the standard Google sign-in flow.
5.  Once authorized, select the specific calendars you want to display in Obsidian.

### Reconnecting an Existing Account

If an account's authorization expires or credentials become unavailable:

1. A **Reconnect** button appears directly next to the account in **Calendar Sources** setup and in **Settings → Integrations → Google Accounts**.
2. Clicking **Reconnect** automatically targets that account using Google's `login_hint`, preventing accidental sign-ins to alternative Google browser profiles.
3. The plugin flags the request as a reconnection (`reconnect: true`), ensuring the stateless token handshake handles the re-authorization cleanly.
4. If a different Google profile is selected in the browser during reconnect, the plugin detects the identity mismatch and protects existing account mappings from state corruption.

---

## Advanced: Custom Google Cloud Credentials (Optional)

If you prefer to maintain your own OAuth Client ID and Secret for privacy or development reasons, you can enable **Custom Credentials** in the [API and Security Settings](../settings/api.md).

### Step-by-Step Setup Guide

#### 1️⃣ Create a Project in Google Cloud Console
![Google Console Project Setup](../../assets/calendars/google-setup/1.google-console-project.gif)

#### 2️⃣ Configure OAuth Consent Screen
![Setup Project Config](../../assets/calendars/google-setup/2.setup-config-for-oauth.gif)

#### 3️⃣ Enable the Google Calendar API
![Enable Calendar API](../../assets/calendars/google-setup/3.calender-api-enable.gif)

#### 4️⃣ Add Your Google Account as a Test User
![Add Test User](../../assets/calendars/google-setup/4.add-test-user.gif)

#### 5️⃣ Create OAuth Credentials for a Desktop Client
![Create OAuth ID](../../assets/calendars/google-setup/5.OuAuth-ID.gif)

#### 6️⃣ Add Your Client ID and Secret to the Plugin
![Add ID to Plugin](../../assets/calendars/google-setup/6.Add-ID-to-Obsidian.gif)

---

## Feature Notes

- **Two-Way Sync**: Changes made in Obsidian (create, edit, delete) are instantly reflected in Google Calendar.
- **Google Tasks Coexistence**: Connecting [Google Tasks](gtasks.md) under the same Google account is fully safe. Each provider requests only its own OAuth permissions, and the plugin automatically preserves both providers' access — connecting Tasks never removes your Calendar authorization, and vice versa.
- **Video Conferencing**: Automatically extracts meeting links (e.g., Google Meet, Zoom, Webex) from `conferenceData` and `hangoutLink`, injecting them into the event's location or description (with one-click **Open location in browser** / **Join video call** actions in the context menu, event modal, and status bar). See the [Video Conference & Linkification Guide](../events/manage.md#video-conference--linkification-support).
- **Per-Event Colors & Labels (Opt-In)**: Enable the **Event colors** toggle on any Google Calendar source row in **Settings → Calendars** to render individual event `colorId` (1–11) and custom Google Calendar label colors (`eventLabelId`). When enabled, per-event colors take precedence over [Advanced Categories](../events/categories.md) and calendar source colors; events without a per-event color fall back normally.
- **Event Attendees (Read-Only)**: Syncs event attendees (`name`, `email`, `responseStatus`) for display in the Event Details and Edit Event modals, and exposes `{{attendees}}`, `{{attendeesList}}`, and `{{attendeesEmails}}` in [Note Templates](../features/templates.md). Calendar writes omit `attendees` to avoid sending unintended invite emails.
- **Display Mode Persistence**: Custom display modes (`background`, `inverse-background`, `list-item`, `block`) are persisted to Google Calendar using private extended properties (`extendedProperties.private['ofc-display']`), preventing sync operations from reverting background styling back to standard foreground events.
- **Non-Destructive Sync via HTTP PATCH**: Calendar updates issue HTTP `PATCH` requests rather than replacing entire resources via `PUT`. This safeguards attendee lists, Google Meet conference details, event colors (`colorId`), and third-party calendar metadata from accidental deletion.
- **Non-Destructive Reminder Synchronization**: Omitting reminders preserves Google Calendar's default calendar notifications. When reminders are configured, both popup and email alarms are captured and synchronized, while untouched reminders pass through intact without collapsing multiple reminders into a single value.
- **Full RFC 5545 Recurrence Generator**: Backed by a dedicated recurrence rule engine (`recurrenceRule.ts`) supporting daily intervals, weekly, monthly, and yearly recurring series, all-day recurring events, and isolated single-instance overrides.
- **Recurring Events & Cancellations**: Supports single-instance exceptions and cancellations. Deleting a single instance in a series creates a proper "cancelled" instance in the Google API without affecting the remainder of the series.
- **Timezone Management**: Events are normalized to your [Display Timezone](../settings/fc_config.md) while respecting the original source timezone for recurrence rules.
- **Event Linked Notes**: Keep rich local meeting notes or agendas connected directly to remote Google Calendar events with automated template population. Name-based mode reuses the exact sanitized title file; deadline-based mode can keep recurring occurrences separate. See the [Event Linked Notes Guide](../features/event-linked-notes.md) for details.
- **Mobile Support**: On iOS/Android, the login flow opens a browser tab to perform OAuth. If iOS Safari or Obsidian's environment blocks the popup window, Full Calendar automatically detects this and presents an interactive copy-paste authorization modal so you can complete sign-in without getting stranded.

## Troubleshooting & Manual Authorization

*   **Manual Authorization:** See the [Central Troubleshooting Guide](../guides/troubleshooting.md#google-calendar-authentication-manual-flow) for help with OAuth redirects, popup blocking fallbacks, and manual copy-paste login.
*   **Android and iOS Authentication Workaround:** For step-by-step instructions on authenticating Google Calendar/Tasks on mobile devices using vault synchronization, see [Mobile Authentication Workaround](../guides/troubleshooting.md#mobile-authentication-workaround).

---

[CalDAV Two-Way Sync](caldav.md) · [iCal / ICS Support](ics.md) · [Back to Index](index.md)
