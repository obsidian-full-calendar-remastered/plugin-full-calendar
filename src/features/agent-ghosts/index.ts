/**
 * @file index.ts
 * @brief Public barrel for the Calendar Agent Visual Ghost Cards feature.
 *
 * @license See LICENSE.md
 */

import './styles/agent-ghosts.css';

export { AgentGhostOverlayController } from './AgentGhostOverlayController';
export type { AgentGhostOverlayControllerOptions } from './AgentGhostOverlayController';
export { projectProposalsToGhosts } from './GhostProposalProjector';
export { GhostReviewHudBar } from './GhostReviewHudBar';
export { GHOST_EVENT_SOURCE_ID } from './types';
export type {
  GhostEventMeta,
  GhostKind,
  GhostNavigableTarget,
  GhostProjection,
  InPlaceDecoration
} from './types';
