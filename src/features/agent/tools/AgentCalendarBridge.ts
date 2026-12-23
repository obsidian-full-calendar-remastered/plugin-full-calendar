/**
 * @file AgentCalendarBridge.ts
 * @brief Sandboxed bridge between Agent and the Full Calendar core API.
 *
 * @description
 * Enforces strict architectural boundaries:
 * 1. ZERO VAULT ACCESS: Does not touch or expose app.vault.
 * 2. WRITE-APPROVAL GATE: Calendar mutations are intercepted and returned as staged proposals.
 *    No event is ever written to disk or cache without explicit user confirmation.
 * 3. CATEGORY TAXONOMY: Enforces the 'Category - SubCategory - Title' standard.
 *
 * @license See LICENSE.md
 */

import { PluginState } from '../../../core/PluginState';
import type { OFCEvent } from '../../../types';
import { validateEvent } from '../../../types/schema';
import { DateTime } from 'luxon';
import {
  expandEventOccurrences,
  resolveEffectiveTimezone,
  type ExpandedEventOccurrence
} from '../../../core/time';
import {
  extractCleanTitle,
  normalizeEventTitleFields,
  normalizeOptionalField
} from '../domain/eventTitleNormalizer';
import type {
  EventProposal,
  CreateEventProposal,
  UpdateEventProposal,
  DeleteEventProposal,
  BatchCreateProposal,
  BatchCreateItem,
  CurrentTimeInfo
} from '../types';
import type { AgentAuditLogger } from '../core/AgentAuditLogger';
import { canonicalJson, computeProposalApprovalHash, sha256HexSync } from '../domain/crypto/sha256';
import { generateRandomId } from '../domain/crypto/randomId';

export const PROPOSAL_TTL_MS = 5 * 60 * 1000;
const MUTATION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_MUTATION_HISTORY = 500;
const MAX_GET_EVENTS_RESULTS = 60;
const EXPLICIT_OFFSET_RE = /T.*(?:[zZ]|[+-]\d{2}(?::?\d{2})?)$/;

/**
 * Parses an agent-supplied query bound (`YYYY-MM-DD`, `YYYY/MM/DD`, or ISO date-time) into the
 * start of that calendar day in `zone`. Returns `null` for malformed or non-existent dates.
 */
function parseQueryDay(raw: string, zone: string): DateTime | null {
  const trimmed = (raw || '').trim().replace(/^(\d{4})\/(\d{2})\/(\d{2})$/, '$1-$2-$3');
  if (!trimmed) return null;
  const dt = EXPLICIT_OFFSET_RE.test(trimmed)
    ? DateTime.fromISO(trimmed, { setZone: true }).setZone(zone)
    : DateTime.fromISO(trimmed, { zone });
  return dt.isValid ? dt.startOf('day') : null;
}

export class AgentCalendarBridge {
  private pendingProposals: Map<string, EventProposal> = new Map();
  private inFlightProposalIds: Set<string> = new Set();
  private appliedMutationKeys: Map<string, number> = new Map();
  private logger?: AgentAuditLogger;

  constructor(logger?: AgentAuditLogger) {
    this.logger = logger;
  }

  private generateId(prefix: string): string {
    return generateRandomId(prefix);
  }

  public isProposalInFlight(proposalId: string): boolean {
    return this.inFlightProposalIds.has(proposalId);
  }

  public isProposalActionable(proposal: EventProposal): boolean {
    if (proposal.status !== 'PENDING' && proposal.status !== 'FAILED') {
      return false;
    }
    if (!this.pendingProposals.has(proposal.id) || this.inFlightProposalIds.has(proposal.id)) {
      return false;
    }
    if (proposal.expiresAt !== undefined && Date.now() > proposal.expiresAt) {
      return false;
    }
    return true;
  }

  private buildValidatedSingleEvent(params: {
    cleanTitle: string;
    category?: string;
    subCategory?: string;
    normDate: string;
    normEndDate?: string | null;
    allDay: boolean;
    startTime?: string;
    endTime?: string;
    description?: string;
    location?: string;
  }): {
    cleanTitle: string;
    category?: string;
    subCategory?: string;
    eventData: OFCEvent;
  } | null {
    const enableCat = PluginState.getSettings().enableAdvancedCategorization;
    const normalized = normalizeEventTitleFields({
      rawTitle: params.cleanTitle,
      category: params.category,
      subCategory: params.subCategory,
      enableAdvancedCategorization: enableCat
    });
    if (!normalized.title) {
      return null;
    }

    const normEndDate = params.normEndDate ?? null;

    let eventData: OFCEvent;
    if (params.allDay) {
      eventData = {
        title: normalized.title,
        type: 'single',
        date: params.normDate,
        endDate: normEndDate,
        allDay: true,
        category: normalized.category,
        subCategory: normalized.subCategory,
        description: params.description,
        location: params.location
      };
    } else {
      const startTime = this.normalizeIsoTime(params.startTime, '09:00');
      let endTime = this.normalizeIsoTime(params.endTime, '10:00');
      if (startTime >= endTime && !normEndDate) {
        const [h, m] = startTime.split(':').map(Number);
        endTime = `${String((h + 1) % 24).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      }
      eventData = {
        title: normalized.title,
        type: 'single',
        date: params.normDate,
        endDate: normEndDate,
        allDay: false,
        startTime,
        endTime,
        category: normalized.category,
        subCategory: normalized.subCategory,
        description: params.description,
        location: params.location
      };
    }

    if (!validateEvent(eventData)) {
      return null;
    }
    return {
      cleanTitle: normalized.title,
      category: normalized.category,
      subCategory: normalized.subCategory,
      eventData
    };
  }

  private finalizeProposalSecurity<T extends EventProposal>(proposal: T): T {
    proposal.expiresAt = proposal.createdAt + PROPOSAL_TTL_MS;
    proposal.mutationIdempotencyKey = this.generateId('mut');
    proposal.approvalHash = computeProposalApprovalHash(proposal);
    return proposal;
  }

  private recordMutationKey(key: string): void {
    const now = Date.now();
    this.appliedMutationKeys.set(key, now);
    if (this.appliedMutationKeys.size > MAX_MUTATION_HISTORY) {
      const cutoff = now - MUTATION_RETENTION_MS;
      for (const [k, ts] of this.appliedMutationKeys.entries()) {
        if (ts < cutoff || this.appliedMutationKeys.size > MAX_MUTATION_HISTORY) {
          this.appliedMutationKeys.delete(k);
        }
      }
    }
  }

  public getPendingProposals(): EventProposal[] {
    return Array.from(this.pendingProposals.values());
  }

  // ==========================================================================
  // UNLIMITED READ API (SILENT EXECUTION)
  // ==========================================================================

  public getCurrentTime(atMs: number = Date.now()): CurrentTimeInfo {
    const now = new Date(atMs);
    const settings = PluginState.getSettings();
    const systemTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const desiredTz = settings.displayTimezone || systemTz;

    let activeTz = desiredTz;
    let parts: Intl.DateTimeFormatPart[];
    const formatWithTz = (tz: string) =>
      new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        weekday: 'long'
      }).formatToParts(now);

    try {
      parts = formatWithTz(desiredTz);
    } catch {
      activeTz = systemTz;
      parts = formatWithTz(systemTz);
    }

    const partValue = (type: Intl.DateTimeFormatPartTypes): string =>
      parts.find(p => p.type === type)?.value ?? '';
    const hourRaw = partValue('hour');
    const hour = hourRaw === '24' ? '00' : hourRaw;
    const isoDate = `${partValue('year')}-${partValue('month')}-${partValue('day')}`;
    const timeStr = `${hour}:${partValue('minute')}`;

    return {
      currentIsoTimestamp: now.toISOString(),
      currentDate: isoDate,
      currentTime24h: timeStr,
      dayOfWeek: partValue('weekday'),
      displayTimezone: activeTz,
      timeFormat24h: settings.timeFormat24h
    };
  }

  public getCalendarSources(): {
    id: string;
    name: string;
    color: string;
    type: string;
    canCreate: boolean;
    canEdit: boolean;
    isDefault: boolean;
  }[] {
    const registry = PluginState.getProviderRegistry();
    const sources = registry.getAllSources();
    const defaultCalId = PluginState.getSettings().defaultCalendarId;

    return sources.map(s => {
      const instance = registry.getInstance(s.id);
      const caps = instance ? instance.getCapabilities() : { canCreate: false, canEdit: false };
      return {
        id: s.id,
        name: s.name || 'Unnamed Calendar',
        color: s.color,
        type: s.type,
        canCreate: caps.canCreate,
        canEdit: caps.canEdit,
        isDefault: s.id === defaultCalId
      };
    });
  }

  public getUserCategories(): { name: string; color: string }[] {
    const settings = PluginState.getSettings();
    return settings.categorySettings || [];
  }

  public getEvents(
    startDate: string,
    endDate: string,
    calendarId?: string,
    category?: string
  ): Record<string, unknown>[] {
    const cache = PluginState.getCache();
    const settings = PluginState.getSettings();
    const displayZone = resolveEffectiveTimezone();

    // Query window: whole display-timezone days, half-open [start 00:00, (end + 1 day) 00:00).
    const windowStart = parseQueryDay(startDate, displayZone);
    const lastDay = parseQueryDay(endDate, displayZone);
    if (!windowStart || !lastDay || lastDay < windowStart) {
      return [];
    }
    const windowEnd = lastDay.plus({ days: 1 });

    const normCategory = category?.toLowerCase().trim();
    const enableCat = settings.enableAdvancedCategorization;
    const calNameById = new Map(
      (settings.calendarSources || []).map(s => [s.id, s.name || 'Unnamed'] as const)
    );
    const rows: { sortKey: string; title: string; row: Record<string, unknown> }[] = [];

    for (const source of cache.getAllEvents()) {
      if (calendarId && source.id !== calendarId) {
        continue;
      }
      const calName = calNameById.get(source.id) || 'Unnamed';

      for (const event of source.events) {
        const details = cache.store.getEventDetails(event.id);
        const eventData = details ? details.event : event.event;

        if (normCategory && (eventData.category || '').toLowerCase().trim() !== normCategory) {
          continue;
        }

        // Recurrence, exceptions, series bounds, DST and timezone projection are owned by the
        // `core/time` SSOT kernel — the same expander used by TimeEngine, EventDetails,
        // AvailabilityService and ChronoAnalyser. This bridge only projects the results.
        let occurrences: ExpandedEventOccurrence[];
        try {
          occurrences = expandEventOccurrences(eventData, windowStart, windowEnd, {
            displayTimezone: displayZone,
            maxCount: MAX_GET_EVENTS_RESULTS,
            halfOpen: true
          });
        } catch (err) {
          console.warn(`Full Calendar Agent: failed to expand "${eventData.title}":`, err);
          continue;
        }
        if (occurrences.length === 0) {
          continue;
        }

        const title = enableCat
          ? extractCleanTitle(eventData.title, eventData.category, eventData.subCategory)
          : eventData.title;
        const sourceEndTime = eventData.allDay ? undefined : eventData.endTime;

        for (const occ of occurrences) {
          const start = occ.allDay ? occ.start : occ.start.setZone(displayZone);
          const end = occ.allDay ? occ.end : occ.end.setZone(displayZone);
          const date = start.toISODate() as string;
          const occEndDate = end.toISODate() as string;
          const startTime = occ.allDay ? undefined : start.toFormat('HH:mm');
          // Untimed-end events get a synthetic 1h duration from the kernel; don't surface it.
          const hasRealEnd = occ.allDay || Boolean(sourceEndTime) || occEndDate !== date;

          rows.push({
            sortKey: `${date}|${occ.allDay ? 0 : 1}|${startTime ?? '00:00'}`,
            title,
            row: {
              id: event.id,
              calendarId: source.id,
              calendarName: calName,
              title,
              category: eventData.category,
              subCategory: eventData.subCategory,
              type: eventData.type,
              date,
              ...(hasRealEnd && occEndDate !== date ? { endDate: occEndDate } : {}),
              allDay: eventData.allDay,
              startTime,
              endTime: occ.allDay
                ? undefined
                : sourceEndTime
                  ? end.toFormat('HH:mm')
                  : sourceEndTime,
              description: eventData.description,
              location: eventData.location
            }
          });
        }
      }
    }

    rows.sort(
      (a, b) =>
        (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0) ||
        a.title.localeCompare(b.title)
    );
    return rows.slice(0, MAX_GET_EVENTS_RESULTS).map(r => r.row);
  }

  public getEventById(eventId: string): Record<string, unknown> | null {
    const cache = PluginState.getCache();
    const event = cache.getEventById(eventId);
    if (!event) return null;
    const details = cache.store.getEventDetails(eventId);
    const enableCat = PluginState.getSettings().enableAdvancedCategorization;
    const sanitizedEvent: OFCEvent = enableCat
      ? {
          ...event,
          title: extractCleanTitle(event.title, event.category, event.subCategory)
        }
      : { ...event };

    return {
      id: eventId,
      calendarId: details?.calendarId,
      event: sanitizedEvent
    };
  }

  // ==========================================================================
  // GATED MUTATION STAGING (CREATES PROPOSALS)
  // ==========================================================================

  private normalizeIsoDate(dateStr: string): string {
    const trimmed = (dateStr || '').trim().replace(/\//g, '-');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      throw new Error(`Invalid date format: "${dateStr}". Expected ISO format YYYY-MM-DD.`);
    }
    const [y, m, d] = trimmed.split('-').map(Number);
    const dateObj = new Date(y, m - 1, d);
    if (dateObj.getFullYear() !== y || dateObj.getMonth() !== m - 1 || dateObj.getDate() !== d) {
      throw new Error(`Invalid calendar date: "${dateStr}" does not exist.`);
    }
    return trimmed;
  }

  private normalizeIsoTime(timeStr?: string, defaultTime = '09:00'): string {
    if (!timeStr) return defaultTime;
    let trimmed = timeStr.trim();
    if (/^\d{1}:\d{2}$/.test(trimmed)) {
      trimmed = `0${trimmed}`;
    }
    if (!/^\d{2}:\d{2}$/.test(trimmed)) {
      return defaultTime;
    }
    const [h, m] = trimmed.split(':').map(Number);
    if (h < 0 || h > 23 || m < 0 || m > 59) {
      return defaultTime;
    }
    return trimmed;
  }

  private resolveWritableCalendar(targetCalendarId?: string): { id: string; name: string } {
    const allSources = this.getCalendarSources();
    const writableSources = allSources.filter(s => s.canCreate);
    if (writableSources.length === 0) {
      throw new Error('No writable calendars are configured in Full Calendar.');
    }

    if (targetCalendarId) {
      const normalized = targetCalendarId.toLowerCase().trim();
      const readOnlyMatch = allSources.find(
        s =>
          !s.canCreate && (s.id.toLowerCase() === normalized || s.name.toLowerCase() === normalized)
      );
      if (readOnlyMatch) {
        const available = writableSources.map(s => `"${s.name}"`).join(', ');
        throw new Error(
          `Calendar "${readOnlyMatch.name}" is read-only. Please select a writable calendar: ${available}`
        );
      }

      const match = writableSources.find(
        s => s.id.toLowerCase() === normalized || s.name.toLowerCase() === normalized
      );
      if (match) return { id: match.id, name: match.name };
    }

    // Default to default calendar or first writable
    const defaultCal = writableSources.find(s => s.isDefault) || writableSources[0];
    return { id: defaultCal.id, name: defaultCal.name };
  }

  public stageCreateEvent(params: {
    calendarId: string;
    title: string;
    category?: string;
    subCategory?: string;
    date: string;
    endDate?: string;
    allDay: boolean;
    startTime?: string;
    endTime?: string;
    description?: string;
    location?: string;
  }): CreateEventProposal {
    const cal = this.resolveWritableCalendar(params.calendarId);
    const cleanTitle = (params.title || '').trim();
    if (!cleanTitle) {
      throw new Error('Event title cannot be empty.');
    }

    const normDate = this.normalizeIsoDate(params.date);
    const normEndDate = params.endDate ? this.normalizeIsoDate(params.endDate) : null;
    const built = this.buildValidatedSingleEvent({
      cleanTitle,
      category: params.category,
      subCategory: params.subCategory,
      normDate,
      normEndDate,
      allDay: params.allDay,
      startTime: params.startTime,
      endTime: params.endTime,
      description: params.description,
      location: params.location
    });
    if (!built) {
      throw new Error(`Event validation failed for proposed event: ${cleanTitle}`);
    }
    const {
      cleanTitle: normalizedTitle,
      category: normalizedCategory,
      subCategory: normalizedSubCategory,
      eventData
    } = built;

    const proposal: CreateEventProposal = this.finalizeProposalSecurity({
      id: this.generateId('prop_create'),
      type: 'CREATE',
      status: 'PENDING',
      createdAt: Date.now(),
      calendarId: cal.id,
      calendarName: cal.name,
      cleanTitle: normalizedTitle,
      category: normalizedCategory,
      subCategory: normalizedSubCategory,
      eventData
    });

    this.pendingProposals.set(proposal.id, proposal);
    this.logger?.proposal('Created proposal', 'CREATE', {
      proposalId: proposal.id,
      title: eventData.title
    });
    return proposal;
  }

  public stageUpdateEvent(
    eventId: string,
    updates: Partial<{
      title: string;
      category: string;
      subCategory: string;
      date: string;
      allDay: boolean;
      startTime: string;
      endTime: string;
      description: string;
    }>
  ): UpdateEventProposal {
    const cache = PluginState.getCache();
    const original = cache.getEventById(eventId);
    if (!original) {
      throw new Error(`Event with ID "${eventId}" not found.`);
    }
    const details = cache.store.getEventDetails(eventId);
    const calId = details?.calendarId || '';
    const calSources = this.getCalendarSources();
    const calName = calSources.find(s => s.id === calId)?.name || 'Calendar';

    const updated = JSON.parse(JSON.stringify(original)) as OFCEvent;
    const changedFields: Record<string, { old: unknown; new: unknown }> = {};
    const enableCat = PluginState.getSettings().enableAdvancedCategorization;

    if (enableCat) {
      const originalCleanTitle = extractCleanTitle(
        original.title,
        original.category,
        original.subCategory
      );
      const nextCategory =
        updates.category !== undefined
          ? normalizeOptionalField(updates.category)
          : normalizeOptionalField(original.category);
      const nextSubCategory = nextCategory
        ? updates.subCategory !== undefined
          ? normalizeOptionalField(updates.subCategory)
          : normalizeOptionalField(original.subCategory)
        : undefined;

      if (nextCategory !== original.category) {
        changedFields['category'] = { old: original.category, new: nextCategory };
      }
      if (nextSubCategory !== original.subCategory) {
        changedFields['subCategory'] = { old: original.subCategory, new: nextSubCategory };
      }

      updated.category = nextCategory;
      updated.subCategory = nextSubCategory;

      let nextCleanTitle = originalCleanTitle;
      if (updates.title !== undefined) {
        const trimmedTitle = updates.title.trim();
        if (!trimmedTitle) {
          throw new Error('Event title cannot be empty.');
        }
        nextCleanTitle = extractCleanTitle(trimmedTitle, nextCategory, nextSubCategory);
        if (!nextCleanTitle) {
          throw new Error('Event title cannot be empty.');
        }
      }

      updated.title = nextCleanTitle;
      if (updates.title !== undefined && nextCleanTitle !== originalCleanTitle) {
        changedFields['title'] = { old: originalCleanTitle, new: nextCleanTitle };
      }
    } else {
      updated.category = undefined;
      updated.subCategory = undefined;
      if (updates.title !== undefined) {
        const trimmedTitle = updates.title.trim();
        if (!trimmedTitle) {
          throw new Error('Event title cannot be empty.');
        }
        updated.title = trimmedTitle;
        if (trimmedTitle !== original.title) {
          changedFields['title'] = { old: original.title, new: trimmedTitle };
        }
      }
    }

    if (updates.date !== undefined && updated.type !== 'single') {
      throw new Error(
        'Cannot reschedule a single occurrence date of a recurring event via propose_update_event; updating a recurring event modifies the entire series.'
      );
    }
    if (updates.date !== undefined && updated.type === 'single') {
      const normDate = this.normalizeIsoDate(updates.date);
      changedFields['date'] = {
        old: original.type === 'single' ? original.date : undefined,
        new: normDate
      };
      updated.date = normDate;
    }
    if (updates.allDay !== undefined) {
      changedFields['allDay'] = { old: updated.allDay, new: updates.allDay };
      updated.allDay = updates.allDay;
    }
    if (updates.startTime !== undefined && !updated.allDay) {
      const normStart = this.normalizeIsoTime(updates.startTime, updated.startTime || '09:00');
      changedFields['startTime'] = { old: updated.startTime, new: normStart };
      updated.startTime = normStart;
    }
    if (updates.endTime !== undefined && !updated.allDay) {
      const normEnd = this.normalizeIsoTime(updates.endTime, updated.endTime || '10:00');
      changedFields['endTime'] = { old: updated.endTime, new: normEnd };
      updated.endTime = normEnd;
    }
    if (updates.description !== undefined) {
      changedFields['description'] = { old: updated.description, new: updates.description };
      updated.description = updates.description;
    }

    const proposal: UpdateEventProposal = this.finalizeProposalSecurity({
      id: this.generateId('prop_update'),
      type: 'UPDATE',
      status: 'PENDING',
      createdAt: Date.now(),
      sourceSnapshotHash: sha256HexSync(canonicalJson(original)),
      recurrenceScope: original.type === 'single' ? 'single' : 'entire_series',
      calendarId: calId,
      calendarName: calName,
      eventId,
      originalEvent: original,
      updatedEvent: updated,
      changedFields
    });

    this.pendingProposals.set(proposal.id, proposal);
    this.logger?.proposal('Created proposal', 'UPDATE', { proposalId: proposal.id, eventId });
    return proposal;
  }

  public stageDeleteEvent(eventId: string, reason?: string): DeleteEventProposal {
    const cache = PluginState.getCache();
    const event = cache.getEventById(eventId);
    if (!event) {
      throw new Error(`Event with ID "${eventId}" not found.`);
    }
    const details = cache.store.getEventDetails(eventId);
    const calId = details?.calendarId || '';
    const calName = this.getCalendarSources().find(s => s.id === calId)?.name || 'Calendar';

    let enableCat: boolean;
    try {
      enableCat = Boolean(PluginState.getSettings().enableAdvancedCategorization);
    } catch {
      enableCat = false;
    }

    const eventDate =
      event.type === 'single'
        ? event.date
        : event.type === 'rrule'
          ? event.startDate
          : event.startRecur;
    const eventCategory = enableCat ? normalizeOptionalField(event.category) : undefined;
    const eventSubCategory =
      enableCat && eventCategory ? normalizeOptionalField(event.subCategory) : undefined;
    const displayTitle = enableCat
      ? extractCleanTitle(event.title, eventCategory, eventSubCategory) || event.title
      : event.title;

    const proposal: DeleteEventProposal = this.finalizeProposalSecurity({
      id: this.generateId('prop_delete'),
      type: 'DELETE',
      status: 'PENDING',
      createdAt: Date.now(),
      sourceSnapshotHash: sha256HexSync(canonicalJson(event)),
      recurrenceScope: event.type === 'single' ? 'single' : 'entire_series',
      calendarId: calId,
      calendarName: calName,
      eventId,
      eventTitle: displayTitle,
      eventDate,
      eventEndDate: event.endDate ?? undefined,
      eventAllDay: event.allDay,
      eventStartTime: event.allDay ? undefined : event.startTime,
      eventEndTime: event.allDay ? undefined : (event.endTime ?? undefined),
      eventRecurring: event.type === 'recurring' || event.type === 'rrule',
      eventCategory,
      eventSubCategory,
      reason
    });

    this.pendingProposals.set(proposal.id, proposal);
    this.logger?.proposal('Created proposal', 'DELETE', { proposalId: proposal.id, eventId });
    return proposal;
  }

  public stageBatchCreateEvents(
    calendarId: string,
    events: {
      title: string;
      category?: string;
      subCategory?: string;
      date: string;
      allDay: boolean;
      startTime?: string;
      endTime?: string;
      description?: string;
    }[]
  ): BatchCreateProposal {
    const cal = this.resolveWritableCalendar(calendarId);
    const items: BatchCreateItem[] = [];

    for (const ev of events) {
      const cleanTitle = (ev.title || '').trim();
      if (!cleanTitle) continue;

      let normDate: string;
      try {
        normDate = this.normalizeIsoDate(ev.date);
      } catch {
        continue;
      }

      const built = this.buildValidatedSingleEvent({
        cleanTitle,
        category: ev.category,
        subCategory: ev.subCategory,
        normDate,
        allDay: ev.allDay,
        startTime: ev.startTime,
        endTime: ev.endTime,
        description: ev.description
      });
      if (!built) continue;

      items.push({
        id: this.generateId('item'),
        selected: true,
        calendarId: cal.id,
        cleanTitle: built.cleanTitle,
        category: built.category,
        subCategory: built.subCategory,
        eventData: built.eventData
      });
    }

    if (items.length === 0) {
      throw new Error('No valid events could be staged from the provided batch data.');
    }

    const proposal: BatchCreateProposal = this.finalizeProposalSecurity({
      id: this.generateId('prop_batch'),
      type: 'BATCH_CREATE',
      status: 'PENDING',
      createdAt: Date.now(),
      calendarId: cal.id,
      calendarName: cal.name,
      items
    });

    this.pendingProposals.set(proposal.id, proposal);
    this.logger?.proposal('Created proposal', 'BATCH_CREATE', {
      proposalId: proposal.id,
      itemCount: items.length
    });
    return proposal;
  }

  // ==========================================================================
  // PROPOSAL EXECUTION / REJECTION (ONLY ON EXPLICIT USER CLICK)
  // ==========================================================================

  public getProposal(proposalId: string): EventProposal | undefined {
    return this.pendingProposals.get(proposalId);
  }

  public async commitProposal(
    proposalId: string,
    overrideCalendarId?: string,
    expectedApprovalHash?: string
  ): Promise<{ success: boolean; message: string }> {
    if (this.inFlightProposalIds.has(proposalId)) {
      return { success: false, message: 'Proposal is already being applied.' };
    }

    const proposal = this.pendingProposals.get(proposalId);
    if (!proposal) {
      return { success: false, message: 'Proposal not found or already processed.' };
    }
    if (proposal.status !== 'PENDING' && proposal.status !== 'FAILED') {
      return { success: false, message: `Proposal is already in status: ${proposal.status}` };
    }

    this.inFlightProposalIds.add(proposalId);
    try {
      if (
        proposal.mutationIdempotencyKey &&
        this.appliedMutationKeys.has(proposal.mutationIdempotencyKey)
      ) {
        proposal.status = 'FAILED';
        this.pendingProposals.delete(proposalId);
        return {
          success: false,
          message: 'Mutation was already executed (duplicate idempotency key).'
        };
      }

      if (proposal.expiresAt !== undefined && Date.now() > proposal.expiresAt) {
        proposal.status = 'FAILED';
        this.pendingProposals.delete(proposalId);
        return {
          success: false,
          message:
            'Proposal expired (5-minute limit). Please re-run the request to preview fresh changes.'
        };
      }

      const liveHash = computeProposalApprovalHash(proposal, overrideCalendarId);
      if (expectedApprovalHash !== undefined) {
        if (expectedApprovalHash !== liveHash) {
          proposal.status = 'FAILED';
          this.pendingProposals.delete(proposalId);
          return {
            success: false,
            message: 'Proposal arguments changed after preview. Approval invalidated for safety.'
          };
        }
      } else if (
        !overrideCalendarId &&
        proposal.type !== 'BATCH_CREATE' &&
        proposal.approvalHash &&
        proposal.approvalHash !== liveHash
      ) {
        proposal.status = 'FAILED';
        this.pendingProposals.delete(proposalId);
        return {
          success: false,
          message: 'Proposal arguments changed after preview. Approval invalidated for safety.'
        };
      }

      const cache = PluginState.getCache();
      const targetCalendarId = overrideCalendarId || proposal.calendarId;

      if (proposal.type === 'UPDATE' || proposal.type === 'DELETE') {
        const currentEvent = cache.getEventById(proposal.eventId);
        if (!currentEvent) {
          proposal.status = 'FAILED';
          this.pendingProposals.delete(proposalId);
          return { success: false, message: 'Target event no longer exists.' };
        }
        if (
          proposal.sourceSnapshotHash &&
          sha256HexSync(canonicalJson(currentEvent)) !== proposal.sourceSnapshotHash
        ) {
          proposal.status = 'FAILED';
          this.pendingProposals.delete(proposalId);
          return {
            success: false,
            message:
              'Target event changed since preview. Please request a fresh preview before applying.'
          };
        }
      }

      let enableCat: boolean;
      try {
        enableCat = Boolean(PluginState.getSettings().enableAdvancedCategorization);
      } catch {
        enableCat = false;
      }

      const sanitizeEventForSetting = (ev: OFCEvent): OFCEvent => {
        if (enableCat) {
          return ev;
        }
        const clone: OFCEvent = { ...ev };
        delete clone.category;
        delete clone.subCategory;
        return clone;
      };

      try {
        if (proposal.type === 'CREATE') {
          const ok = await cache.addEvent(
            targetCalendarId,
            sanitizeEventForSetting(proposal.eventData)
          );
          if (!ok) throw new Error('Cache refused to add event.');
        } else if (proposal.type === 'UPDATE') {
          const changedKeys = Object.keys(proposal.changedFields || {});
          if (
            !enableCat &&
            changedKeys.length > 0 &&
            changedKeys.every(f => f === 'category' || f === 'subCategory')
          ) {
            proposal.status = 'FAILED';
            this.pendingProposals.delete(proposalId);
            return {
              success: false,
              message: 'Advanced categorization is disabled; no remaining fields to update.'
            };
          }
          const ok = await cache.updateEventWithId(
            proposal.eventId,
            sanitizeEventForSetting(proposal.updatedEvent)
          );
          if (!ok) throw new Error('Cache refused to update event.');
        } else if (proposal.type === 'DELETE') {
          await cache.deleteEvent(proposal.eventId, { force: true });
        } else if (proposal.type === 'BATCH_CREATE') {
          const selected = proposal.items.filter(i => i.selected);
          if (selected.length === 0) {
            return { success: false, message: 'No items selected to import.' };
          }
          for (const item of selected) {
            const added = await cache.addEvent(
              targetCalendarId,
              sanitizeEventForSetting(item.eventData)
            );
            if (!added) {
              throw new Error(
                `Cache refused to add event: ${item.cleanTitle || item.eventData.title}`
              );
            }
            item.selected = false;
          }
        }

        proposal.status = 'APPROVED';
        if (proposal.mutationIdempotencyKey) {
          this.recordMutationKey(proposal.mutationIdempotencyKey);
        }
        this.pendingProposals.delete(proposalId);
        this.logger?.proposal('Proposal approved and applied', proposal.type, { proposalId });
        return { success: true, message: 'Event action applied successfully.' };
      } catch (err) {
        proposal.status = 'FAILED';
        const msg = err instanceof Error ? err.message : String(err);
        this.logger?.error('Failed to apply proposal', err as Error, { proposalId });
        return { success: false, message: `Failed to apply: ${msg}` };
      }
    } finally {
      this.inFlightProposalIds.delete(proposalId);
    }
  }

  public rejectProposal(proposalId: string, reason = 'Rejected by user'): boolean {
    const proposal = this.pendingProposals.get(proposalId);
    if (!proposal) return false;

    proposal.status = 'REJECTED';
    this.pendingProposals.delete(proposalId);
    this.logger?.proposal('Proposal rejected', proposal.type, { proposalId, reason });
    return true;
  }
}
