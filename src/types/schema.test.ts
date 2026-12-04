import { AlarmSchema, parseEvent, serializeEvent, validateEvent } from './schema';
import fc from 'fast-check';

describe('schema parsing tests', () => {
  describe('single events', () => {
    it('simplest', () => {
      expect(
        parseEvent({
          title: 'Test',
          date: '2021-01-01',
          allDay: true
        })
      ).toMatchInlineSnapshot(`
        {
          "allDay": true,
          "date": "2021-01-01",
          "endDate": null,
          "title": "Test",
          "type": "single",
        }
      `);
    });

    it('with category', () => {
      expect(
        parseEvent({
          title: 'Test',
          category: 'Work',
          date: '2021-01-01',
          allDay: true
        })
      ).toMatchInlineSnapshot(`
        {
          "allDay": true,
          "category": "Work",
          "date": "2021-01-01",
          "endDate": null,
          "title": "Test",
          "type": "single",
        }
      `);
    });

    it('start time', () => {
      expect(
        parseEvent({
          title: 'Test',
          type: 'single',
          date: '2021-01-01T10:30:00.000Z',
          allDay: false,
          startTime: '10:30',
          endTime: null
        })
      ).toMatchInlineSnapshot(`
        {
          "allDay": false,
          "date": "2021-01-01T10:30:00.000Z",
          "endDate": null,
          "endTime": null,
          "startTime": "10:30",
          "title": "Test",
          "type": "single",
        }
      `);
    });

    it('am/pm start time', () => {
      expect(
        parseEvent({
          title: 'Test',
          type: 'single',
          date: '2021-01-01',
          allDay: false,
          startTime: '10:30 pm',
          endTime: null
        })
      ).toMatchInlineSnapshot(`
        {
          "allDay": false,
          "date": "2021-01-01",
          "endDate": null,
          "endTime": null,
          "startTime": "10:30 pm",
          "title": "Test",
          "type": "single",
        }
      `);
    });
    it('end time', () => {
      expect(
        parseEvent({
          title: 'Test',
          type: 'single',
          date: '2021-01-01',
          allDay: false,
          startTime: '10:30',
          endTime: '11:45'
        })
      ).toMatchInlineSnapshot(`
        {
          "allDay": false,
          "date": "2021-01-01",
          "endDate": null,
          "endTime": "11:45",
          "startTime": "10:30",
          "title": "Test",
          "type": "single",
        }
      `);
    });
    it('multi-day events', () => {
      expect(
        parseEvent({
          title: 'Test',
          type: 'single',
          date: '2021-01-01',
          endDate: '2021-01-03',
          allDay: true
        })
      ).toMatchInlineSnapshot(`
        {
          "allDay": true,
          "date": "2021-01-01",
          "endDate": "2021-01-03",
          "title": "Test",
          "type": "single",
        }
      `);
    });
    it('to-do', () => {
      expect(
        parseEvent({
          title: 'Test',
          type: 'single',
          date: '2021-01-01',
          allDay: true,
          completed: null
        })
      ).toMatchInlineSnapshot(`
        {
          "allDay": true,
          "completed": null,
          "date": "2021-01-01",
          "endDate": null,
          "title": "Test",
          "type": "single",
        }
      `);
    });
    it('to-do unchecked', () => {
      expect(
        parseEvent({
          title: 'Test',
          type: 'single',
          date: '2021-01-01',
          allDay: true,
          completed: false
        })
      ).toMatchInlineSnapshot(`
        {
          "allDay": true,
          "completed": false,
          "date": "2021-01-01",
          "endDate": null,
          "title": "Test",
          "type": "single",
        }
      `);
    });
    it('to-do completed', () => {
      expect(
        parseEvent({
          title: 'Test',
          type: 'single',
          date: '2021-01-01',
          allDay: true,
          completed: '2021-01-01T10:30:00.000Z'
        })
      ).toMatchInlineSnapshot(`
        {
          "allDay": true,
          "completed": "2021-01-01T10:30:00.000Z",
          "date": "2021-01-01",
          "endDate": null,
          "title": "Test",
          "type": "single",
        }
      `);
    });
    it('to-do completed with true boolean', () => {
      expect(
        parseEvent({
          title: 'Test',
          type: 'single',
          date: '2021-01-01',
          allDay: true,
          completed: true
        })
      ).toMatchInlineSnapshot(`
        {
          "allDay": true,
          "completed": true,
          "date": "2021-01-01",
          "endDate": null,
          "title": "Test",
          "type": "single",
        }
      `);
    });

    it('supports alarms with any non-negative minutesBefore without arbitrary 7-day limit', () => {
      const event = parseEvent({
        title: 'Test Long Alarm',
        date: '2021-01-01',
        allDay: true,
        alarms: [
          { minutesBefore: 0, action: 'DISPLAY' },
          { minutesBefore: 10080, action: 'DISPLAY' },
          { minutesBefore: 20160, action: 'DISPLAY' },
          { minutesBefore: 1051920, action: 'EMAIL' }
        ]
      });

      expect(event.alarms).toEqual([
        { minutesBefore: 0, action: 'DISPLAY' },
        { minutesBefore: 10080, action: 'DISPLAY' },
        { minutesBefore: 20160, action: 'DISPLAY' },
        { minutesBefore: 1051920, action: 'EMAIL' }
      ]);
    });

    it('rejects negative minutesBefore in AlarmSchema', () => {
      expect(AlarmSchema.safeParse({ minutesBefore: -1, action: 'DISPLAY' }).success).toBe(false);
      expect(AlarmSchema.safeParse({ minutesBefore: 15, action: 'DISPLAY' }).success).toBe(true);
      expect(AlarmSchema.safeParse({ minutesBefore: 20160, action: 'DISPLAY' }).success).toBe(true);
    });

    it('validateEvent logs redacted warning and returns null when event structure is invalid', () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const result = validateEvent({
        invalidField: true,
        uid: 'test-uid-123',
        id: 'test-id-456',
        type: 'single',
        title: 'Secret Oncology Appointment',
        description: 'Private medical details'
      });
      expect(result).toBeNull();
      expect(warnSpy).toHaveBeenCalledWith(
        'Full Calendar: Event validation failed:',
        expect.any(Array),
        {
          id: 'test-id-456',
          uid: 'test-uid-123',
          type: 'single'
        }
      );
      // Ensure private details are not leaked in the logged context object
      const loggedContext = warnSpy.mock.calls[0][2] as Record<string, unknown>;
      expect(loggedContext).not.toHaveProperty('title');
      expect(loggedContext).not.toHaveProperty('description');
      warnSpy.mockRestore();
    });
  });

  describe('simple recurring events', () => {
    it('recurs once per week', () => {
      expect(
        parseEvent({
          title: 'Test',
          allDay: true,
          type: 'recurring',
          daysOfWeek: ['M']
        })
      ).toMatchInlineSnapshot(`
        {
          "allDay": true,
          "daysOfWeek": [
            "M",
          ],
          "endDate": null,
          "skipDates": [],
          "title": "Test",
          "type": "recurring",
        }
      `);
    });
    it('recurs twice per week', () => {
      expect(
        parseEvent({
          title: 'Test',
          allDay: true,
          type: 'recurring',
          daysOfWeek: ['M', 'W']
        })
      ).toMatchInlineSnapshot(`
        {
          "allDay": true,
          "daysOfWeek": [
            "M",
            "W",
          ],
          "endDate": null,
          "skipDates": [],
          "title": "Test",
          "type": "recurring",
        }
      `);
    });
    it('recurs with start date', () => {
      expect(
        parseEvent({
          title: 'Test',
          allDay: true,
          type: 'recurring',
          daysOfWeek: ['M'],
          startRecur: '2023-01-05'
        })
      ).toMatchInlineSnapshot(`
        {
          "allDay": true,
          "daysOfWeek": [
            "M",
          ],
          "endDate": null,
          "skipDates": [],
          "startRecur": "2023-01-05",
          "title": "Test",
          "type": "recurring",
        }
      `);
    });
    it('recurs with end date', () => {
      expect(
        parseEvent({
          title: 'Test',
          allDay: true,
          type: 'recurring',
          daysOfWeek: ['M'],
          endRecur: '2023-01-05'
        })
      ).toMatchInlineSnapshot(`
        {
          "allDay": true,
          "daysOfWeek": [
            "M",
          ],
          "endDate": null,
          "endRecur": "2023-01-05",
          "skipDates": [],
          "title": "Test",
          "type": "recurring",
        }
      `);
    });
    it('recurs with both start and end dates', () => {
      expect(
        parseEvent({
          title: 'Test',
          allDay: true,
          type: 'recurring',
          daysOfWeek: ['M'],
          startRecur: '2023-01-05',
          endRecur: '2023-05-12'
        })
      ).toMatchInlineSnapshot(`
        {
          "allDay": true,
          "daysOfWeek": [
            "M",
          ],
          "endDate": null,
          "endRecur": "2023-05-12",
          "skipDates": [],
          "startRecur": "2023-01-05",
          "title": "Test",
          "type": "recurring",
        }
      `);
    });
    it('recurs daily with repeatInterval', () => {
      expect(
        parseEvent({
          title: 'Test Daily',
          allDay: true,
          type: 'recurring',
          fcrDaily: true,
          repeatInterval: 3,
          startRecur: '2023-01-05'
        })
      ).toMatchInlineSnapshot(`
        {
          "allDay": true,
          "endDate": null,
          "fcrDaily": true,
          "repeatInterval": 3,
          "skipDates": [],
          "startRecur": "2023-01-05",
          "title": "Test Daily",
          "type": "recurring",
        }
      `);
    });
  });

  describe('rrule events', () => {
    it('basic rrule', () => {
      expect(
        parseEvent({
          title: 'Test',
          allDay: true,
          type: 'rrule',
          id: 'hi',
          rrule: 'RRULE',
          skipDates: [],
          startDate: '2023-01-05'
        })
      ).toMatchInlineSnapshot(`
        {
          "allDay": true,
          "endDate": null,
          "id": "hi",
          "rrule": "RRULE",
          "skipDates": [],
          "startDate": "2023-01-05",
          "title": "Test",
          "type": "rrule",
        }
      `);
    });
  });

  describe('property-based tests', () => {
    const dateArb = fc
      .date({
        min: new Date(2000, 0, 1),
        max: new Date(2150, 0, 1),
        noInvalidDate: true
      })
      .map(
        date =>
          `${date.getFullYear()}-${(date.getMonth() + 1).toString().padStart(2, '0')}-${date
            .getDate()
            .toString()
            .padStart(2, '0')}`
      );

    const timeArb = fc
      .tuple(fc.integer({ min: 0, max: 23 }), fc.integer({ min: 0, max: 59 }))
      .map(([h, m]) => `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`);

    const commonArb = (requireCategory: boolean) =>
      fc.record(
        {
          title: fc.string(),
          id: fc.string(),
          uid: fc.string(),
          category: fc.string(),
          subCategory: fc.string(),
          description: fc.string(),
          location: fc.string(),
          isTask: fc.boolean()
        },
        { requiredKeys: requireCategory ? ['title', 'category'] : ['title'] }
      );

    const timeUnionArb = fc.oneof(
      fc.record({ allDay: fc.constant(true as const) }),
      fc.record({
        allDay: fc.constant(false as const),
        startTime: timeArb,
        endTime: fc.option(timeArb, { nil: null })
      })
    );

    const eventUnionArb = fc.oneof(
      fc.record({
        type: fc.constant('single' as const),
        date: dateArb,
        endDate: fc.option(dateArb, { nil: null }),
        completed: fc.option(
          fc.oneof(
            dateArb,
            fc.constant(true as const),
            fc.constant(false as const),
            fc.constant(null)
          ),
          { nil: undefined }
        )
      }),
      fc.record({
        type: fc.constant('recurring' as const),
        endDate: fc.option(dateArb, { nil: null }),
        daysOfWeek: fc.array(fc.constantFrom('U', 'M', 'T', 'W', 'R', 'F', 'S'), {
          minLength: 1,
          maxLength: 7
        }),
        skipDates: fc.array(dateArb, { maxLength: 3 })
      }),
      fc.record({
        type: fc.constant('rrule' as const),
        startDate: dateArb,
        endDate: fc.option(dateArb, { nil: null }),
        rrule: fc.constant('FREQ=WEEKLY;BYDAY=MO'),
        skipDates: fc.array(dateArb, { maxLength: 3 })
      })
    );

    it('parses', () => {
      const EventInputArbitrary = fc
        .tuple(commonArb(true), timeUnionArb, eventUnionArb)
        .map(([common, time, event]) => ({
          ...common,
          ...time,
          ...event
        }));

      fc.assert(
        fc.property(EventInputArbitrary, obj => {
          expect(() => parseEvent(obj)).not.toThrow();
        })
      );
    });

    it('roundtrips', () => {
      const OFCEventArbitrary = fc
        .tuple(commonArb(false), timeUnionArb, eventUnionArb)
        .map(([common, time, event]) => parseEvent({ ...common, ...time, ...event }));

      fc.assert(
        fc.property(OFCEventArbitrary, event => {
          const obj = serializeEvent(event);
          const newParsedEvent = parseEvent(obj);
          expect(newParsedEvent).toEqual(event);
        })
      );
    });
  });
});
