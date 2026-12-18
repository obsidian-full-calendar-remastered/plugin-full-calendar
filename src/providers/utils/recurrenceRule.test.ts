import { getRecurringEventRule, normalizeRRuleUntil } from './recurrenceRule';
import { OFCEvent } from '../../types';

describe('getRecurringEventRule', () => {
  it('generates daily recurrence rule with optional interval and until', () => {
    const dailyEvent = {
      type: 'recurring',
      title: 'Daily Event',
      allDay: true,
      fcrDaily: true,
      repeatInterval: 1
    } as Extract<OFCEvent, { type: 'recurring' }>;
    expect(getRecurringEventRule(dailyEvent)).toBe('FREQ=DAILY');

    const intervalEvent = {
      type: 'recurring',
      title: 'Every 3 days',
      allDay: true,
      fcrDaily: true,
      repeatInterval: 3,
      endRecur: '2026-11-20'
    } as Extract<OFCEvent, { type: 'recurring' }>;
    expect(getRecurringEventRule(intervalEvent)).toBe('FREQ=DAILY;INTERVAL=3;UNTIL=20261120');

    const timedIntervalEvent = {
      type: 'recurring',
      title: 'Timed every 3 days',
      allDay: false,
      startTime: '09:00',
      endTime: '10:00',
      timezone: 'America/New_York',
      fcrDaily: true,
      repeatInterval: 3,
      endRecur: '2026-11-20'
    } as Extract<OFCEvent, { type: 'recurring' }>;
    // 2026-11-20 23:59:59 EST (UTC-5) === 2026-11-21 04:59:59Z
    expect(getRecurringEventRule(timedIntervalEvent)).toBe(
      'FREQ=DAILY;INTERVAL=3;UNTIL=20261121T045959Z'
    );
  });

  it('generates weekly recurrence rule with days of week', () => {
    const weeklyEvent = {
      type: 'recurring',
      title: 'Weekly Meeting',
      allDay: true,
      daysOfWeek: ['M', 'W', 'F'],
      repeatInterval: 2
    } as Extract<OFCEvent, { type: 'recurring' }>;
    expect(getRecurringEventRule(weeklyEvent)).toBe('FREQ=WEEKLY;BYDAY=MO,WE,FR;INTERVAL=2');
  });

  it('generates monthly recurrence rule by day of month', () => {
    const monthlyEvent = {
      type: 'recurring',
      title: 'Monthly Bill',
      allDay: true,
      dayOfMonth: 15
    } as Extract<OFCEvent, { type: 'recurring' }>;
    expect(getRecurringEventRule(monthlyEvent)).toBe('FREQ=MONTHLY;BYMONTHDAY=15');
  });

  it('generates monthly recurrence rule by position (repeatOn)', () => {
    const monthlyEvent = {
      type: 'recurring',
      title: 'Monthly First Monday',
      allDay: true,
      repeatOn: { week: 1, weekday: 1 }
    } as Extract<OFCEvent, { type: 'recurring' }>;
    expect(getRecurringEventRule(monthlyEvent)).toBe('FREQ=MONTHLY;BYDAY=1MO');

    const lastSunday = {
      type: 'recurring',
      title: 'Monthly Last Sunday',
      allDay: true,
      repeatOn: { week: -1, weekday: 0 }
    } as Extract<OFCEvent, { type: 'recurring' }>;
    expect(getRecurringEventRule(lastSunday)).toBe('FREQ=MONTHLY;BYDAY=-1SU');
  });

  it('generates yearly recurrence rule with month and dayOfMonth', () => {
    const yearlyEvent = {
      type: 'recurring',
      title: 'Birthday',
      allDay: true,
      month: 5,
      dayOfMonth: 21
    } as Extract<OFCEvent, { type: 'recurring' }>;
    expect(getRecurringEventRule(yearlyEvent)).toBe('FREQ=YEARLY;BYMONTH=5;BYMONTHDAY=21');
  });

  it('generates yearly recurrence rule with month and repeatOn', () => {
    const yearlyEvent = {
      type: 'recurring',
      title: 'Thanksgiving',
      allDay: true,
      month: 11,
      repeatOn: { week: 4, weekday: 4 }
    } as Extract<OFCEvent, { type: 'recurring' }>;
    expect(getRecurringEventRule(yearlyEvent)).toBe('FREQ=YEARLY;BYMONTH=11;BYDAY=4TH');
  });

  it('keeps floating UNTIL without Z for floating timed series (RFC 5545 §3.3.10)', () => {
    expect(normalizeRRuleUntil('FREQ=WEEKLY;UNTIL=20261231', false, undefined, true)).toBe(
      'FREQ=WEEKLY;UNTIL=20261231T235959'
    );
    expect(normalizeRRuleUntil('FREQ=WEEKLY;UNTIL=20261231', false)).toBe(
      'FREQ=WEEKLY;UNTIL=20261231T235959Z'
    );
    expect(normalizeRRuleUntil('FREQ=WEEKLY;UNTIL=20261231T120000Z', false, 'floating')).toBe(
      'FREQ=WEEKLY;UNTIL=20261231T120000'
    );
    expect(normalizeRRuleUntil('FREQ=WEEKLY;UNTIL=20261231T120000', false, 'Europe/Berlin')).toBe(
      'FREQ=WEEKLY;UNTIL=20261231T110000Z'
    );
  });
});
