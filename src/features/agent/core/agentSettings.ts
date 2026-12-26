/**
 * @file agentSettings.ts
 * @brief Single source of truth for agent settings initialization, BYOK options, and managed session persistence.
 *
 * @license See LICENSE.md
 */

import { PluginState } from '../../../core/PluginState';
import { SettingsOps, type SettingsOperation } from '../../../core/settings';
import { t } from '../../i18n/i18n';
import {
  DEFAULT_AGENT_SPEC_URL,
  REMOTE_AGENT_ASSET_BASE_URL,
  type AgentSettings,
  type ManagedAgentSettings
} from '../../../types/settings';
import { CredentialStore } from '../../credentials/CredentialStore';
import type { VaultTrialClaim } from '../infrastructure/managed/protocol/managedTypes';
import type { AgentClientOptions } from './AgentClient';

export { DEFAULT_AGENT_SPEC_URL, REMOTE_AGENT_ASSET_BASE_URL };
export type { VaultTrialClaim };

export type ManagedSessionPersistencePayload = Pick<
  ManagedAgentSettings,
  'principalId' | 'activationId' | 'keyId' | 'licenseKeyMasked' | 'planTier' | 'currentPeriodEnd'
>;

export const AGENT_DOCS_LINKS = [
  {
    get text() {
      return t('agent.settings.docs.agentGuide');
    },
    path: 'user/features/agent/'
  },
  {
    get text() {
      return t('agent.settings.docs.architectureSpec');
    },
    path: 'architecture/api/agent-spec/'
  },
  {
    get text() {
      return t('global.docs.troubleshooting');
    },
    path: 'user/guides/troubleshooting/'
  }
];

export function ensureAgentSettings(): AgentSettings {
  const s = PluginState.getSettings();
  return (
    s.agent ?? {
      enabled: true,
      mode: 'managed',
      endpointUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      specUrl: DEFAULT_AGENT_SPEC_URL,
      maxRetries: 3,
      timeoutMs: 60000
    }
  );
}

export function ensureManagedAgentSettings(): ManagedAgentSettings {
  const ag = ensureAgentSettings();
  return ag.managed ?? {};
}

export function buildByokClientOptions(
  overrides?: Partial<AgentClientOptions>
): AgentClientOptions {
  const settings = PluginState.getSettings().agent;
  const apiKey = CredentialStore.getAgentApiKey() || settings?.apiKey || '';

  return {
    endpointUrl: settings?.endpointUrl || 'https://api.openai.com/v1',
    apiKey,
    model: settings?.model || 'gpt-4o-mini',
    temperature: settings?.temperature,
    maxRetries: settings?.maxRetries ?? 3,
    timeoutMs: settings?.timeoutMs ?? 60000,
    ...overrides
  };
}

/**
 * Returns the sticky trial claim recorded for this vault (if any), falling back to
 * legacy v0.13.8 settings that only stored `principalId` + `keyId`.
 */
export function getVaultTrialClaim(managed?: ManagedAgentSettings): VaultTrialClaim | null {
  if (!managed) return null;
  if (managed.trialPrincipalId?.startsWith('trial_')) {
    return {
      principalId: managed.trialPrincipalId,
      keyId: managed.trialKeyId
    };
  }
  if (managed.principalId?.startsWith('trial_')) {
    return {
      principalId: managed.principalId,
      keyId: managed.keyId
    };
  }
  return null;
}

/**
 * Persists non-sensitive managed session metadata while preserving `gatewayUrl`,
 * `onboardingAcknowledged`, and sticky vault trial ownership across activation/deactivation cycles.
 */
export async function persistManagedSession(
  session: ManagedSessionPersistencePayload | null
): Promise<void> {
  const ag = ensureAgentSettings();
  const prev = ag.managed;
  const preserved: ManagedAgentSettings = {};

  if (prev?.gatewayUrl) preserved.gatewayUrl = prev.gatewayUrl;
  if (prev?.onboardingAcknowledged) {
    preserved.onboardingAcknowledged = prev.onboardingAcknowledged;
  }

  const existingTrialClaim = getVaultTrialClaim(prev);
  if (existingTrialClaim) {
    preserved.trialPrincipalId = existingTrialClaim.principalId;
    if (existingTrialClaim.keyId) {
      preserved.trialKeyId = existingTrialClaim.keyId;
    }
  }

  const ops: SettingsOperation[] = [];
  if (!session) {
    for (const key of [
      'principalId',
      'activationId',
      'keyId',
      'licenseKeyMasked',
      'planTier',
      'currentPeriodEnd'
    ] as const) {
      ops.push(SettingsOps.unset(['agent', 'managed', key]));
    }
    if (preserved.trialPrincipalId) {
      ops.push(
        SettingsOps.set(['agent', 'managed', 'trialPrincipalId'], preserved.trialPrincipalId)
      );
    }
    if (preserved.trialKeyId) {
      ops.push(SettingsOps.set(['agent', 'managed', 'trialKeyId'], preserved.trialKeyId));
    }
  } else {
    const isTrialSession =
      session.planTier === 'trial' || session.principalId?.startsWith('trial_');
    const trialPrincipalId =
      preserved.trialPrincipalId ?? (isTrialSession ? session.principalId : undefined);
    const canRecordTrialKeyId =
      !preserved.trialPrincipalId || session.principalId === preserved.trialPrincipalId;
    const trialKeyId =
      preserved.trialKeyId ?? (isTrialSession && canRecordTrialKeyId ? session.keyId : undefined);

    if (trialPrincipalId) {
      ops.push(SettingsOps.set(['agent', 'managed', 'trialPrincipalId'], trialPrincipalId));
    }
    if (trialKeyId) {
      ops.push(SettingsOps.set(['agent', 'managed', 'trialKeyId'], trialKeyId));
    }
    for (const [key, val] of [
      ['principalId', session.principalId],
      ['activationId', session.activationId],
      ['keyId', session.keyId],
      ['licenseKeyMasked', session.licenseKeyMasked],
      ['planTier', session.planTier],
      ['currentPeriodEnd', session.currentPeriodEnd]
    ] as const) {
      ops.push(
        val === undefined
          ? SettingsOps.unset(['agent', 'managed', key])
          : SettingsOps.set(['agent', 'managed', key], val)
      );
    }
  }

  await PluginState.patchSettings(ops, { source: 'background' });
}
