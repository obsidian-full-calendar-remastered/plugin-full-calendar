/**
 * @file eventTimeUtils.ts
 * @brief Thin backward-compatible re-export shim for `src/core/time/WallClockCodec.ts`.
 * @license See LICENSE.md
 */

export {
  DEFAULT_TIMED_START_TIME,
  DEFAULT_TIMED_END_TIME,
  DEFAULT_TIMED_DURATION_MINUTES,
  parseWallTimeParts,
  parseFlexibleTime,
  recurrenceIdToMasterDate,
  toSeriesLocalDate,
  toHtmlTimeInputValue,
  normalizeTimeString,
  addCivilDays,
  diffCivilDays,
  formatDateInZone,
  formatTimeInZone,
  combineDateAndWallTime,
  computeRecurringEventDuration,
  computeDefaultTimedEnd,
  shiftEndDatePreservingSpan,
  isEndBeforeStart
} from '../core/time/WallClockCodec';
export type { WallTimeParts } from '../core/time/WallClockCodec';
