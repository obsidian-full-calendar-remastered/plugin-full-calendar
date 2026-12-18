import { showNotice } from '../../../utils/showNotice';
/**
 * @file GoogleAuthManager.ts
 * @brief Centralized manager for Google account authentication and token handling.
 * @license See LICENSE.md
 */

import { PluginState } from '../../../core/PluginState';
import { requestUrl } from 'obsidian';
import FullCalendarPlugin from '../../../main';
import { CalendarInfo } from '../../../types';
import { GoogleAccount } from '../../../types/settings';
// generateCalendarId import removed - was unused
import { t } from '../../../features/i18n/i18n';
import { AccountMismatchError } from '../../utils/oauthSessionStore';
import { CredentialStore } from '../../../features/credentials/CredentialStore';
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

// Type for legacy auth object found on a source
type LegacyAuth = {
  refreshToken: string | null;
  accessToken: string | null;
  expiryDate: number | null;
};

export class GoogleAuthManager {
  private plugin: FullCalendarPlugin;

  constructor(plugin: FullCalendarPlugin) {
    this.plugin = plugin;
  }

  /**
   * Refreshes an access token using a refresh token for a specific account or legacy source.
   * This method MUTATES the provided account/auth object and SAVES settings.
   */
  private async refreshAccessToken(
    authObj: GoogleAccount | LegacyAuth,
    isLegacy: boolean // This parameter is now effectively unused but safe to keep
  ): Promise<string | null> {
    const settings = PluginState.getSettings();
    const accountId = 'id' in authObj ? authObj.id : null;
    const refreshToken = accountId
      ? CredentialStore.getGoogleRefreshToken(accountId)
      : authObj.refreshToken;
    if (!refreshToken) {
      const email = 'email' in authObj ? authObj.email : 'unknown';
      const id = accountId || 'unknown';
      console.error(`No refresh token available. Account: ${email} (ID: ${id})`);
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

    const accountKey = accountId || 'legacy';

    return coalesceInFlightRefresh('google', accountKey, async () => {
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
              recordRefreshFailure('google', accountKey);
            }
            return null;
          }

          recordRefreshSuccess('google', accountKey);
          // Mutate the object that was passed in / save tokens
          if (accountId) {
            CredentialStore.setGoogleAccessToken(accountId, data.access_token);
            if (data.refresh_token) {
              CredentialStore.setGoogleRefreshToken(accountId, data.refresh_token);
            }
          } else {
            authObj.accessToken = data.access_token;
            if (data.refresh_token) {
              authObj.refreshToken = data.refresh_token;
            }
          }
          authObj.expiryDate = Date.now() + data.expires_in * 1000;

          // Save settings to persist the new token expiry
          await PluginState.saveSettings();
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

        if (isPermanentRevocation && !isLegacy && accountId) {
          recordRefreshSuccess('google', accountKey);
          const account = PluginState.getSettings().googleAccounts.find(a => a.id === accountId);
          if (account) {
            CredentialStore.setGoogleAccessToken(accountId, null);
            CredentialStore.setGoogleRefreshToken(accountId, null);
            account.expiryDate = null;
            await PluginState.saveSettings();
            showNotice(t('google.auth.expired'));
          }
        } else if (!isPermanentRevocation && !settings.useCustomGoogleClient) {
          recordRefreshFailure('google', accountKey);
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
  public async getTokenForSource(source: GoogleCalendarInfo): Promise<string | null> {
    // The ONLY path is now the multi-account path.
    if (!source.googleAccountId) {
      console.error(
        'Google source is missing a googleAccountId. It may need to be re-added.',
        source
      );
      showNotice(t('google.auth.authFailed'));
      return null;
    }

    const account = PluginState.getSettings().googleAccounts.find(
      a => a.id === source.googleAccountId
    );
    if (!account) {
      console.error(`Could not find Google account with ID: ${source.googleAccountId}`);
      return null;
    }

    const accessToken = CredentialStore.getGoogleAccessToken(account.id);
    if (accessToken && account.expiryDate && Date.now() < account.expiryDate - 60000) {
      return accessToken;
    }
    return this.refreshAccessToken(account, false);

    // Legacy fallback removed.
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
    const existingAccount = existingAccounts.find(a => a.id === `gcal_${userEmail}`);

    // Merge new scopes with any previously granted scopes so that re-authorizing
    // one provider (e.g. tasks) never forgets scopes from another (e.g. calendar).
    const mergedScopeTokens = Array.from(
      new Set([
        ...(existingAccount?.grantedScopes ?? '').split(' ').filter(Boolean),
        ...auth.grantedScopes.split(' ').filter(Boolean)
      ])
    );

    const newAccount: GoogleAccount = {
      id: `gcal_${userEmail}`,
      email: userEmail,
      refreshToken: null,
      accessToken: null,
      expiryDate: auth.expiryDate,
      grantedScopes: mergedScopeTokens.join(' ')
    };

    const index = existingAccounts.findIndex(a => a.id === newAccount.id);
    if (index !== -1) {
      existingAccounts[index] = newAccount;
    } else {
      existingAccounts.push(newAccount);
    }
    PluginState.getSettings().googleAccounts = existingAccounts;

    // Save tokens securely
    CredentialStore.setGoogleRefreshToken(newAccount.id, auth.refreshToken);
    CredentialStore.setGoogleAccessToken(newAccount.id, auth.accessToken);
    recordRefreshSuccess('google', newAccount.id);

    await PluginState.saveSettings();

    // Notify UI that a Google account was added
    this.plugin.app.workspace.trigger('full-calendar:google-account-added');

    return newAccount;
  }

  /**
   * Removes a Google Account and all its associated calendars.
   */
  public async removeAccount(accountId: string): Promise<void> {
    clearRefreshFailureTracker('google', accountId);
    PluginState.getSettings().googleAccounts = (
      PluginState.getSettings().googleAccounts || []
    ).filter(a => a.id !== accountId);
    PluginState.getSettings().calendarSources = PluginState.getSettings().calendarSources.filter(
      s => !(s.type === 'google' && s.googleAccountId === accountId)
    );
    await PluginState.saveSettings();
  }
}
