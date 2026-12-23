# Calendar Agent

!!! abstract "At a Glance"
    Schedule, reschedule, scrape timetables, and analyze your time inside Obsidian with an AI assistant that **never reads your vault notes** and **never writes without your approval**. Start in one click via the **Managed AI API** (signup-free 2M-credit/month Free plan · GDPR & Zero Data Retention) or run **100% free via BYOK** (cloud or offline local models).

Fast track: [Setup](#setup-managed-ai-or-byok) · [Open the Agent](#open-the-agent) · [On-Grid Ghost Review](#visual-ghost-cards-on-grid-reviews) · [Write Safety](#write-approval-gate) · [Built-in Tools](#inline-chrono-analytics-weather-plugin-help-tools) · [Privacy & Audit](#privacy-audit-trail)

---

## Setup: Managed AI or BYOK

Configure in **Settings → Full Calendar Remastered → Integrations → Agentic automations (⚙️)** (or directly from the first-run onboarding card in the Agent sidebar).

!!! tip "No-Paywall Pledge"
    Every agent feature works identically in both modes. Optional Managed AI plans fund development and provide zero-config EU inference — see **[Pricing & AI Plans — Full Calendar Remastered](https://full-calendar-remastered.in/pricing/)**.

=== "Managed AI (Default)"

    Uses the stateless EU gateway (`gateway.full-calendar-remastered.in`) with **Zero Data Retention** and **no model training**.

    | Plan | Price | Monthly Credits | Daily Cap | Devices | Auto-Compaction Context |
    | :--- | :---: | :---: | :---: | :---: | :---: |
    | **Free** | **$0 / mo** | **2,000,000** *(resets every 30 days)* | `500,000` / day | 1 | `16K` |
    | **Pro** | **$7 / mo** | **10,000,000** / mo | `3,500,000` / day | 3 | `32K` |
    | **Power** | **$11 / mo** | **24,000,000** / mo | `8,000,000` / day | 5 | `64K` |

    *Token Credits (same rates on all plans):* `1` uncached input token = `1` credit · `1` cached input token = `0.1` credits · `1` output token = `4` credits *(generated output tokens cost 4× input tokens)*. During the initial 14-day refund window on new paid subscriptions, daily caps start at `2,000,000` / day on Pro and `4,000,000` / day on Power. Earlier conversation turns auto-compact transparently when approaching your plan's context limit (or below 15% remaining daily/monthly credits).

    1. Keep **Provider mode** on **Free trial and managed plans**.
    2. Click **Start free trial** — or subscribe at **[Pricing & AI Plans](https://full-calendar-remastered.in/pricing/)**, paste your `fcr_live_...` key, and click **Activate key**.
    3. Use **Refresh balance** to sync credits, or **Deactivate device** (active **Pro** / **Power** plans) to free a slot.

=== "BYOK (Cloud)"

    Connect directly to OpenAI, OpenRouter, Groq, DeepSeek, or any OpenAI-compatible API with zero FCR gateway traffic.

    1. Switch **Provider mode** to **Bring your own key (byok)**.
    2. Pick an **API endpoint preset** (or enter a custom **Endpoint URL** and **Model name**).
    3. Paste your **API key** (stored in your OS keychain via `app.secretStorage`).
    4. Leave **Model temperature** blank for provider defaults *(recommended for Claude & o1/o3 reasoning models)*.
    5. Click **Test connection**.

=== "Local Offline (Ollama / LM Studio)"

    Run 100% offline with tool-capable local models.

    | Runtime | Preset | Endpoint URL | Model | API Key |
    | :--- | :--- | :--- | :--- | :--- |
    | **[Ollama](https://ollama.com)** | `Ollama (Local)` | `http://localhost:11434/v1` | e.g. `llama3.1` | *(blank)* |
    | **[LM Studio](https://lmstudio.ai)** | `LM Studio (Local)` | `http://localhost:1234/v1` | `default` | *(blank)* |

    Start your local server, pick the preset in **BYOK** mode, and click **Test connection**.

---

## Open the Agent

All three surfaces share one live stream — prompts, step traces, **Stop** cancellations, session switches, and proposal decisions sync in real time across open panels.

| Surface | How to Open | Best For |
| :--- | :--- | :--- |
| **[Cockpit HUD](../views/calendar-cockpit.md#4-calendar-agent-module-agenthudmodule)** | Built into the left Calendar Cockpit (`AgentHudModule`) | Quick prompts beside your grid; click **Open panel** to move your draft to the sidebar |
| **Right Sidebar Leaf** | Left ribbon **robot** (`bot`) icon or ++ctrl+p++ → `Full Calendar: Open calendar agent` | Multi-session history (`+`, switcher, delete), charts, and audit logs |
| **Command Modal** | Command Palette quick dialog | One-off prompts from any note |

**Interaction basics:**

- **Starters & follow-up chips** pre-fill the composer so you can edit before sending (proposal-approval chips are filtered out).
- **Copy / Retry** buttons appear on hover for user and failed prompts without discarding your current draft.
- **Stop** immediately aborts active streams or web fetches.
- **[Advanced Categorization](../events/categories.md)** is respected automatically — no manual `Category - SubCategory - ` prefixes needed.

---

## Visual Ghost Cards & On-Grid Reviews

Pending AI proposals project directly onto your active calendar grid before anything touches disk:

| Proposal Type | On-Grid Appearance | Actions |
| :--- | :--- | :--- |
| **Create** | Dashed translucent card with diagonal hatching (`+ New`) | Hover `✓` / `✕` or click for popover |
| **Batch Import** | Individual ghost cards with per-item checkboxes | Toggle items live (syncs with chat card) |
| **Move / Reschedule** | Dimmed origin (`↗ Moving`) + ghost destination (`~ Moved`) | Linked cross-hover highlight, `✓` / `✕` |
| **Metadata Edit** | In-place `~ Edit` badge on the existing event | Click for field-by-field diff popover |
| **Delete** | Red dashed border, strikethrough title, `✕ Delete` badge | Hover `✓` / `✕` or click for snapshot |

- **Detail Popover**: Click any ghost card for full schedule diffs, category tags, **Approve / Reject**, and **Show in Chat**.
- **Floating Review HUD Bar**: Appears bottom-center whenever proposals are pending — step with `‹` / `›` (auto-navigates to target dates), toggle overlays (`Eye`), or run **Approve All** / **Reject All**. Unmounts cleanly when no proposals remain.

---

## Write-Approval Gate

The agent **cannot** mutate your calendar silently. Every write is staged as a proposal card protected by a **SHA-256 argument hash**, a **5-minute TTL**, and **optimistic concurrency checks** (blocking approval if the event changed externally).

- **Create / Update / Delete**: Review schedule, `−` / `+` diffs, or recurrence snapshot, then click **Approve & apply** or **Reject**. Resolved cards collapse in place without scroll jump.
- **Batch Import**: Uncheck unwanted items before clicking **Approve selected (N)**.
- **Bulk & Recovery**: A sticky **Reject all / Approve all (N)** bar appears for 2+ proposals. Transient write failures keep the card open with **Retry apply**.

---

## Inline Chrono Analytics, Weather & Plugin Help Tools

Read-only tools run automatically when your prompt needs them:

| Capability | Tools | What You Get | Reference |
| :--- | :--- | :--- | :--- |
| **Time Analytics** | `get_chrono_overview`, `analyze_time`, `get_chrono_insights` | Interactive inline **Chat Analytics Cards** (Hours/Count toggle, chart switch, drill-down, `fc-calendar` export, Chrono deep link) | [Chrono Analyser](../chrono_analyser/index.md) |
| **Weather** | `get_weather_forecast` | Hourly (≤ 3 days) or daily (4+ days) forecast paired with scheduled events | [Weather Forecasts](weather.md) |
| **Plugin Help** | `lookup_plugin_docs` | Offline search over cached FCR documentation | [User Docs](../index.md) |
| **Web Scraping** | `browse_schedule_online` | Extracts public timetables, syllabi, or `.ics` URLs into a Batch Import checklist | *(Public `http`/`https` only; private/loopback IPs blocked)* |

---

## Privacy & Audit Trail

!!! info "Strict Data Boundaries"
    - **Zero Vault Access**: Reads only cached calendar events and optional weather — never your markdown notes or ActivityWatch logs.
    - **Local Storage & Keychain**: Threads live in `.obsidian/plugins/full-calendar-remastered/agent/`. Keys and tokens stay in `app.secretStorage`.
    - **Full Legal & Network Details**: See the **[Privacy Policy (Managed AI & ZDR)](../legal/privacy-policy.md#managed-ai-service-strictly-gdpr-compliant-zero-data-retention)** and **[Outbound Network Requests](../reference/network_requests.md#calendar-agent-managed-ai-byok)**.

Click the **scroll** icon in the sidebar header (or **View audit trail** in settings) to inspect, export, or clear the local JSONL audit log.

---

## See Also

[Pricing & AI Plans](https://full-calendar-remastered.in/pricing/) · [Privacy Policy](../legal/privacy-policy.md) · [Network Requests](../reference/network_requests.md) · [Agent Architecture](../../architecture/system/features/agent-architecture.md) · [Agent Tool Spec](../../architecture/api/agent-spec.md) · [FCR Command (NLP)](nlp.md)
