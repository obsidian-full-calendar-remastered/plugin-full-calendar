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
import {
  areKeyboardHintsVisible,
  areKeyboardShortcutsActive,
  registerKeyboardController,
  unregisterKeyboardController
} from '../../features/keyboard/keyboardSettings';
import { isAltGraphEvent } from '../../features/keyboard/keymap';
import { isEditableElement, isModalTopMost } from '../../features/keyboard/guard';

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
  const [isAltPeeking, setIsAltPeeking] = React.useState(false);
  const [kbdEnvTick, setKbdEnvTick] = React.useState(0);
  const wrapRef = React.useRef<HTMLDivElement>(null);
  const [kbdWin, setKbdWin] = React.useState<Window | null>(() =>
    typeof window !== 'undefined' ? window : null
  );

  React.useEffect(() => {
    const win =
      wrapRef.current?.ownerDocument?.defaultView ??
      (typeof window !== 'undefined' ? window : null);
    setKbdWin(win);
    const bump = () => setKbdEnvTick(v => v + 1);
    const listener = { onKeyboardSettingsChanged: bump };
    registerKeyboardController(listener);
    win?.addEventListener('resize', bump);
    return () => {
      unregisterKeyboardController(listener);
      win?.removeEventListener('resize', bump);
    };
  }, []);

  void kbdEnvTick;
  const kbdEnabled = areKeyboardShortcutsActive(undefined, kbdWin);
  const showKbdHints = areKeyboardHintsVisible(undefined, kbdWin);
  const { locationUrl, meetingUrl } = getEventUrlActions(event);
  const isRecurring = event.type === 'rrule' || event.type === 'recurring';

  React.useEffect(() => {
    if (!kbdEnabled) return;
    const doc = wrapRef.current?.ownerDocument ?? activeDocument;
    const win = doc.defaultView ?? window;

    const onKeyDown = (evt: KeyboardEvent) => {
      if (evt.defaultPrevented || !isModalTopMost(wrapRef.current)) {
        setIsAltPeeking(false);
        return;
      }
      if (evt.key === 'Alt') {
        if (
          !evt.ctrlKey &&
          !evt.metaKey &&
          !isAltGraphEvent(evt) &&
          !evt.repeat &&
          !showKbdHints &&
          kbdEnabled
        ) {
          setIsAltPeeking(true);
        }
        return;
      }
      if (!evt.altKey || isAltGraphEvent(evt)) {
        setIsAltPeeking(false);
      }
      if (evt.ctrlKey || evt.metaKey || evt.altKey || evt.shiftKey || evt.isComposing) {
        return;
      }
      if (isEditableElement(evt.target)) {
        return;
      }

      const key = evt.key.length === 1 ? evt.key.toLowerCase() : evt.key;
      if (key === 'o' && onOpenNote) {
        evt.preventDefault();
        evt.stopPropagation();
        onOpenNote();
      } else if (key === 'j' && meetingUrl) {
        evt.preventDefault();
        evt.stopPropagation();
        openExternalUrl(meetingUrl);
      } else if (key === 'u' && locationUrl && locationUrl !== meetingUrl) {
        evt.preventDefault();
        evt.stopPropagation();
        openExternalUrl(locationUrl);
      } else if (key === 's' && isRecurring) {
        evt.preventDefault();
        evt.stopPropagation();
        setShowInstances(prev => !prev);
      } else if (key === 'q') {
        evt.preventDefault();
        evt.stopPropagation();
        onClose();
      }
    };

    const onKeyUp = (evt: KeyboardEvent) => {
      if (evt.key === 'Alt' || evt.key === 'AltGraph') setIsAltPeeking(false);
    };
    const onBlur = () => setIsAltPeeking(false);

    doc.addEventListener('keydown', onKeyDown);
    doc.addEventListener('keyup', onKeyUp);
    win.addEventListener('blur', onBlur);
    return () => {
      doc.removeEventListener('keydown', onKeyDown);
      doc.removeEventListener('keyup', onKeyUp);
      win.removeEventListener('blur', onBlur);
    };
  }, [kbdEnabled, showKbdHints, onOpenNote, meetingUrl, locationUrl, isRecurring, onClose]);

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

  const badge = (key: string): string | undefined => (kbdEnabled ? key : undefined);
  const rootCls = [
    'full-calendar-event-details',
    showKbdHints ? 'ofc-kbd-hints-on' : '',
    isAltPeeking ? 'ofc-kbd-peek' : ''
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div ref={wrapRef} className={rootCls}>
      <div className="modal-header event-details-header">
        <div className="u-flex-align-center u-gap-8px">
          <div className="event-details-icon-box">
            <Icon name="calendar" />
          </div>
          <h2 className="event-details-title">{event.title || t('modals.editEvent.title.edit')}</h2>
        </div>
        {onOpenNote && (
          <button
            type="button"
            className="mod-subtle fc-open-note-btn"
            data-ofc-kbd={badge('O')}
            onClick={onOpenNote}
          >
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
            <button
              type="button"
              className="event-details-action ofc-link-btn"
              data-ofc-kbd={badge('S')}
              onClick={() => setShowInstances(!showInstances)}
            >
              <Icon name="refresh-ccw" />
              {showInstances ? 'Hide series' : 'View series'}
            </button>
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
        if (!meetingUrl && !locationUrl) {
          return null;
        }
        return (
          <div className="ofc-join-meeting-row">
            {locationUrl && locationUrl !== meetingUrl && (
              <button
                type="button"
                className="ofc-join-meeting-btn"
                data-ofc-kbd={badge('U')}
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
                data-ofc-kbd={badge('J')}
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
            {location && location.path && onOpenNote && (
              <button
                type="button"
                className="u-selectable u-clickable-accent ofc-link-btn"
                onClick={onOpenNote}
              >
                {location.path}
              </button>
            )}
            {location && location.path && !onOpenNote && (
              <span className="u-selectable">{location.path}</span>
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
          <button type="button" className="mod-cta" data-ofc-kbd={badge('Q')} onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
