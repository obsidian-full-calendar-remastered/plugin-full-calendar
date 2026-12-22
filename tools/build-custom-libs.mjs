/**
 * @file tools/build-custom-libs.mjs
 * @description Builds aggressively pruned custom vendor bundles (`vendor/date-holidays-custom.min.js`
 * and `vendor/plotly-custom.min.js`) directly from installed `node_modules` packages.
 */

import { createRequire } from 'node:module';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { encodeBase91 } from '../esbuild.config.mjs';

const rootDir = process.cwd();
const require = createRequire(path.join(rootDir, 'package.json'));
const esbuild = require('esbuild');
const ts = require('typescript');

const vendorDir = path.join(rootDir, 'vendor');
if (!fs.existsSync(vendorDir)) {
  fs.mkdirSync(vendorDir, { recursive: true });
}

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
  delete fullData.version;
  delete fullData.license;

  // Determine the exact winning language(s) for every (country, state, region) node
  // by running unpruned date-holidays at build time, including _days inheritance.
  const RealHolidays = dhReq(dhDir);
  const neededLangsByNode = new Map();
  const allUsedLangs = new Set(['en']);

  function resolveRefTarget(ref) {
    const parts = Array.isArray(ref) ? ref : String(ref).split('.');
    let cur = fullData.holidays[parts[0]];
    let key = parts[0];
    if (parts[1] && cur?.states?.[parts[1]]) {
      cur = cur.states[parts[1]];
      key += '.' + parts[1];
      if (parts[2] && cur?.regions?.[parts[2]]) {
        cur = cur.regions[parts[2]];
        key += '.' + parts[2];
      }
    }
    return key;
  }

  function addLang(pathKey, lang) {
    if (!lang) return;
    let s = neededLangsByNode.get(pathKey);
    if (!s) {
      s = new Set();
      neededLangsByNode.set(pathKey, s);
    }
    s.add(lang);
    allUsedLangs.add(lang);
  }

  for (const [cc, cNode] of Object.entries(fullData.holidays)) {
    for (const langC of new RealHolidays(cc).getLanguages()) {
      addLang(cc, langC);
      if (cNode._days) addLang(resolveRefTarget(cNode._days), langC);
    }

    if (cNode.states) {
      for (const [st, sNode] of Object.entries(cNode.states)) {
        const stKey = `${cc}.${st}`;
        for (const langS of new RealHolidays(cc, st).getLanguages()) {
          addLang(stKey, langS);
          addLang(cc, langS);
          if (cNode._days) addLang(resolveRefTarget(cNode._days), langS);
          if (sNode._days) addLang(resolveRefTarget(sNode._days), langS);
        }

        if (sNode.regions) {
          for (const [rg, rNode] of Object.entries(sNode.regions)) {
            const rgKey = `${cc}.${st}.${rg}`;
            for (const langR of new RealHolidays(cc, st, rg).getLanguages()) {
              addLang(rgKey, langR);
              addLang(stKey, langR);
              addLang(cc, langR);
              if (cNode._days) addLang(resolveRefTarget(cNode._days), langR);
              if (sNode._days) addLang(resolveRefTarget(sNode._days), langR);
              if (rNode._days) addLang(resolveRefTarget(rNode._days), langR);
            }
          }
        }
      }
    }
  }

  // Fix: fullData.names entries have shape { name: { en: '...', ... } }
  for (const [key, transObj] of Object.entries(fullData.names)) {
    const nameMap = transObj?.name;
    if (nameMap && typeof nameMap === 'object') {
      const next = {};
      for (const l of Object.keys(nameMap)) {
        if (allUsedLangs.has(l)) next[l] = nameMap[l];
      }
      if (Object.keys(next).length === 0) {
        const fk = Object.keys(nameMap)[0];
        if (fk) next[fk] = nameMap[fk];
      }
      transObj.name = next;
    }
  }

  function pruneHolidayNode(node, pathKey) {
    if (!node || typeof node !== 'object') return;
    const nodeLangs = [...(neededLangsByNode.get(pathKey) || ['en'])];

    if (Array.isArray(node.zones) && node.zones.length > 1) node.zones = [node.zones[0]];
    delete node.dayoff;
    delete node.sources;

    if (node.names && typeof node.names === 'object') {
      const keptNames = {};
      if (node.names.en !== undefined) keptNames.en = node.names.en;
      else {
        const fk = Object.keys(node.names)[0];
        if (fk) keptNames[fk] = node.names[fk];
      }
      node.names = keptNames;
    }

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
              const matchGlobal = Object.keys(ruleVal.name).find(k => fullData.names[k]);
              const fk = matchGlobal || Object.keys(ruleVal.name)[0];
              if (fk) nextName[fk] = ruleVal.name[fk];
            }
            ruleVal.name = nextName;
          }
        }
      }
    }

    if (node.states && typeof node.states === 'object') {
      for (const [st, child] of Object.entries(node.states)) {
        pruneHolidayNode(child, `${pathKey}.${st}`);
      }
    }
    if (node.regions && typeof node.regions === 'object') {
      for (const [rg, child] of Object.entries(node.regions)) {
        pruneHolidayNode(child, `${pathKey}.${rg}`);
      }
    }
  }

  for (const [cc, countryObj] of Object.entries(fullData.holidays)) {
    pruneHolidayNode(countryObj, cc);
  }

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

  // Load hebrew & hijri calendar lookup tables so all static data shares one compressed payload
  const parserDir = path.dirname(dhReq.resolve('date-holidays-parser/package.json'));
  const hebrewMod = await import(
    'file:///' + path.join(parserDir, 'src/internal/hebrew-calendar.js').replace(/\\/g, '/')
  );
  const hijriMod = await import(
    'file:///' + path.join(parserDir, 'src/internal/hijri-calendar.js').replace(/\\/g, '/')
  );
  const deltatMod = await import(
    'file:///' + path.join(astDir, 'data/deltat.js').replace(/\\/g, '/')
  );

  // Normalize curly apostrophes (\u2019) to ASCII apostrophes (') to preserve stable holiday UIDs
  const packedJson = JSON.stringify({
    data: fullData,
    vsop: prunedVsop,
    hebrew: hebrewMod.calendar,
    hijri: hijriMod.calendar,
    deltat: deltatMod.default
  }).replace(/\u2019/g, "'");
  const deflatedPacked = zlib.deflateRawSync(Buffer.from(packedJson, 'utf8'), { level: 9 });
  const b91Payload = encodeBase91(deflatedPacked);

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
    external: ['obsidian', '../src/utils/inflateRaw'],
    outfile: outPath,
    plugins: [
      {
        name: 'prune-date-holidays',
        setup(b) {
          b.onResolve({ filter: /^virtual:dh-packed$/ }, () => ({
            path: 'virtual:dh-packed',
            namespace: 'dh-packed'
          }));
          b.onLoad({ filter: /.*/, namespace: 'dh-packed' }, () => ({
            contents: `const { inflateBase91Json } = require("../src/utils/inflateRaw");\nconst packed = inflateBase91Json(${JSON.stringify(b91Payload)});\nexport default packed;`,
            loader: 'js',
            resolveDir: rootDir
          }));
          b.onLoad({ filter: /date-holidays[\\/]src[\\/]data\.js$/ }, () => ({
            contents: `import packed from 'virtual:dh-packed'; export const data = packed.data;`,
            loader: 'js'
          }));
          b.onLoad({ filter: /vsop87Bearth\.js$/ }, args => {
            if (args.path.includes('astronomia')) {
              return {
                contents: `import packed from 'virtual:dh-packed'; export default packed.vsop;`,
                loader: 'js'
              };
            }
          });
          b.onLoad(
            {
              filter:
                /date-holidays-parser[\\/](src|lib)[\\/]internal[\\/]hebrew-calendar\.(js|cjs)$/
            },
            () => ({
              contents: `import packed from 'virtual:dh-packed'; export const calendar = packed.hebrew;`,
              loader: 'js'
            })
          );
          b.onLoad(
            {
              filter:
                /date-holidays-parser[\\/](src|lib)[\\/]internal[\\/]hijri-calendar\.(js|cjs)$/
            },
            () => ({
              contents: `import packed from 'virtual:dh-packed'; export const calendar = packed.hijri;`,
              loader: 'js'
            })
          );
          b.onLoad({ filter: /astronomia[\\/]data[\\/]deltat\.js$/ }, () => ({
            contents: `import packed from 'virtual:dh-packed'; export default packed.deltat;`,
            loader: 'js'
          }));
          b.onLoad({ filter: /date-holidays-parser[\\/]src[\\/]utils\.js$/ }, args => {
            const raw = fs.readFileSync(args.path, 'utf8');
            const replaced = raw.replace("import deepmerge from 'deepmerge'", '').replace(
              'export const merge = (...args) => deepmerge.all(args)',
              `const isPlain = v => v && typeof v === 'object' && !Array.isArray(v);
const mergeTwo = (t, s) => {
  const out = { ...t };
  for (const k of Object.keys(s)) {
    out[k] = isPlain(out[k]) && isPlain(s[k]) ? mergeTwo(out[k], s[k]) : s[k];
  }
  return out;
};
export const merge = (...args) => args.reduce((acc, cur) => (cur ? mergeTwo(acc, cur) : acc), {});`
            );
            return { contents: replaced, loader: 'js' };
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
  const d3HierDir = path.dirname(plReq.resolve('d3-hierarchy/package.json'));

  const customPlotlyEntry = `
const Registry = require('./registry');
const register = Registry.register;
require('../build/plotcss');

const plotApi = require('./plot_api/plot_api');
const internalApi = ['_doPlot', 'relayout', 'redraw', '_guiRelayout', '_guiRestyle', '_guiUpdate', '_storeDirectGUIEdit', 'animate'];
for (const name of internalApi) {
  register({ moduleType: 'apiMethod', name, fn: plotApi[name] });
}
register({ moduleType: 'apiMethod', name: 'downloadImage', fn: require('./snapshot/download') });

exports.newPlot = plotApi.newPlot;
exports.react = plotApi.react;
exports.purge = plotApi.purge;
exports.relayout = plotApi.relayout;
exports.redraw = plotApi.redraw;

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

const Plots = require('./plots/plots');
exports.Plots = { resize: Plots.resize };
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
    outfile: outPath,
    plugins: [
      {
        name: 'prune-plotly-internals',
        setup(b) {
          b.onResolve({ filter: /^d3-hierarchy$/ }, () => ({
            path: 'virtual:d3-hierarchy',
            namespace: 'plotly-shims'
          }));
          b.onResolve({ filter: /^d3-interpolate$/ }, () => ({
            path: 'virtual:d3-interpolate',
            namespace: 'plotly-shims'
          }));
          b.onResolve({ filter: /^events$/ }, () => ({
            path: 'virtual:events',
            namespace: 'plotly-shims'
          }));
          b.onResolve({ filter: /^base64-arraybuffer$/ }, () => ({
            path: 'virtual:base64-arraybuffer',
            namespace: 'plotly-shims'
          }));
          b.onLoad({ filter: /^virtual:d3-hierarchy$/, namespace: 'plotly-shims' }, () => ({
            contents: `
              export { default as hierarchy } from ${JSON.stringify(path.join(d3HierDir, 'src/hierarchy/index.js'))};
              export { default as stratify } from ${JSON.stringify(path.join(d3HierDir, 'src/stratify.js'))};
              export { default as partition } from ${JSON.stringify(path.join(d3HierDir, 'src/partition.js'))};
            `,
            loader: 'js',
            resolveDir: d3HierDir
          }));
          b.onLoad({ filter: /^virtual:d3-interpolate$/, namespace: 'plotly-shims' }, () => ({
            contents: `
              function interpolate(a, b) {
                if (typeof b === 'number') {
                  const na = +a;
                  return t => na + (b - na) * t;
                }
                const fns = {};
                for (const k in b) fns[k] = interpolate(a[k], b[k]);
                return t => {
                  const out = {};
                  for (const k in fns) out[k] = fns[k](t);
                  return out;
                };
              }
              module.exports = { interpolate };
            `,
            loader: 'js'
          }));
          b.onLoad({ filter: /^virtual:events$/, namespace: 'plotly-shims' }, () => ({
            contents: `
              class EventEmitter {
                constructor() { this._events = Object.create(null); }
                setMaxListeners() { return this; }
                on(e, fn) { (this._events[e] || (this._events[e] = [])).push(fn); return this; }
                addListener(e, fn) { return this.on(e, fn); }
                once(e, fn) { const w = (...a) => { this.off(e, w); fn.apply(this, a); }; w._fn = fn; return this.on(e, w); }
                off(e, fn) { const l = this._events[e]; if (l) this._events[e] = l.filter(x => x !== fn && x._fn !== fn); return this; }
                removeListener(e, fn) { return this.off(e, fn); }
                removeAllListeners(e) { if (e) delete this._events[e]; else this._events = Object.create(null); return this; }
                listeners(e) { return (this._events[e] || []).slice(); }
                listenerCount(e) { return (this._events[e] || []).length; }
                emit(e, ...args) { const l = this._events[e]; if (!l || !l.length) return false; for (const fn of l.slice()) fn.apply(this, args); return true; }
              }
              EventEmitter.EventEmitter = EventEmitter;
              module.exports = EventEmitter;
            `,
            loader: 'js'
          }));
          b.onLoad({ filter: /^virtual:base64-arraybuffer$/, namespace: 'plotly-shims' }, () => ({
            contents: 'module.exports = { decode: () => new ArrayBuffer(0) };',
            loader: 'js'
          }));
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
          b.onLoad({ filter: /plots[\\/]command\.js$/ }, () => ({
            contents:
              'module.exports = { manageCommandObserver: function(){ return { remove: function(){} }; }, hasSimpleAPICommandBindings: function(){ return false; }, executeAPICommand: function(){ return Promise.resolve(); }, computeAPICommandBindings: function(){ return []; } };',
            loader: 'js'
          }));
          b.onLoad({ filter: /plots[\\/]cartesian[\\/]constraints\.js$/ }, () => ({
            contents:
              'module.exports = { handleDefaults: function(_i, o){ o._axisConstraintGroups = []; o._axisMatchGroups = []; }, enforce: function(){}, getAxisGroup: function(_fl, id){ return id; }, clean: function(){} };',
            loader: 'js'
          }));
          b.onLoad({ filter: /plots[\\/]cartesian[\\/]transition_axes\.js$/ }, () => ({
            contents:
              'module.exports = function(_gd, _e, _t, cb){ if (cb) { var d = cb(); if (d) d(); } return Promise.resolve(); };',
            loader: 'js'
          }));
          b.onLoad({ filter: /plots[\\/]cartesian[\\/]align_period\.js$/ }, () => ({
            contents: 'module.exports = function(_t, _ax, _l, vals){ return { vals: vals }; };',
            loader: 'js'
          }));
          b.onLoad({ filter: /traces[\\/]scatter[\\/]period_defaults\.js$/ }, () => ({
            contents: 'module.exports = function(){};',
            loader: 'js'
          }));
          b.onLoad({ filter: /traces[\\/]bar[\\/]uniform_text\.js$/ }, () => ({
            contents:
              'module.exports = { recordMinTextSize: function(){}, clearMinTextSize: function(){}, resizeText: function(){} };',
            loader: 'js'
          }));
          b.onLoad({ filter: /traces[\\/]heatmap[\\/]interp2d\.js$/ }, () => ({
            contents: 'module.exports = function(){};',
            loader: 'js'
          }));
          b.onLoad({ filter: /traces[\\/]heatmap[\\/]convert_column_xyz\.js$/ }, () => ({
            contents: 'module.exports = function(){};',
            loader: 'js'
          }));
          b.onLoad({ filter: /traces[\\/]histogram2d[\\/]calc\.js$/ }, () => ({
            contents: 'module.exports = function() {};',
            loader: 'js'
          }));
          b.onLoad({ filter: /traces[\\/](scatter|bar)[\\/]index\.js$/ }, args => {
            const raw = fs.readFileSync(args.path, 'utf8');
            return {
              contents: raw.replace(
                /^\s*selectPoints:\s*require\(['"]\.\/select['"]\),?\r?\n?/m,
                ''
              ),
              loader: 'js'
            };
          });
          b.onLoad({ filter: /components[\\/]modebar[\\/]buttons\.js$/ }, args => {
            const raw = fs.readFileSync(args.path, 'utf8');
            const clean = raw
              .replace("var confirmCloudDialog = require('./cloud_confirm');", '')
              .replace(
                /modeBarButtons\.sendChartToCloud\s*=[\s\S]*?(?=modeBarButtons\.zoom2d\s*=)/,
                ''
              )
              .replace(/modeBarButtons\.select2d\s*=[\s\S]*?(?=modeBarButtons\.zoomIn2d\s*=)/, '')
              .replace(
                /modeBarButtons\.hoverClosestCartesian\s*=[\s\S]*?(?=function handleCartesian)/,
                ''
              )
              .replace(/modeBarButtons\.zoom3d\s*=[\s\S]*$/, '');
            return { contents: clean, loader: 'js' };
          });
          b.onLoad({ filter: /components[\\/]colorscale[\\/]scales\.js$/ }, args => {
            const raw = fs.readFileSync(args.path, 'utf8');
            const keptScales = raw.replace(
              /var scales = \{[\s\S]*?\n\};/,
              `var scales = {
                RdBu: [
                  [0, 'rgb(5,10,172)'], [0.35, 'rgb(106,137,247)'],
                  [0.5, 'rgb(190,190,190)'], [0.6, 'rgb(220,170,132)'],
                  [0.7, 'rgb(230,145,90)'], [1, 'rgb(178,10,28)']
                ],
                Viridis: [
                  [0, '#440154'], [0.06274509803921569, '#48186a'],
                  [0.12549019607843137, '#472d7b'], [0.18823529411764706, '#424086'],
                  [0.25098039215686274, '#3b528b'], [0.3137254901960784, '#33638d'],
                  [0.3764705882352941, '#2c728e'], [0.4392156862745098, '#26828e'],
                  [0.5019607843137255, '#21918c'], [0.5647058823529412, '#1fa088'],
                  [0.6274509803921569, '#28ae80'], [0.6901960784313725, '#3fbc73'],
                  [0.7529411764705882, '#5ec962'], [0.8156862745098039, '#84d44b'],
                  [0.8784313725490196, '#addc30'], [0.9411764705882353, '#d8e219'],
                  [1, '#fde725']
                ]
              };`
            );
            return { contents: keptScales, loader: 'js' };
          });
          b.onLoad({ filter: /components[\\/]drawing[\\/]symbol_defs\.js$/ }, () => ({
            contents: `
              function round(x) { return Math.round(x * 100) / 100; }
              const circle = {
                n: 0,
                f(r) { const rs = round(r); return 'M' + rs + ',0A' + rs + ',' + rs + ' 0 1,1 0,-' + rs + 'A' + rs + ',' + rs + ' 0 0,1 ' + rs + ',0Z'; }
              };
              module.exports = { circle };
            `,
            loader: 'js'
          }));
          b.onLoad({ filter: /gl-mat4[\\/]index\.js$/ }, () => ({
            contents: 'module.exports = { invert: (_o, a) => a, multiply: (_o, a) => a };',
            loader: 'js'
          }));
          b.onLoad({ filter: /plotly\.js[\\/]src[\\/]fonts[\\/]ploticon\.js$/ }, args => {
            const rawIcons = require(args.path);
            const keepIcons = [
              'home',
              'zoombox',
              'pan',
              'zoom_plus',
              'zoom_minus',
              'autoscale',
              'camera',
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
            code = code.replace(
              /  d3\.xhr = d3_xhrType\(d3_identity\);[\s\S]*?(?=  d3\.timer = function)/,
              ''
            );
            code = code.replace(
              /  d3\.geom = \{\};[\s\S]*?(?=  d3\.interpolateRgb = d3_interpolateRgb;)/,
              ''
            );
            code = code.replace(/  d3\.layout = \{\};[\s\S]*?(?=  d3\.scale = \{\};)/, '');
            code = code.replace(/  d3\.scale\.log = [\s\S]*?(?=  d3\.scale\.ordinal = )/, '');
            code = code.replace(/  d3\.scale\.category10 = [\s\S]*?(?=  d3\.svg = )/, '');
            code = code.replace(
              /  d3\.svg\.line = [\s\S]*?(?=  d3_selectionPrototype\.transition = )/,
              ''
            );
            code = code.replace(
              /  d3\.svg\.brush = [\s\S]*?(?=  if \(typeof define === "function")/,
              ''
            );
            code = code.replace(/  d3\.nest = function\(\)[\s\S]*?(?=  d3\.set = function)/, '');
            code = code.replace(/  d3\.set = function[\s\S]*?(?=  d3\.behavior = \{\};)/, '');
            code = code.replace(/  d3\.interpolateZoom = [\s\S]*?(?=  d3\.color = d3_color;)/, '');
            code = code.replace(/  d3\.scale\.ordinal = [\s\S]*?(?=  d3\.svg = \{\};)/, '');
            code = code.replace(
              /  d3\.svg\.arc = [\s\S]*?(?=  d3_selectionPrototype\.transition = )/,
              ''
            );
            code = code.replace(
              /  d3\.svg\.axis = [\s\S]*?(?=  if \(typeof define === "function")/,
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
