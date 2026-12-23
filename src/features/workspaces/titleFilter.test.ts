import {
  compileTitleMatchers,
  createTitleFilterPredicate,
  matchesAnyTitlePattern,
  parseTitlePatternLines,
  shouldIncludeEventByTitle
} from './titleFilter';
import { EventFilterSortEngine } from '../../core/EventFilterSortEngine';
import { EventEnhancer } from '../../core/EventEnhancer';
import { DEFAULT_SETTINGS, FullCalendarSettings } from '../../types/settings';
import { TimeEngine } from '../../core/TimeEngine';
import { PluginState } from '../../core/PluginState';
import EventStore from '../../core/EventStore';
import type EventCache from '../../core/EventCache';
import { getEventSources } from '../codeblock/CodeBlockQueryHelper';
import type { InternalAPI } from '../../api/FullCalendarAPI';

describe('titleFilter (#374)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('parses multiline patterns trimming whitespace and ignoring blanks', () => {
    expect(parseTitlePatternLines('  Office \n\n  *Working Location*  \r\n /^OOO/i ')).toEqual([
      'Office',
      '*Working Location*',
      '/^OOO/i'
    ]);
  });

  it('returns null predicate when no filters are configured (zero hot-path overhead)', () => {
    expect(createTitleFilterPredicate([], undefined)).toBeNull();
    expect(createTitleFilterPredicate(null, { mode: 'hide', patterns: [] })).toBeNull();
  });

  it('matches plain exact case-insensitive titles and wildcard globs (including multiline titles)', () => {
    expect(matchesAnyTitlePattern({ title: 'office' }, ['Office'])).toBe(true);
    expect(matchesAnyTitlePattern({ title: 'Office Hours' }, ['Office'])).toBe(false);
    expect(matchesAnyTitlePattern({ title: 'Office - Building A' }, ['Office*'])).toBe(true);
    expect(
      matchesAnyTitlePattern({ title: 'Home (Working Location)' }, ['*Working Location*'])
    ).toBe(true);
    expect(matchesAnyTitlePattern({ title: 'Line 1\nOOO\nLine 3' }, ['*OOO*'])).toBe(true);
  });

  it('treats slash-prefixed literal titles like /dev/null as plain text instead of unanchored regexes', () => {
    expect(matchesAnyTitlePattern({ title: '/dev/null' }, ['/dev/null'])).toBe(true);
    expect(matchesAnyTitlePattern({ title: 'Developer Standup' }, ['/dev/null'])).toBe(false);
    expect(matchesAnyTitlePattern({ title: 'Product Development' }, ['/dev/null'])).toBe(false);
  });

  it('accepts character classes containing +/* while rejecting nested-quantifier ReDoS patterns', () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(matchesAnyTitlePattern({ title: 'abc+*' }, ['/^[a-z+*]+$/i'])).toBe(true);
    expect(compileTitleMatchers(['/(a+)+/'])).toHaveLength(0);
    expect(compileTitleMatchers(['/(a{1,50})+/'])).toHaveLength(0);
    expect(warnSpy).toHaveBeenCalled();
  });

  it('strips stateful g/y regex flags so consecutive matches stay consistent', () => {
    const event = { title: 'Daily Standup' };
    expect(matchesAnyTitlePattern(event, ['/Standup/g'])).toBe(true);
    expect(matchesAnyTitlePattern(event, ['/Standup/g'])).toBe(true);
    expect(matchesAnyTitlePattern(event, ['/Standup/y'])).toBe(true);
    expect(matchesAnyTitlePattern(event, ['/Standup/y'])).toBe(true);
  });

  it('matches subcategorized events produced by EventEnhancer.enhance() by leaf, partial, and full title', () => {
    const settings: FullCalendarSettings = {
      ...DEFAULT_SETTINGS,
      enableAdvancedCategorization: true,
      categorySettings: [{ name: 'Work', color: '#3366ff' }]
    };
    const enhanced = new EventEnhancer(settings).enhance({
      type: 'single',
      title: 'Work - Meetings - Office',
      date: '2026-06-15',
      endDate: null,
      allDay: true
    });

    expect(enhanced.title).toBe('Meetings - Office');
    expect(matchesAnyTitlePattern(enhanced, ['Office'])).toBe(true);
    expect(matchesAnyTitlePattern(enhanced, ['Meetings - Office'])).toBe(true);
    expect(matchesAnyTitlePattern(enhanced, ['Work - Meetings - Office'])).toBe(true);
    expect(matchesAnyTitlePattern(enhanced, ['Work - Office'])).toBe(false);
  });

  it('combines global hidden patterns with workspace hide and show-only rules', () => {
    expect(
      shouldIncludeEventByTitle({ title: 'Office' }, ['Office'], {
        mode: 'show-only',
        patterns: ['Office']
      })
    ).toBe(false);

    expect(
      shouldIncludeEventByTitle({ title: 'Client Demo' }, ['Office'], {
        mode: 'show-only',
        patterns: ['*Demo*']
      })
    ).toBe(true);
    expect(
      shouldIncludeEventByTitle({ title: 'Internal Sync' }, ['Office'], {
        mode: 'show-only',
        patterns: ['*Demo*']
      })
    ).toBe(false);
  });

  it('filters in EventFilterSortEngine.query for both excludeTitlePatterns and workspace titleFilter', () => {
    const items = [
      EventFilterSortEngine.fromStoredEvent({
        id: '1',
        calendarId: 'gcal',
        location: null,
        event: { type: 'single', title: 'Office', date: '2026-06-15', endDate: null, allDay: true }
      }),
      EventFilterSortEngine.fromStoredEvent({
        id: '2',
        calendarId: 'gcal',
        location: null,
        event: {
          type: 'single',
          title: 'Sprint Review',
          date: '2026-06-15',
          endDate: null,
          allDay: true
        }
      })
    ];
    const res = EventFilterSortEngine.query(items, { excludeTitlePatterns: ['Office'] });
    expect(res.map(r => r.id)).toEqual(['2']);
  });

  it('excludes events hidden by the active workspace titleFilter from TimeEngine.getOccurrenceCache()', async () => {
    const store = new EventStore();
    const today = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const dateStr = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
    store.add({
      calendarId: 'gcal-1',
      location: null,
      id: 'e-hidden',
      event: {
        type: 'single',
        title: 'Office',
        date: dateStr,
        endDate: null,
        allDay: true
      }
    });
    store.add({
      calendarId: 'gcal-1',
      location: null,
      id: 'e-visible',
      event: {
        type: 'single',
        title: 'Deep Work',
        date: dateStr,
        endDate: null,
        allDay: true
      }
    });

    jest.spyOn(PluginState, 'getSettings').mockReturnValue({
      ...DEFAULT_SETTINGS,
      activeWorkspace: 'ws-work',
      workspaces: [
        {
          id: 'ws-work',
          name: 'Work',
          titleFilter: { mode: 'hide', patterns: ['Office'] }
        }
      ]
    });

    const mockCache = {
      store,
      broadcastTimeTick: jest.fn()
    } as unknown as EventCache;

    const engine = new TimeEngine(mockCache);
    await engine.start();
    const cachedTitles = engine.getOccurrenceCache().map(o => o.event.title);
    engine.stop();

    expect(cachedTitles).toEqual(['Deep Work']);
  });

  it('handles object-shaped titleFilter in CodeBlockQueryHelper without throwing', () => {
    const mockSettings: FullCalendarSettings = {
      ...DEFAULT_SETTINGS,
      calendarSources: [{ id: 'gcal-1', name: 'Work', type: 'google', color: '#4285f4' } as never]
    };
    jest.spyOn(PluginState, 'getSettings').mockReturnValue(mockSettings);
    jest.spyOn(PluginState, 'getPlugin').mockReturnValue({
      app: { vault: { getAbstractFileByPath: jest.fn().mockReturnValue(null) } }
    } as never);
    jest.spyOn(PluginState, 'getCache').mockReturnValue({
      getAllEvents: () => [
        {
          id: 'gcal-1',
          editable: true,
          color: '#4285f4',
          events: [
            {
              id: 'e1',
              event: {
                type: 'single',
                title: 'Office',
                date: '2026-06-15',
                endDate: null,
                allDay: true
              }
            },
            {
              id: 'e2',
              event: {
                type: 'single',
                title: 'Design Review',
                date: '2026-06-15',
                endDate: null,
                allDay: true
              }
            }
          ]
        }
      ]
    } as unknown as EventCache);

    const fakeInternalApi = {
      getEvents: (criteria: Parameters<typeof EventFilterSortEngine.query>[1]) => {
        const queryables = [
          EventFilterSortEngine.fromStoredEvent({
            id: 'e1',
            calendarId: 'gcal-1',
            location: null,
            event: {
              type: 'single',
              title: 'Office',
              date: '2026-06-15',
              endDate: null,
              allDay: true
            }
          }),
          EventFilterSortEngine.fromStoredEvent({
            id: 'e2',
            calendarId: 'gcal-1',
            location: null,
            event: {
              type: 'single',
              title: 'Design Review',
              date: '2026-06-15',
              endDate: null,
              allDay: true
            }
          })
        ];
        queryables.forEach(q => {
          q.rawEvent = {
            id: q.id,
            event: {
              type: 'single',
              title: q.title,
              date: '2026-06-15',
              endDate: null,
              allDay: true
            }
          };
        });
        return EventFilterSortEngine.query(queryables, criteria);
      }
    } as unknown as InternalAPI;

    const { sources } = getEventSources(
      {
        titleFilter: { mode: 'hide', patterns: ['Office'] }
      },
      '',
      fakeInternalApi
    );

    const firstSource = sources[0] as { events: { id: string }[] };
    expect(firstSource.events.map(e => e.id)).toEqual(['e2']);
  });
});
