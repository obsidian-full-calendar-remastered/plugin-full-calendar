/**
 * @jest-environment node
 */
import { i18n } from '../../../../i18n/i18n';
import {
  getManagedUpgradeTarget,
  mapWireUsageToSnapshot,
  MANAGED_PLAN_CATALOG,
  normalizeManagedPlanTier,
  type ManagedEntitlementStatus,
  type WireAccountUsage
} from '../protocol/managedTypes';
import { resolveEffectiveManagedTier } from '../identity/ManagedSessionStore';
import {
  formatCredits,
  formatLowCreditThreshold,
  formatPlanPrice,
  getCreditRateValues,
  getManagedPlanAllowance,
  getManagedPlanDetails,
  getManagedPlanEstimate,
  getManagedPlanName,
  getManagedPlanPriceLabel,
  getManagedStatusLabel,
  getPaidPlanValues,
  getTrialClaimedElsewhereValues
} from './managedPlanLabels';

describe('managedPlanLabels', () => {
  const originalLanguage = i18n.language;
  afterEach(() => {
    i18n.language = originalLanguage;
  });

  it('builds plan cards from catalog numbers', () => {
    expect(getManagedPlanName('pro')).toBe('Pro');
    expect(getManagedPlanPriceLabel('power')).toBe('$11 / month');
    expect(getManagedPlanAllowance('trial')).toBe('2,000,000 credits / month');
    expect(getManagedPlanEstimate('pro')).toBe('Est. ~1,000–2,000 typical requests / month');
    expect(getManagedPlanDetails('trial')).toEqual([
      '500,000 daily credit cap · resets every 30 days',
      'Active devices: 1 · auto-compacts at 16K context',
      'No signup or credit card required'
    ]);
    expect(getManagedPlanDetails('power')[0]).toBe('8,000,000 daily credit cap · resets monthly');
  });

  it('labels every entitlement status', () => {
    for (const status of ['active', 'past_due', 'paused', 'canceled', 'revoked'] as const) {
      expect(getManagedStatusLabel(status)).not.toMatch(/^agent\./);
    }
  });

  it('takes credit rates from the rate constants', () => {
    expect(getCreditRateValues()).toEqual({
      uncached: '1',
      cached: '0.1',
      output: '4',
      multiplier: '4'
    });
  });

  it('formats numbers and prices for the active locale', () => {
    i18n.language = 'de';
    expect(formatCredits(MANAGED_PLAN_CATALOG.pro.grantCredits)).toBe('10.000.000');
    expect(formatPlanPrice('pro')).toMatch(/^7\s\$$/);
  });

  it('upgrades one plan at a time and stops at the top', () => {
    expect(getManagedUpgradeTarget('trial')).toBe('pro');
    expect(getManagedUpgradeTarget('pro')).toBe('power');
    expect(getManagedUpgradeTarget('power')).toBeNull();
  });

  it('shows a status this version does not know as reported, never "undefined"', () => {
    const label = getManagedStatusLabel('grace_period' as ManagedEntitlementStatus);

    expect(label).toBe('Status: grace_period');
  });

  it('keeps cents only when a price has them', () => {
    const original = MANAGED_PLAN_CATALOG.pro.monthlyPriceUsd;
    try {
      MANAGED_PLAN_CATALOG.pro.monthlyPriceUsd = 7.5;
      expect(formatPlanPrice('pro')).toBe('$7.50');
    } finally {
      MANAGED_PLAN_CATALOG.pro.monthlyPriceUsd = original;
    }
    expect(formatPlanPrice('pro')).toBe('$7');
  });

  it('takes paid-plan comparisons and the low-balance threshold from the catalog', () => {
    expect(getPaidPlanValues()).toEqual({
      pro: 'Pro',
      proPrice: '$7',
      proCredits: '10M',
      proDevices: '3',
      power: 'Power',
      powerPrice: '$11',
      powerCredits: '24M',
      powerDevices: '5'
    });
    expect(getTrialClaimedElsewhereValues().trialDevices).toBe('1');
    expect(formatLowCreditThreshold()).toBe('15%');
  });
});

describe('plan tiers from outside the plugin', () => {
  const wire = (plan_tier: string): WireAccountUsage =>
    ({
      principal_id: 'p',
      plan_tier,
      status: 'active',
      period_start: '2026-12-01',
      period_end: '2027-01-01',
      total_microcredits: 0,
      remaining_microcredits: 0,
      uncached_input_tokens_used: 0,
      cached_input_tokens_used: 0,
      output_tokens_used: 0,
      price_version: 'v1'
    }) as unknown as WireAccountUsage;

  it('maps an unknown gateway tier to a known plan so no catalog lookup can fail', () => {
    expect(mapWireUsageToSnapshot(wire('team')).planTier).toBe('trial');
    expect(mapWireUsageToSnapshot(wire('power')).planTier).toBe('power');
    expect(normalizeManagedPlanTier(undefined)).toBe('trial');
  });

  it('ignores an unknown tier stored in synced settings', () => {
    expect(
      resolveEffectiveManagedTier({
        hasActiveSession: true,
        localKind: null,
        syncedTier: 'team' as never
      })
    ).toBeUndefined();
  });
});
