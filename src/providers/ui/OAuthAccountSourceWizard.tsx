/**
 * @file OAuthAccountSourceWizard.tsx
 * @brief Reusable 2-step OAuth account & calendar/task-list selection wizard.
 *
 * @description
 * Consolidates the shared account selection, token refresh, item listing, and
 * multi-select saving flow used by Google Calendar, Google Tasks, and Outlook.
 *
 * @license See LICENSE.md
 */

import * as React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Setting } from 'obsidian';
import FullCalendarPlugin from '../../main';
import { t } from '../../features/i18n/i18n';

export interface OAuthAccountBase {
  id: string;
  email: string;
  expiryDate?: number | null;
}

export interface OAuthSelectableItem {
  id: string;
  name: string;
  description?: string;
  color?: string;
}

export interface OAuthSavedItem {
  id: string;
  name: string;
  color: string;
}

export interface OAuthAccountSourceWizardLabels {
  loading: string;
  selectAccountTitle: string;
  connectAccountBtn: string;
  reconnectBtn: string;
  selectItemsBtn: string;
  selectItemsTitle: (email: string) => string;
  noItemsDesc: string;
  itemsDesc: string;
  backBtn: string;
  saveBtn: (count: number) => string;
}

export interface OAuthAccountSourceWizardProps<
  TAccount extends OAuthAccountBase,
  TItem extends OAuthSelectableItem
> {
  plugin: FullCalendarPlugin;
  workspaceAccountAddedEvent: string;
  getAccounts: () => TAccount[];
  hasRefreshToken: (accountId: string) => boolean;
  onConnectAccount: () => void;
  onReconnectAccount: (account: TAccount) => void;
  fetchAvailableItems: (account: TAccount) => Promise<TItem[]>;
  formatFetchError: (account: TAccount, errorMessage: string) => string;
  labels: OAuthAccountSourceWizardLabels;
  formatSavedItem?: (item: TItem, account: TAccount) => OAuthSavedItem;
  onSave: (configs: OAuthSavedItem[], accountId: string) => void;
  onClose: () => void;
}

export function OAuthAccountSourceWizard<
  TAccount extends OAuthAccountBase,
  TItem extends OAuthSelectableItem
>({
  plugin,
  workspaceAccountAddedEvent,
  getAccounts,
  hasRefreshToken,
  onConnectAccount,
  onReconnectAccount,
  fetchAvailableItems,
  formatFetchError,
  labels,
  formatSavedItem,
  onSave,
  onClose
}: OAuthAccountSourceWizardProps<TAccount, TItem>): React.ReactElement | null {
  const [view, setView] = useState<'account-select' | 'item-select'>('account-select');
  const [accounts, setAccounts] = useState<TAccount[]>(() => [...getAccounts()]);
  const [selectedAccount, setSelectedAccount] = useState<TAccount | null>(null);
  const [availableItems, setAvailableItems] = useState<TItem[]>([]);
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const accountListRef = useRef<HTMLDivElement>(null);
  const itemListRef = useRef<HTMLDivElement>(null);
  const isMountedRef = useRef(true);
  const requestIdRef = useRef(0);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      requestIdRef.current += 1;
    };
  }, []);

  useEffect(() => {
    const handleAccountAdded = () => {
      setAccounts([...getAccounts()]);
    };
    (plugin.app.workspace as unknown as { on: (name: string, cb: () => void) => void }).on(
      workspaceAccountAddedEvent,
      handleAccountAdded
    );
    return () => {
      (plugin.app.workspace as unknown as { off: (name: string, cb: () => void) => void }).off(
        workspaceAccountAddedEvent,
        handleAccountAdded
      );
    };
  }, [plugin, workspaceAccountAddedEvent, getAccounts]);

  const handleToggle = useCallback((id: string, value: boolean) => {
    setSelection(prev => {
      const next = new Set(prev);
      if (value) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const handleSelectAccount = useCallback(
    async (account: TAccount) => {
      const reqId = ++requestIdRef.current;
      setIsLoading(true);
      setError(null);
      setSelectedAccount(account);
      setSelection(new Set());
      setAvailableItems([]);

      try {
        const items = await fetchAvailableItems(account);
        if (!isMountedRef.current || reqId !== requestIdRef.current) return;
        setAvailableItems(items);
        setView('item-select');
      } catch (e) {
        if (!isMountedRef.current || reqId !== requestIdRef.current) return;
        const message = e instanceof Error ? e.message : 'An unknown error occurred.';
        setError(formatFetchError(account, message));
        setView('account-select');
      } finally {
        if (isMountedRef.current && reqId === requestIdRef.current) {
          setIsLoading(false);
        }
      }
    },
    [fetchAvailableItems, formatFetchError]
  );

  const handleSave = () => {
    if (!selectedAccount) return;
    const selectedConfigs = availableItems
      .filter(item => selection.has(item.id))
      .map(item =>
        formatSavedItem
          ? formatSavedItem(item, selectedAccount)
          : {
              id: item.id,
              name: item.name,
              color: item.color || ''
            }
      );
    onSave(selectedConfigs, selectedAccount.id);
    onClose();
  };

  useEffect(() => {
    if (view !== 'account-select' || !accountListRef.current) return;
    const container = accountListRef.current;
    container.empty();

    accounts.forEach(account => {
      const hasToken = hasRefreshToken(account.id);
      const isTokenMissingOrExpired = !hasToken || account.expiryDate === null;
      const displayName =
        account.email + (hasToken ? '' : ` (${t('settings.credentials.keychainMissing')})`);
      const setting = new Setting(container).setName(displayName);

      if (isTokenMissingOrExpired) {
        setting.addButton(button =>
          button
            .setButtonText(labels.reconnectBtn)
            .setCta()
            .onClick(() => onReconnectAccount(account))
        );
      } else {
        setting.addButton(button =>
          button.setButtonText(labels.selectItemsBtn).onClick(() => handleSelectAccount(account))
        );
      }
    });

    new Setting(container).setName(labels.selectAccountTitle).addButton(button =>
      button
        .setButtonText(labels.connectAccountBtn)
        .setCta()
        .onClick(() => onConnectAccount())
    );
  }, [
    view,
    accounts,
    hasRefreshToken,
    labels,
    onReconnectAccount,
    onConnectAccount,
    handleSelectAccount
  ]);

  useEffect(() => {
    if (view !== 'item-select' || !itemListRef.current) return;
    const container = itemListRef.current;
    container.empty();

    availableItems.forEach(item => {
      const setting = new Setting(container).setName(item.name);
      if (item.description) {
        setting.setDesc(item.description);
      }
      setting.addToggle(toggle => {
        toggle.setValue(false).onChange(value => handleToggle(item.id, value));
      });
    });
  }, [view, availableItems, handleToggle]);

  if (isLoading) return <div>{labels.loading}</div>;

  if (view === 'account-select') {
    return (
      <div>
        <div className="setting-item setting-item-heading">
          <div className="setting-item-info">
            <div className="setting-item-name">{labels.selectAccountTitle}</div>
          </div>
        </div>
        {error && <p className="mod-warning">{error}</p>}
        <div ref={accountListRef}></div>
      </div>
    );
  }

  return (
    <div>
      <div className="setting-item setting-item-heading">
        <div className="setting-item-info">
          <div className="setting-item-name">
            {labels.selectItemsTitle(selectedAccount?.email ?? '')}
          </div>
          <div className="setting-item-description">
            {availableItems.length === 0 ? labels.noItemsDesc : labels.itemsDesc}
          </div>
        </div>
      </div>

      <div ref={itemListRef}></div>

      <div className="setting-item">
        <div className="setting-item-control">
          <button
            onClick={() => {
              requestIdRef.current += 1;
              setSelection(new Set());
              setView('account-select');
            }}
          >
            {labels.backBtn}
          </button>
          <button
            className="mod-cta u-ml-auto"
            onClick={handleSave}
            disabled={selection.size === 0}
          >
            {labels.saveBtn(selection.size)}
          </button>
        </div>
      </div>
    </div>
  );
}
