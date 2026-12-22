import { TemplateEngine } from './TemplateEngine';
import { OFCEvent } from '../../types';
import { areEventsEqual } from '../../core/cache/areEventsEqual';

describe('TemplateEngine attendees placeholders & areEventsEqual (#345, #420)', () => {
  const meetingEvent: OFCEvent = {
    title: 'Weekly Sync',
    type: 'single',
    date: '2026-06-15',
    endDate: null,
    allDay: false,
    startTime: '10:00',
    endTime: '11:00',
    attendees: [
      { name: 'Alice $100', email: 'alice@example.com', responseStatus: 'accepted' },
      { email: 'bob@example.com', responseStatus: 'tentative' }
    ]
  };

  it('renders {{attendees}}, {{attendeesList}}, and {{attendeesEmails}} safely', () => {
    const template = 'Inline: {{attendees}}\nEmails: {{attendeesEmails}}\nList:\n{{attendeesList}}';
    const rendered = TemplateEngine.render(template, meetingEvent, 'Work');
    expect(rendered).toBe(
      'Inline: Alice $100, bob@example.com\n' +
        'Emails: alice@example.com, bob@example.com\n' +
        'List:\n' +
        '- Alice $100\n' +
        '- bob@example.com'
    );
  });

  it('renders empty strings when attendees are absent', () => {
    const plainEvent: OFCEvent = {
      title: 'Solo Focus',
      type: 'single',
      date: '2026-06-15',
      endDate: null,
      allDay: true
    };
    expect(
      TemplateEngine.render('{{attendees}}|{{attendeesList}}|{{attendeesEmails}}', plainEvent)
    ).toBe('||');
  });

  it('uses single-pass replacement so literal {{attendees}} in description is not re-substituted', () => {
    const trickyEvent: OFCEvent = {
      ...meetingEvent,
      description: 'Literal placeholder {{attendees}} should stay intact'
    };
    const rendered = TemplateEngine.render(
      'Desc: {{description}}\nWho: {{attendees}}',
      trickyEvent
    );
    expect(rendered).toBe(
      'Desc: Literal placeholder {{attendees}} should stay intact\nWho: Alice $100, bob@example.com'
    );
  });

  it('detects changes to eventColor and attendees in areEventsEqual', () => {
    const base: OFCEvent = { ...meetingEvent, eventColor: '#7986cb' };
    expect(areEventsEqual(base, { ...base })).toBe(true);
    expect(areEventsEqual(base, { ...base, eventColor: '#d50000' })).toBe(false);
    expect(
      areEventsEqual(base, {
        ...base,
        attendees: [
          { name: 'Alice $100', email: 'alice@example.com', responseStatus: 'declined' },
          { email: 'bob@example.com', responseStatus: 'tentative' }
        ]
      })
    ).toBe(false);
  });
});
