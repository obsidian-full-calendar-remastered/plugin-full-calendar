import * as React from 'react';
import { useState } from 'react';
import { setIcon } from 'obsidian';
import type { OFCAttendee } from '../../types';
import { t } from '../../features/i18n/i18n';

const COLLAPSED_ATTENDEE_LIMIT = 5;

const AttendeeIcon = ({ name }: { name: string }) => {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (ref.current) {
      setIcon(ref.current, name);
    }
  }, [name]);
  return <div ref={ref} className="ofc-attendees-icon" />;
};

function getStatusBadge(status?: OFCAttendee['responseStatus']): { symbol: string; label: string } {
  switch (status) {
    case 'accepted':
      return { symbol: '✓', label: t('modals.editEvent.fields.attendees.status.accepted') };
    case 'declined':
      return { symbol: '✕', label: t('modals.editEvent.fields.attendees.status.declined') };
    case 'tentative':
      return { symbol: '?', label: t('modals.editEvent.fields.attendees.status.tentative') };
    case 'needsAction':
      return { symbol: '•', label: t('modals.editEvent.fields.attendees.status.needsAction') };
    default:
      return { symbol: '', label: '' };
  }
}

export const EventAttendeesList: React.FC<{ attendees?: OFCAttendee[] }> = ({ attendees }) => {
  const [expanded, setExpanded] = useState(false);

  const validAttendees = (attendees ?? []).filter(a => Boolean(a.name?.trim() || a.email?.trim()));
  if (validAttendees.length === 0) {
    return null;
  }

  const hasOverflow = validAttendees.length > COLLAPSED_ATTENDEE_LIMIT;
  const visibleAttendees =
    hasOverflow && !expanded ? validAttendees.slice(0, COLLAPSED_ATTENDEE_LIMIT) : validAttendees;
  const hiddenCount = validAttendees.length - visibleAttendees.length;

  return (
    <div className="ofc-attendees-row">
      <AttendeeIcon name="users" />
      <div className="ofc-attendees-content">
        <div className="ofc-attendees-label">
          {t('modals.editEvent.fields.attendees.label', { count: validAttendees.length })}
        </div>
        <div className="ofc-attendees-chips">
          {visibleAttendees.map((attendee, idx) => {
            const display = attendee.name?.trim() || attendee.email?.trim() || '';
            const status = getStatusBadge(attendee.responseStatus);
            const tooltipParts = [
              attendee.name && attendee.email ? `${attendee.name} <${attendee.email}>` : display,
              status.label
            ].filter(Boolean);
            const accessibleLabel = tooltipParts.join(' — ');
            return (
              <span
                key={`${attendee.email ?? display}-${idx}`}
                className={`ofc-attendee-chip ${attendee.responseStatus ? `is-${attendee.responseStatus}` : ''}`}
                title={accessibleLabel}
                aria-label={accessibleLabel}
              >
                {status.symbol && (
                  <span className="ofc-attendee-status" aria-hidden="true">
                    {status.symbol}
                  </span>
                )}
                <span className="ofc-attendee-name">{display}</span>
              </span>
            );
          })}
          {hasOverflow && (
            <button
              type="button"
              className="ofc-attendees-toggle"
              aria-expanded={expanded}
              onClick={() => setExpanded(prev => !prev)}
            >
              {expanded
                ? t('modals.editEvent.fields.attendees.showLess')
                : t('modals.editEvent.fields.attendees.showMore', { count: hiddenCount })}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
