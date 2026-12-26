import * as React from 'react';
import { useCallback, useMemo } from 'react';
import { PluginState } from '../../../core/PluginState';
import { GoogleAccount } from '../../../types/settings';
import { startGoogleLogin } from '../../google/auth/auth';
import FullCalendarPlugin from '../../../main';
import { GoogleApiError } from '../../google/auth/request';
import { GoogleAuthManager } from '../../google/auth/GoogleAuthManager';
import { t } from '../../../features/i18n/i18n';
import { CredentialStore } from '../../../features/credentials/CredentialStore';
import { OAuthAccountSourceWizard, OAuthSelectableItem } from '../../ui/OAuthAccountSourceWizard';

type SelectedGoogleTaskList = {
  id: string;
  name: string;
  color: string;
};

interface GoogleTasksConfigComponentProps {
  plugin: FullCalendarPlugin;
  onSave: (configs: SelectedGoogleTaskList[], accountId: string) => void;
  onClose: () => void;
}

export const GoogleTasksConfigComponent: React.FC<GoogleTasksConfigComponentProps> = ({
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
      if (
        account.grantedScopes &&
        !account.grantedScopes.includes('https://www.googleapis.com/auth/tasks')
      ) {
        await startGoogleLogin(plugin, 'tasks', {
          isReconnect: true,
          ...(account.email && account.email.includes('@') ? { email: account.email } : {})
        });
        throw new GoogleApiError(
          `Account ${account.email} needs Google Tasks permission. Please complete authorization and try again.`
        );
      }

      let effectiveAccount = account;
      if (!account.accessToken || !account.expiryDate || Date.now() >= account.expiryDate - 60000) {
        const token = await authManager.getTokenForAccount(account.id);
        if (!token) {
          throw new GoogleApiError(t('google.errors.tokenRefreshFailed', { email: account.email }));
        }
        effectiveAccount = { ...account, accessToken: token };
      }

      const { fetchGoogleTaskList } = await import('../../google/auth/api');
      const allLists = await fetchGoogleTaskList(plugin, effectiveAccount);
      const existingListIds = new Set(
        PluginState.getSettings()
          .calendarSources.filter(
            (s): s is Extract<typeof s, { type: 'googletasks'; listId: string }> =>
              s.type === 'googletasks' && s.googleAccountId === account.id
          )
          .map(s => s.listId)
      );

      return allLists
        .filter(list => !existingListIds.has(list.id))
        .map(list => ({
          id: list.id,
          name: list.title,
          color: '#4285F4' // Google Blue default for Google Tasks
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
      selectItemsBtn: t('google.buttons.selectTaskLists'),
      selectItemsTitle: (email: string) => t('google.selectTasks.title', { email }),
      noItemsDesc: t('google.selectTasks.noTaskLists'),
      itemsDesc: t('google.selectTasks.description'),
      backBtn: t('google.buttons.backToAccounts'),
      saveBtn: () => t('google.buttons.addTaskList')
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
        void startGoogleLogin(plugin, 'tasks');
      }}
      onReconnectAccount={account => {
        void startGoogleLogin(plugin, 'tasks', {
          isReconnect: true,
          ...(account.email && account.email.includes('@') ? { email: account.email } : {})
        });
      }}
      fetchAvailableItems={fetchAvailableItems}
      formatFetchError={(account, message) =>
        t('google.errors.fetchTaskListsFailed', { email: account.email, message })
      }
      labels={labels}
      onSave={onSave}
      onClose={onClose}
    />
  );
};
