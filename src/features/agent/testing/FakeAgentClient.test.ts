import fc from 'fast-check';
import { computeWeightedCredits } from '../domain/Usage';
import { isNormalizedAgentError, NormalizedAgentError } from '../domain/AgentError';
import { FakeAgentClient } from './FakeAgentClient';

describe('Agent domain contracts & FakeAgentClient', () => {
  describe('Usage integer credit arithmetic', () => {
    it('computes exact weighted credits (1 uncached, 0.1 cached, 4 output)', () => {
      // 1,000 uncached (1,000) + 500 cached (50) + 250 output (1,000) = 2,050 credits
      expect(computeWeightedCredits(1000, 500, 250)).toBe(2050);
    });

    it('matches exact single-dimension bounds for 24M WTC Power grant', () => {
      expect(computeWeightedCredits(24_000_000, 0, 0)).toBe(24_000_000);
      expect(computeWeightedCredits(0, 240_000_000, 0)).toBe(24_000_000);
      expect(computeWeightedCredits(0, 0, 6_000_000)).toBe(24_000_000);
    });

    it('clamps negative or fractional inputs safely', () => {
      // 5 * 0.1 + 2 * 4 = 8.5 -> floored to 8
      expect(computeWeightedCredits(-10, 5.9, 2.7)).toBe(8);
    });

    it('clamps non-finite inputs safely to 0 per parameter and always yields a finite non-negative integer', () => {
      // NaN uncached -> 0; 100 * 0.1 + 100 * 4 = 410
      expect(computeWeightedCredits(NaN, 100, 100)).toBe(410);
      expect(computeWeightedCredits(NaN, NaN, NaN)).toBe(0);
      expect(computeWeightedCredits(Infinity, 0, 0)).toBe(0);
      expect(computeWeightedCredits(0, -Infinity, 0)).toBe(0);

      fc.assert(
        fc.property(fc.double(), fc.double(), fc.double(), (u, c, o) => {
          const result = computeWeightedCredits(u, c, o);
          expect(Number.isFinite(result)).toBe(true);
          expect(Number.isInteger(result)).toBe(true);
          expect(result).toBeGreaterThanOrEqual(0);
        }),
        { numRuns: 500 }
      );
    });
  });

  describe('FakeAgentClient protocol invariants', () => {
    it('streams chunks and replays identical idempotency keys without a second turn', async () => {
      const client = new FakeAgentClient([
        { chunks: ['Hello', ', ', 'calendar!'], finishReason: 'stop' }
      ]);

      const received: string[] = [];
      const first = await client.chatCompletion([{ role: 'user', content: 'Hi' }], [], {
        idempotencyKey: 'idem-1',
        callbacks: { onChunk: delta => received.push(delta) }
      });

      expect(first.content).toBe('Hello, calendar!');
      expect(received).toEqual(['Hello', ', ', 'calendar!']);

      const replay = await client.chatCompletion([{ role: 'user', content: 'Hi' }], [], {
        idempotencyKey: 'idem-1'
      });
      expect(replay).toEqual(first);
      expect(client.recordedRequests).toHaveLength(1);
    });

    it('throws idempotency_conflict when key is reused with different body', async () => {
      const client = new FakeAgentClient([{ chunks: ['First'] }]);
      await client.chatCompletion([{ role: 'user', content: 'A' }], [], {
        idempotencyKey: 'idem-conflict'
      });

      await expect(
        client.chatCompletion([{ role: 'user', content: 'B' }], [], {
          idempotencyKey: 'idem-conflict'
        })
      ).rejects.toMatchObject({
        code: 'idempotency_conflict',
        status: 409
      });
    });

    it('enforces exactly one active generation at a time', async () => {
      const client = new FakeAgentClient([
        { chunks: ['slow-1', 'slow-2'], chunkDelayMs: 30 },
        { chunks: ['second'] }
      ]);

      const p1 = client.chatCompletion([{ role: 'user', content: '1' }], []);
      await expect(
        client.chatCompletion([{ role: 'user', content: '2' }], [])
      ).rejects.toMatchObject({
        code: 'generation_in_progress',
        status: 409
      });

      const res1 = await p1;
      expect(res1.content).toBe('slow-1slow-2');
    });

    it('supports partial stream followed by normalized error', async () => {
      const client = new FakeAgentClient([
        {
          chunks: ['part1', 'part2'],
          failAfterChunkIndex: 0,
          error: new NormalizedAgentError({
            code: 'provider_timeout',
            status: 504,
            retryable: true,
            message: 'Upstream timed out'
          })
        }
      ]);

      const chunks: string[] = [];
      let caught: unknown;
      try {
        await client.chatCompletion([{ role: 'user', content: 'hi' }], [], {
          callbacks: { onChunk: c => chunks.push(c) }
        });
      } catch (err) {
        caught = err;
      }
      expect(isNormalizedAgentError(caught)).toBe(true);
      if (isNormalizedAgentError(caught)) {
        expect(caught.code).toBe('provider_timeout');
        expect(caught.retryable).toBe(true);
      }
      expect(chunks).toEqual(['part1']);
    });
  });
});
