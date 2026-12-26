import * as fs from 'fs';
import * as path from 'path';

const SRC_ROOT = path.resolve(__dirname, '../../..');

function collectProductionSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectProductionSourceFiles(full));
    } else if (
      (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) &&
      !/\.test\.tsx?$/.test(entry.name)
    ) {
      results.push(full);
    }
  }
  return results;
}

describe('Settings SSOT Architecture Guard', () => {
  const files = collectProductionSourceFiles(SRC_ROOT);

  it('allows PluginState.setSettings strictly in PluginState.ts and exactly once in main.ts', () => {
    const violations: string[] = [];
    let mainCount = 0;
    for (const file of files) {
      const rel = path.relative(SRC_ROOT, file).replace(/\\/g, '/');
      if (rel === 'core/PluginState.ts') {
        continue;
      }
      const content = fs.readFileSync(file, 'utf8');
      const matches = content.match(/PluginState\.setSettings\(/g) ?? [];
      if (rel === 'main.ts') {
        mainCount = matches.length;
        continue;
      }
      if (matches.length > 0) {
        violations.push(rel);
      }
    }
    expect(violations).toEqual([]);
    expect(mainCount).toBe(1);
  });

  it('forbids direct property mutations on PluginState.getSettings() across production code', () => {
    const violations: string[] = [];
    const directAssignRe =
      /PluginState\.getSettings\(\)\s*(?:\.[A-Za-z0-9_$]+|\[[^\]]+\])+\s*(?:[+\-*/]|\?\?|\|\||&&)?=(?!=)/g;
    const directIncDecRe =
      /PluginState\.getSettings\(\)\s*(?:\.[A-Za-z0-9_$]+|\[[^\]]+\])+\s*(?:\+\+|--)/g;
    const directDeleteRe =
      /delete\s+PluginState\.getSettings\(\)\s*(?:\.[A-Za-z0-9_$]+|\[[^\]]+\])+/g;
    const directArrayMutateRe =
      /PluginState\.getSettings\(\)(?:\.[A-Za-z0-9_$]+)+\.(push|splice|pop|shift|unshift|sort|reverse|fill)\(/g;
    const directObjectAssignRe = /Object\.assign\(\s*PluginState\.getSettings\(\)/g;

    for (const file of files) {
      const rel = path.relative(SRC_ROOT, file).replace(/\\/g, '/');
      const content = fs.readFileSync(file, 'utf8');
      if (
        directAssignRe.test(content) ||
        directIncDecRe.test(content) ||
        directDeleteRe.test(content) ||
        directArrayMutateRe.test(content) ||
        directObjectAssignRe.test(content)
      ) {
        violations.push(rel);
      }
      directAssignRe.lastIndex = 0;
      directIncDecRe.lastIndex = 0;
      directDeleteRe.lastIndex = 0;
      directArrayMutateRe.lastIndex = 0;
      directObjectAssignRe.lastIndex = 0;
    }

    expect(violations).toEqual([]);
  });

  it('forbids mutating aliased or destructured references returned by PluginState.getSettings()', () => {
    const violations: string[] = [];
    const aliasRe =
      /(?:const|let)\s+([A-Za-z0-9_$]+)(?:\s*:[^=;]+)?\s*=\s*PluginState\.getSettings\(\)(?:\??\.[A-Za-z0-9_$]+)*!?\s*;/g;
    const destructureRe =
      /(?:const|let)\s+\{([^}]+)\}\s*=\s*PluginState\.getSettings\(\)(?:\??\.[A-Za-z0-9_$]+)*!?\s*;/g;

    for (const file of files) {
      const rel = path.relative(SRC_ROOT, file).replace(/\\/g, '/');
      if (
        rel.startsWith('core/settings/') ||
        rel === 'core/PluginState.ts' ||
        rel === 'ui/settings/utilsSettings.ts'
      ) {
        continue;
      }
      const content = fs.readFileSync(file, 'utf8');
      const trackedVars = new Set<string>();

      let match: RegExpExecArray | null;
      aliasRe.lastIndex = 0;
      while ((match = aliasRe.exec(content)) !== null) {
        trackedVars.add(match[1]);
      }
      destructureRe.lastIndex = 0;
      while ((match = destructureRe.exec(content)) !== null) {
        for (const rawPart of match[1].split(',')) {
          const part = rawPart.trim();
          if (!part) continue;
          const aliasPart = part.includes(':') ? part.split(':')[1].trim() : part;
          const ident = aliasPart.replace(/=.*$/, '').trim();
          if (/^[A-Za-z0-9_$]+$/.test(ident)) {
            trackedVars.add(ident);
          }
        }
      }

      for (const varName of trackedVars) {
        const assignRe = new RegExp(
          `(?<![.\\w$])${varName}(?:\\.[A-Za-z0-9_$]+|\\[[^\\]]+\\])+\\s*(?:[+\\-*/]|\\?\\?|\\|\\||&&)?=(?!=)|(?<![.\\w$])${varName}(?:\\.[A-Za-z0-9_$]+|\\[[^\\]]+\\])+\\s*(?:\\+\\+|--)|\\bdelete\\s+${varName}\\.|Object\\.assign\\(\\s*${varName}\\b`
        );
        const arrayMutateRe = new RegExp(
          `(?<![.\\w$])${varName}(?:\\.(?:calendarSources|workspaces|googleAccounts|microsoftAccounts|categorySettings|linkedNoteTemplatesPresets|hiddenDays|moduleOrder|daysOfWeek|profiles))?\\.(?:push|splice|pop|shift|unshift|sort|reverse|fill)\\(`
        );
        if (assignRe.test(content) || arrayMutateRe.test(content)) {
          violations.push(`${rel} (alias "${varName}")`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
