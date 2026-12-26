import { DEFAULT_SETTINGS } from '../../../types/settings';
import type { CalendarInfo } from '../../../types/calendar_settings';
import { SettingsPersistence, deepClone } from '../../SettingsPersistence';
import { SettingsOps } from '../SettingsOperations';
import { SettingsValidationError, type SettingsImpactClassification } from '../SettingsInvariants';
import { SettingsStore } from '../SettingsStore';

function createMockPersistence(initialDisk: Record<string, unknown> | null) {
  let disk: unknown = initialDisk ? deepClone(initialDisk) : null;
  let exists = initialDisk !== null;
  let rawText = initialDisk ? JSON.stringify(initialDisk) : '';
  const onCorruptData = jest.fn();
  const saveRawData = jest.fn(async (data: unknown) => {
    disk = deepClone(data);
    exists = true;
    rawText = JSON.stringify(data);
  });

  const persistence = new SettingsPersistence({
    dataJsonPath: '.obsidian/plugins/full-calendar/data.json',
    backupPath: '.obsidian/plugins/full-calendar/data.json.corrupt.bak',
    loadRawData: async () => (disk === null ? null : deepClone(disk)),
    saveRawData,
    fileExists: async () => exists,
    readRawFile: async () => rawText,
    writeRawFile: async (_path, content) => {
      rawText = content;
    },
    onCorruptData
  });

  return {
    persistence,
    saveRawData,
    onCorruptData,
    getDisk: () => disk as Record<string, unknown> | null,
    setDisk: (next: unknown, fileExists = true, text = '') => {
      disk = next;
      exists = fileExists;
      rawText = text;
    }
  };
}

describe('SettingsStore & surgical SettingsPersistence.patch', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('surgically patches data.json while preserving unknown and concurrent keys on disk', async () => {
    const initial = {
      ...deepClone(DEFAULT_SETTINGS),
      timeFormat24h: false,
      futurePluginKey: { preserveMe: true }
    } as Record<string, unknown>;
    const mock = createMockPersistence(initial);
    const store = new SettingsStore(mock.persistence);
    await store.load();

    await store.patch([SettingsOps.set('timeFormat24h', true)]);

    expect(mock.saveRawData).toHaveBeenCalledTimes(1);
    const saved = mock.getDisk();
    expect(saved?.timeFormat24h).toBe(true);
    expect(saved?.futurePluginKey).toEqual({ preserveMe: true });
  });

  it('fails closed when data.json suddenly becomes corrupt/0-byte before a patch', async () => {
    const mock = createMockPersistence({ ...deepClone(DEFAULT_SETTINGS) });
    const store = new SettingsStore(mock.persistence);
    await store.load();

    // Simulate external truncation to corrupt/empty file on disk
    mock.setDisk(null, true, '{"broken":');
    const wrote = await mock.persistence.patch([SettingsOps.set('firstDay', 2)]);

    expect(wrote).toBe(false);
    expect(mock.onCorruptData).toHaveBeenCalledTimes(1);
    expect(mock.saveRawData).not.toHaveBeenCalled();
  });

  it('does not let a silent immediate save swallow pending debounced UI broadcast events (Bug D)', async () => {
    jest.useFakeTimers();
    const mock = createMockPersistence({ ...deepClone(DEFAULT_SETTINGS) });
    const broadcasts: SettingsImpactClassification[] = [];
    const store = new SettingsStore(mock.persistence, {
      onBroadcastUpdate: (_state, impact) => {
        broadcasts.push(impact);
      }
    });
    await store.load();

    // 1. User makes a debounced UI change to a cache-repopulate setting
    const debounced = store.patch([SettingsOps.set('displayTimezone', 'UTC')], {
      immediate: false,
      persist: 'normal',
      source: 'ui'
    });
    expect(broadcasts).toHaveLength(0);

    // 2. Background silent write fires immediately during the 500ms debounce window
    await store.patch([SettingsOps.set(['milestones', 'counters', 'created.total'], 5)], {
      immediate: true,
      persist: 'silent',
      source: 'background'
    });
    expect(broadcasts).toHaveLength(0);

    // 3. Debounce timer fires -> UI broadcast for displayTimezone MUST still run!
    jest.advanceTimersByTime(500);
    await debounced;

    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0].viewConfigChanged).toBe(true);
    expect(store.getSettings().displayTimezone).toBe('UTC');
    expect(store.getSettings().milestones.counters['created.total']).toBe(5);
  });

  it('does not trigger full EventCache repopulate on cosmetic calendar color/name or sidebar edits', async () => {
    const initial = deepClone(DEFAULT_SETTINGS);
    initial.calendarSources = [
      { id: 'c1', name: 'Work', type: 'local', directory: 'Work', color: '#ff0000' }
    ] as CalendarInfo[];
    const mock = createMockPersistence(initial as unknown as Record<string, unknown>);
    const broadcasts: SettingsImpactClassification[] = [];
    const store = new SettingsStore(mock.persistence, {
      onBroadcastUpdate: (_state, impact) => {
        broadcasts.push(impact);
      }
    });
    await store.load();

    await store.patch([SettingsOps.patchById('calendarSources', 'c1', { color: '#00ff00' })]);
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0].sourcesStructuralChanged).toBe(false);
    expect(broadcasts[0].sourcesCosmeticChanged).toBe(true);
    expect(broadcasts[0].viewConfigChanged).toBe(false);

    await store.patch([SettingsOps.set(['sidebarConfig', 'width'], 350)]);
    // sidebarConfig is silent-only chrome state -> no workspace broadcast
    expect(broadcasts).toHaveLength(1);

    await store.patch([SettingsOps.patchById('calendarSources', 'c1', { directory: 'Renamed' })]);
    expect(broadcasts).toHaveLength(2);
    expect(broadcasts[1].sourcesStructuralChanged).toBe(true);
    expect(broadcasts[1].viewConfigChanged).toBe(false);
  });

  it('validates invariants before committing and cleans up defaultCalendarId on removal', async () => {
    const initial = deepClone(DEFAULT_SETTINGS);
    initial.calendarSources = [
      { id: 'c1', name: 'Primary', type: 'local', directory: 'Primary', color: '#ff0000' }
    ] as CalendarInfo[];
    initial.defaultCalendarId = 'c1';
    const mock = createMockPersistence(initial as unknown as Record<string, unknown>);
    const store = new SettingsStore(mock.persistence);
    await store.load();

    await expect(
      store.patch([
        SettingsOps.set('slotMinTime', '18:00'),
        SettingsOps.set('slotMaxTime', '09:00')
      ])
    ).rejects.toThrow(SettingsValidationError);
    // State remains completely untouched after failed validation
    expect(store.getSettings().slotMinTime).toBe('00:00');
    expect(store.getSettings().slotMaxTime).toBe('24:00');

    await expect(
      store.patch([
        SettingsOps.set('weekends', false),
        SettingsOps.set('hiddenDays', [1, 2, 3, 4, 5])
      ])
    ).rejects.toThrow(SettingsValidationError);

    await store.patch([SettingsOps.removeById('calendarSources', 'c1')]);
    expect(store.getSettings().defaultCalendarId).toBeNull();
  });

  it('reloads external data.json changes surgically without rewriting disk', async () => {
    const mock = createMockPersistence({ ...deepClone(DEFAULT_SETTINGS), firstDay: 0 });
    const broadcasts: SettingsImpactClassification[] = [];
    const store = new SettingsStore(mock.persistence, {
      onBroadcastUpdate: (_state, impact) => {
        broadcasts.push(impact);
      }
    });
    await store.load();
    const initialSourcesRef = store.getSettings().calendarSources;

    // Simulate external Obsidian Sync edit to a cache-repopulate setting
    mock.setDisk({ ...deepClone(DEFAULT_SETTINGS), displayTimezone: 'Europe/Berlin' });
    const changed = await store.reloadFromExternal();

    expect(changed).toBe(true);
    expect(store.getSettings().displayTimezone).toBe('Europe/Berlin');
    expect(store.getSettings().calendarSources).toBe(initialSourcesRef);
    expect(mock.saveRawData).not.toHaveBeenCalled();
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0].viewConfigChanged).toBe(true);
  });

  it('freezes in-memory state to catch in-place mutations immediately', async () => {
    const mock = createMockPersistence({ ...deepClone(DEFAULT_SETTINGS) });
    const store = new SettingsStore(mock.persistence);
    await store.load();

    const state = store.getSettings();
    expect(Object.isFrozen(state)).toBe(true);
    expect(Object.isFrozen(state.calendarSources)).toBe(true);
    expect(Object.isFrozen(state.agent)).toBe(true);
    expect(() => {
      state.firstDay = 5;
    }).toThrow(TypeError);
  });

  it('repairs ID-less calendarSources while keeping it an Array and scrubs legacy googleAuth on load', async () => {
    const legacyDisk = {
      ...deepClone(DEFAULT_SETTINGS),
      googleAuth: { refreshToken: 'legacy-secret', accessToken: 'tok', expiryDate: 1 },
      calendarSources: [{ type: 'local', directory: 'Notes', color: '#ff0000' }]
    } as Record<string, unknown>;
    const mock = createMockPersistence(legacyDisk);
    const store = new SettingsStore(mock.persistence);
    await store.load();

    expect(Array.isArray(store.getSettings().calendarSources)).toBe(true);
    expect(store.getSettings().calendarSources).toHaveLength(1);
    expect(store.getSettings().calendarSources[0].id).toBeTruthy();
    expect('googleAuth' in (mock.getDisk() ?? {})).toBe(false);

    // Reloading again must NOT duplicate sources
    await store.load();
    expect(store.getSettings().calendarSources).toHaveLength(1);
  });

  it('cleans up orphaned calendar references across workspaces, activityWatch, and task backlog on removal', async () => {
    const initial = deepClone(DEFAULT_SETTINGS);
    initial.calendarSources = [
      { id: 'c1', name: 'Work', type: 'local', directory: 'Work', color: '#ff0000' }
    ] as CalendarInfo[];
    initial.defaultCalendarId = 'c1';
    initial.workspaces = [
      { id: 'ws1', name: 'Focus', defaultCalendarId: 'c1', visibleCalendars: ['c1'] }
    ];
    initial.activityWatch.targetCalendarId = 'c1';
    initial.taskBacklogLastProviderId = 'c1';
    initial.caldavTaskInboxLastCalendarId = 'c1';

    const mock = createMockPersistence(initial as unknown as Record<string, unknown>);
    const store = new SettingsStore(mock.persistence);
    await store.load();

    await store.patch([SettingsOps.removeById('calendarSources', 'c1')]);
    const next = store.getSettings();
    expect(next.defaultCalendarId).toBeNull();
    expect(next.workspaces[0].defaultCalendarId).toBeUndefined();
    expect(next.workspaces[0].visibleCalendars).toBeUndefined();
    expect(next.activityWatch.targetCalendarId).toBe('');
    expect(next.taskBacklogLastProviderId).toBe('');
    expect(next.caldavTaskInboxLastCalendarId).toBe('');
  });

  it('deeply redacts nested secrets in agent audit diffs', async () => {
    const mock = createMockPersistence({ ...deepClone(DEFAULT_SETTINGS) });
    const agentAudit = jest.fn();
    const store = new SettingsStore(mock.persistence, {
      onAgentMutationCommitted: agentAudit
    });
    await store.load();

    await store.patch(
      [
        SettingsOps.upsertById('calendarSources', {
          id: 'caldav_1',
          name: 'Private',
          type: 'caldav',
          url: 'https://cal.example',
          homeUrl: 'https://cal.example/home',
          username: 'alice',
          password: 'top-secret-password',
          color: '#123456'
        }),
        SettingsOps.set('agent', { ...deepClone(DEFAULT_SETTINGS.agent), apiKey: 'sk-nested' })
      ],
      { source: 'agent' }
    );

    expect(agentAudit).toHaveBeenCalledTimes(1);
    const serialized = JSON.stringify(agentAudit.mock.calls[0]);
    expect(serialized).not.toContain('top-secret-password');
    expect(serialized).not.toContain('sk-nested');
    expect(serialized).toContain('[REDACTED]');
  });

  it('flushes pending debounced ops on flushOnUnload()', async () => {
    jest.useFakeTimers();
    const mock = createMockPersistence({ ...deepClone(DEFAULT_SETTINGS) });
    const store = new SettingsStore(mock.persistence);
    await store.load();

    void store.patch([SettingsOps.set('weekNumbers', false)], { immediate: false });
    expect(mock.saveRawData).not.toHaveBeenCalled();

    const flushed = await store.flushOnUnload();
    expect(flushed).toBe(true);
    expect(mock.getDisk()?.weekNumbers).toBe(false);
  });

  it('fires onAgentMutationCommitted ONLY for source === "agent" and redacts secrets', async () => {
    const mock = createMockPersistence({ ...deepClone(DEFAULT_SETTINGS) });
    const agentAudit = jest.fn();
    const store = new SettingsStore(mock.persistence, {
      onAgentMutationCommitted: agentAudit
    });
    await store.load();

    await store.patch([SettingsOps.set('weekNumbers', false)], { source: 'ui' });
    await store.patch([SettingsOps.set('weekNumbers', true)], { source: 'api' });
    await store.patch([SettingsOps.set('lastSystemTimezone', 'UTC')], { source: 'background' });
    expect(agentAudit).not.toHaveBeenCalled();

    await store.patch(
      [
        SettingsOps.set('weekNumbers', false),
        SettingsOps.set(['agent', 'apiKey'], 'sk-super-secret')
      ],
      { source: 'agent' }
    );
    expect(agentAudit).toHaveBeenCalledTimes(1);
    const firstCall = agentAudit.mock.calls[0] as unknown[];
    const diffs = firstCall[0] as {
      path: string;
      segments: string[];
      before: unknown;
      after: unknown;
    }[];
    expect(diffs).toEqual([
      { path: 'weekNumbers', segments: ['weekNumbers'], before: true, after: false },
      { path: 'agent.apiKey', segments: ['agent', 'apiKey'], before: '', after: '[REDACTED]' }
    ]);
  });

  it('redacts bearer token record keys and URL userinfo in agent audit diffs', async () => {
    const mock = createMockPersistence({ ...deepClone(DEFAULT_SETTINGS) });
    const agentAudit = jest.fn();
    const store = new SettingsStore(mock.persistence, {
      onAgentMutationCommitted: agentAudit
    });
    await store.load();

    await store.patch(
      [
        SettingsOps.set(['apiTokens', 'ofc_secret_token_xyz'], {
          pluginId: 'ext',
          reason: 'r',
          requestedScopes: ['events:read'],
          grantedScopes: ['events:read'],
          grantedAt: 1
        }),
        SettingsOps.set(['agent', 'endpointUrl'], 'https://alice:hunter2@proxy.example/v1')
      ],
      { source: 'agent' }
    );

    expect(agentAudit).toHaveBeenCalledTimes(1);
    const serialized = JSON.stringify(agentAudit.mock.calls[0]);
    expect(serialized).not.toContain('ofc_secret_token_xyz');
    expect(serialized).not.toContain('hunter2');
    expect(serialized).toContain('[REDACTED_TOKEN]');
    expect(serialized).toContain('[REDACTED]@proxy.example');
  });

  it('folds multi-op net no-ops to changed: false with zero disk writes', async () => {
    const mock = createMockPersistence({ ...deepClone(DEFAULT_SETTINGS), firstDay: 0 });
    const store = new SettingsStore(mock.persistence);
    await store.load();

    const changed = await store.patch([
      SettingsOps.set('firstDay', 2),
      SettingsOps.set('firstDay', 0)
    ]);
    expect(changed).toBe(false);
    expect(mock.saveRawData).not.toHaveBeenCalled();
  });

  it('scrubs runtime agent.apiKey patches into secretStorage and clears deleted CalDAV secrets', async () => {
    const secrets: Record<string, string> = { 'fcr-caldav-pwd-caldav-1': 'old-pwd' };
    const prevApp = (window as unknown as { app?: unknown }).app;
    (window as unknown as { app: unknown }).app = {
      secretStorage: {
        getSecret: jest.fn((k: string) => secrets[k] ?? ''),
        setSecret: jest.fn((k: string, v: string) => {
          secrets[k] = v;
        })
      }
    };
    try {
      const initial = deepClone(DEFAULT_SETTINGS);
      initial.calendarSources = [
        {
          id: 'caldav_1',
          name: 'Work CalDAV',
          type: 'caldav',
          url: 'https://cal.example',
          homeUrl: 'https://cal.example/dav',
          username: 'alice',
          password: '',
          color: '#112233'
        }
      ] as CalendarInfo[];
      const mock = createMockPersistence(initial as unknown as Record<string, unknown>);
      const store = new SettingsStore(mock.persistence);
      await store.load();

      await store.patch([
        SettingsOps.set(['agent', 'apiKey'], 'sk-runtime-secret'),
        SettingsOps.removeById('calendarSources', 'caldav_1')
      ]);

      expect(secrets['fcr-agent-api-key']).toBe('sk-runtime-secret');
      expect(store.getSettings().agent.apiKey).toBe('');
      expect((mock.getDisk()?.agent as { apiKey?: string })?.apiKey).toBe('');
      expect(secrets['fcr-caldav-pwd-caldav-1']).toBe('');
    } finally {
      (window as unknown as { app?: unknown }).app = prevApp;
    }
  });
});
