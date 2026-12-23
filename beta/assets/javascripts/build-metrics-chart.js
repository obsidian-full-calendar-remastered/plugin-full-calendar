(function () {
  const ROOT_ID = "fcr-metrics-chart-app";
  const DATA_ID = "fcr-metrics-data";

  const MODES = {
    size: {
      label: "Bundle Size",
      title: "Bundle Size Over Versions (main.js, MB)",
      yLabel: "Size (MB)",
      allowNegative: false,
      formatTick: (v) => `${v % 1 === 0 ? v : v.toFixed(1)} MB`,
      formatVal: (v) => `${v.toFixed(2)} MB`,
      series: [
        { name: "Prod main.js", color: "#8b5cf6", fill: true, get: (e) => num(e?.builds?.prod?.mainJsBytes, (b) => b / (1024 * 1024)) },
        { name: "Lean main.js", color: "#10b981", fill: false, get: (e) => num(e?.builds?.lean?.mainJsBytes, (b) => b / (1024 * 1024)) },
      ],
    },
    time: {
      label: "Startup Time",
      title: "Plugin Load & Calendar UI Paint (ms)",
      yLabel: "Time (ms)",
      allowNegative: false,
      formatTick: (v) => (v >= 1000 ? `${(v / 1000).toFixed(v % 1000 === 0 ? 0 : 1)}s` : `${v}`),
      formatVal: (v) => `${v.toFixed(1)} ms`,
      series: [
        { name: "Prod Load", color: "#8b5cf6", fill: true, get: (e) => num(e?.runtime?.prod?.pluginLoadMs) },
        { name: "Prod UI", color: "#10b981", fill: false, get: (e) => num(e?.runtime?.prod?.calendarUiMs) },
        { name: "Lean Load", color: "#f59e0b", fill: false, get: (e) => num(e?.runtime?.lean?.pluginLoadMs) },
        { name: "Lean UI", color: "#38bdf8", fill: false, get: (e) => num(e?.runtime?.lean?.calendarUiMs) },
      ],
    },
    ram: {
      label: "RAM / Heap",
      title: "JS Heap Delta During Load & UI Paint (MB)",
      yLabel: "Heap Delta (MB)",
      allowNegative: true,
      formatTick: (v) => `${v > 0 ? "+" : ""}${v % 1 === 0 ? v : v.toFixed(1)} MB`,
      formatVal: (v) => `${v >= 0 ? "+" : ""}${v.toFixed(2)} MB`,
      series: [
        { name: "Prod Load Heap", color: "#8b5cf6", fill: true, get: (e) => num(e?.runtime?.prod?.pluginLoadHeapDeltaKb, (k) => k / 1024) },
        { name: "Prod UI Heap", color: "#10b981", fill: false, get: (e) => num(e?.runtime?.prod?.calendarUiHeapDeltaKb, (k) => k / 1024) },
        { name: "Lean Load Heap", color: "#f59e0b", fill: false, get: (e) => num(e?.runtime?.lean?.pluginLoadHeapDeltaKb, (k) => k / 1024) },
        { name: "Lean UI Heap", color: "#38bdf8", fill: false, get: (e) => num(e?.runtime?.lean?.calendarUiHeapDeltaKb, (k) => k / 1024) },
      ],
    },
  };

  function num(val, mapFn) {
    if (typeof val !== "number" || !Number.isFinite(val)) return null;
    return mapFn ? mapFn(val) : val;
  }

  function compareVersionsAsc(a, b) {
    const pa = String(a).split(".").map((n) => parseInt(n, 10) || 0);
    const pb = String(b).split(".").map((n) => parseInt(n, 10) || 0);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i += 1) {
      const d = (pa[i] ?? 0) - (pb[i] ?? 0);
      if (d !== 0) return d;
    }
    return String(a).localeCompare(String(b));
  }

  function escapeHtml(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function niceStep(range, targetSteps) {
    const rough = range / Math.max(1, targetSteps);
    const pow10 = Math.pow(10, Math.floor(Math.log10(rough || 1)));
    const mult = rough / pow10;
    if (mult <= 1) return pow10;
    if (mult <= 2) return 2 * pow10;
    if (mult <= 5) return 5 * pow10;
    return 10 * pow10;
  }

  const RANGES = [
    { key: "10", label: "Last 10", limit: 10 },
    { key: "20", label: "Last 20", limit: 20 },
    { key: "all", label: "All", limit: null },
  ];

  function renderChart(root, data, modeKey, rangeKey = "20") {
    const cfg = MODES[modeKey];
    const rangeCfg = RANGES.find((r) => r.key === rangeKey) || RANGES[1];
    const allVersions = Object.keys(data.entries || {}).sort(compareVersionsAsc);
    const availableVersions = allVersions.filter((v) =>
      cfg.series.some((s) => s.get(data.entries[v]) !== null)
    );
    const versions =
      rangeCfg.limit && availableVersions.length > rangeCfg.limit
        ? availableVersions.slice(-rangeCfg.limit)
        : availableVersions;

    const activeSeries = cfg.series
      .map((s) => ({ ...s, values: versions.map((v) => s.get(data.entries[v])) }))
      .filter((s) => s.values.some((v) => v !== null));

    const buttonsHtml = Object.entries(MODES)
      .map(([k, m]) => {
        const active = k === modeKey;
        const style = active
          ? "background:var(--fc-accent,#7c3aed);color:#fff;border-color:var(--fc-accent,#7c3aed);"
          : "background:transparent;color:var(--md-default-fg-color--light,#94a3b8);border-color:var(--fc-border-subtle,rgba(148,163,184,0.28));";
        return `<button type="button" data-fcr-mode="${k}" style="cursor:pointer;border:1px solid;border-radius:999px;padding:0.28rem 0.8rem;font-size:0.78rem;font-weight:600;transition:all 0.15s ease;${style}">${escapeHtml(m.label)}</button>`;
      })
      .join("");

    const rangeButtonsHtml = RANGES.map((r) => {
      const active = r.key === rangeCfg.key;
      const style = active
        ? "background:var(--md-default-fg-color,#e2e8f0);color:var(--fc-bg-surface,#0f172a);border-color:var(--md-default-fg-color,#e2e8f0);"
        : "background:transparent;color:var(--md-default-fg-color--light,#94a3b8);border-color:var(--fc-border-subtle,rgba(148,163,184,0.25));";
      return `<button type="button" data-fcr-range="${r.key}" style="cursor:pointer;border:1px solid;border-radius:6px;padding:0.18rem 0.55rem;font-size:0.72rem;font-weight:600;transition:all 0.15s ease;${style}">${escapeHtml(r.label)}</button>`;
    }).join("");

    if (versions.length < 2 || activeSeries.length === 0) {
      root.innerHTML = `<div style="margin:1.25rem 0;border-radius:12px;border:1px solid var(--fc-border-subtle,rgba(128,128,140,0.22));background:var(--fc-bg-surface,transparent);padding:1rem;">
        <div style="display:flex;flex-wrap:wrap;gap:0.5rem;align-items:center;justify-content:space-between;margin-bottom:0.75rem;">
          <strong style="font-size:0.95rem;color:var(--md-default-fg-color,#e2e8f0);">${escapeHtml(cfg.title)}</strong>
          <div style="display:flex;gap:0.4rem;flex-wrap:wrap;">${buttonsHtml}</div>
        </div>
        <p style="margin:0;color:var(--md-default-fg-color--light,#94a3b8);font-size:0.85rem;">Not enough data recorded for this metric yet.</p>
      </div>`;
      bindButtons(root, data, modeKey, rangeCfg.key);
      return;
    }

    const allVals = activeSeries.flatMap((s) => s.values.filter((v) => v !== null));
    const rawMin = cfg.allowNegative ? Math.min(0, ...allVals) : 0;
    const rawMax = Math.max(0, ...allVals);
    const step = niceStep(rawMax - rawMin || 1, 6);
    const yMin = cfg.allowNegative ? Math.floor(rawMin / step) * step : 0;
    const yMax = Math.max(yMin + step, Math.ceil(rawMax / step) * step);

    const width = 920;
    const height = 400;
    const pad = { top: 30, right: 28, bottom: 92, left: 78 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    const xFor = (i) => (versions.length <= 1 ? pad.left + plotW / 2 : pad.left + (i / (versions.length - 1)) * plotW);
    const yFor = (v) => pad.top + plotH - ((v - yMin) / (yMax - yMin)) * plotH;
    const zeroY = yFor(0);

    const svgParts = [
      `<svg viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="${escapeHtml(cfg.title)}" style="display:block;min-width:620px;font-family:var(--md-text-font-family,system-ui,-apple-system,sans-serif);">`,
    ];

    const fillSeries = activeSeries.find((s) => s.fill);
    if (fillSeries) {
      svgParts.push(
        `<defs><linearGradient id="fcr-chart-grad-${modeKey}" x1="0" y1="0" x2="0" y2="1">`,
        `<stop offset="0%" stop-color="${fillSeries.color}" stop-opacity="0.26"/>`,
        `<stop offset="100%" stop-color="${fillSeries.color}" stop-opacity="0.02"/>`,
        `</linearGradient></defs>`
      );
    }

    for (let val = yMin; val <= yMax + step * 0.001; val += step) {
      const y = yFor(val);
      const isZero = Math.abs(val) < step * 0.001;
      svgParts.push(
        `<line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${width - pad.right}" y2="${y.toFixed(1)}" stroke="var(--md-default-fg-color--lightest,rgba(148,163,184,0.25))" stroke-width="${isZero ? "1.4" : "1"}"${isZero ? "" : ' stroke-dasharray="4 4"'}/>`,
        `<text x="${pad.left - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="var(--md-default-fg-color--light,#94a3b8)" font-size="11.5">${escapeHtml(cfg.formatTick(Number(val.toFixed(4))))}</text>`
      );
    }

    svgParts.push(
      `<line x1="${pad.left}" y1="${pad.top}" x2="${pad.left}" y2="${pad.top + plotH}" stroke="var(--md-default-fg-color--lightest,rgba(148,163,184,0.35))" stroke-width="1.2"/>`,
      `<text x="18" y="${pad.top + plotH / 2}" transform="rotate(-90 18 ${pad.top + plotH / 2})" text-anchor="middle" fill="var(--md-default-fg-color--light,#94a3b8)" font-size="12" font-weight="500">${escapeHtml(cfg.yLabel)}</text>`
    );

    // Auto-thin X-axis labels when showing many versions so ticks stay readable
    const maxLabels = 24;
    const labelStep = Math.max(1, Math.ceil(versions.length / maxLabels));
    for (let i = 0; i < versions.length; i += 1) {
      const showLabel = i === 0 || i === versions.length - 1 || i % labelStep === 0;
      if (!showLabel) continue;
      const x = xFor(i);
      const y = pad.top + plotH + 14;
      svgParts.push(
        `<line x1="${x.toFixed(1)}" y1="${pad.top + plotH}" x2="${x.toFixed(1)}" y2="${pad.top + plotH + 5}" stroke="var(--md-default-fg-color--lightest,rgba(148,163,184,0.35))" stroke-width="1"/>`,
        `<text x="${x.toFixed(1)}" y="${y}" transform="rotate(-45 ${x.toFixed(1)} ${y})" text-anchor="end" fill="var(--md-default-fg-color--light,#94a3b8)" font-size="10.5">${escapeHtml(versions[i])}</text>`
      );
    }

    svgParts.push(
      `<text x="${pad.left + plotW / 2}" y="${height - 8}" text-anchor="middle" fill="var(--md-default-fg-color--light,#94a3b8)" font-size="12" font-weight="500">Version</text>`
    );

    for (const s of activeSeries) {
      const pts = s.values
        .map((v, i) => (v !== null ? { i, v, x: xFor(i), y: yFor(v) } : null))
        .filter(Boolean);

      if (s.fill && pts.length >= 2) {
        const areaD =
          `M ${pts[0].x.toFixed(1)} ${zeroY.toFixed(1)} ` +
          pts.map((p) => `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ") +
          ` L ${pts[pts.length - 1].x.toFixed(1)} ${zeroY.toFixed(1)} Z`;
        svgParts.push(`<path d="${areaD}" fill="url(#fcr-chart-grad-${modeKey})"/>`);
      }

      if (pts.length >= 2) {
        const lineD = pts.map((p, idx) => `${idx === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
        svgParts.push(`<path d="${lineD}" fill="none" stroke="${s.color}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>`);
      }

      for (const p of pts) {
        svgParts.push(
          `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4" fill="${s.color}" stroke="var(--fc-bg-surface,#0f172a)" stroke-width="1.5"/>`
        );
      }
    }

    // Hover guide line & invisible hit columns for smooth interactive tooltips
    svgParts.push(
      `<line id="fcr-hover-line" x1="0" y1="${pad.top}" x2="0" y2="${pad.top + plotH}" stroke="var(--fc-accent,#7c3aed)" stroke-width="1" stroke-dasharray="3 3" opacity="0"/>`
    );
    const colW = versions.length > 1 ? plotW / (versions.length - 1) : plotW;
    for (let i = 0; i < versions.length; i += 1) {
      const cx = xFor(i);
      const rx = Math.max(pad.left, cx - colW / 2);
      const rw = Math.min(width - pad.right, cx + colW / 2) - rx;
      svgParts.push(
        `<rect data-fcr-idx="${i}" x="${rx.toFixed(1)}" y="${pad.top}" width="${Math.max(4, rw).toFixed(1)}" height="${plotH}" fill="transparent" style="cursor:crosshair;"/>`
      );
    }

    svgParts.push(`</svg>`);

    const legendHtml = activeSeries
      .map(
        (s) =>
          `<span style="display:inline-flex;align-items:center;gap:0.35rem;font-size:0.78rem;color:var(--md-default-fg-color--light,#94a3b8);"><span style="width:9px;height:9px;border-radius:50%;background:${s.color};display:inline-block;"></span>${escapeHtml(s.name)}</span>`
      )
      .join("");

    root.innerHTML = `<div style="position:relative;margin:1.25rem 0;border-radius:12px;border:1px solid var(--fc-border-subtle,rgba(128,128,140,0.22));background:var(--fc-bg-surface,transparent);padding:1rem 1rem 0.6rem;">
      <div style="margin-bottom:0.55rem;">
        <strong style="font-size:0.98rem;color:var(--md-default-fg-color,#e2e8f0);">${escapeHtml(cfg.title)}</strong>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:0.6rem;align-items:center;justify-content:space-between;margin-bottom:0.55rem;">
        <div style="display:flex;gap:0.4rem;flex-wrap:wrap;">${buttonsHtml}</div>
        <div style="display:flex;gap:0.3rem;align-items:center;flex-wrap:nowrap;">
          <span style="font-size:0.7rem;color:var(--md-default-fg-color--lighter,#64748b);margin-right:0.15rem;">Range:</span>
          ${rangeButtonsHtml}
          <span style="font-size:0.7rem;color:var(--md-default-fg-color--lighter,#64748b);margin-left:0.3rem;">(${versions.length}/${availableVersions.length})</span>
        </div>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:0.9rem;min-height:1.25rem;margin-bottom:0.35rem;">${legendHtml}</div>
      <div style="overflow-x:auto;">${svgParts.join("")}</div>
      <div id="fcr-chart-tooltip" style="position:fixed;pointer-events:none;z-index:9999;display:none;padding:0.55rem 0.75rem;border-radius:8px;border:1px solid var(--fc-border-subtle,rgba(148,163,184,0.3));background:var(--fc-bg-surface-elevated,rgba(15,23,42,0.96));color:var(--md-default-fg-color,#f1f5f9);font-size:0.78rem;line-height:1.45;box-shadow:0 8px 24px rgba(0,0,0,0.28);"></div>
    </div>`;

    bindButtons(root, data, modeKey, rangeCfg.key);

    const tooltip = root.querySelector("#fcr-chart-tooltip");
    const hoverLine = root.querySelector("#fcr-hover-line");
    const rects = root.querySelectorAll("rect[data-fcr-idx]");
    rects.forEach((rect) => {
      rect.addEventListener("mouseenter", () => {
        const i = Number(rect.getAttribute("data-fcr-idx"));
        const v = versions[i];
        if (hoverLine) {
          hoverLine.setAttribute("x1", xFor(i).toFixed(1));
          hoverLine.setAttribute("x2", xFor(i).toFixed(1));
          hoverLine.setAttribute("opacity", "0.75");
        }
        const rows = activeSeries
          .map((s) => {
            const val = s.values[i];
            if (val === null) return "";
            return `<div style="display:flex;align-items:center;justify-content:space-between;gap:1rem;">
              <span style="display:inline-flex;align-items:center;gap:0.35rem;"><span style="width:7px;height:7px;border-radius:50%;background:${s.color};display:inline-block;"></span>${escapeHtml(s.name)}</span>
              <strong>${escapeHtml(cfg.formatVal(val))}</strong>
            </div>`;
          })
          .filter(Boolean)
          .join("");
        tooltip.innerHTML = `<div style="font-weight:700;margin-bottom:0.25rem;border-bottom:1px solid var(--fc-border-subtle,rgba(148,163,184,0.2));padding-bottom:0.2rem;">v${escapeHtml(v)}</div>${rows}`;
        tooltip.style.display = "block";
      });
      rect.addEventListener("mousemove", (ev) => {
        const offsetX = 14;
        const offsetY = 14;
        const maxX = window.innerWidth - tooltip.offsetWidth - 16;
        const left = Math.min(ev.clientX + offsetX, Math.max(8, maxX));
        const top = Math.max(8, ev.clientY + offsetY);
        tooltip.style.left = `${left}px`;
        tooltip.style.top = `${top}px`;
      });
      rect.addEventListener("mouseleave", () => {
        tooltip.style.display = "none";
        if (hoverLine) hoverLine.setAttribute("opacity", "0");
      });
    });
  }

  function bindButtons(root, data, currentMode, currentRange) {
    root.querySelectorAll("button[data-fcr-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextMode = btn.getAttribute("data-fcr-mode");
        if (MODES[nextMode]) renderChart(root, data, nextMode, currentRange);
      });
    });
    root.querySelectorAll("button[data-fcr-range]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextRange = btn.getAttribute("data-fcr-range");
        renderChart(root, data, currentMode, nextRange);
      });
    });
  }

  const TABLE_PREVIEW_ROWS = 10;

  function initCollapsibleTables(root) {
    const scope = root.closest(".md-typeset") || root.closest("article") || document;
    scope.querySelectorAll("table").forEach((table) => {
      if (table.dataset.fcrCollapsible === "true") return;
      const tbody = table.querySelector("tbody");
      if (!tbody) return;
      const rows = Array.from(tbody.querySelectorAll("tr"));
      if (rows.length <= TABLE_PREVIEW_ROWS) return;

      table.dataset.fcrCollapsible = "true";
      const hiddenCount = rows.length - TABLE_PREVIEW_ROWS;
      let expanded = false;

      const wrapper = table.closest(".md-typeset__scrollwrap") || table;
      const bar = document.createElement("div");
      bar.style.cssText =
        "display:flex;align-items:center;justify-content:space-between;gap:0.75rem;flex-wrap:wrap;margin:-0.5rem 0 1.25rem;padding:0.4rem 0.25rem;";

      const status = document.createElement("span");
      status.style.cssText =
        "font-size:0.76rem;color:var(--md-default-fg-color--light,#94a3b8);";

      const btn = document.createElement("button");
      btn.type = "button";
      btn.style.cssText =
        "cursor:pointer;border:1px solid var(--fc-border-subtle,rgba(148,163,184,0.28));border-radius:999px;background:var(--fc-bg-surface,transparent);color:var(--md-default-fg-color,#e2e8f0);padding:0.24rem 0.85rem;font-size:0.76rem;font-weight:600;transition:all 0.15s ease;";

      function applyState() {
        rows.forEach((row, idx) => {
          row.style.display = expanded || idx < TABLE_PREVIEW_ROWS ? "" : "none";
        });
        status.textContent = expanded
          ? `Showing all ${rows.length} rows`
          : `Showing ${TABLE_PREVIEW_ROWS} of ${rows.length} rows`;
        btn.textContent = expanded ? "Show less" : `Show ${hiddenCount} more`;
      }

      btn.addEventListener("mouseenter", () => {
        btn.style.borderColor = "var(--fc-accent,#8b5cf6)";
        btn.style.color = "var(--fc-accent,#8b5cf6)";
      });
      btn.addEventListener("mouseleave", () => {
        btn.style.borderColor = "var(--fc-border-subtle,rgba(148,163,184,0.28))";
        btn.style.color = "var(--md-default-fg-color,#e2e8f0)";
      });
      btn.addEventListener("click", () => {
        expanded = !expanded;
        applyState();
      });

      applyState();
      bar.appendChild(status);
      bar.appendChild(btn);
      wrapper.insertAdjacentElement("afterend", bar);
    });
  }

  function init() {
    const root = document.getElementById(ROOT_ID);
    const dataEl = document.getElementById(DATA_ID);
    if (!root || !dataEl) return;
    try {
      const data = JSON.parse(dataEl.textContent || "{}");
      renderChart(root, data, "size");
    } catch (err) {
      root.innerHTML = `<p style="color:#ef4444;font-size:0.85rem;">Failed to render metrics chart: ${escapeHtml(String(err))}</p>`;
    }
    initCollapsibleTables(root);
  }

  if (typeof document$ !== "undefined" && document$.subscribe) {
    document$.subscribe(init);
  } else if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
