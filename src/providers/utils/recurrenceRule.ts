/**
 * @file recurrenceRule.ts
 * @brief Thin backward-compatible re-export shim for `src/core/time/RecurrenceCanonicalizer.ts`.
 * @license See LICENSE.md
 */

export {
  buildRecurringRuleString,
  getRecurringEventRule,
  normalizeRRuleUntil
} from '../../core/time/RecurrenceCanonicalizer';
