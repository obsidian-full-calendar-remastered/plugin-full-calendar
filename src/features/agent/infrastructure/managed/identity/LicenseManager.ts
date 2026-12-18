/**
 * @file LicenseManager.ts
 * @brief Activate-once Paddle license binding, token rotation, device deactivation, and usage sync.
 *
 * @license See LICENSE.md
 */

import { isNormalizedAgentError, NormalizedAgentError } from '../../../domain/AgentError';
import {
  type AccountUsageSnapshot,
  type AuthChallengeResponse,
  type IManagedActivationService,
  type IManagedUsageService,
  type LicenseActivateResponse,
  type LocalSessionKind,
  type ManagedSessionHint,
  type ManagedSessionMetadata,
  type TokenRefreshResponse,
  type VaultTrialClaim,
  type WireAccountUsage,
  mapWireUsageToSnapshot
} from '../protocol/managedTypes';
import type { DeviceKeyManager } from './DeviceKeyManager';
import { ManagedSessionStore, type PersistSessionInput } from './ManagedSessionStore';
import type { SecretStorageAdapter } from './SecretStorageAdapter';
import type { TrialReconnectResult } from './TrialManager';
import type { IRequestSigner } from '../client/RequestSigner';
import { type FetchLike, signedJsonRequest } from '../client/managedHttp';
import type { UsageSnapshotCache } from '../state/UsageSnapshotCache';

export type { PersistSessionInput };

export interface IAccessTokenProvider {
  getAccessToken(): string | null;
  refreshAccessToken(): Promise<string>;
  withAccessToken<T>(operation: (accessToken: string) => Promise<T>): Promise<T>;
}

export interface LicenseManagerDeps {
  getBaseUrl: () => string;
  keyManager: DeviceKeyManager;
  secretStorage: SecretStorageAdapter;
  signer: IRequestSigner;
  usageCache: UsageSnapshotCache;
  sessionStore?: ManagedSessionStore;
  getSessionHint?: () => ManagedSessionHint | undefined;
  getVaultTrialClaim?: () => VaultTrialClaim | null;
  reconnectTrialFn?: () => Promise<TrialReconnectResult>;
  onSessionUpdated?: (session: ManagedSessionMetadata | null) => Promise<void> | void;
  fetchFn?: FetchLike;
}

export class LicenseManager
  implements IManagedActivationService, IManagedUsageService, IAccessTokenProvider
{
  private readonly deps: LicenseManagerDeps;
  private readonly sessionStore: ManagedSessionStore;
  private refreshPromise: Promise<string> | null = null;

  constructor(deps: LicenseManagerDeps) {
    this.deps = deps;
    this.sessionStore =
      deps.sessionStore ??
      new ManagedSessionStore({
        secretStorage: deps.secretStorage,
        usageCache: deps.usageCache,
        onSessionUpdated: deps.onSessionUpdated
      });
  }

  public hasActiveSession(): boolean {
    return this.sessionStore.hasActiveSession();
  }

  public getLocalSessionKind(): LocalSessionKind {
    return this.sessionStore.getLocalSessionKind();
  }

  public getAccessToken(): string | null {
    return this.sessionStore.getAccessToken();
  }

  public getUsageSnapshot(): AccountUsageSnapshot | null {
    return this.deps.usageCache.getSnapshot();
  }

  public subscribe(listener: (snapshot: AccountUsageSnapshot | null) => void): () => void {
    return this.deps.usageCache.subscribe(listener);
  }

  /**
   * Single DRY persistence path delegated to ManagedSessionStore.
   */
  public persistSession(
    input: PersistSessionInput
  ): Promise<{ session: ManagedSessionMetadata; usage: AccountUsageSnapshot }> {
    return this.sessionStore.persistSession(input);
  }

  /**
   * Executes an authenticated gateway call with automatic single token refresh on 401.
   */
  public async withAccessToken<T>(operation: (accessToken: string) => Promise<T>): Promise<T> {
    let token = this.getAccessToken();
    if (!token) {
      token = await this.refreshAccessToken();
    }

    try {
      return await operation(token);
    } catch (err) {
      if (isNormalizedAgentError(err) && err.code === 'authentication_required') {
        const refreshed = await this.refreshAccessToken();
        return operation(refreshed);
      }
      throw err;
    }
  }

  public async activateLicense(
    rawLicenseKey: string,
    deviceLabel = 'Obsidian Device'
  ): Promise<ManagedSessionMetadata> {
    const trimmedKey = rawLicenseKey.trim();
    if (!trimmedKey) {
      throw new NormalizedAgentError({
        code: 'license_invalid',
        message: 'Please enter a valid license key.'
      });
    }

    const keyMaterial = await this.deps.keyManager.ensureKeyPair();

    const challenge = await signedJsonRequest<AuthChallengeResponse>({
      baseUrl: this.deps.getBaseUrl(),
      path: '/v1/auth/challenge',
      method: 'POST',
      signer: this.deps.signer,
      body: { public_key_spki: keyMaterial.publicKeySpkiB64Url },
      fetchFn: this.deps.fetchFn
    });

    const activated = await signedJsonRequest<LicenseActivateResponse>({
      baseUrl: this.deps.getBaseUrl(),
      path: '/v1/licenses/activate',
      method: 'POST',
      signer: this.deps.signer,
      body: {
        license_key: trimmedKey,
        public_key_spki: keyMaterial.publicKeySpkiB64Url,
        challenge_nonce: challenge.nonce,
        device_label: deviceLabel
      },
      fetchFn: this.deps.fetchFn
    });

    const { session } = await this.persistSession({
      principalId: activated.principal_id,
      activationId: activated.activation_id,
      keyId: activated.key_id,
      planTier: activated.plan_tier,
      licenseKeyMasked: activated.license_key_masked,
      accessToken: activated.access_token,
      refreshToken: activated.refresh_token,
      wireUsage: activated.usage
    });
    return session;
  }

  public async deactivateDevice(): Promise<void> {
    if (this.hasActiveSession()) {
      try {
        await this.withAccessToken(accessToken =>
          signedJsonRequest<{ deactivated: boolean }>({
            baseUrl: this.deps.getBaseUrl(),
            path: '/v1/licenses/deactivate',
            method: 'POST',
            signer: this.deps.signer,
            accessToken,
            body: {},
            fetchFn: this.deps.fetchFn
          })
        );
      } catch {
        // Proceed with local cleanup even if server session was already revoked.
      }
    }

    await this.sessionStore.clearAndNotifySession();
  }

  /**
   * Determines whether this device's local session is eligible for trial reconnect.
   * Trusts device-local JWT `sub` first (immune to cross-device `data.json` clobbering);
   * only falls back to vault trial claim matching this device's stored `keyId` when no
   * JWT subject is readable (e.g. non-JWT tokens or cleared local tokens).
   */
  private isEligibleForTrialReconnect(): boolean {
    const localKind = this.sessionStore.getLocalSessionKind();
    if (localKind === 'paid') {
      return false;
    }
    if (localKind === 'trial') {
      return true;
    }

    // Device-local cryptographic trial ownership takes precedence over cross-device synced data.json
    // (e.g., if Device B activated Pro and synced planTier: 'pro' while Device A has cleared tokens
    // but still holds the vault's original trialKeyId).
    const claim = this.deps.getVaultTrialClaim?.();
    const localKeyId = this.deps.keyManager.getStoredKeyIdSync();
    if (claim?.keyId && localKeyId && claim.keyId === localKeyId) {
      return true;
    }

    const hint = this.deps.getSessionHint?.();
    if (hint?.planTier === 'pro' || hint?.planTier === 'power') {
      return false;
    }

    return hint?.planTier === 'trial' || Boolean(hint?.principalId?.startsWith('trial_'));
  }

  private async attemptTrialReconnectOrThrow(fallbackError: NormalizedAgentError): Promise<string> {
    if (this.isEligibleForTrialReconnect() && this.deps.reconnectTrialFn) {
      const result = await this.deps.reconnectTrialFn();
      if (result.kind === 'reconnected') {
        return result.accessToken;
      }
      if (result.kind === 'transient') {
        // Preserve local credentials across transient server/network failures.
        throw result.error;
      }
      this.sessionStore.clearLocalSession();
      throw result.error ?? fallbackError;
    }

    this.sessionStore.clearLocalSession();
    throw fallbackError;
  }

  public async refreshAccessToken(): Promise<string> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    this.refreshPromise = (async () => {
      const refreshToken = this.sessionStore.getRefreshToken();
      if (!refreshToken) {
        return this.attemptTrialReconnectOrThrow(
          new NormalizedAgentError({
            code: 'authentication_required',
            status: 401,
            message: 'Managed session expired. Please re-activate your license or start a trial.'
          })
        );
      }

      try {
        const rotated = await signedJsonRequest<TokenRefreshResponse>({
          baseUrl: this.deps.getBaseUrl(),
          path: '/v1/auth/refresh',
          method: 'POST',
          signer: this.deps.signer,
          body: { refresh_token: refreshToken },
          fetchFn: this.deps.fetchFn
        });

        this.sessionStore.setTokens(rotated.access_token, rotated.refresh_token);
        return rotated.access_token;
      } catch (err) {
        if (isNormalizedAgentError(err) && err.code === 'authentication_required') {
          return this.attemptTrialReconnectOrThrow(err);
        }
        throw err;
      }
    })();

    try {
      return await this.refreshPromise;
    } finally {
      this.refreshPromise = null;
    }
  }

  public async refreshUsage(): Promise<AccountUsageSnapshot> {
    const wire = await this.withAccessToken(accessToken =>
      signedJsonRequest<WireAccountUsage>({
        baseUrl: this.deps.getBaseUrl(),
        path: '/v1/account/usage',
        method: 'GET',
        signer: this.deps.signer,
        accessToken,
        fetchFn: this.deps.fetchFn
      })
    );

    const snapshot = mapWireUsageToSnapshot(wire);
    this.deps.usageCache.update(snapshot);
    return snapshot;
  }
}
