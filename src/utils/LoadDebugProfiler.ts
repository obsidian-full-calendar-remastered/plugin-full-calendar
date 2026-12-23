/**
 * @file LoadDebugProfiler.ts
 * @brief High-performance load debug profiler for Obsidian Full Calendar.
 *
 * @license See LICENSE.md
 */

export interface ProviderTimingRecord {
  calendarId: string;
  calendarName: string;
  durationMs: number;
  eventCount: number;
  success: boolean;
  error?: string;
}

export interface StageTimingRecord {
  stageName: string;
  durationMs: number;
  providers: ProviderTimingRecord[];
}

export interface PhaseTimingRecord {
  phaseName: string;
  durationMs: number;
}

export interface SubPhaseRecord {
  subPhaseName: string;
  durationMs: number;
  contextPath: string;
  details?: string;
}

export interface FreezeRecord {
  context: string;
  durationMs: number;
  timestamp: number;
  relativeMs?: number;
  contextStack?: string[];
  details?: string;
}

export interface DailyNotesStats {
  totalScanned: number;
  preFiltered: number;
  cacheHits: number;
  readFromDisk: number;
}

export interface DebugLogEntry {
  timestampMs: number;
  wallTimestamp: number;
  type:
    | 'stage_start'
    | 'stage_end'
    | 'provider_start'
    | 'provider_end'
    | 'subphase_start'
    | 'subphase_end'
    | 'freeze'
    | 'info';
  contextPath: string;
  durationMs?: number;
  details?: string;
}

export interface FreezeStats {
  totalCount: number;
  maxDurationMs: number;
  totalFrozenTimeMs: number;
}

export interface LoadReport {
  isColdBoot?: boolean;
  onloadDurationMs: number | null;
  timeToLayoutReadyMs: number | null;
  layoutReadyToPopulateMs: number | null;
  totalPopulateDurationMs: number | null;
  stages: StageTimingRecord[];
  phases: PhaseTimingRecord[];
  subPhases: SubPhaseRecord[];
  freezes: FreezeRecord[];
  freezeStats: FreezeStats;
  dailyNotesStats: DailyNotesStats;
  totalYieldDurationMs: number;
  unaccountedDurationMs: number;
  traceLogs: DebugLogEntry[];
  timestamp: number;
}

interface ContextFrame {
  name: string;
  details?: string;
  startTime: number;
  parentPath: string;
}

const LAG_INTERVAL_MS = 10;
const FREEZE_THRESHOLD_MS = 30;
const round2 = (n: number): number => Number(n.toFixed(2));
const diffMs = (from: number | null, to: number | null): number | null =>
  from !== null && to !== null ? round2(to - from) : null;

function createLoadDebugProfiler() {
  let enabled = true;
  let onloadStartTime: number | null = null;
  let onloadEndTime: number | null = null;
  let layoutReadyTime: number | null = null;
  let populateStartTime: number | null = null;
  let populateEndTime: number | null = null;

  let coldBootReport: LoadReport | null = null;
  let coldBootFormattedReport: string | null = null;
  let isColdBoot = true;
  let totalYieldDurationMs = 0;

  const currentStages = new Map<
    string,
    {
      startTime: number;
      providers: Map<string, { calendarName: string; startTime: number }>;
      completedProviders: ProviderTimingRecord[];
    }
  >();
  const currentPhases = new Map<string, number>();
  let contextStack: ContextFrame[] = [];
  let traceLogs: DebugLogEntry[] = [];
  let completedStages: StageTimingRecord[] = [];
  let completedPhases: PhaseTimingRecord[] = [];
  let completedSubPhases: SubPhaseRecord[] = [];
  let detectedFreezes: FreezeRecord[] = [];
  let dailyNotesStats: DailyNotesStats = {
    totalScanned: 0,
    preFiltered: 0,
    cacheHits: 0,
    readFromDisk: 0
  };

  let lastReport: LoadReport | null = null;
  let lastFormattedReport: string | null = null;
  let lagTimer: number | ReturnType<typeof window.setInterval> | null = null;
  let lastLagCheckTime = 0;

  const getContextPath = (): string => contextStack.map(c => c.name).join(' > ');
  const getContextStack = (): string[] => contextStack.map(c => c.name);
  const getRelativeMs = (): number =>
    round2(performance.now() - (populateStartTime ?? onloadStartTime ?? performance.now()));

  const addLog = (
    type: DebugLogEntry['type'],
    contextPath: string,
    durationMs?: number,
    details?: string
  ): void => {
    const timestampMs = getRelativeMs();
    if (enabled) {
      traceLogs.push({
        timestampMs,
        wallTimestamp: Date.now(),
        type,
        contextPath,
        durationMs,
        details
      });
    }
  };

  const stopLagMonitor = (): void => {
    if (lagTimer !== null) {
      window.clearInterval(lagTimer);
      lagTimer = null;
    }
  };

  const recordFreeze = (context: string, durationMs: number, details?: string): void => {
    if (!enabled) return;
    const activePath = getContextPath();
    const fullContext = activePath ? `${context} [at ${activePath}]` : context;
    detectedFreezes.push({
      context: fullContext,
      durationMs: round2(durationMs),
      timestamp: Date.now(),
      relativeMs: getRelativeMs(),
      contextStack: getContextStack(),
      details
    });
    addLog('freeze', fullContext, durationMs, details);
  };

  const startLagMonitor = (): void => {
    if (typeof window === 'undefined') return;
    stopLagMonitor();
    lastLagCheckTime = performance.now();
    lagTimer = window.setInterval(() => {
      if (!enabled) return;
      const now = performance.now();
      const elapsed = now - lastLagCheckTime;
      const delay = elapsed - LAG_INTERVAL_MS;
      if (delay >= FREEZE_THRESHOLD_MS) {
        recordFreeze(
          `Lag Spike (${getContextPath() || 'Main Thread Event Loop'})`,
          elapsed,
          `Event-loop tick delayed by ${delay.toFixed(1)}ms`
        );
      }
      lastLagCheckTime = now;
    }, LAG_INTERVAL_MS);
  };

  const resetPopulateState = (): void => {
    populateStartTime = null;
    populateEndTime = null;
    totalYieldDurationMs = 0;
    currentStages.clear();
    currentPhases.clear();
    contextStack = [];
    if (!isColdBoot) traceLogs = [];
    else if (traceLogs.length > 2000) traceLogs.splice(0, traceLogs.length - 2000);
    completedStages = [];
    completedPhases = [];
    completedSubPhases = [];
    detectedFreezes = [];
    dailyNotesStats = { totalScanned: 0, preFiltered: 0, cacheHits: 0, readFromDisk: 0 };
  };

  const clearState = (): void => {
    onloadStartTime = null;
    onloadEndTime = null;
    layoutReadyTime = null;
    isColdBoot = true;
    traceLogs = [];
    lastReport = null;
    lastFormattedReport = null;
    coldBootReport = null;
    coldBootFormattedReport = null;
    resetPopulateState();
  };

  const pushContext = (name: string, details?: string): void => {
    if (!enabled) return;
    let lastProviderIdx = -1;
    if (!name.startsWith('Provider: ')) {
      for (let i = contextStack.length - 1; i >= 0; i--) {
        if (contextStack[i].name.startsWith('Provider: ')) {
          lastProviderIdx = i;
          break;
        }
      }
    }
    const parentPath = contextStack
      .filter((c, idx) => !c.name.startsWith('Provider: ') || idx === lastProviderIdx)
      .map(c => c.name)
      .join(' > ');
    contextStack.push({ name, details, startTime: performance.now(), parentPath });
    addLog('subphase_start', parentPath ? `${parentPath} > ${name}` : name, undefined, details);
  };

  const popContext = (expectedName?: string): void => {
    if (!enabled || contextStack.length === 0) return;
    let frame: ContextFrame | undefined;
    if (expectedName !== undefined) {
      let idx = -1;
      for (let i = contextStack.length - 1; i >= 0; i--) {
        if (contextStack[i].name === expectedName) {
          idx = i;
          break;
        }
      }
      if (idx === -1) return;
      frame = contextStack.splice(idx, 1)[0];
    } else {
      frame = contextStack.pop();
    }
    if (!frame) return;
    const durationMs = round2(performance.now() - frame.startTime);
    const contextPath = frame.parentPath ? `${frame.parentPath} > ${frame.name}` : frame.name;
    completedSubPhases.push({
      subPhaseName: frame.name,
      durationMs,
      contextPath,
      details: frame.details
    });
    addLog('subphase_end', contextPath, durationMs, frame.details);
  };

  const formatReportToString = (report: LoadReport): string => {
    const lines: string[] = [
      `[FullCalendar Load Debug & UI Freeze Diagnostic Report${report.isColdBoot ? ' (Cold Boot Startup)' : ''}]`
    ];
    if (report.onloadDurationMs !== null) {
      lines.push(`Plugin onload(): ${report.onloadDurationMs} ms`);
    }
    if (report.timeToLayoutReadyMs !== null) {
      lines.push(`Time to layoutReady: ${report.timeToLayoutReadyMs} ms`);
    }
    if (report.layoutReadyToPopulateMs !== null) {
      lines.push(`LayoutReady delay to populate start: ${report.layoutReadyToPopulateMs} ms`);
    }
    if (report.totalPopulateDurationMs !== null) {
      lines.push(`Total cache population: ${report.totalPopulateDurationMs} ms`);
    }

    lines.push(
      '',
      '🚨 UI Freeze Diagnostic Summary (Main-Thread Stutters > 30ms):',
      `  • Total UI Freezes Detected: ${report.freezeStats.totalCount}`,
      `  • Max Freeze Spike: ${report.freezeStats.maxDurationMs} ms`,
      `  • Total Main-Thread Blocked Time: ${report.freezeStats.totalFrozenTimeMs} ms`
    );

    if (report.freezes.length > 0) {
      lines.push('', 'Detailed Freeze Log (Exact Active Context at Spike):');
      for (const f of report.freezes) {
        const rel = f.relativeMs !== undefined ? `+${f.relativeMs}ms` : '';
        lines.push(
          `  ⚠️ [${rel}] ${f.durationMs} ms -> ${f.context} ${f.details ? `(${f.details})` : ''}`
        );
      }
    }

    if (report.dailyNotesStats.totalScanned > 0) {
      const d = report.dailyNotesStats;
      lines.push(
        '',
        'Daily Notes Optimization Metrics:',
        `  • Total daily notes scanned: ${d.totalScanned}`,
        `  • Metadata pre-filtered (0ms skip): ${d.preFiltered}`,
        `  • In-memory parse cache hits: ${d.cacheHits}`,
        `  • Disk/Vault file reads: ${d.readFromDisk}`
      );
    }

    lines.push('', 'Stage & Provider Breakdown:');
    for (const s of report.stages) {
      lines.push(`  [${s.stageName}] - ${s.durationMs} ms`);
      for (const p of s.providers) {
        const st = p.success ? 'OK' : `FAILED (${p.error || 'Unknown error'})`;
        lines.push(
          `    • ${p.calendarName} (${p.calendarId}): ${p.durationMs} ms | ${p.eventCount} events | ${st}`
        );
      }
    }

    if (report.subPhases.length > 0) {
      lines.push('', 'Detailed Sub-Phase Timing Breakdown:');
      for (const sub of report.subPhases) {
        lines.push(
          `  • ${sub.contextPath}: ${sub.durationMs} ms ${sub.details ? `(${sub.details})` : ''}`
        );
      }
    }

    lines.push('', 'Overhead & Processing Breakdown:');
    for (const p of report.phases) lines.push(`  • ${p.phaseName}: ${p.durationMs} ms`);
    if (report.totalYieldDurationMs > 0) {
      lines.push(`  • Main thread event-loop yields: ${report.totalYieldDurationMs} ms`);
    }
    if (report.unaccountedDurationMs > 0) {
      lines.push(`  • Other post-processing / delays: ${report.unaccountedDurationMs} ms`);
    }

    if (report.traceLogs.length > 0) {
      lines.push('', 'Chronological Timeline Trace Log:');
      for (const l of report.traceLogs.slice(0, 50)) {
        const dur = l.durationMs !== undefined ? ` (${l.durationMs} ms)` : '';
        const det = l.details ? ` [${l.details}]` : '';
        lines.push(
          `  [${l.timestampMs.toFixed(1)}ms] [${l.type.toUpperCase()}] ${l.contextPath}${dur}${det}`
        );
      }
      if (report.traceLogs.length > 50) {
        lines.push(`  ... (${report.traceLogs.length - 50} more entries omitted)`);
      }
    }

    if (report.totalPopulateDurationMs !== null) {
      const sumAll = (
        report.stages.reduce((sum, s) => sum + s.durationMs, 0) +
        report.phases.reduce((sum, p) => sum + p.durationMs, 0) +
        report.totalYieldDurationMs +
        report.unaccountedDurationMs
      ).toFixed(2);
      lines.push('', `Sum of all components: ${sumAll} ms (100% accounted for)`);
    }

    return lines.join('\n');
  };

  const generateReport = (): LoadReport | null => {
    if (!enabled) return null;
    const totalPopulateDurationMs = diffMs(populateStartTime, populateEndTime);
    const yieldMs = round2(totalYieldDurationMs);
    const accounted =
      completedStages.reduce((sum, s) => sum + s.durationMs, 0) +
      completedPhases.reduce((sum, p) => sum + p.durationMs, 0) +
      yieldMs;
    const isColdBootRun = isColdBoot && onloadStartTime !== null;
    const report: LoadReport = {
      isColdBoot: isColdBootRun,
      onloadDurationMs: diffMs(onloadStartTime, onloadEndTime),
      timeToLayoutReadyMs: diffMs(onloadStartTime, layoutReadyTime),
      layoutReadyToPopulateMs: diffMs(layoutReadyTime, populateStartTime),
      totalPopulateDurationMs,
      stages: [...completedStages],
      phases: [...completedPhases],
      subPhases: [...completedSubPhases],
      freezes: [...detectedFreezes],
      freezeStats: {
        totalCount: detectedFreezes.length,
        maxDurationMs: detectedFreezes.reduce((max, f) => Math.max(max, f.durationMs), 0),
        totalFrozenTimeMs: round2(detectedFreezes.reduce((sum, f) => sum + f.durationMs, 0))
      },
      dailyNotesStats: { ...dailyNotesStats },
      totalYieldDurationMs: yieldMs,
      unaccountedDurationMs:
        totalPopulateDurationMs !== null
          ? round2(Math.max(0, totalPopulateDurationMs - accounted))
          : 0,
      traceLogs: [...traceLogs],
      timestamp: Date.now()
    };

    lastReport = report;
    lastFormattedReport = formatReportToString(report);
    if (isColdBootRun && !coldBootReport) {
      coldBootReport = report;
      coldBootFormattedReport = lastFormattedReport;
      isColdBoot = false;
    }
    return report;
  };

  return {
    get isEnabled() {
      return enabled;
    },
    setEnabled(next: boolean): void {
      const prev = enabled;
      enabled = next;
      if (next && !prev) startLagMonitor();
      else if (!next && prev) stopLagMonitor();
    },
    clearState,
    resetPopulateState,
    pushContext,
    popContext,
    getContextPath,
    getContextStack,
    withContext<T>(name: string, fn: () => T, details?: string): T {
      if (!enabled) return fn();
      pushContext(name, details);
      try {
        const res = fn();
        if (res && typeof (res as unknown as Promise<unknown>).then === 'function') {
          return (res as unknown as Promise<unknown>).finally(() => popContext(name)) as T;
        }
        popContext(name);
        return res;
      } catch (e) {
        popContext(name);
        throw e;
      }
    },
    recordFreeze,
    recordDailyNotesStats(stats: Partial<DailyNotesStats>): void {
      if (!enabled) return;
      if (stats.totalScanned !== undefined) dailyNotesStats.totalScanned += stats.totalScanned;
      if (stats.preFiltered !== undefined) dailyNotesStats.preFiltered += stats.preFiltered;
      if (stats.cacheHits !== undefined) dailyNotesStats.cacheHits += stats.cacheHits;
      if (stats.readFromDisk !== undefined) dailyNotesStats.readFromDisk += stats.readFromDisk;
    },
    recordYield(ms: number): void {
      if (enabled) totalYieldDurationMs += ms;
    },
    markPluginOnloadStart(): void {
      if (!enabled) return;
      clearState();
      onloadStartTime = performance.now();
      startLagMonitor();
      addLog('info', 'Plugin onload() started');
    },
    markPluginOnloadEnd(): void {
      if (!enabled || onloadStartTime === null) return;
      onloadEndTime = performance.now();
      stopLagMonitor();
      addLog('info', 'Plugin onload() finished', round2(onloadEndTime - onloadStartTime));
    },
    markLayoutReady(): void {
      if (!enabled) return;
      layoutReadyTime = performance.now();
      addLog('info', 'Obsidian Layout Ready');
    },
    startPopulate(): void {
      if (!enabled) return;
      resetPopulateState();
      populateStartTime = performance.now();
      startLagMonitor();
      addLog('info', 'Event Cache Populate Started');
    },
    startStage(stageName: string): void {
      if (!enabled) return;
      currentStages.set(stageName, {
        startTime: performance.now(),
        providers: new Map(),
        completedProviders: []
      });
      pushContext(stageName);
      addLog('stage_start', stageName);
    },
    startProvider(stageName: string, calendarId: string, calendarName: string): void {
      if (!enabled) return;
      const stage = currentStages.get(stageName);
      if (!stage) return;
      stage.providers.set(calendarId, { calendarName, startTime: performance.now() });
      pushContext(`Provider: ${calendarName} [${calendarId}]`);
      addLog('provider_start', `${stageName} > ${calendarName}`);
    },
    endProvider(
      stageName: string,
      calendarId: string,
      eventCount = 0,
      success = true,
      error?: string
    ): void {
      if (!enabled) return;
      const stage = currentStages.get(stageName);
      const provider = stage?.providers.get(calendarId);
      if (!stage || !provider) return;
      const durationMs = round2(performance.now() - provider.startTime);
      if (durationMs >= 50) {
        recordFreeze(`Provider load: ${provider.calendarName} (${stageName})`, durationMs);
      }
      stage.providers.delete(calendarId);
      stage.completedProviders.push({
        calendarId,
        calendarName: provider.calendarName,
        durationMs,
        eventCount,
        success,
        error
      });
      addLog(
        'provider_end',
        `${stageName} > ${provider.calendarName}`,
        durationMs,
        `events: ${eventCount}, success: ${success}`
      );
      popContext(`Provider: ${provider.calendarName} [${calendarId}]`);
    },
    endStage(stageName: string): void {
      if (!enabled) return;
      const stage = currentStages.get(stageName);
      if (!stage) return;
      const durationMs = round2(performance.now() - stage.startTime);
      currentStages.delete(stageName);
      completedStages.push({ stageName, durationMs, providers: [...stage.completedProviders] });
      addLog('stage_end', stageName, durationMs);
      popContext(stageName);
    },
    startPhase(phaseName: string): void {
      if (!enabled) return;
      currentPhases.set(phaseName, performance.now());
      pushContext(`Phase: ${phaseName}`);
    },
    endPhase(phaseName: string): void {
      if (!enabled) return;
      const startTime = currentPhases.get(phaseName);
      if (startTime === undefined) return;
      const durationMs = round2(performance.now() - startTime);
      if (durationMs >= 50) recordFreeze(`Phase execution: ${phaseName}`, durationMs);
      currentPhases.delete(phaseName);
      completedPhases.push({ phaseName, durationMs });
      popContext(`Phase: ${phaseName}`);
    },
    endPopulate(): void {
      if (!enabled) return;
      populateEndTime = performance.now();
      stopLagMonitor();
      generateReport();
    },
    generateReport,
    formatReportToString,
    getLastReport: () => lastReport,
    getFormattedReport: () => lastFormattedReport,
    getColdBootReport: () => coldBootReport,
    getColdBootFormattedReport: () => coldBootFormattedReport
  };
}

export const LoadDebugProfiler = createLoadDebugProfiler();
