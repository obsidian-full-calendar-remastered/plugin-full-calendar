/**
 * @file ManagedSessionStore.ts
 * @brief Device-local managed session token store, JWT subject inspector, and usage snapshot persistence.
 *
 * @description
 * Single responsibility store shared by TrialManager and LicenseManager, breaking any circular
 * dependency between them and deriving device-local trial vs. paid session identity directly
 * from local SecretStorage tokens rather than cross-device synced settings.
 *
 * @license See LICENSE.md
 */

import {
  type AccountUsageSnapshot,
  type LocalSessionKind,
  type ManagedPlanTier,
  type ManagedSessionMetadata,
  type WireAccountUsage,
  isManagedPlanTier,
  mapWireUsageToSnapshot
} from '../protocol/managedTypes';
import type { UsageSnapshotCache } from '../state/UsageSnapshotCache';
import { base64UrlToBytes } from './DeviceKeyManager';
import type { SecretStorageAdapter } from './SecretStorageAdapter';

export interface PersistSessionInput {
  principalId: string;
  activationId: string;
  keyId: string;
  planTier: ManagedPlanTier;
  licenseKeyMasked?: string;
  accessToken: string;
  refreshToken: string;
  wireUsage: WireAccountUsage;
}

export interface ManagedSessionStoreDeps {
  secretStorage: SecretStorageAdapter;
  usageCache: UsageSnapshotCache;
  onSessionUpdated?: (session: ManagedSessionMetadata | null) => Promise<void> | void;
}

function decodeJwtSubject(token: string | null): string | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const bytes = base64UrlToBytes(parts[1]);
    const jsonStr =
      typeof TextDecoder !== 'undefined'
        ? new TextDecoder().decode(bytes)
        : Array.from(bytes, b => String.fromCharCode(b)).join('');
    const parsed = JSON.parse(jsonStr) as { sub?: unknown };
    return typeof parsed.sub === 'string' && parsed.sub.length > 0 ? parsed.sub : null;
  } catch {
    return null;
  }
}

/**
 * Single DRY helper for deriving the effective display/active ManagedPlanTier for this device
 * without letting cross-device synced `data.json` override local session state.
 */
export function resolveEffectiveManagedTier(params: {
  hasActiveSession: boolean;
  localKind: LocalSessionKind;
  snapshotTier?: ManagedPlanTier;
  syncedTier?: ManagedPlanTier;
}): ManagedPlanTier | undefined {
  if (!params.hasActiveSession) {
    return undefined;
  }
  if (params.snapshotTier) {
    return params.snapshotTier;
  }
  if (params.localKind === 'trial') {
    return 'trial';
  }
  if (params.localKind === 'paid') {
    return params.syncedTier === 'power' ? 'power' : 'pro';
  }
  // Synced settings come from disk and may hold a tier this version does not know.
  return isManagedPlanTier(params.syncedTier) ? params.syncedTier : undefined;
}

export class ManagedSessionStore {
  private readonly deps: ManagedSessionStoreDeps;

  constructor(deps: ManagedSessionStoreDeps) {
    this.deps = deps;
  }

  public hasActiveSession(): boolean {
    if (!this.deps.secretStorage.isSupported()) return false;
    return Boolean(
      this.deps.secretStorage.getSecret('access-tok') ||
      this.deps.secretStorage.getSecret('refresh-tok')
    );
  }

  public getAccessToken(): string | null {
    return this.deps.secretStorage.getSecret('access-tok');
  }

  public getRefreshToken(): string | null {
    return this.deps.secretStorage.getSecret('refresh-tok');
  }

  public setTokens(accessToken: string, refreshToken: string): void {
    this.deps.secretStorage.setSecret('access-tok', accessToken);
    this.deps.secretStorage.setSecret('refresh-tok', refreshToken);
  }

  public clearLocalSession(): void {
    this.deps.secretStorage.clearTokens();
    this.deps.usageCache.clear();
  }

  /**
   * Authoritative device-local session kind derived from the in-memory usage snapshot or
   * the `sub` claim embedded in this device's local JWTs (`trial_...` vs `paid_...`).
   * Never trusts cross-device synced `data.json` over local credentials.
   */
  public getLocalSessionKind(): LocalSessionKind {
    const snapshot = this.deps.usageCache.getSnapshot();
    if (snapshot) {
      return snapshot.planTier === 'trial' ? 'trial' : 'paid';
    }
    if (!this.deps.secretStorage.isSupported()) {
      return null;
    }
    const sub =
      decodeJwtSubject(this.deps.secretStorage.getSecret('refresh-tok')) ??
      decodeJwtSubject(this.deps.secretStorage.getSecret('access-tok'));
    if (!sub) return null;
    if (sub.startsWith('trial_')) return 'trial';
    if (sub.startsWith('paid_')) return 'paid';
    return null;
  }

  public async persistSession(
    input: PersistSessionInput
  ): Promise<{ session: ManagedSessionMetadata; usage: AccountUsageSnapshot }> {
    this.setTokens(input.accessToken, input.refreshToken);

    const usage = mapWireUsageToSnapshot(input.wireUsage);
    this.deps.usageCache.update(usage);

    const session: ManagedSessionMetadata = {
      principalId: input.principalId,
      activationId: input.activationId,
      keyId: input.keyId,
      planTier: input.planTier,
      licenseKeyMasked: input.licenseKeyMasked,
      currentPeriodEnd: usage.periodEnd
    };
    await this.deps.onSessionUpdated?.(session);
    return { session, usage };
  }

  public async clearAndNotifySession(): Promise<void> {
    this.clearLocalSession();
    await this.deps.onSessionUpdated?.(null);
  }
}
