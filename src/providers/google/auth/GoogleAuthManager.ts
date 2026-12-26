import { showNotice } from '../../../utils/showNotice';
/**
 * @file GoogleAuthManager.ts
 * @brief Centralized manager for Google account authentication and token handling.
 * @license See LICENSE.md
 */

import { PluginState } from '../../../core/PluginState';
import { SettingsOps } from '../../../core/settings';
import { requestUrl } from 'obsidian';
import FullCalendarPlugin from '../../../main';
import { CalendarInfo } from '../../../types';
import { GoogleAccount } from '../../../types/settings';
// generateCalendarId import removed - was unused
import { t } from '../../../features/i18n/i18n';
import { AccountMismatchError } from '../../utils/oauthSessionStore';
import {
  CredentialStore,
  sanitizeSecretKeyPart
} from '../../../features/credentials/CredentialStore';
import {
  DEFAULT_AUTH_PROXY_BASE_URL,
  clearRefreshFailureTracker,
  coalesceInFlightRefresh,
  getProxyRequestHeaders,
  handleProxyServerNotice,
  handleUpgradeRequiredResponse,
  isOAuthPermanentRevocation,
  parseValidRefreshTokenPayload,
  recordRefreshFailure,
  recordRefreshSuccess
} from '../../utils/oauthProxyNotice';

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const PROXY_REFRESH_URL = `${DEFAULT_AUTH_PROXY_BASE_URL}/api/google/refresh`;
const PUBLIC_CLIENT_ID = '272284435724-ltjbog78np5lnbjhgecudaqhsfba9voi.apps.googleusercontent.com';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';

// Type alias for a Google source from Zod schema
type GoogleCalendarInfo = Extract<CalendarInfo, { type: 'google' }>;

export class GoogleAuthManager {
  private plugin: FullCalendarPlugin;

  constructor(plugin: FullCalendarPlugin) {
    this.plugin = plugin;
  }

  /**
   * Refreshes an access token using a refresh token for a specific account.
   * This method MUTATES the provided account object and SAVES settings.
   */
  private async refreshAccessToken(account: GoogleAccount): Promise<string | null> {
    const settings = PluginState.getSettings();
    const accountId = account.id;
    const refreshToken = CredentialStore.getGoogleRefreshToken(accountId);
    if (!refreshToken) {
      console.error(`No refresh token available. Account: ${account.email} (ID: ${accountId})`);
      return null;
    }

    const clientId = settings.useCustomGoogleClient ? settings.googleClientId : PUBLIC_CLIENT_ID;
    const clientSecret = settings.useCustomGoogleClient
      ? CredentialStore.getGoogleClientSecret()
      : '';

    let tokenUrl: string;
    let requestBody: string;
    let requestHeaders: Record<string, string>;

    if (settings.useCustomGoogleClient) {
      tokenUrl = GOOGLE_TOKEN_URL;
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: clientId,
        refresh_token: refreshToken,
        client_secret: clientSecret
      });
      requestBody = body.toString();
      requestHeaders = { 'Content-Type': 'application/x-www-form-urlencoded' };
    } else {
      tokenUrl = PROXY_REFRESH_URL;
      const body = {
        client_id: clientId,
        refresh_token: refreshToken
      };
      requestBody = JSON.stringify(body);
      requestHeaders = getProxyRequestHeaders(this.plugin?.manifest?.version);
    }

    return coalesceInFlightRefresh('google', accountId, async () => {
      try {
        const response = await requestUrl({
          method: 'POST',
          url: tokenUrl,
          headers: requestHeaders,
          body: requestBody,
          throw: false
        });

        if (!settings.useCustomGoogleClient && handleUpgradeRequiredResponse('google', response)) {
          return null;
        }

        if (!settings.useCustomGoogleClient) {
          handleProxyServerNotice(response);
        }

        if (response.status >= 200 && response.status < 300) {
          const data = parseValidRefreshTokenPayload(response);
          if (!data) {
            console.error(
              'Google token refresh returned 2xx with invalid JSON payload:',
              response.text
            );
            if (!settings.useCustomGoogleClient) {
              recordRefreshFailure('google', accountId);
            }
            return null;
          }

          recordRefreshSuccess('google', accountId);
          CredentialStore.setGoogleAccessToken(accountId, data.access_token);
          if (data.refresh_token) {
            CredentialStore.setGoogleRefreshToken(accountId, data.refresh_token);
          }
          const nextExpiry = Date.now() + data.expires_in * 1000;
          await PluginState.patchSettings(
            [SettingsOps.patchById('googleAccounts', accountId, { expiryDate: nextExpiry })],
            { persist: 'silent', source: 'background' }
          );
          return data.access_token;
        }

        // If we get here, it's an error status from the token endpoint.
        console.error(
          `Failed to refresh Google access token. Status: ${response.status} Body: ${response.text}`
        );

        // Only permanently wipe credentials if the response body contains an explicit OAuth
        // revocation error code. Generic 400/401 responses can be caused by transient proxy
        // failures, captive portals, or temporary Google service disruptions.
        const isPermanentRevocation = isOAuthPermanentRevocation(response);

        if (isPermanentRevocation) {
          recordRefreshSuccess('google', accountId);
          const storedAccount = PluginState.getSettings().googleAccounts.find(
            a => a.id === accountId
          );
          if (storedAccount) {
            CredentialStore.setGoogleAccessToken(accountId, null);
            CredentialStore.setGoogleRefreshToken(accountId, null);
            await PluginState.patchSettings(
              [SettingsOps.patchById('googleAccounts', accountId, { expiryDate: null })],
              { persist: 'silent', source: 'background' }
            );
            showNotice(t('google.auth.expired'));
          }
        } else if (!settings.useCustomGoogleClient) {
          recordRefreshFailure('google', accountId);
        }

        return null;
      } catch (e) {
        // This catch block will now mostly catch network errors (offline),
        // since we set throw: false for HTTP status errors.
        console.error('Network error during Google token refresh:', e);
        // Do NOT wipe credentials here. Just return null so the fetch fails gracefully for now.
        return null;
      }
    });
  }

  /**
   * Retrieves a valid access token for a given Google calendar source.
   * It handles both the new multi-account model (via `googleAccountId`) and the legacy
   * embedded `auth` object model with a fallback.
   */
  public async getTokenForAccount(accountId: string): Promise<string | null> {
    const account = PluginState.getSettings().googleAccounts.find(a => a.id === accountId);
    if (!account) {
      console.error(`Could not find Google account with ID: ${accountId}`);
      return null;
    }

    const accessToken = CredentialStore.getGoogleAccessToken(account.id);
    if (accessToken && account.expiryDate && Date.now() < account.expiryDate - 60000) {
      return accessToken;
    }
    return this.refreshAccessToken(account);
  }

  public async getTokenForSource(source: GoogleCalendarInfo): Promise<string | null> {
    if (!source.googleAccountId) {
      console.error(
        'Google source is missing a googleAccountId. It may need to be re-added.',
        source
      );
      showNotice(t('google.auth.authFailed'));
      return null;
    }
    return this.getTokenForAccount(source.googleAccountId);
  }

  /**
   * Fetches the user's email address using the standard OIDC userinfo endpoint.
   */
  private async getUserEmail(accessToken: string): Promise<string> {
    const response = await requestUrl({
      url: USERINFO_URL,
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    return (response.json as { email: string }).email;
  }

  /**
   * Adds a new Google Account to the plugin's settings.
   * This is called after a successful OAuth flow.
   */
  public async addAccount(auth: {
    refreshToken: string;
    accessToken: string;
    expiryDate: number;
    grantedScopes: string;
    expectedEmail?: string;
  }): Promise<GoogleAccount> {
    const userEmail = await this.getUserEmail(auth.accessToken);
    if (!userEmail) {
      throw new Error('Google OAuth failed: No email returned from userinfo');
    }

    if (
      auth.expectedEmail &&
      auth.expectedEmail.trim().toLowerCase() !== userEmail.trim().toLowerCase()
    ) {
      const msg =
        t('google.auth.emailMismatch', {
          expected: auth.expectedEmail.trim(),
          received: userEmail.trim()
        }) ||
        `Account mismatch: expected ${auth.expectedEmail.trim()}, but authenticated as ${userEmail.trim()}.`;
      showNotice(msg);
      throw new AccountMismatchError(
        `Google OAuth account mismatch: expected ${auth.expectedEmail.trim()}, got ${userEmail.trim()}`
      );
    }

    const existingAccounts = PluginState.getSettings().googleAccounts || [];
    const migratedPlaceholderAccounts = existingAccounts.filter(
      a => a.email === 'Migrated Account'
    );
    const existingAccount =
      existingAccounts.find(
        a => a.id === `gcal_${userEmail}` || a.email.toLowerCase() === userEmail.toLowerCase()
      ) ??
      (!auth.expectedEmail && migratedPlaceholderAccounts.length === 1
        ? migratedPlaceholderAccounts[0]
        : undefined);

    // Compute collision-free account ID (distinct emails like alice.smith vs alice-smith
    // otherwise collapse to the same sanitized SecretStorage key).
    let accountId = existingAccount?.id ?? `gcal_${userEmail}`;
    if (
      !existingAccount &&
      existingAccounts.some(
        a => a.id !== accountId && sanitizeSecretKeyPart(a.id) === sanitizeSecretKeyPart(accountId)
      )
    ) {
      let hash = 0x811c9dc5;
      for (let i = 0; i < userEmail.length; i++) {
        hash ^= userEmail.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
      }
      accountId = `gcal_${userEmail}_${(hash >>> 0).toString(16)}`;
    }

    // Merge new scopes with any previously granted scopes so that re-authorizing
    // one provider (e.g. tasks) never forgets scopes from another (e.g. calendar).
    const mergedScopeTokens = Array.from(
      new Set([
        ...(existingAccount?.grantedScopes ?? '').split(' ').filter(Boolean),
        ...auth.grantedScopes.split(' ').filter(Boolean)
      ])
    );

    const useSecureMode =
      !PluginState.getSettings().useLegacyPlaintextCredentials &&
      CredentialStore.isSecretStorageSupported();

    const newAccount: GoogleAccount = {
      id: accountId,
      email: userEmail,
      refreshToken: useSecureMode ? null : auth.refreshToken,
      accessToken: useSecureMode ? null : auth.accessToken,
      expiryDate: auth.expiryDate,
      grantedScopes: mergedScopeTokens.join(' ')
    };

    if (useSecureMode) {
      // Store tokens in OS Keychain BEFORE broadcasting the new account
      CredentialStore.setGoogleRefreshToken(accountId, auth.refreshToken);
      CredentialStore.setGoogleAccessToken(accountId, auth.accessToken);
    }

    await PluginState.patchSettings([SettingsOps.upsertById('googleAccounts', newAccount)]);
    recordRefreshSuccess('google', accountId);

    // Notify UI that a Google account was added
    this.plugin.app.workspace.trigger('full-calendar:google-account-added');

    return PluginState.getSettings().googleAccounts.find(a => a.id === accountId) ?? newAccount;
  }

  /**
   * Removes a Google Account and all its associated calendars.
   */
  public async removeAccount(accountId: string): Promise<void> {
    clearRefreshFailureTracker('google', accountId);
    CredentialStore.clearGoogleAccountCredentials(accountId);
    const matchingSourceIds = (PluginState.getSettings().calendarSources || [])
      .filter(
        s => (s.type === 'google' || s.type === 'googletasks') && s.googleAccountId === accountId
      )
      .map(s => s.id);
    await PluginState.patchSettings([
      SettingsOps.removeById('googleAccounts', accountId),
      ...matchingSourceIds.map(id => SettingsOps.removeById('calendarSources', id))
    ]);
  }
}
