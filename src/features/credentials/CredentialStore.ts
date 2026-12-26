import { PluginState } from '../../core/PluginState';
import { SettingsOps, type SettingsOperation } from '../../core/settings';
import type { FullCalendarSettings } from '../../types/settings';

interface ObsidianSecretStorage {
  getSecret(key: string): string;
  setSecret(key: string, value: string): void;
}

interface ObsidianApp {
  secretStorage?: ObsidianSecretStorage;
}

declare const app: ObsidianApp;

/**
 * Deterministic keys for storing secrets in Obsidian's SecretStorage.
 * Obsidian's SecretStorage requires lowercase alphanumeric IDs with optional dashes.
 */
export function sanitizeSecretKeyPart(id: string): string {
  return id.toLowerCase().replace(/[^a-z0-9]/g, '-');
}

export const SECRET_STORAGE_KEYS = {
  googleRefreshToken: (id: string) => `fcr-gcal-ref-${sanitizeSecretKeyPart(id)}`,
  googleAccessToken: (id: string) => `fcr-gcal-acc-${sanitizeSecretKeyPart(id)}`,
  googleClientSecret: () => `fcr-gcal-custom-secret`,
  microsoftRefreshToken: (id: string) => `fcr-ms-ref-${sanitizeSecretKeyPart(id)}`,
  microsoftAccessToken: (id: string) => `fcr-ms-acc-${sanitizeSecretKeyPart(id)}`,
  caldavPassword: (id: string) => `fcr-caldav-pwd-${sanitizeSecretKeyPart(id)}`,
  githubToken: () => `fcr-github-token`,
  agentApiKey: () => `fcr-agent-api-key`
};

const getSecretKey = SECRET_STORAGE_KEYS;

export interface SecretWriteIntent {
  readonly key: string;
  readonly value: string;
}

interface LegacySlot<T = string | null> {
  read: () => T | undefined;
  write: (val: T) => void;
  cleared: T;
}

const findGoogleAccount = (id: string) =>
  PluginState.getSettings().googleAccounts.find(a => a.id === id);
const findMicrosoftAccount = (id: string) =>
  PluginState.getSettings().microsoftAccounts.find(a => a.id === id);
const findCalDAVSource = (id: string) => {
  const s = PluginState.getSettings().calendarSources.find(c => c.id === id);
  return s && (s.type === 'caldav' || s.type === 'caldavtasks') ? s : undefined;
};

export class CredentialStore {
  static isSecretStorageSupported(): boolean {
    return typeof app !== 'undefined' && !!app.secretStorage;
  }

  /**
   * Executes declarative secret writes produced by pure invariants strictly after
   * settings state commit succeeds.
   */
  static applySecretWrites(writes: readonly SecretWriteIntent[]): void {
    if (!writes.length || !this.isSecretStorageSupported()) {
      return;
    }
    for (const write of writes) {
      app.secretStorage?.setSecret(write.key, write.value);
    }
  }

  /**
   * Splits declarative secret write intents into pre-persist writes (non-empty values that
   * must succeed in OS Keychain before scrubbing in-memory/disk state) and post-persist clears
   * (empty values that must run only after disk persistence succeeds).
   */
  static splitSecretWriteIntents(writes: readonly SecretWriteIntent[]): {
    prePersistWrites: SecretWriteIntent[];
    postPersistClears: SecretWriteIntent[];
  } {
    const prePersistWrites: SecretWriteIntent[] = [];
    const postPersistClears: SecretWriteIntent[] = [];
    for (const write of writes) {
      if (write.value === '') {
        postPersistClears.push(write);
      } else {
        prePersistWrites.push(write);
      }
    }
    return { prePersistWrites, postPersistClears };
  }

  /**
   * Plans secure-mode scrubbing ONLY for secret-bearing top-level slices touched by a patch.
   * Pure: returns declarative `ops` and `secretWrites` without mutating `secretStorage`.
   */
  static planSecretScrubForTouchedKeys(
    state: FullCalendarSettings,
    touchedTopKeys: ReadonlySet<string>
  ): {
    ops: SettingsOperation[];
    secretWrites: SecretWriteIntent[];
  } {
    const ops: SettingsOperation[] = [];
    const secretWrites: SecretWriteIntent[] = [];
    if (!this.isSecretStorageSupported() || state.useLegacyPlaintextCredentials) {
      return { ops, secretWrites };
    }

    const scrub = (
      secretKey: string,
      currentVal: string | null | undefined,
      cleared: string | null,
      buildOp: (nextVal: string | null) => SettingsOperation
    ): void => {
      if (currentVal) {
        secretWrites.push({ key: secretKey, value: currentVal });
        ops.push(buildOp(cleared));
      }
    };

    if (touchedTopKeys.has('googleAccounts')) {
      for (const acc of state.googleAccounts || []) {
        if (!acc?.id) continue;
        scrub(getSecretKey.googleRefreshToken(acc.id), acc.refreshToken, null, val =>
          SettingsOps.patchById('googleAccounts', acc.id, { refreshToken: val })
        );
        scrub(getSecretKey.googleAccessToken(acc.id), acc.accessToken, null, val =>
          SettingsOps.patchById('googleAccounts', acc.id, { accessToken: val })
        );
      }
    }

    if (touchedTopKeys.has('microsoftAccounts')) {
      for (const acc of state.microsoftAccounts || []) {
        if (!acc?.id) continue;
        scrub(getSecretKey.microsoftRefreshToken(acc.id), acc.refreshToken, null, val =>
          SettingsOps.patchById('microsoftAccounts', acc.id, { refreshToken: val })
        );
        scrub(getSecretKey.microsoftAccessToken(acc.id), acc.accessToken, null, val =>
          SettingsOps.patchById('microsoftAccounts', acc.id, { accessToken: val })
        );
      }
    }

    if (touchedTopKeys.has('googleClientSecret')) {
      scrub(getSecretKey.googleClientSecret(), state.googleClientSecret, '', val =>
        SettingsOps.set('googleClientSecret', val ?? '')
      );
    }

    if (touchedTopKeys.has('calendarSources')) {
      for (const source of state.calendarSources || []) {
        if (!source?.id) continue;
        if (source.type === 'caldav' || source.type === 'caldavtasks') {
          scrub(getSecretKey.caldavPassword(source.id), source.password, '', val =>
            SettingsOps.patchById('calendarSources', source.id, { password: val ?? '' })
          );
        }
      }
    }

    if (touchedTopKeys.has('githubToken')) {
      scrub(getSecretKey.githubToken(), state.githubToken, null, val =>
        SettingsOps.set('githubToken', val)
      );
    }

    if (touchedTopKeys.has('agent')) {
      scrub(getSecretKey.agentApiKey(), state.agent?.apiKey, '', val =>
        SettingsOps.set(['agent', 'apiKey'], val ?? '')
      );
    }

    return { ops, secretWrites };
  }

  /**
   * Pure planner for bi-directional credential migration when `useLegacyPlaintextCredentials`
   * toggles. Returns declarative `ops` and `secretWrites` without mutating `secretStorage`.
   */
  static planCredentialModeMigration(state: FullCalendarSettings): {
    ops: SettingsOperation[];
    secretWrites: SecretWriteIntent[];
  } {
    const ops: SettingsOperation[] = [];
    const secretWrites: SecretWriteIntent[] = [];
    if (!this.isSecretStorageSupported() || typeof app === 'undefined' || !app.secretStorage) {
      return { ops, secretWrites };
    }
    const secretStorage = app.secretStorage;
    const toSecure = !state.useLegacyPlaintextCredentials;

    const planSlot = (
      secretKey: string,
      currentVal: string | null | undefined,
      cleared: string | null,
      buildOp: (nextVal: string | null) => SettingsOperation
    ): void => {
      if (toSecure) {
        if (currentVal) {
          secretWrites.push({ key: secretKey, value: currentVal });
          ops.push(buildOp(cleared));
        }
      } else {
        const stored = secretStorage.getSecret(secretKey);
        if (stored && stored !== '') {
          ops.push(buildOp(stored));
          secretWrites.push({ key: secretKey, value: '' });
        }
      }
    };

    for (const acc of state.googleAccounts || []) {
      if (!acc.id) continue;
      planSlot(getSecretKey.googleRefreshToken(acc.id), acc.refreshToken, null, val =>
        SettingsOps.patchById('googleAccounts', acc.id, { refreshToken: val })
      );
      planSlot(getSecretKey.googleAccessToken(acc.id), acc.accessToken, null, val =>
        SettingsOps.patchById('googleAccounts', acc.id, { accessToken: val })
      );
    }

    for (const acc of state.microsoftAccounts || []) {
      if (!acc.id) continue;
      planSlot(getSecretKey.microsoftRefreshToken(acc.id), acc.refreshToken, null, val =>
        SettingsOps.patchById('microsoftAccounts', acc.id, { refreshToken: val })
      );
      planSlot(getSecretKey.microsoftAccessToken(acc.id), acc.accessToken, null, val =>
        SettingsOps.patchById('microsoftAccounts', acc.id, { accessToken: val })
      );
    }

    planSlot(getSecretKey.googleClientSecret(), state.googleClientSecret, '', val =>
      SettingsOps.set('googleClientSecret', val ?? '')
    );

    for (const source of state.calendarSources || []) {
      if (!source.id) continue;
      if (source.type === 'caldav' || source.type === 'caldavtasks') {
        planSlot(getSecretKey.caldavPassword(source.id), source.password, '', val =>
          SettingsOps.patchById('calendarSources', source.id, { password: val ?? '' })
        );
      }
    }

    planSlot(getSecretKey.githubToken(), state.githubToken, null, val =>
      SettingsOps.set('githubToken', val)
    );

    planSlot(getSecretKey.agentApiKey(), state.agent?.apiKey, '', val =>
      SettingsOps.set(['agent', 'apiKey'], val ?? '')
    );

    return { ops, secretWrites };
  }

  private static useLegacy(): boolean {
    try {
      return PluginState.getSettings().useLegacyPlaintextCredentials;
    } catch {
      return false;
    }
  }

  private static getSlot(
    secretKey: string,
    legacy: LegacySlot,
    fallbackLegacyOnEmptySecret = false
  ): string | null {
    const readLegacy = () => {
      try {
        return legacy.read() ?? null;
      } catch {
        return null;
      }
    };
    if (this.useLegacy() || !this.isSecretStorageSupported()) {
      return readLegacy();
    }
    const secret = app.secretStorage?.getSecret(secretKey);
    if (secret && secret !== '') {
      return secret;
    }
    return fallbackLegacyOnEmptySecret ? readLegacy() : null;
  }

  private static setSlot(secretKey: string, value: string | null, legacy: LegacySlot): void {
    const writeLegacy = (val: string | null) => {
      try {
        legacy.write(val);
      } catch {
        /* ignore */
      }
    };
    if (this.useLegacy() || !this.isSecretStorageSupported()) {
      writeLegacy(value);
      return;
    }
    app.secretStorage?.setSecret(secretKey, value ?? '');
    writeLegacy(legacy.cleared);
  }

  static getGoogleRefreshToken(accountId: string): string | null {
    return this.getSlot(getSecretKey.googleRefreshToken(accountId), {
      read: () => findGoogleAccount(accountId)?.refreshToken ?? null,
      write: v => {
        if (findGoogleAccount(accountId)) {
          PluginState.stageSettingsOp(
            SettingsOps.patchById('googleAccounts', accountId, { refreshToken: v })
          );
        }
      },
      cleared: null
    });
  }

  static setGoogleRefreshToken(accountId: string, token: string | null): void {
    this.setSlot(getSecretKey.googleRefreshToken(accountId), token, {
      read: () => findGoogleAccount(accountId)?.refreshToken ?? null,
      write: v => {
        if (findGoogleAccount(accountId)) {
          PluginState.stageSettingsOp(
            SettingsOps.patchById('googleAccounts', accountId, { refreshToken: v })
          );
        }
      },
      cleared: null
    });
  }

  static hasGoogleRefreshToken(accountId: string): boolean {
    return !!this.getGoogleRefreshToken(accountId);
  }

  static getGoogleAccessToken(accountId: string): string | null {
    return this.getSlot(getSecretKey.googleAccessToken(accountId), {
      read: () => findGoogleAccount(accountId)?.accessToken ?? null,
      write: v => {
        if (findGoogleAccount(accountId)) {
          PluginState.stageSettingsOp(
            SettingsOps.patchById('googleAccounts', accountId, { accessToken: v })
          );
        }
      },
      cleared: null
    });
  }

  static setGoogleAccessToken(accountId: string, token: string | null): void {
    this.setSlot(getSecretKey.googleAccessToken(accountId), token, {
      read: () => findGoogleAccount(accountId)?.accessToken ?? null,
      write: v => {
        if (findGoogleAccount(accountId)) {
          PluginState.stageSettingsOp(
            SettingsOps.patchById('googleAccounts', accountId, { accessToken: v })
          );
        }
      },
      cleared: null
    });
  }

  static clearGoogleAccountCredentials(accountId: string): void {
    if (this.isSecretStorageSupported()) {
      app.secretStorage?.setSecret(getSecretKey.googleRefreshToken(accountId), '');
      app.secretStorage?.setSecret(getSecretKey.googleAccessToken(accountId), '');
    }
  }

  static getGoogleClientSecret(): string {
    return (
      this.getSlot(getSecretKey.googleClientSecret(), {
        read: () => PluginState.getSettings().googleClientSecret || '',
        write: v => {
          PluginState.stageSettingsOp(SettingsOps.set('googleClientSecret', v ?? ''));
        },
        cleared: ''
      }) || ''
    );
  }

  static setGoogleClientSecret(secret: string): void {
    this.setSlot(getSecretKey.googleClientSecret(), secret, {
      read: () => PluginState.getSettings().googleClientSecret || '',
      write: v => {
        PluginState.stageSettingsOp(SettingsOps.set('googleClientSecret', v ?? ''));
      },
      cleared: ''
    });
  }

  static getMicrosoftRefreshToken(accountId: string): string | null {
    return this.getSlot(getSecretKey.microsoftRefreshToken(accountId), {
      read: () => findMicrosoftAccount(accountId)?.refreshToken ?? null,
      write: v => {
        if (findMicrosoftAccount(accountId)) {
          PluginState.stageSettingsOp(
            SettingsOps.patchById('microsoftAccounts', accountId, { refreshToken: v })
          );
        }
      },
      cleared: null
    });
  }

  static setMicrosoftRefreshToken(accountId: string, token: string | null): void {
    this.setSlot(getSecretKey.microsoftRefreshToken(accountId), token, {
      read: () => findMicrosoftAccount(accountId)?.refreshToken ?? null,
      write: v => {
        if (findMicrosoftAccount(accountId)) {
          PluginState.stageSettingsOp(
            SettingsOps.patchById('microsoftAccounts', accountId, { refreshToken: v })
          );
        }
      },
      cleared: null
    });
  }

  static hasMicrosoftRefreshToken(accountId: string): boolean {
    return !!this.getMicrosoftRefreshToken(accountId);
  }

  static getMicrosoftAccessToken(accountId: string): string | null {
    return this.getSlot(getSecretKey.microsoftAccessToken(accountId), {
      read: () => findMicrosoftAccount(accountId)?.accessToken ?? null,
      write: v => {
        if (findMicrosoftAccount(accountId)) {
          PluginState.stageSettingsOp(
            SettingsOps.patchById('microsoftAccounts', accountId, { accessToken: v })
          );
        }
      },
      cleared: null
    });
  }

  static setMicrosoftAccessToken(accountId: string, token: string | null): void {
    this.setSlot(getSecretKey.microsoftAccessToken(accountId), token, {
      read: () => findMicrosoftAccount(accountId)?.accessToken ?? null,
      write: v => {
        if (findMicrosoftAccount(accountId)) {
          PluginState.stageSettingsOp(
            SettingsOps.patchById('microsoftAccounts', accountId, { accessToken: v })
          );
        }
      },
      cleared: null
    });
  }

  static clearMicrosoftAccountCredentials(accountId: string): void {
    if (this.isSecretStorageSupported()) {
      app.secretStorage?.setSecret(getSecretKey.microsoftRefreshToken(accountId), '');
      app.secretStorage?.setSecret(getSecretKey.microsoftAccessToken(accountId), '');
    }
  }

  static getCalDAVPassword(sourceId: string): string | null {
    return this.getSlot(getSecretKey.caldavPassword(sourceId), {
      read: () => findCalDAVSource(sourceId)?.password ?? null,
      write: v => {
        if (findCalDAVSource(sourceId)) {
          PluginState.stageSettingsOp(
            SettingsOps.patchById('calendarSources', sourceId, { password: v ?? '' })
          );
        }
      },
      cleared: ''
    });
  }

  static setCalDAVPassword(sourceId: string, password: string | null): void {
    this.setSlot(getSecretKey.caldavPassword(sourceId), password, {
      read: () => findCalDAVSource(sourceId)?.password ?? null,
      write: v => {
        if (findCalDAVSource(sourceId)) {
          PluginState.stageSettingsOp(
            SettingsOps.patchById('calendarSources', sourceId, { password: v ?? '' })
          );
        }
      },
      cleared: ''
    });
  }

  static clearCalDAVPassword(sourceId: string): void {
    if (this.isSecretStorageSupported()) {
      app.secretStorage?.setSecret(getSecretKey.caldavPassword(sourceId), '');
    }
  }

  static getGitHubToken(): string | null {
    return this.getSlot(getSecretKey.githubToken(), {
      read: () => PluginState.getSettings().githubToken ?? null,
      write: v => {
        PluginState.stageSettingsOp(SettingsOps.set('githubToken', v));
      },
      cleared: null
    });
  }

  static setGitHubToken(token: string | null): void {
    this.setSlot(getSecretKey.githubToken(), token, {
      read: () => PluginState.getSettings().githubToken ?? null,
      write: v => {
        PluginState.stageSettingsOp(SettingsOps.set('githubToken', v));
      },
      cleared: null
    });
  }

  static hasGitHubToken(): boolean {
    return !!this.getGitHubToken();
  }

  static getAgentApiKey(): string | null {
    return (
      this.getSlot(
        getSecretKey.agentApiKey(),
        {
          read: () => PluginState.getSettings().agent?.apiKey ?? null,
          write: v => {
            PluginState.stageSettingsOp(SettingsOps.set(['agent', 'apiKey'], v ?? ''));
          },
          cleared: ''
        },
        true
      ) || null
    );
  }

  static setAgentApiKey(apiKey: string | null): void {
    this.setSlot(getSecretKey.agentApiKey(), apiKey, {
      read: () => PluginState.getSettings().agent?.apiKey ?? null,
      write: v => {
        PluginState.stageSettingsOp(SettingsOps.set(['agent', 'apiKey'], v ?? ''));
      },
      cleared: ''
    });
  }

  static hasAgentApiKey(): boolean {
    return !!this.getAgentApiKey();
  }
}
