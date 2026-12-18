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

    if (node.names && typeof node.names === 'object') {
      const keptNames = {};
      if (node.names.en !== undefined) keptNames.en = node.names.en;
      else {
        const fk = Object.keys(node.names)[0];
        if (fk) keptNames[fk] = node.names[fk];
      }
      node.names = keptNames;
    }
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
    deltat: deltatMod.default,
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
    external: ['obsidian'],
    outfile: outPath,
    plugins: [
      {
        name: 'prune-date-holidays',
        setup(b) {
          const inflatePath = path.resolve(rootDir, 'src/utils/inflateRaw.ts').replace(/\\/g, '/');
          b.onResolve({ filter: /^virtual:dh-packed$/ }, () => ({
            path: 'virtual:dh-packed',
            namespace: 'dh-packed',
          }));
          b.onLoad({ filter: /.*/, namespace: 'dh-packed' }, () => ({
            contents: `import { inflateBase91Json } from ${JSON.stringify(inflatePath)};\nconst packed = inflateBase91Json(${JSON.stringify(b91Payload)});\nexport default packed;`,
            loader: 'js',
            resolveDir: rootDir,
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
          b.onLoad({ filter: /date-holidays-parser[\\/](src|lib)[\\/]internal[\\/]hebrew-calendar\.(js|cjs)$/ }, () => ({
            contents: `import packed from 'virtual:dh-packed'; export const calendar = packed.hebrew;`,
            loader: 'js'
          }));
          b.onLoad({ filter: /date-holidays-parser[\\/](src|lib)[\\/]internal[\\/]hijri-calendar\.(js|cjs)$/ }, () => ({
            contents: `import packed from 'virtual:dh-packed'; export const calendar = packed.hijri;`,
            loader: 'js'
          }));
          b.onLoad({ filter: /astronomia[\\/]data[\\/]deltat\.js$/ }, () => ({
            contents: `import packed from 'virtual:dh-packed'; export default packed.deltat;`,
            loader: 'js'
          }));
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
            code = code.replace(/  d3\.xhr = d3_xhrType\(d3_identity\);[\s\S]*?(?=  d3\.timer = function)/, '');
            code = code.replace(/  d3\.geom = \{\};[\s\S]*?(?=  d3\.interpolateRgb = d3_interpolateRgb;)/, '');
            code = code.replace(/  d3\.layout = \{\};[\s\S]*?(?=  d3\.scale = \{\};)/, '');
            code = code.replace(/  d3\.scale\.log = [\s\S]*?(?=  d3\.scale\.ordinal = )/, '');
            code = code.replace(/  d3\.scale\.category10 = [\s\S]*?(?=  d3\.svg = )/, '');
            code = code.replace(/  d3\.svg\.line = [\s\S]*?(?=  d3_selectionPrototype\.transition = )/, '');
            code = code.replace(/  d3\.svg\.brush = [\s\S]*?(?=  if \(typeof define === "function")/, '');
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
