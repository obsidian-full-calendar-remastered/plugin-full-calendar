/**
 * @file googleExtendedProperties.ts
 * @brief Encapsulates reading, writing, diffing, and merging Full Calendar Remastered
 * metadata stored in Google Calendar API v3 `extendedProperties.private`.
 *
 * @description
 * Google Calendar API v3 `extendedProperties.private` is a persistent per-calendar
 * `Record<string, string>` map that is private to the authenticated calendar copy
 * (never shared with attendees). Per the API specification:
 * - Keys may be up to 44 characters and values up to 1024 characters.
 * - `POST` (events.insert) expects string values (no `null` entries).
 * - `PATCH` (events.patch) deletes a specific private key when its value is `null`.
 *
 * Keeping all FCR-managed private keys in one module ensures `parser_gcal.ts` and
 * `GoogleProvider.ts` agree on wire format, validation, and safe key-level merging
 * alongside third-party integrations' private properties.
 *
 * @license See LICENSE.md
 */

import { DateTime } from 'luxon';
import { OFCEvent } from '../../../types';
import { isTask } from '../../../types/tasks';
import { GOOGLE_DISPLAY_PROPERTY, isDisplayValue } from '../../utils/displayProperty';

/** Key used to mark a Google Calendar event as an OFC task in private extended properties. */
export const GOOGLE_TASK_PROPERTY = 'ofcIsTask';

/** Key used to store single-task completion state (ISO timestamp or `'true'`) in private extended properties. */
export const GOOGLE_COMPLETED_PROPERTY = 'ofcCompleted';

const GOOGLE_EXTENDED_PROPERTY_MAX_VALUE_LENGTH = 1024;

export type GooglePrivatePropertiesMap = Record<string, string>;
export type GooglePrivatePropertiesPatchMap = Record<string, string | null>;

export interface ParsedGooglePrivateProperties {
  display?: OFCEvent['display'];
  isTask: boolean;
  /** Defined only when `isTask` is true. */
  completed?: string | boolean;
}

interface NormalizedTaskState {
  isTask: boolean;
  /** Serialized `ofcCompleted` string value, or `null` when unset/incomplete. */
  completedValue: string | null;
}

function clampGooglePropertyValue(value: string): string {
  return value.length > GOOGLE_EXTENDED_PROPERTY_MAX_VALUE_LENGTH
    ? value.slice(0, GOOGLE_EXTENDED_PROPERTY_MAX_VALUE_LENGTH)
    : value;
}

function getNormalizedTaskState(event: OFCEvent): NormalizedTaskState {
  if (!isTask(event)) {
    return { isTask: false, completedValue: null };
  }

  if (event.type === 'single') {
    if (typeof event.completed === 'string') {
      const trimmed = event.completed.trim();
      if (trimmed.length === 0 || trimmed.toLowerCase() === 'false') {
        return { isTask: true, completedValue: null };
      }
      if (DateTime.fromISO(trimmed).isValid) {
        return { isTask: true, completedValue: clampGooglePropertyValue(trimmed) };
      }
      // Preserve completion truthiness for non-ISO completion strings (e.g. from local notes)
      // instead of silently reverting them to incomplete on round-trip.
      return { isTask: true, completedValue: 'true' };
    } else if (event.completed === true) {
      return { isTask: true, completedValue: 'true' };
    }
  }

  return { isTask: true, completedValue: null };
}

/**
 * Parses and validates FCR-managed private extended properties from a raw Google event.
 * Unrecognized or malformed values are ignored defensively.
 */
export function parseGooglePrivateProperties(
  privateProps?: Record<string, string | null | undefined>
): ParsedGooglePrivateProperties {
  const result: ParsedGooglePrivateProperties = {
    isTask: false
  };

  if (!privateProps) {
    return result;
  }

  const storedDisplay = privateProps[GOOGLE_DISPLAY_PROPERTY];
  if (isDisplayValue(storedDisplay)) {
    result.display = storedDisplay;
  }

  if (privateProps[GOOGLE_TASK_PROPERTY] !== 'true') {
    return result;
  }

  result.isTask = true;
  const rawCompleted = privateProps[GOOGLE_COMPLETED_PROPERTY];
  if (rawCompleted === 'true') {
    result.completed = true;
  } else if (typeof rawCompleted === 'string') {
    const trimmed = rawCompleted.trim();
    if (
      trimmed.length > 0 &&
      trimmed.toLowerCase() !== 'false' &&
      DateTime.fromISO(trimmed).isValid
    ) {
      result.completed = trimmed;
    } else {
      result.completed = false;
    }
  } else {
    result.completed = false;
  }

  return result;
}

/**
 * Serializes FCR-managed private extended properties for event creation (`POST`) or full conversion.
 * Always emits string values only, as required by Google Calendar API v3 `events.insert`,
 * and omits unset keys so plain events don't consume Google's private property quota.
 * Returns `undefined` when the event has no FCR-managed private properties.
 */
export function serializeGooglePrivatePropertiesForCreate(
  event: OFCEvent
): GooglePrivatePropertiesMap | undefined {
  const privateProps: GooglePrivatePropertiesMap = {};

  if (event.display && event.display !== 'auto') {
    privateProps[GOOGLE_DISPLAY_PROPERTY] = event.display;
  }

  const taskState = getNormalizedTaskState(event);
  if (taskState.isTask) {
    privateProps[GOOGLE_TASK_PROPERTY] = 'true';
    if (taskState.completedValue !== null) {
      privateProps[GOOGLE_COMPLETED_PROPERTY] = taskState.completedValue;
    }
  }

  return Object.keys(privateProps).length > 0 ? privateProps : undefined;
}

function getNormalizedDisplayValue(display: OFCEvent['display']): string | null {
  return display && display !== 'auto' ? display : null;
}

/**
 * Returns `true` when any FCR-managed private extended property (`display`, `isTask`,
 * or `completed`) differs between `oldEvent` and `newEvent`.
 */
export function hasGoogleExtendedPropertiesChanged(
  oldEvent: OFCEvent,
  newEvent: OFCEvent
): boolean {
  if (getNormalizedDisplayValue(oldEvent.display) !== getNormalizedDisplayValue(newEvent.display)) {
    return true;
  }
  const oldTask = getNormalizedTaskState(oldEvent);
  const newTask = getNormalizedTaskState(newEvent);
  return oldTask.isTask !== newTask.isTask || oldTask.completedValue !== newTask.completedValue;
}

function applyPrivatePropertyMutation(
  merged: GooglePrivatePropertiesPatchMap,
  currentPrivate: Record<string, string> | undefined,
  key: string,
  nextValue: string | null
): void {
  if (nextValue !== null) {
    merged[key] = nextValue;
    return;
  }
  if (currentPrivate && Object.prototype.hasOwnProperty.call(currentPrivate, key)) {
    merged[key] = null;
  } else {
    delete merged[key];
  }
}

/**
 * Builds the merged `extendedProperties.private` payload for a Google Calendar `PATCH` request.
 *
 * - Returns `null` if no FCR-managed private properties changed (or if nothing needs to be
 *   written/deleted on Google's copy).
 * - Preserves all unrelated private keys stored by other integrations.
 * - Uses explicit `null` values per Google Calendar API v3 `PATCH` semantics ONLY for keys
 *   that currently exist on Google's copy (never sending `null` for nonexistent keys).
 */
export function mergeGooglePrivatePropertiesForPatch(
  currentPrivate: Record<string, string> | undefined,
  oldEvent: OFCEvent,
  newEvent: OFCEvent
): GooglePrivatePropertiesPatchMap | null {
  if (!hasGoogleExtendedPropertiesChanged(oldEvent, newEvent)) {
    return null;
  }

  const merged: GooglePrivatePropertiesPatchMap = {
    ...(currentPrivate ?? {})
  };

  const oldDisplay = getNormalizedDisplayValue(oldEvent.display);
  const newDisplay = getNormalizedDisplayValue(newEvent.display);
  if (oldDisplay !== newDisplay) {
    applyPrivatePropertyMutation(merged, currentPrivate, GOOGLE_DISPLAY_PROPERTY, newDisplay);
  } else if (
    newDisplay === null &&
    currentPrivate &&
    currentPrivate[GOOGLE_DISPLAY_PROPERTY] === ''
  ) {
    // Clean up legacy empty-string display markers from older plugin versions while patching.
    merged[GOOGLE_DISPLAY_PROPERTY] = null;
  }

  const oldTask = getNormalizedTaskState(oldEvent);
  const newTask = getNormalizedTaskState(newEvent);
  if (oldTask.isTask !== newTask.isTask || oldTask.completedValue !== newTask.completedValue) {
    if (newTask.isTask) {
      applyPrivatePropertyMutation(merged, currentPrivate, GOOGLE_TASK_PROPERTY, 'true');
      applyPrivatePropertyMutation(
        merged,
        currentPrivate,
        GOOGLE_COMPLETED_PROPERTY,
        newTask.completedValue
      );
    } else {
      applyPrivatePropertyMutation(merged, currentPrivate, GOOGLE_TASK_PROPERTY, null);
      applyPrivatePropertyMutation(merged, currentPrivate, GOOGLE_COMPLETED_PROPERTY, null);
    }
  }

  return Object.keys(merged).length > 0 ? merged : null;
}
