import * as React from 'react';
import { isHttpLocationUrl, normalizeEventLocation } from './eventLocation';
import { openExternalUrl } from './openExternalUrl';

const KNOWN_MEETING_EXACT_HOSTS = new Set([
  'meet.google.com',
  'hangouts.google.com',
  'teams.microsoft.com',
  'teams.microsoft.us',
  'teams.live.com',
  'meet.jit.si',
  'chime.aws'
]);

const KNOWN_MEETING_SUFFIX_HOSTS = [
  'zoom.us',
  'zoomgov.com',
  'webex.com',
  'whereby.com',
  'gotomeeting.com',
  'bluejeans.com',
  '8x8.vc'
];

function isKnownMeetingHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (KNOWN_MEETING_EXACT_HOSTS.has(host)) {
    return true;
  }
  return KNOWN_MEETING_SUFFIX_HOSTS.some(suffix => host === suffix || host.endsWith(`.${suffix}`));
}

function cleanCandidateUrl(raw: string): string | null {
  const { url } = splitTrailingUrlPunctuation(raw.trim());
  const decoded = url.replace(/&amp;/gi, '&');
  return isHttpLocationUrl(decoded) ? decoded : null;
}

/**
 * Splits trailing sentence punctuation and unbalanced closing brackets (`)` / `]`)
 * off a matched URL token so linkification never produces broken hrefs.
 */
function splitTrailingUrlPunctuation(rawUrl: string): { url: string; trailing: string } {
  let url = rawUrl;
  let trailing = '';
  while (url.length > 0) {
    const last = url[url.length - 1];
    if (/[.,;:!?'"`]/.test(last)) {
      trailing = last + trailing;
      url = url.slice(0, -1);
      continue;
    }
    if (last === ')' || last === ']') {
      const openChar = last === ')' ? '(' : '[';
      const openCount = url.split(openChar).length - 1;
      const closeCount = url.split(last).length - 1;
      if (closeCount > openCount) {
        trailing = last + trailing;
        url = url.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return { url, trailing };
}

/**
 * Injects a meeting URL into location or description idempotently.
 * If location is empty, it assigns the meeting URL to location.
 * Otherwise, it appends the meeting URL to the description unless already present.
 */
export function injectMeetingUrl(
  meetingUrl: string,
  location: string | undefined,
  description: string | undefined
): { location: string; description: string } {
  const trimmedUrl = meetingUrl.trim();
  const currentLoc = (location || '').trim();
  const currentDesc = (description || '').trim();

  if (!trimmedUrl) {
    return {
      location: currentLoc,
      description: currentDesc
    };
  }

  const normalizedDesc = currentDesc.replace(/&amp;/gi, '&');
  if (currentLoc.includes(trimmedUrl) || normalizedDesc.includes(trimmedUrl)) {
    return {
      location: currentLoc,
      description: currentDesc
    };
  }

  if (!currentLoc) {
    return {
      location: trimmedUrl,
      description: currentDesc
    };
  }

  const suffix = `meeting URL: ${trimmedUrl}`;
  const newDesc = currentDesc ? `${currentDesc}\n\n${suffix}` : suffix;
  return {
    location: currentLoc,
    description: newDesc
  };
}

/**
 * Extracts a joinable video conference URL from an event's description, location, or url.
 */
export function extractMeetingUrl(event: {
  location?: string | null;
  description?: string | null;
  url?: string | null;
}): string | null {
  const desc = event.description || '';
  const explicitMatch = /meeting URL:\s*(https?:\/\/[^\s<>"'`\])]+)/i.exec(desc);
  if (explicitMatch?.[1]) {
    const cleaned = cleanCandidateUrl(explicitMatch[1]);
    if (cleaned) {
      return cleaned;
    }
  }

  const fields = [event.location, event.url, desc];
  for (const field of fields) {
    if (!field) continue;
    const matches = field.match(/https?:\/\/[^\s<>"'`\])]+/gi);
    if (!matches) continue;
    for (const rawCandidate of matches) {
      const cleaned = cleanCandidateUrl(rawCandidate);
      if (!cleaned) continue;
      try {
        const parsed = new URL(cleaned);
        if (isKnownMeetingHost(parsed.hostname)) {
          return cleaned;
        }
      } catch {
        // Ignore malformed URLs
      }
    }
  }

  return null;
}

/**
 * Resolves the normalized HTTP(S) location URL and joinable video conference URL for an event.
 */
export function getEventUrlActions(event: {
  location?: string | null;
  description?: string | null;
  url?: string | null;
}): { locationUrl: string | null; meetingUrl: string | null } {
  const normalizedLoc = normalizeEventLocation(event.location);
  const locationUrl = normalizedLoc && isHttpLocationUrl(normalizedLoc) ? normalizedLoc : null;
  const meetingUrl = extractMeetingUrl(event);
  return { locationUrl, meetingUrl };
}

/**
 * Splits text by URL patterns and returns a mix of strings and clickable React <a> elements.
 */
export function linkify(text: string): React.ReactNode {
  if (!text) return '';
  const urlRegex = /(https?:\/\/[^\s<>"'`]+)/g;
  const parts = text.split(urlRegex);
  const nodes: (string | React.ReactElement)[] = [];
  parts.forEach((part, index) => {
    if (!part) return;
    if (part.startsWith('http://') || part.startsWith('https://')) {
      const { url, trailing } = splitTrailingUrlPunctuation(part);
      const cleanUrl = url.replace(/&amp;/gi, '&');
      if (cleanUrl && isHttpLocationUrl(cleanUrl)) {
        nodes.push(
          React.createElement(
            'a',
            {
              key: index,
              href: cleanUrl,
              target: '_blank',
              rel: 'noopener noreferrer',
              className: 'event-link',
              onClick: (e: React.MouseEvent) => {
                e.preventDefault();
                openExternalUrl(cleanUrl);
              }
            },
            cleanUrl
          )
        );
        if (trailing) {
          nodes.push(trailing);
        }
        return;
      }
    }
    nodes.push(part);
  });
  return nodes;
}
