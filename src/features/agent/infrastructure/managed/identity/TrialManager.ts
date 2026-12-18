/**
 * @file TrialManager.ts
 * @brief Anonymous free-trial registration, cross-device vault guard, and safe existing-trial reconnect.
 *
 * @license See LICENSE.md
 */

import { isNormalizedAgentError, NormalizedAgentError } from '../../../domain/AgentError';
import type {
  AccountUsageSnapshot,
  GatewayErrorBody,
  IManagedAccountService,
  ManagedSessionMetadata,
  TrialRegisterActiveResponse,
  TrialRegistrationOutcome,
  TrialVerifyStatusResponse,
  VaultTrialClaim
} from '../protocol/managedTypes';
import type { DeviceKeyManager } from './DeviceKeyManager';
import type { ManagedSessionStore } from './ManagedSessionStore';
import type { IRequestSigner } from '../client/RequestSigner';
import {
  type FetchLike,
  mapGatewayError,
  signedFetch,
  signedJsonRequest
} from '../client/managedHttp';

export type TrialReconnectResult =
  | { kind: 'reconnected'; accessToken: string }
  | { kind: 'transient'; error: NormalizedAgentError }
  | { kind: 'terminal'; error?: NormalizedAgentError };

export interface TrialManagerDeps {
  getBaseUrl: () => string;
  keyManager: DeviceKeyManager;
  signer: IRequestSigner;
  sessionStore: ManagedSessionStore;
  refreshSessionFn?: () => Promise<void>;
  getVaultTrialClaim?: () => VaultTrialClaim | null;
  fetchFn?: FetchLike;
}

const CROSS_DEVICE_TRIAL_BLOCKED_MESSAGE =
  'A free trial has already been activated for this vault on another device. Free trials are limited to 1 device — activate a Pro/Power license (3–5 devices) or switch to Bring Your Own Key (BYOK) on this device.';

export class TrialManager implements IManagedAccountService {
  private readonly deps: TrialManagerDeps;
  private refreshHandler: (() => Promise<void>) | undefined;

  constructor(deps: TrialManagerDeps) {
    this.deps = deps;
    this.refreshHandler = deps.refreshSessionFn;
  }

  public bindRefreshSessionHandler(fn: () => Promise<void>): void {
    this.refreshHandler = fn;
  }

  public isTrialClaimedOnAnotherDevice(): boolean {
    if (this.deps.sessionStore.hasActiveSession()) {
      return false;
    }
    const claim = this.deps.getVaultTrialClaim?.();
    if (!claim) {
      return false;
    }
    const localKeyId = this.deps.keyManager.getStoredKeyIdSync();
    // Fail closed: if this device has no matching stored keypair (including if claim.keyId is missing),
    // treat the vault's trial as owned by another device.
    return !localKeyId || !claim.keyId || localKeyId !== claim.keyId;
  }

  public canReconnectTrialOnThisDevice(): boolean {
    if (this.deps.sessionStore.hasActiveSession()) {
      return false;
    }
    const claim = this.deps.getVaultTrialClaim?.();
    if (!claim?.keyId) {
      return false;
    }
    const localKeyId = this.deps.keyManager.getStoredKeyIdSync();
    return Boolean(localKeyId && localKeyId === claim.keyId);
  }

  private persistActiveTrial(
    res: TrialRegisterActiveResponse
  ): Promise<{ session: ManagedSessionMetadata; usage: AccountUsageSnapshot }> {
    return this.deps.sessionStore.persistSession({
      principalId: res.principal_id,
      activationId: res.activation_id,
      keyId: res.key_id,
      planTier: res.plan_tier,
      accessToken: res.access_token,
      refreshToken: res.refresh_token,
      wireUsage: res.usage
    });
  }

  /**
   * Silently reconnects an existing trial device (e.g. after 30-day refresh token expiry)
   * using ONLY its already-stored ECDSA keypair matching the vault's sticky `trialKeyId`.
   * Sends `reconnect_only: true` and strictly requires HTTP 200 matching `claim.principalId`
   * so silent recovery can never mint a brand-new trial or burn subnet quota.
   */
  public async reconnectExistingTrial(): Promise<TrialReconnectResult> {
    const claim = this.deps.getVaultTrialClaim?.();
    if (!claim?.keyId) {
      return { kind: 'terminal' };
    }
    const keyMaterial = await this.deps.keyManager.getExistingKeyMaterial();
    if (!keyMaterial || keyMaterial.keyId !== claim.keyId) {
      return { kind: 'terminal' };
    }

    try {
      const response = await signedFetch({
        baseUrl: this.deps.getBaseUrl(),
        path: '/v1/trials/register',
        method: 'POST',
        signer: this.deps.signer,
        body: {
          public_key_spki: keyMaterial.publicKeySpkiB64Url,
          reconnect_only: true
        },
        fetchFn: this.deps.fetchFn
      });

      const text = await response.text().catch(() => '');

      if (response.status >= 500 || response.status === 429) {
        return {
          kind: 'transient',
          error: mapGatewayError(response.status, text, response.headers?.get?.('retry-after'))
        };
      }

      // Server returns 200 strictly when reconnecting an existing keyId -> existing trial principal.
      if (response.status !== 200) {
        const error = response.ok
          ? undefined
          : mapGatewayError(response.status, text, response.headers?.get?.('retry-after'));
        return { kind: 'terminal', error };
      }

      const active = JSON.parse(text) as TrialRegisterActiveResponse;
      if (
        active.status !== 'active' ||
        active.principal_id !== claim.principalId ||
        !active.access_token ||
        !active.refresh_token
      ) {
        return { kind: 'terminal' };
      }

      await this.persistActiveTrial(active);
      return { kind: 'reconnected', accessToken: active.access_token };
    } catch (err) {
      if (isNormalizedAgentError(err)) {
        if (
          err.code === 'provider_timeout' ||
          err.code === 'provider_unavailable' ||
          err.code === 'rate_limited'
        ) {
          return { kind: 'transient', error: err };
        }
        return { kind: 'terminal', error: err };
      }
      return {
        kind: 'transient',
        error: new NormalizedAgentError({
          code: 'provider_unavailable',
          message: err instanceof Error ? err.message : 'Unable to reach Managed LLM gateway.',
          cause: err
        })
      };
    }
  }

  public async startAnonymousTrial(): Promise<TrialRegistrationOutcome> {
    const claim = this.deps.getVaultTrialClaim?.();
    if (claim) {
      const existingKeyId = await this.deps.keyManager.getExistingKeyId();
      if (!existingKeyId || !claim.keyId || existingKeyId !== claim.keyId) {
        throw new NormalizedAgentError({
          code: 'trial_registration_blocked',
          status: 403,
          message: CROSS_DEVICE_TRIAL_BLOCKED_MESSAGE
        });
      }
    }

    const keyMaterial = await this.deps.keyManager.ensureKeyPair();
    const response = await signedFetch({
      baseUrl: this.deps.getBaseUrl(),
      path: '/v1/trials/register',
      method: 'POST',
      signer: this.deps.signer,
      body: { public_key_spki: keyMaterial.publicKeySpkiB64Url },
      fetchFn: this.deps.fetchFn
    });

    const text = await response.text().catch(() => '');
    if (response.status === 403) {
      let parsed: GatewayErrorBody | undefined;
      try {
        parsed = JSON.parse(text) as GatewayErrorBody;
      } catch {
        // Not valid JSON
      }
      if (
        parsed?.error?.code === 'verification_required' &&
        parsed.error.transaction_id &&
        parsed.error.verification_url
      ) {
        const validatedUrl = this.validateVerificationUrl(parsed.error.verification_url);
        return {
          status: 'verification_required',
          transactionId: parsed.error.transaction_id,
          verificationUrl: validatedUrl
        };
      }
    }

    if (!response.ok) {
      throw mapGatewayError(response.status, text, response.headers?.get?.('retry-after'));
    }

    const active = JSON.parse(text) as TrialRegisterActiveResponse;
    const persisted = await this.persistActiveTrial(active);
    return { status: 'active', ...persisted };
  }

  public async pollVerification(
    transactionId: string,
    signal?: AbortSignal,
    intervalMs = 3000,
    timeoutMs = 300_000
  ): Promise<{ session: ManagedSessionMetadata; usage: AccountUsageSnapshot }> {
    const keyMaterial = await this.deps.keyManager.ensureKeyPair();
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      if (signal?.aborted) {
        throw new NormalizedAgentError({
          code: 'cancelled',
          message: 'Verification was cancelled.'
        });
      }

      const res = await signedJsonRequest<TrialVerifyStatusResponse>({
        baseUrl: this.deps.getBaseUrl(),
        path: '/v1/trials/verify-status',
        method: 'POST',
        signer: this.deps.signer,
        body: {
          transaction_id: transactionId,
          public_key_spki: keyMaterial.publicKeySpkiB64Url
        },
        signal,
        fetchFn: this.deps.fetchFn
      });

      if (res.status === 'active') {
        return this.persistActiveTrial(res);
      }
      if (res.status === 'expired') {
        throw new NormalizedAgentError({
          code: 'verification_required',
          message: 'Verification window expired. Please try starting the trial again.'
        });
      }

      await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        }, intervalMs);

        const onAbort = () => {
          window.clearTimeout(timer);
          reject(
            new NormalizedAgentError({
              code: 'cancelled',
              message: 'Verification was cancelled.'
            })
          );
        };
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    }

    throw new NormalizedAgentError({
      code: 'provider_timeout',
      message: 'Verification timed out before completion.'
    });
  }

  public async refreshSession(): Promise<void> {
    if (!this.refreshHandler) {
      throw new NormalizedAgentError({
        code: 'authentication_required',
        status: 401,
        message: 'Managed session refresh handler is not configured.'
      });
    }
    await this.refreshHandler();
  }

  private validateVerificationUrl(rawUrl: string): string {
    let parsed: URL;
    let base: URL;
    try {
      parsed = new URL(rawUrl);
      base = new URL(this.deps.getBaseUrl());
    } catch {
      throw new NormalizedAgentError({
        code: 'invalid_request',
        message: 'Gateway returned an invalid verification URL.'
      });
    }

    const isAllowedProtocol =
      parsed.protocol === 'https:' ||
      (parsed.protocol === 'http:' &&
        (base.hostname === 'localhost' || base.hostname === '127.0.0.1'));

    if (!isAllowedProtocol || parsed.origin !== base.origin || parsed.pathname !== '/verify') {
      throw new NormalizedAgentError({
        code: 'invalid_request',
        message: 'Gateway returned an untrusted verification URL.'
      });
    }
    return parsed.toString();
  }
}
