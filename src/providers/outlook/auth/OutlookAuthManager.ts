import { showNotice } from '../../../utils/showNotice';
import { requestUrl } from 'obsidian';
import FullCalendarPlugin from '../../../main';
import { PluginState } from '../../../core/PluginState';
import { SettingsOps } from '../../../core/settings';
import { CalendarInfo } from '../../../types';
import { MicrosoftAccount } from '../../../types/settings';
import { t } from '../../../features/i18n/i18n';
import { resolveOutlookAuthConfig } from './config';
import { AccountMismatchError } from '../../utils/oauthSessionStore';
import { CredentialStore } from '../../../features/credentials/CredentialStore';
import {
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

const ME_URL = 'https://graph.microsoft.com/v1.0/me';

type OutlookCalendarInfo = Extract<CalendarInfo, { type: 'outlook' }>;

export class OutlookAuthManager {
  private plugin: FullCalendarPlugin;

  constructor(plugin: FullCalendarPlugin) {
    this.plugin = plugin;
  }

  private async refreshAccessToken(account: MicrosoftAccount): Promise<string | null> {
    const refreshToken = CredentialStore.getMicrosoftRefreshToken(account.id);
    if (!refreshToken) {
      console.error('No refresh token available for Outlook account:', account.id);
      return null;
    }

    const { proxyBaseUrl, isCustom } = resolveOutlookAuthConfig(PluginState.getSettings());
    if (isCustom && !proxyBaseUrl) {
      showNotice(t('outlook.auth.proxyMissing'));
      return null;
    }

    return coalesceInFlightRefresh('outlook', account.id, async () => {
      try {
        const headers = isCustom
          ? { 'Content-Type': 'application/json' }
          : getProxyRequestHeaders(this.plugin?.manifest?.version);

        const response = await requestUrl({
          method: 'POST',
          url: `${proxyBaseUrl}/api/microsoft/refresh`,
          headers,
          body: JSON.stringify({ refresh_token: refreshToken }),
          throw: false
        });

        if (!isCustom && handleUpgradeRequiredResponse('outlook', response)) {
          return null;
        }

        if (!isCustom) {
          handleProxyServerNotice(response);
        }

        if (response.status >= 200 && response.status < 300) {
          const data = parseValidRefreshTokenPayload(response);
          if (!data) {
            console.error(
              'Outlook token refresh returned 2xx with invalid JSON payload:',
              response.text
            );
            if (!isCustom) {
              recordRefreshFailure('outlook', account.id);
            }
            return null;
          }

          recordRefreshSuccess('outlook', account.id);
          CredentialStore.setMicrosoftAccessToken(account.id, data.access_token);
          const nextExpiry = Date.now() + data.expires_in * 1000;
          if (data.refresh_token) {
            CredentialStore.setMicrosoftRefreshToken(account.id, data.refresh_token);
          }
          await PluginState.patchSettings(
            [SettingsOps.patchById('microsoftAccounts', account.id, { expiryDate: nextExpiry })],
            { persist: 'silent', source: 'background' }
          );
          return data.access_token;
        }

        console.error('Failed to refresh Outlook access token:', response.status, response.text);

        // Only permanently wipe credentials on explicit OAuth revocation errors (invalid_grant / invalid_client),
        // matching GoogleAuthManager so captive portals or transient proxy 400/401 responses never log users out.
        const isPermanentRevocation = isOAuthPermanentRevocation(response);
        if (isPermanentRevocation) {
          recordRefreshSuccess('outlook', account.id);
          const storedAccount = PluginState.getSettings().microsoftAccounts.find(
            a => a.id === account.id
          );
          if (storedAccount) {
            CredentialStore.setMicrosoftAccessToken(account.id, null);
            CredentialStore.setMicrosoftRefreshToken(account.id, null);
            await PluginState.patchSettings(
              [SettingsOps.patchById('microsoftAccounts', account.id, { expiryDate: null })],
              { persist: 'silent', source: 'background' }
            );
            showNotice(t('outlook.auth.expired'));
          }
        } else if (!isCustom) {
          recordRefreshFailure('outlook', account.id);
        }
        return null;
      } catch (error) {
        console.error('Network error during Outlook token refresh:', error);
        return null;
      }
    });
  }

  public async getTokenForAccount(accountId: string): Promise<string | null> {
    const account = PluginState.getSettings().microsoftAccounts.find(a => a.id === accountId);
    if (!account) {
      console.error('Could not find Outlook account with ID:', accountId);
      return null;
    }

    const accessToken = CredentialStore.getMicrosoftAccessToken(account.id);
    if (accessToken && account.expiryDate && Date.now() < account.expiryDate - 60000) {
      return accessToken;
    }

    return this.refreshAccessToken(account);
  }

  public async getTokenForSource(source: OutlookCalendarInfo): Promise<string | null> {
    if (!source.microsoftAccountId) {
      showNotice(t('outlook.auth.authFailed'));
      return null;
    }
    return this.getTokenForAccount(source.microsoftAccountId);
  }

  private async getUserIdentity(
    accessToken: string
  ): Promise<{ email: string; id: string; userPrincipalName?: string }> {
    const response = await requestUrl({
      url: ME_URL,
      headers: { Authorization: `Bearer ${accessToken}` }
    });

    const json = response.json as {
      id: string;
      mail?: string | null;
      userPrincipalName?: string;
      displayName?: string;
    };

    const email = json.mail || json.userPrincipalName || json.displayName || json.id;
    return { email, id: json.id, userPrincipalName: json.userPrincipalName };
  }

  public async addAccount(auth: {
    refreshToken: string;
    accessToken: string;
    expiryDate: number;
    expectedEmail?: string;
  }): Promise<MicrosoftAccount> {
    const identity = await this.getUserIdentity(auth.accessToken);
    if (!identity.email) {
      throw new Error(
        'Outlook OAuth failed: No email or identifier returned from Microsoft identity'
      );
    }

    if (auth.expectedEmail) {
      const expected = auth.expectedEmail.trim().toLowerCase();
      const actualMail = identity.email ? identity.email.trim().toLowerCase() : '';
      const actualUpn = identity.userPrincipalName
        ? identity.userPrincipalName.trim().toLowerCase()
        : '';

      const matches = expected === actualMail || (actualUpn && expected === actualUpn);
      if (!matches) {
        const msg =
          t('outlook.auth.emailMismatch', {
            expected: auth.expectedEmail.trim(),
            received: identity.email.trim()
          }) ||
          `Account mismatch: expected ${auth.expectedEmail.trim()}, but authenticated as ${identity.email.trim()}.`;
        showNotice(msg);
        throw new AccountMismatchError(
          `Outlook OAuth account mismatch: expected ${auth.expectedEmail.trim()}, got ${identity.email.trim()}`
        );
      }
    }

    const existingAccount = (PluginState.getSettings().microsoftAccounts || []).find(
      a => a.id === `ms_${identity.id}`
    );
    const useSecureMode =
      !PluginState.getSettings().useLegacyPlaintextCredentials &&
      CredentialStore.isSecretStorageSupported();

    const newAccount: MicrosoftAccount = {
      id: existingAccount?.id ?? `ms_${identity.id}`,
      email: identity.email,
      refreshToken: useSecureMode ? null : auth.refreshToken,
      accessToken: useSecureMode ? null : auth.accessToken,
      expiryDate: auth.expiryDate
    };

    if (useSecureMode) {
      // Store tokens in OS Keychain BEFORE broadcasting the new account
      CredentialStore.setMicrosoftRefreshToken(newAccount.id, auth.refreshToken);
      CredentialStore.setMicrosoftAccessToken(newAccount.id, auth.accessToken);
    }

    await PluginState.patchSettings([SettingsOps.upsertById('microsoftAccounts', newAccount)]);
    recordRefreshSuccess('outlook', newAccount.id);

    this.plugin.app.workspace.trigger('full-calendar:outlook-account-added');
    return (
      PluginState.getSettings().microsoftAccounts.find(a => a.id === newAccount.id) ?? newAccount
    );
  }

  public async removeAccount(accountId: string): Promise<void> {
    clearRefreshFailureTracker('outlook', accountId);
    CredentialStore.clearMicrosoftAccountCredentials(accountId);
    const matchingSourceIds = (PluginState.getSettings().calendarSources || [])
      .filter(source => source.type === 'outlook' && source.microsoftAccountId === accountId)
      .map(source => source.id);
    await PluginState.patchSettings([
      SettingsOps.removeById('microsoftAccounts', accountId),
      ...matchingSourceIds.map(id => SettingsOps.removeById('calendarSources', id))
    ]);
  }
}
