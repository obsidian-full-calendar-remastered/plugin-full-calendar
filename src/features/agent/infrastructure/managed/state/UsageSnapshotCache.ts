/**
 * @file UsageSnapshotCache.ts
 * @brief Read-only client projection of server-authoritative WTC usage & entitlement state.
 *
 * @description
 * Never acts as an authoritative ledger and never performs permanent optimistic deductions.
 * Values are populated strictly from server usage endpoints and terminal fcr:usage SSE events.
 *
 * @license See LICENSE.md
 */

import type { ManagedUsageMetadata } from '../../../domain/Usage';
import type { AccountUsageSnapshot } from '../protocol/managedTypes';

export class UsageSnapshotCache {
  private snapshot: AccountUsageSnapshot | null = null;
  private readonly listeners = new Set<(snapshot: AccountUsageSnapshot | null) => void>();

  public getSnapshot(): AccountUsageSnapshot | null {
    return this.snapshot ? { ...this.snapshot } : null;
  }

  public isStale(maxAgeMs = 60_000): boolean {
    if (!this.snapshot) return true;
    return Date.now() - this.snapshot.syncedAt > maxAgeMs;
  }

  public update(next: AccountUsageSnapshot): void {
    this.snapshot = { ...next, syncedAt: next.syncedAt || Date.now() };
    this.notify();
  }

  public applySettlement(
    usage: ManagedUsageMetadata,
    tokenDeltas?: { uncachedInput: number; cachedInput: number; output: number }
  ): void {
    if (!this.snapshot) return;
    const nextRemainingCredits =
      typeof usage.creditsRemaining === 'number' && Number.isFinite(usage.creditsRemaining)
        ? Math.max(0, Math.floor(usage.creditsRemaining))
        : Math.floor(Math.max(0, usage.microcreditsRemaining) / 10);
    const settledDeltaCredits =
      typeof usage.creditsSettled === 'number' && Number.isFinite(usage.creditsSettled)
        ? Math.max(0, Math.floor(usage.creditsSettled))
        : Math.floor(Math.max(0, usage.microcreditsSettled) / 10);
    const nowMs = Date.now();
    const sameUtcDay =
      new Date(this.snapshot.syncedAt).toISOString().slice(0, 10) ===
      new Date(nowMs).toISOString().slice(0, 10);
    const baseDailyUsed =
      typeof this.snapshot.dailyCreditsUsed === 'number'
        ? sameUtcDay
          ? this.snapshot.dailyCreditsUsed
          : 0
        : undefined;
    this.snapshot = {
      ...this.snapshot,
      remainingCredits: nextRemainingCredits,
      dailyCreditsUsed:
        typeof baseDailyUsed === 'number' ? baseDailyUsed + settledDeltaCredits : undefined,
      remainingMicrocredits: usage.microcreditsRemaining,
      priceVersion: usage.priceVersion,
      uncachedInputTokensUsed:
        this.snapshot.uncachedInputTokensUsed + (tokenDeltas?.uncachedInput ?? 0),
      cachedInputTokensUsed: this.snapshot.cachedInputTokensUsed + (tokenDeltas?.cachedInput ?? 0),
      outputTokensUsed: this.snapshot.outputTokensUsed + (tokenDeltas?.output ?? 0),
      syncedAt: nowMs
    };
    this.notify();
  }

  public clear(): void {
    this.snapshot = null;
    this.notify();
  }

  public subscribe(listener: (snapshot: AccountUsageSnapshot | null) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    const current = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(current);
    }
  }
}
