/**
 * @file index.ts
 * @brief Minimal controlled public facade for the Managed AI client subsystem.
 *
 * @license See LICENSE.md
 */

import type { App } from 'obsidian';
import type { IAgentClient } from '../../domain/contracts/IAgentClient';
import type { AgentAuditLogger } from '../../core/AgentAuditLogger';
import { RequestSigner } from './client/RequestSigner';
import { ManagedAgentClient } from './client/ManagedAgentClient';
import type { FetchLike } from './client/managedHttp';
import { DeviceKeyManager } from './identity/DeviceKeyManager';
import { LicenseManager } from './identity/LicenseManager';
import { ManagedSessionStore } from './identity/ManagedSessionStore';
import { type ISecretBackingStore, SecretStorageAdapter } from './identity/SecretStorageAdapter';
import { TrialManager } from './identity/TrialManager';
import { UsageSnapshotCache } from './state/UsageSnapshotCache';
import {
  type IManagedAccountService,
  type IManagedActivationService,
  type IManagedUsageService,
  type ManagedSessionHint,
  type ManagedSessionMetadata,
  type VaultTrialClaim,
  resolveGatewayBaseUrl
} from './protocol/managedTypes';

export { resolveGatewayBaseUrl } from './protocol/managedTypes';
export { resolveEffectiveManagedTier } from './identity/ManagedSessionStore';
export type {
  AccountUsageSnapshot,
  IManagedAccountService,
  IManagedActivationService,
  IManagedUsageService,
  LocalSessionKind,
  ManagedSessionHint,
  ManagedSessionMetadata,
  TrialRegistrationOutcome,
  VaultTrialClaim
} from './protocol/managedTypes';
export { renderManagedSettingsSection } from './ui/ManagedSettingsSection';
export { promptManagedOnboarding } from './ui/ManagedOnboardingModal';

export interface ManagedSubsystemOptions {
  app?: App;
  logger?: AgentAuditLogger;
  getGatewayUrl?: () => string | undefined;
  getSessionHint?: () => ManagedSessionHint | undefined;
  getVaultTrialClaim?: () => VaultTrialClaim | null;
  onSessionUpdated?: (session: ManagedSessionMetadata | null) => Promise<void> | void;
  fetchFn?: FetchLike;
  customSecretStore?: ISecretBackingStore;
}

export interface ManagedAgentSubsystem {
  client: IAgentClient;
  accountService: IManagedAccountService;
  activationService: IManagedActivationService;
  usageService: IManagedUsageService;
}

/**
 * Instantiates the complete managed client subsystem.
 * Should only be called lazily when Managed mode is selected.
 */
export function createManagedAgentSubsystem(
  options: ManagedSubsystemOptions
): ManagedAgentSubsystem {
  const getBaseUrl = () => resolveGatewayBaseUrl(options.getGatewayUrl?.());
  const secretStorage = new SecretStorageAdapter(options.app, undefined, options.customSecretStore);
  const keyManager = new DeviceKeyManager(secretStorage);
  const signer = new RequestSigner(keyManager);
  const usageCache = new UsageSnapshotCache();

  const sessionStore = new ManagedSessionStore({
    secretStorage,
    usageCache,
    onSessionUpdated: options.onSessionUpdated
  });

  const trialManager = new TrialManager({
    getBaseUrl,
    keyManager,
    signer,
    sessionStore,
    getVaultTrialClaim: options.getVaultTrialClaim,
    fetchFn: options.fetchFn
  });

  const licenseManager = new LicenseManager({
    getBaseUrl,
    keyManager,
    secretStorage,
    signer,
    usageCache,
    sessionStore,
    getSessionHint: options.getSessionHint,
    getVaultTrialClaim: options.getVaultTrialClaim,
    reconnectTrialFn: () => trialManager.reconnectExistingTrial(),
    onSessionUpdated: options.onSessionUpdated,
    fetchFn: options.fetchFn
  });

  trialManager.bindRefreshSessionHandler(async () => {
    await licenseManager.refreshAccessToken();
  });

  const client = new ManagedAgentClient({
    getBaseUrl,
    signer,
    tokenProvider: licenseManager,
    usageCache,
    logger: options.logger,
    fetchFn: options.fetchFn
  });

  return {
    client,
    accountService: trialManager,
    activationService: licenseManager,
    usageService: licenseManager
  };
}
