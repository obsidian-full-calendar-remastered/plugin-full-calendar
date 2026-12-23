/**
 * @file managedPlanLabels.ts
 * @brief Localized display text for Managed AI plans, account states and credit amounts.
 *
 * @description
 * Every user-facing plan string is built here from {@link MANAGED_PLAN_CATALOG} numbers, the
 * credit-rate constants in `Usage.ts`, and i18n keys. Prices, limits and rates therefore exist
 * once, as numbers, and never as English copy in UI code.
 *
 * @license See LICENSE.md
 */

import { i18n, t } from '../../../../i18n/i18n';
import {
  CREDITS_PER_CACHED_INPUT_TOKEN,
  CREDITS_PER_OUTPUT_TOKEN,
  CREDITS_PER_UNCACHED_INPUT_TOKEN
} from '../../../domain/Usage';
import {
  MANAGED_LOW_CREDIT_RATIO,
  MANAGED_PLAN_CATALOG,
  type ManagedEntitlementStatus,
  type ManagedPlanTier
} from '../protocol/managedTypes';

// Keys are written out in full so the i18n checker can see that they are used.
const PLAN_NAME_KEYS: Record<ManagedPlanTier, string> = {
  trial: 'agent.managed.plans.trial.name',
  pro: 'agent.managed.plans.pro.name',
  power: 'agent.managed.plans.power.name'
};

const PLAN_PERK_KEYS: Record<ManagedPlanTier, string> = {
  trial: 'agent.managed.plans.trial.perk',
  pro: 'agent.managed.plans.pro.perk',
  power: 'agent.managed.plans.power.perk'
};

const STATUS_KEYS: Record<ManagedEntitlementStatus, string> = {
  active: 'agent.managed.status.active',
  past_due: 'agent.managed.status.pastDue',
  paused: 'agent.managed.status.paused',
  canceled: 'agent.managed.status.canceled',
  revoked: 'agent.managed.status.revoked'
};

function numberFormat(options?: Intl.NumberFormatOptions): Intl.NumberFormat {
  try {
    return new Intl.NumberFormat(i18n.language || 'en', options);
  } catch {
    return new Intl.NumberFormat('en', options);
  }
}

/** A credit or token count in the user's locale, e.g. `2,000,000` or `2.000.000`. */
export function formatCredits(value: number): string {
  return numberFormat().format(value);
}

/** A short count in the user's locale, e.g. `16K` or `24M`. */
export function formatCompactNumber(value: number): string {
  return numberFormat({ notation: 'compact', maximumFractionDigits: 1 }).format(value);
}

/** A plan price in the user's locale, e.g. `$7` or `7 $`; cents only when the price has them. */
export function formatPlanPrice(tier: ManagedPlanTier): string {
  const price = MANAGED_PLAN_CATALOG[tier].monthlyPriceUsd;
  const fractionDigits = Number.isInteger(price) ? 0 : 2;
  return numberFormat({
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits
  }).format(price);
}

export function getManagedPlanName(tier: ManagedPlanTier): string {
  return t(PLAN_NAME_KEYS[tier]);
}

/** The localized status; a status this version does not know is shown as reported. */
export function getManagedStatusLabel(status: ManagedEntitlementStatus): string {
  return Object.prototype.hasOwnProperty.call(STATUS_KEYS, status)
    ? t(STATUS_KEYS[status])
    : t('agent.managed.status.unknown', { status: String(status) });
}

export function getManagedPlanPriceLabel(tier: ManagedPlanTier): string {
  return t('agent.managed.plans.price', { price: formatPlanPrice(tier) });
}

export function getManagedPlanAllowance(tier: ManagedPlanTier): string {
  return t('agent.managed.plans.allowance', {
    credits: formatCredits(MANAGED_PLAN_CATALOG[tier].grantCredits)
  });
}

export function getManagedPlanEstimate(tier: ManagedPlanTier): string {
  const { min, max } = MANAGED_PLAN_CATALOG[tier].estimatedRequestsPerMonth;
  return t('agent.managed.plans.estimate', { min: formatCredits(min), max: formatCredits(max) });
}

export function getManagedPlanDetails(tier: ManagedPlanTier): string[] {
  const plan = MANAGED_PLAN_CATALOG[tier];
  return [
    t(
      plan.creditReset === 'rolling30'
        ? 'agent.managed.plans.dailyCapRolling'
        : 'agent.managed.plans.dailyCapMonthly',
      { credits: formatCredits(plan.dailyCapCredits) }
    ),
    t('agent.managed.plans.devicesAndCompaction', {
      devices: plan.maxActivations,
      context: formatCompactNumber(plan.compactionContextTokens)
    }),
    t(PLAN_PERK_KEYS[tier])
  ];
}

/** Interpolation values for the credit-rate strings, taken from the rate constants. */
export function getCreditRateValues(): Record<string, string> {
  return {
    uncached: formatCredits(CREDITS_PER_UNCACHED_INPUT_TOKEN),
    cached: formatCredits(CREDITS_PER_CACHED_INPUT_TOKEN),
    output: formatCredits(CREDITS_PER_OUTPUT_TOKEN),
    multiplier: formatCredits(CREDITS_PER_OUTPUT_TOKEN / CREDITS_PER_UNCACHED_INPUT_TOKEN)
  };
}

/** The low-balance threshold as a localized percentage, e.g. `15%`. */
export function formatLowCreditThreshold(): string {
  return numberFormat({ style: 'percent', maximumFractionDigits: 0 }).format(
    MANAGED_LOW_CREDIT_RATIO
  );
}

/** Names, prices and device limits of the paid plans, for copy that compares them. */
export function getPaidPlanValues(): Record<string, string> {
  const { pro, power } = MANAGED_PLAN_CATALOG;
  return {
    pro: getManagedPlanName('pro'),
    proPrice: formatPlanPrice('pro'),
    proCredits: formatCompactNumber(pro.grantCredits),
    proDevices: formatCredits(pro.maxActivations),
    power: getManagedPlanName('power'),
    powerPrice: formatPlanPrice('power'),
    powerCredits: formatCompactNumber(power.grantCredits),
    powerDevices: formatCredits(power.maxActivations)
  };
}

/** Interpolation values for "the free trial is used on another device" messages. */
export function getTrialClaimedElsewhereValues(): Record<string, string> {
  return {
    ...getPaidPlanValues(),
    trialDevices: formatCredits(MANAGED_PLAN_CATALOG.trial.maxActivations)
  };
}
