/**
 * @file ICalLineScanner.ts
 * @brief Pure RFC 5545 content-line scanner & sanitizer (zero `ical.js` dependency).
 *
 * @description
 * Handles line unfolding, single/multi-colon TZID quoting and `%3A` encoding/decoding,
 * semicolon-joined `DTSTART;...;RRULE:...` splitting, multi-value `EXDATE:v1,v2` expansion
 * into single-value lines, and lightweight inline `DTSTART`/`EXDATE` parsing.
 *
 * @license See LICENSE.md
 */

import { DateTime } from 'luxon';
import { isExplicitFloatingTimezone, toLuxonZoneName } from './TimezoneResolver';
import { toSeriesLocalDate } from './WallClockCodec';

const DATE_PROP_LINE_RE = /^(?:DTSTART|DTEND|DUE|EXDATE|RDATE|RECURRENCE-ID)\b/i;
const UNQUOTED_COLON_TZID_RE =
  /(;TZID=)([^";\r\n]*:[^"\r\n]*?)(?=;[A-Za-z0-9-]+=[^:\r\n]*:|:\s*\d{8}(?:T\d{6}Z?)?(?:\/|\s*,|\s*;|\s*$))/i;
const EXDATE_LINE_RE = /^EXDATE[;:]/i;
const TZID_PARAM_RE = /;TZID=(?:"([^"]*)"|([^;:]+))/i;
const VALUE_DATE_PARAM_RE = /;VALUE=DATE\b/i;
const ICAL_DATE_VALUE_RE = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/i;

export interface ParsedInlineDtstart {
  date: string;
  time: string | null;
  tzid?: string;
  isUtc: boolean;
  isDateOnly: boolean;
}

/**
 * Unfolds RFC 5545 folded content lines (`CRLF/LF` followed by a single space or tab).
 */
export function unfoldICalLines(text: string): string {
  return text.replace(/\r?\n[ \t]/g, '');
}

/**
 * Encodes all colons in a `TZID` as `%3A` for `rrule.js` (which otherwise splits on the
 * first colon even inside quotes).
 */
export function encodeRRuleTzid(zone: string): string {
  return zone.replace(/:/g, '%3A');
}

/**
 * Restores all `%3A` escapes back to colons (global, case-insensitive).
 */
export function decodeRRuleTzid(raw: string): string {
  return raw.replace(/%3A/gi, ':');
}

/**
 * Wraps an unquoted `;TZID=` parameter containing colons (e.g. `UTC+05:45`,
 * `(UTC+05:45) Custom`, `Custom:Org:UTC+05:45`) in double quotes on RFC 5545
 * date/time property lines so `ical.js` parses it correctly.
 */
export function quoteICalPropertyTzidParam(line: string): string {
  if (!DATE_PROP_LINE_RE.test(line)) {
    return line;
  }
  return line.replace(UNQUOTED_COLON_TZID_RE, '$1"$2"');
}

/**
 * Quotes unquoted colon-containing `TZID` parameters across every line of an ICS text.
 */
export function quoteUnquotedColonTzids(icsText: string): string {
  const eol = icsText.includes('\r\n') ? '\r\n' : '\n';
  return icsText.split(/\r?\n/).map(quoteICalPropertyTzidParam).join(eol);
}

/**
 * Returns the index of the `:` separating an RFC 5545 property name/parameters from its value,
 * quoting unquoted colon `TZID`s first and skipping any `:` inside DQUOTE-quoted parameters.
 */
export function findICalValueSeparator(line: string): number {
  const quoted = quoteICalPropertyTzidParam(line);
  let inQuotes = false;
  for (let i = 0; i < quoted.length; i++) {
    const ch = quoted[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === ':' && !inQuotes) return i;
  }
  return -1;
}

/**
 * Splits a raw recurrence text into clean trimmed RFC 5545 lines:
 * - Unfolds continuation lines first.
 * - Splits single-line semicolon-joined `DTSTART...;RRULE:...` or `DTSTART...;FREQ=...`
 *   into separate `DTSTART...` and `RRULE:...` lines without discarding the rule.
 */
export function splitICalRecurrenceLines(rawText: string): string[] {
  const unfolded = unfoldICalLines(rawText).trim();
  if (!unfolded) {
    return [];
  }

  const out: string[] = [];
  for (const rawLine of unfolded.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    if (/^DTSTART[;:]/i.test(line)) {
      const joinedMatch = /(:\d{8}(?:T\d{6}Z?)?);((?:RRULE:)?FREQ=.*)$/i.exec(line);
      if (joinedMatch && joinedMatch.index > 0) {
        const dtstartPart = line.slice(0, joinedMatch.index + joinedMatch[1].length).trim();
        const ruleBody = joinedMatch[2].trim();
        if (dtstartPart) out.push(dtstartPart);
        if (ruleBody) out.push(/^RRULE:/i.test(ruleBody) ? ruleBody : `RRULE:${ruleBody}`);
        continue;
      }

      const rruleMatch = /;(RRULE:.*)$/i.exec(line);
      if (rruleMatch && rruleMatch.index > 0) {
        const dtstartPart = line.slice(0, rruleMatch.index).trim();
        const rulePart = rruleMatch[1].trim();
        if (dtstartPart) out.push(dtstartPart);
        if (rulePart) out.push(rulePart);
        continue;
      }

      const sep = findICalValueSeparator(line);
      if (sep > 0) {
        const valueArea = line.slice(sep + 1);
        const freqIdx = valueArea.search(/;FREQ=/i);
        if (freqIdx > 0) {
          const dtstartPart = line.slice(0, sep + 1 + freqIdx).trim();
          const ruleBody = valueArea.slice(freqIdx + 1).trim();
          if (dtstartPart) out.push(dtstartPart);
          if (ruleBody) out.push(/^RRULE:/i.test(ruleBody) ? ruleBody : `RRULE:${ruleBody}`);
          continue;
        }
      }
    }

    out.push(line);
  }

  return out;
}

/**
 * Extracts the primary `RRULE:...` / `FREQ=...` line from raw recurrence text,
 * stripping any inline `DTSTART` / `EXDATE` lines and unfolding continuation lines.
 */
export function extractPrimaryRRuleLine(rawText: string): string | null {
  const cleaned = splitICalRecurrenceLines(rawText).filter(
    line => !/^DTSTART[;:]/i.test(line) && !/^EXDATE[;:]/i.test(line)
  );
  return (
    cleaned.find(line => /^RRULE:/i.test(line)) ??
    cleaned.find(line => /^FREQ=/i.test(line)) ??
    cleaned[0] ??
    null
  );
}

/**
 * Splits a comma-separated `EXDATE` line into one `EXDATE<params>:<singleValue>` line per
 * non-empty value (ignoring trailing commas). Non-`EXDATE` lines are returned unchanged.
 */
export function splitMultiValueExdateLine(line: string): string[] {
  if (!EXDATE_LINE_RE.test(line)) {
    return [line];
  }
  const quoted = quoteICalPropertyTzidParam(line);
  const sep = findICalValueSeparator(quoted);
  if (sep < 0) {
    return [line];
  }
  const head = quoted.slice(0, sep);
  const values = quoted
    .slice(sep + 1)
    .split(',')
    .map(v => v.trim())
    .filter(Boolean);
  if (values.length <= 1) {
    return values.length === 1 ? [`${head}:${values[0]}`] : [];
  }
  return values.map(v => `${head}:${v}`);
}

/**
 * Extracts `date`, optional `time`, `tzid`, `isUtc`, and `isDateOnly` from an inline `DTSTART` line.
 * Handles quoted/unquoted/multi-colon/`%3A` `TZID`s and preserves non-zero `:ss` seconds.
 */
export function parseInlineDtstartLine(line: string): ParsedInlineDtstart | null {
  const trimmed = line.trim();
  if (!/^DTSTART[;:]/i.test(trimmed)) {
    return null;
  }

  const quoted = quoteICalPropertyTzidParam(trimmed);
  const sep = findICalValueSeparator(quoted);
  if (sep < 0) {
    return null;
  }

  const head = quoted.slice(0, sep);
  const valuePart = quoted.slice(sep + 1).trim();
  const match = ICAL_DATE_VALUE_RE.exec(valuePart);
  if (!match) {
    return null;
  }

  const [, y, m, d, hh, mm, ss, z] = match;
  const date = `${y}-${m}-${d}`;
  const isDateOnly = VALUE_DATE_PARAM_RE.test(head) || !hh;
  const isUtc = Boolean(z);

  let tzid: string | undefined;
  const tzMatch = TZID_PARAM_RE.exec(head);
  if (tzMatch) {
    const rawTzid = (tzMatch[1] ?? tzMatch[2] ?? '').trim();
    if (rawTzid) {
      tzid = decodeRRuleTzid(rawTzid);
    }
  }

  if (isDateOnly) {
    return { date, time: null, tzid, isUtc: false, isDateOnly: true };
  }

  const time = ss && ss !== '00' ? `${hh}:${mm}:${ss}` : `${hh}:${mm}`;
  return { date, time, tzid, isUtc, isDateOnly: false };
}

/**
 * Extracts de-duplicated series-local `YYYY-MM-DD` dates from an inline `EXDATE` line
 * without `ical.js`. Projects UTC/zoned instants into `seriesTimezone` via `toSeriesLocalDate`
 * when known.
 */
export function parseInlineExdateLineToSeriesDates(
  line: string,
  seriesTimezone?: string | null
): string[] {
  const trimmed = line.trim();
  if (!EXDATE_LINE_RE.test(trimmed)) {
    return [];
  }

  const quoted = quoteICalPropertyTzidParam(trimmed);
  const sep = findICalValueSeparator(quoted);
  if (sep < 0) {
    return [];
  }

  const head = quoted.slice(0, sep);
  const hasValueDate = VALUE_DATE_PARAM_RE.test(head);
  let paramTzid: string | undefined;
  const tzMatch = TZID_PARAM_RE.exec(head);
  if (tzMatch) {
    const rawTzid = (tzMatch[1] ?? tzMatch[2] ?? '').trim();
    if (rawTzid) {
      paramTzid = decodeRRuleTzid(rawTzid);
    }
  }

  const out: string[] = [];
  for (const rawVal of quoted.slice(sep + 1).split(',')) {
    const val = rawVal.trim();
    if (!val) continue;
    const match = ICAL_DATE_VALUE_RE.exec(val);
    if (!match) continue;
    const [, y, m, d, hh, mm, ss, z] = match;
    if (hasValueDate || !hh) {
      out.push(`${y}-${m}-${d}`);
      continue;
    }

    const isoLocal = `${y}-${m}-${d}T${hh}:${mm}:${ss}`;
    if (z) {
      const utcDt = DateTime.fromISO(`${isoLocal}Z`, { zone: 'utc' });
      const projected = toSeriesLocalDate(utcDt, seriesTimezone);
      if (projected) out.push(projected);
    } else if (paramTzid && !isExplicitFloatingTimezone(paramTzid)) {
      const zone = toLuxonZoneName(paramTzid);
      if (zone) {
        const zonedDt = DateTime.fromISO(isoLocal, { zone });
        const projected = toSeriesLocalDate(zonedDt, seriesTimezone);
        if (projected) out.push(projected);
      } else {
        out.push(`${y}-${m}-${d}`);
      }
    } else {
      out.push(`${y}-${m}-${d}`);
    }
  }

  return [...new Set(out)];
}
