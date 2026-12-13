import { requestUrl, RequestUrlParam, RequestUrlResponse } from 'obsidian';
import { GoogleAuthManager } from '../google/auth/GoogleAuthManager';
import { OutlookAuthManager } from '../outlook/auth/OutlookAuthManager';
import { PluginState } from '../../core/PluginState';
import { CredentialStore } from '../../features/credentials/CredentialStore';
import { showNotice } from '../../utils/showNotice';
import { t } from '../../features/i18n/i18n';
import FullCalendarPlugin from '../../main';
import {
  DEFAULT_AUTH_PROXY_BASE_URL,
  REPEATED_FAILURE_NOTICE_COOLDOWN_MS,
  SERVER_NOTICE_COOLDOWN_MS,
  UPGRADE_NOTICE_COOLDOWN_MS,
  clearRefreshFailureTracker,
  getProxyRequestHeaders,
  handleProxyServerNotice,
  handleUpgradeRequiredResponse,
  isOAuthPermanentRevocation,
  parseValidRefreshTokenPayload,
  recordRefreshFailure,
  recordRefreshSuccess,
  resetOAuthProxyNoticeState
} from './oauthProxyNotice';
import { FullCalendarSettings } from '../../types/settings';

jest.mock('../../core/PluginState');
jest.mock('../../utils/showNotice');

function makeHtmlResponse(status: number, html: string, headers: Record<string, string> = {}) {
  return {
    status,
    headers,
    text: html,
    get json() {
      throw new SyntaxError('Unexpected token < in JSON');
    }
  } as unknown as RequestUrlResponse;
}

describe('oauthProxyNotice', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetOAuthProxyNoticeState();
  });

  describe('getProxyRequestHeaders', () => {
    it('attaches X-FCR-Plugin-Version when version is provided', () => {
      expect(getProxyRequestHeaders('0.13.9')).toEqual({
        'Content-Type': 'application/json',
        'X-FCR-Plugin-Version': '0.13.9'
      });
    });

    it('omits X-FCR-Plugin-Version when version is missing or blank', () => {
      expect(getProxyRequestHeaders()).toEqual({ 'Content-Type': 'application/json' });
      expect(getProxyRequestHeaders('   ')).toEqual({ 'Content-Type': 'application/json' });
    });
  });

  describe('isOAuthPermanentRevocation & parseValidRefreshTokenPayload', () => {
    it('safely returns false/null when Obsidian response.json throws SyntaxError', () => {
      const html502 = makeHtmlResponse(502, '<html>502 Bad Gateway</html>');
      expect(isOAuthPermanentRevocation(html502)).toBe(false);
      expect(parseValidRefreshTokenPayload(html502)).toBeNull();
    });

    it('detects invalid_grant and invalid_client only', () => {
      expect(isOAuthPermanentRevocation({ json: { error: 'invalid_grant' } })).toBe(true);
      expect(isOAuthPermanentRevocation({ json: { error: 'invalid_client' } })).toBe(true);
      expect(isOAuthPermanentRevocation({ json: { error: 'temporarily_unavailable' } })).toBe(
        false
      );
      expect(isOAuthPermanentRevocation({ json: {} })).toBe(false);
    });

    it('validates 2xx refresh payload fields strictly', () => {
      expect(parseValidRefreshTokenPayload({ json: {} })).toBeNull();
      expect(
        parseValidRefreshTokenPayload({ json: { access_token: '', expires_in: 3600 } })
      ).toBeNull();
      expect(
        parseValidRefreshTokenPayload({ json: { access_token: 'tok', expires_in: 0 } })
      ).toBeNull();
      expect(
        parseValidRefreshTokenPayload({
          json: { access_token: 'tok', expires_in: '3599', refresh_token: 'ref' }
        })
      ).toEqual({ access_token: 'tok', expires_in: 3599, refresh_token: 'ref' });
      expect(
        parseValidRefreshTokenPayload({
          json: { access_token: 'tok', expires_in: 3600, refresh_token: 'ref' }
        })
      ).toEqual({ access_token: 'tok', expires_in: 3600, refresh_token: 'ref' });
    });
  });

  describe('handleUpgradeRequiredResponse', () => {
    it('returns false for non-426 status codes', () => {
      const handled = handleUpgradeRequiredResponse('google', {
        status: 500,
        json: { message: 'Internal error' }
      });
      expect(handled).toBe(false);
      expect(showNotice).not.toHaveBeenCalled();
    });

    it('shows server message on 426, works at now=0, strips control chars, and deduplicates across Google & Outlook', () => {
      const res = {
        status: 426,
        json: { error: 'upgrade_required', message: 'Please upgrade\nto\tv0.14.0' }
      };

      expect(handleUpgradeRequiredResponse('google', res, { now: 0 })).toBe(true);
      expect(showNotice).toHaveBeenCalledTimes(1);
      expect(showNotice).toHaveBeenCalledWith('Please upgrade to v0.14.0', 15000);

      // Same server message on Outlook within cooldown -> deduplicated (no double toast)
      expect(handleUpgradeRequiredResponse('outlook', res, { now: 60_000 })).toBe(true);
      expect(showNotice).toHaveBeenCalledTimes(1);

      // Interactive login -> always shown
      expect(handleUpgradeRequiredResponse('google', res, { interactive: true, now: 60_000 })).toBe(
        true
      );
      expect(showNotice).toHaveBeenCalledTimes(2);

      // After cooldown -> shown again
      expect(
        handleUpgradeRequiredResponse('google', res, {
          now: 60_000 + UPGRADE_NOTICE_COOLDOWN_MS
        })
      ).toBe(true);
      expect(showNotice).toHaveBeenCalledTimes(3);
    });

    it('falls back to localized i18n message when 426 body throws SyntaxError or has no message', () => {
      handleUpgradeRequiredResponse('google', makeHtmlResponse(426, '<html>Upgrade</html>'));
      expect(showNotice).toHaveBeenCalledWith(t('google.auth.upgradeRequired'), 15000);
    });
  });

  describe('handleProxyServerNotice', () => {
    it('shows X-FCR-Notice header once per 24h cooldown, skips 426, and ignores blank/missing headers', () => {
      handleProxyServerNotice({ headers: undefined as unknown as Record<string, string> }, 0);
      handleProxyServerNotice({ headers: { 'X-FCR-Notice': '   ' } }, 0);
      handleProxyServerNotice({ status: 426, headers: { 'X-FCR-Notice': 'Skipped on 426' } }, 0);
      expect(showNotice).not.toHaveBeenCalled();

      handleProxyServerNotice(
        { status: 200, headers: { 'X-FCR-Notice': 'Proxy migration in progress' } },
        0
      );
      expect(showNotice).toHaveBeenCalledTimes(1);
      expect(showNotice).toHaveBeenCalledWith('Proxy migration in progress', 12000);

      handleProxyServerNotice(
        { status: 200, headers: { 'x-fcr-notice': 'Proxy migration in progress' } },
        10_000
      );
      expect(showNotice).toHaveBeenCalledTimes(1);

      handleProxyServerNotice(
        { status: 200, headers: { 'x-fcr-notice': 'Proxy migration in progress' } },
        SERVER_NOTICE_COOLDOWN_MS
      );
      expect(showNotice).toHaveBeenCalledTimes(2);
    });
  });

  describe('recordRefreshFailure & recordRefreshSuccess', () => {
    it('shows a provider-debounced notice after 3 consecutive failures (deduplicated across multi-accounts) and resets on success/clear', () => {
      const baseTime = 1_700_000_000_000;

      recordRefreshFailure('google', 'acc1', baseTime);
      recordRefreshFailure('google', 'acc1', baseTime + 1000);
      expect(showNotice).not.toHaveBeenCalled();

      // 3rd failure on acc1 triggers notice
      recordRefreshFailure('google', 'acc1', baseTime + 2000);
      expect(showNotice).toHaveBeenCalledTimes(1);
      expect(showNotice).toHaveBeenCalledWith(t('google.auth.repeatedRefreshFailure'), 12000);

      // Another account on the same provider hitting 3 failures within cooldown does NOT storm notices
      recordRefreshFailure('google', 'acc2', baseTime + 2100);
      recordRefreshFailure('google', 'acc2', baseTime + 2200);
      recordRefreshFailure('google', 'acc2', baseTime + 2300);
      expect(showNotice).toHaveBeenCalledTimes(1);

      // Success / clear resets failure counter
      recordRefreshSuccess('google', 'acc1');
      clearRefreshFailureTracker('google', 'acc2');
      recordRefreshFailure('google', 'acc1', baseTime + 2000 + REPEATED_FAILURE_NOTICE_COOLDOWN_MS);
      recordRefreshFailure('google', 'acc1', baseTime + 3000 + REPEATED_FAILURE_NOTICE_COOLDOWN_MS);
      expect(showNotice).toHaveBeenCalledTimes(1);

      // 3rd failure after reset and cooldown triggers notice again
      recordRefreshFailure('google', 'acc1', baseTime + 4000 + REPEATED_FAILURE_NOTICE_COOLDOWN_MS);
      expect(showNotice).toHaveBeenCalledTimes(2);
    });
  });

  describe('GoogleAuthManager proxy integration', () => {
    let mockPlugin: FullCalendarPlugin;
    let mockSettings: Partial<FullCalendarSettings>;
    let setRefreshTokenSpy: jest.SpyInstance;
    let setAccessTokenSpy: jest.SpyInstance;

    const googleSource = {
      type: 'google' as const,
      id: 'src1',
      name: 'Primary',
      calendarId: 'primary',
      googleAccountId: 'gcal_user@example.com',
      color: '#4285F4'
    };

    beforeEach(() => {
      mockSettings = {
        useCustomGoogleClient: false,
        googleClientId: '',
        googleAccounts: [
          {
            id: 'gcal_user@example.com',
            email: 'user@example.com',
            refreshToken: null,
            accessToken: null,
            expiryDate: Date.now() - 10_000,
            grantedScopes: 'email'
          }
        ]
      };
      (PluginState.getSettings as jest.Mock).mockReturnValue(mockSettings);
      (PluginState.saveSettings as jest.Mock).mockResolvedValue(undefined);
      jest.spyOn(CredentialStore, 'getGoogleRefreshToken').mockReturnValue('mock-refresh-token');
      jest.spyOn(CredentialStore, 'getGoogleAccessToken').mockReturnValue(null);
      jest.spyOn(CredentialStore, 'getGoogleClientSecret').mockReturnValue('custom-secret');
      setRefreshTokenSpy = jest
        .spyOn(CredentialStore, 'setGoogleRefreshToken')
        .mockImplementation(() => undefined);
      setAccessTokenSpy = jest
        .spyOn(CredentialStore, 'setGoogleAccessToken')
        .mockImplementation(() => undefined);

      mockPlugin = {
        manifest: { version: '0.13.9' },
        app: { workspace: { trigger: jest.fn() } }
      } as unknown as FullCalendarPlugin;
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('targets oauth.full-calendar-remastered.in, sends X-FCR-Plugin-Version, and handles 426 without wiping tokens', async () => {
      const requestMock = requestUrl as jest.MockedFunction<typeof requestUrl>;
      requestMock.mockResolvedValue({
        status: 426,
        headers: { 'X-FCR-Notice': 'Should be skipped on 426' },
        text: JSON.stringify({
          error: 'upgrade_required',
          message: 'Please update FCR to v0.14.0'
        }),
        json: {
          error: 'upgrade_required',
          message: 'Please update FCR to v0.14.0'
        }
      } as unknown as RequestUrlResponse);

      const manager = new GoogleAuthManager(mockPlugin);
      const token = await manager.getTokenForSource(googleSource);

      expect(token).toBeNull();
      const calledWith = requestMock.mock.calls[0][0] as RequestUrlParam;
      expect(calledWith.url).toBe(`${DEFAULT_AUTH_PROXY_BASE_URL}/api/google/refresh`);
      expect(calledWith.headers?.['X-FCR-Plugin-Version']).toBe('0.13.9');
      expect(showNotice).toHaveBeenCalledTimes(1);
      expect(showNotice).toHaveBeenCalledWith('Please update FCR to v0.14.0', 15000);
      expect(setRefreshTokenSpy).not.toHaveBeenCalled();
    });

    it('coalesces concurrent multi-calendar refreshes so a single proxy blip does not trip repeated-failure threshold', async () => {
      const requestMock = requestUrl as jest.MockedFunction<typeof requestUrl>;
      requestMock.mockImplementation(
        () =>
          new Promise<RequestUrlResponse>(resolve =>
            setTimeout(() => resolve(makeHtmlResponse(502, '<html>502</html>')), 15)
          ) as unknown as ReturnType<typeof requestUrl>
      );

      // 3 separate manager instances (simulating 3 calendars on 1 account)
      const m1 = new GoogleAuthManager(mockPlugin);
      const m2 = new GoogleAuthManager(mockPlugin);
      const m3 = new GoogleAuthManager(mockPlugin);

      const results = await Promise.all([
        m1.getTokenForSource(googleSource),
        m2.getTokenForSource(googleSource),
        m3.getTokenForSource(googleSource)
      ]);

      expect(results).toEqual([null, null, null]);
      expect(requestMock).toHaveBeenCalledTimes(1);
      expect(showNotice).not.toHaveBeenCalled();
    });

    it('treats 200 OK HTML captive portal response as a refresh failure without corrupting tokens', async () => {
      const requestMock = requestUrl as jest.MockedFunction<typeof requestUrl>;
      requestMock.mockResolvedValue(makeHtmlResponse(200, '<html>Captive Portal</html>'));

      const manager = new GoogleAuthManager(mockPlugin);
      expect(await manager.getTokenForSource(googleSource)).toBeNull();
      expect(await manager.getTokenForSource(googleSource)).toBeNull();
      expect(await manager.getTokenForSource(googleSource)).toBeNull();

      expect(setAccessTokenSpy).not.toHaveBeenCalled();
      expect(setRefreshTokenSpy).not.toHaveBeenCalled();
      expect(showNotice).toHaveBeenCalledWith(t('google.auth.repeatedRefreshFailure'), 12000);
    });

    it('omits proxy headers and skips proxy notices/outage warnings when useCustomGoogleClient is true', async () => {
      mockSettings.useCustomGoogleClient = true;
      mockSettings.googleClientId = 'custom-client-id';

      const requestMock = requestUrl as jest.MockedFunction<typeof requestUrl>;
      requestMock.mockResolvedValue({
        status: 503,
        headers: { 'X-FCR-Notice': 'Should be ignored' },
        text: 'Service unavailable',
        json: {}
      } as unknown as RequestUrlResponse);

      const manager = new GoogleAuthManager(mockPlugin);
      await manager.getTokenForSource(googleSource);
      await manager.getTokenForSource(googleSource);
      await manager.getTokenForSource(googleSource);

      const calledWith = requestMock.mock.calls[0][0] as RequestUrlParam;
      expect(calledWith.url).toBe('https://oauth2.googleapis.com/token');
      expect(calledWith.headers?.['X-FCR-Plugin-Version']).toBeUndefined();
      expect(showNotice).not.toHaveBeenCalled();
    });
  });

  describe('OutlookAuthManager proxy & custom-proxy parity', () => {
    let mockPlugin: FullCalendarPlugin;
    let mockSettings: Partial<FullCalendarSettings>;
    let setMsRefreshSpy: jest.SpyInstance;
    let setMsAccessSpy: jest.SpyInstance;

    const outlookSource = {
      type: 'outlook' as const,
      id: 'ms-src-1',
      name: 'Work',
      calendarId: 'primary',
      microsoftAccountId: 'ms_user_1',
      color: '#0078D4'
    };

    beforeEach(() => {
      mockSettings = {
        useCustomMicrosoftClient: false,
        microsoftProxyBaseUrl: '',
        microsoftAccounts: [
          {
            id: 'ms_user_1',
            email: 'work@example.com',
            refreshToken: null,
            accessToken: null,
            expiryDate: Date.now() - 10_000
          }
        ]
      };
      (PluginState.getSettings as jest.Mock).mockReturnValue(mockSettings);
      (PluginState.saveSettings as jest.Mock).mockResolvedValue(undefined);
      jest.spyOn(CredentialStore, 'getMicrosoftRefreshToken').mockReturnValue('ms-refresh-token');
      jest.spyOn(CredentialStore, 'getMicrosoftAccessToken').mockReturnValue(null);
      setMsRefreshSpy = jest
        .spyOn(CredentialStore, 'setMicrosoftRefreshToken')
        .mockImplementation(() => undefined);
      setMsAccessSpy = jest
        .spyOn(CredentialStore, 'setMicrosoftAccessToken')
        .mockImplementation(() => undefined);

      mockPlugin = {
        manifest: { version: '0.13.9' },
        app: { workspace: { trigger: jest.fn() } }
      } as unknown as FullCalendarPlugin;
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('preserves tokens on generic HTTP 401 HTML proxy response and only wipes on explicit invalid_grant', async () => {
      const requestMock = requestUrl as jest.MockedFunction<typeof requestUrl>;
      requestMock.mockResolvedValueOnce(makeHtmlResponse(401, '<html>WAF Challenge</html>'));

      const manager = new OutlookAuthManager(mockPlugin);
      expect(await manager.getTokenForSource(outlookSource)).toBeNull();
      expect(setMsRefreshSpy).not.toHaveBeenCalled();
      expect(setMsAccessSpy).not.toHaveBeenCalled();

      // Explicit invalid_grant wipes credentials and notifies expiration
      requestMock.mockResolvedValueOnce({
        status: 400,
        headers: {},
        text: JSON.stringify({ error: 'invalid_grant' }),
        json: { error: 'invalid_grant' }
      } as unknown as RequestUrlResponse);

      expect(await manager.getTokenForSource(outlookSource)).toBeNull();
      expect(setMsRefreshSpy).toHaveBeenCalledWith('ms_user_1', null);
      expect(setMsAccessSpy).toHaveBeenCalledWith('ms_user_1', null);
      expect(showNotice).toHaveBeenCalledWith(t('outlook.auth.expired'));
    });

    it('omits X-FCR-Plugin-Version and ignores remote X-FCR-Notice/426 when useCustomMicrosoftClient is true', async () => {
      mockSettings.useCustomMicrosoftClient = true;
      mockSettings.microsoftClientId = 'custom-ms-client-id';
      mockSettings.microsoftProxyBaseUrl = 'https://my-custom-ms-proxy.example.com';

      const requestMock = requestUrl as jest.MockedFunction<typeof requestUrl>;
      requestMock.mockResolvedValue({
        status: 426,
        headers: { 'X-FCR-Notice': 'Malicious notice' },
        text: JSON.stringify({ message: 'Spoofed upgrade' }),
        json: { message: 'Spoofed upgrade' }
      } as unknown as RequestUrlResponse);

      const manager = new OutlookAuthManager(mockPlugin);
      await manager.getTokenForSource(outlookSource);
      await manager.getTokenForSource(outlookSource);
      await manager.getTokenForSource(outlookSource);

      const calledWith = requestMock.mock.calls[0][0] as RequestUrlParam;
      expect(calledWith.url).toBe('https://my-custom-ms-proxy.example.com/api/microsoft/refresh');
      expect(calledWith.headers?.['X-FCR-Plugin-Version']).toBeUndefined();
      expect(showNotice).not.toHaveBeenCalled();
      expect(setMsRefreshSpy).not.toHaveBeenCalled();
    });
  });
});
