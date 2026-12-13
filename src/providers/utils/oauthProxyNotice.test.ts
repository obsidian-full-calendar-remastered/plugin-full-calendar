import { requestUrl, RequestUrlParam, RequestUrlResponse } from 'obsidian';
import { GoogleAuthManager } from '../google/auth/GoogleAuthManager';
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
  getProxyRequestHeaders,
  handleProxyServerNotice,
  handleUpgradeRequiredResponse,
  recordRefreshFailure,
  recordRefreshSuccess,
  resetOAuthProxyNoticeState
} from './oauthProxyNotice';
import { FullCalendarSettings } from '../../types/settings';

jest.mock('../../core/PluginState');
jest.mock('../../utils/showNotice');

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

  describe('handleUpgradeRequiredResponse', () => {
    it('returns false for non-426 status codes', () => {
      const handled = handleUpgradeRequiredResponse('google', {
        status: 500,
        json: { message: 'Internal error' }
      });
      expect(handled).toBe(false);
      expect(showNotice).not.toHaveBeenCalled();
    });

    it('shows server message on 426 and debounces repeated background notices', () => {
      const baseTime = 1_700_000_000_000;
      const res = {
        status: 426,
        json: { error: 'upgrade_required', message: 'Please upgrade to v0.14.0' }
      };

      expect(handleUpgradeRequiredResponse('google', res, { now: baseTime })).toBe(true);
      expect(showNotice).toHaveBeenCalledTimes(1);
      expect(showNotice).toHaveBeenCalledWith('Please upgrade to v0.14.0', 15000);

      // Within cooldown -> suppressed
      expect(handleUpgradeRequiredResponse('google', res, { now: baseTime + 60_000 })).toBe(true);
      expect(showNotice).toHaveBeenCalledTimes(1);

      // Interactive login -> always shown
      expect(
        handleUpgradeRequiredResponse('google', res, { interactive: true, now: baseTime + 60_000 })
      ).toBe(true);
      expect(showNotice).toHaveBeenCalledTimes(2);

      // After cooldown -> shown again
      expect(
        handleUpgradeRequiredResponse('google', res, {
          now: baseTime + 60_000 + UPGRADE_NOTICE_COOLDOWN_MS
        })
      ).toBe(true);
      expect(showNotice).toHaveBeenCalledTimes(3);
    });

    it('falls back to localized i18n message when 426 body has no message', () => {
      handleUpgradeRequiredResponse('google', { status: 426, json: {} });
      expect(showNotice).toHaveBeenCalledWith(t('google.auth.upgradeRequired'), 15000);
    });
  });

  describe('handleProxyServerNotice', () => {
    it('shows X-FCR-Notice header once per 24h cooldown', () => {
      const baseTime = 1_700_000_000_000;
      handleProxyServerNotice(
        { headers: { 'X-FCR-Notice': 'Proxy migration in progress' } },
        baseTime
      );
      expect(showNotice).toHaveBeenCalledTimes(1);
      expect(showNotice).toHaveBeenCalledWith('Proxy migration in progress', 12000);

      handleProxyServerNotice(
        { headers: { 'x-fcr-notice': 'Proxy migration in progress' } },
        baseTime + 10_000
      );
      expect(showNotice).toHaveBeenCalledTimes(1);

      handleProxyServerNotice(
        { headers: { 'x-fcr-notice': 'Proxy migration in progress' } },
        baseTime + SERVER_NOTICE_COOLDOWN_MS
      );
      expect(showNotice).toHaveBeenCalledTimes(2);
    });
  });

  describe('recordRefreshFailure & recordRefreshSuccess', () => {
    it('shows a debounced notice after 3 consecutive failures and resets on success', () => {
      const baseTime = 1_700_000_000_000;

      recordRefreshFailure('google', 'acc1', baseTime);
      recordRefreshFailure('google', 'acc1', baseTime + 1000);
      expect(showNotice).not.toHaveBeenCalled();

      // 3rd failure triggers notice
      recordRefreshFailure('google', 'acc1', baseTime + 2000);
      expect(showNotice).toHaveBeenCalledTimes(1);
      expect(showNotice).toHaveBeenCalledWith(t('google.auth.repeatedRefreshFailure'), 12000);

      // 4th failure within cooldown is suppressed
      recordRefreshFailure('google', 'acc1', baseTime + 3000);
      expect(showNotice).toHaveBeenCalledTimes(1);

      // Success resets failure counter
      recordRefreshSuccess('google', 'acc1');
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
      setRefreshTokenSpy = jest
        .spyOn(CredentialStore, 'setGoogleRefreshToken')
        .mockImplementation(() => undefined);
      jest.spyOn(CredentialStore, 'setGoogleAccessToken').mockImplementation(() => undefined);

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
        headers: {},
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
      const token = await manager.getTokenForSource({
        type: 'google',
        id: 'src1',
        name: 'Primary',
        calendarId: 'primary',
        googleAccountId: 'gcal_user@example.com',
        color: '#4285F4'
      });

      expect(token).toBeNull();
      const calledWith = requestMock.mock.calls[0][0] as RequestUrlParam;
      expect(calledWith.url).toBe(`${DEFAULT_AUTH_PROXY_BASE_URL}/api/google/refresh`);
      expect(calledWith.headers?.['X-FCR-Plugin-Version']).toBe('0.13.9');
      expect(showNotice).toHaveBeenCalledWith('Please update FCR to v0.14.0', 15000);
      expect(setRefreshTokenSpy).not.toHaveBeenCalled();
    });

    it('shows repeated failure notice after 3 consecutive HTTP 402/503 proxy failures without wiping tokens', async () => {
      const requestMock = requestUrl as jest.MockedFunction<typeof requestUrl>;
      requestMock.mockResolvedValue({
        status: 402,
        headers: {},
        text: 'Payment required',
        json: {}
      } as unknown as RequestUrlResponse);

      const manager = new GoogleAuthManager(mockPlugin);
      const source = {
        type: 'google' as const,
        id: 'src1',
        name: 'Primary',
        calendarId: 'primary',
        googleAccountId: 'gcal_user@example.com',
        color: '#4285F4'
      };

      await manager.getTokenForSource(source);
      await manager.getTokenForSource(source);
      expect(showNotice).not.toHaveBeenCalled();

      await manager.getTokenForSource(source);
      expect(showNotice).toHaveBeenCalledTimes(1);
      expect(showNotice).toHaveBeenCalledWith(t('google.auth.repeatedRefreshFailure'), 12000);
      expect(setRefreshTokenSpy).not.toHaveBeenCalled();
    });
  });
});
