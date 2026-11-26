/**
 * @file types.ts
 * @brief Core types for the Calendar Agent Visual Ghost Cards feature.
 *
 * @license See LICENSE.md
 */

import type { EventInput } from '@fullcalendar/core';

export const GHOST_EVENT_SOURCE_ID = 'ofc-agent-ghosts';

export type GhostKind =
  'create' | 'batch-item' | 'update-dest' | 'update-origin' | 'update-inplace' | 'delete';

export interface GhostEventMeta {
  proposalId: string;
  batchItemId?: string;
  kind: GhostKind;
  targetEventId?: string;
  calendarName?: string;
  badgeText: string;
  selected?: boolean;
  selectedCount?: number;
}

export interface InPlaceDecoration {
  proposalId: string;
  relatedProposalIds?: string[];
  eventId: string;
  kind: 'delete' | 'update-origin' | 'update-inplace';
  badgeText: string;
  detailText?: string;
}

export interface GhostNavigableTarget {
  proposalId: string;
  batchItemId?: string;
  targetEventId?: string;
  startDateIso: string | null;
  startTime?: string;
  title: string;
  kind: GhostKind;
  isRecurring?: boolean;
  isInVisibleRange: boolean;
}

export interface GhostProjection {
  ghostEvents: EventInput[];
  inPlaceDecorations: Map<string, InPlaceDecoration>;
  navigableTargets: GhostNavigableTarget[];
  pendingCount: number;
  inViewCount: number;
  offScreenCount: number;
}
