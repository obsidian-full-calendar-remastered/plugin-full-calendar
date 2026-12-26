/**
 * @file SettingsOperations.ts
 * @brief Pure surgical settings operation engine, copy-on-write applier, and 3-way diff helpers.
 *
 * Guarantees that every settings mutation — from UI, API, background sync, or agent tools —
 * touches only the targeted leaf field or keyed collection entry while preserving structural
 * identity for all untouched subtrees.
 *
 * @license See LICENSE.md
 */

import { deepClone } from '../SettingsPersistence';
import type { FullCalendarSettings } from '../../types/settings';
import { SettingsValidationError } from './SettingsDomainRules';

export type SettingsPath = string | readonly string[];
export type CollectionKeyField = 'id' | 'name';
export type SettingsMutationSource =
  'ui' | 'api' | 'agent' | 'background' | 'migration' | 'external';

export type SettingsOperation =
  | { readonly kind: 'set'; readonly path: SettingsPath; readonly value: unknown }
  | { readonly kind: 'unset'; readonly path: SettingsPath }
  | {
      readonly kind: 'record-patch';
      readonly path: SettingsPath;
      readonly patch: Readonly<Record<string, unknown>>;
      readonly unsetKeys?: readonly string[];
    }
  | {
      readonly kind: 'collection-upsert';
      readonly path: SettingsPath;
      readonly keyField: CollectionKeyField;
      readonly item: Readonly<Record<string, unknown>>;
      readonly insertIndex?: number;
    }
  | {
      readonly kind: 'collection-patch';
      readonly path: SettingsPath;
      readonly keyField: CollectionKeyField;
      readonly key: string;
      readonly patch: Readonly<Record<string, unknown>>;
      readonly unsetKeys?: readonly string[];
    }
  | {
      readonly kind: 'collection-remove';
      readonly path: SettingsPath;
      readonly keyField: CollectionKeyField;
      readonly key: string;
    }
  | {
      readonly kind: 'collection-reorder';
      readonly path: SettingsPath;
      readonly keyField: CollectionKeyField;
      readonly orderedKeys: readonly string[];
    }
  | {
      readonly kind: 'list-add';
      readonly path: SettingsPath;
      readonly value: unknown;
      readonly unique?: boolean;
    }
  | {
      readonly kind: 'list-remove';
      readonly path: SettingsPath;
      readonly value: unknown;
    };

export interface SettingsDiffEntry {
  readonly path: string;
  readonly segments: readonly string[];
  readonly before: unknown;
  readonly after: unknown;
}

export interface ApplyOperationsResult<T> {
  readonly state: T;
  readonly changed: boolean;
  readonly changedTopKeys: ReadonlySet<string>;
  readonly diffs: readonly SettingsDiffEntry[];
}

const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

/** Top-level keys whose object values are atomic discriminated unions or opaque configs. */
export const ATOMIC_OBJECT_TOP_KEYS = new Set<string>([
  'dateLinkNoteSource',
  'chrono_analyser_config',
  'headerToolbar',
  'footerToolbar'
]);

/** Top-level keyed array collections and their stable item key field. */
export const KEYED_COLLECTION_TOP_KEYS: Readonly<Record<string, CollectionKeyField>> = {
  calendarSources: 'id',
  workspaces: 'id',
  googleAccounts: 'id',
  microsoftAccounts: 'id',
  categorySettings: 'name'
};

/** Keyed array collections (top-level and nested paths) and their stable item key field. */
export const KEYED_COLLECTION_PATHS: Readonly<Record<string, CollectionKeyField>> = {
  ...KEYED_COLLECTION_TOP_KEYS,
  'activityWatch.profiles': 'id'
};

/** Dynamic record-map paths where omitted keys in `fromPartialSettings` should be unset. */
export const RECORD_MAP_PATHS = new Set<string>([
  'apiTokens',
  'authorizedTokens',
  'keyboard.overrides',
  'milestones.counters',
  'milestones.unlockedAt',
  'milestones.shown',
  'sidebarConfig.collapsedModules'
]);

function assertValidSettingValue(value: unknown, pathLabel: string): void {
  if (
    value === null ||
    value === undefined ||
    typeof value === 'boolean' ||
    typeof value === 'number' ||
    typeof value === 'string'
  ) {
    return;
  }
  if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
    throw new SettingsValidationError(
      `SettingsOperations: unsupported ${typeof value} value at "${pathLabel}".`
    );
  }
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
    throw new SettingsValidationError(
      `SettingsOperations: unsupported binary value at "${pathLabel}".`
    );
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertValidSettingValue(value[i], `${pathLabel}[${i}]`);
    }
    return;
  }
  if (isPlainRecord(value)) {
    for (const [k, v] of Object.entries(value)) {
      assertValidSettingValue(v, `${pathLabel}.${k}`);
    }
    return;
  }
  throw new SettingsValidationError(
    `SettingsOperations: unsupported non-plain object value at "${pathLabel}".`
  );
}

function canonicalizePatch(
  patch: Readonly<Record<string, unknown>>,
  unsetKeys?: readonly string[]
): { patch: Record<string, unknown>; unsetKeys?: string[] } {
  const nextPatch: Record<string, unknown> = {};
  const nextUnset = new Set<string>(unsetKeys ?? []);
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) {
      nextUnset.add(key);
    } else {
      nextPatch[key] = value;
    }
  }
  return {
    patch: nextPatch,
    ...(nextUnset.size > 0 ? { unsetKeys: Array.from(nextUnset) } : {})
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/**
 * Normalizes a string dot-path or literal segment tuple into validated segments.
 * String paths split on `.`; tuple paths preserve literal dots inside keys
 * (e.g. `['milestones', 'counters', 'created.total']`).
 */
export function normalizeSettingsPath(path: SettingsPath): string[] {
  let rawSegments: readonly string[];
  if (typeof path === 'string') {
    if (!path) {
      throw new SettingsValidationError('SettingsOperations: path cannot be empty.');
    }
    rawSegments = path.split('.');
  } else if (Array.isArray(path)) {
    rawSegments = path;
  } else {
    throw new SettingsValidationError('SettingsOperations: path must be a string or string array.');
  }

  if (rawSegments.length === 0) {
    throw new SettingsValidationError(
      'SettingsOperations: path must contain at least one segment.'
    );
  }

  const segments: string[] = [];
  for (const seg of rawSegments) {
    if (typeof seg !== 'string' || seg.length === 0) {
      throw new SettingsValidationError(
        `SettingsOperations: invalid empty path segment in "${String(path)}".`
      );
    }
    if (FORBIDDEN_SEGMENTS.has(seg)) {
      throw new SettingsValidationError(`SettingsOperations: forbidden path segment "${seg}".`);
    }
    segments.push(seg);
  }
  return segments;
}

/** Formats path segments for readable diff/log reporting without losing literal dots. */
export function formatSettingsPath(segments: readonly string[]): string {
  let out = '';
  for (const seg of segments) {
    if (seg.includes('.') || seg.includes('[') || seg.includes(']') || seg.includes('"')) {
      out += `[${JSON.stringify(seg)}]`;
    } else {
      out += out.length === 0 ? seg : `.${seg}`;
    }
  }
  return out;
}

/** Deep structural equality for plain settings values (objects, arrays, primitives). */
export function areSettingValuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b) || a === b) {
    return true;
  }
  if (typeof a !== typeof b || a === null || b === null) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i++) {
      if (!areSettingValuesEqual(a[i], b[i])) {
        return false;
      }
    }
    return true;
  }
  if (isPlainRecord(a) && isPlainRecord(b)) {
    const aKeys = Object.keys(a).filter(k => a[k] !== undefined);
    const bKeys = Object.keys(b).filter(k => b[k] !== undefined);
    if (aKeys.length !== bKeys.length) {
      return false;
    }
    for (const k of aKeys) {
      if (!hasOwn(b, k) || !areSettingValuesEqual(a[k], b[k])) {
        return false;
      }
    }
    return true;
  }
  return false;
}

export function getValueAtSegments(
  root: Record<string, unknown>,
  segments: readonly string[]
): unknown {
  let cur: unknown = root;
  for (const seg of segments) {
    if (!isPlainRecord(cur) || !hasOwn(cur, seg)) {
      return undefined;
    }
    cur = cur[seg];
  }
  return cur;
}

/**
 * Copy-on-write recursive update of a nested plain-object path.
 * Preserves reference identity for all untouched branches.
 */
function setAtSegmentsCOW(
  node: Record<string, unknown>,
  segments: readonly string[],
  depth: number,
  nextValue: unknown
): Record<string, unknown> {
  if (Array.isArray(node)) {
    throw new SettingsValidationError(
      `SettingsOperations: cannot traverse array at "${segments[Math.max(0, depth - 1)]}" via set/unset path; use collection or list operations.`
    );
  }
  const key = segments[depth];
  if (depth === segments.length - 1) {
    if (nextValue === undefined) {
      if (!hasOwn(node, key)) {
        return node;
      }
      const next = { ...node };
      delete next[key];
      return next;
    }
    const existing = hasOwn(node, key) ? node[key] : undefined;
    if (areSettingValuesEqual(existing, nextValue)) {
      return node;
    }
    return { ...node, [key]: nextValue };
  }

  if (hasOwn(node, key) && Array.isArray(node[key])) {
    throw new SettingsValidationError(
      `SettingsOperations: cannot traverse array "${key}" via set/unset path; use collection or list operations.`
    );
  }
  const existingChild = hasOwn(node, key) && isPlainRecord(node[key]) ? node[key] : undefined;
  if (nextValue === undefined && !existingChild) {
    return node;
  }
  const baseChild = existingChild ?? {};
  const nextChild = setAtSegmentsCOW(baseChild, segments, depth + 1, nextValue);
  if (nextChild === existingChild) {
    return node;
  }
  return { ...node, [key]: nextChild };
}

function pushDiff(
  diffs: SettingsDiffEntry[],
  changedTopKeys: Set<string>,
  segments: readonly string[],
  before: unknown,
  after: unknown
): void {
  changedTopKeys.add(segments[0]);
  diffs.push({
    path: formatSettingsPath(segments),
    segments: [...segments],
    before:
      before === null || typeof before !== 'object' || Object.isFrozen(before)
        ? before
        : deepClone(before),
    after: deepClone(after)
  });
}

/**
 * Applies surgical operations onto a root object using structural sharing (copy-on-write).
 * Returns the original root reference unchanged if all operations are no-ops.
 */
export function applySettingsOperations<T extends object>(
  root: T,
  ops: readonly SettingsOperation[]
): ApplyOperationsResult<T> {
  if (ops.length === 0) {
    return { state: root, changed: false, changedTopKeys: new Set(), diffs: [] };
  }

  let current = root as unknown as Record<string, unknown>;
  const changedTopKeys = new Set<string>();
  const diffs: SettingsDiffEntry[] = [];

  for (const op of ops) {
    const segments = normalizeSettingsPath(op.path);

    switch (op.kind) {
      case 'set': {
        const before = getValueAtSegments(current, segments);
        if (op.value === undefined) {
          const next = setAtSegmentsCOW(current, segments, 0, undefined);
          if (next !== current) {
            current = next;
            pushDiff(diffs, changedTopKeys, segments, before, undefined);
          }
          break;
        }
        assertValidSettingValue(op.value, formatSettingsPath(segments));
        const clonedValue = deepClone(op.value);
        if (areSettingValuesEqual(before, clonedValue)) {
          break;
        }
        const next = setAtSegmentsCOW(current, segments, 0, clonedValue);
        if (next !== current) {
          current = next;
          pushDiff(diffs, changedTopKeys, segments, before, clonedValue);
        }
        break;
      }

      case 'unset': {
        const before = getValueAtSegments(current, segments);
        const next = setAtSegmentsCOW(current, segments, 0, undefined);
        if (next !== current) {
          current = next;
          pushDiff(diffs, changedTopKeys, segments, before, undefined);
        }
        break;
      }

      case 'record-patch': {
        if (!isPlainRecord(op.patch)) {
          throw new SettingsValidationError(
            'SettingsOperations: record-patch "patch" must be a plain object.'
          );
        }
        const rawExisting = getValueAtSegments(current, segments);
        if (Array.isArray(rawExisting)) {
          throw new SettingsValidationError(
            `SettingsOperations: cannot apply record-patch to array at "${formatSettingsPath(segments)}".`
          );
        }
        const existingObj = isPlainRecord(rawExisting) ? rawExisting : undefined;
        let nextObj: Record<string, unknown> | undefined = existingObj;
        const patchDiffs: { segs: string[]; before: unknown; after: unknown }[] = [];

        if (op.unsetKeys) {
          for (const key of op.unsetKeys) {
            if (typeof key !== 'string' || key.length === 0 || FORBIDDEN_SEGMENTS.has(key)) {
              throw new SettingsValidationError(
                `SettingsOperations: invalid record key "${String(key)}".`
              );
            }
            if (nextObj && hasOwn(nextObj, key)) {
              const before = nextObj[key];
              if (nextObj === existingObj) {
                nextObj = { ...existingObj };
              }
              delete nextObj[key];
              patchDiffs.push({ segs: [...segments, key], before, after: undefined });
            }
          }
        }

        for (const [key, value] of Object.entries(op.patch)) {
          if (key.length === 0 || FORBIDDEN_SEGMENTS.has(key)) {
            throw new SettingsValidationError(`SettingsOperations: invalid record key "${key}".`);
          }
          assertValidSettingValue(value, formatSettingsPath([...segments, key]));
          const before = nextObj && hasOwn(nextObj, key) ? nextObj[key] : undefined;
          if (value === undefined) {
            if (nextObj && hasOwn(nextObj, key)) {
              if (nextObj === existingObj) {
                nextObj = { ...existingObj };
              }
              delete nextObj[key];
              patchDiffs.push({ segs: [...segments, key], before, after: undefined });
            }
          } else {
            const clonedVal = deepClone(value);
            if (!areSettingValuesEqual(before, clonedVal)) {
              if (!nextObj) {
                nextObj = { [key]: clonedVal };
              } else {
                if (nextObj === existingObj) {
                  nextObj = { ...existingObj };
                }
                nextObj[key] = clonedVal;
              }
              patchDiffs.push({ segs: [...segments, key], before, after: clonedVal });
            }
          }
        }

        if (patchDiffs.length > 0 && nextObj) {
          const next = setAtSegmentsCOW(current, segments, 0, nextObj);
          if (next !== current) {
            current = next;
            for (const entry of patchDiffs) {
              pushDiff(diffs, changedTopKeys, entry.segs, entry.before, entry.after);
            }
          }
        }
        break;
      }

      case 'collection-upsert': {
        if (!isPlainRecord(op.item)) {
          throw new SettingsValidationError(
            'SettingsOperations: collection-upsert "item" must be a plain object.'
          );
        }
        const keyVal = op.item[op.keyField];
        if (typeof keyVal !== 'string' || keyVal.length === 0) {
          throw new SettingsValidationError(
            `SettingsOperations: collection-upsert item missing valid "${op.keyField}" key.`
          );
        }
        const rawList = getValueAtSegments(current, segments);
        const list: unknown[] = Array.isArray(rawList) ? (rawList as unknown[]) : [];
        const existingIndex = list.findIndex(
          entry => isPlainRecord(entry) && entry[op.keyField] === keyVal
        );
        assertValidSettingValue(op.item, formatSettingsPath(segments));
        const clonedItem = deepClone(op.item);

        if (existingIndex >= 0) {
          const existingItem: unknown = list[existingIndex];
          if (areSettingValuesEqual(existingItem, clonedItem)) {
            break;
          }
          const nextList = list.slice();
          nextList[existingIndex] = clonedItem;
          current = setAtSegmentsCOW(current, segments, 0, nextList);
          pushDiff(
            diffs,
            changedTopKeys,
            [...segments, `${op.keyField}=${keyVal}`],
            existingItem,
            clonedItem
          );
        } else {
          const nextList = list.slice();
          if (typeof op.insertIndex === 'number' && Number.isFinite(op.insertIndex)) {
            const idx = Math.max(0, Math.min(nextList.length, Math.trunc(op.insertIndex)));
            nextList.splice(idx, 0, clonedItem);
          } else {
            nextList.push(clonedItem);
          }
          current = setAtSegmentsCOW(current, segments, 0, nextList);
          pushDiff(
            diffs,
            changedTopKeys,
            [...segments, `${op.keyField}=${keyVal}`],
            undefined,
            clonedItem
          );
        }
        break;
      }

      case 'collection-patch': {
        if (!isPlainRecord(op.patch)) {
          throw new SettingsValidationError(
            'SettingsOperations: collection-patch "patch" must be a plain object.'
          );
        }
        if (typeof op.key !== 'string' || op.key.length === 0) {
          throw new SettingsValidationError(
            'SettingsOperations: collection-patch "key" must be a non-empty string.'
          );
        }
        const rawList = getValueAtSegments(current, segments);
        if (!Array.isArray(rawList)) {
          break;
        }
        const idx = rawList.findIndex(
          entry => isPlainRecord(entry) && entry[op.keyField] === op.key
        );
        if (idx < 0) {
          break;
        }
        const existingItem = rawList[idx] as Record<string, unknown>;
        let nextItem: Record<string, unknown> = existingItem;
        const itemDiffs: { segs: string[]; before: unknown; after: unknown }[] = [];

        if (op.unsetKeys) {
          for (const field of op.unsetKeys) {
            if (typeof field !== 'string' || field.length === 0 || FORBIDDEN_SEGMENTS.has(field)) {
              throw new SettingsValidationError(
                `SettingsOperations: invalid patch field "${String(field)}".`
              );
            }
            if (field === op.keyField) {
              throw new SettingsValidationError(
                `SettingsOperations: cannot unset collection key field "${op.keyField}".`
              );
            }
            if (hasOwn(nextItem, field)) {
              const before = nextItem[field];
              if (nextItem === existingItem) {
                nextItem = { ...existingItem };
              }
              delete nextItem[field];
              itemDiffs.push({
                segs: [...segments, `${op.keyField}=${op.key}`, field],
                before,
                after: undefined
              });
            }
          }
        }

        for (const [field, value] of Object.entries(op.patch)) {
          if (field.length === 0 || FORBIDDEN_SEGMENTS.has(field)) {
            throw new SettingsValidationError(
              `SettingsOperations: invalid patch field "${field}".`
            );
          }
          if (field === op.keyField && value !== op.key) {
            throw new SettingsValidationError(
              `SettingsOperations: cannot modify collection key field "${op.keyField}".`
            );
          }
          assertValidSettingValue(
            value,
            formatSettingsPath([...segments, `${op.keyField}=${op.key}`, field])
          );
          const before = hasOwn(nextItem, field) ? nextItem[field] : undefined;
          if (value === undefined) {
            if (hasOwn(nextItem, field)) {
              if (nextItem === existingItem) {
                nextItem = { ...existingItem };
              }
              delete nextItem[field];
              itemDiffs.push({
                segs: [...segments, `${op.keyField}=${op.key}`, field],
                before,
                after: undefined
              });
            }
          } else {
            const clonedVal = deepClone(value);
            if (!areSettingValuesEqual(before, clonedVal)) {
              nextItem = nextItem === existingItem ? { ...existingItem } : nextItem;
              nextItem[field] = clonedVal;
              itemDiffs.push({
                segs: [...segments, `${op.keyField}=${op.key}`, field],
                before,
                after: clonedVal
              });
            }
          }
        }

        if (itemDiffs.length > 0) {
          const nextList = rawList.slice();
          nextList[idx] = nextItem;
          current = setAtSegmentsCOW(current, segments, 0, nextList);
          for (const entry of itemDiffs) {
            pushDiff(diffs, changedTopKeys, entry.segs, entry.before, entry.after);
          }
        }
        break;
      }

      case 'collection-remove': {
        if (typeof op.key !== 'string' || op.key.length === 0) {
          throw new SettingsValidationError(
            'SettingsOperations: collection-remove "key" must be a non-empty string.'
          );
        }
        const rawList = getValueAtSegments(current, segments);
        if (!Array.isArray(rawList)) {
          break;
        }
        const idx = rawList.findIndex(
          entry => isPlainRecord(entry) && entry[op.keyField] === op.key
        );
        if (idx < 0) {
          break;
        }
        const removed: unknown = rawList[idx];
        const nextList = rawList.filter((_, i) => i !== idx);
        current = setAtSegmentsCOW(current, segments, 0, nextList);
        pushDiff(
          diffs,
          changedTopKeys,
          [...segments, `${op.keyField}=${op.key}`],
          removed,
          undefined
        );
        break;
      }

      case 'collection-reorder': {
        if (!Array.isArray(op.orderedKeys)) {
          throw new SettingsValidationError(
            'SettingsOperations: collection-reorder "orderedKeys" must be an array.'
          );
        }
        const rawList = getValueAtSegments(current, segments);
        if (!Array.isArray(rawList) || rawList.length <= 1) {
          break;
        }
        const byKey = new Map<string, unknown[]>();
        const unkeyed: unknown[] = [];
        for (const entry of rawList) {
          if (isPlainRecord(entry) && typeof entry[op.keyField] === 'string') {
            const k = entry[op.keyField] as string;
            const bucket = byKey.get(k);
            if (bucket) {
              bucket.push(entry);
            } else {
              byKey.set(k, [entry]);
            }
          } else {
            unkeyed.push(entry);
          }
        }
        const nextList: unknown[] = [];
        const placed = new Set<string>();
        for (const k of op.orderedKeys) {
          if (typeof k === 'string' && byKey.has(k) && !placed.has(k)) {
            const bucket = byKey.get(k);
            if (bucket) {
              nextList.push(...bucket);
            }
            placed.add(k);
          }
        }
        for (const entry of rawList) {
          if (isPlainRecord(entry) && typeof entry[op.keyField] === 'string') {
            const k = entry[op.keyField] as string;
            if (!placed.has(k)) {
              const bucket = byKey.get(k);
              if (bucket) {
                nextList.push(...bucket);
              }
              placed.add(k);
            }
          }
        }
        nextList.push(...unkeyed);
        const orderChanged =
          nextList.length !== rawList.length || nextList.some((item, i) => item !== rawList[i]);
        if (!orderChanged) {
          break;
        }
        current = setAtSegmentsCOW(current, segments, 0, nextList);
        pushDiff(diffs, changedTopKeys, segments, rawList, nextList);
        break;
      }

      case 'list-add': {
        assertValidSettingValue(op.value, formatSettingsPath(segments));
        const rawList = getValueAtSegments(current, segments);
        const list: unknown[] = Array.isArray(rawList) ? (rawList as unknown[]) : [];
        const unique = op.unique !== false;
        const clonedVal = deepClone(op.value);
        if (unique && list.some(entry => areSettingValuesEqual(entry, clonedVal))) {
          break;
        }
        const nextList: unknown[] = [...list, clonedVal];
        current = setAtSegmentsCOW(current, segments, 0, nextList);
        pushDiff(diffs, changedTopKeys, segments, rawList, nextList);
        break;
      }

      case 'list-remove': {
        const rawList = getValueAtSegments(current, segments);
        if (!Array.isArray(rawList)) {
          break;
        }
        const nextList = rawList.filter(entry => !areSettingValuesEqual(entry, op.value));
        if (nextList.length === rawList.length) {
          break;
        }
        current = setAtSegmentsCOW(current, segments, 0, nextList);
        pushDiff(diffs, changedTopKeys, segments, rawList, nextList);
        break;
      }

      default:
        throw new SettingsValidationError(
          `SettingsOperations: unknown operation kind "${String((op as { kind?: unknown }).kind)}".`
        );
    }
  }

  return {
    state: current as unknown as T,
    changed: diffs.length > 0,
    changedTopKeys,
    diffs
  };
}

/**
 * Applies surgical operations onto a raw `data.json` object, preserving all untouched
 * keys (including unknown keys written by future plugin versions or external tools).
 */
export function applySettingsOperationsToRawRecord(
  diskRecord: Record<string, unknown>,
  ops: readonly SettingsOperation[]
): { record: Record<string, unknown>; changed: boolean } {
  const result = applySettingsOperations(diskRecord, ops);
  return { record: result.state, changed: result.changed };
}

/**
 * Applies surgical operations in place onto a mutable target object.
 * Used exclusively by `PluginState`'s unit-test fallback when no `SettingsStore` is active
 * so existing unit test fixtures holding a direct reference observe surgical updates.
 */
export function applySettingsOperationsInPlace(
  target: Record<string, unknown>,
  ops: readonly SettingsOperation[]
): boolean {
  const result = applySettingsOperations(target, ops);
  if (!result.changed) {
    return false;
  }
  for (const topKey of result.changedTopKeys) {
    const nextState = result.state;
    if (hasOwn(nextState, topKey)) {
      target[topKey] = nextState[topKey];
    } else {
      delete target[topKey];
    }
  }
  return true;
}

export interface DiffSettingsTreesOptions {
  /**
   * - `'partial'`: only visit keys present in `target` (except `RECORD_MAP_PATHS` omissions).
   * - `'sync'`: visit union of keys in `current` and `target` (unsetting keys absent from `target`).
   * - `'migration'`: visit keys present in `target` (plus unset keys present in `current` when `undefined` in `target`).
   */
  readonly mode: 'partial' | 'sync' | 'migration';
  /** Extra top-level keys to visit in `'sync'` mode (e.g. `Object.keys(DEFAULT_SETTINGS)`). */
  readonly extraRootKeys?: readonly string[];
}

/**
 * Unified recursive tree-diff engine producing minimal surgical `SettingsOperation`s.
 */
export function diffSettingsTrees(
  baseSegments: readonly string[],
  current: Record<string, unknown>,
  target: Record<string, unknown>,
  ops: SettingsOperation[],
  options: DiffSettingsTreesOptions
): void {
  const keys =
    options.mode === 'sync'
      ? new Set([
          ...(baseSegments.length === 0 ? (options.extraRootKeys ?? []) : []),
          ...Object.keys(current),
          ...Object.keys(target)
        ])
      : new Set(Object.keys(target));

  for (const key of keys) {
    if (!key || FORBIDDEN_SEGMENTS.has(key)) {
      if (options.mode === 'partial' && FORBIDDEN_SEGMENTS.has(key)) {
        throw new SettingsValidationError(`SettingsOperations: forbidden key "${key}".`);
      }
      continue;
    }
    const segs = [...baseSegments, key];
    const joined = segs.join('.');
    const curVal = hasOwn(current, key) ? current[key] : undefined;
    const nextVal = hasOwn(target, key) ? target[key] : undefined;

    if (options.mode === 'migration' && areSettingValuesEqual(curVal, nextVal)) {
      continue;
    }
    if (options.mode === 'sync' && areSettingValuesEqual(curVal, nextVal)) {
      continue;
    }

    if (nextVal === undefined) {
      if (hasOwn(current, key) && curVal !== undefined) {
        ops.push({ kind: 'unset', path: segs });
      }
      continue;
    }

    if (baseSegments.length === 0 && ATOMIC_OBJECT_TOP_KEYS.has(key)) {
      if (!areSettingValuesEqual(curVal, nextVal)) {
        ops.push({ kind: 'set', path: segs, value: nextVal });
      }
      continue;
    }

    if (joined in KEYED_COLLECTION_PATHS && Array.isArray(nextVal)) {
      const keyField = KEYED_COLLECTION_PATHS[joined];
      if (!Array.isArray(curVal)) {
        ops.push({ kind: 'set', path: segs, value: nextVal });
      } else {
        ops.push(
          ...SettingsOps.diffKeyedCollection(
            segs,
            keyField,
            curVal as Record<string, unknown>[],
            nextVal as Record<string, unknown>[]
          )
        );
      }
      continue;
    }

    if (isPlainRecord(nextVal) && isPlainRecord(curVal)) {
      diffSettingsTrees(segs, curVal, nextVal, ops, options);
      if (options.mode === 'partial' && RECORD_MAP_PATHS.has(joined)) {
        for (const curKey of Object.keys(curVal)) {
          if (!hasOwn(nextVal, curKey) && curVal[curKey] !== undefined) {
            ops.push({ kind: 'unset', path: [...segs, curKey] });
          }
        }
      }
      continue;
    }

    if (!areSettingValuesEqual(curVal, nextVal)) {
      ops.push({ kind: 'set', path: segs, value: nextVal });
    }
  }
}

export const SettingsOps = {
  set(path: SettingsPath, value: unknown): SettingsOperation {
    return { kind: 'set', path, value };
  },

  unset(path: SettingsPath): SettingsOperation {
    return { kind: 'unset', path };
  },

  patchRecord(
    path: SettingsPath,
    patch: Readonly<Record<string, unknown>>,
    unsetKeys?: readonly string[]
  ): SettingsOperation {
    const normalized = canonicalizePatch(patch, unsetKeys);
    return {
      kind: 'record-patch',
      path,
      patch: normalized.patch,
      ...(normalized.unsetKeys ? { unsetKeys: normalized.unsetKeys } : {})
    };
  },

  upsertById<T extends object>(
    path: SettingsPath,
    item: T,
    insertIndex?: number
  ): SettingsOperation {
    return {
      kind: 'collection-upsert',
      path,
      keyField: 'id',
      item: item as Readonly<Record<string, unknown>>,
      ...(insertIndex !== undefined ? { insertIndex } : {})
    };
  },

  patchById<T extends object>(
    path: SettingsPath,
    id: string,
    patch: Partial<T>,
    unsetKeys?: readonly (keyof T & string)[]
  ): SettingsOperation {
    const normalized = canonicalizePatch(patch, unsetKeys);
    return {
      kind: 'collection-patch',
      path,
      keyField: 'id',
      key: id,
      patch: normalized.patch,
      ...(normalized.unsetKeys ? { unsetKeys: normalized.unsetKeys } : {})
    };
  },

  removeById(path: SettingsPath, id: string): SettingsOperation {
    return { kind: 'collection-remove', path, keyField: 'id', key: id };
  },

  upsertByKey<T extends object>(
    path: SettingsPath,
    keyField: CollectionKeyField,
    item: T,
    insertIndex?: number
  ): SettingsOperation {
    return {
      kind: 'collection-upsert',
      path,
      keyField,
      item: item as Readonly<Record<string, unknown>>,
      ...(insertIndex !== undefined ? { insertIndex } : {})
    };
  },

  patchByKey<T extends object>(
    path: SettingsPath,
    keyField: CollectionKeyField,
    key: string,
    patch: Partial<T>,
    unsetKeys?: readonly string[]
  ): SettingsOperation {
    const normalized = canonicalizePatch(patch, unsetKeys);
    return {
      kind: 'collection-patch',
      path,
      keyField,
      key,
      patch: normalized.patch,
      ...(normalized.unsetKeys ? { unsetKeys: normalized.unsetKeys } : {})
    };
  },

  removeByKey(path: SettingsPath, keyField: CollectionKeyField, key: string): SettingsOperation {
    return { kind: 'collection-remove', path, keyField, key };
  },

  reorderByKey(
    path: SettingsPath,
    keyField: CollectionKeyField,
    orderedKeys: readonly string[]
  ): SettingsOperation {
    return { kind: 'collection-reorder', path, keyField, orderedKeys };
  },

  addListItem(path: SettingsPath, value: unknown, unique = true): SettingsOperation {
    return { kind: 'list-add', path, value, unique };
  },

  removeListItem(path: SettingsPath, value: unknown): SettingsOperation {
    return { kind: 'list-remove', path, value };
  },

  /**
   * 3-way field diff between a baseline object and a modified draft object.
   * Emits surgical `set`/`unset` operations ONLY for keys that changed relative to `baseline`.
   */
  diffRecord<T extends object>(
    basePath: SettingsPath,
    baseline: Partial<T>,
    next: Partial<T>,
    candidateKeys?: readonly (keyof T & string)[]
  ): SettingsOperation[] {
    const baseSegments = normalizeSettingsPath(basePath);
    const baseRec = baseline as Record<string, unknown>;
    const nextRec = next as Record<string, unknown>;
    const keys =
      candidateKeys ?? Array.from(new Set([...Object.keys(baseRec), ...Object.keys(nextRec)]));
    const ops: SettingsOperation[] = [];

    for (const key of keys) {
      if (FORBIDDEN_SEGMENTS.has(key)) {
        throw new SettingsValidationError(`SettingsOperations: forbidden key "${key}".`);
      }
      const before = hasOwn(baseRec, key) ? baseRec[key] : undefined;
      const after = hasOwn(nextRec, key) ? nextRec[key] : undefined;
      if (areSettingValuesEqual(before, after)) {
        continue;
      }
      if (after === undefined) {
        ops.push({ kind: 'unset', path: [...baseSegments, key] });
      } else {
        ops.push({ kind: 'set', path: [...baseSegments, key], value: after });
      }
    }
    return ops;
  },

  /**
   * 3-way keyed collection diff between a mount-time baseline and a modified draft list.
   * Never replaces the full array — emits per-item remove, upsert, and field-level patch ops.
   */
  diffKeyedCollection<T extends object>(
    path: SettingsPath,
    keyField: CollectionKeyField,
    baselineItems: readonly T[],
    nextItems: readonly T[]
  ): SettingsOperation[] {
    const ops: SettingsOperation[] = [];
    const baseMap = new Map<string, Record<string, unknown>>();
    const nextMap = new Map<string, Record<string, unknown>>();
    const nextKeys: string[] = [];
    let hasInvalidOrDuplicateKeys = false;

    for (const item of baselineItems) {
      if (!isPlainRecord(item)) {
        hasInvalidOrDuplicateKeys = true;
        break;
      }
      const key = item[keyField];
      if (typeof key !== 'string' || key.trim().length === 0 || baseMap.has(key)) {
        hasInvalidOrDuplicateKeys = true;
        break;
      }
      baseMap.set(key, item);
    }

    if (!hasInvalidOrDuplicateKeys) {
      for (const item of nextItems) {
        if (!isPlainRecord(item)) {
          hasInvalidOrDuplicateKeys = true;
          break;
        }
        const key = item[keyField];
        if (typeof key !== 'string' || key.trim().length === 0 || nextMap.has(key)) {
          hasInvalidOrDuplicateKeys = true;
          break;
        }
        nextMap.set(key, item);
        nextKeys.push(key);
      }
    }

    // If any entry lacks a valid unique key (e.g. legacy ID-less source or duplicate name),
    // replace atomically so no item is silently dropped or duplicated.
    if (hasInvalidOrDuplicateKeys) {
      return areSettingValuesEqual(baselineItems, nextItems)
        ? []
        : [SettingsOps.set(path, nextItems)];
    }

    // Removals
    const simulatedKeys: string[] = [];
    for (const key of baseMap.keys()) {
      if (!nextMap.has(key)) {
        ops.push({ kind: 'collection-remove', path, keyField, key });
      } else {
        simulatedKeys.push(key);
      }
    }

    // Additions (with insertIndex) & field-level patches
    for (let nextIndex = 0; nextIndex < nextKeys.length; nextIndex++) {
      const key = nextKeys[nextIndex];
      const nextItem = nextMap.get(key);
      if (!nextItem) continue;
      const baseItem = baseMap.get(key);
      if (!baseItem) {
        const clampedIdx = Math.max(0, Math.min(simulatedKeys.length, nextIndex));
        ops.push({
          kind: 'collection-upsert',
          path,
          keyField,
          item: nextItem,
          insertIndex: clampedIdx
        });
        simulatedKeys.splice(clampedIdx, 0, key);
        continue;
      }
      if (areSettingValuesEqual(baseItem, nextItem)) {
        continue;
      }
      const patch: Record<string, unknown> = {};
      const unsetKeys: string[] = [];
      const fields = new Set([...Object.keys(baseItem), ...Object.keys(nextItem)]);
      for (const field of fields) {
        const bVal = hasOwn(baseItem, field) ? baseItem[field] : undefined;
        const nVal = hasOwn(nextItem, field) ? nextItem[field] : undefined;
        if (areSettingValuesEqual(bVal, nVal)) {
          continue;
        }
        if (nVal === undefined) {
          unsetKeys.push(field);
        } else {
          patch[field] = nVal;
        }
      }
      if (Object.keys(patch).length > 0 || unsetKeys.length > 0) {
        ops.push({
          kind: 'collection-patch',
          path,
          keyField,
          key,
          patch,
          ...(unsetKeys.length > 0 ? { unsetKeys } : {})
        });
      }
    }

    // Preserve explicit reordering (e.g. calendar order, category timeline order)
    if (
      simulatedKeys.length === nextKeys.length &&
      simulatedKeys.some((k, i) => k !== nextKeys[i])
    ) {
      ops.push(SettingsOps.reorderByKey(path, keyField, nextKeys));
    }

    return ops;
  },

  /**
   * Converts a partial settings object (e.g. from `PublicAPI.updateSettings` or `PUT /api/v1/settings`)
   * into minimal surgical leaf and keyed-collection operations so sibling fields are never wiped.
   */
  fromPartialSettings(
    current: FullCalendarSettings,
    partial: Partial<FullCalendarSettings>
  ): SettingsOperation[] {
    const ops: SettingsOperation[] = [];
    diffSettingsTrees([], current as unknown as Record<string, unknown>, partial, ops, {
      mode: 'partial'
    });
    return ops;
  }
};
