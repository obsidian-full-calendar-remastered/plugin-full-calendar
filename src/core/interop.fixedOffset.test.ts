/**
 * @jest-environment jsdom
 * @jest-environment-options {"customExportConditions":["node","node-addons"]}
 */
import { Calendar } from '@fullcalendar/core';
import dayGrid from '@fullcalendar/daygrid';
import luxon from '@fullcalendar/luxon3';
import rrule from '@fullcalendar/rrule';
import { patchRRuleTimezoneExpansion, RRulePluginLike } from '../features/timezone/Timezone';
import { getEventsFromICS } from '../providers/ics/ics';
import { parseEvent } from '../types/schema';
import { DEFAULT_SETTINGS } from '../types/settings';
import { toEventInput } from './interop';

function renderStarts(event: ReturnType<typeof parseEvent>) {
  const input = toEventInput('weekly', event, { ...DEFAULT_SETTINGS, displayTimezone: 'UTC' });
  if (!input) throw new Error('Expected a recurring event');

  patchRRuleTimezoneExpansion(rrule as unknown as RRulePluginLike, 'UTC');
  const calendar = new Calendar(document.createElement('div'), {
    initialView: 'dayGridMonth',
    initialDate: '2026-04-16',
    timeZone: 'UTC',
    plugins: [dayGrid, rrule, luxon],
    events: [input]
  });
  try {
    return calendar.getEvents().map(e => e.startStr);
  } finally {
    calendar.destroy();
  }
}

describe('fixed-offset recurring events in FullCalendar', () => {
  it.each([
    ['(UTC+05:45) Custom', '08:45'],
    ['UTC-03:30', '18:00']
  ])('expands %s in UTC and skips the excluded week', (zone, time) => {
    const [event] = getEventsFromICS(`BEGIN:VCALENDAR
VERSION:2.0
PRODID:test
BEGIN:VEVENT
UID:weekly
DTSTAMP:20260401T000000Z
SUMMARY:Meeting
DTSTART;TZID="${zone}":20260416T143000
DTEND;TZID="${zone}":20260416T160000
RRULE:FREQ=WEEKLY;COUNT=3
EXDATE;TZID="${zone}":20260423T143000
END:VEVENT
END:VCALENDAR`);
    expect(renderStarts(event)).toEqual([`2026-04-16T${time}:00Z`, `2026-04-30T${time}:00Z`]);
  });

  it.each(['UTC+05:45', 'Asia/Kathmandu'])(
    'keeps all-day dates when frontmatter includes %s',
    timezone => {
      const fields = { title: 'Meeting', allDay: true, timezone, skipDates: ['2026-04-23'] };
      const start = '2026-04-16';
      const weekly = parseEvent({
        ...fields,
        type: 'recurring',
        daysOfWeek: ['R'],
        startRecur: start,
        endRecur: '2026-04-30'
      });
      const rule = parseEvent({
        ...fields,
        type: 'rrule',
        startDate: start,
        rrule: 'RRULE:FREQ=WEEKLY;COUNT=3'
      });
      for (const event of [weekly, rule]) {
        expect(renderStarts(event)).toEqual([start, '2026-04-30']);
      }
    }
  );
});
