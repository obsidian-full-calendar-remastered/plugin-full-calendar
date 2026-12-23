/**
 * @file Usage.ts
 * @brief Pure domain value objects and credit helpers for token usage.
 *
 * @license See LICENSE.md
 */

/**
 * Unified token-to-credit rates (identical across all plans):
 * - 1   credit  = 1 uncached input token
 * - 0.1 credits = 1 cached input token
 * - 4   credits = 1 output token (model output generation costs 4x input tokens)
 */
export const CREDITS_PER_UNCACHED_INPUT_TOKEN = 1;
export const CREDITS_PER_CACHED_INPUT_TOKEN = 0.1;
export const CREDITS_PER_OUTPUT_TOKEN = 4;

// Exact tenth-credit integer scale (10 subunits = 1 credit) so 0.1 credit stays integer-exact.
const SUBUNITS_PER_CREDIT = 10;
const SUBUNITS_PER_UNCACHED_INPUT_TOKEN = Math.round(
  CREDITS_PER_UNCACHED_INPUT_TOKEN * SUBUNITS_PER_CREDIT
);
const SUBUNITS_PER_CACHED_INPUT_TOKEN = Math.round(
  CREDITS_PER_CACHED_INPUT_TOKEN * SUBUNITS_PER_CREDIT
);
const SUBUNITS_PER_OUTPUT_TOKEN = Math.round(CREDITS_PER_OUTPUT_TOKEN * SUBUNITS_PER_CREDIT);

export interface TokenUsage {
  prompt: number;
  cachedPrompt?: number;
  completion: number;
  total: number;
}

/**
 * Read-only settlement metadata returned by the managed gateway after a turn.
 * The server (Principal Durable Object) is the sole balance authority.
 */
export interface ManagedUsageMetadata {
  creditsReserved: number;
  creditsSettled: number;
  creditsRemaining: number;
  priceVersion: string;
  requestId: string;
  providerRequestId?: string;
}

/**
 * Resolves an optional user-facing integer credit amount from a wire value,
 * returning `undefined` when missing or non-finite.
 */
export function resolveOptionalCreditsFromWire(creditsValue?: unknown): number | undefined {
  if (typeof creditsValue === 'number' && Number.isFinite(creditsValue)) {
    return Math.max(0, Math.floor(creditsValue));
  }
  return undefined;
}

/**
 * Resolves a single user-facing integer credit amount from a wire value.
 */
export function resolveCreditsFromWire(creditsValue?: unknown, fallback = 0): number {
  return resolveOptionalCreditsFromWire(creditsValue) ?? fallback;
}

function toSafeTokenCount(value: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

/**
 * Computes display credits (floored integer) from token counts using exact integer tenths.
 */
export function computeWeightedCredits(
  uncachedInputTokens: number,
  cachedInputTokens: number,
  outputTokens: number
): number {
  const safeUncached = toSafeTokenCount(uncachedInputTokens);
  const safeCached = toSafeTokenCount(cachedInputTokens);
  const safeOutput = toSafeTokenCount(outputTokens);
  const tenths =
    safeUncached * SUBUNITS_PER_UNCACHED_INPUT_TOKEN +
    safeCached * SUBUNITS_PER_CACHED_INPUT_TOKEN +
    safeOutput * SUBUNITS_PER_OUTPUT_TOKEN;
  if (!Number.isFinite(tenths)) {
    return Number.MAX_SAFE_INTEGER;
  }
  return Math.floor(tenths / SUBUNITS_PER_CREDIT);
}
