# Outbound Network Requests

This plugin is designed around privacy and local-first principles. All network communications are executed directly from your local Obsidian application to the respective remote endpoints. 


This page acts as a complete, audited registry of all network communications performed by the plugin. For details on how local data is handled, see the [Privacy Policy](../legal/privacy-policy.md) and the [Data Integrity Guide](data_integrity.md).

---

## Remote Calendar Integrations

> A stateless Cloudflare Worker (`gcal-proxy-server.plugin-fcr.workers.dev`, migrated from Vercel in [Issue #367](https://github.com/obsidian-full-calendar-remastered/plugin-full-calendar/issues/367)) is used solely for the Google and Outlook OAuth token handshake when using the built-in OAuth client.

### Google Calendar & Google Tasks
- **Connection:** Inbound & Outbound (Internet)
- **Related Guides:** [Google Calendar Guide](../calendars/gcal.md) | [Google Tasks Guide](../calendars/gtasks.md) | [API & Security Settings](../settings/api.md)
- **Endpoints:**
    - `accounts.google.com` (OAuth authorization page)
    - `gcal-proxy-server.plugin-fcr.workers.dev` (Stateless Cloudflare Worker OAuth token/refresh handshake when using the default client)
    - `oauth2.googleapis.com` (Token generation & refresh)
    - `www.googleapis.com` (API queries for `/calendar/v3` and `/tasks/v1`)
- **Purpose:** Secure OAuth authentication, calendar/task listing, and event synchronization.
- **Trigger:** Background sync sweeps, startup refresh, or manual edits in calendar views.

### Microsoft Outlook Calendar
- **Connection:** Inbound & Outbound (Internet)
- **Related Guides:** [Outlook Calendar Guide](../calendars/outlook.md) | [API & Security Settings](../settings/api.md)
- **Endpoints:**
    - `login.microsoftonline.com` (OAuth login flow)
    - `gcal-proxy-server.plugin-fcr.workers.dev` (Stateless Cloudflare Worker OAuth token/refresh handshake when using the default client)
    - `graph.microsoft.com` (Microsoft Graph API v1.0 queries)
- **Purpose:** Authenticating accounts, fetching remote calendars, and uploading event modifications.
- **Trigger:** Scheduled sync sweeps, calendar view updates, or manual interactions.

### CalDAV Calendar and CalDAV Tasks
- **Connection:** Inbound & Outbound (Internet)
- **Related Guides:** [CalDAV Guide](../calendars/caldav.md) | [CalDAV Tasks](../calendars/caldav-tasks.md)
- **Endpoints:** User-specified custom CalDAV host (e.g. Nextcloud, Fastmail, Apple iCloud, Synology, Radicale).
- **Purpose:** Synchronizing calendar events and tasks (VTODO) using standard HTTP methods (`PROPFIND`, `REPORT`, `GET`, `PUT`, `DELETE`).
- **Trigger:** Periodic background sync cycles or manual refresh.

### ICS (iCalendar) External Feeds
- **Connection:** Inbound (Internet)
- **Related Guides:** [ICS Calendar Guide](../calendars/ics.md)
- **Endpoints:** User-specified remote feed URLs (using `webcal://`, `http://`, or `https://` schemes).
- **Purpose:** Fetching read-only remote iCal events via standard `GET` requests.
- **Trigger:** Automatically when loading or refreshing calendar views.


---

## Weather & Dynamic Utility Resources

### Weather Forecast Services
- **Connection:** Inbound (Internet)
- **Related Guides:** [Weather Forecasts](../features/weather.md)
- **Endpoints:**
    - `api.open-meteo.com` (Retrieving forecast metrics)
    - `geocoding-api.open-meteo.com` (Resolving city coordinate mapping)
- **Purpose:** Resolving configured city/region names to latitude/longitude coordinates and fetching daily/hourly forecasts.
- **Trigger:** Weather widget rendering in active views or settings updates.

### Dynamic Asset Downloads (CDN Scripts)
- **Connection:** Inbound (Internet)
- **Related Features:** [Internationalization](../features/i18n.md) | [FCR Command (NLP)](../features/nlp.md) | [ChronoAnalyser](../chrono_analyser/embedded_charts.md)
- **Endpoints:**
    - `cdn.jsdelivr.net` (for `date-holidays` script)
    - `cdn.plot.ly` (for `plotly.js` interactive charting)
    - `fcr-cdn.plugin-fcr.workers.dev` (for UI translations, NLP locale files, ChronoAnalyzer demo data, and cached Agent specification and plugin documentation index files)
- **Purpose:** Lazy-loading external scripts and payloads to keep the main plugin installation light.
- **Trigger:** English UI & NLP is already hardcoded, translation `.json` for other languages are downloaded when required. *Subsequently redownloaded on plugin updates*. 

!!! info "Local Script Caching"
    All scripts and assets downloaded from these CDNs are cached permanently inside your vault's plugin directory under assets/locales/nlp. Subsequent loads are served **100% offline**.


---

## Local Integration Companions

### ActivityWatch Sync
- **Connection:** Outbound (Localhost only)
- **Related Guides:** [ActivityWatch Integration](../calendars/activitywatch.md) | [Chrono Analyser Settings](../chrono_analyser/settings.md)
- **Endpoints:** User-configured local server port (default: `http://127.0.0.1:5600`).
- **Purpose:** Querying local bucket logs (`/api/0/buckets`) and active application/browser events to construct activity events.
- **Trigger:** User-initiated sync or automatic cycles (if configured).

### FCR Reminder Companion
- **Connection:** Outbound (Localhost only)
- **Related Guides:** [Reminders & Notifications](../features/reminders.md) | [Reminders Settings](../settings/reminders.md)
- **Endpoints:** User-configured local daemon API port (default: `http://127.0.0.1:45677`).
- **Purpose:** Probing daemon status (`/status`) and pushing notification payloads (`/sync`) to trigger desktop notifications.
- **Trigger:** Background timer pinging and sync cycles when reminders are enabled.

---

## Calendar Agent (Managed AI & BYOK)

### Managed AI Cloud Gateway (Default — GDPR & Zero Data Retention)
- **Connection:** Outbound (Internet, HTTPS/SSE)
- **Related Guides:** [Calendar Agent Guide](../features/agent.md) | [Privacy Policy](../legal/privacy-policy.md)
- **Endpoints:**
    - `gateway.full-calendar-remastered.in` (`/v1/trials/register`, `/v1/licenses/activate`, `/v1/account/usage`, `/v1/chat/completions`)
- **Purpose:** Cryptographically signed (ECDSA P-256) stateless chat completion streaming and Weighted Token Credit (WTC) accounting via EU-hosted Zero Data Retention (ZDR) inference. Zero prompts or calendar event contents are persisted on the gateway or AI provider.
- **Trigger:** User-initiated prompts, trial activation, license activation, or balance refreshes when the Calendar Agent is enabled in **Free trial and managed plans** mode.

### Bring-Your-Own-Key (BYOK) AI Endpoints (Optional)
- **Connection:** Outbound (Internet or Localhost, depending on user preset)
- **Related Guides:** [Calendar Agent Guide](../features/agent.md)
- **Endpoints:** User-configured OpenAI-compatible `/v1/chat/completions` endpoint (e.g., `api.openai.com`, `openrouter.ai`, `api.groq.com`, `api.deepseek.com`, or local `http://localhost:11434/v1` for Ollama / `http://localhost:1234/v1` for LM Studio).
- **Purpose:** Direct LLM completions and tool calls using the user's own API key or local offline inference server.
- **Trigger:** User-initiated agent chat turns or connection tests when **Provider mode** is switched to **Bring your own key (byok)**.
