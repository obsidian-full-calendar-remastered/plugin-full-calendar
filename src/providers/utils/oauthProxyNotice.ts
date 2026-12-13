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
const MAX_TRACKED_ENTRIES = 50;
const UPGRADE_NOTICE_TIMEOUT_MS = 15000;
const FAILURE_NOTICE_TIMEOUT_MS = 12000;

export interface ValidatedRefreshPayload {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
}

const upgradeNoticeTimestamps = new Map<string, number>();
const serverNoticeTimestamps = new Map<string, number>();
const refreshFailureCounts = new Map<string, number>();
const providerFailureNoticeTimestamps = new Map<OAuthProxyProvider, number>();
const inFlightRefreshes = new Map<string, Promise<string | null>>();

function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= MAX_TRACKED_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    }
  }
  map.set(key, value);
}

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
  const normalized = raw
    // eslint-disable-next-line no-control-regex -- intentionally strip ASCII control chars from remote header/JSON notices
    .replace(/[\x00-\x1F\x7F]+/g, ' ')
    .trim();
  if (!normalized) return null;
  return normalized.slice(0, MAX_SERVER_MESSAGE_LENGTH);
}

/**
 * Safely checks whether an OAuth token-endpoint error response represents an explicit
 * RFC 6749 permanent credential revocation (`invalid_grant` or `invalid_client`).
 * Never throws even when Obsidian's `response.json` getter throws SyntaxError on HTML/text bodies.
 */
export function isOAuthPermanentRevocation(response: Pick<RequestUrlResponse, 'json'>): boolean {
  try {
    const body = response.json as { error?: unknown } | undefined;
    return body?.error === 'invalid_grant' || body?.error === 'invalid_client';
  } catch {
    return false;
  }
}

/**
 * Safely parses and validates a 2xx OAuth refresh response payload before callers mutate
 * stored credentials or reset failure counters.
 */
export function parseValidRefreshTokenPayload(
  response: Pick<RequestUrlResponse, 'json'>
): ValidatedRefreshPayload | null {
  try {
    const body = response.json as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object') return null;
    const accessToken = body.access_token;
    const rawExpiresIn = body.expires_in;
    const refreshToken = body.refresh_token;
    if (typeof accessToken !== 'string' || accessToken.trim().length === 0) return null;

    let expiresIn: number;
    if (typeof rawExpiresIn === 'number') {
      expiresIn = rawExpiresIn;
    } else if (typeof rawExpiresIn === 'string' && /^\d+(?:\.\d+)?$/.test(rawExpiresIn.trim())) {
      expiresIn = Number(rawExpiresIn.trim());
    } else {
      return null;
    }

    if (!Number.isFinite(expiresIn) || expiresIn <= 0) return null;
    return {
      access_token: accessToken,
      expires_in: expiresIn,
      ...(typeof refreshToken === 'string' && refreshToken.trim().length > 0
        ? { refresh_token: refreshToken }
        : {})
    };
  } catch {
    return null;
  }
}

/**
 * Coalesces concurrent token refresh requests for the same `(provider, accountKey)` across
 * multiple calendar/task provider instances so a single token expiry never fans out into
 * duplicate proxy calls or false-positive repeated-failure notices.
 */
export function coalesceInFlightRefresh(
  provider: OAuthProxyProvider,
  accountKey: string,
  refreshFn: () => Promise<string | null>
): Promise<string | null> {
  const key = `${provider}:${accountKey}`;
  const existing = inFlightRefreshes.get(key);
  if (existing) {
    return existing;
  }

  const promise = Promise.resolve()
    .then(refreshFn)
    .finally(() => {
      if (inFlightRefreshes.get(key) === promise) {
        inFlightRefreshes.delete(key);
      }
    });

  inFlightRefreshes.set(key, promise);
  return promise;
}

/**
 * Displays an optional, non-blocking server notice delivered via the `X-FCR-Notice` response header.
 * Debounced to at most once per 24 hours per unique message. Skips 426 responses to avoid double toasts.
 */
export function handleProxyServerNotice(
  response: Pick<RequestUrlResponse, 'headers'> & { status?: number },
  now: number = Date.now()
): void {
  if (response.status === 426) return;
  const rawNotice = getHeaderCaseInsensitive(response.headers, 'x-fcr-notice');
  const message = sanitizeServerMessage(rawNotice);
  if (!message) return;

  const lastShown = serverNoticeTimestamps.get(message);
  if (lastShown !== undefined && now - lastShown < SERVER_NOTICE_COOLDOWN_MS) return;

  setBoundedMap(serverNoticeTimestamps, message, now);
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
  // Deduplicate by message text so dual-provider users (Google + Outlook) do not see identical 426 toasts simultaneously.
  const lastShown = upgradeNoticeTimestamps.get(message);

  if (
    options?.interactive ||
    lastShown === undefined ||
    now - lastShown >= UPGRADE_NOTICE_COOLDOWN_MS
  ) {
    setBoundedMap(upgradeNoticeTimestamps, message, now);
    showNotice(message, UPGRADE_NOTICE_TIMEOUT_MS);
  }

  return true;
}

export function recordRefreshSuccess(provider: OAuthProxyProvider, accountKey: string): void {
  refreshFailureCounts.delete(`${provider}:${accountKey}`);
}

export function clearRefreshFailureTracker(provider: OAuthProxyProvider, accountKey: string): void {
  refreshFailureCounts.delete(`${provider}:${accountKey}`);
}

/**
 * Tracks consecutive non-network, non-revocation refresh failures per account and surfaces a
 * provider-debounced notice prompting the user to check for a plugin update or GitHub Issues.
 */
export function recordRefreshFailure(
  provider: OAuthProxyProvider,
  accountKey: string,
  now: number = Date.now()
): void {
  const key = `${provider}:${accountKey}`;
  const nextCount = (refreshFailureCounts.get(key) ?? 0) + 1;
  setBoundedMap(refreshFailureCounts, key, nextCount);

  const lastProviderNotice = providerFailureNoticeTimestamps.get(provider);
  if (
    nextCount >= REPEATED_REFRESH_FAILURE_THRESHOLD &&
    (lastProviderNotice === undefined ||
      now - lastProviderNotice >= REPEATED_FAILURE_NOTICE_COOLDOWN_MS)
  ) {
    providerFailureNoticeTimestamps.set(provider, now);
    const message =
      provider === 'google'
        ? t('google.auth.repeatedRefreshFailure')
        : t('outlook.auth.repeatedRefreshFailure');
    showNotice(message, FAILURE_NOTICE_TIMEOUT_MS);
  }
}

export function resetOAuthProxyNoticeState(): void {
  upgradeNoticeTimestamps.clear();
  serverNoticeTimestamps.clear();
  refreshFailureCounts.clear();
  providerFailureNoticeTimestamps.clear();
  inFlightRefreshes.clear();
}
