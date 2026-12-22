/**
 * @file GoogleConfigComponent.tsx
 * @brief React component for the multi-account Google Calendar setup wizard.
 * @license See LICENSE.md
 */

import * as React from 'react';
import { useCallback, useMemo } from 'react';
import { PluginState } from '../../../core/PluginState';
import { GoogleAccount } from '../../../types/settings';
import { startGoogleLogin } from '../auth/auth';
import FullCalendarPlugin from '../../../main';
import { GoogleApiError } from '../auth/request';
import { GoogleAuthManager } from '../auth/GoogleAuthManager';
import { t } from '../../../features/i18n/i18n';
import { CredentialStore } from '../../../features/credentials/CredentialStore';
import { OAuthAccountSourceWizard, OAuthSelectableItem } from '../../ui/OAuthAccountSourceWizard';

type SelectedGoogleCalendar = {
  id: string;
  name: string;
  color: string;
};

interface GoogleConfigComponentProps {
  plugin: FullCalendarPlugin;
  onSave: (configs: SelectedGoogleCalendar[], accountId: string) => void;
  onClose: () => void;
}

export const GoogleConfigComponent: React.FC<GoogleConfigComponentProps> = ({
  plugin,
  onSave,
  onClose
}) => {
  const authManager = useMemo(() => new GoogleAuthManager(plugin), [plugin]);

  const getAccounts = useCallback(() => PluginState.getSettings().googleAccounts || [], []);

  const hasRefreshToken = useCallback(
    (accountId: string) => CredentialStore.hasGoogleRefreshToken(accountId),
    []
  );

  const fetchAvailableItems = useCallback(
    async (account: GoogleAccount): Promise<OAuthSelectableItem[]> => {
      if (!account.accessToken || !account.expiryDate || Date.now() >= account.expiryDate - 60000) {
        const token = await authManager.getTokenForSource({
          type: 'google',
          id: `temp_${account.id}`,
          name: account.email,
          calendarId: 'primary',
          googleAccountId: account.id,
          color: ''
        });
        if (!token) {
          throw new GoogleApiError(
            `Failed to refresh token for ${account.email}. Please try connecting the account again.`
          );
        }
        account.accessToken = token;
      }

      const { fetchGoogleCalendarList } = await import('../auth/api');
      const allCalendars = await fetchGoogleCalendarList(plugin, account);
      const existingGoogleIds = new Set(
        PluginState.getSettings()
          .calendarSources.filter(
            (s): s is Extract<typeof s, { type: 'google'; calendarId: string }> =>
              s.type === 'google'
          )
          .map(s => s.calendarId)
      );

      return allCalendars
        .filter(cal => !existingGoogleIds.has(cal.id))
        .map(cal => ({
          id: cal.id,
          name: cal.summary,
          description: typeof cal.description === 'string' ? cal.description : '',
          color: cal.backgroundColor || ''
        }));
    },
    [authManager, plugin]
  );

  const labels = useMemo(
    () => ({
      loading: t('google.loading'),
      selectAccountTitle: t('google.selectAccount.title'),
      connectAccountBtn: t('google.buttons.connectAccount'),
      reconnectBtn: t('google.buttons.reconnect') || 'Reconnect',
      selectItemsBtn: t('google.buttons.selectCalendars'),
      selectItemsTitle: (email: string) => t('google.selectCalendars.title', { email }),
      noItemsDesc: t('google.selectCalendars.noCalendars'),
      itemsDesc: t('google.selectCalendars.description'),
      backBtn: t('google.buttons.backToAccounts'),
      saveBtn: (count: number) =>
        count === 1
          ? t('google.buttons.addCalendars', { count })
          : t('google.buttons.addCalendarsPlural', { count })
    }),
    []
  );

  return (
    <OAuthAccountSourceWizard<GoogleAccount, OAuthSelectableItem>
      plugin={plugin}
      workspaceAccountAddedEvent="full-calendar:google-account-added"
      getAccounts={getAccounts}
      hasRefreshToken={hasRefreshToken}
      onConnectAccount={() => {
        void startGoogleLogin(plugin);
      }}
      onReconnectAccount={account => {
        void startGoogleLogin(plugin, 'calendar', {
          isReconnect: true,
          email: account.email
        });
      }}
      fetchAvailableItems={fetchAvailableItems}
      formatFetchError={(account, message) =>
        `Failed to fetch calendars for ${account.email}. ${message}`
      }
      labels={labels}
      onSave={onSave}
      onClose={onClose}
    />
  );
};
