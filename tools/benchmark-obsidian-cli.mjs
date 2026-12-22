import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadBenchmarks, compareVersionsDesc, updateMetricsDoc } from './record-build-metrics.mjs';

const PLUGIN_ID = 'full-calendar-remastered';
const OPEN_CALENDAR_CMD = `${PLUGIN_ID}:full-calendar-open`;

/**
 * Resolves the Obsidian CLI binary path (supports PATH or Windows default install location).
 *
 * @returns {string}
 */
function resolveObsidianCli() {
  if (process.platform === 'win32') {
    const candidates = [
      'D:\\ProgramFiles\\Obsidian\\Obsidian.com',
      process.env.LOCALAPPDATA
        ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Obsidian', 'Obsidian.com')
        : null
    ].filter(Boolean);
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return 'obsidian';
}

/**
 * Executes a JavaScript expression inside the currently open Obsidian vault via `obsidian eval`.
 *
 * @param {string} cliBin
 * @param {string} code
 * @returns {string}
 */
function obsidianEval(cliBin, code) {
  const output = execFileSync(cliBin, ['eval', `code=${code}`], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 30000
  });
  return output.trim();
}

/**
 * Computes the median of a numeric array.
 *
 * @param {number[]} values
 * @returns {number}
 */
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/**
 * Parses CLI flags.
 */
function parseArgs(argv) {
  const opts = {
    runs: 3,
    variant: null,
    record: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--runs' && argv[i + 1]) {
      opts.runs = Math.max(1, Number.parseInt(argv[i + 1], 10) || 3);
      i += 1;
    } else if (arg === '--variant' && argv[i + 1]) {
      opts.variant = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--variant=')) {
      opts.variant = arg.slice('--variant='.length);
    } else if (arg === '--record') {
      opts.record = true;
    }
  }
  return opts;
}

/**
 * Extracts the JSON line from Obsidian CLI stdout (ignores any leading prefix).
 *
 * @param {string} raw
 * @returns {any}
 */
function getObsidianEnv(cliBin) {
  let obsidianVersion = null;
  let obsidianInstallerVersion = null;
  try {
    const versionOut = execFileSync(cliBin, ['version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 10000
    }).trim();
    const appMatch = versionOut.match(/^([\d.]+)/);
    const instMatch = versionOut.match(/installer\s+([\d.]+)/i);
    if (appMatch) obsidianVersion = appMatch[1];
    if (instMatch) obsidianInstallerVersion = instMatch[1];
  } catch {
    // Fallback below
  }
  if (!obsidianVersion) {
    try {
      const raw = obsidianEval(
        cliBin,
        "JSON.stringify({ v: (typeof require !== 'undefined' ? require('electron').ipcRenderer.sendSync('version') : null), ua: navigator.userAgent.match(/obsidian\\/([\\d.]+)/i)?.[1] ?? null })"
      );
      const parsed = parseEvalJson(raw);
      obsidianVersion = parsed.v || parsed.ua || null;
      if (!obsidianInstallerVersion && parsed.ua && parsed.ua !== obsidianVersion) {
        obsidianInstallerVersion = parsed.ua;
      }
    } catch {
      // Leave null
    }
  }
  return { obsidianVersion, obsidianInstallerVersion, platform: process.platform };
}

function parseEvalJson(raw) {
  const marker = '__FCR_BENCH__:';
  const markerIdx = raw.lastIndexOf(marker);
  if (markerIdx !== -1) {
    const candidate = raw.slice(markerIdx + marker.length).trim();
    return JSON.parse(candidate.split(/\r?\n/)[0].trim());
  }
  const lines = raw
    .split(/\r?\n/)
    .map(l => l.replace(/^=>\s*/, '').trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (lines[i].startsWith('{') && lines[i].endsWith('}')) {
      try {
        return JSON.parse(lines[i]);
      } catch {
        // Keep checking earlier lines
      }
    }
  }
  throw new Error(`Unexpected obsidian eval output: ${raw}`);
}

function runSingleBenchmark(cliBin) {
  const phase1Code = `(async () => {
    const id = ${JSON.stringify(PLUGIN_ID)};
    await app.plugins.disablePlugin(id);
    await new Promise(r => setTimeout(r, 1500));
    if (typeof window.gc === 'function') window.gc();
    const heapBefore = performance.memory ? performance.memory.usedJSHeapSize : null;
    const t0 = performance.now();
    await app.plugins.enablePlugin(id);
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const elapsedMs = performance.now() - t0;
    await new Promise(r => setTimeout(r, 300));
    if (typeof window.gc === 'function') window.gc();
    const heapAfter = performance.memory ? performance.memory.usedJSHeapSize : null;
    return '__FCR_BENCH__:' + JSON.stringify({
      pluginLoadMs: Number(elapsedMs.toFixed(2)),
      pluginLoadHeapDeltaKb: heapBefore !== null && heapAfter !== null ? Number(((heapAfter - heapBefore) / 1024).toFixed(1)) : null,
      gcExposed: typeof window.gc === 'function'
    });
  })()`;

  const phase2Code = `(async () => {
    const existingLeaves = app.workspace.getLeavesOfType('full-calendar-view');
    for (const leaf of existingLeaves) leaf.detach();
    await new Promise(r => setTimeout(r, 1500));
    if (typeof window.gc === 'function') window.gc();
    const cmdIds = Object.keys(app.commands.commands || {});
    const openCmd = cmdIds.find(c => c.endsWith(':full-calendar-open')) || ${JSON.stringify(OPEN_CALENDAR_CMD)};
    const heapBefore = performance.memory ? performance.memory.usedJSHeapSize : null;
    const t0 = performance.now();
    app.commands.executeCommandById(openCmd);
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { observer.disconnect(); reject(new Error('Timed out waiting for .fc-view-harness')); }, 15000);
      const check = () => {
        if (document.querySelector('.fc-view-harness')) {
          clearTimeout(timeout);
          observer.disconnect();
          requestAnimationFrame(() => requestAnimationFrame(resolve));
          return true;
        }
        return false;
      };
      const observer = new MutationObserver(check);
      observer.observe(document.body, { childList: true, subtree: true });
      check();
    });
    const elapsedMs = performance.now() - t0;
    await new Promise(r => setTimeout(r, 300));
    if (typeof window.gc === 'function') window.gc();
    const heapAfter = performance.memory ? performance.memory.usedJSHeapSize : null;
    return '__FCR_BENCH__:' + JSON.stringify({
      calendarUiMs: Number(elapsedMs.toFixed(2)),
      calendarUiHeapDeltaKb: heapBefore !== null && heapAfter !== null ? Number(((heapAfter - heapBefore) / 1024).toFixed(1)) : null
    });
  })()`;

  const p1 = parseEvalJson(obsidianEval(cliBin, phase1Code));
  const p2 = parseEvalJson(obsidianEval(cliBin, phase2Code));
  return { ...p1, ...p2 };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const cliBin = resolveObsidianCli();

  // Quick sanity check that Obsidian is running with CLI enabled
  const vaultName = obsidianEval(cliBin, 'app.vault.getName()')
    .replace(/^=>\s*/, '')
    .trim();
  const envInfo = getObsidianEnv(cliBin);
  console.log(
    `Connected to Obsidian ${envInfo.obsidianVersion ?? 'unknown'} (${envInfo.platform}) | vault: ${vaultName} (runs=${opts.runs})`
  );

  const samples = [];
  for (let i = 0; i < opts.runs; i += 1) {
    const sample = runSingleBenchmark(cliBin);
    samples.push(sample);
    console.log(
      `  Run ${i + 1}/${opts.runs}: load=${sample.pluginLoadMs} ms | calendarUI=${sample.calendarUiMs} ms`
    );
  }

  const summary = {
    runs: opts.runs,
    vault: vaultName,
    obsidianVersion: envInfo.obsidianVersion ?? null,
    ...(envInfo.obsidianInstallerVersion
      ? { obsidianInstallerVersion: envInfo.obsidianInstallerVersion }
      : {}),
    platform: envInfo.platform ?? process.platform,
    measuredAt: new Date().toISOString().slice(0, 10),
    pluginLoadMs: Number(median(samples.map(s => s.pluginLoadMs)).toFixed(2)),
    calendarUiMs: Number(median(samples.map(s => s.calendarUiMs)).toFixed(2))
  };

  const loadHeaps = samples.map(s => s.pluginLoadHeapDeltaKb).filter(v => typeof v === 'number');
  const uiHeaps = samples.map(s => s.calendarUiHeapDeltaKb).filter(v => typeof v === 'number');
  if (loadHeaps.length > 0) summary.pluginLoadHeapDeltaKb = Number(median(loadHeaps).toFixed(1));
  if (uiHeaps.length > 0) summary.calendarUiHeapDeltaKb = Number(median(uiHeaps).toFixed(1));
  summary.gcExposed = samples.some(s => s.gcExposed === true);
  if (!summary.gcExposed) {
    console.warn(
      '  ⚠️ window.gc() is not exposed — launch Obsidian with --js-flags=--expose-gc for clean RAM measurements.'
    );
  }

  console.log('\nMedian results:');
  console.log(JSON.stringify(summary, null, 2));

  if (opts.record) {
    if (opts.variant !== 'prod' && opts.variant !== 'lean') {
      throw new Error('When using --record, specify --variant prod or --variant lean.');
    }
    const rootDir = process.cwd();
    const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'manifest-beta.json'), 'utf8'));
    const version = String(manifest?.version || '').trim();
    const dataPath = path.join(rootDir, 'docs', 'assets', 'meta', 'benchmarks.json');
    const data = loadBenchmarks(dataPath);
    const existing = data.entries[version] ?? {
      date: summary.measuredAt,
      builds: {},
      runtime: null
    };
    const existingRuntime =
      existing.runtime && typeof existing.runtime === 'object' ? existing.runtime : {};

    data.entries[version] = {
      ...existing,
      runtime: {
        ...existingRuntime,
        [opts.variant]: summary
      }
    };

    const sortedEntries = {};
    for (const key of Object.keys(data.entries).sort(compareVersionsDesc)) {
      sortedEntries[key] = data.entries[key];
    }
    data.entries = sortedEntries;

    fs.writeFileSync(dataPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    const docPath = path.join(rootDir, 'docs', 'architecture', 'system', 'build-metrics.md');
    if (fs.existsSync(docPath)) {
      updateMetricsDoc(docPath, data);
    }
    console.log(
      `\nSaved runtime.${opts.variant} for v${version} to docs/assets/meta/benchmarks.json & build-metrics.md`
    );
  }
}

main();
