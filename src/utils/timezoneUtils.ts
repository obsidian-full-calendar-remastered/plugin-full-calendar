/**
 * @file timezoneUtils.ts
 * @brief Thin backward-compatible re-export shim for `src/core/time/TimezoneResolver.ts`.
 * @license See LICENSE.md
 */

export {
  WINDOWS_TO_IANA,
  sanitizeTimezoneInput,
  toLuxonZoneName,
  classifyTimezone,
  normalizeTimezone,
  isExplicitFloatingTimezone,
  resolveSourceZone,
  resolveEffectiveTimezonePure
} from '../core/time/TimezoneResolver';
export type { ClassifiedTimezone } from '../core/time/TimezoneResolver';
