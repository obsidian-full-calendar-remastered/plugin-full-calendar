import { showNotice } from '../../utils/showNotice';
// src/providers/tasks/TasksPluginProvider.ts

/**
 * @file TasksPluginProvider.ts
 * @brief Obsidian Tasks integration as a calendar source.
 *
 * @description
 * This provider integrates with the Obsidian Tasks plugin by subscribing to its
 * cache. It displays tasks with due dates on the Full Calendar and supports
 * full CUD (Create, Update, Delete) operations by surgically modifying the
 * underlying markdown files.
 *
 * @license See LICENSE.md
 */

import { PluginState } from '../../core/PluginState';
import { EventRef, MarkdownView, TFile } from 'obsidian';
import FullCalendarPlugin from '../../main';
import { ObsidianInterface } from '../../ObsidianAdapter';
import { OFCEvent, EventLocation } from '../../types';
import {
  CalendarProvider,
  CalendarProviderCapabilities,
  RecoverableProviderLoadError,
  SyncKeyProvider,
  TaskBacklogInfo,
  TaskBacklogItem,
  TaskBacklogProvider
} from '../Provider';
import { EventHandle, FCReactComponent } from '../typesProvider';
import { TasksProviderConfig } from './typesTask';
import { TasksConfigComponent, TasksConfigComponentProps } from './TasksConfigComponent';
import React from 'react';
import { ParsedUndatedTask } from './typesTask';
import { DateTime } from 'luxon';
import { t } from '../../features/i18n/i18n';
import {
  CalendarTask,
  extractTimeFromTitle,
  getCleanTaskTitle,
  TasksCacheData,
  TasksPluginTask,
  tasksToCalendarTasks
} from './taskPayloadAdapter';
import { TasksDateTarget, TasksDisplayFormat } from '../../types/settings';
import { TasksQueryFilter } from './TasksQueryFilter';
import { CoalescedRunner, yieldIfFrameBudgetExceeded } from '../../utils/async';

export { extractTimeFromTitle };

// CHANGE: Define Scheduled emoji instead of Due
const getScheduledDateEmoji = (): string => '⏳';
const getStartDateEmoji = (): string => '🛫';
const getDueDateEmoji = (): string => '📅';
const TASKS_CACHE_TIMEOUT_MS = 5000;
const TASKS_CACHE_RETRY_DELAY_MS = 10000;
const DEFAULT_TIMED_TASK_DURATION_MINUTES = 30;

/**
 * Updates or removes the time block `(H:MM)` / `(H:MM AM)` or their range forms
 * embedded in a task's markdown line (i.e. inside the description, before metadata emojis).
 *
 * Pass `startTime = null` to strip the time block entirely (all-day).
 * Pass `startTime` equal to `endTime` (or `endTime = null`) to write a
 * single-time block.  Otherwise a range is written.
 *
 * @param line          The full task markdown line (after date update).
 * @param startTime     New start time in `HH:mm` (24h) format, or null to remove.
 * @param endTime       New end time in `HH:mm` (24h) format, or null for a single-time block.
 * @param timeFormat24h When true (default), write `H:MM`; when false write `H:MM AM/PM`.
 * @returns The modified line.
 */
export function updateTimeInLine(
  line: string,
  startTime: string | null,
  endTime: string | null,
  timeFormat24h = true,
  dateSymbol = getScheduledDateEmoji(),
  displayFormat: TasksDisplayFormat = 'standard'
): string {
  // Strip any existing time block (24h or 12h) from the line.
  const timeBlockPattern =
    /\s*\(\d{1,2}:\d{2}(?:\s*[AaPp][Mm])?(?:-\d{1,2}:\d{2}(?:\s*[AaPp][Mm])?)?\)/g;
  // Any list marker and status character: Tasks allows `* [/]`, `1. [-]` and custom statuses.
  const taskPrefixPattern = /^\s*(?:[-*+]|\d+[.)])\s+\[[^\]]\]\s+/;
  const dayPlannerPrefixPattern = new RegExp(
    `(${taskPrefixPattern.source})\\d{1,2}:\\d{2}(?:\\s*-\\s*\\d{1,2}:\\d{2})?\\s+`
  );
  let result = line.replace(timeBlockPattern, '').replace(dayPlannerPrefixPattern, '$1');

  if (startTime) {
    const isDayPlanner = displayFormat === 'dayPlanner';
    const fmt = (t: string) => formatTimeToken(t, isDayPlanner ? true : timeFormat24h);
    const fmtStart = fmt(startTime);
    const fmtEnd = endTime && endTime !== startTime ? fmt(endTime) : null;
    if (isDayPlanner) {
      const dayPlannerPrefix = fmtEnd ? `${fmtStart} - ${fmtEnd}` : fmtStart;
      const taskPrefixMatch = result.match(taskPrefixPattern);
      if (taskPrefixMatch) {
        result = `${taskPrefixMatch[0]}${dayPlannerPrefix} ${result.slice(taskPrefixMatch[0].length)}`;
      } else {
        result = `${dayPlannerPrefix} ${result}`;
      }
      return result.trimEnd();
    }

    const timeBlock = fmtEnd ? `(${fmtStart}-${fmtEnd})` : `(${fmtStart})`;

    // Insert before the configured date marker (guaranteed present after updateTaskLine).
    const scheduledEmojiIdx = result.indexOf(dateSymbol);
    if (scheduledEmojiIdx !== -1) {
      const before = result.slice(0, scheduledEmojiIdx).trimEnd();
      const after = result.slice(scheduledEmojiIdx);
      result = `${before} ${timeBlock} ${after}`;
    } else {
      // Fallback: insert before any block link, or append to end.
      const blockLinkRegex = /(\s*\^[a-zA-Z0-9-]+)$/;
      const blockLinkMatch = result.match(blockLinkRegex);
      if (blockLinkMatch) {
        const withoutBlockLink = result.replace(blockLinkRegex, '');
        result = `${withoutBlockLink.trimEnd()} ${timeBlock}${blockLinkMatch[1]}`;
      } else {
        result = `${result.trimEnd()} ${timeBlock}`;
      }
    }
  }

  return result;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Formats a time string token for embedding in a task title.
 * Input is expected to be in `HH:mm` (24h) format as produced by `getTime()`.
 * When `timeFormat24h` is false the output is formatted as `h:mm AM/PM`.
 */
function formatTimeToken(time: string, timeFormat24h: boolean): string {
  if (timeFormat24h) {
    // Normalise to H:MM (drop leading zero) for a clean, compact appearance.
    const parsed = DateTime.fromFormat(time, 'HH:mm');
    return parsed.isValid ? parsed.toFormat('H:mm') : time;
  }
  // 12h: "9:00 AM", "12:30 PM", etc.
  const parsed = DateTime.fromFormat(time, 'HH:mm').isValid
    ? DateTime.fromFormat(time, 'HH:mm')
    : DateTime.fromFormat(time, 'H:mm');
  return parsed.isValid ? parsed.toFormat('h:mm a').toUpperCase() : time;
}

export type EditableEventResponse = [OFCEvent, EventLocation | null];

export class TasksPluginProvider
  implements CalendarProvider<TasksProviderConfig>, SyncKeyProvider, TaskBacklogProvider
{
  // Static metadata for registry
  static readonly type = 'tasks';
  static readonly displayName = 'Obsidian Tasks';
  static getConfigurationComponent(): FCReactComponent<TasksConfigComponentProps> {
    return TasksConfigComponent;
  }
  private async toggleTaskWithTasksApi(
    task: CalendarTask,
    isDone: boolean
  ): Promise<{ writtenLines: string[]; actualOneBasedLine: number }> {
    const tasksApi = (
      this.plugin.app as unknown as {
        plugins?: {
          plugins?: Record<
            string,
            {
              apiV1?: {
                executeToggleTaskDoneCommand?: (line: string, path: string) => string;
              };
            }
          >;
        };
      }
    ).plugins?.plugins?.['obsidian-tasks-plugin']?.apiV1;

    if (typeof tasksApi?.executeToggleTaskDoneCommand !== 'function') {
      throw new Error('Unable to toggle task status: the Obsidian Tasks API is unavailable.');
    }
    const executeToggleTaskDoneCommand = tasksApi.executeToggleTaskDoneCommand;

    const file = this.app.getFileByPath(task.filePath);
    if (!file) throw new Error(`File not found: ${task.filePath}`);

    let writtenLines: string[] = [task.originalMarkdown];
    let actualOneBasedLine = task.lineNumber;
    await this.app.rewrite(file, content => {
      const newline = content.includes('\r\n') ? '\r\n' : '\n';
      const lines = content.split(/\r?\n/);
      let lineIndex = task.lineNumber - 1;
      if (lines[lineIndex] !== task.originalMarkdown) {
        const matches: number[] = [];
        for (let i = 0; i < lines.length; i++) {
          if (lines[i] === task.originalMarkdown) {
            matches.push(i);
          }
        }
        if (matches.length !== 1) {
          throw new Error(
            'Unable to toggle task status: the task line changed. Wait for sync and try again.'
          );
        }
        lineIndex = matches[0];
      }
      actualOneBasedLine = lineIndex + 1;
      const currentLine = lines[lineIndex];

      const standardCheckbox = currentLine.match(/^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]/);
      if (standardCheckbox) {
        const currentIsDone = standardCheckbox[1].toLowerCase() === 'x';
        if (currentIsDone === isDone) {
          writtenLines = [currentLine];
          return content;
        }
      }

      const replacement = executeToggleTaskDoneCommand(currentLine, task.filePath);
      const replacementLines = replacement.split(/\r?\n/).filter(l => l.trim().length > 0);
      writtenLines = replacementLines.length > 0 ? replacementLines : [replacement];
      lines.splice(lineIndex, 1, ...writtenLines);
      return lines.join(newline);
    });
    return { writtenLines, actualOneBasedLine };
  }

  public async toggleComplete(eventId: string, isDone: boolean): Promise<boolean> {
    try {
      const event = PluginState.getCache()?.getEventById(eventId);
      if (!event || !event.uid || event.type !== 'single') {
        throw new Error(
          `Event with session ID ${eventId} not found, has no UID, or is not a single event.`
        );
      }

      const task = this.allTasks.find(t => t.id === event.uid);
      if (!task) {
        throw new Error(`Task with persistent ID ${event.uid} not found in provider cache.`);
      }

      const { writtenLines: replacementLines, actualOneBasedLine } =
        await this.toggleTaskWithTasksApi(task, isDone);

      // Update internal task model (including originalMarkdown and multi-line recurring splits)
      // and push updates to EventCache immediately for responsive UI & consistent diffs.
      await this.applyEditedTaskLinesInMemoryAndSync(
        task.filePath,
        actualOneBasedLine,
        task.id,
        replacementLines,
        true
      );

      return true;
    } catch (e) {
      if (e instanceof Error) {
        console.error('Error toggling task completion:', e);
        showNotice(e.message);
      }
      // If an error occurs, we return false. The CalendarView will revert the checkbox.
      return false;
    }
  }

  private app: ObsidianInterface;
  private plugin: FullCalendarPlugin;
  private source: TasksProviderConfig;

  // Live array of all tasks from the Tasks plugin.
  private allTasks: CalendarTask[] = [];
  private isSubscribed = false;
  private isTasksCacheWarm = false;
  private pendingGetEventsCount = 0;
  private hasCompletedWarmEventsLoad = false;
  private needsReloadAfterGetEvents = false;
  private tasksPromise: Promise<void> | null = null;
  private tasksPromiseResolve: (() => void) | null = null;
  private tasksCacheTimeoutId: number | null = null;
  private trailingReloadTimeoutId: number | null = null;
  private liveSyncRunner = new CoalescedRunner();
  private latestPendingCacheData: TasksCacheData | null = null;
  private cacheUpdateEventRef: EventRef | null = null;
  private isDisposed = false;
  private cacheResetGeneration = 0;
  private lastSyncedDisplayDateTarget: TasksDateTarget | null = null;

  readonly type = 'tasks';
  readonly displayName = 'Obsidian Tasks';
  readonly isRemote = false;
  readonly loadPriority = 30;
  readonly supportsSecondStage = false;

  // Keep constructor broadly typed to align with ProviderRegistry's dynamic loading signature.

  constructor(source: TasksProviderConfig, plugin: FullCalendarPlugin, app?: ObsidianInterface) {
    if (!app) {
      throw new Error('TasksPluginProvider requires an Obsidian app interface.');
    }
    this.app = app;
    this.plugin = plugin;
    this.source = source;
    // No parser instantiation needed anymore.
  }

  /**
   * On-demand cache warming: requests initial data from the Tasks plugin and waits for response.
   */
  private isWarmTasksCacheData(
    cacheData: TasksCacheData
  ): cacheData is TasksCacheData & { tasks: TasksPluginTask[] } {
    return (
      !!cacheData &&
      ((typeof cacheData.state === 'string' && cacheData.state === 'Warm') ||
        (typeof cacheData.state === 'object' && cacheData.state?.name === 'Warm')) &&
      Array.isArray(cacheData.tasks)
    );
  }

  private clearTasksCacheTimeout(): void {
    if (this.tasksCacheTimeoutId) {
      window.clearTimeout(this.tasksCacheTimeoutId);
      this.tasksCacheTimeoutId = null;
    }
  }

  private resolveTasksCacheWarm(cacheData: TasksCacheData): boolean {
    if (!this.isWarmTasksCacheData(cacheData)) {
      return false;
    }

    this.clearTasksCacheTimeout();
    this.allTasks = this.parseTasksForCalendar(cacheData.tasks);
    this.isTasksCacheWarm = true;

    const resolve = this.tasksPromiseResolve;
    this.tasksPromise = null;
    this.tasksPromiseResolve = null;
    resolve?.();

    return true;
  }

  private _ensureTasksCacheIsWarm(): Promise<void> {
    if (this.isTasksCacheWarm) {
      return Promise.resolve();
    }
    if (this.tasksPromise) {
      return this.tasksPromise;
    }
    const resetGen = this.cacheResetGeneration;
    let didTimeout = false;
    this.tasksPromise = new Promise((resolve, reject) => {
      this.tasksPromiseResolve = resolve;

      const callback = (cacheData: TasksCacheData) => {
        if (resetGen !== this.cacheResetGeneration) {
          return;
        }
        // this.debugTasksCachePayload('request-cache-update', cacheData);
        if (this.resolveTasksCacheWarm(cacheData)) {
          if (didTimeout && this.pendingGetEventsCount === 0 && !this.hasCompletedWarmEventsLoad) {
            PluginState.getProviderRegistry().reloadProviderNow(this.source.id);
          }
        }
      };
      const workspace = this.plugin.app.workspace as unknown as {
        trigger: (event: string, callback: (data: TasksCacheData) => void) => void;
      };

      this.tasksCacheTimeoutId = window.setTimeout(() => {
        if (!this.isTasksCacheWarm) {
          didTimeout = true;
          console.error(
            "Full Calendar: Timed out waiting for Tasks plugin's cache. The Tasks plugin may not be enabled or may have failed to load."
          );
          this.clearTasksCacheTimeout();
          this.tasksPromise = null;
          this.tasksPromiseResolve = null;
          reject(new RecoverableProviderLoadError("Timed out waiting for Tasks plugin's cache."));
        }
      }, TASKS_CACHE_TIMEOUT_MS);
      workspace.trigger('obsidian-tasks-plugin:request-cache-update', callback);
    });
    return this.tasksPromise;
  }

  public getLoadRetryPolicy(): { retryDelayMs: number } {
    return { retryDelayMs: TASKS_CACHE_RETRY_DELAY_MS };
  }

  private parseTimeString(time: string): DateTime | null {
    const formats = ['H:mm', 'HH:mm', 'h:mm a'];
    for (const format of formats) {
      const parsed = DateTime.fromFormat(time, format);
      if (parsed.isValid) {
        return parsed;
      }
    }
    return null;
  }

  private getDefaultEndTime(startTime: string): string {
    const parsed = this.parseTimeString(startTime);
    return parsed
      ? parsed.plus({ minutes: DEFAULT_TIMED_TASK_DURATION_MINUTES }).toFormat('HH:mm')
      : startTime;
  }

  private computeScheduledEndTime(
    task: CalendarTask,
    startTime: string,
    dropInstant: DateTime
  ): string {
    if (task.startTime && task.endTime) {
      const prevStart = this.parseTimeString(task.startTime);
      const prevEnd = this.parseTimeString(task.endTime);
      if (prevStart && prevEnd && prevEnd > prevStart) {
        const durationMinutes = prevEnd.diff(prevStart, 'minutes').minutes;
        return dropInstant.plus({ minutes: durationMinutes }).toFormat('HH:mm');
      }
    }
    return this.getDefaultEndTime(startTime);
  }

  /**
   * Helper to convert a CalendarTask to an OFCEvent and EventLocation.
   * Uses the configured Tasks calendar display date field with no fallback.
   */
  private _taskToOFCEvent(task: CalendarTask): [OFCEvent, EventLocation | null] | null {
    const displayDate = this.getTaskDateValue(
      task,
      PluginState.getSettings().tasksIntegration.calendarDisplayDateTarget
    );

    if (!displayDate) {
      return null;
    }

    const completedStatus: string | false = task.isDone
      ? task.doneDate
        ? DateTime.fromJSDate(task.doneDate).toISODate() || 'done'
        : 'done'
      : false;

    const ofcEvent: OFCEvent = task.startTime
      ? {
          type: 'single',
          title: task.title,
          allDay: false,
          date: DateTime.fromJSDate(displayDate).toFormat('yyyy-MM-dd'),
          endDate: null,
          startTime: task.startTime,
          endTime: task.endTime ?? this.getDefaultEndTime(task.startTime),
          completed: completedStatus,
          uid: task.id
        }
      : {
          type: 'single',
          title: task.title,
          allDay: true,
          date: DateTime.fromJSDate(displayDate).toFormat('yyyy-MM-dd'),
          endDate: null,
          completed: completedStatus,
          uid: task.id
        };

    const location: EventLocation = {
      file: { path: task.filePath },
      lineNumber: task.lineNumber
    };

    return [ofcEvent, location];
  }

  private clearTrailingReloadTimeout(): void {
    if (this.trailingReloadTimeoutId !== null) {
      window.clearTimeout(this.trailingReloadTimeoutId);
      this.trailingReloadTimeoutId = null;
    }
  }

  private settlePendingTasksPromise(): void {
    const resolve = this.tasksPromiseResolve;
    this.tasksPromise = null;
    this.tasksPromiseResolve = null;
    resolve?.();
  }

  public onCacheReset(): void {
    this.cacheResetGeneration++;
    this.allTasks = [];
    this.lastSyncedDisplayDateTarget = null;
    this.isTasksCacheWarm = false;
    this.hasCompletedWarmEventsLoad = false;
    this.needsReloadAfterGetEvents = false;
    this.latestPendingCacheData = null;
    this.clearTasksCacheTimeout();
    this.clearTrailingReloadTimeout();
    this.settlePendingTasksPromise();
    this.liveSyncRunner.cancel();
  }

  public teardown(): void {
    this.cacheResetGeneration++;
    this.isDisposed = true;
    this.isSubscribed = false;
    this.allTasks = [];
    this.lastSyncedDisplayDateTarget = null;
    this.latestPendingCacheData = null;
    this.clearTasksCacheTimeout();
    this.clearTrailingReloadTimeout();
    this.settlePendingTasksPromise();
    this.liveSyncRunner.cancel();
    if (this.cacheUpdateEventRef) {
      const workspace = this.plugin.app.workspace as unknown as {
        offref?: (ref: EventRef) => void;
      };
      workspace.offref?.(this.cacheUpdateEventRef);
      this.cacheUpdateEventRef = null;
    }
  }

  /**
   * Initializes the provider by subscribing to live updates from the Tasks plugin.
   * Now performs granular diff and sync with EventCache.
   */
  public initialize(): void {
    if (this.isSubscribed) {
      return;
    }
    this.isDisposed = false;

    const getSafeCache = () => {
      try {
        return PluginState.getCache();
      } catch {
        return null;
      }
    };

    const handleLiveCacheUpdate = (cacheData: TasksCacheData) => {
      if (this.isDisposed || !this.isWarmTasksCacheData(cacheData)) {
        return;
      }

      if (!this.isTasksCacheWarm) {
        const cache = getSafeCache();
        const shouldReload =
          (!cache || cache.initialized !== false || cache.isPopulating) &&
          this.pendingGetEventsCount === 0 &&
          !this.hasCompletedWarmEventsLoad;
        this.resolveTasksCacheWarm(cacheData);
        PluginState.getProviderRegistry().refreshBacklogViews();
        if (shouldReload) {
          PluginState.getProviderRegistry().reloadProviderNow(this.source.id);
        }
        return;
      }

      this.latestPendingCacheData = cacheData;
      this.liveSyncRunner.runDetached(async () => {
        const nextData = this.latestPendingCacheData;
        this.latestPendingCacheData = null;
        if (!nextData || this.isDisposed || !this.isWarmTasksCacheData(nextData)) {
          return;
        }

        const cache = getSafeCache();
        if (!cache) {
          return;
        }

        if (cache.initialized === false && !cache.isPopulating) {
          this.allTasks = this.parseTasksForCalendar(nextData.tasks);
          PluginState.getProviderRegistry().refreshBacklogViews();
          return;
        }

        if (this.pendingGetEventsCount > 0 || !this.hasCompletedWarmEventsLoad) {
          this.allTasks = this.parseTasksForCalendar(nextData.tasks);
          PluginState.getProviderRegistry().refreshBacklogViews();
          if (this.pendingGetEventsCount > 0) {
            this.needsReloadAfterGetEvents = true;
          } else {
            PluginState.getProviderRegistry().reloadProviderNow(this.source.id);
          }
          return;
        }

        const oldTasksMap = new Map(this.allTasks.map(task => [task.id, task]));
        const newTasks = this.parseTasksForCalendar(nextData.tasks);
        const newTasksMap = new Map(newTasks.map(task => [task.id, task]));

        const providerPayload = {
          additions: [] as { event: OFCEvent; location: EventLocation | null }[],
          updates: [] as {
            persistentId: string;
            event: OFCEvent;
            location: EventLocation | null;
          }[],
          deletions: [] as string[]
        };

        const currentDisplayTarget =
          PluginState.getSettings().tasksIntegration.calendarDisplayDateTarget;
        const previousDisplayTarget = this.lastSyncedDisplayDateTarget ?? currentDisplayTarget;
        const targetChanged =
          this.lastSyncedDisplayDateTarget !== null &&
          this.lastSyncedDisplayDateTarget !== currentDisplayTarget;

        // Find deletions
        for (const [id, oldTask] of oldTasksMap.entries()) {
          if (!newTasksMap.has(id)) {
            if (this.getTaskDateValue(oldTask, previousDisplayTarget)) {
              providerPayload.deletions.push(id);
            }
          }
        }

        // Find additions and modifications
        for (const [id, newTask] of newTasksMap.entries()) {
          const oldTask = oldTasksMap.get(id);
          const transformed = this._taskToOFCEvent(newTask);
          const wasDated = oldTask
            ? !!this.getTaskDateValue(oldTask, previousDisplayTarget)
            : false;
          const isDated = transformed !== null;

          if (!oldTask && isDated) {
            const [ofcEvent, location] = transformed;
            providerPayload.additions.push({ event: ofcEvent, location });
          } else if (
            oldTask &&
            (oldTask.originalMarkdown !== newTask.originalMarkdown || targetChanged)
          ) {
            if (wasDated && isDated) {
              const [ofcEvent, location] = transformed;
              providerPayload.updates.push({ persistentId: id, event: ofcEvent, location });
            } else if (!wasDated && isDated) {
              const [ofcEvent, location] = transformed;
              providerPayload.additions.push({ event: ofcEvent, location });
            } else if (wasDated && !isDated) {
              providerPayload.deletions.push(id);
            }
          }
        }

        // Update the provider's internal state for the next diff.
        this.allTasks = newTasks;
        this.lastSyncedDisplayDateTarget = currentDisplayTarget;

        // Send the entire batch of changes to the ProviderRegistry for translation and execution.
        if (
          providerPayload.additions.length > 0 ||
          providerPayload.updates.length > 0 ||
          providerPayload.deletions.length > 0
        ) {
          await PluginState.getProviderRegistry().processProviderUpdates(
            this.source.id,
            providerPayload
          );
        }

        if (!this.isDisposed) {
          PluginState.getProviderRegistry().refreshBacklogViews();
        }
      });
    };

    const workspace = this.plugin.app.workspace as unknown as {
      on: (event: string, callback: (data: TasksCacheData) => void) => EventRef;
    };

    this.cacheUpdateEventRef = workspace.on('obsidian-tasks-plugin:cache-update', data => {
      handleLiveCacheUpdate(data);
    });
    this.plugin.registerEvent(this.cacheUpdateEventRef);
    this.isSubscribed = true;
  }

  /**
   * Parses the raw task data from the Tasks plugin into our internal, simplified CalendarTask format.
   */
  private parseTasksForCalendar(tasks: TasksPluginTask[]): CalendarTask[] {
    return tasksToCalendarTasks(tasks);
  }

  // ====================================================================
  // DATA-SERVING METHODS (READ)
  // ====================================================================

  async getEvents(_range?: { start: Date; end: Date }): Promise<EditableEventResponse[]> {
    const resetGen = this.cacheResetGeneration;
    this.pendingGetEventsCount++;
    try {
      await this._ensureTasksCacheIsWarm();
      if (resetGen !== this.cacheResetGeneration) {
        return [];
      }
      const tasksSnapshot = [...this.allTasks];
      const results: EditableEventResponse[] = [];
      let frameStart = performance.now();
      for (let i = 0; i < tasksSnapshot.length; i++) {
        const event = this._taskToOFCEvent(tasksSnapshot[i]);
        if (event !== null) {
          results.push(event);
        }
        frameStart = await yieldIfFrameBudgetExceeded(frameStart, 6);
        if (resetGen !== this.cacheResetGeneration) {
          return [];
        }
      }
      if (resetGen === this.cacheResetGeneration && this.isTasksCacheWarm) {
        this.hasCompletedWarmEventsLoad = true;
        this.lastSyncedDisplayDateTarget =
          PluginState.getSettings().tasksIntegration.calendarDisplayDateTarget;
      }
      return results;
    } finally {
      this.pendingGetEventsCount--;
      if (this.pendingGetEventsCount === 0 && this.needsReloadAfterGetEvents) {
        this.needsReloadAfterGetEvents = false;
        this.clearTrailingReloadTimeout();
        this.trailingReloadTimeoutId = window.setTimeout(() => {
          this.trailingReloadTimeoutId = null;
          if (this.isDisposed) return;
          try {
            PluginState.getProviderRegistry().reloadProviderNow(this.source.id);
          } catch {
            // Ignore if registry was torn down
          }
        }, 0);
      }
    }
  }

  public async filterTasksByGlobalQuery(tasks: CalendarTask[]): Promise<CalendarTask[]> {
    const tasksPlugin = (
      this.plugin.app as unknown as {
        plugins?: {
          plugins?: Record<
            string,
            {
              settings?: { globalQuery?: string };
              loadData?: () => Promise<{ globalQuery?: string } | null>;
            }
          >;
        };
      }
    ).plugins?.plugins?.['obsidian-tasks-plugin'];
    const persistedData = tasksPlugin?.settings?.globalQuery
      ? null
      : await tasksPlugin?.loadData?.();
    const globalQuery = tasksPlugin?.settings?.globalQuery ?? persistedData?.globalQuery;

    if (!globalQuery) {
      return tasks;
    }
    const filter = new TasksQueryFilter(globalQuery);
    return filter.filter(tasks);
  }

  public async getUndatedTasks(): Promise<ParsedUndatedTask[]> {
    const resetGen = this.cacheResetGeneration;
    await this._ensureTasksCacheIsWarm();
    if (resetGen !== this.cacheResetGeneration) {
      return [];
    }
    let tasks = this.allTasks.filter(t => !this.hasBacklogTargetDate(t) && !t.isDone);

    const settings = PluginState.getSettings();
    const backlogQuery = settings.tasksIntegration.backlogQuery?.trim();
    if (backlogQuery) {
      tasks = new TasksQueryFilter(backlogQuery).filter(tasks);
    }

    if (settings.tasksIntegration.includeGlobalQueryInBacklog) {
      tasks = await this.filterTasksByGlobalQuery(tasks);
    }

    return tasks.map(t => ({
      title: t.title,
      isDone: t.isDone,
      location: {
        path: t.filePath,
        // FIX: The task ID used by the backlog MUST match the canonical 0-indexed ID.
        // Our internal lineNumber is 1-based, so subtract 1 to get the 0-based index for the ID.
        lineNumber: t.lineNumber - 1
      }
    }));
  }

  public getTaskBacklogInfo(): TaskBacklogInfo {
    return {
      id: this.source.id,
      name: this.source.name || 'Tasks',
      title: 'Tasks backlog'
    };
  }

  public async getTaskBacklogItems(): Promise<TaskBacklogItem[]> {
    const tasks = await this.getUndatedTasks();
    return tasks.map(task => ({
      id: `${task.location.path}::${task.location.lineNumber}`,
      title: task.title,
      completed: task.isDone,
      subtitle: `${task.location.path}:${task.location.lineNumber + 1}`
    }));
  }

  public async setTaskBacklogItemComplete(taskId: string, isDone: boolean): Promise<boolean> {
    try {
      const task = this.allTasks.find(t => t.id === taskId);
      if (!task) {
        throw new Error(`Task with persistent ID ${taskId} not found in provider cache.`);
      }

      const { writtenLines: replacementLines, actualOneBasedLine } =
        await this.toggleTaskWithTasksApi(task, isDone);
      await this.applyEditedTaskLinesInMemoryAndSync(
        task.filePath,
        actualOneBasedLine,
        task.id,
        replacementLines,
        true
      );
      PluginState.getProviderRegistry().refreshBacklogViews();
      return true;
    } catch (e) {
      if (e instanceof Error) {
        console.error('Error toggling backlog task completion:', e);
        showNotice(e.message);
      }
      return false;
    }
  }

  public async openTaskBacklogItem(taskId: string): Promise<void> {
    const parsed = this.parseTaskHandle(taskId);
    if (!parsed) {
      throw new Error('Invalid task handle format. Expected "filePath::lineNumber".');
    }

    const file = this.plugin.app.vault.getAbstractFileByPath(parsed.filePath);
    if (!(file instanceof TFile)) {
      throw new Error(`Task file not found: ${parsed.filePath}`);
    }

    const leaf = this.plugin.app.workspace.getLeaf(true);
    await leaf.openFile(file);
    if (leaf.view instanceof MarkdownView) {
      leaf.view.editor.setCursor({ line: parsed.zeroBasedLine, ch: 0 });
    }
  }

  public async deleteTaskBacklogItem(taskId: string): Promise<void> {
    await this.deleteEvent({ persistentId: taskId });
    PluginState.getProviderRegistry().refreshBacklogViews();
  }

  // ====================================================================
  // FILE-WRITING METHODS (CUD)
  // ====================================================================

  private parseTaskHandle(taskId: string): { filePath: string; zeroBasedLine: number } | null {
    const sepIndex = taskId.lastIndexOf('::');
    if (sepIndex <= 0) {
      return null;
    }
    const filePath = taskId.slice(0, sepIndex);
    const linePart = taskId.slice(sepIndex + 2);
    if (!/^\d+$/.test(linePart)) {
      return null;
    }
    return { filePath, zeroBasedLine: Number.parseInt(linePart, 10) };
  }

  private parseMarkdownLineToCalendarTask(
    filePath: string,
    oneBasedLine: number,
    markdownLine: string
  ): CalendarTask {
    const lineWithoutPrefix = markdownLine.replace(/^\s*(?:[-*+]|\d+[.)])\s+\[[^\]]+\]\s+/, '');
    const { title, startTime, endTime } = getCleanTaskTitle({
      path: filePath,
      description: lineWithoutPrefix,
      taskLocation: { lineNumber: oneBasedLine - 1 },
      originalMarkdown: markdownLine
    });

    const parseEmojiDate = (emoji: string): Date | null => {
      const match = markdownLine.match(new RegExp(`${emoji}\\s*(\\d{4}-\\d{2}-\\d{2})`, 'u'));
      if (!match) return null;
      const parsed = DateTime.fromISO(match[1]);
      return parsed.isValid ? parsed.toJSDate() : null;
    };

    return {
      id: `${filePath}::${oneBasedLine - 1}`,
      filePath,
      lineNumber: oneBasedLine,
      originalMarkdown: markdownLine,
      title,
      isDone: /^\s*(?:[-*+]|\d+[.)])\s+\[[xX]\]/.test(markdownLine),
      scheduledDate: parseEmojiDate('⏳'),
      dueDate: parseEmojiDate('📅'),
      startDate: parseEmojiDate('🛫'),
      doneDate: parseEmojiDate('✅'),
      startTime,
      endTime: startTime ? (endTime ?? this.getDefaultEndTime(startTime)) : null
    };
  }

  private async applyEditedTaskLinesInMemoryAndSync(
    filePath: string,
    oneBasedLine: number,
    oldTaskId: string,
    replacementLines: string[],
    syncEventCache: boolean
  ): Promise<void> {
    const delta = replacementLines.length - 1;
    const oldTask = this.allTasks.find(t => t.id === oldTaskId);
    const additions: { event: OFCEvent; location: EventLocation | null }[] = [];
    const updates: { persistentId: string; event: OFCEvent; location: EventLocation | null }[] = [];
    const deletions: string[] = [];

    const nextTasks: CalendarTask[] = [];
    const parsedReplacements = replacementLines.map((line, idx) =>
      this.parseMarkdownLineToCalendarTask(filePath, oneBasedLine + idx, line)
    );

    let replaced = false;
    for (const existing of this.allTasks) {
      if (existing.id === oldTaskId) {
        replaced = true;
        for (let idx = 0; idx < parsedReplacements.length; idx++) {
          const parsed = parsedReplacements[idx];
          nextTasks.push(parsed);
          const transformed = this._taskToOFCEvent(parsed);
          if (idx === 0) {
            const wasDated = oldTask ? this._taskToOFCEvent(oldTask) !== null : false;
            if (wasDated && transformed) {
              updates.push({
                persistentId: oldTaskId,
                event: transformed[0],
                location: transformed[1]
              });
            } else if (!wasDated && transformed) {
              additions.push({ event: transformed[0], location: transformed[1] });
            } else if (wasDated && !transformed) {
              deletions.push(oldTaskId);
            }
          } else if (transformed) {
            additions.push({ event: transformed[0], location: transformed[1] });
          }
        }
        continue;
      }

      if (delta !== 0 && existing.filePath === filePath && existing.lineNumber > oneBasedLine) {
        const oldShiftedId = existing.id;
        existing.lineNumber += delta;
        existing.id = `${existing.filePath}::${existing.lineNumber - 1}`;
        const transformed = this._taskToOFCEvent(existing);
        if (transformed) {
          updates.push({
            persistentId: oldShiftedId,
            event: transformed[0],
            location: transformed[1]
          });
        }
      }
      nextTasks.push(existing);
    }

    if (!replaced) {
      for (const parsed of parsedReplacements) {
        nextTasks.push(parsed);
        const transformed = this._taskToOFCEvent(parsed);
        if (transformed) {
          additions.push({ event: transformed[0], location: transformed[1] });
        }
      }
    }

    // Sort descending when shifting down (`delta > 0`) or ascending when shifting up (`delta < 0`)
    // isn't needed because CacheSyncHandler Pass 1 resolves all persistentIds before mutating!
    this.allTasks = nextTasks;

    if (syncEventCache && (additions.length > 0 || updates.length > 0 || deletions.length > 0)) {
      await PluginState.getProviderRegistry().processProviderUpdates(this.source.id, {
        additions,
        updates,
        deletions
      });
    }
  }

  /**
   * Surgically replaces a line in a file. Verifies expectedMarkdown when provided
   * so stale line numbers never corrupt unrelated lines after concurrent edits.
   */
  private async replaceTaskInFile(
    filePath: string,
    lineNumber: number,
    newLines: string[],
    expectedMarkdown?: string
  ): Promise<number> {
    const file = this.app.getFileByPath(filePath);
    if (!file) throw new Error(`File not found: ${filePath}`);

    let writtenOneBasedLine = lineNumber;
    await this.app.rewrite(file, content => {
      const newline = content.includes('\r\n') ? '\r\n' : '\n';
      const lines = content.split(/\r?\n/);
      let lineIndex = lineNumber - 1;
      if (expectedMarkdown !== undefined && lines[lineIndex] !== expectedMarkdown) {
        const matches: number[] = [];
        for (let i = 0; i < lines.length; i++) {
          if (lines[i] === expectedMarkdown) {
            matches.push(i);
          }
        }
        if (matches.length !== 1) {
          throw new Error(
            'Unable to modify task: the task line changed on disk. Wait for sync and try again.'
          );
        }
        lineIndex = matches[0];
      }
      if (lineIndex < 0 || lineIndex >= lines.length) {
        throw new Error(`Task line ${lineNumber} is out of range in ${filePath}.`);
      }
      writtenOneBasedLine = lineIndex + 1;
      lines.splice(lineIndex, 1, ...newLines);
      return lines.join(newline);
    });
    return writtenOneBasedLine;
  }

  /**
   * Updates the date component of a task's original markdown line.
   * Changed to use Scheduled Date (⏳) instead of Due Date (📅).
   */
  private getDateTargetEmoji(target: TasksDateTarget): string {
    switch (target) {
      case 'startDate':
        return getStartDateEmoji();
      case 'dueDate':
        return getDueDateEmoji();
      case 'scheduledDate':
      default:
        return getScheduledDateEmoji();
    }
  }

  private setTaskDate(task: CalendarTask, target: TasksDateTarget, date: Date | null): void {
    switch (target) {
      case 'startDate':
        task.startDate = date;
        break;
      case 'dueDate':
        task.dueDate = date;
        break;
      case 'scheduledDate':
        task.scheduledDate = date;
        break;
    }
  }

  private getTaskDateValue(task: CalendarTask, target: TasksDateTarget): Date | null {
    switch (target) {
      case 'startDate':
        return task.startDate;
      case 'dueDate':
        return task.dueDate;
      case 'scheduledDate':
      default:
        return task.scheduledDate;
    }
  }

  private hasBacklogTargetDate(task: CalendarTask): boolean {
    return !!this.getTaskDateValue(
      task,
      PluginState.getSettings().tasksIntegration.backlogDateTarget
    );
  }

  private getTaskPlanningDateTargets(): TasksDateTarget[] {
    const { backlogDateTarget, calendarDisplayDateTarget } =
      PluginState.getSettings().tasksIntegration;
    return Array.from(new Set<TasksDateTarget>([calendarDisplayDateTarget, backlogDateTarget]));
  }

  private updateTaskLine(
    originalMarkdown: string,
    newDate: Date,
    target: TasksDateTarget = 'scheduledDate'
  ): string {
    const dateSymbol = this.getDateTargetEmoji(target);
    const newDateString = DateTime.fromJSDate(newDate).toFormat('yyyy-MM-dd'); // MODIFIED
    const newDateComponent = `${dateSymbol} ${newDateString}`;
    const dateRegex = new RegExp(`${dateSymbol}\\s*\\d{4}-\\d{2}-\\d{2}`, 'u');

    if (originalMarkdown.match(dateRegex)) {
      return originalMarkdown.replace(dateRegex, newDateComponent);
    }
    // Otherwise, append it, being careful to preserve any block links (^uuid).
    const blockLinkRegex = /(\s*\^[a-zA-Z0-9-]+)$/;
    const blockLinkMatch = originalMarkdown.match(blockLinkRegex);
    if (blockLinkMatch) {
      const contentWithoutBlockLink = originalMarkdown.replace(blockLinkRegex, '');
      return `${contentWithoutBlockLink.trimEnd()} ${newDateComponent}${blockLinkMatch[1]}`;
    }
    return `${originalMarkdown.trimEnd()} ${newDateComponent}`;
  }

  private clearTaskDateLine(
    originalMarkdown: string,
    target: TasksDateTarget = 'scheduledDate'
  ): string {
    const dateSymbol = this.getDateTargetEmoji(target);
    const dateRegex = new RegExp(`\\s*${escapeRegExp(dateSymbol)}\\s*\\d{4}-\\d{2}-\\d{2}`, 'u');
    const withoutTime = updateTimeInLine(
      originalMarkdown,
      null,
      null,
      PluginState.getSettings().timeFormat24h,
      dateSymbol,
      PluginState.getSettings().tasksIntegration.taskDisplayFormat ?? 'dayPlanner'
    );
    return withoutTime.replace(dateRegex, '').trimEnd();
  }

  // --- REPLACE createEvent and updateEvent with new versions ---
  createEvent(_event: OFCEvent): Promise<EditableEventResponse> {
    showNotice(t('notices.tasks.createViaPlugin'));
    return Promise.reject(
      new Error(
        'Full Calendar cannot create tasks directly. Please use the Tasks plugin modal or commands.'
      )
    );
  }

  async updateEvent(
    handle: EventHandle,
    _oldEvent: OFCEvent,
    newEvent: OFCEvent
  ): Promise<EventLocation | null> {
    if (newEvent.type !== 'single' || !newEvent.date) {
      throw new Error('Tasks provider can only update single, dated events.');
    }

    const newDate = DateTime.fromISO(newEvent.date).toJSDate();
    const validation = await this.canBeScheduledAt(newEvent, newDate);
    if (!validation.isValid) {
      showNotice(validation.reason || t('notices.tasks.defaultValidation'));
      throw new Error(validation.reason || 'This task cannot be scheduled on this date.');
    }

    const taskId = handle.persistentId;

    // Extract time from the dropped event.  allDay → clear time block; timed → update it.
    const startTime = newEvent.allDay ? null : newEvent.startTime;
    const endTime = newEvent.allDay ? null : (newEvent.endTime ?? null);
    const timeFormat24h = PluginState.getSettings().timeFormat24h;
    const taskDisplayFormat = PluginState.getSettings().tasksIntegration.taskDisplayFormat;

    await this._surgicallyUpdateTask(
      taskId,
      newDate,
      startTime,
      endTime,
      timeFormat24h,
      taskDisplayFormat ?? 'dayPlanner'
    );
    const parsedHandle = this.parseTaskHandle(taskId);
    if (!parsedHandle) {
      throw new Error('Invalid task handle format. Expected "filePath::lineNumber".');
    }
    return {
      file: { path: parsedHandle.filePath },
      lineNumber: parsedHandle.zeroBasedLine + 1
    };
  }

  async deleteEvent(handle: EventHandle): Promise<void> {
    const parsedHandle = this.parseTaskHandle(handle.persistentId);
    if (!parsedHandle) {
      throw new Error('Invalid task handle format. Expected "filePath::lineNumber".');
    }
    const { filePath, zeroBasedLine } = parsedHandle;
    const deletedOneBasedLine = zeroBasedLine + 1;
    const targetTask = this.allTasks.find(t => t.id === handle.persistentId);

    // Pre-update in-memory state BEFORE writing the file (with rollback on error)
    // so an immediate `cache-update` never double-decrements sibling line numbers.
    const previousTasks = this.allTasks.map(t => ({ ...t }));
    const nextTasks: CalendarTask[] = [];
    const shiftedDatedUpdates: {
      persistentId: string;
      event: OFCEvent;
      location: EventLocation | null;
    }[] = [];

    for (const t of this.allTasks) {
      if (t.id === handle.persistentId) {
        continue;
      }
      if (t.filePath === filePath && t.lineNumber > deletedOneBasedLine) {
        const oldShiftedId = t.id;
        t.lineNumber -= 1;
        t.id = `${t.filePath}::${t.lineNumber - 1}`;
        const transformed = this._taskToOFCEvent(t);
        if (transformed) {
          shiftedDatedUpdates.push({
            persistentId: oldShiftedId,
            event: transformed[0],
            location: transformed[1]
          });
        }
      }
      nextTasks.push(t);
    }
    this.allTasks = nextTasks;

    try {
      await this.replaceTaskInFile(filePath, deletedOneBasedLine, [], targetTask?.originalMarkdown);
    } catch (err) {
      this.allTasks = previousTasks;
      throw err;
    }

    if (shiftedDatedUpdates.length > 0) {
      await PluginState.getProviderRegistry().processProviderUpdates(this.source.id, {
        additions: [],
        updates: shiftedDatedUpdates,
        deletions: []
      });
    }
  }

  /**
   * Centralized helper for surgically updating a task line in a file.
   * This is called by updateEvent (for drags and resizes).
   */
  private async _surgicallyUpdateTask(
    taskId: string,
    newDate: Date,
    startTime?: string | null,
    endTime?: string | null,
    timeFormat24h = true,
    taskDisplayFormat: TasksDisplayFormat = 'dayPlanner'
  ): Promise<void> {
    const task = this.allTasks.find(t => t.id === taskId);
    if (!task) {
      throw new Error(`Cannot find original task with ID ${taskId} to update.`);
    }
    const dateTarget = PluginState.getSettings().tasksIntegration.calendarDisplayDateTarget;
    let newLine = this.updateTaskLine(task.originalMarkdown, newDate, dateTarget);
    // Only update the time block when explicitly provided (undefined = no change).
    if (startTime !== undefined) {
      newLine = updateTimeInLine(
        newLine,
        startTime,
        endTime ?? null,
        timeFormat24h,
        this.getDateTargetEmoji(dateTarget),
        taskDisplayFormat
      );
    }

    const previousMarkdown = task.originalMarkdown;
    const previousDate = this.getTaskDateValue(task, dateTarget);
    const previousStartTime = task.startTime;
    const previousEndTime = task.endTime;

    task.originalMarkdown = newLine;
    this.setTaskDate(task, dateTarget, newDate);
    if (startTime !== undefined) {
      task.startTime = startTime;
      task.endTime = startTime ? (endTime ?? null) : null;
    }

    try {
      await this.replaceTaskInFile(task.filePath, task.lineNumber, [newLine], previousMarkdown);
    } catch (err) {
      task.originalMarkdown = previousMarkdown;
      this.setTaskDate(task, dateTarget, previousDate);
      task.startTime = previousStartTime;
      task.endTime = previousEndTime;
      throw err;
    }
  }

  public ownsTaskId(taskId: string): boolean {
    const parsed = this.parseTaskHandle(taskId);
    if (!parsed || taskId.startsWith('caldav::') || taskId.startsWith('googletasks_')) {
      return false;
    }
    return (
      this.allTasks.some(t => t.id === taskId) || Boolean(this.app.getFileByPath(parsed.filePath))
    );
  }

  public async validateTaskSchedule(
    taskId: string,
    date: Date
  ): Promise<{ isValid: boolean; reason?: string }> {
    const task = this.allTasks.find(t => t.id === taskId);
    if (!task) {
      return { isValid: true };
    }
    return this.canBeScheduledAt(
      {
        uid: taskId,
        title: '',
        type: 'single',
        allDay: true,
        date: '',
        endDate: null,
        completed: false
      },
      date
    );
  }

  public async scheduleTask(taskId: string, date: Date, allDay = true): Promise<void> {
    const task = this.allTasks.find(t => t.id === taskId);
    if (!task) {
      throw new Error(`Cannot find original task to schedule at ${taskId}`);
    }
    const settings = PluginState.getSettings();
    const zone = settings.displayTimezone || DateTime.local().zoneName;
    const droppedInstant = DateTime.fromJSDate(date).setZone(zone);
    const droppedIsoDate = droppedInstant.isValid ? droppedInstant.toISODate() : null;
    const scheduledDate = droppedIsoDate ? DateTime.fromISO(droppedIsoDate).toJSDate() : date;

    const dateTargets = this.getTaskPlanningDateTargets();
    let newLine = dateTargets.reduce(
      (line, dateTarget) => this.updateTaskLine(line, scheduledDate, dateTarget),
      task.originalMarkdown
    );

    const scheduledStartTime =
      allDay || !droppedInstant.isValid ? null : droppedInstant.toFormat('HH:mm');
    const scheduledEndTime =
      allDay || !scheduledStartTime
        ? null
        : this.computeScheduledEndTime(task, scheduledStartTime, droppedInstant);

    const calendarDisplayDateTarget = settings.tasksIntegration.calendarDisplayDateTarget;
    const taskDisplayFormat = settings.tasksIntegration.taskDisplayFormat ?? 'dayPlanner';

    newLine = updateTimeInLine(
      newLine,
      scheduledStartTime,
      scheduledEndTime,
      settings.timeFormat24h,
      this.getDateTargetEmoji(calendarDisplayDateTarget),
      taskDisplayFormat
    );

    // Update in-memory state BEFORE writing the file so that the Tasks plugin's
    // async `cache-update` event (triggered by the file write below) sees the
    // already-updated task in `this.allTasks` and produces an empty diff.
    // Without this pre-update, the live handler would see oldTask.originalMarkdown
    // without a date while the Tasks plugin cache shows the new dated markdown,
    // classify the task as `!wasDated && isDated` (an "addition"), and create a
    // duplicate calendar event alongside the one already added by
    // `CacheMutationHandler.scheduleTask → syncCalendar`.
    const previousMarkdown = task.originalMarkdown;
    const previousDates = dateTargets.map(dt => ({
      target: dt,
      value: this.getTaskDateValue(task, dt)
    }));
    const previousStartTime = task.startTime;
    const previousEndTime = task.endTime;

    task.originalMarkdown = newLine;
    for (const dateTarget of dateTargets) {
      this.setTaskDate(task, dateTarget, scheduledDate);
    }
    task.startTime = scheduledStartTime;
    task.endTime = scheduledEndTime;

    try {
      await this.replaceTaskInFile(task.filePath, task.lineNumber, [newLine], previousMarkdown);
    } catch (err) {
      // Restore the previous in-memory state if the file write fails so the
      // provider cache stays consistent with the file on disk.
      task.originalMarkdown = previousMarkdown;
      for (const { target, value } of previousDates) {
        this.setTaskDate(task, target, value);
      }
      task.startTime = previousStartTime;
      task.endTime = previousEndTime;
      throw err;
    }

    const tasksApi = (
      this.plugin.app as unknown as {
        plugins?: {
          plugins?: Record<
            string,
            { apiV1?: { editTaskLineModal: (line: string) => Promise<string | undefined> } }
          >;
        };
      }
    ).plugins?.plugins?.['obsidian-tasks-plugin']?.apiV1;
    if (tasksApi && settings.tasksIntegration.openEditModalAfterBacklogDrop) {
      const editedTaskLine = await tasksApi.editTaskLineModal(newLine);
      if (editedTaskLine && editedTaskLine.trim().length > 0 && editedTaskLine !== newLine) {
        const liveTask = this.allTasks.find(t => t.id === taskId) ?? task;
        const replacementLines = editedTaskLine
          .split(/\r?\n/)
          .filter(line => line.trim().length > 0);
        if (replacementLines.length > 0) {
          const actualLine = await this.replaceTaskInFile(
            liveTask.filePath,
            liveTask.lineNumber,
            replacementLines,
            newLine
          );
          await this.applyEditedTaskLinesInMemoryAndSync(
            liveTask.filePath,
            actualLine,
            liveTask.id,
            replacementLines,
            false
          );
        }
      }
    } else if (!tasksApi && settings.tasksIntegration.openEditModalAfterBacklogDrop) {
      showNotice(t('notices.tasks.scheduledNoModal'));
    }
  }

  public async unscheduleTask(taskId: string): Promise<void> {
    const task = this.allTasks.find(t => t.id === taskId);
    if (!task) {
      throw new Error(`Cannot find original task to unschedule at ${taskId}`);
    }

    const dateTargets = this.getTaskPlanningDateTargets();
    const newLine = dateTargets.reduce(
      (line, dateTarget) => this.clearTaskDateLine(line, dateTarget),
      task.originalMarkdown
    );

    // Update in-memory state BEFORE writing the file (same race-condition fix as
    // scheduleTask) so the live `cache-update` handler sees an empty diff.
    const previousMarkdown = task.originalMarkdown;
    const previousDates = dateTargets.map(dt => ({
      target: dt,
      value: this.getTaskDateValue(task, dt)
    }));
    const previousStartTime = task.startTime;
    const previousEndTime = task.endTime;
    task.originalMarkdown = newLine;
    for (const dateTarget of dateTargets) {
      this.setTaskDate(task, dateTarget, null);
    }
    task.startTime = null;
    task.endTime = null;

    try {
      await this.replaceTaskInFile(task.filePath, task.lineNumber, [newLine], previousMarkdown);
    } catch (err) {
      task.originalMarkdown = previousMarkdown;
      for (const { target, value } of previousDates) {
        this.setTaskDate(task, target, value);
      }
      task.startTime = previousStartTime;
      task.endTime = previousEndTime;
      throw err;
    }
  }

  public async editInProviderUI(eventId: string): Promise<void> {
    const tasksApi = (
      this.plugin.app as unknown as {
        plugins?: {
          plugins?: Record<
            string,
            { apiV1?: { editTaskLineModal: (line: string) => Promise<string | undefined> } }
          >;
        };
      }
    ).plugins?.plugins?.['obsidian-tasks-plugin']?.apiV1;
    if (!tasksApi) {
      showNotice(t('notices.tasks.apiUnavailable'));
      return;
    }

    // Step 1: Use the eventId (Session ID) to look up the full OFCEvent from the main cache.
    const eventFromCache = PluginState.getCache()?.getEventById(eventId);
    if (!eventFromCache || !eventFromCache.uid) {
      throw new Error(
        `Could not find event or its persistent UID in the main cache for session ID ${eventId}.`
      );
    }
    const persistentId = eventFromCache.uid; // This is the "filePath::lineNumber" ID.

    // Step 2: Use the persistentId to find the corresponding task in the provider's internal cache.
    const task = this.allTasks.find(t => t.id === persistentId);
    if (!task) {
      // This error is more specific and helpful for debugging.
      throw new Error(`Task with persistent ID ${persistentId} not found in the provider's cache.`);
    }

    // Step 3: Proceed with the rest of the logic, which is now guaranteed to have the correct data.
    const originalMarkdown = task.originalMarkdown;
    const editedTaskLine = await tasksApi.editTaskLineModal(originalMarkdown);

    if (editedTaskLine && editedTaskLine.trim().length > 0 && editedTaskLine !== originalMarkdown) {
      const replacementLines = editedTaskLine.split(/\r?\n/).filter(line => line.trim().length > 0);
      if (replacementLines.length > 0) {
        const actualLine = await this.replaceTaskInFile(
          task.filePath,
          task.lineNumber,
          replacementLines,
          originalMarkdown
        );
        await this.applyEditedTaskLinesInMemoryAndSync(
          task.filePath,
          actualLine,
          task.id,
          replacementLines,
          true
        );
      }
    }
  }

  /**
   * Determines if an event can be scheduled at the given date.
   * This implements guardrail logic to prevent scheduling conflicts.
   */
  public canBeScheduledAt(
    event: OFCEvent,
    date: Date
  ): Promise<{ isValid: boolean; reason?: string }> {
    if (!event.uid) {
      // If there's no UID, we can't look up the task. Default to allowing it.
      return Promise.resolve({ isValid: true });
    }

    // The event UID is the persistent handle (e.g., "path/to/file.md::0").
    const task = this.allTasks.find(t => t.id === event.uid);
    if (!task) {
      // Task not found in the provider's cache. Allow the drop but log a warning.
      console.warn(`[Tasks Provider] Could not find task with ID ${event.uid} for validation.`);
      return Promise.resolve({ isValid: true });
    }

    const zone = PluginState.getSettings().displayTimezone || DateTime.local().zoneName;
    const dropDateIso = DateTime.fromJSDate(date).setZone(zone).toISODate();
    const dropDate = dropDateIso
      ? DateTime.fromISO(dropDateIso).startOf('day')
      : DateTime.fromJSDate(date).startOf('day');

    // Rule 1: Cannot schedule before the start date.
    if (task.startDate) {
      const startDate = DateTime.fromJSDate(task.startDate).startOf('day');
      if (dropDate < startDate) {
        return Promise.resolve({
          isValid: false,
          reason: `Cannot schedule before the start date (${startDate.toFormat('yyyy-MM-dd')}).`
        });
      }
    }

    // Rule 2: Cannot schedule after the due date.
    if (task.dueDate) {
      const dueDate = DateTime.fromJSDate(task.dueDate).startOf('day');
      if (dropDate > dueDate) {
        return Promise.resolve({
          isValid: false,
          reason: `Cannot schedule after the due date (${dueDate.toFormat('yyyy-MM-dd')}).`
        });
      }
    }

    // If all checks pass, the drop is valid.
    return Promise.resolve({ isValid: true });
  }

  // ====================================================================
  // PROVIDER METADATA & CONFIG
  // ====================================================================

  getCapabilities(): CalendarProviderCapabilities {
    return {
      canCreate: false, // Prevents UI creation and standard addEvent pathway.
      canEdit: true,
      canDelete: true,
      hasCustomEditUI: true,
      supportsMultiDay: false,
      supportsRecurrence: false,
      taskSupport: 'task-only',
      contextMenu: {
        allowGenericTaskActions: false,
        providesNativeTaskSemantics: true
      }
    };
  }

  getConfigurationComponent(): FCReactComponent<TasksConfigComponentProps> {
    return TasksConfigComponent;
  }

  getEventHandle(event: OFCEvent): EventHandle | null {
    if (event.uid) {
      return { persistentId: event.uid };
    }
    return null;
  }

  computeSyncKey(event: OFCEvent): string {
    return event.uid || JSON.stringify(event);
  }

  createInstanceOverride(
    _masterEvent: OFCEvent,
    _instanceDate: string,
    _newEventData: OFCEvent
  ): Promise<EditableEventResponse> {
    return Promise.reject(new Error('Tasks provider does not support recurring event overrides.'));
  }

  private readonly settingsRowComponent: FCReactComponent<{
    source: Partial<import('../../types').CalendarInfo>;
  }> = ({ source }) => {
    const name = source.name ?? this.displayName;
    return React.createElement(
      'div',
      { className: 'setting-item-control ofc-settings-row-tasks-provider' },
      React.createElement('input', {
        disabled: true,
        type: 'text',
        value: name,
        className: 'ofc-setting-input'
      })
    );
  };

  // UI Components for settings remain the same.
  getSettingsRowComponent(): FCReactComponent<{
    source: Partial<import('../../types').CalendarInfo>;
  }> {
    return this.settingsRowComponent;
  }
}
