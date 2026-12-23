import * as React from 'react';
import { OFCEvent } from '../../types';
import { t } from '../../features/i18n/i18n';
import { DateTime } from 'luxon';
import { setIcon } from 'obsidian';
import { getEventUrlActions, linkify } from '../../utils/meetingUrl';
import { openExternalUrl } from '../../utils/openExternalUrl';
import { EventAttendeesList } from './EventAttendeesList';
import { getUpcomingOccurrences } from '../../core/time';
import { parseFlexibleTime, shiftEndDatePreservingSpan } from '../../utils/eventTimeUtils';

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
    if (!showInstances || (event.type !== 'rrule' && event.type !== 'recurring')) {
      return;
    }

    try {
      setInstances(getUpcomingOccurrences(event, { limit: 5 }));
    } catch (e) {
      console.error('Failed to expand recurring event instances', e);
      setInstances([]);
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
    return DateTime.fromJSDate(date, { zone: 'utc' }).toLocaleString({
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });
  };

  const formatTime = (timeStr: string) => {
    const parsed = parseFlexibleTime(timeStr);
    return parsed ? parsed.toLocaleString(DateTime.TIME_SIMPLE) : timeStr;
  };

  const anchorStartDate =
    event.type === 'single'
      ? event.date
      : event.type === 'recurring'
        ? event.startRecur || ''
        : event.type === 'rrule'
          ? event.startDate
          : '';
  const displayStartDate = instanceDate || anchorStartDate;
  const displayEndDate =
    event.endDate && anchorStartDate && event.endDate !== anchorStartDate
      ? instanceDate
        ? shiftEndDatePreservingSpan(anchorStartDate, event.endDate, instanceDate)
        : event.endDate
      : '';

  const dateString = displayStartDate
    ? displayEndDate && displayEndDate !== displayStartDate
      ? `${formatDate(displayStartDate)} - ${formatDate(displayEndDate)}`
      : formatDate(displayStartDate)
    : '';

  const timeString = event.allDay
    ? t('modals.editEvent.fields.options.allDay')
    : event.startTime && event.endTime
      ? `${formatTime(event.startTime)} - ${formatTime(event.endTime)}`
      : event.startTime
        ? formatTime(event.startTime)
        : '';

  const isRecurring = event.type === 'rrule' || event.type === 'recurring';

  return (
    <div className="full-calendar-event-details">
      <div className="modal-header event-details-header">
        <div className="u-flex-align-center u-gap-8px">
          <div className="event-details-icon-box">
            <Icon name="calendar" />
          </div>
          <h2 className="event-details-title">{event.title || t('modals.editEvent.title.edit')}</h2>
        </div>
        {onOpenNote && (
          <button type="button" className="mod-subtle fc-open-note-btn" onClick={onOpenNote}>
            {t('modals.editEvent.buttons.openNote')}
          </button>
        )}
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
              {showInstances ? 'Hide series' : 'View series'}
            </span>
          )}
        </div>
      </div>

      {showInstances && instances.length > 0 && (
        <div className="event-details-row">
          <div className="event-details-icon" /> {/* Spacer */}
          <div className="event-details-content">
            <div className="ofc-upcoming-instances">
              <strong>Upcoming Instances:</strong>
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

      {(() => {
        const { locationUrl, meetingUrl } = getEventUrlActions(event);
        if (!meetingUrl && !locationUrl) {
          return null;
        }
        return (
          <div className="ofc-join-meeting-row">
            {locationUrl && locationUrl !== meetingUrl && (
              <button
                type="button"
                className="ofc-join-meeting-btn"
                onClick={() => openExternalUrl(locationUrl)}
              >
                <Icon name="external-link" />
                <span>{t('modals.editEvent.buttons.openLocationUrl')}</span>
              </button>
            )}
            {meetingUrl && (
              <button
                type="button"
                className="ofc-join-meeting-btn"
                onClick={() => openExternalUrl(meetingUrl)}
              >
                <Icon name="video" />
                <span>{t('modals.editEvent.buttons.joinMeeting')}</span>
              </button>
            )}
          </div>
        );
      })()}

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
                  onClick={e => {
                    e.preventDefault();
                    if (event.url) {
                      openExternalUrl(event.url);
                    }
                  }}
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

      <EventAttendeesList attendees={event.attendees} />

      <div className="event-details-row">
        <Icon name="calendar-days" />
        <div className="event-details-content">
          <span className="ofc-u-muted">{calendarName}</span>
        </div>
      </div>

      <hr className="modal-hr" />

      <div className="modal-footer">
        <div className="footer-actions-right u-ml-auto">
          <button type="button" className="mod-cta" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
