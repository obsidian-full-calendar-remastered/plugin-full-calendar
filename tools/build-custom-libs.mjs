/**
 * @file tools/build-custom-libs.mjs
 * @description Builds aggressively pruned custom vendor bundles (`vendor/date-holidays-custom.min.js`
 * and `vendor/plotly-custom.min.js`) directly from installed `node_modules` packages.
 */

import { createRequire } from 'node:module';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';

const rootDir = process.cwd();
const require = createRequire(path.join(rootDir, 'package.json'));
const esbuild = require('esbuild');
const ts = require('typescript');

const vendorDir = path.join(rootDir, 'vendor');
if (!fs.existsSync(vendorDir)) {
  fs.mkdirSync(vendorDir, { recursive: true });
}

// Shared compact synchronous RFC 1951 raw-deflate decoder (~1.1 KB minified, zero dependencies, CSP-safe)
const INFLATE_RAW_SOURCE = `
function inflateRaw(buf) {
  const FIXED_LIT = new Uint8Array(288);
  for (let i = 0; i < 144; i++) FIXED_LIT[i] = 8;
  for (let i = 144; i < 256; i++) FIXED_LIT[i] = 9;
  for (let i = 256; i < 280; i++) FIXED_LIT[i] = 7;
  for (let i = 280; i < 288; i++) FIXED_LIT[i] = 8;
  const FIXED_DIST = new Uint8Array(32).fill(5);
  const CLEN_ORDER = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];
  const LEN_BASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
  const LEN_EXTRA = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
  const DIST_BASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
  const DIST_EXTRA = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
  let pos = 0, bitBuf = 0, bitCnt = 0;
  function bits(n) {
    while (bitCnt < n) { bitBuf |= buf[pos++] << bitCnt; bitCnt += 8; }
    const v = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n; bitCnt -= n;
    return v;
  }
  function buildTree(lengths) {
    const counts = new Uint16Array(16), nextCode = new Uint16Array(16);
    let maxBits = 0;
    for (let i = 0; i < lengths.length; i++) if (lengths[i]) { counts[lengths[i]]++; if (lengths[i] > maxBits) maxBits = lengths[i]; }
    let code = 0;
    for (let b = 1; b <= 15; b++) { code = (code + counts[b - 1]) << 1; nextCode[b] = code; }
    const table = new Int32Array(1 << (maxBits || 1)).fill(-1);
    for (let sym = 0; sym < lengths.length; sym++) {
      const len = lengths[sym];
      if (!len) continue;
      let c = nextCode[len]++, rev = 0;
      for (let i = 0; i < len; i++) { rev = (rev << 1) | (c & 1); c >>>= 1; }
      const fill = 1 << len, val = (len << 16) | sym;
      for (let idx = rev; idx < table.length; idx += fill) table[idx] = val;
    }
    return { table, mask: (1 << (maxBits || 1)) - 1, maxBits: maxBits || 1 };
  }
  function decode(tree) {
    while (bitCnt < tree.maxBits && pos < buf.length) { bitBuf |= buf[pos++] << bitCnt; bitCnt += 8; }
    const entry = tree.table[bitBuf & tree.mask];
    const len = entry >>> 16;
    bitBuf >>>= len; bitCnt -= len;
    return entry & 0xffff;
  }
  const fixedLitTree = buildTree(FIXED_LIT), fixedDistTree = buildTree(FIXED_DIST);
  let out = new Uint8Array(buf.length * 4), outPos = 0;
  function ensure(n) {
    if (outPos + n > out.length) {
      const next = new Uint8Array(Math.max(out.length * 2, outPos + n));
      next.set(out); out = next;
    }
  }
  let bfinal = 0;
  while (!bfinal) {
    bfinal = bits(1);
    const btype = bits(2);
    if (btype === 0) {
      bitBuf = 0; bitCnt = 0;
      const len = buf[pos++] | (buf[pos++] << 8); pos += 2;
      ensure(len); out.set(buf.subarray(pos, pos + len), outPos); pos += len; outPos += len;
    } else {
      let litTree = fixedLitTree, distTree = fixedDistTree;
      if (btype === 2) {
        const hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
        const clen = new Uint8Array(19);
        for (let i = 0; i < hclen; i++) clen[CLEN_ORDER[i]] = bits(3);
        const cTree = buildTree(clen);
        const lens = new Uint8Array(hlit + hdist);
        for (let i = 0; i < lens.length;) {
          const s = decode(cTree);
          if (s < 16) lens[i++] = s;
          else if (s === 16) { const prev = lens[i - 1]; for (let r = bits(2) + 3; r-- > 0;) lens[i++] = prev; }
          else if (s === 17) { for (let r = bits(3) + 3; r-- > 0;) lens[i++] = 0; }
          else { for (let r = bits(7) + 11; r-- > 0;) lens[i++] = 0; }
        }
        litTree = buildTree(lens.subarray(0, hlit));
        distTree = buildTree(lens.subarray(hlit));
      }
      while (true) {
        const sym = decode(litTree);
        if (sym === 256) break;
        if (sym < 256) { ensure(1); out[outPos++] = sym; }
        else {
          const li = sym - 257;
          const length = LEN_BASE[li] + (LEN_EXTRA[li] ? bits(LEN_EXTRA[li]) : 0);
          const di = decode(distTree);
          const dist = DIST_BASE[di] + (DIST_EXTRA[di] ? bits(DIST_EXTRA[di]) : 0);
          ensure(length);
          let src = outPos - dist;
          for (let i = 0; i < length; i++) out[outPos++] = out[src++];
        }
      }
    }
  }
  return out.subarray(0, outPos);
}
function decodeUtf8(bytes) {
  if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes);
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('utf8');
  let out = '';
  for (let i = 0; i < bytes.length;) {
    const c = bytes[i++];
    if (c < 0x80) out += String.fromCharCode(c);
    else if (c < 0xe0) out += String.fromCharCode(((c & 0x1f) << 6) | (bytes[i++] & 0x3f));
    else if (c < 0xf0) out += String.fromCharCode(((c & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f));
    else {
      const cp = (((c & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f)) - 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
  }
  return out;
}
`;

// ============================================================================
// 1. BUILD CUSTOM date-holidays (`vendor/date-holidays-custom.min.js`)
// ============================================================================
async function buildCustomDateHolidays() {
  console.log('--- Building vendor/date-holidays-custom.min.js ---');
  const dhPkgPath = fs.realpathSync(path.join(rootDir, 'node_modules/date-holidays/package.json'));
  const dhDir = path.dirname(dhPkgPath);
  const dhReq = createRequire(dhPkgPath);

  const rawDhJs = fs.readFileSync(path.join(dhDir, 'src/data.js'), 'utf8');
  const fullData = JSON.parse(rawDhJs.slice(rawDhJs.indexOf('{')).replace(/;\s*$/, ''));

  const usedPrimaryLangs = new Set(['en']);
  function collectPrimaryLangs(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node.langs)) {
      for (const l of node.langs) usedPrimaryLangs.add(l);
    }
    for (const k of ['states', 'regions']) {
      if (node[k] && typeof node[k] === 'object') {
        for (const child of Object.values(node[k])) collectPrimaryLangs(child);
      }
    }
  }
  for (const countryObj of Object.values(fullData.holidays)) {
    collectPrimaryLangs(countryObj);
  }

  for (const [key, transObj] of Object.entries(fullData.names)) {
    if (transObj && typeof transObj === 'object') {
      const next = {};
      for (const l of Object.keys(transObj)) {
        if (usedPrimaryLangs.has(l)) next[l] = transObj[l];
      }
      if (Object.keys(next).length === 0) {
        const firstKey = Object.keys(transObj)[0];
        if (firstKey) next[firstKey] = transObj[firstKey];
      }
      fullData.names[key] = next;
    }
  }

  function pruneHolidayNode(node, activeLangs = ['en']) {
    if (!node || typeof node !== 'object') return;
    const nodeLangs =
      Array.isArray(node.langs) && node.langs.length > 0
        ? [...new Set([...node.langs, ...activeLangs, 'en'])]
        : activeLangs;

    delete node.names;
    delete node.sources;

    if (node.days && typeof node.days === 'object') {
      for (const ruleVal of Object.values(node.days)) {
        if (ruleVal && typeof ruleVal === 'object') {
          delete ruleVal.note;
          if (ruleVal.name && typeof ruleVal.name === 'object') {
            const nextName = {};
            for (const l of nodeLangs) {
              if (ruleVal.name[l] !== undefined) nextName[l] = ruleVal.name[l];
            }
            if (Object.keys(nextName).length === 0) {
              const fk = Object.keys(ruleVal.name)[0];
              if (fk) nextName[fk] = ruleVal.name[fk];
            }
            ruleVal.name = nextName;
          }
        }
      }
    }

    for (const k of ['states', 'regions']) {
      if (node[k] && typeof node[k] === 'object') {
        for (const child of Object.values(node[k])) pruneHolidayNode(child, nodeLangs);
      }
    }
  }
  // Propagate languages from countries/nodes that inherit rules via `_days` (e.g. PR -> US)
  const inheritedLangsByTarget = new Map();
  function collectInheritedRefs(node, currentLangs = ['en']) {
    if (!node || typeof node !== 'object') return;
    const nodeLangs =
      Array.isArray(node.langs) && node.langs.length > 0
        ? [...new Set([...node.langs, ...currentLangs])]
        : currentLangs;
    if (node._days) {
      const refCountry = Array.isArray(node._days)
        ? node._days[0]
        : String(node._days).split('.')[0];
      if (refCountry) {
        const set = inheritedLangsByTarget.get(refCountry) || new Set();
        nodeLangs.forEach(l => set.add(l));
        inheritedLangsByTarget.set(refCountry, set);
      }
    }
    for (const k of ['states', 'regions']) {
      if (node[k] && typeof node[k] === 'object') {
        for (const child of Object.values(node[k])) collectInheritedRefs(child, nodeLangs);
      }
    }
  }
  for (const countryObj of Object.values(fullData.holidays)) {
    collectInheritedRefs(countryObj, ['en']);
  }

  for (const [cc, countryObj] of Object.entries(fullData.holidays)) {
    const extraLangs = inheritedLangsByTarget.get(cc) ? [...inheritedLangsByTarget.get(cc)] : [];
    pruneHolidayNode(countryObj, [...new Set(['en', ...extraLangs])]);
  }

  // Normalize curly apostrophes (\u2019) to ASCII apostrophes (') to preserve stable holiday UIDs
  const normalizedJson = JSON.stringify(fullData).replace(/\u2019/g, "'");
  const deflatedData = zlib.deflateRawSync(Buffer.from(normalizedJson, 'utf8'), {
    level: 9
  });
  const b64Payload = deflatedData.toString('base64');

  // Prune VSOP87B Earth orbital harmonic terms below 1e-5 rad (~2 arcsec, zero calendar date impact)
  const astDir = path.dirname(dhReq.resolve('astronomia/package.json'));
  const vsopMod = await import(
    'file:///' + path.join(astDir, 'data/vsop87Bearth.js').replace(/\\/g, '/')
  );
  const rawVsop = vsopMod.default;
  const prunedVsop = {};
  for (const coord of ['L', 'B', 'R']) {
    prunedVsop[coord] = {};
    for (const [deg, terms] of Object.entries(rawVsop[coord])) {
      const filtered = terms
        .filter(t => Math.abs(t[0]) >= 1e-5)
        .map(t => t.map(n => Number(n.toPrecision(9))));
      if (filtered.length > 0) prunedVsop[coord][deg] = filtered;
    }
  }

  const outPath = path.join(vendorDir, 'date-holidays-custom.min.js');
  await esbuild.build({
    entryPoints: [path.join(dhDir, 'src/index.js')],
    bundle: true,
    minify: true,
    legalComments: 'none',
    format: 'cjs',
    target: 'es2022',
    alias: {
      'moment-timezone': path.resolve(rootDir, 'src/stubs/moment-timezone-shim.ts')
    },
    external: ['obsidian'],
    outfile: outPath,
    plugins: [
      {
        name: 'prune-date-holidays',
        setup(b) {
          b.onLoad({ filter: /date-holidays[\\/]src[\\/]data\.js$/ }, () => ({
            contents: `
              ${INFLATE_RAW_SOURCE}
              const b64 = ${JSON.stringify(b64Payload)};
              const bin = typeof Buffer !== 'undefined'
                ? new Uint8Array(Buffer.from(b64, 'base64'))
                : Uint8Array.from(atob(b64), c => c.charCodeAt(0));
              export const data = JSON.parse(decodeUtf8(inflateRaw(bin)));
            `,
            loader: 'js'
          }));
          b.onLoad({ filter: /vsop87Bearth\.js$/ }, args => {
            if (args.path.includes('astronomia')) {
              return { contents: `export default ${JSON.stringify(prunedVsop)};`, loader: 'js' };
            }
          });
          b.onLoad({ filter: /astronomia[\\/]src[\\/]index\.js$/ }, () => ({
            contents: `
              export { default as base } from './base.js';
              export { default as solstice } from './solstice.js';
              export { default as solar } from './solar.js';
              export { default as moonphase } from './moonphase.js';
              export { default as planetposition } from './planetposition.js';
              export { default as julian } from './julian.js';
            `,
            loader: 'js'
          }));
        }
      }
    ]
  });

  const stat = fs.statSync(outPath);
  console.log(`Built ${outPath}: ${(stat.size / 1024).toFixed(1)} KB (${stat.size} bytes)`);
}

// ============================================================================
// 2. BUILD CUSTOM plotly.js (`vendor/plotly-custom.min.js`)
// ============================================================================
function stripPlotlyAttributeDescriptions(sourceText, filePath) {
  if (
    !sourceText.includes('description') &&
    !sourceText.includes('role') &&
    !sourceText.includes('noTemplating')
  ) {
    return sourceText;
  }
  const sf = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS
  );
  const removals = [];
  function visit(node) {
    if (ts.isObjectLiteralExpression(node)) {
      const props = node.properties;
      for (let i = 0; i < props.length; i++) {
        const prop = props[i];
        if (ts.isPropertyAssignment(prop)) {
          const name = ts.isIdentifier(prop.name)
            ? prop.name.text
            : ts.isStringLiteral(prop.name)
              ? prop.name.text
              : '';
          if (name === 'description' || name === 'role' || name === 'noTemplating') {
            if (props.length === 1) {
              removals.push({ start: prop.getStart(sf), end: props.end });
            } else if (i < props.length - 1) {
              removals.push({ start: prop.getStart(sf), end: props[i + 1].getStart(sf) });
            } else {
              removals.push({ start: props[i - 1].getEnd(), end: props.end });
            }
            continue;
          }
        }
        ts.forEachChild(prop, visit);
      }
      return;
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  if (removals.length === 0) return sourceText;
  removals.sort((a, b) => b.start - a.start);
  let out = sourceText;
  for (const r of removals) {
    out = out.slice(0, r.start) + out.slice(r.end);
  }
  return out;
}

async function buildCustomPlotly() {
  console.log('--- Building vendor/plotly-custom.min.js ---');
  const plPkgPath = fs.realpathSync(path.join(rootDir, 'node_modules/plotly.js/package.json'));
  const plDir = path.dirname(plPkgPath);
  const plReq = createRequire(plPkgPath);
  const d3HierEsm = path.join(
    path.dirname(plReq.resolve('d3-hierarchy/package.json')),
    'src/index.js'
  );

  const customPlotlyEntry = `
const Registry = require('./registry');
const register = exports.register = Registry.register;
exports.version = require('./version').version;
require('../build/plotcss');

const plotApi = require('./plot_api');
for (const name of Object.keys(plotApi)) {
  if (name.charAt(0) !== '_') exports[name] = plotApi[name];
  register({ moduleType: 'apiMethod', name, fn: plotApi[name] });
}

register([
  require('./traces/scatter'),
  require('./traces/bar'),
  require('./traces/pie'),
  require('./traces/sunburst'),
  require('./traces/heatmap'),
]);

function emptyArrayComponent(name) {
  return {
    moduleType: 'component',
    name,
    schema: { layouts: {} },
    layoutAttributes: {},
    supplyLayoutDefaults: function(_lIn, lOut) { lOut[name] = []; },
  };
}

register([
  emptyArrayComponent('annotations'),
  emptyArrayComponent('shapes'),
  emptyArrayComponent('images'),
  emptyArrayComponent('updatemenus'),
  emptyArrayComponent('sliders'),
  emptyArrayComponent('selections'),
  require('./components/colorscale'),
  require('./components/colorbar'),
  require('./components/legend'),
  require('./components/fx'),
  require('./components/modebar'),
]);

register([
  require('./locale-en'),
  require('./locale-en-us'),
]);

exports.Icons = require('./fonts/ploticon');
const Fx = require('./components/fx');
const Plots = require('./plots/plots');
exports.Plots = { resize: Plots.resize };
exports.Fx = {
  hover: Fx.hover,
  unhover: Fx.unhover,
  loneHover: Fx.loneHover,
  loneUnhover: Fx.loneUnhover,
};
exports.Snapshot = require('./snapshot');
`;

  const outPath = path.join(vendorDir, 'plotly-custom.min.js');
  await esbuild.build({
    stdin: {
      contents: customPlotlyEntry,
      resolveDir: path.join(plDir, 'src'),
      loader: 'js'
    },
    bundle: true,
    minify: true,
    legalComments: 'none',
    format: 'cjs',
    target: 'es2022',
    define: {
      'define.amd': 'false'
    },
    alias: {
      'd3-hierarchy': d3HierEsm
    },
    outfile: outPath,
    plugins: [
      {
        name: 'prune-plotly-internals',
        setup(b) {
          b.onLoad({ filter: /\.css$/ }, () => ({ contents: '', loader: 'js' }));
          b.onLoad({ filter: /components[\\/]shapes[\\/]handle_outline\.js$/ }, () => ({
            contents:
              'module.exports = { clearOutline: function(){}, clearOutlineControllers: function(){} };',
            loader: 'js'
          }));
          b.onLoad({ filter: /components[\\/]shapes[\\/]draw\.js$/ }, () => ({
            contents:
              'module.exports = { eraseActiveShape: function(){}, draw: function(){}, drawOne: function(){} };',
            loader: 'js'
          }));
          b.onLoad(
            { filter: /components[\\/]shapes[\\/]draw_newshape[\\/]attributes\.js$/ },
            () => ({
              contents: 'module.exports = { newshape: {}, activeshape: {} };',
              loader: 'js'
            })
          );
          b.onLoad(
            { filter: /components[\\/]selections[\\/]draw_newselection[\\/]attributes\.js$/ },
            () => ({
              contents: 'module.exports = { newselection: {}, activeselection: {} };',
              loader: 'js'
            })
          );
          b.onLoad({ filter: /components[\\/]selections[\\/]index\.js$/ }, () => ({
            contents:
              'module.exports = { moduleType: "component", name: "selections", supplyLayoutDefaults: function(_i, o){ o.selections = []; }, selectOnClick: function(){}, prepSelect: function(){}, clearOutline: function(){}, reselect: function(){} };',
            loader: 'js'
          }));
          b.onLoad({ filter: /traces[\\/]histogram2d[\\/]calc\.js$/ }, () => ({
            contents: 'module.exports = function() {};',
            loader: 'js'
          }));
          b.onLoad({ filter: /components[\\/]drawing[\\/]symbol_defs\.js$/ }, () => ({
            contents: `
              function round(x) { return Math.round(x * 100) / 100; }
              const circle = {
                n: 0,
                f(r) { const rs = round(r); return 'M' + rs + ',0A' + rs + ',' + rs + ' 0 1,1 0,-' + rs + 'A' + rs + ',' + rs + ' 0 0,1 ' + rs + ',0Z'; }
              };
              const square = {
                n: 1,
                f(r) { const rs = round(r); return 'M' + rs + ',' + rs + 'H-' + rs + 'V-' + rs + 'H' + rs + 'Z'; }
              };
              const diamond = {
                n: 2,
                f(r) { const rd = round(r * 1.3); return 'M' + rd + ',0L0,' + rd + 'L-' + rd + ',0L0,-' + rd + 'Z'; }
              };
              module.exports = { circle, square, diamond };
            `,
            loader: 'js'
          }));
          b.onLoad({ filter: /gl-mat4[\\/]index\.js$/ }, () => ({
            contents:
              'module.exports = { invert: require("./invert"), multiply: require("./multiply") };',
            loader: 'js'
          }));
          b.onLoad({ filter: /plotly\.js[\\/]src[\\/]fonts[\\/]ploticon\.js$/ }, args => {
            const rawIcons = require(args.path);
            const keepIcons = [
              'undo',
              'home',
              'camera-retro',
              'zoombox',
              'pan',
              'zoom_plus',
              'zoom_minus',
              'autoscale',
              'tooltip_basic',
              'tooltip_compare',
              'plotlylogo',
              'camera',
              'spikeline',
              'newplotlylogo'
            ];
            const kept = {};
            for (const k of keepIcons) {
              if (rawIcons[k]) kept[k] = rawIcons[k];
            }
            return {
              contents: `const icons = ${JSON.stringify(kept)}; module.exports = new Proxy(icons, { get(t, p) { return p in t ? t[p] : t.camera; } });`,
              loader: 'js'
            };
          });
          b.onLoad({ filter: /@plotly[\\/]d3[\\/]d3\.js$/ }, args => {
            let code = fs.readFileSync(args.path, 'utf8');
            code = code.replace(/  d3\.layout = \{\};[\s\S]*?(?=  d3\.scale = \{\};)/, '');
            code = code.replace(
              /  d3\.dsv = function\(delimiter, mimeType\) \{[\s\S]*?(?=  d3\.timer = function)/,
              ''
            );
            code = code.replace(
              /  d3\.geom = \{\};[\s\S]*?(?=  d3\.interpolateRgb = d3_interpolateRgb;)/,
              ''
            );
            return { contents: code, loader: 'js' };
          });
          b.onLoad({ filter: /plotly\.js[\\/]src[\\/].*\.js$/ }, args => {
            if (args.path.endsWith('ploticon.js')) return undefined;
            const raw = fs.readFileSync(args.path, 'utf8');
            return { contents: stripPlotlyAttributeDescriptions(raw, args.path), loader: 'js' };
          });
        }
      }
    ]
  });

  const stat = fs.statSync(outPath);
  console.log(`Built ${outPath}: ${(stat.size / 1024).toFixed(1)} KB (${stat.size} bytes)`);
}

await buildCustomDateHolidays();
await buildCustomPlotly();
