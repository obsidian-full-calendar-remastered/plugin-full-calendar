import type { RequestUrlResponse } from 'obsidian';
import { t } from '../../features/i18n/i18n';
import { showNotice } from '../../utils/showNotice';

export const DEFAULT_AUTH_PROXY_BASE_URL = 'https://oauth.full-calendar-remastered.in';

export type OAuthProxyProvider = 'google' | 'outlook';

export const REPEATED_REFRESH_FAILURE_THRESHOLD = 3;
export const UPGRADE_NOTICE_COOLDOWN_MS = 6 * 60 * 60 * 1000;
export const REPEATED_FAILURE_NOTICE_COOLDOWN_MS = 6 * 60 * 60 * 1000;
export const SERVER_NOTICE_COOLDOWN_MS = 24 * 60 * 60 * 1000;

const MAX_SERVER_MESSAGE_LENGTH = 300;
const UPGRADE_NOTICE_TIMEOUT_MS = 15000;
const FAILURE_NOTICE_TIMEOUT_MS = 12000;

interface FailureTracker {
  consecutiveFailures: number;
  lastNoticeAt: number;
}

const upgradeNoticeTimestamps = new Map<string, number>();
const serverNoticeTimestamps = new Map<string, number>();
const refreshFailureTrackers = new Map<string, FailureTracker>();

export class UpgradeRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UpgradeRequiredError';
  }
}

export function getProxyRequestHeaders(pluginVersion?: string): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const trimmed = pluginVersion?.trim();
  if (trimmed) {
    headers['X-FCR-Plugin-Version'] = trimmed;
  }
  return headers;
}

function getHeaderCaseInsensitive(
  headers: Record<string, string> | undefined,
  name: string
): string | undefined {
  if (!headers) return undefined;
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      return value;
    }
  }
  return undefined;
}

function sanitizeServerMessage(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, MAX_SERVER_MESSAGE_LENGTH);
}

/**
 * Displays an optional, non-blocking server notice delivered via the `X-FCR-Notice` response header.
 * Debounced to at most once per 24 hours per unique message.
 */
export function handleProxyServerNotice(
  response: Pick<RequestUrlResponse, 'headers'>,
  now: number = Date.now()
): void {
  const rawNotice = getHeaderCaseInsensitive(response.headers, 'x-fcr-notice');
  const message = sanitizeServerMessage(rawNotice);
  if (!message) return;

  const lastShown = serverNoticeTimestamps.get(message) ?? 0;
  if (now - lastShown < SERVER_NOTICE_COOLDOWN_MS) return;

  serverNoticeTimestamps.set(message, now);
  showNotice(message, FAILURE_NOTICE_TIMEOUT_MS);
}

/**
 * Handles HTTP 426 Upgrade Required responses from the OAuth proxy.
 * Returns true if the response was a 426 (caller must not wipe credentials).
 */
export function handleUpgradeRequiredResponse(
  provider: OAuthProxyProvider,
  response: Pick<RequestUrlResponse, 'status' | 'json'>,
  options?: { interactive?: boolean; now?: number }
): boolean {
  if (response.status !== 426) return false;

  let serverMessage: string | null;
  try {
    const body = response.json as { message?: unknown } | undefined;
    serverMessage = sanitizeServerMessage(body?.message);
  } catch {
    serverMessage = null;
  }

  const fallbackMessage =
    provider === 'google' ? t('google.auth.upgradeRequired') : t('outlook.auth.upgradeRequired');
  const message = serverMessage || fallbackMessage;

  const now = options?.now ?? Date.now();
  const dedupeKey = `${provider}:${message}`;
  const lastShown = upgradeNoticeTimestamps.get(dedupeKey) ?? 0;

  if (options?.interactive || now - lastShown >= UPGRADE_NOTICE_COOLDOWN_MS) {
    upgradeNoticeTimestamps.set(dedupeKey, now);
    showNotice(message, UPGRADE_NOTICE_TIMEOUT_MS);
  }

  return true;
}

export function recordRefreshSuccess(provider: OAuthProxyProvider, accountKey: string): void {
  const key = `${provider}:${accountKey}`;
  const existing = refreshFailureTrackers.get(key);
  if (existing) {
    existing.consecutiveFailures = 0;
  }
}

/**
 * Tracks consecutive non-network, non-revocation refresh failures and surfaces a debounced
 * notice prompting the user to check for a plugin update or GitHub Issues for outage updates.
 */
export function recordRefreshFailure(
  provider: OAuthProxyProvider,
  accountKey: string,
  now: number = Date.now()
): void {
  const key = `${provider}:${accountKey}`;
  const tracker = refreshFailureTrackers.get(key) ?? {
    consecutiveFailures: 0,
    lastNoticeAt: 0
  };
  tracker.consecutiveFailures += 1;

  if (
    tracker.consecutiveFailures >= REPEATED_REFRESH_FAILURE_THRESHOLD &&
    now - tracker.lastNoticeAt >= REPEATED_FAILURE_NOTICE_COOLDOWN_MS
  ) {
    tracker.lastNoticeAt = now;
    const message =
      provider === 'google'
        ? t('google.auth.repeatedRefreshFailure')
        : t('outlook.auth.repeatedRefreshFailure');
    showNotice(message, FAILURE_NOTICE_TIMEOUT_MS);
  }

  refreshFailureTrackers.set(key, tracker);
}

export function resetOAuthProxyNoticeState(): void {
  upgradeNoticeTimestamps.clear();
  serverNoticeTimestamps.clear();
  refreshFailureTrackers.clear();
}
