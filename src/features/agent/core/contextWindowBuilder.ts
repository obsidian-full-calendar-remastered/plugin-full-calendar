/**
 * @file contextWindowBuilder.ts
 * @brief Prefix-cache-preserving wire message builder with structural tool compaction and block-eviction sliding window.
 *
 * @license See LICENSE.md
 */

import type { ChatMessage, CurrentTimeInfo } from '../types';

export type ContextBudgetTier = 'trial' | 'pro' | 'power' | 'byok';

export interface ContextWindowOptions {
  maxMessages?: number;
  maxTotalChars?: number;
  tier?: ContextBudgetTier;
  lowBudgetRemaining?: boolean;
}

export interface ContextWindowBuildResult {
  messages: ChatMessage[];
  didCompact: boolean;
  evictedGroups: number;
  compactedToolCount: number;
  thresholdTokens: number;
  lowBudgetTriggered: boolean;
}

const DEFAULT_MAX_MESSAGES = 80;
const DEFAULT_MAX_TOTAL_CHARS = 22_000;
const TIER_CONTEXT_CONFIG: Record<
  ContextBudgetTier,
  { thresholdTokens: number; maxTotalChars: number }
> = {
  trial: { thresholdTokens: 16_000, maxTotalChars: 38_000 },
  pro: { thresholdTokens: 32_000, maxTotalChars: 90_000 },
  power: { thresholdTokens: 64_000, maxTotalChars: 190_000 },
  byok: { thresholdTokens: 64_000, maxTotalChars: 190_000 }
};
const MAX_COMPACTED_EVENTS = 25;
const COMPACT_STUB_PREFIX_CHARS = 400;
const BROWSE_COMPACT_THRESHOLD_CHARS = 1_200;
const GENERIC_COMPACT_THRESHOLD_CHARS = 600;

const STRUCTURED_CALENDAR_TOOLS = new Set([
  'get_events',
  'get_event_by_id',
  'get_calendar_sources',
  'get_user_categories',
  'get_current_time',
  'get_chrono_overview',
  'analyze_time',
  'get_chrono_insights',
  'propose_create_event',
  'propose_update_event',
  'propose_delete_event',
  'propose_batch_create_events'
]);

export function formatUserMessageWithTimeContext(
  msg: ChatMessage,
  getCurrentTime: (atMs?: number) => CurrentTimeInfo
): ChatMessage {
  if (
    msg.role !== 'user' ||
    typeof msg.content !== 'string' ||
    typeof msg.timestamp !== 'number' ||
    !Number.isFinite(msg.timestamp) ||
    msg.content.includes('[Current Local Time:')
  ) {
    return { ...msg };
  }

  const t = getCurrentTime(msg.timestamp);
  return {
    ...msg,
    content: `${msg.content}\n\n[Current Local Time: ${t.currentDate} ${t.currentTime24h} (${t.dayOfWeek}, ${t.displayTimezone})]`
  };
}

function compactGetEventsJson(rawContent: string): string | null {
  try {
    const parsed = JSON.parse(rawContent) as {
      count?: unknown;
      events?: Record<string, unknown>[];
    };
    if (!parsed || !Array.isArray(parsed.events)) {
      return null;
    }

    const projected = parsed.events.slice(0, MAX_COMPACTED_EVENTS).map(ev => {
      const compact: Record<string, unknown> = {
        id: ev.id,
        calendarId: ev.calendarId,
        title: ev.title,
        date: ev.date,
        allDay: ev.allDay
      };
      if (ev.startTime !== undefined) compact.startTime = ev.startTime;
      if (ev.endTime !== undefined) compact.endTime = ev.endTime;
      return compact;
    });

    const out = JSON.stringify({
      count: typeof parsed.count === 'number' ? parsed.count : parsed.events.length,
      compacted: true,
      events: projected
    });
    return out.length < rawContent.length ? out : rawContent;
  } catch {
    return null;
  }
}

export function compactToolMessageContent(
  msg: ChatMessage,
  toolName: string | undefined,
  turnsAgo: number
): ChatMessage {
  if (msg.role !== 'tool' || typeof msg.content !== 'string' || turnsAgo <= 0) {
    return { ...msg };
  }

  const content = msg.content;
  if (turnsAgo === 1) {
    if (toolName && STRUCTURED_CALENDAR_TOOLS.has(toolName)) {
      return { ...msg };
    }
    if (content.length <= BROWSE_COMPACT_THRESHOLD_CHARS) {
      return { ...msg };
    }
    return {
      ...msg,
      content: `[Compacted ${toolName ?? 'tool'} output (${content.length} chars): ${content.slice(0, COMPACT_STUB_PREFIX_CHARS)}...]`
    };
  }

  if (toolName === 'get_events') {
    const compactedEvents = compactGetEventsJson(content);
    if (compactedEvents !== null) {
      return { ...msg, content: compactedEvents };
    }
  }

  if (content.length <= GENERIC_COMPACT_THRESHOLD_CHARS) {
    return { ...msg };
  }

  return {
    ...msg,
    content: `[Compacted ${toolName ?? 'tool'} output (${content.length} chars): ${content.slice(0, COMPACT_STUB_PREFIX_CHARS)}...]`
  };
}

function sanitizeTurnGroup(msgs: ChatMessage[]): ChatMessage[] {
  const result: ChatMessage[] = [];
  let i = 0;

  while (i < msgs.length) {
    const m = msgs[i];
    if (m.role === 'tool') {
      // Orphan tool result without preceding assistant tool_calls
      i++;
      continue;
    }

    if (m.role === 'assistant' && m.tool_calls && m.tool_calls.length > 0) {
      const expectedIds = new Set(m.tool_calls.map(tc => tc.id));
      const seenToolIds = new Set<string>();
      const matchedTools: ChatMessage[] = [];
      let j = i + 1;
      while (j < msgs.length && msgs[j].role === 'tool') {
        const tm = msgs[j];
        if (
          tm.tool_call_id &&
          expectedIds.has(tm.tool_call_id) &&
          !seenToolIds.has(tm.tool_call_id)
        ) {
          seenToolIds.add(tm.tool_call_id);
          matchedTools.push(tm);
        }
        j++;
      }

      if (matchedTools.length === expectedIds.size) {
        result.push(m, ...matchedTools);
      } else if (typeof m.content === 'string' && m.content.trim().length > 0) {
        // Drop incomplete tool_calls but preserve assistant prose
        result.push({ ...m, tool_calls: undefined });
      }
      i = j;
      continue;
    }

    if (
      m.role === 'assistant' &&
      (typeof m.content !== 'string' || m.content.trim().length === 0)
    ) {
      // Skips empty assistant messages and persisted UI-only error records
      i++;
      continue;
    }

    result.push(m);
    i++;
  }

  return result;
}

function measureGroups(groups: ChatMessage[][]): { totalMessages: number; totalChars: number } {
  let totalMessages = 0;
  let totalChars = 0;
  for (const group of groups) {
    totalMessages += group.length;
    for (const msg of group) {
      totalChars +=
        (msg.content?.length ?? 0) + (msg.tool_calls ? JSON.stringify(msg.tool_calls).length : 0);
    }
  }
  return { totalMessages, totalChars };
}

/**
 * Builds wire-ready chat messages (excluding the leading system message) with:
 * - Immutable per-user-message local time context (preserves prefix cache)
 * - Turn-aware tool compaction keeping recent and structured event IDs intact
 * - Atomic 25% block eviction to stay under context/message limits while keeping cache prefix stable
 */
export function buildContextWindowWithMeta(
  messages: ChatMessage[],
  bridge: { getCurrentTime: (atMs?: number) => CurrentTimeInfo },
  options: ContextWindowOptions = {}
): ContextWindowBuildResult {
  const tier = options.tier;
  const tierCfg = tier ? TIER_CONTEXT_CONFIG[tier] : undefined;
  const maxMessages = options.maxMessages ?? DEFAULT_MAX_MESSAGES;
  const baseMaxChars = options.maxTotalChars ?? tierCfg?.maxTotalChars ?? DEFAULT_MAX_TOTAL_CHARS;
  const lowBudgetTriggered = Boolean(options.lowBudgetRemaining);
  const maxTotalChars = lowBudgetTriggered
    ? Math.max(10_000, Math.floor(baseMaxChars * 0.5))
    : baseMaxChars;
  const thresholdTokens = tierCfg?.thresholdTokens ?? 16_000;

  const toolNameByCallId = new Map<string, string>();
  for (const m of messages) {
    if (m.role === 'assistant' && m.tool_calls) {
      for (const tc of m.tool_calls) {
        if (tc.id && tc.function?.name) {
          toolNameByCallId.set(tc.id, tc.function.name);
        }
      }
    }
  }

  const rawGroups: ChatMessage[][] = [];
  let currentGroup: ChatMessage[] | null = null;
  for (const msg of messages) {
    if (msg.role === 'system') continue;
    if (msg.role === 'user') {
      currentGroup = [msg];
      rawGroups.push(currentGroup);
    } else if (currentGroup) {
      currentGroup.push(msg);
    }
  }

  let compactedToolCount = 0;
  const totalGroups = rawGroups.length;
  const transformedGroups = rawGroups
    .map((group, idx) => {
      const turnsAgo = totalGroups - 1 - idx;
      const effectiveTurnsAgo =
        lowBudgetTriggered && turnsAgo >= 1 ? Math.max(2, turnsAgo) : turnsAgo;
      const mapped = group.map(msg => {
        if (msg.role === 'user') {
          return formatUserMessageWithTimeContext(msg, atMs => bridge.getCurrentTime(atMs));
        }
        if (msg.role === 'tool') {
          const toolName =
            msg.name ?? (msg.tool_call_id ? toolNameByCallId.get(msg.tool_call_id) : undefined);
          const compacted = compactToolMessageContent(msg, toolName, effectiveTurnsAgo);
          if (compacted.content !== msg.content) {
            compactedToolCount += 1;
          }
          return compacted;
        }
        return { ...msg };
      });
      const sanitized = sanitizeTurnGroup(mapped);
      if (idx < totalGroups - 1) {
        const last = sanitized[sanitized.length - 1];
        // Drop incomplete/failed historical turns ending on user or tool so consecutive
        // user roles or tool->user transitions never reach strict OpenAI/Mistral APIs.
        if (!last || last.role !== 'assistant') {
          return [];
        }
      }
      return sanitized;
    })
    .filter(g => g.length > 0);

  let evictedGroups = 0;
  while (transformedGroups.length > 1) {
    const { totalMessages, totalChars } = measureGroups(transformedGroups);
    if (totalMessages <= maxMessages && totalChars <= maxTotalChars) {
      break;
    }
    const evictCount = Math.min(
      transformedGroups.length - 1,
      Math.max(1, Math.ceil(transformedGroups.length * 0.25))
    );
    transformedGroups.splice(0, evictCount);
    evictedGroups += evictCount;
  }

  if (
    transformedGroups.length === 1 &&
    measureGroups(transformedGroups).totalChars > maxTotalChars
  ) {
    const singleGroup = transformedGroups[0];
    let lastToolIdx = -1;
    for (let i = singleGroup.length - 1; i >= 0; i--) {
      if (singleGroup[i].role === 'tool') {
        lastToolIdx = i;
        break;
      }
    }
    if (lastToolIdx > 0) {
      transformedGroups[0] = singleGroup.map((msg, idx) => {
        if (msg.role !== 'tool' || idx === lastToolIdx) {
          return msg;
        }
        const toolName =
          msg.name ?? (msg.tool_call_id ? toolNameByCallId.get(msg.tool_call_id) : undefined);
        const compacted = compactToolMessageContent(msg, toolName, 2);
        if (compacted.content !== msg.content) {
          compactedToolCount += 1;
        }
        return compacted;
      });
    }

    const postMeasure = measureGroups(transformedGroups);
    if (postMeasure.totalChars > maxTotalChars && lastToolIdx >= 0) {
      const targetMsg = transformedGroups[0][lastToolIdx];
      if (targetMsg.role === 'tool' && typeof targetMsg.content === 'string') {
        const lastToolName =
          targetMsg.name ??
          (targetMsg.tool_call_id ? toolNameByCallId.get(targetMsg.tool_call_id) : undefined);
        let nextMsg = compactToolMessageContent(targetMsg, lastToolName, 2);
        const updatedMeasure = measureGroups([
          transformedGroups[0].map((m, i) => (i === lastToolIdx ? nextMsg : m))
        ]);
        if (updatedMeasure.totalChars > maxTotalChars && typeof nextMsg.content === 'string') {
          const origLen = targetMsg.content.length;
          const nonTargetChars = postMeasure.totalChars - origLen;
          const allowedChars = Math.max(1_000, maxTotalChars - nonTargetChars - 160);
          nextMsg = {
            ...nextMsg,
            content: `[Compacted oversized ${lastToolName ?? 'tool'} output (${origLen} chars): ${targetMsg.content.slice(0, allowedChars)}...]`
          };
        }
        if (nextMsg.content !== targetMsg.content) {
          compactedToolCount += 1;
          transformedGroups[0] = transformedGroups[0].map((m, i) =>
            i === lastToolIdx ? nextMsg : m
          );
        }
      }
    }
  }

  return {
    messages: transformedGroups.flat(),
    didCompact: evictedGroups > 0 || compactedToolCount > 0,
    evictedGroups,
    compactedToolCount,
    thresholdTokens,
    lowBudgetTriggered
  };
}

export function buildContextWindowMessages(
  messages: ChatMessage[],
  bridge: { getCurrentTime: (atMs?: number) => CurrentTimeInfo },
  options: ContextWindowOptions = {}
): ChatMessage[] {
  return buildContextWindowWithMeta(messages, bridge, options).messages;
}
