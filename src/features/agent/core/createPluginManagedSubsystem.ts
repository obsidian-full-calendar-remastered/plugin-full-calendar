/**
 * @file createPluginManagedSubsystem.ts
 * @brief Single DRY factory wiring the isolated Managed AI subsystem to Obsidian plugin settings.
 *
 * @license See LICENSE.md
 */

import type { App } from 'obsidian';
import { PluginState } from '../../../core/PluginState';
import type { AgentAuditLogger } from './AgentAuditLogger';
import { type ManagedAgentSubsystem, createManagedAgentSubsystem } from '../infrastructure/managed';
import { getVaultTrialClaim, persistManagedSession } from './agentSettings';

export function createPluginManagedSubsystem(
  app: App,
  logger?: AgentAuditLogger
): ManagedAgentSubsystem {
  return createManagedAgentSubsystem({
    app,
    logger,
    getGatewayUrl: () => PluginState.getSettings().agent?.managed?.gatewayUrl,
    getSessionHint: () => PluginState.getSettings().agent?.managed,
    getVaultTrialClaim: () => getVaultTrialClaim(PluginState.getSettings().agent?.managed),
    onSessionUpdated: persistManagedSession
  });
}
