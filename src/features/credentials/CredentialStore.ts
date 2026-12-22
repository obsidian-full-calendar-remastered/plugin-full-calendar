import { PluginState } from '../../core/PluginState';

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
const sanitizeKeyPart = (id: string) => id.toLowerCase().replace(/[^a-z0-9]/g, '-');

const getSecretKey = {
  googleRefreshToken: (id: string) => `fcr-gcal-ref-${sanitizeKeyPart(id)}`,
  googleAccessToken: (id: string) => `fcr-gcal-acc-${sanitizeKeyPart(id)}`,
  googleClientSecret: () => `fcr-gcal-custom-secret`,
  microsoftRefreshToken: (id: string) => `fcr-ms-ref-${sanitizeKeyPart(id)}`,
  microsoftAccessToken: (id: string) => `fcr-ms-acc-${sanitizeKeyPart(id)}`,
  caldavPassword: (id: string) => `fcr-caldav-pwd-${sanitizeKeyPart(id)}`,
  githubToken: () => `fcr-github-token`,
  agentApiKey: () => `fcr-agent-api-key`
};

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
        const acc = findGoogleAccount(accountId);
        if (acc) acc.refreshToken = v;
      },
      cleared: null
    });
  }

  static setGoogleRefreshToken(accountId: string, token: string | null): void {
    this.setSlot(getSecretKey.googleRefreshToken(accountId), token, {
      read: () => findGoogleAccount(accountId)?.refreshToken ?? null,
      write: v => {
        const acc = findGoogleAccount(accountId);
        if (acc) acc.refreshToken = v;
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
        const acc = findGoogleAccount(accountId);
        if (acc) acc.accessToken = v;
      },
      cleared: null
    });
  }

  static setGoogleAccessToken(accountId: string, token: string | null): void {
    this.setSlot(getSecretKey.googleAccessToken(accountId), token, {
      read: () => findGoogleAccount(accountId)?.accessToken ?? null,
      write: v => {
        const acc = findGoogleAccount(accountId);
        if (acc) acc.accessToken = v;
      },
      cleared: null
    });
  }

  static getGoogleClientSecret(): string {
    return (
      this.getSlot(getSecretKey.googleClientSecret(), {
        read: () => PluginState.getSettings().googleClientSecret || '',
        write: v => {
          PluginState.getSettings().googleClientSecret = v ?? '';
        },
        cleared: ''
      }) || ''
    );
  }

  static setGoogleClientSecret(secret: string): void {
    this.setSlot(getSecretKey.googleClientSecret(), secret, {
      read: () => PluginState.getSettings().googleClientSecret || '',
      write: v => {
        PluginState.getSettings().googleClientSecret = v ?? '';
      },
      cleared: ''
    });
  }

  static getMicrosoftRefreshToken(accountId: string): string | null {
    return this.getSlot(getSecretKey.microsoftRefreshToken(accountId), {
      read: () => findMicrosoftAccount(accountId)?.refreshToken ?? null,
      write: v => {
        const acc = findMicrosoftAccount(accountId);
        if (acc) acc.refreshToken = v;
      },
      cleared: null
    });
  }

  static setMicrosoftRefreshToken(accountId: string, token: string | null): void {
    this.setSlot(getSecretKey.microsoftRefreshToken(accountId), token, {
      read: () => findMicrosoftAccount(accountId)?.refreshToken ?? null,
      write: v => {
        const acc = findMicrosoftAccount(accountId);
        if (acc) acc.refreshToken = v;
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
        const acc = findMicrosoftAccount(accountId);
        if (acc) acc.accessToken = v;
      },
      cleared: null
    });
  }

  static setMicrosoftAccessToken(accountId: string, token: string | null): void {
    this.setSlot(getSecretKey.microsoftAccessToken(accountId), token, {
      read: () => findMicrosoftAccount(accountId)?.accessToken ?? null,
      write: v => {
        const acc = findMicrosoftAccount(accountId);
        if (acc) acc.accessToken = v;
      },
      cleared: null
    });
  }

  static getCalDAVPassword(sourceId: string): string | null {
    return this.getSlot(getSecretKey.caldavPassword(sourceId), {
      read: () => findCalDAVSource(sourceId)?.password ?? null,
      write: v => {
        const s = findCalDAVSource(sourceId);
        if (s) s.password = v ?? '';
      },
      cleared: ''
    });
  }

  static setCalDAVPassword(sourceId: string, password: string | null): void {
    this.setSlot(getSecretKey.caldavPassword(sourceId), password, {
      read: () => findCalDAVSource(sourceId)?.password ?? null,
      write: v => {
        const s = findCalDAVSource(sourceId);
        if (s) s.password = v ?? '';
      },
      cleared: ''
    });
  }

  static getGitHubToken(): string | null {
    return this.getSlot(getSecretKey.githubToken(), {
      read: () => PluginState.getSettings().githubToken ?? null,
      write: v => {
        PluginState.getSettings().githubToken = v;
      },
      cleared: null
    });
  }

  static setGitHubToken(token: string | null): void {
    this.setSlot(getSecretKey.githubToken(), token, {
      read: () => PluginState.getSettings().githubToken ?? null,
      write: v => {
        PluginState.getSettings().githubToken = v;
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
            const agent = PluginState.getSettings().agent;
            if (agent) agent.apiKey = v ?? '';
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
        const agent = PluginState.getSettings().agent;
        if (agent) agent.apiKey = v ?? '';
      },
      cleared: ''
    });
  }

  static hasAgentApiKey(): boolean {
    return !!this.getAgentApiKey();
  }
}
