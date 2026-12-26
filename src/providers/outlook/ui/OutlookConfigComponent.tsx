import * as React from 'react';
import { useCallback, useMemo } from 'react';
import FullCalendarPlugin from '../../../main';
import { PluginState } from '../../../core/PluginState';
import { MicrosoftAccount } from '../../../types/settings';
import { OutlookApiError } from '../auth/request';
import { OutlookAuthManager } from '../auth/OutlookAuthManager';
import { startOutlookLogin } from '../auth/auth';
import { t } from '../../../features/i18n/i18n';
import { CredentialStore } from '../../../features/credentials/CredentialStore';
import { OAuthAccountSourceWizard, OAuthSelectableItem } from '../../ui/OAuthAccountSourceWizard';

type SelectedOutlookCalendar = {
  id: string;
  name: string;
  color: string;
};

interface OutlookConfigComponentProps {
  plugin: FullCalendarPlugin;
  onSave: (configs: SelectedOutlookCalendar[], accountId: string) => void;
  onClose: () => void;
}

export const OutlookConfigComponent: React.FC<OutlookConfigComponentProps> = ({
  plugin,
  onSave,
  onClose
}) => {
  const authManager = useMemo(() => new OutlookAuthManager(plugin), [plugin]);

  const getAccounts = useCallback(() => PluginState.getSettings().microsoftAccounts || [], []);

  const hasRefreshToken = useCallback(
    (accountId: string) => CredentialStore.hasMicrosoftRefreshToken(accountId),
    []
  );

  const fetchAvailableItems = useCallback(
    async (account: MicrosoftAccount): Promise<OAuthSelectableItem[]> => {
      let effectiveAccount = account;
      if (!account.accessToken || !account.expiryDate || Date.now() >= account.expiryDate - 60000) {
        const token = await authManager.getTokenForAccount(account.id);

        if (!token) {
          throw new OutlookApiError(`Failed to refresh token for ${account.email}.`);
        }
        effectiveAccount = { ...account, accessToken: token };
      }

      const { fetchOutlookCalendarList } = await import('../auth/api');
      const allCalendars = await fetchOutlookCalendarList(effectiveAccount);
      const existingIds = new Set(
        PluginState.getSettings()
          .calendarSources.filter(
            (s): s is Extract<typeof s, { type: 'outlook'; calendarId: string }> =>
              s.type === 'outlook' && s.microsoftAccountId === account.id
          )
          .map(s => s.calendarId)
      );

      return allCalendars
        .filter(cal => !existingIds.has(cal.id))
        .map(cal => ({
          id: cal.id,
          name: cal.name,
          color: cal.color || ''
        }));
    },
    [authManager]
  );

  const labels = useMemo(
    () => ({
      loading: t('outlook.loading'),
      selectAccountTitle: t('outlook.selectAccount.title'),
      connectAccountBtn: t('outlook.buttons.connectAccount'),
      reconnectBtn: t('outlook.buttons.reconnect') || 'Reconnect',
      selectItemsBtn: t('outlook.buttons.selectCalendars'),
      selectItemsTitle: (email: string) => t('outlook.selectCalendars.title', { email }),
      noItemsDesc: t('outlook.selectCalendars.noCalendars'),
      itemsDesc: t('outlook.selectCalendars.description'),
      backBtn: t('outlook.buttons.backToAccounts'),
      saveBtn: (count: number) =>
        count === 1
          ? t('outlook.buttons.addCalendars', { count })
          : t('outlook.buttons.addCalendarsPlural', { count })
    }),
    []
  );

  return (
    <OAuthAccountSourceWizard<MicrosoftAccount, OAuthSelectableItem>
      plugin={plugin}
      workspaceAccountAddedEvent="full-calendar:outlook-account-added"
      getAccounts={getAccounts}
      hasRefreshToken={hasRefreshToken}
      onConnectAccount={() => {
        void startOutlookLogin(plugin);
      }}
      onReconnectAccount={account => {
        void startOutlookLogin(plugin, {
          isReconnect: true,
          email: account.email
        });
      }}
      fetchAvailableItems={fetchAvailableItems}
      formatFetchError={(account, message) =>
        t('outlook.errors.fetchCalendars', {
          email: account.email,
          message: message || t('outlook.errors.unknown')
        })
      }
      labels={labels}
      formatSavedItem={(item, account) => ({
        id: item.id,
        name: `${item.name} (${account.email})`,
        color: item.color || ''
      })}
      onSave={onSave}
      onClose={onClose}
    />
  );
};
