import { TAbstractFile, TFile, TFolder, normalizePath } from 'obsidian';
import { parse } from 'yaml';
import { ObsidianInterface } from '../../ObsidianAdapter';
import { PluginState } from '../../core/PluginState';
import EventCache from '../../core/EventCache';
import { ProviderRegistry } from '../ProviderRegistry';
import { FullNoteProvider } from './FullNoteProvider';
import { CalendarProvider, CalendarProviderCapabilities } from '../Provider';
import { CalendarInfo, EventLocation, OFCEvent } from '../../types';
import { DEFAULT_SETTINGS, FullCalendarSettings } from '../../types/settings';
import FullCalendarPlugin from '../../main';
import { modifyFrontmatterString, parseFrontmatterWithFallback } from './frontmatter';
import { basenameFromEvent } from '../utils/noteUtils';

jest.mock('../../features/task-backlogs/TaskBacklogManager', () => ({
  TaskBacklogManager: jest.fn().mockImplementation(() => ({
    onload: jest.fn(),
    onunload: jest.fn(),
    getIsLoaded: jest.fn().mockReturnValue(false),
    refreshViews: jest.fn()
  }))
}));

jest.mock(
  'obsidian',
  () => {
    class MockTAbstractFile {
      name = '';
      path = '';
      parent: MockTFolder | null = null;
    }
    class MockTFile extends MockTAbstractFile {
      extension = 'md';
      get basename(): string {
        const dotIndex = this.name.lastIndexOf('.');
        return dotIndex >= 0 ? this.name.slice(0, dotIndex) : this.name;
      }
    }
    class MockTFolder extends MockTAbstractFile {
      children: MockTAbstractFile[] = [];
      isRootVal = false;
      isRoot(): boolean {
        return this.isRootVal;
      }
    }

    return {
      normalizePath: (p: string) => p.replace(/\\/g, '/').replace(/\/+/g, '/'),
      TAbstractFile: MockTAbstractFile,
      TFile: MockTFile,
      TFolder: MockTFolder,
      Notice: class {},
      Modal: class {},
      Component: class {},
      ItemView: class {},
      Plugin: class {},
      PluginSettingTab: class {},
      Setting: class {},
      MarkdownView: class {},
      Menu: class {},
      parseYaml: (s: string): Record<string, unknown> => {
        const parsed: unknown = parse(s);
        return typeof parsed === 'object' && parsed !== null
          ? (parsed as Record<string, unknown>)
          : {};
      }
    };
  },
  { virtual: true }
);

type VaultOp =
  | { op: 'create'; path: string }
  | { op: 'createFolder'; path: string }
  | { op: 'rewrite'; path: string }
  | { op: 'rename'; from: string; to: string }
  | { op: 'delete'; path: string };

class InMemoryNoteVault implements ObsidianInterface {
  public files = new Map<string, { file: TFile; content: string }>();
  public folders = new Set<string>(['', '/']);
  public ops: VaultOp[] = [];
  public beforeRewriteHook: ((file: TFile) => Promise<void> | void) | null = null;

  constructor(folderPaths: string[]) {
    for (const folder of folderPaths) {
      const normalized = normalizePath(folder).replace(/^\/+|\/+$/g, '');
      if (normalized) {
        this.folders.add(normalized);
      }
    }
  }

  private makeTFile(filePath: string): TFile {
    const file = new TFile();
    file.path = filePath;
    file.name = filePath.split('/').pop() || filePath;
    return file;
  }

  getAbstractFileByPath(targetPath: string): TAbstractFile | null {
    const norm = normalizePath(targetPath).replace(/^\/+|\/+$/g, '');
    const fileEntry = this.files.get(norm);
    if (fileEntry) {
      return fileEntry.file;
    }
    if (this.folders.has(norm) || norm === '') {
      const folder = new TFolder();
      folder.path = norm;
      folder.name = norm.split('/').pop() || '';
      folder.children = [];
      const prefix = norm ? `${norm}/` : '';
      for (const [fp, entry] of this.files.entries()) {
        if (!prefix || fp.startsWith(prefix)) {
          const rest = prefix ? fp.slice(prefix.length) : fp;
          if (!rest.includes('/')) {
            folder.children.push(entry.file);
          }
        }
      }
      return folder;
    }
    return null;
  }

  getFileByPath(targetPath: string): TFile | null {
    const norm = normalizePath(targetPath).replace(/^\/+|\/+$/g, '');
    return this.files.get(norm)?.file ?? null;
  }

  getMetadata(file: TFile) {
    const entry = this.files.get(file.path);
    if (!entry) return null;
    const match = entry.content.match(/^---\r?\n([\s\S]*?)\r?\n---(?=\r?\n|$)/);
    if (!match) return {};
    try {
      const parsed: unknown = parse(match[1]);
      return {
        frontmatter:
          typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {}
      };
    } catch {
      return {};
    }
  }

  waitForMetadata(file: TFile) {
    return Promise.resolve(this.getMetadata(file) || {});
  }

  read(file: TFile): Promise<string> {
    return Promise.resolve(this.files.get(file.path)?.content ?? '');
  }

  process<T>(file: TFile, func: (text: string) => T): Promise<T> {
    return Promise.resolve(func(this.files.get(file.path)?.content ?? ''));
  }

  create(targetPath: string, contents: string): Promise<TFile> {
    const norm = normalizePath(targetPath).replace(/^\/+|\/+$/g, '');
    if (this.files.has(norm)) {
      throw new Error(`File already exists: ${norm}`);
    }
    this.ops.push({ op: 'create', path: norm });
    const file = this.makeTFile(norm);
    this.files.set(norm, { file, content: contents });
    return Promise.resolve(file);
  }

  async rewrite<T>(
    file: TFile,
    rewriteFunc: (contents: string) => string | [string, T] | Promise<string> | Promise<[string, T]>
  ): Promise<T | void> {
    if (this.beforeRewriteHook) {
      await this.beforeRewriteHook(file);
    }
    this.ops.push({ op: 'rewrite', path: file.path });
    const entry = this.files.get(file.path);
    if (!entry) {
      throw new Error(`File not found for rewrite: ${file.path}`);
    }
    const result = await rewriteFunc(entry.content);
    if (Array.isArray(result)) {
      entry.content = result[0];
      return result[1];
    }
    entry.content = result;
  }

  rename(file: TFile, newPath: string): Promise<void> {
    const norm = normalizePath(newPath).replace(/^\/+|\/+$/g, '');
    if (this.files.has(norm)) {
      throw new Error(`Destination already exists: ${norm}`);
    }
    const oldPath = file.path;
    const entry = this.files.get(oldPath);
    if (!entry) {
      throw new Error(`File not found for rename: ${oldPath}`);
    }
    this.ops.push({ op: 'rename', from: oldPath, to: norm });
    this.files.delete(oldPath);
    file.path = norm;
    file.name = norm.split('/').pop() || norm;
    this.files.set(norm, entry);
    return Promise.resolve();
  }

  ensureFolderExists(folderPath: string): Promise<void> {
    const norm = normalizePath(folderPath).replace(/^\/+|\/+$/g, '');
    if (!norm) return Promise.resolve();
    const parts = norm.split('/').filter(Boolean);
    let current = '';
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      if (!this.folders.has(current)) {
        this.folders.add(current);
        this.ops.push({ op: 'createFolder', path: current });
      }
    }
    return Promise.resolve();
  }

  delete(file: TFile): Promise<void> {
    this.ops.push({ op: 'delete', path: file.path });
    this.files.delete(file.path);
    return Promise.resolve();
  }
}

const activeRegistries: ProviderRegistry[] = [];
const activeCaches: EventCache[] = [];

function setupEnvironment(
  vault: InMemoryNoteVault,
  sources: CalendarInfo[],
  extraSettings: Partial<FullCalendarSettings> = {}
) {
  const mockPlugin = {
    app: {
      workspace: {
        on: jest.fn(),
        off: jest.fn(),
        trigger: jest.fn()
      },
      vault: {
        getAbstractFileByPath: (p: string) => vault.getAbstractFileByPath(p)
      }
    }
  } as unknown as FullCalendarPlugin;

  PluginState.setPlugin(mockPlugin);
  PluginState.setSettings({
    ...DEFAULT_SETTINGS,
    ...extraSettings,
    calendarSources: sources
  });
  PluginState.setPersistData(jest.fn().mockResolvedValue(undefined));
  PluginState.setSaveSettings(jest.fn().mockResolvedValue(undefined));

  const cache = new EventCache(mockPlugin);
  const registry = new ProviderRegistry(mockPlugin);
  activeCaches.push(cache);
  activeRegistries.push(registry);
  PluginState.setCache(cache);
  PluginState.setProviderRegistry(registry);
  registry.setCache(cache);
  registry.updateSources(sources);

  const registryInstances = (
    registry as unknown as { instances: Map<string, CalendarProvider<unknown>> }
  ).instances;

  for (const source of sources) {
    if (source.type === 'local') {
      registryInstances.set(
        source.id,
        new FullNoteProvider(source, mockPlugin, vault) as unknown as CalendarProvider<unknown>
      );
    }
  }

  return { cache, registry, registryInstances, mockPlugin };
}

describe('FullNoteProvider in-place cross-calendar relocation (Issue #467)', () => {
  afterEach(() => {
    while (activeRegistries.length > 0) {
      activeRegistries.pop()?.stopListening();
    }
    while (activeCaches.length > 0) {
      activeCaches.pop()?.stopListening();
    }
    PluginState.clear();
  });

  it('preserves body, custom frontmatter, custom filename, and TFile identity when moving to a calendar with a template', async () => {
    const vault = new InMemoryNoteVault(['Calendar', 'Calendar/VIP Art', 'Calendar/Public Art']);
    const templateBody = [
      'tags: [[Social Media]]',
      '',
      '### Post to',
      '- [ ] Patreon',
      '- [ ] VIP',
      '- [ ] Bluesky',
      '',
      '### Description',
      ''
    ].join('\n');

    const originalNote = [
      '---',
      'title: "testo"',
      'allDay: true',
      'date: "2026-12-13"',
      'completed: false',
      'VIP Post: "2026-10-13"',
      'source: "https://patreon.com/posts/secret-art"',
      '# keep-yaml-comment',
      '---',
      'tags: [[Social Media]]',
      '',
      '### Post to',
      '- [x] Patreon',
      '- [x] VIP',
      '- [ ] Bluesky',
      '',
      '### Description',
      'This is a test.',
      '',
      '### Hashtags',
      'Patreon: #art #vip'
    ].join('\n');

    const originalFile = await vault.create('Calendar/VIP Art/2026-12-13 test.md', originalNote);
    vault.ops = [];

    const sources: CalendarInfo[] = [
      {
        id: 'cal_public',
        type: 'local',
        name: 'Public',
        directory: 'Calendar/Public Art',
        color: 'blue',
        template: templateBody
      },
      {
        id: 'cal_vip',
        type: 'local',
        name: 'VIP',
        directory: 'Calendar/VIP Art',
        color: 'green',
        template: templateBody
      }
    ];

    const { cache } = setupEnvironment(vault, sources);
    cache.reset();
    await cache.populate();

    const vipStored = cache.store.getEventsInCalendar('cal_vip')[0];
    expect(vipStored).toBeDefined();

    await cache.moveEventToCalendar(vipStored.id, 'cal_public', vipStored.event);

    expect(vault.ops).toEqual([
      {
        op: 'rename',
        from: 'Calendar/VIP Art/2026-12-13 test.md',
        to: 'Calendar/Public Art/2026-12-13 test.md'
      }
    ]);
    expect(vault.files.has('Calendar/VIP Art/2026-12-13 test.md')).toBe(false);
    const movedEntry = vault.files.get('Calendar/Public Art/2026-12-13 test.md');
    expect(movedEntry).toBeDefined();
    expect(movedEntry?.file).toBe(originalFile);
    expect(movedEntry?.content).toBe(originalNote);

    expect(cache.store.getEventsInCalendar('cal_vip')).toHaveLength(0);
    const publicStored = cache.store.getEventsInCalendar('cal_public');
    expect(publicStored).toHaveLength(1);
    expect(publicStored[0].event.uid).toBe('Calendar/Public Art/2026-12-13 test.md');
    expect(publicStored[0].location?.path).toBe('Calendar/Public Art/2026-12-13 test.md');
  });

  it('preserves body and custom frontmatter when moving to a Full Note calendar with no template', async () => {
    const vault = new InMemoryNoteVault(['Calendar/VIP Art', 'Calendar/Plain']);
    const originalNote = [
      '---',
      'title: "Meeting Notes"',
      'allDay: true',
      'date: "2026-12-14"',
      'project: "Alpha"',
      '---',
      '## Agenda',
      '- Critical architecture notes that must NOT be lost!'
    ].join('\n');

    await vault.create('Calendar/VIP Art/2026-12-14 Meeting Notes.md', originalNote);
    vault.ops = [];

    const sources: CalendarInfo[] = [
      {
        id: 'cal_vip',
        type: 'local',
        name: 'VIP',
        directory: 'Calendar/VIP Art',
        color: 'green',
        template: 'unused template'
      },
      {
        id: 'cal_plain',
        type: 'local',
        name: 'Plain',
        directory: 'Calendar/Plain',
        color: 'red',
        template: ''
      }
    ];

    const { cache } = setupEnvironment(vault, sources);
    cache.reset();
    await cache.populate();

    const vipStored = cache.store.getEventsInCalendar('cal_vip')[0];
    await cache.moveEventToCalendar(vipStored.id, 'cal_plain', vipStored.event);

    expect(vault.ops).toEqual([
      {
        op: 'rename',
        from: 'Calendar/VIP Art/2026-12-14 Meeting Notes.md',
        to: 'Calendar/Plain/2026-12-14 Meeting Notes.md'
      }
    ]);
    expect(vault.files.get('Calendar/Plain/2026-12-14 Meeting Notes.md')?.content).toBe(
      originalNote
    );
  });

  it('updates filename and frontmatter surgically when editing date, title, category, and timed state during move', async () => {
    const vault = new InMemoryNoteVault(['Calendar/VIP Art', 'Calendar/Public Art']);
    const originalNote = [
      '---',
      'title: "Draft Post"',
      'allDay: true',
      'date: "2026-12-13"',
      'customNote: "preserve-me"',
      '---',
      'Body content that must survive.'
    ].join('\n');

    await vault.create('Calendar/VIP Art/2026-12-13 Draft Post.md', originalNote);
    vault.ops = [];

    const sources: CalendarInfo[] = [
      {
        id: 'cal_vip',
        type: 'local',
        name: 'VIP',
        directory: 'Calendar/VIP Art',
        color: 'green'
      },
      {
        id: 'cal_public',
        type: 'local',
        name: 'Public',
        directory: 'Calendar/Public Art',
        color: 'blue',
        template: 'SHOULD NOT OVERWRITE'
      }
    ];

    const { cache } = setupEnvironment(vault, sources, {
      enableAdvancedCategorization: true,
      displayTimezone: 'UTC'
    });
    cache.reset();
    await cache.populate();

    const vipStored = cache.store.getEventsInCalendar('cal_vip')[0];
    const editedEvent: OFCEvent = {
      ...vipStored.event,
      title: 'Final Post',
      category: 'Social',
      type: 'single',
      date: '2026-12-20',
      allDay: false,
      startTime: '14:00',
      endTime: '15:00',
      timezone: 'UTC'
    };

    await cache.moveEventToCalendar(vipStored.id, 'cal_public', editedEvent);

    const expectedPath = 'Calendar/Public Art/2026-12-20 Social - Final Post.md';
    expect(vault.ops).toEqual([
      {
        op: 'rename',
        from: 'Calendar/VIP Art/2026-12-13 Draft Post.md',
        to: expectedPath
      },
      {
        op: 'rewrite',
        path: expectedPath
      }
    ]);

    const content = vault.files.get(expectedPath)?.content || '';
    expect(content).toContain('title: "Social - Final Post"');
    expect(content).toContain('date: "2026-12-20"');
    expect(content).toContain('startTime: "14:00"');
    expect(content).toContain('customNote: "preserve-me"');
    expect(content).toContain('Body content that must survive.');
    expect(content).not.toContain('SHOULD NOT OVERWRITE');
  });

  it('allocates a unique suffix on destination filename collision without overwriting existing notes', async () => {
    const vault = new InMemoryNoteVault(['Calendar/VIP Art', 'Calendar/Public Art']);
    const existingPublic = '---\ntitle: "Other"\ndate: "2026-12-13"\n---\nExisting Public Note';
    const vipNote = '---\ntitle: "testo"\ndate: "2026-12-13"\n---\nVIP Body';

    await vault.create('Calendar/Public Art/2026-12-13 test.md', existingPublic);
    await vault.create('Calendar/VIP Art/2026-12-13 test.md', vipNote);
    vault.ops = [];

    const sources: CalendarInfo[] = [
      {
        id: 'cal_vip',
        type: 'local',
        name: 'VIP',
        directory: 'Calendar/VIP Art',
        color: 'green'
      },
      {
        id: 'cal_public',
        type: 'local',
        name: 'Public',
        directory: 'Calendar/Public Art',
        color: 'blue'
      }
    ];

    const { cache } = setupEnvironment(vault, sources);
    cache.reset();
    await cache.populate();

    const vipStored = cache.store.getEventsInCalendar('cal_vip')[0];
    await cache.moveEventToCalendar(vipStored.id, 'cal_public', vipStored.event);

    expect(vault.files.get('Calendar/Public Art/2026-12-13 test.md')?.content).toBe(existingPublic);
    expect(vault.files.get('Calendar/Public Art/2026-12-13 test-_-_-1.md')?.content).toBe(vipNote);
    const moved = cache.store
      .getEventsInCalendar('cal_public')
      .find(e => e.event.title === 'testo');
    expect(moved?.event.uid).toBe('Calendar/Public Art/2026-12-13 test-_-_-1.md');
    expect(moved?.location?.path).toBe('Calendar/Public Art/2026-12-13 test-_-_-1.md');
  });

  it('does not self-collide or escalate -_-_-N suffixes when two Full Note calendars share the same directory', async () => {
    const vault = new InMemoryNoteVault(['Calendar/Shared']);
    const sharedNote = '---\ntitle: "Shared Note"\ndate: "2026-12-13"\n---\nShared Body';
    const suffixedNote = '---\ntitle: "Shared Note"\ndate: "2026-12-13"\n---\nSuffixed Body';
    await vault.create('Calendar/Shared/2026-12-13 Shared Note.md', sharedNote);
    await vault.create('Calendar/Shared/2026-12-13 Shared Note-_-_-1.md', suffixedNote);
    vault.ops = [];

    const sources: CalendarInfo[] = [
      {
        id: 'cal_a',
        type: 'local',
        name: 'Cal A',
        directory: 'Calendar/Shared',
        color: 'green'
      },
      {
        id: 'cal_b',
        type: 'local',
        name: 'Cal B',
        directory: 'Calendar/Shared',
        color: 'blue'
      }
    ];

    const { cache } = setupEnvironment(vault, sources);
    cache.reset();
    await cache.populate();

    const storedSuffixed = cache.store
      .getEventsInCalendar('cal_a')
      .find(e => e.location?.path.endsWith('-_-_-1.md'));
    expect(storedSuffixed).toBeDefined();
    if (!storedSuffixed) return;

    await cache.moveEventToCalendar(storedSuffixed.id, 'cal_b', storedSuffixed.event);

    expect(vault.ops).toEqual([]);
    expect(vault.files.has('Calendar/Shared/2026-12-13 Shared Note-_-_-1.md')).toBe(true);
    expect(vault.files.has('Calendar/Shared/2026-12-13 Shared Note-_-_-2.md')).toBe(false);
    expect(cache.store.getEventsInCalendar('cal_a')).toHaveLength(1);
    expect(cache.store.getEventsInCalendar('cal_b')).toHaveLength(2);
  });

  it('relocates recurring master and child overrides in-place, preserving bodies and updating child links on collision', async () => {
    const vault = new InMemoryNoteVault(['Calendar/VIP Art', 'Calendar/Public Art']);
    const existingMasterInDest =
      '---\ntitle: "Weekly Drop"\ntype: "recurring"\ndaysOfWeek: ["U"]\nstartRecur: "2026-11-01"\n---\nExisting Dest Master';
    const masterNote = [
      '---',
      'title: "Weekly Drop"',
      'type: "recurring"',
      'allDay: true',
      'daysOfWeek: ["U"]',
      'startRecur: "2026-12-01"',
      'skipDates: ["2026-12-06"]',
      'seriesTag: "patreon"',
      '---',
      'Master series notes & checklist!'
    ].join('\n');
    const childNote = [
      '---',
      'title: "Weekly Drop"',
      'allDay: true',
      'date: "2026-12-06"',
      'recurringEventId: "(Every U) Weekly Drop.md"',
      'episode: 42',
      '---',
      'Episode 42 draft body!'
    ].join('\n');

    await vault.create('Calendar/Public Art/(Every U) Weekly Drop.md', existingMasterInDest);
    await vault.create('Calendar/VIP Art/(Every U) Weekly Drop.md', masterNote);
    await vault.create('Calendar/VIP Art/2026-12-06 Weekly Drop.md', childNote);
    vault.ops = [];

    const sources: CalendarInfo[] = [
      {
        id: 'cal_vip',
        type: 'local',
        name: 'VIP',
        directory: 'Calendar/VIP Art',
        color: 'green'
      },
      {
        id: 'cal_public',
        type: 'local',
        name: 'Public',
        directory: 'Calendar/Public Art',
        color: 'blue',
        template: 'TEMPLATE BODY'
      }
    ];

    const { cache } = setupEnvironment(vault, sources);
    cache.reset();
    await cache.populate();

    const masterStored = cache.store
      .getEventsInCalendar('cal_vip')
      .find(e => e.event.type === 'recurring');
    expect(masterStored).toBeDefined();
    if (!masterStored) return;

    await cache.moveEventToCalendar(masterStored.id, 'cal_public', masterStored.event);

    expect(vault.ops.some(o => o.op === 'create' || o.op === 'delete')).toBe(false);

    const movedMaster = vault.files.get('Calendar/Public Art/(Every U) Weekly Drop-_-_-1.md');
    expect(movedMaster?.content).toContain('Master series notes & checklist!');
    expect(movedMaster?.content).toContain('seriesTag: "patreon"');
    expect(movedMaster?.content).not.toContain('TEMPLATE BODY');

    const movedChild = vault.files.get('Calendar/Public Art/2026-12-06 Weekly Drop.md');
    expect(movedChild?.content).toContain('Episode 42 draft body!');
    expect(movedChild?.content).toContain('episode: 42');
    expect(movedChild?.content).toContain('recurringEventId: "(Every U) Weekly Drop-_-_-1.md"');
    expect(movedChild?.content).not.toContain('TEMPLATE BODY');
  });

  it('detaches and relocates a single recurring child override in-place without losing its body', async () => {
    const vault = new InMemoryNoteVault(['Calendar/VIP Art', 'Calendar/Public Art']);
    const masterNote =
      '---\ntitle: "Weekly Drop"\ntype: "recurring"\ndaysOfWeek: ["U"]\nstartRecur: "2026-12-01"\nskipDates: ["2026-12-06"]\n---\nMaster Body';
    const childNote =
      '---\ntitle: "Weekly Drop"\nallDay: true\ndate: "2026-12-06"\nrecurringEventId: "(Every U) Weekly Drop.md"\nepisode: 7\n---\nChild Override Body';

    await vault.create('Calendar/VIP Art/(Every U) Weekly Drop.md', masterNote);
    await vault.create('Calendar/VIP Art/2026-12-06 Weekly Drop.md', childNote);
    vault.ops = [];

    const sources: CalendarInfo[] = [
      {
        id: 'cal_vip',
        type: 'local',
        name: 'VIP',
        directory: 'Calendar/VIP Art',
        color: 'green'
      },
      {
        id: 'cal_public',
        type: 'local',
        name: 'Public',
        directory: 'Calendar/Public Art',
        color: 'blue',
        template: 'TEMPLATE BODY'
      }
    ];

    const { cache } = setupEnvironment(vault, sources);
    cache.reset();
    await cache.populate();

    const childStored = cache.store
      .getEventsInCalendar('cal_vip')
      .find(e => e.event.type === 'single');
    expect(childStored).toBeDefined();
    if (!childStored) return;

    await cache.moveEventToCalendar(childStored.id, 'cal_public', childStored.event);

    expect(vault.ops.some(o => o.op === 'create' || o.op === 'delete')).toBe(false);
    const movedChild = vault.files.get('Calendar/Public Art/2026-12-06 Weekly Drop.md');
    expect(movedChild?.content).toContain('Child Override Body');
    expect(movedChild?.content).toContain('episode: 7');
    expect(movedChild?.content).not.toContain('recurringEventId');
    expect(movedChild?.content).not.toContain('TEMPLATE BODY');
  });

  it('relocates a downgraded recurring master in-place and promotes remaining children in source calendar', async () => {
    const vault = new InMemoryNoteVault(['Calendar/VIP Art', 'Calendar/Public Art']);
    const masterNote =
      '---\ntitle: "Weekly Drop"\ntype: "recurring"\nallDay: true\ndaysOfWeek: ["U"]\nstartRecur: "2026-12-01"\nskipDates: ["2026-12-06"]\n---\nMaster Body';
    const childNote =
      '---\ntitle: "Weekly Drop"\nallDay: true\ndate: "2026-12-06"\nrecurringEventId: "(Every U) Weekly Drop.md"\n---\nChild Body';

    await vault.create('Calendar/VIP Art/(Every U) Weekly Drop.md', masterNote);
    await vault.create('Calendar/VIP Art/2026-12-06 Weekly Drop.md', childNote);
    vault.ops = [];

    const sources: CalendarInfo[] = [
      {
        id: 'cal_vip',
        type: 'local',
        name: 'VIP',
        directory: 'Calendar/VIP Art',
        color: 'green'
      },
      {
        id: 'cal_public',
        type: 'local',
        name: 'Public',
        directory: 'Calendar/Public Art',
        color: 'blue',
        template: 'TEMPLATE BODY'
      }
    ];

    const { cache } = setupEnvironment(vault, sources);
    cache.reset();
    await cache.populate();

    const masterStored = cache.store
      .getEventsInCalendar('cal_vip')
      .find(e => e.event.type === 'recurring');
    expect(masterStored).toBeDefined();
    if (!masterStored) return;

    const downgraded: OFCEvent = {
      type: 'single',
      title: 'Weekly Drop',
      date: '2026-12-01',
      endDate: null,
      allDay: true
    };

    await cache.moveEventToCalendar(masterStored.id, 'cal_public', downgraded);

    expect(vault.ops.some(o => o.op === 'create' || o.op === 'delete')).toBe(false);
    const movedMaster = vault.files.get('Calendar/Public Art/2026-12-01 Weekly Drop.md');
    expect(movedMaster?.content).toContain('Master Body');
    expect(movedMaster?.content).not.toContain('type:');
    expect(movedMaster?.content).not.toContain('daysOfWeek');
    expect(movedMaster?.content).not.toContain('TEMPLATE BODY');

    const promotedChild = vault.files.get('Calendar/VIP Art/2026-12-06 Weekly Drop.md');
    expect(promotedChild?.content).toContain('Child Body');
    expect(promotedChild?.content).not.toContain('recurringEventId');
  });

  it('guards against concurrent vault file-watcher events during in-place relocation', async () => {
    const vault = new InMemoryNoteVault(['Calendar/VIP Art', 'Calendar/Public Art']);
    const originalNote = '---\ntitle: "Original"\ndate: "2026-12-13"\n---\nNote Body';
    await vault.create('Calendar/VIP Art/2026-12-13 Original.md', originalNote);

    const sources: CalendarInfo[] = [
      {
        id: 'cal_vip',
        type: 'local',
        name: 'VIP',
        directory: 'Calendar/VIP Art',
        color: 'green'
      },
      {
        id: 'cal_public',
        type: 'local',
        name: 'Public',
        directory: 'Calendar/Public Art',
        color: 'blue'
      }
    ];

    const { cache, registry } = setupEnvironment(vault, sources);
    cache.reset();
    await cache.populate();

    const vipStored = cache.store.getEventsInCalendar('cal_vip')[0];
    let watcherTriggeredMidMove = false;
    vault.beforeRewriteHook = async movedFile => {
      watcherTriggeredMidMove = true;
      await registry.handleFileDelete('Calendar/VIP Art/2026-12-13 Original.md');
      await registry.handleFileUpdate(movedFile);
    };

    await cache.moveEventToCalendar(vipStored.id, 'cal_public', {
      ...vipStored.event,
      title: 'Updated'
    });

    expect(watcherTriggeredMidMove).toBe(true);
    expect(cache.store.getEventsInCalendar('cal_vip')).toHaveLength(0);
    const publicEvents = cache.store.getEventsInCalendar('cal_public');
    expect(publicEvents).toHaveLength(1);
    expect(publicEvents[0].event.title).toBe('Updated');
  });

  it('rolls back file rename and cache state if frontmatter rewrite fails mid-relocation', async () => {
    const vault = new InMemoryNoteVault(['Calendar/VIP Art', 'Calendar/Public Art']);
    const originalNote = '---\ntitle: "Original"\ndate: "2026-12-13"\n---\nNote Body';
    await vault.create('Calendar/VIP Art/2026-12-13 Original.md', originalNote);

    const sources: CalendarInfo[] = [
      {
        id: 'cal_vip',
        type: 'local',
        name: 'VIP',
        directory: 'Calendar/VIP Art',
        color: 'green'
      },
      {
        id: 'cal_public',
        type: 'local',
        name: 'Public',
        directory: 'Calendar/Public Art',
        color: 'blue'
      }
    ];

    const { cache } = setupEnvironment(vault, sources);
    cache.reset();
    await cache.populate();

    const vipStored = cache.store.getEventsInCalendar('cal_vip')[0];
    vault.beforeRewriteHook = () => {
      throw new Error('Disk write error');
    };

    await expect(
      cache.moveEventToCalendar(vipStored.id, 'cal_public', {
        ...vipStored.event,
        title: 'Updated'
      })
    ).rejects.toThrow('Failed to move event');

    expect(vault.files.has('Calendar/VIP Art/2026-12-13 Original.md')).toBe(true);
    expect(vault.files.has('Calendar/Public Art/2026-12-13 Updated.md')).toBe(false);
    expect(cache.store.getEventsInCalendar('cal_vip')).toHaveLength(1);
    expect(cache.store.getEventsInCalendar('cal_public')).toHaveLength(0);
  });

  it('rolls back already-moved master and children if a subsequent child fails mid-series relocation', async () => {
    const vault = new InMemoryNoteVault(['Calendar/VIP Art', 'Calendar/Public Art']);
    const masterNote =
      '---\ntitle: "Weekly Drop"\ntype: "recurring"\ndaysOfWeek: ["U"]\nstartRecur: "2026-12-01"\nskipDates: ["2026-12-06","2026-12-13"]\n---\nMaster Body';
    const child1Note =
      '---\ntitle: "Weekly Drop"\ndate: "2026-12-06"\nrecurringEventId: "(Every U) Weekly Drop.md"\n---\nChild 1 Body';
    const child2Note =
      '---\ntitle: "Weekly Drop"\ndate: "2026-12-13"\nrecurringEventId: "(Every U) Weekly Drop.md"\n---\nChild 2 Body';

    await vault.create('Calendar/VIP Art/(Every U) Weekly Drop.md', masterNote);
    await vault.create('Calendar/VIP Art/2026-12-06 Weekly Drop.md', child1Note);
    await vault.create('Calendar/VIP Art/2026-12-13 Weekly Drop.md', child2Note);

    const sources: CalendarInfo[] = [
      {
        id: 'cal_vip',
        type: 'local',
        name: 'VIP',
        directory: 'Calendar/VIP Art',
        color: 'green'
      },
      {
        id: 'cal_public',
        type: 'local',
        name: 'Public',
        directory: 'Calendar/Public Art',
        color: 'blue'
      }
    ];

    const { cache } = setupEnvironment(vault, sources);
    cache.reset();
    await cache.populate();

    const masterStored = cache.store
      .getEventsInCalendar('cal_vip')
      .find(e => e.event.type === 'recurring');
    expect(masterStored).toBeDefined();
    if (!masterStored) return;

    const origRename = vault.rename.bind(vault);
    jest.spyOn(vault, 'rename').mockImplementation((file, newPath) => {
      if (file.path.endsWith('2026-12-13 Weekly Drop.md')) {
        return Promise.reject(new Error('Simulated child #2 disk failure'));
      }
      return origRename(file, newPath);
    });

    await expect(
      cache.moveEventToCalendar(masterStored.id, 'cal_public', masterStored.event)
    ).rejects.toThrow('Rolled back source series');

    expect(vault.files.has('Calendar/VIP Art/(Every U) Weekly Drop.md')).toBe(true);
    expect(vault.files.has('Calendar/VIP Art/2026-12-06 Weekly Drop.md')).toBe(true);
    expect(vault.files.has('Calendar/VIP Art/2026-12-13 Weekly Drop.md')).toBe(true);
    expect(vault.files.get('Calendar/Public Art/(Every U) Weekly Drop.md')).toBeUndefined();
    expect(vault.files.get('Calendar/Public Art/2026-12-06 Weekly Drop.md')).toBeUndefined();
    expect(vault.files.get('Calendar/Public Art/2026-12-13 Weekly Drop.md')).toBeUndefined();

    expect(cache.store.getEventsInCalendar('cal_vip')).toHaveLength(3);
    expect(cache.store.getEventsInCalendar('cal_public')).toHaveLength(0);
  });

  it('rolls back already-moved master and children cleanly even when destination had a master collision', async () => {
    const vault = new InMemoryNoteVault(['Calendar/VIP Art', 'Calendar/Public Art']);
    const existingDestMaster =
      '---\ntitle: "Weekly Drop"\ntype: "recurring"\ndaysOfWeek: ["U"]\nstartRecur: "2026-11-01"\n---\nExisting Dest Master';
    const masterNote =
      '---\ntitle: "Weekly Drop"\ntype: "recurring"\ndaysOfWeek: ["U"]\nstartRecur: "2026-12-01"\nskipDates: ["2026-12-06","2026-12-13"]\n---\nMaster Body';
    const child1Note =
      '---\ntitle: "Weekly Drop"\ndate: "2026-12-06"\nrecurringEventId: "(Every U) Weekly Drop.md"\n---\nChild 1 Body';
    const child2Note =
      '---\ntitle: "Weekly Drop"\ndate: "2026-12-13"\nrecurringEventId: "(Every U) Weekly Drop.md"\n---\nChild 2 Body';

    await vault.create('Calendar/Public Art/(Every U) Weekly Drop.md', existingDestMaster);
    await vault.create('Calendar/VIP Art/(Every U) Weekly Drop.md', masterNote);
    await vault.create('Calendar/VIP Art/2026-12-06 Weekly Drop.md', child1Note);
    await vault.create('Calendar/VIP Art/2026-12-13 Weekly Drop.md', child2Note);

    const sources: CalendarInfo[] = [
      {
        id: 'cal_vip',
        type: 'local',
        name: 'VIP',
        directory: 'Calendar/VIP Art',
        color: 'green'
      },
      {
        id: 'cal_public',
        type: 'local',
        name: 'Public',
        directory: 'Calendar/Public Art',
        color: 'blue'
      }
    ];

    const { cache } = setupEnvironment(vault, sources);
    cache.reset();
    await cache.populate();

    const masterStored = cache.store
      .getEventsInCalendar('cal_vip')
      .find(e => e.event.type === 'recurring');
    expect(masterStored).toBeDefined();
    if (!masterStored) return;

    const origRename = vault.rename.bind(vault);
    jest.spyOn(vault, 'rename').mockImplementation((file, newPath) => {
      if (file.path.endsWith('2026-12-13 Weekly Drop.md')) {
        return Promise.reject(new Error('Simulated child #2 disk failure'));
      }
      return origRename(file, newPath);
    });

    await expect(
      cache.moveEventToCalendar(masterStored.id, 'cal_public', masterStored.event)
    ).rejects.toThrow('Rolled back source series');

    expect(vault.files.has('Calendar/VIP Art/(Every U) Weekly Drop.md')).toBe(true);
    expect(vault.files.get('Calendar/VIP Art/2026-12-06 Weekly Drop.md')?.content).toContain(
      'recurringEventId: "(Every U) Weekly Drop.md"'
    );
    expect(vault.files.get('Calendar/VIP Art/2026-12-13 Weekly Drop.md')?.content).toContain(
      'recurringEventId: "(Every U) Weekly Drop.md"'
    );
    expect(vault.files.get('Calendar/Public Art/(Every U) Weekly Drop-_-_-1.md')).toBeUndefined();
    expect(vault.files.get('Calendar/Public Art/2026-12-06 Weekly Drop.md')).toBeUndefined();

    expect(cache.store.getEventsInCalendar('cal_vip')).toHaveLength(3);
    expect(cache.store.getEventsInCalendar('cal_public')).toHaveLength(1);
  });

  it('falls back to create + delete when moving from FullNoteProvider to a non-relocatable provider', async () => {
    const vault = new InMemoryNoteVault(['Calendar/VIP Art']);
    const originalNote = '---\ntitle: "Cross Provider"\ndate: "2026-12-13"\n---\nBody';
    await vault.create('Calendar/VIP Art/2026-12-13 Cross Provider.md', originalNote);
    vault.ops = [];

    const remoteCreate = jest.fn((event: OFCEvent): Promise<[OFCEvent, EventLocation | null]> =>
      Promise.resolve([{ ...event, uid: 'remote-uid-1' }, null])
    );
    const remoteProvider: CalendarProvider<unknown> = {
      type: 'google',
      displayName: 'Google',
      isRemote: true,
      loadPriority: 120,
      getCapabilities: (): CalendarProviderCapabilities => ({
        canCreate: true,
        canEdit: true,
        canDelete: true
      }),
      getEventHandle: (e: OFCEvent) => (e.uid ? { persistentId: e.uid } : null),
      getEvents: () => Promise.resolve([]),
      createEvent: remoteCreate,
      updateEvent: () => Promise.resolve(null),
      deleteEvent: () => Promise.resolve(),
      createInstanceOverride: () => Promise.reject(new Error('unused')),
      getConfigurationComponent: () => (() => null) as never,
      getSettingsRowComponent: () => (() => null) as never
    };

    const sources: CalendarInfo[] = [
      {
        id: 'cal_vip',
        type: 'local',
        name: 'VIP',
        directory: 'Calendar/VIP Art',
        color: 'green'
      },
      {
        id: 'cal_remote',
        type: 'google',
        name: 'Remote',
        color: 'blue'
      } as CalendarInfo
    ];

    const { cache, registry, registryInstances } = setupEnvironment(vault, sources);
    registryInstances.set('cal_remote', remoteProvider);
    cache.reset();
    await cache.populate();

    expect(registry.canRelocateBetweenProviders('cal_vip', 'cal_remote')).toBe(false);

    const vipStored = cache.store.getEventsInCalendar('cal_vip')[0];
    await cache.moveEventToCalendar(vipStored.id, 'cal_remote', vipStored.event);

    expect(remoteCreate).toHaveBeenCalledTimes(1);
    expect(vault.ops).toEqual([
      {
        op: 'delete',
        path: 'Calendar/VIP Art/2026-12-13 Cross Provider.md'
      }
    ]);
    expect(cache.store.getEventsInCalendar('cal_vip')).toHaveLength(0);
    expect(cache.store.getEventsInCalendar('cal_remote')).toHaveLength(1);
  });

  it('performs zero frontmatter rewrites for EditEvent-shaped single task move while preserving blank lines, id, url, endReminder, and eventId', async () => {
    const vault = new InMemoryNoteVault(['Calendar/VIP Art', 'Calendar/Public Art']);
    const originalNote = [
      '---',
      'title: "Task Note"',
      'date: "2026-12-13"',
      'allDay: true',
      'completed: false',
      'id: "post-0042"',
      'url: "https://example.com/post"',
      'endReminder: true',
      '---',
      '',
      'Lead paragraph after intentional blank line.',
      '',
      'Body text.'
    ].join('\n');

    await vault.create('Calendar/VIP Art/Custom Task Name.md', originalNote);
    vault.ops = [];

    const sources: CalendarInfo[] = [
      { id: 'cal_vip', type: 'local', name: 'VIP', directory: 'Calendar/VIP Art', color: 'green' },
      {
        id: 'cal_public',
        type: 'local',
        name: 'Public',
        directory: 'Calendar/Public Art',
        color: 'blue'
      }
    ];
    const { cache } = setupEnvironment(vault, sources);
    cache.reset();
    await cache.populate();

    const vipStored = cache.store.getEventsInCalendar('cal_vip')[0];
    // Simulate EditEvent.tsx submit shape for a single task (isTask omitted, pass-through CommonSchema preserved)
    const editModalPayload: OFCEvent = {
      type: 'single',
      title: 'Task Note',
      date: '2026-12-13',
      endDate: null,
      allDay: true,
      completed: false,
      url: 'https://example.com/post',
      endReminder: true
    };

    await cache.moveEventToCalendar(vipStored.id, 'cal_public', editModalPayload);

    expect(vault.ops.filter(o => o.op === 'rewrite')).toHaveLength(0);
    expect(vault.ops.filter(o => o.op === 'rename')).toHaveLength(1);
    const movedEntry = vault.files.get('Calendar/Public Art/Custom Task Name.md');
    expect(movedEntry?.content).toBe(originalNote);

    const movedStored = cache.store.getEventsInCalendar('cal_public')[0];
    expect(movedStored.id).toBe(vipStored.id);
    expect(movedStored.event.url).toBe('https://example.com/post');
    expect(movedStored.event.endReminder).toBe(true);
    expect(movedStored.event.id).toBe('post-0042');
    expect(movedStored.event.isTask).toBe(true);
    expect(movedEntry?.content).toContain('id: "post-0042"');
  });

  it('handles inferred due-date tasks cleanly across pure move, date edit, and uncheck Task', async () => {
    const vault = new InMemoryNoteVault(['Calendar/VIP Art', 'Calendar/Public Art']);
    const originalNote = [
      '---',
      'title: "Pay Rent"',
      'due: "2026-12-13"',
      'allDay: true',
      '---',
      '',
      'Rent body.'
    ].join('\n');

    await vault.create('Calendar/VIP Art/Pay Rent.md', originalNote);
    vault.ops = [];

    const sources: CalendarInfo[] = [
      { id: 'cal_vip', type: 'local', name: 'VIP', directory: 'Calendar/VIP Art', color: 'green' },
      {
        id: 'cal_public',
        type: 'local',
        name: 'Public',
        directory: 'Calendar/Public Art',
        color: 'blue'
      }
    ];
    const { cache, registryInstances } = setupEnvironment(vault, sources);
    cache.reset();
    await cache.populate();

    const vipStored = cache.store.getEventsInCalendar('cal_vip')[0];
    // 1. Pure move with EditEvent-shaped payload (isTask: undefined, completed: false) -> 0 rewrites
    await cache.moveEventToCalendar(vipStored.id, 'cal_public', {
      type: 'single',
      title: 'Pay Rent',
      date: '2026-12-13',
      endDate: null,
      allDay: true,
      completed: false
    });
    expect(vault.ops.filter(o => o.op === 'rewrite')).toHaveLength(0);
    expect(vault.files.get('Calendar/Public Art/Pay Rent.md')?.content).toBe(originalNote);

    // 2. Move back to VIP while changing date -> writes date and clears stale due alias
    await cache.moveEventToCalendar(vipStored.id, 'cal_vip', {
      type: 'single',
      title: 'Pay Rent',
      date: '2026-12-20',
      endDate: null,
      allDay: true,
      completed: false
    });
    const afterDateChange =
      vault.files.get('Calendar/VIP Art/2026-12-20 Pay Rent.md')?.content || '';
    const fmAfterDate = parseFrontmatterWithFallback(afterDateChange);
    expect(fmAfterDate?.date).toBe('2026-12-20');
    expect(fmAfterDate?.due).toBeUndefined();
    expect(afterDateChange).toContain('---\n\nRent body.');

    // 3. Seed another due-only note and uncheck Task during move -> clears due/task/completed and writes date
    await vault.create(
      'Calendar/VIP Art/Uncheck Due.md',
      '---\ntitle: "Uncheck Due"\ndue: "2026-12-15"\ntask: true\nallDay: true\n---\n\nKeep me.'
    );
    const vipProvider = registryInstances.get('cal_vip') as unknown as FullNoteProvider;
    const dueFile = vault.getFileByPath('Calendar/VIP Art/Uncheck Due.md')!;
    const dueEvents = await vipProvider.getEventsInFile(dueFile);
    await cache.syncFile(
      dueFile,
      dueEvents.map(([event, location]) => ({ event, location, calendarId: 'cal_vip' })),
      ['cal_vip']
    );
    const dueStored = cache.store
      .getEventsInCalendar('cal_vip')
      .find(e => e.location?.path === 'Calendar/VIP Art/Uncheck Due.md')!;

    await cache.moveEventToCalendar(dueStored.id, 'cal_public', {
      type: 'single',
      title: 'Uncheck Due',
      date: '2026-12-15',
      endDate: null,
      allDay: true,
      completed: null
    });

    const movedUncheckedFile = vault.getFileByPath('Calendar/Public Art/Uncheck Due.md')!;
    const fmUnchecked = parseFrontmatterWithFallback(
      vault.files.get(movedUncheckedFile.path)?.content || ''
    );
    expect(fmUnchecked?.date).toBe('2026-12-15');
    expect(fmUnchecked?.due).toBeUndefined();
    expect(fmUnchecked?.task).toBeUndefined();
    expect(fmUnchecked?.isTask).toBeUndefined();
    expect(fmUnchecked?.completed).toBeUndefined();

    const reloaded = await vipProvider.getEventsInFile(movedUncheckedFile);
    expect(reloaded[0][0].isTask).toBeUndefined();
  });

  it('restores exact custom master filename and gap-suffixed filename on mid-series rollback', async () => {
    const vault = new InMemoryNoteVault(['Calendar/VIP Art', 'Calendar/Public Art']);
    const masterNote =
      '---\ntitle: "Weekly Drop"\ntype: "recurring"\ndaysOfWeek: ["U"]\nstartRecur: "2026-12-01"\nskipDates: ["2026-12-06","2026-12-13"]\n---\nMaster Body';
    const child1Note =
      '---\ntitle: "Weekly Drop"\ndate: "2026-12-06"\nrecurringEventId: "VIP Schedule.md"\n---\nChild 1';
    const child2Note =
      '---\ntitle: "Weekly Drop"\ndate: "2026-12-13"\nrecurringEventId: "VIP Schedule.md"\n---\nChild 2';

    await vault.create('Calendar/VIP Art/VIP Schedule.md', masterNote);
    await vault.create('Calendar/VIP Art/2026-12-06 Weekly Drop.md', child1Note);
    await vault.create('Calendar/VIP Art/2026-12-13 Weekly Drop.md', child2Note);

    const sources: CalendarInfo[] = [
      { id: 'cal_vip', type: 'local', name: 'VIP', directory: 'Calendar/VIP Art', color: 'green' },
      {
        id: 'cal_public',
        type: 'local',
        name: 'Public',
        directory: 'Calendar/Public Art',
        color: 'blue'
      }
    ];
    const { cache } = setupEnvironment(vault, sources);
    cache.reset();
    await cache.populate();

    const masterStored = cache.store
      .getEventsInCalendar('cal_vip')
      .find(e => e.event.type === 'recurring')!;

    const origRename = vault.rename.bind(vault);
    jest.spyOn(vault, 'rename').mockImplementation((file, newPath) => {
      if (file.path.endsWith('2026-12-13 Weekly Drop.md')) {
        return Promise.reject(new Error('Simulated child #2 failure'));
      }
      return origRename(file, newPath);
    });

    await expect(
      cache.moveEventToCalendar(masterStored.id, 'cal_public', {
        ...masterStored.event,
        title: 'Public Schedule'
      })
    ).rejects.toThrow('Rolled back source series');

    expect(vault.files.has('Calendar/VIP Art/VIP Schedule.md')).toBe(true);
    expect(vault.files.get('Calendar/VIP Art/2026-12-06 Weekly Drop.md')?.content).toContain(
      'recurringEventId: "VIP Schedule.md"'
    );
    expect(vault.files.get('Calendar/VIP Art/2026-12-13 Weekly Drop.md')?.content).toContain(
      'recurringEventId: "VIP Schedule.md"'
    );
    expect(cache.store.getEventDetails(masterStored.id)?.location?.path).toBe(
      'Calendar/VIP Art/VIP Schedule.md'
    );
  });

  it('does not evict colliding destination IdentifierMapManager entries during optimistic put or rollback', async () => {
    const vault = new InMemoryNoteVault(['Calendar/VIP Art', 'Calendar/Public Art']);
    await vault.create(
      'Calendar/Public Art/2026-12-13 testo.md',
      '---\ntitle: "testo"\ndate: "2026-12-13"\nallDay: true\n---\nExisting Dest'
    );
    await vault.create(
      'Calendar/VIP Art/2026-12-13 testo.md',
      '---\ntitle: "testo"\ndate: "2026-12-13"\nallDay: true\n---\nSource Note'
    );

    const sources: CalendarInfo[] = [
      { id: 'cal_vip', type: 'local', name: 'VIP', directory: 'Calendar/VIP Art', color: 'green' },
      {
        id: 'cal_public',
        type: 'local',
        name: 'Public',
        directory: 'Calendar/Public Art',
        color: 'blue'
      }
    ];
    const { cache } = setupEnvironment(vault, sources);
    cache.reset();
    await cache.populate();

    const existingDest = cache.store.getEventsInCalendar('cal_public')[0];
    const movingSource = cache.store.getEventsInCalendar('cal_vip')[0];

    await cache.moveEventToCalendar(movingSource.id, 'cal_public', movingSource.event);

    expect(await cache.getSessionId('cal_public::Calendar/Public Art/2026-12-13 testo.md')).toBe(
      existingDest.id
    );
    expect(
      await cache.getSessionId('cal_public::Calendar/Public Art/2026-12-13 testo-_-_-1.md')
    ).toBe(movingSource.id);
  });

  it('flushes authoritative location/uid update to subscribers and keeps store consistent when MetadataCache lags behind rewrite', async () => {
    const vault = new InMemoryNoteVault(['Calendar/VIP Art', 'Calendar/Public Art']);
    await vault.create(
      'Calendar/VIP Art/2026-12-13 Draft.md',
      '---\ntitle: "Draft"\ndate: "2026-12-13"\nallDay: true\n---\nBody'
    );

    const sources: CalendarInfo[] = [
      { id: 'cal_vip', type: 'local', name: 'VIP', directory: 'Calendar/VIP Art', color: 'green' },
      {
        id: 'cal_public',
        type: 'local',
        name: 'Public',
        directory: 'Calendar/Public Art',
        color: 'blue'
      }
    ];
    const { cache, registry } = setupEnvironment(vault, sources);
    cache.reset();
    await cache.populate();

    const vipStored = cache.store.getEventsInCalendar('cal_vip')[0];
    const updateCalls: Array<{
      pathFromStore: string | undefined;
      calendars?: string[];
    }> = [];

    cache.on('update', info => {
      if (info.type !== 'events') return;
      const firstAdded = info.toAdd[0];
      const pathFromStore = firstAdded
        ? cache.store.getEventDetails(firstAdded.id)?.location?.path
        : undefined;
      updateCalls.push({ pathFromStore, calendars: info.affectedCalendars });
    });

    await cache.moveEventToCalendar(vipStored.id, 'cal_public', {
      ...vipStored.event,
      title: 'Final'
    });

    const lastUpdate = updateCalls[updateCalls.length - 1];
    expect(lastUpdate?.pathFromStore).toBe('Calendar/Public Art/2026-12-13 Final.md');
    expect(lastUpdate?.calendars).toEqual(['cal_vip', 'cal_public']);

    // Simulate stale MetadataCache returning "Draft" when handleFileUpdate runs after move+rewrite
    const movedFile = vault.getFileByPath('Calendar/Public Art/2026-12-13 Final.md')!;
    jest.spyOn(vault, 'getMetadata').mockReturnValue({
      frontmatter: { title: 'Draft', date: '2026-12-13', allDay: true }
    });
    await registry.handleFileUpdate(movedFile);

    expect(cache.getEventById(vipStored.id)?.title).toBe('Final');
  });

  it('prevents delayed handleFileDelete(oldPath) from wiping rolled-back file and supports same-calendar moveEventToCalendar on recurring master', async () => {
    const vault = new InMemoryNoteVault(['Calendar/VIP Art', 'Calendar/Public Art']);
    const masterNote =
      '---\ntitle: "Weekly Drop"\ntype: "recurring"\ndaysOfWeek: ["U"]\nstartRecur: "2026-12-01"\n---\nMaster Body';
    await vault.create('Calendar/VIP Art/(Every U) Weekly Drop.md', masterNote);

    const sources: CalendarInfo[] = [
      { id: 'cal_vip', type: 'local', name: 'VIP', directory: 'Calendar/VIP Art', color: 'green' },
      {
        id: 'cal_public',
        type: 'local',
        name: 'Public',
        directory: 'Calendar/Public Art',
        color: 'blue'
      }
    ];
    const { cache, registry } = setupEnvironment(vault, sources);
    cache.reset();
    await cache.populate();

    const masterStored = cache.store.getEventsInCalendar('cal_vip')[0];

    // Delayed handleFileDelete when file still exists on disk at that path must be a no-op
    await registry.handleFileDelete('Calendar/VIP Art/(Every U) Weekly Drop.md');
    expect(cache.store.getEventsInCalendar('cal_vip')).toHaveLength(1);

    // Same-calendar moveEventToCalendar updates in place without template overwrite or delete
    vault.ops = [];
    await cache.moveEventToCalendar(masterStored.id, 'cal_vip', {
      ...masterStored.event,
      title: 'Weekly Drop Updated'
    });
    expect(vault.ops.some(o => o.op === 'delete')).toBe(false);
    expect(vault.ops.some(o => o.op === 'create')).toBe(false);
    expect(vault.files.get('Calendar/VIP Art/(Every U) Weekly Drop Updated.md')?.content).toContain(
      'Master Body'
    );
  });

  it('sanitizes rrule BYHOUR colons, handles BOM/trailing-space fences, safely escapes interior quotes, and creates missing folders', async () => {
    const rruleEvent: OFCEvent = {
      type: 'rrule',
      title: '"Project X" vs "Project Y"',
      startDate: '2026-12-13',
      endDate: null,
      allDay: false,
      startTime: '09:30',
      endTime: '10:30',
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=30',
      skipDates: []
    };
    const generatedBase = basenameFromEvent(rruleEvent, {});
    expect(generatedBase).not.toContain(':');

    const bomPage = '\uFEFF---  \ntitle: "Old"\ndate: "2026-12-13"\n---  \n\nBody text';
    const modifiedBom = modifyFrontmatterString(bomPage, {
      title: '"Project X" vs "Project Y"'
    });
    expect(modifiedBom.startsWith('\uFEFF---\n')).toBe(true);
    expect(modifiedBom.match(/^\uFEFF?---$/gm)).toHaveLength(2);
    expect(modifiedBom).toContain('---\n\nBody text');
    expect(parseFrontmatterWithFallback(modifiedBom)?.title).toBe('"Project X" vs "Project Y"');

    const vault = new InMemoryNoteVault(['Calendar/VIP Art']);
    await vault.create(
      'Calendar/VIP Art/2026-12-13 Move Folder.md',
      '---\ntitle: "Move Folder"\ndate: "2026-12-13"\nallDay: true\n---\n\nBody'
    );
    vault.ops = [];

    const sources: CalendarInfo[] = [
      { id: 'cal_vip', type: 'local', name: 'VIP', directory: 'Calendar/VIP Art', color: 'green' },
      {
        id: 'cal_nested_new',
        type: 'local',
        name: 'New Nested',
        directory: 'Calendar/New/Nested',
        color: 'blue'
      }
    ];
    const { cache } = setupEnvironment(vault, sources);
    cache.reset();
    await cache.populate();

    const stored = cache.store.getEventsInCalendar('cal_vip')[0];
    await cache.moveEventToCalendar(stored.id, 'cal_nested_new', stored.event);

    expect(vault.files.has('Calendar/New/Nested/2026-12-13 Move Folder.md')).toBe(true);
    expect(vault.ops).toContainEqual({ op: 'createFolder', path: 'Calendar/New' });
    expect(vault.ops).toContainEqual({ op: 'createFolder', path: 'Calendar/New/Nested' });
  });

  it('does not resurrect deleted keys from lagging MetadataCache and preserves task state on due-date edits and single-to-recurring upgrades', async () => {
    const vault = new InMemoryNoteVault(['Calendar/VIP Art', 'Calendar/Public Art']);
    // 1. Child override detached during cross-calendar move while MetadataCache lags with old recurringEventId
    await vault.create(
      'Calendar/VIP Art/2026-12-14 Child Override.md',
      '---\ntitle: "Standup"\ndate: "2026-12-14"\nrecurringEventId: "(Every M) Standup.md"\n---\nChild body'
    );
    // 2. due-only task note moved with immediate date change in one step
    await vault.create(
      'Calendar/VIP Art/Due Direct.md',
      '---\ntitle: "Due Direct"\ndue: "2026-12-13"\nallDay: true\n---\nDue body'
    );
    // 3. Single task (completed: false, no isTask key) upgraded to recurring on move
    await vault.create(
      'Calendar/VIP Art/2026-12-16 Upgrade Task.md',
      '---\ntitle: "Upgrade Task"\ndate: "2026-12-16"\nallDay: true\ncompleted: false\n---\nTask body'
    );

    const sources: CalendarInfo[] = [
      { id: 'cal_vip', type: 'local', name: 'VIP', directory: 'Calendar/VIP Art', color: 'green' },
      {
        id: 'cal_public',
        type: 'local',
        name: 'Public',
        directory: 'Calendar/Public Art',
        color: 'blue'
      }
    ];
    const { cache, registry, registryInstances } = setupEnvironment(vault, sources);
    cache.reset();
    await cache.populate();

    const childStored = cache.store
      .getEventsInCalendar('cal_vip')
      .find(e => e.location?.path === 'Calendar/VIP Art/2026-12-14 Child Override.md')!;
    const dueStored = cache.store
      .getEventsInCalendar('cal_vip')
      .find(e => e.location?.path === 'Calendar/VIP Art/Due Direct.md')!;
    const singleTaskStored = cache.store
      .getEventsInCalendar('cal_vip')
      .find(e => e.location?.path === 'Calendar/VIP Art/2026-12-16 Upgrade Task.md')!;

    // 1. Detach child override by moving to Public, then simulate lagging MetadataCache still holding recurringEventId
    await cache.moveEventToCalendar(childStored.id, 'cal_public', {
      type: 'single',
      title: 'Standup',
      date: '2026-12-14',
      endDate: null,
      allDay: true
    });
    const movedChildFile = vault.getFileByPath('Calendar/Public Art/2026-12-14 Child Override.md')!;
    const getMetaSpy = jest.spyOn(vault, 'getMetadata').mockImplementation(file => {
      if (file.path === movedChildFile.path) {
        return {
          frontmatter: {
            title: 'Standup',
            date: '2026-12-14',
            recurringEventId: '(Every M) Standup.md'
          }
        };
      }
      return InMemoryNoteVault.prototype.getMetadata.call(vault, file);
    });
    await registry.handleFileUpdate(movedChildFile);
    expect(cache.getEventById(childStored.id)?.recurringEventId).toBeUndefined();
    getMetaSpy.mockRestore();

    // 2. One-step move + date change on due-only task keeps task status persisted via completed: false
    await cache.moveEventToCalendar(dueStored.id, 'cal_public', {
      type: 'single',
      title: 'Due Direct',
      date: '2026-12-22',
      endDate: null,
      allDay: true,
      completed: false
    });
    const movedDueFile = vault.getFileByPath('Calendar/Public Art/2026-12-22 Due Direct.md')!;
    const publicProvider = registryInstances.get('cal_public') as unknown as FullNoteProvider;
    const dueReloaded = await publicProvider.getEventsInFile(movedDueFile);
    expect(dueReloaded[0][0].isTask).toBe(true);
    expect(
      parseFrontmatterWithFallback(vault.files.get(movedDueFile.path)?.content || '')?.due
    ).toBeUndefined();

    // 3. Single task (completed: false) upgraded to recurring persists isTask: true and removes completed
    await cache.moveEventToCalendar(singleTaskStored.id, 'cal_public', {
      type: 'recurring',
      title: 'Upgrade Task',
      daysOfWeek: ['W'],
      startRecur: '2026-12-16',
      endDate: null,
      skipDates: [],
      allDay: true,
      isTask: true
    });
    const upgradedFile = vault.getFileByPath('Calendar/Public Art/(Every W) Upgrade Task.md')!;
    const upgradedFm = parseFrontmatterWithFallback(
      vault.files.get(upgradedFile.path)?.content || ''
    );
    expect(upgradedFm?.isTask).toBe(true);
    expect(upgradedFm?.completed).toBeUndefined();
    const upgradedReloaded = await publicProvider.getEventsInFile(upgradedFile);
    expect(upgradedReloaded[0][0].isTask).toBe(true);
  });
});
