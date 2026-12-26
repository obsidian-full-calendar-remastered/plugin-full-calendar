import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { execSync, execFileSync, spawn } from 'node:child_process';
import { recordBuildMetrics } from './record-build-metrics.mjs';

const PLUGIN_ID = 'full-calendar-remastered';
const BENCH_VAULT_NAME = 'obsidian-bench-vault';

function resolveObsidianBinary(ext) {
  if (process.platform === 'win32') {
    const candidates = [
      `D:\\ProgramFiles\\Obsidian\\Obsidian.${ext}`,
      process.env.LOCALAPPDATA
        ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Obsidian', `Obsidian.${ext}`)
        : null
    ].filter(Boolean);
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return 'obsidian';
}

function obsidianEval(cliBin, code, timeoutMs = 10000) {
  return execFileSync(cliBin, ['eval', `code=${code}`], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: timeoutMs
  }).trim();
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function getActiveVaultName(cliBin) {
  return obsidianEval(cliBin, 'app.vault.getName()')
    .replace(/^=>\s*/, '')
    .trim();
}

function isGcExposed(cliBin) {
  try {
    return obsidianEval(cliBin, "typeof window.gc === 'function'").includes('true');
  } catch {
    return false;
  }
}

async function waitForObsidianReady(cliBin, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const ready = obsidianEval(
        cliBin,
        'Boolean(window.app && app.vault && app.plugins && app.workspace.layoutReady)',
        5000
      );
      if (ready.includes('true')) {
        await sleep(1500);
        return true;
      }
    } catch {
      // Still booting
    }
    await sleep(1000);
  }
  return false;
}

async function launchObsidianWithGc(cliBin, exeBin) {
  console.log(` | Launching Obsidian with --js-flags=--expose-gc (${exeBin})...`);
  const uri = `obsidian://open?vault=${encodeURIComponent(BENCH_VAULT_NAME)}`;
  const child = spawn(exeBin, ['--js-flags=--expose-gc', uri], {
    detached: true,
    stdio: 'ignore'
  });
  child.unref();
  const ready = await waitForObsidianReady(cliBin, 35000);
  if (!ready) {
    throw new Error('Timed out waiting for Obsidian to start and enable CLI.');
  }
}

async function reloadObsidianAndWait(cliBin) {
  try {
    obsidianEval(cliBin, "setTimeout(() => window.location.reload(), 50); 'reloading'", 10000);
  } catch {
    // Reload interrupts IPC response; safe to ignore.
  }
  await sleep(2500);
  const ready = await waitForObsidianReady(cliBin, 30000);
  if (!ready) {
    throw new Error('Timed out waiting for Obsidian to reload.');
  }
}

function copyBuiltPluginToBenchVault(rootDir) {
  const destDir = path.join(rootDir, BENCH_VAULT_NAME, '.obsidian', 'plugins', PLUGIN_ID);
  fs.mkdirSync(destDir, { recursive: true });
  for (const [srcName, dstName] of [
    ['main.js', 'main.js'],
    ['styles.css', 'styles.css'],
    ['manifest-beta.json', 'manifest.json']
  ]) {
    fs.copyFileSync(path.join(rootDir, srcName), path.join(destDir, dstName));
  }
  console.log(` | Copied main.js, styles.css, manifest.json to ${BENCH_VAULT_NAME}`);
}

function parseArgs(argv) {
  const opts = { yes: false, runs: 3 };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--yes' || arg === '-y') {
      opts.yes = true;
    } else if (arg === '--runs' && argv[i + 1]) {
      opts.runs = Math.max(1, Number.parseInt(argv[i + 1], 10) || 3);
      i += 1;
    }
  }
  return opts;
}

async function confirmVaultOpen(vaultDir) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(
      `\nThis will launch Obsidian with --js-flags=--expose-gc and open "${vaultDir}".\n` +
        `Please close any running Obsidian window first so the GC flag takes effect.\n` +
        `Press Enter when ready (or type "n" to cancel): `
    );
    if (answer.trim().toLowerCase() === 'n') {
      console.log('Benchmark cancelled.');
      process.exit(0);
    }
  } finally {
    rl.close();
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const rootDir = process.cwd();
  const vaultDir = path.join(rootDir, BENCH_VAULT_NAME);
  const cliBin = resolveObsidianBinary('com');
  const exeBin = resolveObsidianBinary('exe');

  if (!opts.yes) {
    await confirmVaultOpen(vaultDir);
  }

  // Ensure Obsidian is running with --js-flags=--expose-gc
  let running = false;
  try {
    getActiveVaultName(cliBin);
    running = true;
  } catch {
    running = false;
  }

  if (!running) {
    await launchObsidianWithGc(cliBin, exeBin);
  } else if (!isGcExposed(cliBin)) {
    console.warn(
      '  ⚠️ Obsidian is already running WITHOUT --js-flags=--expose-gc.\n' +
        '     Close Obsidian and re-run `pnpm benchmark` for clean GC-settled RAM readings.'
    );
  }

  const activeVault = getActiveVaultName(cliBin);
  if (activeVault !== BENCH_VAULT_NAME) {
    throw new Error(
      `Active Obsidian vault is "${activeVault}", expected "${BENCH_VAULT_NAME}".\n` +
        `Please open "${vaultDir}" in Obsidian and re-run \`pnpm benchmark\`.`
    );
  }

  console.log(`\n=== Preparing deterministic ${BENCH_VAULT_NAME} ===`);
  execSync('python tools/generate_bench_vault.py --skip-plugin-copy', {
    stdio: 'inherit',
    cwd: rootDir
  });

  for (const variant of ['prod', 'lean']) {
    const buildCmd = variant === 'prod' ? 'pnpm run prod' : 'pnpm run prod:lean';
    console.log(`\n=== [${variant.toUpperCase()}] Building (${buildCmd}) ===`);
    execSync(buildCmd, { stdio: 'inherit', cwd: rootDir });

    recordBuildMetrics({ variant, rootDir });

    copyBuiltPluginToBenchVault(rootDir);
    console.log(` | Reloading Obsidian cleanly for ${variant}...`);
    await reloadObsidianAndWait(cliBin);

    console.log(
      `\n=== [${variant.toUpperCase()}] Benchmarking in Obsidian (${opts.runs} runs, GC=${isGcExposed(cliBin)}) ===`
    );
    execFileSync(
      process.execPath,
      [
        path.join('tools', 'benchmark-obsidian-cli.mjs'),
        '--runs',
        String(opts.runs),
        '--record',
        '--variant',
        variant
      ],
      { stdio: 'inherit', cwd: rootDir }
    );
  }

  console.log(
    `\nAll done! Updated docs/assets/meta/benchmarks.json and docs/architecture/system/build-metrics.md.`
  );
}

main();
