import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const DEFAULT_DATA_REL_PATH = path.join("docs", "assets", "meta", "benchmarks.json");
const DEFAULT_DOC_REL_PATH = path.join("docs", "architecture", "system", "build-metrics.md");
const TABLE_START_MARKER = "<!-- BUILD_METRICS_TABLE:START -->";
const TABLE_END_MARKER = "<!-- BUILD_METRICS_TABLE:END -->";
const CHART_START_MARKER = "<!-- BUILD_METRICS_CHART:START -->";
const CHART_END_MARKER = "<!-- BUILD_METRICS_CHART:END -->";
const RUNTIME_CHART_START_MARKER = "<!-- RUNTIME_METRICS_CHART:START -->";
const RUNTIME_CHART_END_MARKER = "<!-- RUNTIME_METRICS_CHART:END -->";
const RUNTIME_START_MARKER = "<!-- RUNTIME_METRICS_TABLE:START -->";
const RUNTIME_END_MARKER = "<!-- RUNTIME_METRICS_TABLE:END -->";

/**
 * Formats a byte count into a human-readable string (KB or MB).
 * Uses binary 1024-byte units consistently across the table.
 *
 * @param {number | null | undefined} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  if (typeof bytes !== "number" || !Number.isFinite(bytes)) {
    return "—";
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${(bytes / 1024).toFixed(1)} KB`;
}

/**
 * Compares two dotted numeric version strings (e.g. "0.13.8.10" vs "0.13.8.2") descending.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareVersionsDesc(a, b) {
  const partsA = String(a).split(".").map((n) => Number.parseInt(n, 10) || 0);
  const partsB = String(b).split(".").map((n) => Number.parseInt(n, 10) || 0);
  const maxLen = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < maxLen; i += 1) {
    const diff = (partsB[i] ?? 0) - (partsA[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return String(b).localeCompare(String(a));
}

/**
 * Returns the short git commit SHA for the current working directory, or null if unavailable.
 *
 * @param {string} rootDir
 * @returns {string | null}
 */
function getShortCommitSha(rootDir) {
  try {
    return execSync("git rev-parse --short HEAD", {
      cwd: rootDir,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString("utf8")
      .trim() || null;
  } catch {
    return null;
  }
}

/**
 * Loads the benchmark JSON store, returning an empty schema v1 object if missing.
 *
 * @param {string} dataPath
 * @returns {{ schemaVersion: number, entries: Record<string, any> }}
 */
export function loadBenchmarks(dataPath) {
  if (!fs.existsSync(dataPath)) {
    return { schemaVersion: 1, entries: {} };
  }
  const parsed = JSON.parse(fs.readFileSync(dataPath, "utf8"));
  if (!parsed || typeof parsed !== "object" || typeof parsed.entries !== "object" || parsed.entries === null) {
    return { schemaVersion: 1, entries: {} };
  }
  return {
    schemaVersion: typeof parsed.schemaVersion === "number" ? parsed.schemaVersion : 1,
    entries: parsed.entries,
  };
}

/**
 * Formats a compact stacked HTML cell with a bold total and small JS/CSS subtitle.
 *
 * @param {{ mainJsBytes?: number, stylesCssBytes?: number, totalBytes?: number } | null | undefined} build
 * @returns {string}
 */
function formatCompactBuildCell(build) {
  if (!build || typeof build.totalBytes !== "number") {
    return "—";
  }
  const total = formatBytes(build.totalBytes);
  const js = formatBytes(build.mainJsBytes);
  const css = formatBytes(build.stylesCssBytes);
  return `<div style="line-height:1.25;"><strong style="font-size:1.05em;">${total}</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">${js} JS · ${css} CSS</span></div>`;
}

/**
 * Renders the Markdown table block from the benchmarks data object.
 *
 * @param {{ schemaVersion: number, entries: Record<string, any> }} data
 * @returns {string}
 */
export function renderMetricsTable(data) {
  const versions = Object.keys(data.entries).sort(compareVersionsDesc);
  if (versions.length === 0) {
    return [
      TABLE_START_MARKER,
      "",
      "_No production builds recorded yet. Run `pnpm prod` or `pnpm prod:lean` to populate this table._",
      "",
      TABLE_END_MARKER,
    ].join("\n");
  }

  const lines = [
    TABLE_START_MARKER,
    "",
    "| Version | Date | Prod Total | Lean Total |",
    "| :--- | :---: | :---: | :---: |",
  ];

  for (const version of versions) {
    const entry = data.entries[version] ?? {};
    const dateStr = entry.date || "—";
    lines.push(
      `| \`${version}\` | ${dateStr} | ${formatCompactBuildCell(entry.builds?.prod)} | ${formatCompactBuildCell(entry.builds?.lean)} |`
    );
  }

  lines.push("", TABLE_END_MARKER);
  return lines.join("\n");
}

/**
 * Formats a millisecond timing value cleanly.
 *
 * @param {number | null | undefined} ms
 * @returns {string}
 */
function formatMs(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms)) {
    return "—";
  }
  return `${ms.toFixed(1)} ms`;
}

/**
 * Formats a KB heap delta value cleanly.
 *
 * @param {number | null | undefined} kb
 * @returns {string}
 */
function formatHeapKb(kb) {
  if (typeof kb !== "number" || !Number.isFinite(kb)) {
    return "—";
  }
  const sign = kb >= 0 ? "+" : "";
  return `${sign}${(kb / 1024).toFixed(2)} MB`;
}

/**
 * Renders the Markdown runtime benchmark table block from the benchmarks data object.
 *
 * @param {{ schemaVersion: number, entries: Record<string, any> }} data
 * @returns {string}
 */
export function renderRuntimeTable(data) {
  const versions = Object.keys(data.entries)
    .filter((v) => data.entries[v]?.runtime && (data.entries[v].runtime.prod || data.entries[v].runtime.lean))
    .sort(compareVersionsDesc);

  if (versions.length === 0) {
    return [
      RUNTIME_START_MARKER,
      "",
      "_No runtime benchmarks recorded yet. Run `pnpm benchmark` with `obsidian-bench-vault` open to populate this table._",
      "",
      RUNTIME_END_MARKER,
    ].join("\n");
  }

  const lines = [
    RUNTIME_START_MARKER,
    "",
    "| Version | Obsidian | Prod Load | Prod UI | Prod Heap (Load / UI) | Lean Load | Lean UI | Lean Heap (Load / UI) | Runs |",
    "| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
  ];

  for (const version of versions) {
    const rt = data.entries[version]?.runtime ?? {};
    const prod = rt.prod;
    const lean = rt.lean;
    const envSource = prod ?? lean;
    const obsidianEnv = envSource?.obsidianVersion
      ? `\`${envSource.obsidianVersion}\` (${envSource.platform || "unknown"})`
      : envSource?.platform || "—";
    const prodHeap = prod
      ? `${formatHeapKb(prod.pluginLoadHeapDeltaKb)} / ${formatHeapKb(prod.calendarUiHeapDeltaKb)}`
      : "—";
    const leanHeap = lean
      ? `${formatHeapKb(lean.pluginLoadHeapDeltaKb)} / ${formatHeapKb(lean.calendarUiHeapDeltaKb)}`
      : "—";
    const runs = prod?.runs ?? lean?.runs ?? "—";

    lines.push(
      `| \`${version}\` | ${obsidianEnv} | ${formatMs(prod?.pluginLoadMs)} | ${formatMs(prod?.calendarUiMs)} | ${prodHeap} | ${formatMs(lean?.pluginLoadMs)} | ${formatMs(lean?.calendarUiMs)} | ${leanHeap} | ${runs} |`
    );
  }

  lines.push("", RUNTIME_END_MARKER);
  return lines.join("\n");
}

/**
 * Escapes XML special characters for safe SVG text/title embedding.
 *
 * @param {string} s
 * @returns {string}
 */
function escapeXml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Generates a responsive, light/dark-theme-aware inline SVG line chart using
 * MkDocs Material & brand-palette CSS variables.
 *
 * @param {{
 *   title: string,
 *   yLabel: string,
 *   labels: string[],
 *   yMax: number,
 *   yStep: number,
 *   formatTick: (v: number) => string,
 *   series: Array<{ name: string, color: string, fill?: boolean, values: Array<number | null>, formatValue: (v: number) => string }>,
 *   idPrefix: string,
 * }} config
 * @returns {string}
 */
function buildSvgLineChart({ title, yLabel, labels, yMax, yStep, formatTick, series, idPrefix }) {
  const width = 920;
  const height = 400;
  const pad = { top: 64, right: 32, bottom: 96, left: 72 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const xFor = (i) =>
    labels.length <= 1 ? pad.left + plotW / 2 : pad.left + (i / (labels.length - 1)) * plotW;
  const yFor = (v) => pad.top + plotH - (Math.max(0, Math.min(yMax, v)) / yMax) * plotH;

  const parts = [
    `<div style="margin:1.25rem 0;border-radius:12px;border:1px solid var(--fc-border-subtle,rgba(128,128,140,0.22));background:var(--fc-bg-surface,transparent);padding:0.75rem 0.75rem 0.4rem;overflow-x:auto;">`,
    `<svg viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="${escapeXml(title)}" style="display:block;min-width:640px;font-family:var(--md-text-font-family,system-ui,-apple-system,sans-serif);">`,
  ];

  // Optional area gradient for the primary series
  const fillSeries = series.find((s) => s.fill);
  if (fillSeries) {
    parts.push(
      `  <defs>`,
      `    <linearGradient id="${escapeXml(idPrefix)}-grad" x1="0" y1="0" x2="0" y2="1">`,
      `      <stop offset="0%" stop-color="${fillSeries.color}" stop-opacity="0.28"/>`,
      `      <stop offset="100%" stop-color="${fillSeries.color}" stop-opacity="0.02"/>`,
      `    </linearGradient>`,
      `  </defs>`
    );
  }

  // Title
  parts.push(
    `  <text x="${pad.left}" y="28" fill="var(--md-default-fg-color,#e2e8f0)" font-size="16" font-weight="600">${escapeXml(title)}</text>`
  );

  // Legend (top-right)
  let legendX = width - pad.right;
  for (let sIdx = series.length - 1; sIdx >= 0; sIdx -= 1) {
    const s = series[sIdx];
    const textW = s.name.length * 7.2 + 22;
    legendX -= textW;
    parts.push(
      `  <circle cx="${legendX + 6}" cy="23" r="4.5" fill="${s.color}"/>`,
      `  <text x="${legendX + 16}" y="27" fill="var(--md-default-fg-color--light,#94a3b8)" font-size="12" font-weight="500">${escapeXml(s.name)}</text>`
    );
    legendX -= 14;
  }

  // Horizontal gridlines & Y ticks
  for (let val = 0; val <= yMax + 0.0001; val += yStep) {
    const y = yFor(val);
    const isBase = val === 0;
    parts.push(
      `  <line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${width - pad.right}" y2="${y.toFixed(1)}" stroke="var(--md-default-fg-color--lightest,rgba(148,163,184,0.22))" stroke-width="${isBase ? "1.2" : "1"}"${isBase ? "" : ' stroke-dasharray="4 4"'}/>`,
      `  <text x="${pad.left - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="var(--md-default-fg-color--light,#94a3b8)" font-size="11.5">${escapeXml(formatTick(val))}</text>`
    );
  }

  // Y-axis line & label
  parts.push(
    `  <line x1="${pad.left}" y1="${pad.top}" x2="${pad.left}" y2="${pad.top + plotH}" stroke="var(--md-default-fg-color--lightest,rgba(148,163,184,0.35))" stroke-width="1.2"/>`,
    `  <text x="18" y="${pad.top + plotH / 2}" transform="rotate(-90 18 ${pad.top + plotH / 2})" text-anchor="middle" fill="var(--md-default-fg-color--light,#94a3b8)" font-size="12" font-weight="500">${escapeXml(yLabel)}</text>`
  );

  // X-axis rotated labels (zero overlap)
  for (let i = 0; i < labels.length; i += 1) {
    const x = xFor(i);
    const y = pad.top + plotH + 14;
    parts.push(
      `  <line x1="${x.toFixed(1)}" y1="${pad.top + plotH}" x2="${x.toFixed(1)}" y2="${pad.top + plotH + 5}" stroke="var(--md-default-fg-color--lightest,rgba(148,163,184,0.35))" stroke-width="1"/>`,
      `  <text x="${x.toFixed(1)}" y="${y}" transform="rotate(-45 ${x.toFixed(1)} ${y})" text-anchor="end" fill="var(--md-default-fg-color--light,#94a3b8)" font-size="10.5">${escapeXml(labels[i])}</text>`
    );
  }

  // X-axis title
  parts.push(
    `  <text x="${pad.left + plotW / 2}" y="${height - 10}" text-anchor="middle" fill="var(--md-default-fg-color--light,#94a3b8)" font-size="12" font-weight="500">Version</text>`
  );

  // Series area fills, polylines, and hoverable data points
  for (const s of series) {
    const pts = s.values
      .map((v, i) => (typeof v === "number" && Number.isFinite(v) ? { i, v, x: xFor(i), y: yFor(v) } : null))
      .filter(Boolean);
    if (pts.length === 0) continue;

    if (s.fill && pts.length >= 2) {
      const baseY = pad.top + plotH;
      const areaD =
        `M ${pts[0].x.toFixed(1)} ${baseY.toFixed(1)} ` +
        pts.map((p) => `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ") +
        ` L ${pts[pts.length - 1].x.toFixed(1)} ${baseY.toFixed(1)} Z`;
      parts.push(`  <path d="${areaD}" fill="url(#${escapeXml(idPrefix)}-grad)"/>`);
    }

    if (pts.length >= 2) {
      const lineD = pts
        .map((p, idx) => `${idx === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
        .join(" ");
      parts.push(
        `  <path d="${lineD}" fill="none" stroke="${s.color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`
      );
    }

    for (const p of pts) {
      const tip = `${labels[p.i]} · ${s.name}: ${s.formatValue(p.v)}`;
      parts.push(
        `  <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4" fill="${s.color}" stroke="var(--fc-bg-surface,#0f172a)" stroke-width="1.5"><title>${escapeXml(tip)}</title></circle>`
      );
    }
  }

  parts.push(`</svg>`, `</div>`);
  return parts.join("\n");
}

/**
 * Renders the single interactive chart container and embedded JSON data consumed by
 * `docs/assets/javascripts/build-metrics-chart.js` (Bundle Size / Startup Time / RAM toggle).
 *
 * @param {{ schemaVersion: number, entries: Record<string, any> }} data
 * @returns {string}
 */
export function renderSizeChart(data) {
  const safeJson = JSON.stringify(data).replace(/</g, "\\u003c");
  return [
    CHART_START_MARKER,
    "",
    `<div id="fcr-metrics-chart-app"></div>`,
    `<script type="application/json" id="fcr-metrics-data">${safeJson}</script>`,
    "",
    CHART_END_MARKER,
  ].join("\n");
}

/**
 * Renders a theme-aware inline SVG trend chart of runtime startup timings (ms) oldest -> newest.
 *
 * @param {{ schemaVersion: number, entries: Record<string, any> }} data
 * @returns {string}
 */
export function renderRuntimeChart(data) {
  const versionsAsc = Object.keys(data.entries)
    .filter(
      (v) =>
        typeof data.entries[v]?.runtime?.prod?.pluginLoadMs === "number" ||
        typeof data.entries[v]?.runtime?.prod?.calendarUiMs === "number"
    )
    .sort((a, b) => compareVersionsDesc(b, a));

  if (versionsAsc.length < 2) {
    return [
      RUNTIME_CHART_START_MARKER,
      "",
      "_Not enough recorded runtime benchmarks to render a chart yet._",
      "",
      RUNTIME_CHART_END_MARKER,
    ].join("\n");
  }

  const loadVals = versionsAsc.map((v) =>
    typeof data.entries[v]?.runtime?.prod?.pluginLoadMs === "number"
      ? data.entries[v].runtime.prod.pluginLoadMs
      : null
  );
  const uiVals = versionsAsc.map((v) =>
    typeof data.entries[v]?.runtime?.prod?.calendarUiMs === "number"
      ? data.entries[v].runtime.prod.calendarUiMs
      : null
  );
  const maxRaw = Math.max(...loadVals.filter((v) => v !== null), ...uiVals.filter((v) => v !== null));
  const yStep = maxRaw > 4000 ? 1000 : maxRaw > 1500 ? 500 : 250;
  const yMax = Math.ceil(maxRaw / yStep) * yStep;

  const svgHtml = buildSvgLineChart({
    title: "Runtime Startup & Calendar UI Paint (Prod, ms)",
    yLabel: "Time (ms)",
    labels: versionsAsc,
    yMax,
    yStep,
    formatTick: (v) => (v >= 1000 ? `${(v / 1000).toFixed(v % 1000 === 0 ? 0 : 1)}s` : `${v}`),
    series: [
      {
        name: "Prod Load",
        color: "#8b5cf6",
        fill: true,
        values: loadVals,
        formatValue: (v) => `${v.toFixed(1)} ms`,
      },
      {
        name: "Prod Calendar UI",
        color: "#10b981",
        fill: false,
        values: uiVals,
        formatValue: (v) => `${v.toFixed(1)} ms`,
      },
    ],
    idPrefix: "fcr-rt",
  });

  return [RUNTIME_CHART_START_MARKER, "", svgHtml, "", RUNTIME_CHART_END_MARKER].join("\n");
}

/**
 * Replaces the marker-delimited table and chart sections inside the build-metrics Markdown file.
 *
 * @param {string} docPath
 * @param {{ schemaVersion: number, entries: Record<string, any> }} data
 */
export function updateMetricsDoc(docPath, data) {
  const tableBlock = renderMetricsTable(data);
  if (!fs.existsSync(docPath)) {
    throw new Error(`Metrics documentation file not found: ${docPath}`);
  }
  let updated = fs.readFileSync(docPath, "utf8");
  const startIdx = updated.indexOf(TABLE_START_MARKER);
  const endIdx = updated.indexOf(TABLE_END_MARKER);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    throw new Error(
      `Could not find ${TABLE_START_MARKER} ... ${TABLE_END_MARKER} markers in ${docPath}`
    );
  }
  updated =
    updated.slice(0, startIdx) +
    tableBlock +
    updated.slice(endIdx + TABLE_END_MARKER.length);

  const chartStartIdx = updated.indexOf(CHART_START_MARKER);
  const chartEndIdx = updated.indexOf(CHART_END_MARKER);
  if (chartStartIdx !== -1 && chartEndIdx !== -1 && chartEndIdx >= chartStartIdx) {
    const chartBlock = renderSizeChart(data);
    updated =
      updated.slice(0, chartStartIdx) +
      chartBlock +
      updated.slice(chartEndIdx + CHART_END_MARKER.length);
  }

  const rtChartStartIdx = updated.indexOf(RUNTIME_CHART_START_MARKER);
  const rtChartEndIdx = updated.indexOf(RUNTIME_CHART_END_MARKER);
  if (rtChartStartIdx !== -1 && rtChartEndIdx !== -1 && rtChartEndIdx >= rtChartStartIdx) {
    const rtChartBlock = renderRuntimeChart(data);
    updated =
      updated.slice(0, rtChartStartIdx) +
      rtChartBlock +
      updated.slice(rtChartEndIdx + RUNTIME_CHART_END_MARKER.length);
  }

  const rtStartIdx = updated.indexOf(RUNTIME_START_MARKER);
  const rtEndIdx = updated.indexOf(RUNTIME_END_MARKER);
  if (rtStartIdx !== -1 && rtEndIdx !== -1 && rtEndIdx >= rtStartIdx) {
    const runtimeBlock = renderRuntimeTable(data);
    updated =
      updated.slice(0, rtStartIdx) +
      runtimeBlock +
      updated.slice(rtEndIdx + RUNTIME_END_MARKER.length);
  }

  fs.writeFileSync(docPath, updated, "utf8");
}

/**
 * Measures final uncompressed `main.js` and `styles.css` for the specified production build variant,
 * updates `benchmarks.json` (overwriting only that variant for the current `manifest-beta.json` version),
 * and regenerates the table in `docs/architecture/system/build-metrics.md`.
 *
 * @param {{ variant: "prod" | "lean", rootDir?: string, dataPath?: string, docPath?: string }} options
 */
export function recordBuildMetrics({
  variant,
  rootDir = process.cwd(),
  dataPath = path.join(rootDir, DEFAULT_DATA_REL_PATH),
  docPath = path.join(rootDir, DEFAULT_DOC_REL_PATH),
}) {
  if (variant !== "prod" && variant !== "lean") {
    throw new Error(`Invalid build variant "${variant}". Expected "prod" or "lean".`);
  }

  const manifestPath = path.join(rootDir, "manifest-beta.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`manifest-beta.json not found at ${manifestPath}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const version = String(manifest?.version || "").trim();
  if (!version) {
    throw new Error("manifest-beta.json is missing a valid version field.");
  }

  const mainJsPath = path.join(rootDir, "main.js");
  const stylesCssPath = path.join(rootDir, "styles.css");
  if (!fs.existsSync(mainJsPath)) {
    throw new Error(`Build artifact not found: ${mainJsPath}`);
  }

  const mainJsBytes = fs.statSync(mainJsPath).size;
  const stylesCssBytes = fs.existsSync(stylesCssPath) ? fs.statSync(stylesCssPath).size : 0;
  const totalBytes = mainJsBytes + stylesCssBytes;

  const data = loadBenchmarks(dataPath);
  const existing = data.entries[version] ?? {};
  const existingBuilds = existing.builds && typeof existing.builds === "object" ? existing.builds : {};

  data.entries[version] = {
    date: new Date().toISOString().slice(0, 10),
    commit: getShortCommitSha(rootDir) ?? existing.commit ?? null,
    builds: {
      ...existingBuilds,
      [variant]: {
        mainJsBytes,
        stylesCssBytes,
        totalBytes,
      },
    },
    runtime: existing.runtime ?? null,
  };

  // Sort keys descending so the JSON stays clean and diff-friendly.
  const sortedEntries = {};
  for (const key of Object.keys(data.entries).sort(compareVersionsDesc)) {
    sortedEntries[key] = data.entries[key];
  }
  data.entries = sortedEntries;

  fs.mkdirSync(path.dirname(dataPath), { recursive: true });
  fs.writeFileSync(dataPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  updateMetricsDoc(docPath, data);

  console.log(
    ` | Updated build metrics for v${version} (${variant}): main.js=${formatBytes(mainJsBytes)}, styles.css=${formatBytes(stylesCssBytes)}, total=${formatBytes(totalBytes)}`
  );
  return { version, variant, mainJsBytes, stylesCssBytes, totalBytes };
}

function parseCliArgs(argv) {
  let variant = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--variant" && argv[i + 1]) {
      variant = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--variant=")) {
      variant = arg.slice("--variant=".length);
    }
  }
  return { variant };
}

const isMainModule = (() => {
  if (!process.argv[1]) return false;
  try {
    return (
      fs.realpathSync(path.resolve(process.argv[1])) ===
      fs.realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
})();

if (isMainModule) {
  const { variant } = parseCliArgs(process.argv.slice(2));
  if (variant !== "prod" && variant !== "lean") {
    console.error("Usage: node tools/record-build-metrics.mjs --variant <prod|lean>");
    process.exit(1);
  }
  recordBuildMetrics({ variant });
}
