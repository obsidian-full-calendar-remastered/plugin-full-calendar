import {
  DEFAULT_SETTINGS,
  type AgentSettings,
  type FullCalendarSettings,
  type WorkspaceSettings
} from '../../../types/settings';
import type { CalendarInfo } from '../../../types/calendar_settings';
import { deepClone } from '../../SettingsPersistence';
import { SettingsOps, applySettingsOperations, normalizeSettingsPath } from '../SettingsOperations';
import { SettingsValidationError } from '../SettingsDomainRules';

function createFixture(): FullCalendarSettings {
  const s = deepClone(DEFAULT_SETTINGS);
  s.calendarSources = [
    { id: 'cal-1', name: 'Work', type: 'local', directory: 'Work', color: '#ff0000' },
    { id: 'cal-2', name: 'Personal', type: 'local', directory: 'Personal', color: '#00ff00' }
  ] as CalendarInfo[];
  s.workspaces = [
    { id: 'ws-1', name: 'Focus', firstDay: 1 },
    { id: 'ws-2', name: 'Planning', weekNumbers: false }
  ] as WorkspaceSettings[];
  s.agent.managed = {
    gatewayUrl: 'https://gateway.example',
    planTier: 'pro',
    onboardingAcknowledged: true
  };
  return s;
}

describe('SettingsOperations', () => {
  it('supports dot-paths and tuple paths with literal dots in keys', () => {
    const initial = createFixture();
    const res = applySettingsOperations(initial, [
      SettingsOps.set('firstDay', 3),
      SettingsOps.set(['milestones', 'counters', 'created.total'], 42),
      SettingsOps.set(['keyboard', 'overrides', 'nav.today'], ['t'])
    ]);

    expect(res.changed).toBe(true);
    expect(res.state.firstDay).toBe(3);
    expect(res.state.milestones.counters['created.total']).toBe(42);
    expect(res.state.milestones.counters['created']).toBeUndefined();
    expect(res.state.keyboard.overrides['nav.today']).toEqual(['t']);
    expect(res.state.keyboard.overrides['nav']).toBeUndefined();
  });

  it('preserves exact reference identity for all untouched subtrees (structural sharing)', () => {
    const initial = createFixture();
    const res = applySettingsOperations(initial, [
      SettingsOps.set(['agent', 'model'], 'claude-3-7-sonnet')
    ]);

    expect(res.changed).toBe(true);
    expect(res.state).not.toBe(initial);
    expect(res.state.agent).not.toBe(initial.agent);
    expect(res.state.agent.model).toBe('claude-3-7-sonnet');
    expect(res.state.agent.endpointUrl).toBe(initial.agent.endpointUrl);
    // Untouched siblings preserve exact reference identity
    expect(res.state.agent.managed).toBe(initial.agent.managed);
    expect(res.state.calendarSources).toBe(initial.calendarSources);
    expect(res.state.workspaces).toBe(initial.workspaces);
    expect(res.state.activityWatch).toBe(initial.activityWatch);
    expect(res.state.businessHours).toBe(initial.businessHours);
  });

  it('is a strict no-op when setting identical values or patching a missing collection item', () => {
    const initial = createFixture();
    const res = applySettingsOperations(initial, [
      SettingsOps.set('firstDay', initial.firstDay),
      SettingsOps.set('initialView', deepClone(initial.initialView)),
      SettingsOps.patchById('calendarSources', 'does-not-exist', { name: 'Ghost' }),
      SettingsOps.removeById('workspaces', 'missing-ws')
    ]);

    expect(res.changed).toBe(false);
    expect(res.diffs).toHaveLength(0);
    expect(res.state).toBe(initial);
  });

  it('supports surgical collection-upsert, collection-patch, and collection-remove', () => {
    const initial = createFixture();
    const res = applySettingsOperations(initial, [
      SettingsOps.patchById<CalendarInfo>('calendarSources', 'cal-1', { color: '#123456' }),
      SettingsOps.upsertById<CalendarInfo>('calendarSources', {
        id: 'cal-3',
        name: 'Team',
        type: 'local',
        directory: 'Team',
        color: '#0000ff'
      }),
      SettingsOps.removeById('calendarSources', 'cal-2')
    ]);

    expect(res.changed).toBe(true);
    expect(res.state.calendarSources.map(s => s.id)).toEqual(['cal-1', 'cal-3']);
    expect(res.state.calendarSources[0].color).toBe('#123456');
    expect(res.state.calendarSources[0].name).toBe('Work');
  });

  it('computes 3-way diffRecord and diffKeyedCollection without touching concurrent siblings', () => {
    const baseline = {
      apiUrl: 'http://localhost:5600',
      autoSyncIntervalMins: 10,
      lastSyncTime: 100
    };
    const draft = { apiUrl: 'http://127.0.0.1:5600', autoSyncIntervalMins: 10, lastSyncTime: 100 };
    const live = { apiUrl: 'http://localhost:5600', autoSyncIntervalMins: 10, lastSyncTime: 999 };

    const ops = SettingsOps.diffRecord('activityWatch', baseline, draft);
    expect(ops).toEqual([SettingsOps.set(['activityWatch', 'apiUrl'], 'http://127.0.0.1:5600')]);

    const applied = applySettingsOperations({ activityWatch: live }, ops);
    expect(applied.state.activityWatch.apiUrl).toBe('http://127.0.0.1:5600');
    expect(applied.state.activityWatch.lastSyncTime).toBe(999);

    const baseCats = [
      { name: 'Work', color: '#111' },
      { name: 'Life', color: '#222' }
    ];
    const nextCats = [
      { name: 'Work', color: '#aaa' },
      { name: 'Health', color: '#333' }
    ];
    const catOps = SettingsOps.diffKeyedCollection('categorySettings', 'name', baseCats, nextCats);
    const liveCats = [...baseCats, { name: 'Concurrent', color: '#fff' }];
    const catApplied = applySettingsOperations({ categorySettings: liveCats }, catOps);
    expect(catApplied.state.categorySettings).toEqual([
      { name: 'Work', color: '#aaa' },
      { name: 'Health', color: '#333' },
      { name: 'Concurrent', color: '#fff' }
    ]);
  });

  it('fromPartialSettings patches nested fields surgically and replaces dateLinkNoteSource atomically', () => {
    const initial = createFixture();
    initial.dateLinkNoteSource = { kind: 'journal', journalId: 'work' };

    const ops = SettingsOps.fromPartialSettings(initial, {
      agent: { model: 'gpt-4o' } as AgentSettings,
      dateLinkNoteSource: { kind: 'auto' }
    });
    const res = applySettingsOperations(initial, ops);

    expect(res.state.agent.model).toBe('gpt-4o');
    expect(res.state.agent.endpointUrl).toBe(initial.agent.endpointUrl);
    expect(res.state.agent.managed).toBe(initial.agent.managed);
    // Atomic discriminated union replacement leaves no stale journalId
    expect(res.state.dateLinkNoteSource).toEqual({ kind: 'auto' });
    expect('journalId' in res.state.dateLinkNoteSource).toBe(false);
  });

  it('rejects empty and prototype-pollution path segments', () => {
    expect(() => normalizeSettingsPath('')).toThrow();
    expect(() => normalizeSettingsPath([])).toThrow();
    expect(() => normalizeSettingsPath('__proto__.polluted')).toThrow();
    expect(() => normalizeSettingsPath(['agent', 'constructor'])).toThrow();
    expect(() => normalizeSettingsPath(['prototype', 'x'])).toThrow();
  });

  it('rejects array-index traversal on set with SettingsValidationError', () => {
    const initial = createFixture();
    expect(() =>
      applySettingsOperations(initial, [SettingsOps.set(['calendarSources', '0', 'name'], 'Bad')])
    ).toThrow(SettingsValidationError);
  });

  it('preserves order on reorder and category rename via diffKeyedCollection and collection-reorder', () => {
    const baseCats = [
      { name: 'Work', color: '#111' },
      { name: 'Life', color: '#222' },
      { name: 'Health', color: '#333' }
    ];
    const reordered = [
      { name: 'Health', color: '#333' },
      { name: 'Work', color: '#111' },
      { name: 'Life', color: '#222' }
    ];
    const reorderOps = SettingsOps.diffKeyedCollection(
      'categorySettings',
      'name',
      baseCats,
      reordered
    );
    const reorderedState = applySettingsOperations({ categorySettings: baseCats }, reorderOps);
    expect(reorderedState.state.categorySettings.map(c => c.name)).toEqual([
      'Health',
      'Work',
      'Life'
    ]);

    const renamed = [
      { name: 'Work', color: '#111' },
      { name: 'Personal', color: '#222' },
      { name: 'Health', color: '#333' }
    ];
    const renameOps = SettingsOps.diffKeyedCollection(
      'categorySettings',
      'name',
      baseCats,
      renamed
    );
    const renamedState = applySettingsOperations({ categorySettings: baseCats }, renameOps);
    expect(renamedState.state.categorySettings).toEqual(renamed);

    const directReorder = applySettingsOperations({ categorySettings: baseCats }, [
      SettingsOps.reorderByKey('categorySettings', 'name', ['Life', 'Health', 'Work'])
    ]);
    expect(directReorder.state.categorySettings.map(c => c.name)).toEqual([
      'Life',
      'Health',
      'Work'
    ]);
  });

  it('fromPartialSettings unsets omitted keys in RECORD_MAP_PATHS such as keyboard.overrides', () => {
    const initial = createFixture();
    initial.keyboard = {
      ...initial.keyboard,
      overrides: {
        'nav.today': ['t'],
        'view.month': ['m']
      }
    };

    const ops = SettingsOps.fromPartialSettings(initial, {
      keyboard: {
        ...initial.keyboard,
        overrides: {}
      }
    });
    const res = applySettingsOperations(initial, ops);

    expect(res.changed).toBe(true);
    expect(res.state.keyboard.overrides).toEqual({});
  });

  it('collection-reorder preserves all items when duplicate keys exist', () => {
    const dupes = [
      { name: 'Work', color: '#111' },
      { name: 'Life', color: '#222' },
      { name: 'Work', color: '#333' }
    ];
    const res = applySettingsOperations({ categorySettings: dupes }, [
      SettingsOps.reorderByKey('categorySettings', 'name', ['Life', 'Work'])
    ]);
    expect(res.state.categorySettings).toEqual([
      { name: 'Life', color: '#222' },
      { name: 'Work', color: '#111' },
      { name: 'Work', color: '#333' }
    ]);
  });

  it('canonicalizes undefined patch entries into unsetKeys across JSON serialization', () => {
    const op = SettingsOps.patchRecord('sidebarConfig.collapsedModules', {
      agent: undefined,
      'up-next': true
    });
    const roundTripped = JSON.parse(JSON.stringify(op)) as typeof op;
    expect(roundTripped.kind).toBe('record-patch');
    if (roundTripped.kind === 'record-patch') {
      expect(roundTripped.unsetKeys).toContain('agent');
      expect(roundTripped.patch).toEqual({ 'up-next': true });
    }
  });

  it('throws SettingsValidationError on unsupported binary/function values and forbidden diff keys', () => {
    const initial = createFixture();
    expect(() =>
      applySettingsOperations(initial, [SettingsOps.set('firstDay', new Uint8Array([1, 2, 3]))])
    ).toThrow(/unsupported binary value/i);
    expect(() => applySettingsOperations(initial, [SettingsOps.set('firstDay', () => 1)])).toThrow(
      /unsupported function value/i
    );
    expect(() =>
      SettingsOps.diffRecord(
        'agent',
        {},
        JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown>
      )
    ).toThrow(/forbidden key/i);
  });
});
