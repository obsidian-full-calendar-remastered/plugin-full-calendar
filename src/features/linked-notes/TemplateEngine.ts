import { OFCEvent } from '../../types';
import { DateTime } from 'luxon';

export class TemplateEngine {
  static get DEFAULT_TEMPLATE(): string {
    return `# {{title}}

**Date**: {{date}}
**Time**: {{timeString}}
**Location**: {{location}}
**Calendar**: {{calendarName}}

## Description
{{description}}

## Notes
- `;
  }

  static render(
    template: string,
    event: OFCEvent,
    calendarName = '',
    instanceDate?: string
  ): string {
    const formatDate = (dateStr: string | null | undefined) => {
      if (!dateStr) return '';
      return DateTime.fromISO(dateStr).toLocaleString(DateTime.DATE_HUGE);
    };

    const formatTime = (timeStr: string | null | undefined) => {
      if (!timeStr) return '';
      return DateTime.fromFormat(timeStr, 'HH:mm').toLocaleString(DateTime.TIME_SIMPLE);
    };

    const dateVal =
      instanceDate ||
      (event.type === 'single'
        ? event.date
        : event.type === 'recurring' && event.startRecur
          ? event.startRecur
          : event.type === 'rrule'
            ? event.startDate
            : '');

    const dateString = formatDate(dateVal);

    const timeString = event.allDay
      ? 'All Day'
      : `${event.startTime ? formatTime(event.startTime) : ''} - ${event.endTime ? formatTime(event.endTime) : ''}`;

    const attendeeNames = (event.attendees || [])
      .map(a => a.name?.trim() || a.email?.trim() || '')
      .filter(Boolean);
    const attendeeEmails = (event.attendees || []).map(a => a.email?.trim() || '').filter(Boolean);

    const replacements: Record<string, string> = {
      title: event.title || '',
      description: event.description || '',
      date: dateString,
      timeString: timeString,
      location: event.location || '',
      calendarName: calendarName,
      url: event.url || '',
      attendees: attendeeNames.join(', '),
      attendeesList: attendeeNames.map(n => `- ${n}`).join('\n'),
      attendeesEmails: attendeeEmails.join(', ')
    };

    const lookup = new Map(Object.entries(replacements).map(([k, v]) => [k.toLowerCase(), v]));
    return template.replace(/\{\{\s*([a-zA-Z]+)\s*\}\}/g, (match, key: string) => {
      const replacement = lookup.get(key.toLowerCase());
      return replacement !== undefined ? replacement : match;
    });
  }
}
