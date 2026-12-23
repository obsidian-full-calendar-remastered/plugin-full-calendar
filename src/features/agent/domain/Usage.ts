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

// Internal integer subunit scale (10 subunits = 1 credit) used strictly by legacy
// SQLite/wire compatibility fields so 0.1 credit stays integer-exact.
export const MICROCREDITS_PER_UNCACHED_INPUT_TOKEN = 10;
export const MICROCREDITS_PER_CACHED_INPUT_TOKEN = 1;
export const MICROCREDITS_PER_OUTPUT_TOKEN = 40;
export const MICROCREDITS_PER_WTC = 10;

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
  creditsReserved?: number;
  creditsSettled?: number;
  creditsRemaining?: number;
  /** @deprecated Legacy 10× integer alias kept for compatibility */
  microcreditsReserved: number;
  /** @deprecated Legacy 10× integer alias kept for compatibility */
  microcreditsSettled: number;
  /** @deprecated Legacy 10× integer alias kept for compatibility */
  microcreditsRemaining: number;
  priceVersion: string;
  requestId: string;
  providerRequestId?: string;
}

/**
 * Resolves a single user-facing integer credit amount from either the new first-class
 * `credits` wire field or a legacy `microcredits` (10×) wire field.
 */
export function resolveCreditsFromWire(
  creditsValue?: number,
  legacyMicrocreditsValue?: number
): number {
  if (typeof creditsValue === 'number' && Number.isFinite(creditsValue)) {
    return Math.max(0, Math.floor(creditsValue));
  }
  return microcreditsToWtc(legacyMicrocreditsValue ?? 0);
}

/**
 * Computes weighted integer subunits strictly in integer arithmetic (never floats).
 */
export function computeWeightedMicrocredits(
  uncachedInputTokens: number,
  cachedInputTokens: number,
  outputTokens: number
): number {
  const safeUncached = Math.max(0, Math.trunc(uncachedInputTokens));
  const safeCached = Math.max(0, Math.trunc(cachedInputTokens));
  const safeOutput = Math.max(0, Math.trunc(outputTokens));

  return (
    safeUncached * MICROCREDITS_PER_UNCACHED_INPUT_TOKEN +
    safeCached * MICROCREDITS_PER_CACHED_INPUT_TOKEN +
    safeOutput * MICROCREDITS_PER_OUTPUT_TOKEN
  );
}

/**
 * Computes display credits (floored integer) from token counts.
 */
export function computeWeightedCredits(
  uncachedInputTokens: number,
  cachedInputTokens: number,
  outputTokens: number
): number {
  return microcreditsToWtc(
    computeWeightedMicrocredits(uncachedInputTokens, cachedInputTokens, outputTokens)
  );
}

/**
 * Converts internal 10× integer subunits to display credits (floored integer).
 */
export function microcreditsToWtc(microcredits: number): number {
  return Math.floor(Math.max(0, Math.trunc(microcredits)) / MICROCREDITS_PER_WTC);
}
