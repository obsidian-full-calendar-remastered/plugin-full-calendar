/**
 * @file managedTypes.ts
 * @brief Protocol DTOs, build-isolated gateway URLs, and segregated managed service contracts.
 *
 * @license See LICENSE.md
 */

import type { AgentErrorCode } from '../../../domain/AgentError';

declare const __FCR_BUILD_ENV__: 'production' | 'staging' | undefined;

export const MANAGED_PROTOCOL_VERSION = '2026-11-16';
export const PROD_GATEWAY_URL = 'https://gateway.full-calendar-remastered.in';
export const STAGING_GATEWAY_URL = 'https://staging-gateway.full-calendar-remastered.in';
export const PRICING_PAGE_URL = 'https://full-calendar-remastered.in/pricing/';

export function getPricingPlanUrl(plan?: 'pro' | 'power'): string {
  return plan ? `${PRICING_PAGE_URL}?plan=${plan}` : PRICING_PAGE_URL;
}

export function getBuildEnvironment(): 'production' | 'staging' {
  if (typeof __FCR_BUILD_ENV__ !== 'undefined') {
    return __FCR_BUILD_ENV__;
  }
  if (typeof process !== 'undefined' && process.env?.BUILD_ENV === 'production') {
    return 'production';
  }
  return 'staging';
}

/**
 * Production builds always pin the official gateway origin and never honor
 * client-supplied overrides, staging URLs, or local-provider endpoints.
 */
export function resolveGatewayBaseUrl(configuredUrl?: string): string {
  if (getBuildEnvironment() === 'production') {
    return PROD_GATEWAY_URL;
  }
  const trimmed = configuredUrl?.trim().replace(/\/+$/, '');
  return trimmed && trimmed.length > 0 ? trimmed : STAGING_GATEWAY_URL;
}

export type ManagedPlanTier = 'trial' | 'pro' | 'power';
export type ManagedEntitlementStatus = 'active' | 'past_due' | 'paused' | 'canceled' | 'revoked';

/**
 * Below this share of credits left, the balance counts as low: the UI warns and context is
 * compacted early. One value for the settings bar, the sidebar strip and the context budget.
 */
export const MANAGED_LOW_CREDIT_RATIO = 0.15;

/**
 * Plan facts only. Every user-facing plan label (names, prices, allowances, perks) is built from
 * these numbers by `managedPlanLabels.ts` through i18n keys, so nothing here is display copy.
 */
export interface ManagedPlanSpec {
  id: ManagedPlanTier;
  monthlyPriceUsd: number;
  grantCredits: number;
  dailyCapCredits: number;
  /** `rolling30`: the allowance renews every 30 days; `monthly`: on the billing renewal date. */
  creditReset: 'rolling30' | 'monthly';
  compactionContextTokens: number;
  maxActivations: number;
  maxInputTokens: number;
  estimatedRequestsPerMonth: { min: number; max: number };
}

export const MANAGED_PLAN_CATALOG: Record<ManagedPlanTier, ManagedPlanSpec> = {
  trial: {
    id: 'trial',
    monthlyPriceUsd: 0,
    grantCredits: 2_000_000,
    dailyCapCredits: 500_000,
    creditReset: 'rolling30',
    compactionContextTokens: 16_000,
    maxActivations: 1,
    maxInputTokens: 64_000,
    estimatedRequestsPerMonth: { min: 200, max: 400 }
  },
  pro: {
    id: 'pro',
    monthlyPriceUsd: 7,
    grantCredits: 10_000_000,
    dailyCapCredits: 3_500_000,
    creditReset: 'monthly',
    compactionContextTokens: 32_000,
    maxActivations: 3,
    maxInputTokens: 96_000,
    estimatedRequestsPerMonth: { min: 1_000, max: 2_000 }
  },
  power: {
    id: 'power',
    monthlyPriceUsd: 11,
    grantCredits: 24_000_000,
    dailyCapCredits: 8_000_000,
    creditReset: 'monthly',
    compactionContextTokens: 64_000,
    maxActivations: 5,
    maxInputTokens: 160_000,
    estimatedRequestsPerMonth: { min: 2_400, max: 4_800 }
  }
};

/** Plans in upgrade order; the single source for "what is the next plan up". */
export const MANAGED_PLAN_ORDER: readonly ManagedPlanTier[] = ['trial', 'pro', 'power'];

/** Whether a value from the gateway or from synced settings is a plan this version knows. */
export function isManagedPlanTier(value: unknown): value is ManagedPlanTier {
  return typeof value === 'string' && (MANAGED_PLAN_ORDER as readonly string[]).includes(value);
}

/**
 * A known plan for any value, so no UI indexes the catalog with an unknown tier. An unknown tier
 * (a newer gateway, a corrupted `data.json`) is shown as the Free plan, the least it can be.
 */
export function normalizeManagedPlanTier(value: unknown): ManagedPlanTier {
  return isManagedPlanTier(value) ? value : 'trial';
}

/** The next plan up from `tier`, or `null` when it is already the highest plan. */
export function getManagedUpgradeTarget(
  tier: ManagedPlanTier
): Exclude<ManagedPlanTier, 'trial'> | null {
  const next = MANAGED_PLAN_ORDER[MANAGED_PLAN_ORDER.indexOf(tier) + 1];
  return next && next !== 'trial' ? next : null;
}

export interface WireAccountUsage {
  principal_id: string;
  plan_tier: ManagedPlanTier;
  status: ManagedEntitlementStatus;
  period_start: string;
  period_end: string;
  total_credits?: number;
  remaining_credits?: number;
  daily_credits_used?: number;
  daily_credits_limit?: number;
  total_microcredits: number;
  remaining_microcredits: number;
  uncached_input_tokens_used: number;
  cached_input_tokens_used: number;
  output_tokens_used: number;
  price_version: string;
}

export interface AccountUsageSnapshot {
  principalId: string;
  planTier: ManagedPlanTier;
  status: ManagedEntitlementStatus;
  periodStart: string;
  periodEnd: string;
  totalCredits: number;
  remainingCredits: number;
  dailyCreditsUsed?: number;
  dailyCreditsLimit?: number;
  totalMicrocredits: number;
  remainingMicrocredits: number;
  uncachedInputTokensUsed: number;
  cachedInputTokensUsed: number;
  outputTokensUsed: number;
  priceVersion: string;
  syncedAt: number;
}

export function mapWireUsageToSnapshot(wire: WireAccountUsage): AccountUsageSnapshot {
  const totalCredits =
    typeof wire.total_credits === 'number' && Number.isFinite(wire.total_credits)
      ? Math.max(0, Math.floor(wire.total_credits))
      : Math.floor(Math.max(0, wire.total_microcredits) / 10);
  const remainingCredits =
    typeof wire.remaining_credits === 'number' && Number.isFinite(wire.remaining_credits)
      ? Math.max(0, Math.floor(wire.remaining_credits))
      : Math.floor(Math.max(0, wire.remaining_microcredits) / 10);
  return {
    principalId: wire.principal_id,
    planTier: normalizeManagedPlanTier(wire.plan_tier),
    status: wire.status,
    periodStart: wire.period_start,
    periodEnd: wire.period_end,
    totalCredits,
    remainingCredits,
    dailyCreditsUsed:
      typeof wire.daily_credits_used === 'number' ? wire.daily_credits_used : undefined,
    dailyCreditsLimit:
      typeof wire.daily_credits_limit === 'number' ? wire.daily_credits_limit : undefined,
    totalMicrocredits: wire.total_microcredits,
    remainingMicrocredits: wire.remaining_microcredits,
    uncachedInputTokensUsed: wire.uncached_input_tokens_used,
    cachedInputTokensUsed: wire.cached_input_tokens_used,
    outputTokensUsed: wire.output_tokens_used,
    priceVersion: wire.price_version,
    syncedAt: Date.now()
  };
}

export interface GatewayErrorBody {
  error?: {
    code?: AgentErrorCode;
    message?: string;
    request_id?: string;
    retry_after_sec?: number;
    transaction_id?: string;
    verification_url?: string;
  };
}

export interface TrialRegisterActiveResponse {
  status: 'active';
  principal_id: string;
  activation_id: string;
  key_id: string;
  plan_tier: 'trial';
  access_token: string;
  refresh_token: string;
  usage: WireAccountUsage;
}

export interface TrialVerificationRequiredResponse {
  status: 'verification_required';
  transaction_id: string;
  verification_url: string;
  expires_at: string;
}

export type TrialVerifyStatusResponse =
  { status: 'pending' | 'expired' } | TrialRegisterActiveResponse;

export interface AuthChallengeResponse {
  nonce: string;
  expires_at: string;
}

export interface LicenseActivateResponse {
  principal_id: string;
  activation_id: string;
  key_id: string;
  plan_tier: 'pro' | 'power';
  license_key_masked: string;
  access_token: string;
  refresh_token: string;
  usage: WireAccountUsage;
}

export interface TokenRefreshResponse {
  access_token: string;
  refresh_token: string;
  expires_at: string;
}

export interface ManagedSseUsageEvent {
  request_id: string;
  provider_request_id?: string;
  price_version: string;
  uncached_input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  credits_reserved?: number;
  credits_settled?: number;
  credits_remaining?: number;
  microcredits_reserved: number;
  microcredits_settled: number;
  microcredits_remaining: number;
}

export interface ManagedSessionMetadata {
  principalId: string;
  activationId: string;
  keyId: string;
  planTier: ManagedPlanTier;
  licenseKeyMasked?: string;
  currentPeriodEnd: string;
}

export interface IManagedUsageService {
  getUsageSnapshot(): AccountUsageSnapshot | null;
  refreshUsage(): Promise<AccountUsageSnapshot>;
  subscribe(listener: (snapshot: AccountUsageSnapshot | null) => void): () => void;
}

export interface VaultTrialClaim {
  principalId: string;
  keyId?: string;
}

export interface ManagedSessionHint {
  planTier?: ManagedPlanTier;
  principalId?: string;
}

export type LocalSessionKind = 'trial' | 'paid' | null;

export interface IManagedActivationService {
  activateLicense(rawLicenseKey: string, deviceLabel?: string): Promise<ManagedSessionMetadata>;
  deactivateDevice(): Promise<void>;
  hasActiveSession(): boolean;
  getLocalSessionKind(): LocalSessionKind;
}

export type TrialRegistrationOutcome =
  | { status: 'active'; session: ManagedSessionMetadata; usage: AccountUsageSnapshot }
  | { status: 'verification_required'; transactionId: string; verificationUrl: string };

export interface IManagedAccountService {
  startAnonymousTrial(): Promise<TrialRegistrationOutcome>;
  pollVerification(
    transactionId: string,
    signal?: AbortSignal
  ): Promise<{ session: ManagedSessionMetadata; usage: AccountUsageSnapshot }>;
  refreshSession(): Promise<void>;
  isTrialClaimedOnAnotherDevice(): boolean;
  canReconnectTrialOnThisDevice(): boolean;
}
