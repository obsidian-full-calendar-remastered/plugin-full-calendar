/**
 * @file AgentGhostOverlayController.ts
 * @brief Obsidian Component orchestrating ghost projection, FullCalendar source sync, decorations, popover, and HUD.
 *
 * @license See LICENSE.md
 */

import type { Calendar, EventApi, EventClickArg } from '@fullcalendar/core';
import { DateTime } from 'luxon';
import { Component } from 'obsidian';
import type { FullCalendarSettings } from '../../types/settings';
import type { AgentEngine, AgentEngineEvent } from '../agent/core/AgentEngine';
import { ProposalActionExecutor } from '../agent/core/ProposalActionExecutor';
import { generateRandomId } from '../agent/domain/crypto/randomId';
import type { AgentCalendarBridge } from '../agent/tools/AgentCalendarBridge';
import type { EventProposal } from '../agent/types';
import { resolveEffectiveTimezone } from '../timezone/Timezone';
import { GhostActionPopover } from './GhostActionPopover';
import { GhostEventDecorator } from './GhostEventDecorator';
import { projectProposalsToGhosts } from './GhostProposalProjector';
import { GhostReviewHudBar } from './GhostReviewHudBar';
import { GHOST_EVENT_SOURCE_ID, type GhostEventMeta, type GhostProjection } from './types';

export interface AgentGhostOverlayControllerOptions {
  calendarContainerEl: HTMLElement;
  calendarApi: () => Calendar | null;
  engine: AgentEngine;
  bridge: AgentCalendarBridge;
  getSettings: () => FullCalendarSettings;
  onShowInChat: (proposalId: string, panelId: string) => void;
  fallbackEventClick: (info: EventClickArg) => void | Promise<void>;
  onEventMutated?: () => void;
}

export class AgentGhostOverlayController extends Component {
  private readonly panelId = generateRandomId('ghost-overlay');
  private unsubscribeEngine: (() => void) | null = null;
  private decorator: GhostEventDecorator;
  private executor: ProposalActionExecutor;
  private hudBar: GhostReviewHudBar;
  private activePopover: GhostActionPopover | null = null;
  private activePopoverProposalId: string | null = null;
  private expiryTimer: number | null = null;
  private hidden = false;
  private isSyncingSource = false;
  private navIndex = -1;
  private currentProjection: GhostProjection = {
    ghostEvents: [],
    inPlaceDecorations: new Map(),
    navigableTargets: [],
    pendingCount: 0,
    inViewCount: 0,
    offScreenCount: 0
  };

  constructor(private options: AgentGhostOverlayControllerOptions) {
    super();

    this.executor = new ProposalActionExecutor({
      engine: options.engine,
      bridge: options.bridge,
      originPanelId: this.panelId,
      onEventMutated: options.onEventMutated
    });

    this.decorator = new GhostEventDecorator({
      onApprove: proposalId => {
        this.activePopover?.close();
        void this.executor.approveProposal(proposalId);
      },
      onReject: proposalId => {
        this.activePopover?.close();
        void this.executor.rejectProposal(proposalId);
      },
      onToggleBatchItem: (proposalId, itemId) => {
        this.executor.toggleBatchItem(proposalId, itemId);
      },
      onHoverChange: proposalId => {
        this.decorator.setHighlightedProposal(this.options.calendarContainerEl, proposalId);
        this.options.engine.notifyProposalHover(proposalId, this.panelId);
      },
      isBusy: proposalId => this.executor.isInFlight(proposalId)
    });

    // Mount HUD inside calendarContainerEl so it centers over the calendar canvas (never over the Cockpit sidebar).
    this.hudBar = new GhostReviewHudBar(options.calendarContainerEl, {
      onPrev: () => this.stepProposal(-1),
      onNext: () => this.stepProposal(1),
      onToggleHidden: () => {
        this.hidden = !this.hidden;
        this.activePopover?.close();
        if (this.hidden) {
          this.decorator.setHighlightedProposal(this.options.calendarContainerEl, null);
          this.options.engine.notifyProposalHover(null, this.panelId);
        }
        this.sync();
      },
      onApproveAll: onProgress =>
        this.executor.approveAllPending(undefined, onProgress).then(() => undefined),
      onRejectAll: () => this.executor.rejectAllPending().then(() => undefined)
    });
  }

  public onload(): void {
    this.unsubscribeEngine = this.options.engine.subscribe(ev => {
      this.handleEngineEvent(ev);
    });
    this.sync();
  }

  public onunload(): void {
    this.unsubscribeEngine?.();
    this.unsubscribeEngine = null;
    this.clearExpiryTimer();
    this.activePopover?.close();
    this.activePopover = null;
    this.activePopoverProposalId = null;
    this.hudBar.destroy();
    this.decorator.destroy();
    this.removeGhostSource();
    this.decorator.clearInPlaceDecorations(this.options.calendarContainerEl);
  }

  public sync(): void {
    const cal = this.options.calendarApi();
    const proposals = this.options.engine.getProposals();
    this.recomputeProjection(cal, proposals);

    if (this.currentProjection.pendingCount === 0) {
      this.hidden = false;
      this.navIndex = -1;
      this.activePopover?.close();
    } else if (this.activePopover && this.activePopoverProposalId) {
      const activeTarget = proposals.find(p => p.id === this.activePopoverProposalId);
      if (!activeTarget || !this.isActionable(activeTarget)) {
        this.activePopover.close();
      }
    }

    this.scheduleExpirySync(proposals);
    this.syncGhostEventSource(cal);
    this.decorator.applyInPlaceDecorations(
      this.options.calendarContainerEl,
      this.currentProjection.inPlaceDecorations,
      this.hidden
    );
    this.hudBar.update({
      pendingCount: this.currentProjection.pendingCount,
      offScreenCount: this.currentProjection.offScreenCount,
      hidden: this.hidden
    });

    if (cal) {
      const pendingCalendarFocus = this.options.engine.consumePendingFocus?.('calendar');
      if (pendingCalendarFocus) {
        this.focusProposalOnCalendar(pendingCalendarFocus);
      }
    }
  }

  public syncAfterEventSourceReset(): void {
    const cal = this.options.calendarApi();
    if (!cal) {
      return;
    }
    this.syncGhostEventSource(cal);
    this.decorator.applyInPlaceDecorations(
      this.options.calendarContainerEl,
      this.currentProjection.inPlaceDecorations,
      this.hidden
    );
  }

  public handleEventDidMount(event: EventApi, el: HTMLElement): void {
    if (event.extendedProps?.isAgentGhost) {
      this.decorator.decorateGhostElement(event, el);
      return;
    }

    if (event.id) {
      this.decorator.applyInPlaceDecorationToElement(
        el,
        event.id,
        this.currentProjection.inPlaceDecorations,
        this.hidden
      );
    }
  }

  public handleEventsSet(): void {
    if (this.isSyncingSource) {
      return;
    }
    const cal = this.options.calendarApi();
    this.recomputeProjection(cal, this.options.engine.getProposals());
    this.decorator.applyInPlaceDecorations(
      this.options.calendarContainerEl,
      this.currentProjection.inPlaceDecorations,
      this.hidden
    );
    this.hudBar.update({
      pendingCount: this.currentProjection.pendingCount,
      offScreenCount: this.currentProjection.offScreenCount,
      hidden: this.hidden
    });

    if (cal) {
      const pendingCalendarFocus = this.options.engine.consumePendingFocus?.('calendar');
      if (pendingCalendarFocus) {
        this.focusProposalOnCalendar(pendingCalendarFocus);
      }
    }
  }

  public handleDatesSet(): void {
    this.activePopover?.close();
    this.decorator.setHighlightedProposal(this.options.calendarContainerEl, null);
    this.options.engine.notifyProposalHover(null, this.panelId);
    const cal = this.options.calendarApi();
    this.recomputeProjection(cal, this.options.engine.getProposals());
    this.decorator.applyInPlaceDecorations(
      this.options.calendarContainerEl,
      this.currentProjection.inPlaceDecorations,
      this.hidden
    );
    this.hudBar.update({
      pendingCount: this.currentProjection.pendingCount,
      offScreenCount: this.currentProjection.offScreenCount,
      hidden: this.hidden
    });

    if (cal) {
      const pendingCalendarFocus = this.options.engine.consumePendingFocus?.('calendar');
      if (pendingCalendarFocus) {
        this.focusProposalOnCalendar(pendingCalendarFocus);
      }
    }
  }

  public handleEventClick(info: EventClickArg): boolean {
    const isGhost = Boolean(info.event.extendedProps?.isAgentGhost);
    const meta = info.event.extendedProps?.ofcGhost as GhostEventMeta | undefined;
    const inPlace =
      !isGhost && !this.hidden
        ? this.currentProjection.inPlaceDecorations.get(info.event.id)
        : undefined;

    if (!isGhost && !inPlace) {
      return false;
    }

    const proposalId = meta?.proposalId ?? inPlace?.proposalId;
    if (!proposalId) {
      return isGhost;
    }

    const proposal =
      this.options.bridge.getProposal?.(proposalId) ??
      this.options.engine.getProposals().find(p => p.id === proposalId);
    if (!proposal || !this.isActionable(proposal)) {
      if (isGhost) {
        this.sync();
        return true;
      }
      return false;
    }

    this.activePopover?.close();
    const popover = new GhostActionPopover({
      proposal,
      batchItemId: meta?.batchItemId,
      anchorEl: info.el,
      isDecoratedRealEvent: !isGhost,
      onApprove: async id => {
        await this.executor.approveProposal(id);
      },
      onReject: async id => {
        await this.executor.rejectProposal(id);
      },
      onToggleBatchItem: (id, itemId) => {
        this.executor.toggleBatchItem(id, itemId);
      },
      onShowInChat: id => {
        this.options.onShowInChat(id, this.panelId);
      },
      onOpenOriginal: !isGhost
        ? () => {
            void this.options.fallbackEventClick(info);
          }
        : undefined,
      onClose: () => {
        if (this.activePopover === popover) {
          this.activePopover = null;
          this.activePopoverProposalId = null;
        }
      }
    });
    this.activePopover = popover;
    this.activePopoverProposalId = proposal.id;
    popover.open();
    return true;
  }

  private isActionable(proposal: EventProposal): boolean {
    if (proposal.status !== 'PENDING' && proposal.status !== 'FAILED') {
      return false;
    }
    return this.options.bridge.isProposalActionable?.(proposal) ?? proposal.status === 'PENDING';
  }

  private recomputeProjection(cal: Calendar | null, proposals: EventProposal[]): void {
    const visibleRange = this.getVisibleRange(cal);
    const visibleEventIds = this.getVisibleNonGhostEventIds(cal);
    this.currentProjection = projectProposalsToGhosts(
      proposals,
      this.options.getSettings(),
      visibleRange,
      {
        isActionable: p => this.isActionable(p),
        visibleEventIds
      }
    );
  }

  private getVisibleNonGhostEventIds(cal: Calendar | null): ReadonlySet<string> | undefined {
    if (!cal) {
      return undefined;
    }
    const ids = new Set<string>();
    for (const ev of cal.getEvents()) {
      if (!ev.extendedProps?.isAgentGhost && !ev.extendedProps?.isShadow && ev.id) {
        ids.add(ev.id);
      }
    }
    return ids;
  }

  private scheduleExpirySync(proposals: EventProposal[]): void {
    this.clearExpiryTimer();
    const now = Date.now();
    let earliestExpiry: number | null = null;
    for (const p of proposals) {
      if (this.isActionable(p) && typeof p.expiresAt === 'number') {
        if (earliestExpiry === null || p.expiresAt < earliestExpiry) {
          earliestExpiry = p.expiresAt;
        }
      }
    }
    if (earliestExpiry === null) {
      return;
    }
    const delayMs = Math.max(50, earliestExpiry - now + 50);
    this.expiryTimer = window.setTimeout(() => {
      this.expiryTimer = null;
      this.sync();
    }, delayMs);
  }

  private clearExpiryTimer(): void {
    if (this.expiryTimer !== null) {
      window.clearTimeout(this.expiryTimer);
      this.expiryTimer = null;
    }
  }

  private handleEngineEvent(ev: AgentEngineEvent): void {
    switch (ev.type) {
      case 'proposal-staged':
      case 'proposal-updated':
      case 'proposal-selection-changed':
      case 'session-changed':
      case 'settings-changed':
        this.sync();
        break;
      case 'proposal-hover':
        if (ev.originPanelId !== this.panelId) {
          this.decorator.setHighlightedProposal(this.options.calendarContainerEl, ev.proposalId);
        }
        break;
      case 'proposal-focus':
        if (ev.originPanelId !== this.panelId && ev.target === 'calendar') {
          this.options.engine.consumePendingFocus?.('calendar');
          this.focusProposalOnCalendar(ev.proposalId);
        }
        break;
      default:
        break;
    }
  }

  private stepProposal(delta: number): void {
    const targets = this.currentProjection.navigableTargets;
    if (targets.length === 0) {
      return;
    }

    if (this.navIndex < 0 || this.navIndex >= targets.length) {
      this.navIndex = delta > 0 ? 0 : targets.length - 1;
    } else {
      this.navIndex = (this.navIndex + delta + targets.length) % targets.length;
    }

    const target = targets[this.navIndex];
    if (target) {
      this.focusProposalOnCalendar(target.proposalId, target.startDateIso, target.startTime);
    }
  }

  private focusProposalOnCalendar(
    proposalId: string,
    explicitDateIso?: string | null,
    explicitTime?: string
  ): void {
    const cal = this.options.calendarApi();
    if (!cal) {
      return;
    }

    if (this.hidden) {
      this.hidden = false;
      this.sync();
    }

    const target =
      explicitDateIso !== undefined
        ? { startDateIso: explicitDateIso, startTime: explicitTime }
        : this.currentProjection.navigableTargets.find(t => t.proposalId === proposalId);

    if (target?.startDateIso) {
      const range = this.getVisibleRange(cal);
      const zone = resolveEffectiveTimezone(this.options.getSettings().displayTimezone);
      const startIso = range ? DateTime.fromJSDate(range.start).setZone(zone).toISODate() : null;
      const endIso = range ? DateTime.fromJSDate(range.end).setZone(zone).toISODate() : null;
      const inRange =
        startIso && endIso ? target.startDateIso >= startIso && target.startDateIso < endIso : true;
      if (!inRange) {
        cal.gotoDate(target.startDateIso);
      }
      if (target.startTime && cal.view?.type?.includes('timeGrid')) {
        const scrollTime =
          target.startTime.length === 5 ? `${target.startTime}:00` : target.startTime;
        cal.scrollToTime(scrollTime);
      }
    }

    window.requestAnimationFrame(() => {
      this.decorator.pulseProposal(this.options.calendarContainerEl, proposalId);
    });
  }

  private syncGhostEventSource(cal: Calendar | null): void {
    if (!cal) {
      return;
    }

    this.isSyncingSource = true;
    try {
      const existing = cal.getEventSourceById(GHOST_EVENT_SOURCE_ID);
      if (existing) {
        existing.remove();
      }

      if (!this.hidden && this.currentProjection.ghostEvents.length > 0) {
        cal.addEventSource({
          id: GHOST_EVENT_SOURCE_ID,
          events: this.currentProjection.ghostEvents
        });
      }
    } finally {
      this.isSyncingSource = false;
    }
  }

  private removeGhostSource(): void {
    const cal = this.options.calendarApi();
    const existing = cal?.getEventSourceById(GHOST_EVENT_SOURCE_ID);
    existing?.remove();
  }

  private getVisibleRange(cal: Calendar | null): { start: Date; end: Date } | undefined {
    const activeStart = cal?.view?.activeStart;
    const activeEnd = cal?.view?.activeEnd;
    if (activeStart && activeEnd) {
      return { start: activeStart, end: activeEnd };
    }
    return undefined;
  }
}
