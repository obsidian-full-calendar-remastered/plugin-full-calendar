import * as React from 'react';
import { OFCEvent } from '../../types';
import { t } from '../../features/i18n/i18n';
import { DateTime } from 'luxon';
import { setIcon } from 'obsidian';
import { rrulestr } from 'rrule';
import { linkify } from '../../utils/meetingUrl';
import { resolveEffectiveTimezone } from '../../features/timezone/Timezone';

interface EventDetailsProps {
  event: OFCEvent;
  calendarName: string;
  location?: { path: string; lineNumber?: number } | null;
  instanceDate?: string;
  onClose: () => void;
  onOpenNote?: () => void;
}

const Icon = ({ name }: { name: string }) => {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (ref.current) {
      setIcon(ref.current, name);
    }
  }, [name]);
  return <div ref={ref} className="event-details-icon" />;
};

export const EventDetails: React.FC<EventDetailsProps> = ({
  event,
  calendarName,
  location,
  instanceDate,
  onClose,
  onOpenNote
}) => {
  const [showInstances, setShowInstances] = React.useState(false);
  const [instances, setInstances] = React.useState<Date[]>([]);

  React.useEffect(() => {
    if (showInstances && event.type === 'rrule' && event.rrule) {
      try {
        const rule = rrulestr(event.rrule);
        const nextInstances = rule.between(
          new Date(),
          new Date(Date.now() + 31536000000 * 2),
          true,
          (_date, i) => i < 5
        );
        setInstances(nextInstances);
      } catch (e) {
        console.error('Failed to parse RRULE', e);
      }
    }
  }, [showInstances, event]);

  const formatDate = (dateStr: string) => {
    return DateTime.fromISO(dateStr).toLocaleString({
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });
  };

  const formatJsDate = (date: Date) => {
    const displayZone = resolveEffectiveTimezone(event.timezone);
    return DateTime.fromJSDate(date)
      .setZone(event.allDay ? 'utc' : displayZone)
      .toLocaleString({
        weekday: 'short',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      });
  };

  const formatTime = (timeStr: string) => {
    return DateTime.fromFormat(timeStr, 'HH:mm').toLocaleString(DateTime.TIME_SIMPLE);
  };

  const dateString = instanceDate
    ? formatDate(instanceDate)
    : event.type === 'single'
      ? formatDate(event.date)
      : event.type === 'recurring' && event.startRecur
        ? formatDate(event.startRecur)
        : event.type === 'rrule'
          ? formatDate(event.startDate)
          : '';

  const timeString = event.allDay
    ? t('modals.editEvent.fields.options.allDay')
    : `${event.startTime ? formatTime(event.startTime) : ''} - ${event.endTime ? formatTime(event.endTime) : ''}`;

  const isRecurring = event.type === 'rrule' || event.type === 'recurring';

  return (
    <div className="full-calendar-event-details">
      <div className="modal-header event-details-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <div className="event-details-icon-box">
            <Icon name="calendar" />
          </div>
          <h2 className="event-details-title">{event.title || t('modals.editEvent.title.edit')}</h2>
        </div>
        <div className="ofc-modal-header-actions">
          {onOpenNote && (
            <button type="button" className="mod-subtle fc-open-note-btn" onClick={onOpenNote}>
              {t('modals.editEvent.buttons.openNote')}
            </button>
          )}
          <button
            type="button"
            className="clickable-icon ofc-modal-close-btn"
            aria-label={t('modals.editEvent.buttons.close')}
            title={t('modals.editEvent.buttons.close')}
            onClick={onClose}
          >
            <Icon name="x" />
          </button>
        </div>
      </div>

      <div className="event-details-row">
        <Icon name="clock" />
        <div className="event-details-content">
          <span>
            {dateString} {timeString}
          </span>
          {isRecurring && (
            <span className="event-details-action" onClick={() => setShowInstances(!showInstances)}>
              <Icon name="refresh-ccw" />
              {showInstances
                ? t('modals.editEvent.buttons.hideSeries')
                : t('modals.editEvent.buttons.viewSeries')}
            </span>
          )}
        </div>
      </div>

      {showInstances && instances.length > 0 && (
        <div className="event-details-row">
          <div className="event-details-icon" /> {/* Spacer */}
          <div className="event-details-content">
            <div className="ofc-upcoming-instances">
              <strong>{t('modals.editEvent.buttons.upcomingInstances')}</strong>
              <ul>
                {instances.map((date, i) => (
                  <li key={i}>{formatJsDate(date)}</li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}

      {event.location && (
        <div className="event-details-row">
          <Icon name="map-pin" />
          <div className="event-details-content">{linkify(event.location)}</div>
        </div>
      )}

      {(event.url || (location && location.path)) && (
        <div className="event-details-row">
          <Icon name="link" />
          <div className="event-details-content">
            {event.url && (
              <div style={{ marginBottom: location && location.path ? '8px' : '0px' }}>
                <a
                  href={event.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="event-link"
                >
                  {event.url}
                </a>
              </div>
            )}
            {location && location.path && (
              <span className="u-selectable u-clickable-accent" onClick={onOpenNote}>
                {location.path}
              </span>
            )}
          </div>
        </div>
      )}

      {event.description && (
        <div className="event-details-row">
          <Icon name="align-left" />
          <div className="event-details-content description">
            {event.description.split('\n').map((line, i) => (
              <React.Fragment key={i}>
                {linkify(line)}
                <br />
              </React.Fragment>
            ))}
          </div>
        </div>
      )}

      <div className="event-details-row">
        <Icon name="calendar-days" />
        <div className="event-details-content">
          <span className="ofc-u-muted">{calendarName}</span>
        </div>
      </div>

      <hr className="modal-hr" />

      <div className="modal-footer">
        <div className="footer-actions-right" style={{ marginLeft: 'auto' }}>
          <button type="button" className="mod-cta" onClick={onClose}>
            {t('modals.editEvent.buttons.close')}
          </button>
        </div>
      </div>
    </div>
  );
};
