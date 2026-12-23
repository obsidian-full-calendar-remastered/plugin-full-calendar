import { createRequire } from 'module';
import fc from 'fast-check';
import type * as RealZodNamespace from '../../../node_modules/zod';
import { z as liteZ } from '../zod-lite';
import { parseEvent, validateEvent } from '../../types/schema';
import { parseCalendarInfo, safeParseCalendarInfo } from '../../types/calendar_settings';

const nodeRequire = createRequire(__filename);
const { z: realZ } = nodeRequire('zod') as typeof RealZodNamespace;

function buildTestSchemas(zImpl: typeof realZ) {
  const alarmSchema = zImpl.object({
    action: zImpl.enum(['display', 'email', 'audio']),
    trigger: zImpl.string().min(1),
    description: zImpl.string().optional()
  });

  const timeSchema = zImpl.discriminatedUnion('type', [
    zImpl.object({
      type: zImpl.literal('single'),
      date: zImpl.string(),
      startTime: zImpl.string().nullable().optional(),
      endTime: zImpl.string().nullable().optional(),
      allDay: zImpl.boolean().optional()
    }),
    zImpl.object({
      type: zImpl.literal('recurring'),
      daysOfWeek: zImpl.array(zImpl.enum(['U', 'M', 'T', 'W', 'R', 'F', 'S'])),
      startRecur: zImpl.string().optional(),
      endRecur: zImpl.string().optional(),
      allDay: zImpl.boolean().optional()
    })
  ]);

  const eventSchema = zImpl
    .object({
      id: zImpl.string().optional(),
      title: zImpl.string().min(1),
      completed: zImpl.boolean().or(zImpl.string()).or(zImpl.literal(null)).optional(),
      priority: zImpl.number().int().min(1).max(5).optional(),
      url: zImpl.url().optional(),
      tags: zImpl.array(zImpl.string()).default([]),
      alarms: zImpl.array(alarmSchema).optional(),
      time: timeSchema
    })
    .superRefine((val, ctx) => {
      if (val.title === 'FORBIDDEN') {
        ctx.addIssue({ code: 'custom', message: 'Forbidden title', path: ['title'] });
      }
    });

  return { alarmSchema, timeSchema, eventSchema };
}

describe('zod-lite equivalence with zod@4', () => {
  const realSchemas = buildTestSchemas(realZ);
  const liteSchemas = buildTestSchemas(liteZ as unknown as typeof realZ);

  it('omits undefined optional keys from parsed output and clones default arrays', () => {
    const input = {
      title: 'Team Sync',
      time: { type: 'single', date: '2026-05-01', allDay: undefined }
    };
    const r = realSchemas.eventSchema.parse(input);
    const l = liteSchemas.eventSchema.parse(input);
    expect(l).toEqual(r);
    expect(Object.keys(l).sort()).toEqual(Object.keys(r).sort());
    expect('id' in l).toBe(false);
    expect('allDay' in (l.time as Record<string, unknown>)).toBe(
      'allDay' in (r.time as Record<string, unknown>)
    );

    // Ensure default([]) returns a fresh array per parse
    const l2 = liteSchemas.eventSchema.parse(input);
    l.tags.push('mutated');
    expect(l2.tags).toEqual([]);
  });

  it('matches zod@4 safeParse across 500 fast-check generated payloads', () => {
    const arbTime = fc.oneof(
      fc.record({
        type: fc.constant('single'),
        date: fc.oneof(fc.string(), fc.integer() as unknown as fc.Arbitrary<string>),
        startTime: fc.option(fc.string(), { nil: undefined }),
        endTime: fc.option(fc.constant(null), { nil: undefined }),
        allDay: fc.option(fc.boolean(), { nil: undefined })
      }),
      fc.record({
        type: fc.constant('recurring'),
        daysOfWeek: fc.array(fc.constantFrom('U', 'M', 'T', 'W', 'R', 'F', 'S', 'X')),
        startRecur: fc.option(fc.string(), { nil: undefined })
      }),
      fc.record({
        type: fc.constant('invalid'),
        date: fc.string()
      })
    );

    const arbEvent = fc.record({
      id: fc.option(fc.string(), { nil: undefined }),
      title: fc.oneof(
        fc.string(),
        fc.constant('FORBIDDEN'),
        fc.constant(''),
        fc.integer() as unknown as fc.Arbitrary<string>
      ),
      completed: fc.oneof(fc.boolean(), fc.string(), fc.constant(null), fc.constant(undefined)),
      priority: fc.option(fc.oneof(fc.integer({ min: -2, max: 8 }), fc.double()), {
        nil: undefined
      }),
      url: fc.option(fc.oneof(fc.webUrl(), fc.constant('not-a-url')), { nil: undefined }),
      tags: fc.option(fc.array(fc.string()), { nil: undefined }),
      alarms: fc.option(
        fc.array(
          fc.record({
            action: fc.constantFrom('display', 'email', 'audio', 'bad'),
            trigger: fc.string()
          })
        ),
        { nil: undefined }
      ),
      time: arbTime
    });

    fc.assert(
      fc.property(arbEvent, payload => {
        const realRes = realSchemas.eventSchema.safeParse(payload);
        const liteRes = liteSchemas.eventSchema.safeParse(payload);
        expect(liteRes.success).toBe(realRes.success);
        if (realRes.success && liteRes.success) {
          expect(liteRes.data).toEqual(realRes.data);
          expect(Object.keys(liteRes.data).sort()).toEqual(Object.keys(realRes.data).sort());
        }
      }),
      { numRuns: 500 }
    );
  });

  it('validates production OFCEvent and all 13 CalendarInfo provider schemas via zod-lite', () => {
    const single = parseEvent({
      title: 'Standup',
      date: '2026-05-01',
      startTime: '09:00'
    });
    expect(single.type).toBe('single');
    expect(single.allDay).toBe(false);
    if (!single.allDay) {
      expect(single.endTime).toBeNull();
    }
    if (single.type === 'single') {
      expect(single.endDate).toBeNull();
    }

    const recurring = parseEvent({
      type: 'recurring',
      title: 'Weekly Sync',
      daysOfWeek: ['M', 'W'],
      allDay: true
    });
    expect(recurring.type).toBe('recurring');
    if (recurring.type === 'recurring') {
      expect(recurring.skipDates).toEqual([]);
    }

    const rrule = parseEvent({
      type: 'rrule',
      title: 'RRULE Sync',
      startDate: '2026-05-01',
      rrule: 'FREQ=DAILY;COUNT=3',
      allDay: true
    });
    expect(rrule.type).toBe('rrule');

    expect(validateEvent({ type: 'recurring', title: 'Missing rule', allDay: true })).toBeNull();

    const validSources = [
      { id: 'local_1', type: 'local', name: 'Local', color: '#111111', directory: 'cal' },
      { id: 'daily_1', type: 'dailynote', name: 'Daily', color: '#111111', heading: 'Schedule' },
      {
        id: 'journals_1',
        type: 'journals',
        name: 'Journals',
        color: '#111111',
        heading: 'Schedule',
        journalId: 'daily'
      },
      {
        id: 'ical_1',
        type: 'ical',
        name: 'ICS',
        color: '#111111',
        url: 'https://example.com/a.ics'
      },
      {
        id: 'caldav_1',
        type: 'caldav',
        name: 'CalDAV',
        color: '#111111',
        url: 'https://example.com/dav',
        homeUrl: 'https://example.com/',
        username: 'u',
        password: 'p'
      },
      {
        id: 'caldavtasks_1',
        type: 'caldavtasks',
        name: 'CalDAV Tasks',
        color: '#111111',
        url: 'https://example.com/dav',
        homeUrl: 'https://example.com/',
        username: 'u',
        password: 'p'
      },
      { id: 'google_1', type: 'google', name: 'Google', color: '#111111', calendarId: 'primary' },
      {
        id: 'googletasks_1',
        type: 'googletasks',
        name: 'GTasks',
        color: '#111111',
        listId: '@default'
      },
      {
        id: 'outlook_1',
        type: 'outlook',
        name: 'Outlook',
        color: '#111111',
        calendarId: 'primary'
      },
      { id: 'tasks_1', type: 'tasks', name: 'Tasks', color: '#111111' },
      { id: 'tasknotes_1', type: 'tasknotes', name: 'TaskNotes', color: '#111111' },
      { id: 'bases_1', type: 'bases', name: 'Bases', color: '#111111', basePath: 'Tasks.base' },
      { id: 'holidays_1', type: 'holidays', name: 'Holidays', color: '#111111', country: 'US' }
    ];

    for (const src of validSources) {
      const parsed = parseCalendarInfo(src);
      expect(parsed.id).toBe(src.id);
      expect(safeParseCalendarInfo(src)).not.toBeNull();
    }

    expect(
      safeParseCalendarInfo({
        id: 'caldav_bad',
        type: 'caldav',
        name: 'Bad',
        color: '#111111',
        url: 'not-a-url',
        homeUrl: 'https://example.com/',
        username: 'u',
        password: 'p'
      })
    ).toBeNull();
  });

  it('matches zod@4 on sticky/global regexes and .default(...).optional()', () => {
    const stickyReal = realZ.string().regex(/foo/y);
    const stickyLite = liteZ.string().regex(/foo/y);
    expect(stickyLite.safeParse('bar foo').success).toBe(stickyReal.safeParse('bar foo').success);
    expect(stickyLite.safeParse('foo bar').success).toBe(stickyReal.safeParse('foo bar').success);

    const globalReal = realZ.string().regex(/foo/g);
    const globalLite = liteZ.string().regex(/foo/g);
    expect(globalLite.safeParse('foo').success).toBe(globalReal.safeParse('foo').success);
    expect(globalLite.safeParse('foo').success).toBe(globalReal.safeParse('foo').success);

    const defOptReal = realZ.string().default('x').optional();
    const defOptLite = liteZ.string().default('x').optional();
    expect(defOptLite.parse(undefined)).toBe(defOptReal.parse(undefined));
  });
});
