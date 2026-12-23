import fc from 'fast-check';
import {
  mergeInheritedAllDaySlotFields,
  normalizeAllDaySlotBoolean,
  normalizeAllDaySlotMode,
  reconcileAllDaySlotLayers,
  reconcileAllDaySlotOverrides,
  resolveAllDaySlotState,
  resolveCalendarRenderConfig
} from './CalendarViewConfigResolver';
import { buildCalendarViews } from '../settings/sections/calendars/calendarToolbar';
import { WorkspaceManager } from '../../features/workspaces/WorkspaceManager';
import { DEFAULT_SETTINGS, FullCalendarSettings } from '../../types/settings';

describe('CalendarViewConfigResolver', () => {
  const baseSettings: FullCalendarSettings = {
    ...DEFAULT_SETTINGS,
    displayTimezone: 'UTC'
  };

  test('resolves defaultDate from workspace calendarConfig', () => {
    const calendarConfig = {
      defaultDate: '1944-06-06'
    };

    const resolved = resolveCalendarRenderConfig(calendarConfig, baseSettings);
    expect(resolved.defaultDate).toBe('1944-06-06');
  });

  test('allows overrides to take precedence over calendarConfig for defaultDate', () => {
    const calendarConfig = {
      defaultDate: '1944-06-06'
    };

    const resolved = resolveCalendarRenderConfig(calendarConfig, baseSettings, {
      defaultDate: '2024-01-01'
    });
    expect(resolved.defaultDate).toBe('2024-01-01');
  });

  test('resolves undefined defaultDate when neither config nor override specifies it', () => {
    const resolved = resolveCalendarRenderConfig({}, baseSettings);
    expect(resolved.defaultDate).toBeUndefined();
  });

  test('does not clobber global or workspace spans when overrides contain undefined keys', () => {
    const globalWithSpans: FullCalendarSettings = {
      ...baseSettings,
      multiWeekCount: 6,
      multiDayCount: 5
    };

    const resolved = resolveCalendarRenderConfig({}, globalWithSpans, {
      multiWeekCount: undefined,
      multiDayCount: undefined
    });

    expect(resolved.multiWeekCount).toBe(6);
    expect(resolved.multiDayCount).toBe(5);
  });

  test('resolves allDaySlotMode consistently with legacy boolean allDaySlot overrides', () => {
    const cappedSettings: FullCalendarSettings = {
      ...baseSettings,
      allDaySlot: true,
      allDaySlotMode: 'capped'
    };

    // Legacy boolean override allDaySlot: false wins over global allDaySlotMode: 'capped'
    const hiddenByLegacy = resolveCalendarRenderConfig({}, cappedSettings, {
      allDaySlot: false
    });
    expect(hiddenByLegacy.allDaySlot).toBe(false);
    expect(hiddenByLegacy.allDaySlotMode).toBe('hidden');

    // Explicit allDaySlotMode: 'hidden' keeps boolean allDaySlot false
    const hiddenByMode = resolveCalendarRenderConfig({}, cappedSettings, {
      allDaySlotMode: 'hidden'
    });
    expect(hiddenByMode.allDaySlot).toBe(false);
    expect(hiddenByMode.allDaySlotMode).toBe('hidden');

    // Explicit allDaySlot: true overrides global hidden back to capped (default)
    const shownByLegacy = resolveCalendarRenderConfig(
      {},
      { ...baseSettings, allDaySlot: false, allDaySlotMode: 'hidden' },
      { allDaySlot: true }
    );
    expect(shownByLegacy.allDaySlot).toBe(true);
    expect(shownByLegacy.allDaySlotMode).toBe('capped');

    // Mode helper produces expected FullCalendar timeGrid options
    expect(resolveAllDaySlotState(true, undefined)).toEqual({
      mode: 'capped',
      allDaySlot: true,
      dayMaxEventRows: true
    });
    expect(resolveAllDaySlotState(true, 'capped')).toEqual({
      mode: 'capped',
      allDaySlot: true,
      dayMaxEventRows: true
    });
    expect(resolveAllDaySlotState(true, 'full')).toEqual({
      mode: 'full',
      allDaySlot: true,
      dayMaxEventRows: false,
      dayMaxEvents: false
    });
    expect(resolveAllDaySlotState(false, 'capped')).toEqual({
      mode: 'hidden',
      allDaySlot: false
    });
  });

  test('normalizes case/string inputs and rejects invalid allDaySlotMode values', () => {
    expect(normalizeAllDaySlotMode('  Hidden ')).toBe('hidden');
    expect(normalizeAllDaySlotMode('FULL')).toBe('full');
    expect(normalizeAllDaySlotMode('capped')).toBe('capped');
    expect(normalizeAllDaySlotMode('invalid')).toBeUndefined();
    expect(normalizeAllDaySlotMode(123)).toBeUndefined();

    expect(normalizeAllDaySlotBoolean('false')).toBe(false);
    expect(normalizeAllDaySlotBoolean(' TRUE ')).toBe(true);
    expect(normalizeAllDaySlotBoolean('yes')).toBeUndefined();

    // Invalid override falls back to base state instead of breaking or showing hidden row
    const globalHidden: FullCalendarSettings = {
      ...baseSettings,
      allDaySlot: false,
      allDaySlotMode: 'hidden'
    };
    const invalidOverride = resolveCalendarRenderConfig({}, globalHidden, {
      allDaySlotMode: 'bogus' as unknown as FullCalendarSettings['allDaySlotMode']
    });
    expect(invalidOverride.allDaySlot).toBe(false);
    expect(invalidOverride.allDaySlotMode).toBe('hidden');

    // Case-mismatched "Hidden" and string "false" still hide the strip
    const caseHidden = resolveCalendarRenderConfig({}, baseSettings, {
      allDaySlotMode: 'Hidden' as unknown as FullCalendarSettings['allDaySlotMode']
    });
    expect(caseHidden.allDaySlot).toBe(false);
    expect(caseHidden.allDaySlotMode).toBe('hidden');

    const stringFalse = resolveCalendarRenderConfig({}, baseSettings, {
      allDaySlot: 'false' as unknown as boolean
    });
    expect(stringFalse.allDaySlot).toBe(false);
    expect(stringFalse.allDaySlotMode).toBe('hidden');
  });

  test('reconciles workspace/base overrides when global is hidden', () => {
    const globalHidden = { allDaySlot: false, allDaySlotMode: 'hidden' as const };

    expect(reconcileAllDaySlotOverrides(globalHidden, { allDaySlotMode: 'full' })).toEqual({
      allDaySlot: true,
      allDaySlotMode: 'full'
    });
    expect(reconcileAllDaySlotOverrides(globalHidden, { allDaySlotMode: 'capped' })).toEqual({
      allDaySlot: true,
      allDaySlotMode: 'capped'
    });
    expect(reconcileAllDaySlotOverrides(globalHidden, { allDaySlot: true })).toEqual({
      allDaySlot: true,
      allDaySlotMode: 'capped'
    });

    // End-to-end: workspace config overrides global hidden inside resolveCalendarRenderConfig
    const resolved = resolveCalendarRenderConfig(
      { allDaySlotMode: 'full' },
      { ...baseSettings, allDaySlot: false, allDaySlotMode: 'hidden' }
    );
    expect(resolved.allDaySlot).toBe(true);
    expect(resolved.allDaySlotMode).toBe('full');
  });

  test('buildCalendarViews applies allDaySlotMode strictly to timeGrid views', () => {
    const cappedViews = buildCalendarViews({
      isNarrow: false,
      showResourceViews: false,
      allDaySlotMode: 'capped'
    });
    expect(cappedViews.timeGridWeek.dayMaxEventRows).toBe(true);
    expect(cappedViews.timeGridDay.dayMaxEventRows).toBe(true);
    expect(cappedViews.dayGridMultiWeek.dayMaxEventRows).toBeUndefined();

    const fullViews = buildCalendarViews({
      isNarrow: false,
      showResourceViews: false,
      allDaySlotMode: 'full'
    });
    expect(fullViews.timeGridWeek.dayMaxEventRows).toBe(false);
    expect(fullViews.timeGridWeek.dayMaxEvents).toBe(false);

    const hiddenViews = buildCalendarViews({
      isNarrow: false,
      showResourceViews: false,
      allDaySlotMode: 'hidden'
    });
    expect(hiddenViews.timeGridWeek.dayMaxEventRows).toBeUndefined();
    expect(hiddenViews.timeGridWeek.dayMaxEvents).toBeUndefined();

    const defaultViews = buildCalendarViews({
      isNarrow: false,
      showResourceViews: false
    });
    expect(defaultViews.timeGridWeek.dayMaxEventRows).toBe(true);
  });

  test('resolves legacy allDaySlot: false consistently across all resolver functions', () => {
    const legacyGlobal: FullCalendarSettings = {
      ...baseSettings,
      allDaySlot: false,
      allDaySlotMode: 'capped'
    };
    expect(resolveAllDaySlotState(legacyGlobal.allDaySlot, legacyGlobal.allDaySlotMode)).toEqual({
      mode: 'hidden',
      allDaySlot: false
    });
    expect(reconcileAllDaySlotOverrides({}, legacyGlobal)).toEqual({
      allDaySlot: false,
      allDaySlotMode: 'hidden'
    });
    const resolved = resolveCalendarRenderConfig({ ...legacyGlobal }, legacyGlobal);
    expect(resolved.allDaySlot).toBe(false);
    expect(resolved.allDaySlotMode).toBe('hidden');
  });

  test('reconciles 3-layer global -> workspace -> .base without flattening clobber', () => {
    expect(
      reconcileAllDaySlotLayers(
        { allDaySlot: true, allDaySlotMode: 'capped' },
        { allDaySlotMode: 'full' },
        { allDaySlot: false }
      )
    ).toEqual({
      allDaySlot: false,
      allDaySlotMode: 'hidden'
    });

    expect(
      reconcileAllDaySlotLayers(
        { allDaySlot: true, allDaySlotMode: 'capped' },
        { allDaySlotMode: 'hidden' },
        { allDaySlot: true }
      )
    ).toEqual({
      allDaySlot: true,
      allDaySlotMode: 'capped'
    });
  });

  test('mergeInheritedAllDaySlotFields preserves child overrides and defers bare true', () => {
    expect(
      mergeInheritedAllDaySlotFields({ allDaySlotMode: 'hidden' }, { allDaySlot: true })
    ).toEqual({
      allDaySlot: true,
      allDaySlotMode: 'capped'
    });
    expect(
      mergeInheritedAllDaySlotFields({ allDaySlotMode: 'full' }, { allDaySlot: false })
    ).toEqual({
      allDaySlot: false,
      allDaySlotMode: 'hidden'
    });
    const deferred = mergeInheritedAllDaySlotFields({}, { allDaySlot: true });
    expect(deferred).toEqual({ allDaySlot: true });
    expect(reconcileAllDaySlotLayers({ allDaySlotMode: 'full' }, deferred)).toEqual({
      allDaySlot: true,
      allDaySlotMode: 'full'
    });
  });

  test('property: resolveAllDaySlotState and reconcileAllDaySlotOverrides always agree', () => {
    const boolArb = fc.oneof(fc.boolean(), fc.constant(undefined));
    const modeArb = fc.oneof(
      fc.constantFrom<'capped' | 'full' | 'hidden'>('capped', 'full', 'hidden'),
      fc.constant(undefined)
    );
    fc.assert(
      fc.property(boolArb, modeArb, (allDaySlot, allDaySlotMode) => {
        const s = resolveAllDaySlotState(allDaySlot, allDaySlotMode);
        const r = reconcileAllDaySlotOverrides({}, { allDaySlot, allDaySlotMode });
        expect(s.mode).toBe(r.allDaySlotMode);
        expect(s.allDaySlot).toBe(r.allDaySlot);
      }),
      { numRuns: 200 }
    );
  });

  test('WorkspaceManager applies .base allDaySlot: false over workspace allDaySlotMode: full', () => {
    const settings: FullCalendarSettings = {
      ...baseSettings,
      allDaySlot: true,
      allDaySlotMode: 'capped',
      workspaces: [
        {
          id: 'ws-full',
          name: 'Full Workspace',
          visibleCalendars: [],
          allDaySlotMode: 'full'
        }
      ],
      activeWorkspace: 'ws-full'
    };
    const manager = new WorkspaceManager(settings);
    (
      manager as unknown as {
        cachedBasesData: { settings: Partial<FullCalendarSettings> } | null;
      }
    ).cachedBasesData = {
      settings: { allDaySlot: false }
    };

    const config = manager.getCalendarConfig();
    expect(config.allDaySlot).toBe(false);
    expect(config.allDaySlotMode).toBe('hidden');
  });
});
