/**
 * @file StreamingTransport.ts
 * @brief Cross-platform ReadableStream SSE reader with unified SSE parser and tool-call assembly.
 *
 * @license See LICENSE.md
 */

import type { ChatToolCall } from '../../../types';
import type {
  CompletionFinishReason,
  StreamCallbacks
} from '../../../domain/contracts/IAgentClient';
import { NormalizedAgentError } from '../../../domain/AgentError';
import { SseChunkParser, readSseStream } from '../../../domain/sseParser';
import type { ManagedSseUsageEvent } from '../protocol/managedTypes';
import { type FetchLike, defaultFetch, mapGatewayError } from './managedHttp';

export interface ParsedSseStreamResult {
  content: string;
  toolCalls: ChatToolCall[];
  finishReason: CompletionFinishReason;
  usageEvent?: ManagedSseUsageEvent;
}

export interface StreamChatCompletionsParams {
  url: string;
  headers: Record<string, string>;
  body: string;
  signal?: AbortSignal;
  callbacks?: StreamCallbacks;
}

export interface IStreamingTransport {
  streamChatCompletions(params: StreamChatCompletionsParams): Promise<ParsedSseStreamResult>;
}

const cancelledError = (): NormalizedAgentError =>
  new NormalizedAgentError({
    code: 'cancelled',
    message: 'Agent request was cancelled by user.'
  });

export class StreamingTransport implements IStreamingTransport {
  private readonly fetchFn: FetchLike;

  constructor(fetchFn: FetchLike = defaultFetch) {
    this.fetchFn = fetchFn;
  }

  public async streamChatCompletions(
    params: StreamChatCompletionsParams
  ): Promise<ParsedSseStreamResult> {
    let response: Response;
    try {
      response = await this.fetchFn(params.url, {
        method: 'POST',
        headers: params.headers,
        body: params.body,
        signal: params.signal
      });
    } catch (err) {
      if (params.signal?.aborted) {
        throw cancelledError();
      }
      throw new NormalizedAgentError({
        code: 'provider_unavailable',
        retryable: true,
        message: err instanceof Error ? err.message : 'Network error reaching gateway.'
      });
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      throw mapGatewayError(response.status, errorText, response.headers?.get?.('retry-after'));
    }

    let usageEvent: ManagedSseUsageEvent | undefined;
    const parser = new SseChunkParser({
      callbacks: params.callbacks,
      onCustomEvent: (eventName, dataStr) => {
        if (eventName === 'fcr:usage') {
          try {
            usageEvent = JSON.parse(dataStr) as ManagedSseUsageEvent;
          } catch {
            // Ignore malformed telemetry frame
          }
        } else if (eventName === 'fcr:error') {
          throw mapGatewayError(502, dataStr);
        }
      }
    });

    if (!response.body || typeof response.body.getReader !== 'function') {
      const fallbackText = await response.text().catch(() => '');
      parser.feed(fallbackText);
      parser.flush();
      const res = parser.getResult();
      return {
        content: res.content,
        toolCalls: res.toolCalls,
        finishReason: res.finishReason,
        usageEvent
      };
    }

    const res = await readSseStream(response.body, parser, params.signal, cancelledError);
    return {
      content: res.content,
      toolCalls: res.toolCalls,
      finishReason: res.finishReason,
      usageEvent
    };
  }
}
