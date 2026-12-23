import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadBenchmarks, compareVersionsDesc, updateMetricsDoc } from './record-build-metrics.mjs';

const REPO = 'obsidian-full-calendar-remastered/plugin-full-calendar';
const BENCH_VAULT_NAME = 'obsidian-bench-vault';
const PLUGIN_DIR_NAME = 'full-calendar-remastered';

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

function obsidianEval(cliBin, code, timeoutMs = 30000) {
  return execFileSync(cliBin, ['eval', `code=${code}`], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: timeoutMs
  }).trim();
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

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
    const firstLine = candidate.split(/\r?\n/)[0].trim();
    return JSON.parse(firstLine);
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

async function downloadFile(url, destPath) {
  const res = await fetch(url, { headers: { 'User-Agent': 'fcr-runtime-backfill' } });
  if (!res.ok) {
    throw new Error(`Download failed (${res.status}) for ${url}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(destPath, buf);
}

async function reloadObsidianAndWait(cliBin) {
  try {
    obsidianEval(cliBin, "setTimeout(() => window.location.reload(), 50); 'reloading'", 10000);
  } catch {
    // Reloading can interrupt the IPC response; safe to ignore.
  }
  await sleep(2500);
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    try {
      const ready = obsidianEval(
        cliBin,
        'Boolean(window.app && app.vault && app.plugins && app.workspace.layoutReady)',
        5000
      );
      if (ready.includes('true')) {
        await sleep(1500);
        return;
      }
    } catch {
      // Still reloading
    }
    await sleep(1000);
  }
  throw new Error('Timed out waiting for Obsidian to become ready after reload.');
}

async function measureVersion(cliBin, pluginId, runs, envInfo) {
  const samples = [];
  for (let i = 0; i < runs; i += 1) {
    const phase1Code = `(async () => {
      const id = ${JSON.stringify(pluginId)};
      if (app.plugins.enabledPlugins.has(id)) {
        await app.plugins.disablePlugin(id);
      }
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

    const p1 = parseEvalJson(obsidianEval(cliBin, phase1Code, 30000));
    await sleep(1500);

    const phase2Code = `(async () => {
      const viewTypes = ['full-calendar-view', 'full-calendar-sidebar-view'];
      for (const vt of viewTypes) {
        for (const leaf of app.workspace.getLeavesOfType(vt)) leaf.detach();
      }
      await new Promise(r => setTimeout(r, 1500));
      if (typeof window.gc === 'function') window.gc();
      const cmdIds = Object.keys(app.commands.commands || {});
      const openCmd = cmdIds.find(c => c.endsWith(':full-calendar-open'));
      if (!openCmd) return '__FCR_BENCH__:' + JSON.stringify({ calendarUiMs: null, calendarUiHeapDeltaKb: null, missingCmd: true });
      const heapBefore = performance.memory ? performance.memory.usedJSHeapSize : null;
      const t0 = performance.now();
      app.commands.executeCommandById(openCmd);
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => { observer.disconnect(); reject(new Error('Timed out waiting for .fc-view-harness')); }, 15000);
        const check = () => {
          if (document.querySelector('.fc-view-harness') || document.querySelector('.fc')) {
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

    const p2 = parseEvalJson(obsidianEval(cliBin, phase2Code, 30000));
    samples.push({ ...p1, ...p2 });
    await sleep(1000);
  }

  const loadVals = samples.map(s => s.pluginLoadMs).filter(v => typeof v === 'number');
  const uiVals = samples.map(s => s.calendarUiMs).filter(v => typeof v === 'number');
  const loadHeaps = samples.map(s => s.pluginLoadHeapDeltaKb).filter(v => typeof v === 'number');
  const uiHeaps = samples.map(s => s.calendarUiHeapDeltaKb).filter(v => typeof v === 'number');

  const summary = {
    runs,
    vault: BENCH_VAULT_NAME,
    obsidianVersion: envInfo?.obsidianVersion ?? null,
    ...(envInfo?.obsidianInstallerVersion
      ? { obsidianInstallerVersion: envInfo.obsidianInstallerVersion }
      : {}),
    platform: envInfo?.platform ?? process.platform,
    measuredAt: new Date().toISOString().slice(0, 10),
    pluginLoadMs: loadVals.length ? Number(median(loadVals).toFixed(2)) : null,
    calendarUiMs: uiVals.length ? Number(median(uiVals).toFixed(2)) : null
  };
  if (loadHeaps.length) summary.pluginLoadHeapDeltaKb = Number(median(loadHeaps).toFixed(1));
  if (uiHeaps.length) summary.calendarUiHeapDeltaKb = Number(median(uiHeaps).toFixed(1));
  summary.gcExposed = samples.some(s => s.gcExposed === true);
  return summary;
}

function parseArgs(argv) {
  const opts = { runs: 3, force: false, limit: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--runs' && argv[i + 1]) {
      opts.runs = Math.max(1, Number.parseInt(argv[i + 1], 10) || 3);
      i += 1;
    } else if (a === '--force') {
      opts.force = true;
    } else if (a === '--limit' && argv[i + 1]) {
      opts.limit = Math.max(1, Number.parseInt(argv[i + 1], 10) || 1);
      i += 1;
    }
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const rootDir = process.cwd();
  const cliBin = resolveObsidianCli();
  const pluginDir = path.join(rootDir, BENCH_VAULT_NAME, '.obsidian', 'plugins', PLUGIN_DIR_NAME);
  const dataPath = path.join(rootDir, 'docs', 'assets', 'meta', 'benchmarks.json');
  const docPath = path.join(rootDir, 'docs', 'architecture', 'system', 'build-metrics.md');

  const activeVault = obsidianEval(cliBin, 'app.vault.getName()')
    .replace(/^=>\s*/, '')
    .trim();
  if (activeVault !== BENCH_VAULT_NAME) {
    throw new Error(`Expected active vault "${BENCH_VAULT_NAME}", got "${activeVault}".`);
  }
  const envInfo = getObsidianEnv(cliBin);
  console.log(
    `Environment: Obsidian ${envInfo.obsidianVersion ?? 'unknown'} (${envInfo.platform})`
  );

  // Backup current bench vault plugin files (main.js, styles.css, manifest.json)
  const backupDir = path.join(rootDir, BENCH_VAULT_NAME, '.fcr-plugin-backup');
  fs.mkdirSync(backupDir, { recursive: true });
  for (const fname of ['main.js', 'styles.css', 'manifest.json']) {
    const src = path.join(pluginDir, fname);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(backupDir, fname));
  }

  const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=100`, {
    headers: { 'User-Agent': 'fcr-runtime-backfill', Accept: 'application/vnd.github+json' }
  });
  if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}`);
  const releases = await res.json();

  const targets = releases
    .map(r => {
      const version = String(r.tag_name || '')
        .replace(/^v/i, '')
        .trim();
      const assets = r.assets || [];
      return {
        version,
        mainAsset: assets.find(a => a.name === 'main.js'),
        cssAsset: assets.find(a => a.name === 'styles.css'),
        manifestAsset: assets.find(a => a.name === 'manifest.json')
      };
    })
    .filter(t => t.version && t.mainAsset)
    .sort((a, b) => compareVersionsDesc(a.version, b.version));

  const data = loadBenchmarks(dataPath);
  const filtered = targets.filter(t => opts.force || !data.entries[t.version]?.runtime?.prod);
  const queue = opts.limit ? filtered.slice(0, opts.limit) : filtered;

  console.log(
    `Found ${targets.length} releases with main.js; ${queue.length} queued for runtime backfill (runs=${opts.runs}).`
  );

  try {
    for (let idx = 0; idx < queue.length; idx += 1) {
      const t = queue[idx];
      console.log(`\n[${idx + 1}/${queue.length}] Testing v${t.version}...`);
      try {
        await downloadFile(t.mainAsset.browser_download_url, path.join(pluginDir, 'main.js'));
        if (t.cssAsset) {
          await downloadFile(t.cssAsset.browser_download_url, path.join(pluginDir, 'styles.css'));
        }
        if (t.manifestAsset) {
          await downloadFile(
            t.manifestAsset.browser_download_url,
            path.join(pluginDir, 'manifest.json')
          );
        }

        let pluginId = PLUGIN_DIR_NAME;
        const manifestPath = path.join(pluginDir, 'manifest.json');
        if (fs.existsSync(manifestPath)) {
          try {
            pluginId = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).id || PLUGIN_DIR_NAME;
          } catch {
            pluginId = PLUGIN_DIR_NAME;
          }
        }

        await reloadObsidianAndWait(cliBin);
        const summary = await measureVersion(cliBin, pluginId, opts.runs, envInfo);

        const fresh = loadBenchmarks(dataPath);
        const existing = fresh.entries[t.version] ?? {
          date: summary.measuredAt,
          builds: {},
          runtime: null
        };
        const existingRuntime =
          existing.runtime && typeof existing.runtime === 'object' ? existing.runtime : {};
        fresh.entries[t.version] = {
          ...existing,
          runtime: {
            ...existingRuntime,
            prod: summary
          }
        };
        const sortedEntries = {};
        for (const key of Object.keys(fresh.entries).sort(compareVersionsDesc)) {
          sortedEntries[key] = fresh.entries[key];
        }
        fresh.entries = sortedEntries;
        fs.writeFileSync(dataPath, `${JSON.stringify(fresh, null, 2)}\n`, 'utf8');
        updateMetricsDoc(docPath, fresh);

        console.log(
          `  -> SAVED v${t.version}: load=${summary.pluginLoadMs} ms | UI=${summary.calendarUiMs} ms | heap=${summary.pluginLoadHeapDeltaKb ?? '—'} KB / ${summary.calendarUiHeapDeltaKb ?? '—'} KB`
        );
      } catch (err) {
        console.warn(`  -> SKIPPED v${t.version}: ${err.message}`);
      }
    }
  } finally {
    // Always restore the original plugin files in obsidian-bench-vault
    for (const fname of ['main.js', 'styles.css', 'manifest.json']) {
      const bak = path.join(backupDir, fname);
      if (fs.existsSync(bak)) fs.copyFileSync(bak, path.join(pluginDir, fname));
    }
    fs.rmSync(backupDir, { recursive: true, force: true });
    console.log('\nRestored original plugin files in obsidian-bench-vault.');
    try {
      await reloadObsidianAndWait(cliBin);
    } catch {
      // Non-fatal
    }
  }
}

main();
