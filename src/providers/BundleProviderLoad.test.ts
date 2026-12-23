import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

describe('esbuild bundle & lazy provider loading', () => {
  it('pruneIcalDesignSource preserves icalSet and falls back safely on unrecognized layouts', () => {
    const designPath = path.resolve(process.cwd(), 'node_modules/ical.js/lib/ical/design.js');
    const raw = fs.readFileSync(designPath, 'utf8');

    const script = `
      import fs from 'fs';
      import path from 'path';
      import esbuild from 'esbuild';
      import { createOptimizeBundlePlugin, pruneIcalDesignSource } from './esbuild.config.mjs';

      const raw = fs.readFileSync(${JSON.stringify(designPath)}, 'utf8');
      const pruned = pruneIcalDesignSource(raw);
      if (!pruned) {
        throw new Error('Expected pruneIcalDesignSource to return pruned contents');
      }
      if (!pruned.includes('let icalSet = {')) {
        throw new Error('Expected pruned output to preserve icalSet declaration');
      }
      if (pruned.includes('vcardValues') || pruned.includes('vcard3Properties')) {
        throw new Error('Expected pruned output to strip vCard value/property tables');
      }
      if (pruneIcalDesignSource('const design = {};') !== null) {
        throw new Error('Expected null fallback for unrecognized source layout');
      }
      if (pruneIcalDesignSource('const vcardValues = extend(commonValues, {\\nconst design = {};') !== null) {
        throw new Error('Expected null fallback when icalSet is missing between vcardValues and design');
      }

      const icalEsmEntry = path.join(
        path.dirname(fs.realpathSync(path.resolve('./node_modules/ical.js/package.json'))),
        'lib/ical/module.js'
      );
      const built = await esbuild.build({
        stdin: {
          contents: "import ICAL from 'ical.js'; module.exports = ICAL;",
          resolveDir: process.cwd(),
          loader: 'js'
        },
        bundle: true,
        write: false,
        format: 'cjs',
        platform: 'node',
        alias: {
          'ical.js': icalEsmEntry
        },
        plugins: [createOptimizeBundlePlugin({ prod: true })]
      });
      const mod = { exports: {} };
      const fn = new Function('module', 'exports', 'require', built.outputFiles[0].text);
      fn(mod, mod.exports, () => ({}));
      const ICAL = mod.exports;
      if (!ICAL || ICAL.design?.defaultSet?.name !== 'ical' || ICAL.design?.components?.vevent?.name !== 'ical') {
        throw new Error('Bundled ical.js failed to initialize icalSet properly');
      }
      const jcal = ICAL.parse([
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:test-uid-1',
        'DTSTART:20261218T090000Z',
        'EXDATE:20261219T090000Z',
        'SUMMARY:Test Event',
        'END:VEVENT',
        'END:VCALENDAR'
      ].join('\\r\\n'));
      const comp = new ICAL.Component(jcal);
      const vevent = comp.getFirstSubcomponent('vevent');
      if (!vevent || vevent.getFirstPropertyValue('uid') !== 'test-uid-1') {
        throw new Error('Bundled ical.js failed to parse VEVENT');
      }
      console.log('OK');
      process.exit(0);
    `;

    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: process.cwd(),
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      timeout: 25000
    });

    expect(raw).toContain('let icalSet = {');
    expect(stdout.trim()).toBe('OK');
  }, 30000);

  it('pruneLuxonSource handles regex braces, stubs until(), and falls back safely on unrecognized layouts', () => {
    const luxonPath = path.resolve(process.cwd(), 'node_modules/luxon/build/es6/luxon.mjs');
    const script = `
      import fs from 'fs';
      import esbuild from 'esbuild';
      import { pruneLuxonSource, replaceBracedBlock } from './esbuild.config.mjs';

      const regexSample = 'function demo() { const r = /a{1,3}/; return \`x:\${(() => ({ k: 1 }))()}\`; } const keep = 42;';
      const replaced = replaceBracedBlock(regexSample, /function demo\\(\\)\\s*\\{/, 'function demo() { return 0; }');
      if (!replaced.matched || replaced.code !== 'function demo() { return 0; } const keep = 42;') {
        throw new Error('replaceBracedBlock failed on regex/template sample: ' + JSON.stringify(replaced));
      }

      const raw = fs.readFileSync(${JSON.stringify(luxonPath)}, 'utf8');
      const pruned = pruneLuxonSource(raw);
      if (pruned === raw) {
        throw new Error('Expected pruneLuxonSource to prune luxon.mjs');
      }
      if (pruneLuxonSource('export class DateTime {}') !== 'export class DateTime {}') {
        throw new Error('Expected unrecognized layout to fall back to raw source');
      }

      const built = esbuild.transformSync(pruned, { loader: 'js', format: 'cjs' });
      const mod = { exports: {} };
      new Function('exports', 'module', built.code)(mod.exports, mod);
      const { DateTime } = mod.exports;
      const now = DateTime.now();
      if (now.until(now.plus({ days: 1 })) !== null) {
        throw new Error('Expected pruned DateTime.prototype.until() to return null');
      }
      console.log('OK');
      process.exit(0);
    `;

    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: process.cwd(),
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      timeout: 25000
    });
    expect(stdout.trim()).toBe('OK');
  }, 30000);

  it('loads all lazy chunks and initializes all 13 provider types in the production bundle without ReferenceError', () => {
    const script = `
      import path from 'path';
      import esbuild from 'esbuild';
      import { createRequire } from 'module';
      import { createEsbuildOptions } from './esbuild.config.mjs';

      const require = createRequire(import.meta.url);
      const jestDomPkg = require.resolve('jest-environment-jsdom/package.json');
      const { JSDOM } = createRequire(jestDomPkg)('jsdom');
      const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
        url: 'http://localhost/'
      });
      for (const k of Object.getOwnPropertyNames(dom.window)) {
        if (!(k in global)) {
          try { global[k] = dom.window[k]; } catch {}
        }
      }
      global.window = dom.window;
      global.document = dom.window.document;
      global.localStorage = dom.window.localStorage;

      function makeDeepMock() {
        const fn = function() { return makeDeepMock(); };
        return new Proxy(fn, {
          get(target, prop) {
            if (prop === '__esModule') return false;
            if (prop === Symbol.toPrimitive) return () => '';
            if (prop === 'then') return undefined;
            if (prop === 'prototype') return {};
            return makeDeepMock();
          }
        });
      }

      const sources = [
        { id: 'local_1', type: 'local', color: '#111111', directory: 'cal' },
        { id: 'daily_1', type: 'dailynote', color: '#111111', heading: 'Schedule' },
        { id: 'journals_1', type: 'journals', color: '#111111', shelfName: 'Daily', heading: 'Schedule' },
        { id: 'ical_1', type: 'ical', color: '#111111', url: 'https://example.com/a.ics' },
        { id: 'caldav_1', type: 'caldav', color: '#111111', name: 'cd', url: 'https://example.com', username: 'u', password: 'p', homeUrl: 'https://example.com/h/' },
        { id: 'caldavtasks_1', type: 'caldavtasks', color: '#111111', name: 'cdt', url: 'https://example.com', username: 'u', password: 'p', homeUrl: 'https://example.com/h/' },
        { id: 'google_2', type: 'google', color: '#111111', name: 'g2', calendarId: 'primary', refreshToken: 'rt' },
        { id: 'googletasks_1', type: 'googletasks', color: '#111111', name: 'gt', taskListId: '@default', refreshToken: 'rt' },
        { id: 'outlook_1', type: 'outlook', color: '#111111', name: 'o', calendarId: 'primary', refreshToken: 'rt' },
        { id: 'tasks_1', type: 'tasks', color: '#111111', name: 't' },
        { id: 'tasknotes_1', type: 'tasknotes', color: '#111111', name: 'tn' },
        { id: 'bases_1', type: 'bases', color: '#111111', name: 'b', baseFilePath: 'Tasks.base' },
        { id: 'holidays_1', type: 'holidays', color: '#111111', name: 'h', country: 'US' },
      ];

      const Module = require('module');
      const origLoad = Module._load;
      Module._load = function(request, parent, isMain) {
        if (request === 'obsidian') {
          return new Proxy({
            Plugin: class Plugin {
              constructor(app, manifest) { this.app = app; this.manifest = manifest; }
              loadData() { return Promise.resolve({ calendarSources: sources }); }
              saveData() { return Promise.resolve(); }
              addRibbonIcon() { return { addClass() {} }; }
              addCommand() {}
              addSettingTab() {}
              registerView() {}
              registerMarkdownCodeBlockProcessor() {}
              registerEvent() {}
              registerInterval() {}
              registerEditorExtension() {}
              registerObsidianProtocolHandler() {}
            },
            ItemView: class ItemView {},
            Modal: class Modal {},
            PluginSettingTab: class PluginSettingTab {},
            Setting: class Setting {},
            Notice: class Notice {},
            Component: class Component {},
            MarkdownRenderChild: class MarkdownRenderChild {},
            AbstractInputSuggest: class AbstractInputSuggest {},
            FuzzySuggestModal: class FuzzySuggestModal {},
            SuggestModal: class SuggestModal {},
            TFile: class TFile {},
            TFolder: class TFolder {},
            TAbstractFile: class TAbstractFile {},
            Menu: class Menu {},
            Platform: { isMobile: false, isDesktop: true },
            normalizePath: (p) => p,
            debounce: (fn) => fn,
            setIcon: () => {},
            requestUrl: async () => ({ status: 200, text: '', json: {} }),
          }, {
            get: (target, prop) => prop in target ? target[prop] : makeDeepMock()
          });
        }
        if (request === 'electron' || request.startsWith('@codemirror/')) {
          return makeDeepMock();
        }
        return origLoad.apply(this, arguments);
      };

      const res = await esbuild.build({
        ...createEsbuildOptions({ prod: true, isLean: true, write: false }),
        outdir: 'out'
      });
      const jsFile = res.outputFiles.find((f) => f.path.endsWith('.js'));
      if (!jsFile) throw new Error('Expected esbuild to emit a .js file');
      const src = jsFile.text;

      const matches = [...src.matchAll(/Promise\\.resolve\\(\\)\\.then\\(\\(\\)=>\\(([A-Za-z0-9_$]+)\\(\\),([A-Za-z0-9_$]+)\\)\\)/g)];
      const pairs = [];
      const seen = new Set();
      for (const match of matches) {
        const key = match[1] + ':' + match[2];
        if (!seen.has(key)) {
          seen.add(key);
          pairs.push([match[1], match[2]]);
        }
      }

      const trailer = '\\nmodule.exports.__lazyPairs = [' +
        pairs.map(([fn, exp]) => '[' + JSON.stringify(fn) + ', () => (' + fn + '(), ' + exp + ')]').join(',') +
        '];\\n';

      const compiled = new Module(path.resolve('./main.js'));
      compiled.filename = path.resolve('./main.js');
      compiled.paths = Module._nodeModulePaths(process.cwd());
      compiled._compile(src + trailer, compiled.filename);

      const lazyFailures = [];
      for (const [name, thunk] of compiled.exports.__lazyPairs) {
        try {
          thunk();
        } catch (err) {
          lazyFailures.push(name + ': ' + (err instanceof Error ? err.message : String(err)));
        }
      }

      const capturedErrors = [];
      const origErr = console.error;
      const origWarn = console.warn;
      console.error = (...args) => capturedErrors.push(args.map(String).join(' '));
      console.warn = (...args) => capturedErrors.push(args.map(String).join(' '));

      try {
        const PluginClass = compiled.exports.default || compiled.exports;
        const app = {
          vault: {
            configDir: '.obsidian',
            on: () => ({}),
            getAbstractFileByPath: () => null,
            getMarkdownFiles: () => [],
            adapter: { exists: async () => false, read: async () => '' }
          },
          workspace: {
            on: () => ({}),
            onLayoutReady: () => {},
            getLeavesOfType: () => [],
            trigger: () => {}
          },
          metadataCache: { on: () => ({}) },
          plugins: { plugins: {}, getPlugin: () => null },
          internalPlugins: { plugins: {}, getPluginById: () => null }
        };
        global.app = app;
        dom.window.app = app;
        const plugin = new PluginClass(app, { id: 'full-calendar-remastered', version: '0.13.8' });
        await plugin.onload();
      } finally {
        console.error = origErr;
        console.warn = origWarn;
      }

      console.log(JSON.stringify({
        lazyCount: compiled.exports.__lazyPairs.length,
        lazyFailures,
        providerLoadErrors: capturedErrors.filter(
          (line) => line.includes('Error loading provider') || line.includes('not found during cache reset')
        )
      }));
      process.exit(0);
    `;

    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: process.cwd(),
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      timeout: 25000
    });

    const result = JSON.parse(stdout.trim()) as {
      lazyCount: number;
      lazyFailures: string[];
      providerLoadErrors: string[];
    };

    expect(result.lazyCount).toBeGreaterThan(50);
    expect(result.lazyFailures).toEqual([]);
    expect(result.providerLoadErrors).toEqual([]);
  }, 30000);
});
