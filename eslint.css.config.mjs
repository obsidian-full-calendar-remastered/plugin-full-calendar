import { defineConfig } from 'eslint/config';
import css from '@eslint/css';

const obsidianCssGuardPlugin = {
  rules: {
    'no-has-selector': {
      meta: {
        type: 'suggestion',
        docs: {
          description: 'Warn against :has() selectors due to broad selector invalidation in Obsidian.'
        }
      },
      create(context) {
        return {
          'StyleSheet:exit'(node) {
            const text = context.sourceCode.text;
            const regex = /:has\s*\(/g;
            let match;
            while ((match = regex.exec(text)) !== null) {
              const loc = context.sourceCode.getLocFromIndex(match.index);
              context.report({
                node,
                loc: { start: loc, end: { line: loc.line, column: loc.column + match[0].length } },
                message:
                  'Avoid :has() — it can cause significant performance issues due to broad selector invalidation.'
              });
            }
          }
        };
      }
    },
    'no-multicolumn-gap': {
      meta: {
        type: 'suggestion',
        docs: {
          description: 'Prefer gap over column-gap to avoid partial multicolumn compatibility warnings.'
        }
      },
      create(context) {
        return {
          Declaration(node) {
            if (node.property && node.property.toLowerCase() === 'column-gap') {
              context.report({
                node,
                message:
                  'Avoid column-gap (flagged as partial multicolumn support in Obsidian 1.11.4); use gap instead.'
              });
            }
          }
        };
      }
    }
  }
};

export default defineConfig([
  {
    files: ['src/**/*.css'],
    plugins: {
      css,
      'obsidian-css': obsidianCssGuardPlugin
    },
    language: 'css/css',
    languageOptions: {
      tolerant: true
    },
    extends: ['css/recommended'],
    rules: {
      // Obsidian CSS variables are defined by the host app/theme and are not local declarations.
      'css/no-invalid-properties': 'off',
      'css/no-important': 'warn',
      'css/use-baseline': 'warn',
      'obsidian-css/no-has-selector': 'warn',
      'obsidian-css/no-multicolumn-gap': 'warn'
    }
  }
]);
