/**
 * @file async.ts
 * @brief Asynchronous utilities for non-blocking main-thread execution.
 */

import { LoadDebugProfiler } from './LoadDebugProfiler';

interface WindowWithIdle {
  requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
  setTimeout?: typeof window.setTimeout;
  clearTimeout?: typeof window.clearTimeout;
}

/**
 * Yields execution back to the browser event loop / UI thread.
 * Uses window.setTimeout(resolve, 0) or requestIdleCallback with a tight fallback timeout.
 */
export async function yieldToMainThread(): Promise<void> {
  if (typeof process !== 'undefined' && process.env.NODE_ENV === 'test') {
    return;
  }

  const profilingActive = LoadDebugProfiler.isEnabled;
  const start = profilingActive ? performance.now() : 0;

  // 1. Native scheduler.yield() in Chromium 115+ / Electron
  if (
    typeof scheduler !== 'undefined' &&
    typeof (scheduler as { yield?: () => Promise<void> }).yield === 'function'
  ) {
    await (scheduler as { yield: () => Promise<void> }).yield();
    if (profilingActive) {
      LoadDebugProfiler.recordYield(performance.now() - start);
    }
    return;
  }

  // 2. Macrotask yield via setTimeout(0) to ensure DOM paint and native user input event dispatch
  await new Promise<void>(resolve => {
    window.setTimeout(() => {
      if (profilingActive) {
        LoadDebugProfiler.recordYield(performance.now() - start);
      }
      resolve();
    }, 0);
  });
}

/**
 * Checks elapsed time since `frameStartTime`. If it exceeds `budgetMs` (default 5ms),
 * yields to the main thread via macro-task yielding and returns the new frame start time.
 */
export async function yieldIfFrameBudgetExceeded(
  frameStartTime: number,
  budgetMs = 5
): Promise<number> {
  if (typeof process !== 'undefined' && process.env.NODE_ENV === 'test') {
    return frameStartTime;
  }
  if (performance.now() - frameStartTime >= budgetMs) {
    await yieldToMainThread();
    return performance.now();
  }
  return frameStartTime;
}

/**
 * Schedules a callback to be run during browser idle periods, with cross-platform fallback.
 * Guaranteed to execute on Desktop (Electron) and Mobile (iOS/Android WebKit).
 */
export function runWhenIdle(callback: () => void, timeoutMs = 1500): number {
  const win = typeof window !== 'undefined' ? (window as unknown as WindowWithIdle) : undefined;
  if (win?.requestIdleCallback) {
    return win.requestIdleCallback(callback, { timeout: timeoutMs });
  }
  if (typeof requestIdleCallback === 'function') {
    return requestIdleCallback(callback, { timeout: timeoutMs });
  }
  if (win?.setTimeout) {
    return win.setTimeout(callback, 200);
  }
  return window.setTimeout(callback, 200);
}

/**
 * Cancels a previously scheduled idle callback.
 */
export function cancelIdle(handle: number): void {
  const win = typeof window !== 'undefined' ? (window as unknown as WindowWithIdle) : undefined;
  if (win?.cancelIdleCallback) {
    win.cancelIdleCallback(handle);
  } else if (typeof cancelIdleCallback === 'function') {
    cancelIdleCallback(handle);
  } else if (win?.clearTimeout) {
    win.clearTimeout(handle);
  } else {
    window.clearTimeout(handle);
  }
}

/**
 * Single-flight async coalescer: runs at most one active task and at most one
 * trailing task (using the latest submitted callback). Callers arriving while
 * a run is active receive a shared promise for the trailing run.
 */
export class CoalescedRunner {
  private isRunning = false;
  private activePromise: Promise<void> | null = null;
  private queuedTask: (() => Promise<void>) | null = null;
  private queuedDeferred: {
    promise: Promise<void>;
    resolve: () => void;
    reject: (err: unknown) => void;
  } | null = null;
  private generation = 0;

  constructor(private onIdle?: () => void) {}

  public get isBusy(): boolean {
    return this.isRunning || this.queuedTask !== null;
  }

  public run(task: () => Promise<void>): Promise<void> {
    if (!this.isRunning) {
      this.isRunning = true;
      let settledSync = false;
      const exec = (async () => {
        try {
          await task();
        } finally {
          settledSync = true;
          this.onRunSettled();
        }
      })();
      if (!settledSync) {
        this.activePromise = exec;
      }
      return exec;
    }

    this.queuedTask = task;
    if (!this.queuedDeferred) {
      let resolve!: () => void;
      let reject!: (err: unknown) => void;
      const promise = new Promise<void>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      this.queuedDeferred = { promise, resolve, reject };
    }
    return this.queuedDeferred.promise;
  }

  public runDetached(task: () => Promise<void>, onError?: (err: unknown) => void): void {
    void this.run(task).catch(err => {
      if (onError) {
        onError(err);
      } else {
        console.error('[CoalescedRunner] Unhandled task error:', err);
      }
    });
  }

  private onRunSettled(): void {
    if (this.queuedTask && this.queuedDeferred) {
      const nextTask = this.queuedTask;
      const deferred = this.queuedDeferred;
      this.queuedTask = null;
      this.queuedDeferred = null;

      let settledSync = false;
      const exec = (async () => {
        try {
          await nextTask();
          deferred.resolve();
        } catch (err) {
          deferred.reject(err);
        } finally {
          settledSync = true;
          this.onRunSettled();
        }
      })();
      if (!settledSync) {
        this.activePromise = exec;
      }
      return;
    }

    this.isRunning = false;
    this.activePromise = null;
    this.onIdle?.();
  }

  public cancel(): void {
    this.generation++;
    this.queuedTask = null;
    if (this.queuedDeferred) {
      const deferred = this.queuedDeferred;
      this.queuedDeferred = null;
      deferred.resolve();
    }
    if (!this.isRunning) {
      this.activePromise = null;
      this.onIdle?.();
    }
  }
}

/**
 * Keyed collection of CoalescedRunners for per-resource single-flight coalescing.
 */
export class KeyedCoalescedRunner<K> {
  private runners = new Map<K, CoalescedRunner>();

  public run(key: K, task: () => Promise<void>): Promise<void> {
    let runner = this.runners.get(key);
    if (!runner) {
      const createdRunner = new CoalescedRunner(() => {
        if (!createdRunner.isBusy && this.runners.get(key) === createdRunner) {
          this.runners.delete(key);
        }
      });
      runner = createdRunner;
      this.runners.set(key, runner);
    }
    return runner.run(task);
  }

  public cancel(key: K): void {
    const runner = this.runners.get(key);
    if (runner) {
      runner.cancel();
      if (!runner.isBusy) {
        this.runners.delete(key);
      }
    }
  }

  public cancelAll(): void {
    for (const [key, runner] of Array.from(this.runners.entries())) {
      runner.cancel();
      if (!runner.isBusy) {
        this.runners.delete(key);
      }
    }
  }
}
