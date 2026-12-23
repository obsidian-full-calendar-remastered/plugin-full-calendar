import { UsageSnapshotCache } from '../state/UsageSnapshotCache';
import { TokenEstimator } from '../state/TokenEstimator';
import { mapWireUsageToSnapshot } from '../protocol/managedTypes';

describe('UsageSnapshotCache & TokenEstimator', () => {
  it('starts null/stale and only updates from authoritative server responses', () => {
    const cache = new UsageSnapshotCache();
    expect(cache.getSnapshot()).toBeNull();
    expect(cache.isStale()).toBe(true);

    const listener = jest.fn();
    const unsub = cache.subscribe(listener);

    cache.update({
      principalId: 'prin_1',
      planTier: 'pro',
      status: 'active',
      periodStart: '2026-11-01T00:00:00Z',
      periodEnd: '2026-12-01T00:00:00Z',
      totalCredits: 10_000_000,
      remainingCredits: 10_000_000,
      uncachedInputTokensUsed: 0,
      cachedInputTokensUsed: 0,
      outputTokensUsed: 0,
      priceVersion: '2026-11-16-v1',
      syncedAt: Date.now()
    });

    expect(cache.isStale()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);

    cache.applySettlement(
      {
        creditsReserved: 5_000,
        creditsSettled: 1_200,
        creditsRemaining: 9_998_800,
        priceVersion: '2026-11-16-v1',
        requestId: 'req_1'
      },
      { uncachedInput: 800, cachedInput: 0, output: 100 }
    );

    const updated = cache.getSnapshot();
    expect(updated?.remainingCredits).toBe(9_998_800);
    expect(updated?.uncachedInputTokensUsed).toBe(800);
    expect(updated?.outputTokensUsed).toBe(100);

    unsub();
    cache.clear();
    expect(cache.getSnapshot()).toBeNull();
  });

  it('estimates pre-flight input tokens and worst-case WTC cleanly without side effects', () => {
    const estimator = new TokenEstimator();
    const est = estimator.estimateWorstCaseWtc(
      [{ role: 'user', content: 'Schedule deep work tomorrow from 9am to 11am' }],
      [],
      1024
    );

    expect(est.estimatedInputTokens).toBeGreaterThan(10);
    expect(est.worstCaseWtc).toBeGreaterThan(4096);
  });

  it('resets dailyCreditsUsed when settlement occurs on a new UTC day', () => {
    const cache = new UsageSnapshotCache();
    const yesterdayUtc = Date.now() - 24 * 60 * 60 * 1000;
    cache.update({
      principalId: 'p1',
      planTier: 'trial',
      status: 'active',
      periodStart: '2026-12-01T00:00:00Z',
      periodEnd: '2026-12-31T00:00:00Z',
      totalCredits: 2_000_000,
      remainingCredits: 1_500_000,
      dailyCreditsUsed: 450_000,
      dailyCreditsLimit: 500_000,
      uncachedInputTokensUsed: 0,
      cachedInputTokensUsed: 0,
      outputTokensUsed: 0,
      priceVersion: '2026-12-22-v2',
      syncedAt: yesterdayUtc
    });

    cache.applySettlement({
      creditsReserved: 5_000,
      creditsSettled: 1_200,
      creditsRemaining: 1_498_800,
      priceVersion: '2026-12-22-v2',
      requestId: 'req_new_day'
    });

    expect(cache.getSnapshot()?.dailyCreditsUsed).toBe(1_200);
  });

  it('preserves remainingCredits on non-finite settlement value and allows explicit 0', () => {
    const cache = new UsageSnapshotCache();
    cache.update({
      principalId: 'p1',
      planTier: 'pro',
      status: 'active',
      periodStart: '2026-12-01T00:00:00Z',
      periodEnd: '2027-01-01T00:00:00Z',
      totalCredits: 8_000_000,
      remainingCredits: 7_500_000,
      uncachedInputTokensUsed: 0,
      cachedInputTokensUsed: 0,
      outputTokensUsed: 0,
      priceVersion: '2026-12-22-v2',
      syncedAt: Date.now()
    });

    cache.applySettlement({
      creditsReserved: 0,
      creditsSettled: 100,
      creditsRemaining: Number.NaN,
      priceVersion: '2026-12-22-v2',
      requestId: 'req_nan'
    });
    expect(cache.getSnapshot()?.remainingCredits).toBe(7_500_000);

    cache.applySettlement({
      creditsReserved: 0,
      creditsSettled: 100,
      creditsRemaining: 0,
      priceVersion: '2026-12-22-v2',
      requestId: 'req_zero'
    });
    expect(cache.getSnapshot()?.remainingCredits).toBe(0);
  });

  it('sanitizes NaN and negative daily credit fields in mapWireUsageToSnapshot', () => {
    const snap = mapWireUsageToSnapshot({
      principal_id: 'p1',
      plan_tier: 'pro',
      status: 'active',
      period_start: '2026-12-01T00:00:00Z',
      period_end: '2027-01-01T00:00:00Z',
      total_credits: 8_000_000,
      remaining_credits: 7_500_000,
      daily_credits_used: Number.NaN,
      daily_credits_limit: -100,
      uncached_input_tokens_used: 10,
      cached_input_tokens_used: 20,
      output_tokens_used: 30,
      price_version: '2026-12-22-v2'
    });
    expect(snap.dailyCreditsUsed).toBeUndefined();
    expect(snap.dailyCreditsLimit).toBe(0);
  });
});
