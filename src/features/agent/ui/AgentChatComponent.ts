/**
 * @file AgentChatComponent.ts
 * @brief Reusable, synchronized conversation component for the Full Calendar Agent.
 *
 * @description
 * Single source of truth for the Calendar Agent chat interface across all views
 * (Right Sidebar View, Left Cockpit HUD, and Command Modal).
 * Subscribes to `AgentEngine` pub/sub lifecycle events so all mounted panels
 * mirror active runs, streamed text, traces, proposals, selection changes,
 * settings updates, and session switches in real time.
 *
 * @license See LICENSE.md
 */

import { App, Component, setIcon, MarkdownRenderer } from 'obsidian';
import { isPlainEscapeEvent } from '../../keyboard/guard';
import type { AgentActiveRunSnapshot, AgentEngine, AgentEngineEvent } from '../core/AgentEngine';
import {
  isPermanentProposalFailureMessage,
  ProposalActionExecutor
} from '../core/ProposalActionExecutor';
import type { AgentCalendarBridge } from '../tools/AgentCalendarBridge';
import type { AgentAuditLogger } from '../core/AgentAuditLogger';
import { generateRandomId } from '../domain/crypto/randomId';
import type {
  AgentChartAttachment,
  AgentToolStepRecord,
  ChatCompactionNotice,
  EventProposal
} from '../types';
import {
  extractFollowUpSuggestions,
  StreamingSuggestionsFilter
} from '../domain/suggestionsParser';
import {
  splitContentByChartAnchors,
  stripChartAnchors,
  StreamingChartAnchorFilter
} from '../domain/chartAnchorParser';
import type { ChatAnalyticsCard } from './ChatAnalyticsCard';
import { ProposalApprovalCard, type ProposalApproveResult } from './ProposalApprovalCard';
import { AgentWelcomeView, type AgentWelcomeOnboardingOptions } from './AgentWelcomeView';
import { AgentStepTraceView } from './AgentStepTraceView';
import { AgentLiveActivityBar } from './AgentLiveActivityBar';
import { ProposalBulkActionBar } from './ProposalBulkActionBar';
import { FollowUpChipsView } from './FollowUpChipsView';
import { setCssProps } from '../../../utils/domUtils';
import { openAgentSidebarLeaf } from './openAgentSidebar';
import {
  getManagedUpgradeTarget,
  getPricingPlanUrl,
  MANAGED_PLAN_CATALOG,
  PRICING_PAGE_URL,
  type AccountUsageSnapshot,
  type ManagedPlanTier
} from '../infrastructure/managed/protocol/managedTypes';
import {
  formatCompactNumber,
  formatCredits,
  formatLowCreditThreshold,
  formatPlanPrice,
  getManagedPlanName
} from '../infrastructure/managed/ui/managedPlanLabels';
import { isNormalizedAgentError, type AgentErrorCode } from '../domain/AgentError';
import { openExternalUrl } from '../../../utils/openExternalUrl';
import { showNotice } from '../../../utils/showNotice';
import { t } from '../../i18n/i18n';

export interface AgentChatComponentOptions {
  app: App;
  engine: AgentEngine;
  bridge: AgentCalendarBridge;
  logger?: AgentAuditLogger;
  parentComponent?: Component;
  compact?: boolean;
  showClearBtn?: boolean;
  showOpenPanelBtn?: boolean;
  onEventMutated?: () => void;
  onOpenSidebar?: (initialPrompt?: string) => void;
  onSessionUpdated?: () => void;
  beforeSend?: () => Promise<boolean>;
  onOpenSettings?: () => void;
  onSwitchToByok?: () => Promise<void>;
  isManagedMode?: () => boolean;
  getManagedPlanTier?: () => ManagedPlanTier | null;
  /** The latest account usage from the gateway, the source of the real limits. */
  getManagedUsageSnapshot?: () => AccountUsageSnapshot | null;
  managedOnboarding?: AgentWelcomeOnboardingOptions;
}

interface LiveRunState {
  runId: string;
  userPrompt: string | null;
  trace: AgentStepTraceView;
  currentBubbleEl: HTMLElement | null;
  currentContentEl: HTMLElement | null;
  currentVisibleText: string;
  filter: StreamingSuggestionsFilter;
  chartFilter: StreamingChartAnchorFilter;
  turnCompleted: boolean;
  errorRendered: boolean;
  hadError: boolean;
  pendingMarkdownRenders: Promise<void>[];
}

export class AgentChatComponent extends Component {
  private readonly panelId = generateRandomId('panel');
  private containerEl: HTMLElement;
  private wrapperEl: HTMLElement;
  private options: AgentChatComponentOptions;

  private messagesContainer!: HTMLElement;
  private bulkActionBar!: ProposalBulkActionBar;
  private liveActivityBar!: AgentLiveActivityBar;
  private inputEl!: HTMLTextAreaElement;
  private submitBtn!: HTMLButtonElement;
  private stopBtn!: HTMLButtonElement;

  private unsubscribeEngine: (() => void) | null = null;
  private abortController: AbortController | null = null;
  private liveRun: LiveRunState | null = null;
  private lastRunErrorRendered = false;
  private lastRunMarkdownRenders: Promise<void>[] = [];
  private welcomeView: AgentWelcomeView | null = null;
  private activeFollowUps: FollowUpChipsView | null = null;
  private proposalCards = new Map<string, ProposalApprovalCard>();
  private analyticsCards: ChatAnalyticsCard[] = [];
  private scrollRafId: number | null = null;
  private pulseTimer: number | null = null;
  private renderEpoch = 0;
  private destroyed = false;
  private isSubmitting = false;
  private proposalExecutor: ProposalActionExecutor;

  constructor(containerEl: HTMLElement, options: AgentChatComponentOptions) {
    super();
    this.containerEl = containerEl;
    this.options = options;
    this.proposalExecutor = new ProposalActionExecutor({
      engine: options.engine,
      bridge: options.bridge,
      originPanelId: this.panelId,
      onEventMutated: options.onEventMutated
    });

    if (this.options.parentComponent) {
      this.options.parentComponent.addChild(this);
    } else {
      this.load();
    }

    this.wrapperEl = this.containerEl.createDiv({
      cls: `ofc-agent-chat-view ${this.options.compact ? 'ofc-agent-chat-view-compact' : ''}`
    });

    this.unsubscribeEngine =
      this.options.engine.subscribe?.(event => {
        this.handleEngineEvent(event);
      }) ?? null;

    this.render();
  }

  public cancelActiveRequest(): void {
    this.options.engine.abortActiveRun?.();
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    if (!this.unsubscribeEngine && this.liveRun) {
      this.finishLiveRun('cancelled', this.liveRun.runId);
    }
  }

  public destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.renderEpoch++;
    this.unsubscribeEngine?.();
    this.unsubscribeEngine = null;
    this.destroyAnalyticsCards();
    this.liveActivityBar?.destroy();
    if (!this.options.engine.subscribe) {
      this.cancelActiveRequest();
    } else {
      this.liveRun?.trace.destroy();
      this.liveRun = null;
    }
    if (this.scrollRafId !== null) {
      window.cancelAnimationFrame(this.scrollRafId);
      this.scrollRafId = null;
    }
    if (this.pulseTimer !== null) {
      window.clearTimeout(this.pulseTimer);
      this.pulseTimer = null;
    }
    this.wrapperEl.remove();
  }

  public onunload(): void {
    this.destroy();
  }

  public setPrompt(prompt: string): void {
    if (this.inputEl) {
      this.inputEl.value = prompt;
      setCssProps(this.inputEl, { height: 'auto' });
      setCssProps(this.inputEl, {
        height: `${Math.min(this.inputEl.scrollHeight, 120)}px`
      });
    }
  }

  public focus(): void {
    this.inputEl?.focus({ preventScroll: true });
    if (this.inputEl) {
      const len = this.inputEl.value.length;
      this.inputEl.setSelectionRange(len, len);
    }
  }

  public getMessagesContainer(): HTMLElement {
    return this.messagesContainer;
  }

  public render(): void {
    this.liveActivityBar?.destroy();
    this.wrapperEl.empty();

    // 1. Scrollable Messages Container
    this.messagesContainer = this.wrapperEl.createDiv({ cls: 'ofc-agent-sidebar-messages' });

    // 2. Sticky Bulk Approval Bar (shown when 2+ actionable proposals are pending)
    this.bulkActionBar = new ProposalBulkActionBar(this.wrapperEl, {
      onApproveAll: onProgress => this.handleBulkApproveAll(onProgress),
      onRejectAll: () => this.handleBulkRejectAll()
    });

    // 3. Docked Live Activity Bar (visible whenever a run is active, even if scrolled up)
    this.liveActivityBar = new AgentLiveActivityBar(this.wrapperEl, () => {
      this.scrollToBottom();
    });

    // 4. Input Area at Bottom (created before renderMessages so buttons exist for hydration)
    const inputArea = this.wrapperEl.createDiv({ cls: 'ofc-agent-sidebar-input-area' });
    const inputWrapper = inputArea.createDiv({ cls: 'ofc-agent-input-wrapper' });

    this.inputEl = inputWrapper.createEl('textarea', {
      cls: 'ofc-agent-textarea',
      attr: {
        placeholder: t('agent.sidebar.inputPlaceholder'),
        rows: '1'
      }
    });

    this.inputEl.addEventListener('keydown', e => {
      if (isPlainEscapeEvent(e)) {
        e.preventDefault();
        e.stopPropagation();
        this.inputEl.blur();
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void this.handleSubmit();
      }
    });

    this.inputEl.addEventListener('input', () => {
      setCssProps(this.inputEl, { height: 'auto' });
      setCssProps(this.inputEl, {
        height: `${Math.min(this.inputEl.scrollHeight, 120)}px`
      });
    });

    const actionsRow = inputWrapper.createDiv({ cls: 'ofc-agent-actions-row' });

    this.stopBtn = actionsRow.createEl('button', {
      cls: 'mod-warning ofc-agent-btn-stop is-hidden',
      text: t('agent.sidebar.stop'),
      attr: { type: 'button' }
    });
    this.stopBtn.addEventListener('click', () => {
      this.cancelActiveRequest();
    });

    if (this.options.showClearBtn) {
      const clearBtn = actionsRow.createEl('button', {
        cls: 'clickable-icon ofc-agent-icon-btn',
        attr: {
          type: 'button',
          title: t('agent.writeBar.clearHistory'),
          'aria-label': t('agent.writeBar.clearHistory')
        }
      });
      setIcon(clearBtn, 'trash-2');
      clearBtn.addEventListener('click', () => {
        void (async () => {
          this.cancelActiveRequest();
          await this.options.engine.clearHistory();
          if (!this.unsubscribeEngine) {
            this.renderMessages();
            this.options.onSessionUpdated?.();
          }
          showNotice(t('agent.settings.historyClearedNotice'));
        })();
      });
    }

    if (this.options.showOpenPanelBtn) {
      const openPanelBtn = actionsRow.createEl('button', {
        cls: 'clickable-icon ofc-agent-icon-btn',
        attr: {
          type: 'button',
          title: t('agent.writeBar.openAgentPanel'),
          'aria-label': t('agent.writeBar.openAgentPanel')
        }
      });
      setIcon(openPanelBtn, 'panel-right-open');
      openPanelBtn.addEventListener('click', () => {
        void this.openFullPanel();
      });
    }

    this.submitBtn = actionsRow.createEl('button', {
      cls: 'mod-cta ofc-agent-btn-send',
      attr: {
        type: 'button',
        'aria-label': t('agent.sidebar.sendAria')
      }
    });
    setIcon(this.submitBtn, 'send');
    this.submitBtn.addEventListener('click', () => {
      void this.handleSubmit();
    });

    this.renderMessages();
  }

  private syncRunButtons(running: boolean): void {
    if (!this.submitBtn || !this.stopBtn) {
      return;
    }
    if (running) {
      this.submitBtn.addClass('is-hidden');
      this.stopBtn.removeClass('is-hidden');
    } else {
      this.stopBtn.addClass('is-hidden');
      this.submitBtn.removeClass('is-hidden');
    }
  }

  private submitStarterPrompt(prompt: string): void {
    this.setPrompt(prompt);
    void this.handleSubmit();
  }

  private fillStarterPrompt(prompt: string): void {
    this.setPrompt(prompt);
    this.focus();
  }

  private mountFollowUpChips(containerEl: HTMLElement, suggestions: string[]): void {
    this.activeFollowUps?.remove();
    this.activeFollowUps = null;
    if (!suggestions || suggestions.length === 0) {
      return;
    }
    this.activeFollowUps = new FollowUpChipsView(containerEl, suggestions, prompt => {
      this.fillStarterPrompt(prompt);
    });
  }

  private refreshBulkActionBar(): void {
    let pendingCount = 0;
    for (const card of this.proposalCards.values()) {
      const p = card.getProposal();
      const actionable =
        this.options.bridge.isProposalActionable?.(p) ?? card.isActionablePending();
      if (actionable && (p.status === 'PENDING' || p.status === 'FAILED')) {
        pendingCount++;
      }
    }
    this.bulkActionBar?.updateCount(pendingCount);
  }

  private destroyAnalyticsCards(): void {
    for (const card of this.analyticsCards) {
      card.destroy();
    }
    this.analyticsCards = [];
  }

  public renderMessages(): void {
    this.renderEpoch++;
    this.proposalCards.clear();
    this.destroyAnalyticsCards();
    this.welcomeView = null;
    this.activeFollowUps = null;
    this.liveRun?.trace.destroy();
    this.liveRun = null;
    this.messagesContainer.empty();

    const messages = this.options.engine.getMessages();
    const proposals = this.options.engine.getProposals();
    const activeSnapshot = this.options.engine.getActiveRunSnapshot?.() ?? null;

    if (messages.length === 0 && proposals.length === 0 && !activeSnapshot) {
      this.welcomeView = new AgentWelcomeView(this.messagesContainer, {
        compact: Boolean(this.options.compact),
        onSendPrompt: prompt => this.submitStarterPrompt(prompt),
        onFillPrompt: prompt => this.fillStarterPrompt(prompt),
        onboarding: this.options.managedOnboarding,
        onRefreshView: () => this.renderMessages()
      });
      this.bulkActionBar?.updateCount(0);
      this.syncRunButtons(false);
      this.liveActivityBar?.hide();
      return;
    }

    const hasPendingChatFocus = Boolean(this.options.engine.peekPendingFocus?.('chat'));
    const hasStructuredToolTraces =
      Boolean(activeSnapshot) ||
      messages.some(
        m => m.role === 'assistant' && Array.isArray(m.toolSteps) && m.toolSteps.length > 0
      );

    let lastAssistantIdx = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (
        messages[i].role === 'assistant' &&
        (messages[i].content || (messages[i].suggestions?.length ?? 0) > 0)
      ) {
        lastAssistantIdx = i;
        break;
      }
    }

    let lastUserPromptText: string | undefined;
    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i];
      if (msg.role === 'user') {
        lastUserPromptText = (msg.content || '').trim() || lastUserPromptText;
        this.renderUserMessageBubble(msg.content || '');
      } else if (msg.role === 'assistant') {
        if (msg.compactionNotice) {
          this.renderCompactionNotice(msg.compactionNotice);
        }
        if (msg.toolSteps && msg.toolSteps.length > 0) {
          AgentStepTraceView.renderStatic(
            this.messagesContainer,
            msg.toolSteps,
            msg.error ? 'error' : 'done'
          );
        }

        if (msg.error) {
          const errEl = this.messagesContainer.createDiv({
            cls: 'ofc-agent-msg ofc-agent-msg-error'
          });
          this.renderErrorCard(
            errEl,
            msg.error.message,
            msg.error.code as AgentErrorCode | undefined,
            lastUserPromptText
          );
          continue;
        }

        const parsed = msg.content ? extractFollowUpSuggestions(msg.content) : null;
        const cleanText = parsed?.cleanText || '';
        const chips =
          msg.suggestions && msg.suggestions.length > 0
            ? msg.suggestions
            : (parsed?.suggestions ?? []);

        if (cleanText || (msg.charts && msg.charts.length > 0)) {
          const assistantMsg = this.messagesContainer.createDiv({
            cls: 'ofc-agent-msg ofc-agent-msg-assistant'
          });
          const assistantContent = assistantMsg.createDiv({ cls: 'ofc-agent-msg-content' });
          void this.renderAssistantBubbleWithCharts(
            assistantContent,
            cleanText,
            msg.charts,
            !hasPendingChatFocus
          );
        }

        if (i === lastAssistantIdx && chips.length > 0) {
          this.mountFollowUpChips(this.messagesContainer, chips);
        }
      } else if (msg.role === 'tool' && !hasStructuredToolTraces) {
        const toolBadge = this.messagesContainer.createDiv({ cls: 'ofc-agent-tool-badge' });
        toolBadge.createSpan({ text: t('agent.sidebar.toolExecuted') });
      }
    }

    for (const proposal of proposals) {
      this.mountProposalCard(proposal);
    }

    if (activeSnapshot) {
      this.hydrateLiveRun(activeSnapshot);
    } else {
      this.syncRunButtons(false);
      this.liveActivityBar?.hide();
    }

    this.refreshBulkActionBar();

    const pendingChatFocus = this.isPanelVisible()
      ? this.options.engine.consumePendingFocus?.('chat')
      : null;
    if (pendingChatFocus && this.proposalCards.has(pendingChatFocus)) {
      this.focusProposalCard(pendingChatFocus);
    } else {
      this.scrollToBottom();
    }
  }

  private mountProposalCard(proposal: EventProposal): void {
    if (this.proposalCards.has(proposal.id)) {
      return;
    }
    const actionable =
      this.options.bridge.isProposalActionable?.(proposal) ??
      (proposal.status === 'PENDING' || proposal.status === 'FAILED');
    const card = new ProposalApprovalCard(this.messagesContainer, proposal, {
      ...this.getProposalCardCallbacks(),
      actionable
    });
    this.proposalCards.set(proposal.id, card);
    this.refreshBulkActionBar();
  }

  private getProposalCardCallbacks() {
    return {
      onApprove: async (
        proposalId: string,
        overrideCalendarId?: string,
        expectedApprovalHash?: string
      ): Promise<ProposalApproveResult> => {
        const res = await this.proposalExecutor.approveProposal(
          proposalId,
          overrideCalendarId,
          expectedApprovalHash
        );
        this.refreshBulkActionBar();
        return res;
      },
      onReject: (proposalId: string) => {
        void this.proposalExecutor.rejectProposal(proposalId).then(() => {
          this.refreshBulkActionBar();
        });
      },
      onHover: (proposalId: string | null) => {
        this.options.engine.notifyProposalHover?.(proposalId, this.panelId);
      },
      onLocateOnCalendar: (proposalId: string) => {
        const workspace = this.options.app.workspace;
        const calLeaf =
          workspace.getLeavesOfType('full-calendar-view')[0] ??
          workspace.getLeavesOfType('full-calendar-sidebar-view')[0];
        if (calLeaf) {
          void workspace.revealLeaf(calLeaf).then(() => {
            this.options.engine.notifyProposalFocus?.(proposalId, 'calendar', this.panelId);
          });
          return;
        }
        const leaf = workspace.getLeaf(false);
        if (leaf) {
          this.options.engine.notifyProposalFocus?.(proposalId, 'calendar', this.panelId);
          void leaf.setViewState({ type: 'full-calendar-view', active: true }).then(() => {
            void workspace.revealLeaf(leaf);
          });
        }
      },
      onSelectionChange: (proposalId: string) => {
        this.options.engine.notifyProposalSelectionChanged?.(proposalId, this.panelId);
      },
      onStatusChange: () => {
        this.refreshBulkActionBar();
      }
    };
  }

  private async handleBulkApproveAll(
    onProgress: (current: number, total: number) => void
  ): Promise<void> {
    const pendingCards = Array.from(this.proposalCards.values()).filter(card => {
      const p = card.getProposal();
      return (
        (p.status === 'PENDING' || p.status === 'FAILED') &&
        (this.options.bridge.isProposalActionable?.(p) ?? card.isActionablePending())
      );
    });

    if (pendingCards.length === 0) {
      this.refreshBulkActionBar();
      return;
    }

    const cardById = new Map(pendingCards.map(c => [c.getProposal().id, c]));
    await this.proposalExecutor.approveAllPending(
      pendingCards.map(c => c.getProposal()),
      onProgress,
      (proposal, result) => {
        const card = cardById.get(proposal.id);
        if (!card) return;
        if (result.success) {
          card.syncStatus('APPROVED');
        } else {
          card.syncStatus(
            result.status,
            result.message ?? null,
            result.actionable ? undefined : false
          );
        }
      }
    );

    this.refreshBulkActionBar();
  }

  private async handleBulkRejectAll(): Promise<void> {
    const pendingCards = Array.from(this.proposalCards.values()).filter(card => {
      const p = card.getProposal();
      return (
        (p.status === 'PENDING' || p.status === 'FAILED') &&
        (this.options.bridge.isProposalActionable?.(p) ?? card.isActionablePending())
      );
    });

    if (pendingCards.length === 0) {
      this.refreshBulkActionBar();
      return;
    }

    const cardById = new Map(pendingCards.map(c => [c.getProposal().id, c]));
    await this.proposalExecutor.rejectAllPending(
      pendingCards.map(c => c.getProposal()),
      proposal => {
        cardById.get(proposal.id)?.syncStatus('REJECTED');
      }
    );

    this.refreshBulkActionBar();
  }

  private isNearBottom(): boolean {
    if (this.scrollRafId !== null) {
      return true;
    }
    const { scrollHeight, scrollTop, clientHeight } = this.messagesContainer;
    if (scrollHeight <= clientHeight) {
      return true;
    }
    return scrollHeight - scrollTop - clientHeight <= 64;
  }

  public scrollToBottom(): void {
    if (this.scrollRafId !== null) {
      window.cancelAnimationFrame(this.scrollRafId);
    }
    this.scrollRafId = window.requestAnimationFrame(() => {
      this.scrollRafId = null;
      this.messagesContainer.scrollTop = this.messagesContainer.scrollHeight;
    });
  }

  private wrapScrollableTables(container: HTMLElement): void {
    const tables = Array.from(container.querySelectorAll('table'));
    for (const table of tables) {
      const parent = table.parentElement;
      if (!parent || parent.classList.contains('ofc-agent-table-scroll')) {
        continue;
      }
      const wrapper = parent.createDiv({ cls: 'ofc-agent-table-scroll' });
      parent.insertBefore(wrapper, table);
      wrapper.appendChild(table);
    }
  }

  public async renderAssistantMarkdown(
    container: HTMLElement,
    markdown: string,
    followScroll = false
  ): Promise<void> {
    container.empty();
    await MarkdownRenderer.render(
      this.options.app,
      stripChartAnchors(markdown),
      container,
      '',
      this
    );
    this.wrapScrollableTables(container);
    if (followScroll) {
      this.scrollToBottom();
    }
  }

  public async renderAssistantBubbleWithCharts(
    container: HTMLElement,
    markdown: string,
    charts?: AgentChartAttachment[],
    followScroll = false
  ): Promise<void> {
    if (!charts || charts.length === 0) {
      await this.renderAssistantMarkdown(container, markdown, followScroll);
      return;
    }

    const epoch = this.renderEpoch;
    const { ChatAnalyticsCard } = await import('./ChatAnalyticsCard');
    if (this.destroyed || epoch !== this.renderEpoch) {
      return;
    }

    container.empty();
    const chartMap = new Map<string, AgentChartAttachment>();
    for (const c of charts) {
      chartMap.set(c.chartId, c);
    }

    const segments = splitContentByChartAnchors(markdown, new Set(chartMap.keys()));
    const mountedIds = new Set<string>();

    for (const seg of segments) {
      if (this.destroyed || epoch !== this.renderEpoch) {
        return;
      }
      if (seg.type === 'markdown') {
        const mdEl = container.createDiv({ cls: 'ofc-agent-msg-md-segment' });
        await MarkdownRenderer.render(this.options.app, seg.text, mdEl, '', this);
        this.wrapScrollableTables(mdEl);
      } else {
        const chart = chartMap.get(seg.chartId);
        if (chart && !mountedIds.has(chart.chartId)) {
          mountedIds.add(chart.chartId);
          this.analyticsCards.push(new ChatAnalyticsCard(this.options.app, container, chart));
        }
      }
    }

    if (this.destroyed || epoch !== this.renderEpoch) {
      return;
    }

    // Fallback: mount any attached chart that the model did not anchor inline
    for (const chart of charts) {
      if (!mountedIds.has(chart.chartId)) {
        this.analyticsCards.push(new ChatAnalyticsCard(this.options.app, container, chart));
      }
    }

    if (followScroll) {
      this.scrollToBottom();
    }
  }

  private renderCompactionNotice(notice: ChatCompactionNotice): void {
    const banner = this.messagesContainer.createDiv({ cls: 'ofc-agent-compaction-notice' });
    const iconSpan = banner.createSpan({ cls: 'ofc-agent-compaction-icon' });
    setIcon(iconSpan, 'minimize-2');
    const textWrap = banner.createDiv({ cls: 'ofc-agent-compaction-text' });
    const limit = formatCompactNumber(notice.thresholdTokens);
    const upgradeTarget = notice.tier === 'byok' ? null : getManagedUpgradeTarget(notice.tier);
    if (notice.tier === 'byok' || !upgradeTarget) {
      textWrap.setText(t('agent.managed.compaction.generic', { limit }));
      return;
    }
    const plan = getManagedPlanName(notice.tier);
    textWrap.append(
      notice.lowBudgetTriggered
        ? t('agent.managed.compaction.lowBudget', {
            plan,
            limit,
            threshold: formatLowCreditThreshold()
          })
        : t('agent.managed.compaction.planLimit', { plan, limit })
    );
    const link = textWrap.createEl('a', {
      cls: 'ofc-agent-error-link',
      text: t('agent.managed.compaction.upgradeLink', {
        plan: getManagedPlanName(upgradeTarget),
        context: formatCompactNumber(MANAGED_PLAN_CATALOG[upgradeTarget].compactionContextTokens)
      }),
      attr: {
        href: getPricingPlanUrl(upgradeTarget),
        target: '_blank',
        rel: 'noopener noreferrer'
      }
    });
    link.addEventListener('click', e => {
      e.preventDefault();
      openExternalUrl(getPricingPlanUrl(upgradeTarget));
    });
    textWrap.append(t('agent.managed.compaction.upgradeSuffix'));
  }

  private isQuotaOrEntitlementError(errorText: string, errorCode?: AgentErrorCode): boolean {
    if (errorCode !== undefined) {
      if (errorCode === 'rate_limited') {
        return /daily|credit|limit/i.test(errorText);
      }
      return (
        errorCode === 'insufficient_credits' ||
        errorCode === 'entitlement_inactive' ||
        errorCode === 'license_invalid' ||
        errorCode === 'trial_registration_blocked'
      );
    }
    const lower = errorText.toLowerCase();
    return (
      lower.includes('credit') ||
      lower.includes('quota') ||
      lower.includes('daily') ||
      lower.includes('trial') ||
      lower.includes('license') ||
      lower.includes('entitlement') ||
      lower.includes('insufficient')
    );
  }

  private getLastUserPrompt(): string | null {
    const messages = this.options.engine.getMessages();
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i];
      if (msg.role === 'user') {
        const trimmed = (msg.content || '').trim();
        if (trimmed) {
          return trimmed;
        }
      }
    }
    return null;
  }

  private async copyPromptToClipboard(promptText: string): Promise<void> {
    if (!navigator.clipboard?.writeText) {
      showNotice(t('agent.sidebar.promptCopyFailedNotice'));
      return;
    }
    try {
      await navigator.clipboard.writeText(promptText);
      showNotice(t('agent.sidebar.promptCopiedNotice'));
    } catch {
      showNotice(t('agent.sidebar.promptCopyFailedNotice'));
    }
  }

  private appendPromptActionButtons(container: HTMLElement, promptText: string): void {
    const copyBtn = container.createEl('button', {
      cls: 'clickable-icon ofc-agent-prompt-action-btn ofc-agent-prompt-copy-btn',
      attr: {
        type: 'button',
        title: t('agent.sidebar.copyPrompt'),
        'aria-label': t('agent.sidebar.copyPrompt')
      }
    });
    setIcon(copyBtn, 'copy');
    copyBtn.addEventListener('click', () => {
      void this.copyPromptToClipboard(promptText);
    });

    const retryBtn = container.createEl('button', {
      cls: 'clickable-icon ofc-agent-prompt-action-btn ofc-agent-prompt-retry-btn',
      attr: {
        type: 'button',
        title: t('agent.sidebar.retryPrompt'),
        'aria-label': t('agent.sidebar.retryPrompt')
      }
    });
    setIcon(retryBtn, 'refresh-cw');
    retryBtn.addEventListener('click', () => {
      void this.handleSubmit(promptText);
    });
  }

  private renderUserMessageBubble(content: string): HTMLElement {
    const userMsg = this.messagesContainer.createDiv({
      cls: 'ofc-agent-msg ofc-agent-msg-user'
    });
    userMsg.createDiv({ cls: 'ofc-agent-msg-content', text: content });
    if (content.trim().length > 0) {
      const actions = userMsg.createDiv({ cls: 'ofc-agent-msg-actions' });
      this.appendPromptActionButtons(actions, content);
    }
    return userMsg;
  }

  /**
   * Localized quota message for Managed mode. Limits come from the gateway's latest usage
   * snapshot, never from the plan catalog: the real daily cap is lower for new subscriptions and
   * the period allowance is prorated after an upgrade. Without a snapshot, no amount is named.
   * Only the upgrade target's advertised price and allowance come from the catalog.
   */
  private buildManagedQuotaMessage(tier: ManagedPlanTier, isDailyCap: boolean): string {
    const usage = this.options.getManagedUsageSnapshot?.() ?? null;
    const plan = getManagedPlanName(tier);
    const upgradeTarget = getManagedUpgradeTarget(tier);
    const upgradeHint = upgradeTarget
      ? t('agent.error.quota.upgradeHint', {
          plan: getManagedPlanName(upgradeTarget),
          price: formatPlanPrice(upgradeTarget),
          credits: formatCredits(MANAGED_PLAN_CATALOG[upgradeTarget].grantCredits)
        })
      : null;

    const parts: string[] = [];
    if (isDailyCap) {
      const dailyLimit = usage?.dailyCreditsLimit;
      parts.push(
        typeof dailyLimit === 'number' && dailyLimit > 0
          ? t('agent.error.quota.dailyLimit', { plan, limit: formatCredits(dailyLimit) })
          : t('agent.error.quota.dailyLimitNoAmount', { plan })
      );
    } else {
      const total = usage?.totalCredits;
      parts.push(
        typeof total === 'number' && total > 0
          ? t('agent.error.quota.outOfCredits', { plan, credits: formatCredits(total) })
          : t('agent.error.quota.outOfCreditsNoAmount', { plan })
      );
      const renewsOn = usage?.periodEnd?.slice(0, 10);
      parts.push(
        renewsOn
          ? t('agent.error.quota.renewsOn', { date: renewsOn })
          : t('agent.error.quota.renewalReset')
      );
    }
    if (upgradeHint) parts.push(upgradeHint);
    return parts.join(' ');
  }

  public renderErrorCard(
    container: HTMLElement,
    errorText: string,
    errorCode?: AgentErrorCode,
    promptText?: string
  ): void {
    container.empty();
    container.removeClass('ofc-agent-msg-assistant');
    container.addClass('ofc-agent-msg-error');

    const header = container.createDiv({ cls: 'ofc-agent-error-header' });
    const iconSpan = header.createSpan({ cls: 'ofc-agent-error-icon' });
    setIcon(iconSpan, 'alert-circle');
    header.createSpan({
      cls: 'ofc-agent-error-title',
      text: t('agent.sidebar.errorTitle')
    });

    const body = container.createDiv({ cls: 'ofc-agent-error-body' });
    const activeTier = this.options.getManagedPlanTier?.() ?? 'trial';
    const rawMessage = (errorText || '').trim() || t('agent.error.unexpected');
    const isDailyCapError =
      /daily/i.test(rawMessage) && (errorCode === 'rate_limited' || /limit/i.test(rawMessage));
    const isInsufficientCredits =
      errorCode === 'insufficient_credits' || /insufficient.*credit/i.test(rawMessage);
    let message = rawMessage;
    if (this.options.isManagedMode?.() && (isDailyCapError || isInsufficientCredits)) {
      message = this.buildManagedQuotaMessage(activeTier, isDailyCapError);
    }
    body.setText(message);

    // Classify on the gateway's own message and code, never on the localized text shown above.
    const isEntitlementError =
      isDailyCapError ||
      isInsufficientCredits ||
      this.isQuotaOrEntitlementError(rawMessage, errorCode);
    if (isEntitlementError) {
      const cta = container.createDiv({ cls: 'ofc-agent-error-cta' });
      cta.append(t('agent.error.entitlementCtaPrefix'));
      cta.createEl('a', {
        cls: 'ofc-agent-error-link',
        text: t('agent.error.pricingPlans'),
        attr: {
          href: PRICING_PAGE_URL,
          target: '_blank',
          rel: 'noopener noreferrer'
        }
      });
      cta.append(t('agent.error.entitlementCtaOr'));
      cta.createEl('a', {
        cls: 'ofc-agent-error-link',
        text: t('agent.error.byok'),
        attr: {
          href: 'https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/user/features/agent/',
          target: '_blank',
          rel: 'noopener noreferrer'
        }
      });
      cta.append(t('agent.error.entitlementCtaSuffix'));
    }

    const resolvedPrompt = (promptText ?? this.getLastUserPrompt() ?? '').trim();
    const isManaged = this.options.isManagedMode ? this.options.isManagedMode() : false;
    const showQuotaActions = isManaged && isEntitlementError;

    if (resolvedPrompt || showQuotaActions) {
      const actions = container.createDiv({ cls: 'ofc-agent-error-actions' });
      if (resolvedPrompt) {
        this.appendPromptActionButtons(actions, resolvedPrompt);
      }
      if (showQuotaActions) {
        const activeTier = this.options.getManagedPlanTier?.() ?? 'trial';
        const targetPlan = getManagedUpgradeTarget(activeTier);
        if (targetPlan) {
          const upgradeBtn = actions.createEl('button', {
            cls: 'mod-cta ofc-agent-btn',
            text: t('agent.error.upgradeToPlan', {
              plan: getManagedPlanName(targetPlan),
              price: formatPlanPrice(targetPlan)
            }),
            attr: { type: 'button' }
          });
          upgradeBtn.addEventListener('click', () => {
            openExternalUrl(getPricingPlanUrl(targetPlan));
          });
        }

        if (this.options.onOpenSettings) {
          const keyBtn = actions.createEl('button', {
            cls: 'ofc-agent-btn ofc-agent-btn-secondary',
            text: t('agent.error.enterLicenseKey'),
            attr: { type: 'button' }
          });
          keyBtn.addEventListener('click', () => {
            this.options.onOpenSettings?.();
          });
        }

        if (this.options.onSwitchToByok) {
          const byokBtn = actions.createEl('button', {
            cls: 'ofc-agent-btn ofc-agent-btn-secondary',
            text: t('agent.error.switchToFreeByok'),
            attr: { type: 'button' }
          });
          byokBtn.addEventListener('click', () => {
            byokBtn.disabled = true;
            void (async () => {
              try {
                await this.options.onSwitchToByok?.();
              } finally {
                byokBtn.disabled = false;
              }
            })();
          });
        }
      }
    }
  }

  private ensureLiveAssistantBubble(run: LiveRunState): HTMLElement {
    if (!run.currentBubbleEl || !run.currentContentEl) {
      run.currentBubbleEl = this.messagesContainer.createDiv({
        cls: 'ofc-agent-msg ofc-agent-msg-assistant'
      });
      run.currentContentEl = run.currentBubbleEl.createDiv({ cls: 'ofc-agent-msg-content' });
    }
    return run.currentContentEl;
  }

  private beginLiveRun(runId: string, startedAt: number, userText: string | null): void {
    this.welcomeView?.remove();
    this.welcomeView = null;
    this.activeFollowUps?.remove();
    this.activeFollowUps = null;
    this.liveRun?.trace.destroy();

    if (userText !== null) {
      this.renderUserMessageBubble(userText);
    }

    const resolvedUserPrompt = (userText ?? this.getLastUserPrompt())?.trim() || null;
    const trace = new AgentStepTraceView(this.messagesContainer, startedAt);
    this.liveRun = {
      runId,
      userPrompt: resolvedUserPrompt,
      trace,
      currentBubbleEl: null,
      currentContentEl: null,
      currentVisibleText: '',
      filter: new StreamingSuggestionsFilter(),
      chartFilter: new StreamingChartAnchorFilter(),
      turnCompleted: false,
      errorRendered: false,
      hadError: false,
      pendingMarkdownRenders: []
    };

    this.syncRunButtons(true);
    this.liveActivityBar.show(startedAt, t('agent.sidebar.thinking'), 0);
    this.scrollToBottom();
  }

  private hydrateLiveRun(snapshot: AgentActiveRunSnapshot): void {
    this.beginLiveRun(snapshot.runId, snapshot.startedAt, null);
    const run = this.liveRun;
    if (!run) {
      return;
    }

    for (const step of snapshot.steps) {
      run.trace.finishTool(step);
    }
    for (const tool of snapshot.inFlightTools) {
      run.trace.addToolStart(tool.id, tool.label);
    }
    const totalSteps = snapshot.steps.length + snapshot.inFlightTools.length;
    this.liveActivityBar.update(snapshot.statusText || t('agent.trace.working'), totalSteps);
    if (snapshot.statusText) {
      run.trace.setPhase(snapshot.statusText);
    }
    if (snapshot.streamingText) {
      this.appendLiveChunk(snapshot.runId, snapshot.streamingText, false);
    }
  }

  private beginLiveTurn(runId: string, turn: number): void {
    const run = this.liveRun;
    if (!run || run.runId !== runId) {
      return;
    }
    if (turn > 1) {
      this.messagesContainer.appendChild(run.trace.getElement());
    }
    run.currentBubbleEl = null;
    run.currentContentEl = null;
    run.currentVisibleText = '';
    run.filter = new StreamingSuggestionsFilter();
    run.chartFilter = new StreamingChartAnchorFilter();
    run.turnCompleted = false;
    const turnLabel = turn === 1 ? t('agent.sidebar.thinking') : t('agent.trace.working');
    run.trace.setPhase(turnLabel);
    this.liveActivityBar.update(turnLabel);
  }

  private appendLiveChunk(runId: string, delta: string, autoScroll = true): void {
    const run = this.liveRun;
    if (!run || run.runId !== runId) {
      return;
    }
    const suggestionClean = run.filter.push(delta);
    const visibleDelta = suggestionClean ? run.chartFilter.push(suggestionClean) : '';
    if (!visibleDelta) {
      return;
    }
    const shouldFollow = autoScroll && this.isNearBottom();
    const isFirstChunk = !run.currentBubbleEl;
    const contentEl = this.ensureLiveAssistantBubble(run);
    if (isFirstChunk && autoScroll) {
      const label = t('agent.trace.working');
      run.trace.setPhase(label);
      this.liveActivityBar.update(label);
    }
    run.currentVisibleText += visibleDelta;
    contentEl.setText(run.currentVisibleText);
    if (shouldFollow) {
      this.scrollToBottom();
    }
  }

  private completeLiveTurn(
    runId: string,
    cleanContent: string,
    suggestions: string[],
    charts?: AgentChartAttachment[]
  ): void {
    const run = this.liveRun;
    if (!run || run.runId !== runId) {
      return;
    }
    run.turnCompleted = true;
    run.chartFilter.finish();
    const shouldFollow = this.isNearBottom();
    const finalText = cleanContent || run.filter.finish().fullCleanText;
    if (finalText.trim().length > 0 || (charts && charts.length > 0)) {
      const contentEl = this.ensureLiveAssistantBubble(run);
      run.pendingMarkdownRenders.push(
        this.renderAssistantBubbleWithCharts(contentEl, finalText, charts, shouldFollow)
      );
    } else if (run.currentBubbleEl && run.currentVisibleText.trim().length === 0) {
      run.currentBubbleEl.remove();
      run.currentBubbleEl = null;
      run.currentContentEl = null;
    }

    if (suggestions.length > 0) {
      this.mountFollowUpChips(this.messagesContainer, suggestions);
    }
    if (shouldFollow) {
      this.scrollToBottom();
    }
  }

  private handleLiveToolStart(
    runId: string,
    info: { id: string; name: string; label: string }
  ): void {
    const run = this.liveRun;
    if (!run || run.runId !== runId) {
      return;
    }
    if (run.currentBubbleEl) {
      this.messagesContainer.appendChild(run.trace.getElement());
      run.currentBubbleEl = null;
      run.currentContentEl = null;
      run.currentVisibleText = '';
    }
    const shouldFollow = this.isNearBottom();
    run.trace.addToolStart(info.id, info.label);
    this.liveActivityBar.incrementStep(info.label);
    if (shouldFollow) {
      this.scrollToBottom();
    }
  }

  private handleLiveToolEnd(runId: string, step: AgentToolStepRecord): void {
    const run = this.liveRun;
    if (!run || run.runId !== runId) {
      return;
    }
    const shouldFollow = this.isNearBottom();
    run.trace.finishTool(step);
    if (shouldFollow) {
      this.scrollToBottom();
    }
  }

  private updateLiveStatus(runId: string, statusText: string): void {
    const run = this.liveRun;
    if (!run || run.runId !== runId || !statusText) {
      return;
    }
    run.trace.setPhase(statusText);
    this.liveActivityBar.update(statusText);
  }

  private handleLiveProposal(runId: string, proposal: EventProposal): void {
    const run = this.liveRun;
    if (!run || run.runId !== runId) {
      return;
    }
    const shouldFollow = this.isNearBottom();
    this.mountProposalCard(proposal);
    if (shouldFollow) {
      this.scrollToBottom();
    }
  }

  private renderLiveError(
    runId: string,
    errorText: string,
    errorCode?: AgentErrorCode,
    promptText?: string
  ): void {
    const run = this.liveRun;
    if (run && run.runId === runId) {
      run.hadError = true;
      if (run.errorRendered) {
        return;
      }
      run.errorRendered = true;
    }
    const resolvedPrompt =
      promptText ??
      (run && run.runId === runId ? run.userPrompt : null) ??
      this.getLastUserPrompt() ??
      undefined;
    const errEl = this.messagesContainer.createDiv({
      cls: 'ofc-agent-msg ofc-agent-msg-error'
    });
    this.renderErrorCard(errEl, errorText, errorCode, resolvedPrompt);
    this.scrollToBottom();
  }

  private finishLiveRun(outcome: 'done' | 'cancelled' | 'error', runId?: string): void {
    const run = this.liveRun;
    if (!run || (runId && run.runId !== runId)) {
      this.syncRunButtons(false);
      this.liveActivityBar.hide();
      return;
    }

    if (outcome === 'cancelled') {
      if (!run.turnCompleted && run.currentBubbleEl) {
        run.currentBubbleEl.remove();
        run.currentBubbleEl = null;
        run.currentContentEl = null;
      }
    } else if (
      !run.turnCompleted &&
      run.currentContentEl &&
      run.currentVisibleText.trim().length > 0
    ) {
      const finished = run.filter.finish();
      if (finished.fullCleanText.trim().length > 0) {
        run.pendingMarkdownRenders.push(
          this.renderAssistantMarkdown(
            run.currentContentEl,
            finished.fullCleanText,
            this.isNearBottom()
          )
        );
      }
      if (finished.suggestions.length > 0) {
        this.mountFollowUpChips(this.messagesContainer, finished.suggestions);
      }
    }

    const traceState = outcome === 'done' && run.hadError ? 'error' : outcome;
    run.trace.finish(traceState);
    this.lastRunMarkdownRenders = [...run.pendingMarkdownRenders];
    this.liveRun = null;
    this.syncRunButtons(false);
    this.liveActivityBar.hide();
  }

  private handleEngineEvent(event: AgentEngineEvent): void {
    switch (event.type) {
      case 'run-start':
        this.lastRunErrorRendered = false;
        this.lastRunMarkdownRenders = [];
        this.beginLiveRun(event.runId, event.startedAt, event.userMessage.content || '');
        this.options.onSessionUpdated?.();
        return;
      case 'status':
        this.updateLiveStatus(event.runId, event.statusText);
        return;
      case 'turn-start':
        this.beginLiveTurn(event.runId, event.turn);
        return;
      case 'chunk':
        this.appendLiveChunk(event.runId, event.chunk);
        return;
      case 'turn-complete':
        this.completeLiveTurn(event.runId, event.cleanContent, event.suggestions, event.charts);
        return;
      case 'tool-start':
        this.handleLiveToolStart(event.runId, event.info);
        return;
      case 'tool-end':
        this.handleLiveToolEnd(event.runId, event.step);
        return;
      case 'compaction-notice':
        this.renderCompactionNotice(event.notice);
        this.scrollToBottom();
        return;
      case 'proposal-staged':
        this.handleLiveProposal(event.runId, event.proposal);
        return;
      case 'proposal-updated': {
        if (event.originPanelId && event.originPanelId === this.panelId) {
          return;
        }
        const card = this.proposalCards.get(event.proposalId);
        if (card) {
          let actionable = false;
          if (event.status === 'PENDING') {
            actionable = this.options.bridge.isProposalActionable?.(card.getProposal()) ?? true;
          } else if (event.status === 'FAILED') {
            const notPermanent = !isPermanentProposalFailureMessage(event.errorMessage || '');
            const inBridge = this.options.bridge.getProposal
              ? Boolean(this.options.bridge.getProposal(event.proposalId))
              : true;
            actionable = notPermanent && inBridge;
          }
          card.syncStatus(event.status, event.errorMessage ?? null, actionable);
          this.refreshBulkActionBar();
        }
        return;
      }
      case 'proposal-selection-changed':
        if (event.originPanelId && event.originPanelId === this.panelId) {
          return;
        }
        this.proposalCards.get(event.proposalId)?.refreshDisplay();
        return;
      case 'proposal-hover': {
        if (event.originPanelId && event.originPanelId === this.panelId) {
          return;
        }
        for (const [id, card] of this.proposalCards.entries()) {
          card.getElement().classList.toggle('is-ghost-hovered', id === event.proposalId);
        }
        return;
      }
      case 'proposal-focus': {
        if (event.originPanelId && event.originPanelId === this.panelId) {
          return;
        }
        if (event.target === 'chat' && this.isPanelVisible()) {
          this.options.engine.consumePendingFocus?.('chat');
          this.focusProposalCard(event.proposalId);
        }
        return;
      }
      case 'settings-changed':
        if (this.welcomeView) {
          this.renderMessages();
          return;
        }
        for (const card of this.proposalCards.values()) {
          card.refreshDisplay();
        }
        this.refreshBulkActionBar();
        return;
      case 'session-changed':
        this.renderMessages();
        this.options.onSessionUpdated?.();
        return;
      case 'run-end':
        if (event.outcome === 'error' && event.error) {
          this.renderLiveError(event.runId, event.error, event.errorCode);
          this.lastRunErrorRendered = true;
        }
        this.finishLiveRun(event.outcome, event.runId);
        this.options.onSessionUpdated?.();
        return;
    }
  }

  private isPanelVisible(): boolean {
    if (!this.wrapperEl.isConnected) {
      return false;
    }
    if (this.wrapperEl.closest('.ofc-calendar-sidebar.is-collapsed')) {
      return false;
    }
    const win = this.wrapperEl.ownerDocument?.defaultView ?? window;
    let cur: HTMLElement | null = this.wrapperEl;
    while (cur && cur !== this.wrapperEl.ownerDocument?.body) {
      const style = win.getComputedStyle(cur);
      if (style.display === 'none' || style.visibility === 'hidden') {
        return false;
      }
      cur = cur.parentElement;
    }
    return true;
  }

  private focusProposalCard(proposalId: string): void {
    const cardEl = this.proposalCards.get(proposalId)?.getElement();
    if (!cardEl) {
      return;
    }
    if (this.scrollRafId !== null) {
      window.cancelAnimationFrame(this.scrollRafId);
      this.scrollRafId = null;
    }
    if (this.pulseTimer !== null) {
      window.clearTimeout(this.pulseTimer);
      this.pulseTimer = null;
    }
    cardEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    cardEl.classList.add('is-ghost-pulsing');
    this.pulseTimer = window.setTimeout(() => {
      this.pulseTimer = null;
      cardEl.classList.remove('is-ghost-pulsing');
    }, 1400);
  }

  private async handleSubmit(overrideText?: string): Promise<void> {
    if (
      this.isSubmitting ||
      this.abortController ||
      this.liveRun ||
      this.options.engine.isRunning?.()
    ) {
      return;
    }

    const isOverride = typeof overrideText === 'string';
    const text = (isOverride ? overrideText : this.inputEl.value).trim();
    if (!text) return;

    if (this.options.beforeSend) {
      this.isSubmitting = true;
      try {
        const allowed = await this.options.beforeSend();
        if (!allowed) return;
      } finally {
        this.isSubmitting = false;
      }
    }

    if (!isOverride) {
      this.inputEl.value = '';
      setCssProps(this.inputEl, { height: 'auto' });
    }

    if (this.unsubscribeEngine) {
      this.lastRunErrorRendered = false;
      this.lastRunMarkdownRenders = [];
      try {
        await this.options.engine.prompt(text);
      } catch (err) {
        if (!this.lastRunErrorRendered) {
          this.lastRunErrorRendered = true;
          const active = this.liveRun as LiveRunState | null;
          this.renderLiveError(
            active?.runId ?? '',
            err instanceof Error ? err.message : String(err),
            isNormalizedAgentError(err) ? err.code : undefined,
            text
          );
        }
      }
      if (this.lastRunMarkdownRenders.length > 0) {
        try {
          await Promise.all(this.lastRunMarkdownRenders);
        } catch (renderErr) {
          this.options.logger?.warn(
            'Failed to render markdown response',
            {},
            renderErr instanceof Error ? renderErr.message : String(renderErr)
          );
        } finally {
          this.lastRunMarkdownRenders = [];
        }
      }
      return;
    }

    // Legacy non-observable mock fallback (used by isolated unit tests)
    const legacyRunId = 'legacy';
    this.beginLiveRun(legacyRunId, Date.now(), text);
    const controller = new AbortController();
    this.abortController = controller;

    try {
      await this.options.engine.prompt(
        text,
        {
          onUserMessageRecorded: () => {
            this.options.onSessionUpdated?.();
          },
          onTurnStart: turn => {
            this.beginLiveTurn(legacyRunId, turn);
          },
          onChunk: delta => {
            this.appendLiveChunk(legacyRunId, delta);
          },
          onTurnComplete: (_turn, cleanContent, suggestions, charts) => {
            this.completeLiveTurn(legacyRunId, cleanContent, suggestions, charts);
          },
          onToolCallStart: info => {
            this.handleLiveToolStart(legacyRunId, info);
          },
          onToolCallEnd: step => {
            this.handleLiveToolEnd(legacyRunId, step);
          },
          onStatus: statusText => {
            this.updateLiveStatus(legacyRunId, statusText);
          },
          onProposal: proposal => {
            this.handleLiveProposal(legacyRunId, proposal);
          },
          onError: (err, errCode) => {
            this.renderLiveError(legacyRunId, err, errCode, text);
          },
          onDone: () => {
            this.options.onSessionUpdated?.();
          }
        },
        controller.signal
      );

      const currentRun = this.liveRun as LiveRunState | null;
      if (currentRun && currentRun.pendingMarkdownRenders.length > 0) {
        try {
          await Promise.all(currentRun.pendingMarkdownRenders);
        } catch (renderErr) {
          this.options.logger?.warn(
            'Failed to render markdown response',
            {},
            renderErr instanceof Error ? renderErr.message : String(renderErr)
          );
        }
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        const msg = err instanceof Error ? err.message : String(err);
        this.renderLiveError(
          legacyRunId,
          msg,
          isNormalizedAgentError(err) ? err.code : undefined,
          text
        );
      }
    } finally {
      const currentRun = this.liveRun as LiveRunState | null;
      const outcome = controller.signal.aborted
        ? 'cancelled'
        : currentRun?.hadError
          ? 'error'
          : 'done';
      this.finishLiveRun(outcome, legacyRunId);
      if (this.abortController === controller) {
        this.abortController = null;
      }
    }
  }

  public async openFullPanel(): Promise<void> {
    const prompt = this.inputEl?.value?.trim();
    if (this.options.onOpenSidebar) {
      this.options.onOpenSidebar(prompt);
      return;
    }

    await openAgentSidebarLeaf(this.options.app, prompt);
  }
}
