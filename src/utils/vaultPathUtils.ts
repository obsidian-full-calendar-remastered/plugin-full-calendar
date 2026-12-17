import { TFile } from 'obsidian';

/**
 * Normalizes a vault path by trimming, unifying slashes, collapsing repeated slashes,
 * and stripping leading `./` or `/` and trailing `/`.
 */
export function normalizeVaultPath(filePath: string): string {
  return filePath
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/^(?:\.\/|\/)+/, '')
    .replace(/\/+$/, '');
}

/**
 * Normalizes a folder path into a slash-delimited prefix without leading or trailing slashes.
 * Returns an empty string for root paths ('', '/', '.').
 */
export function normalizeFolderPrefix(folderPath: string): string {
  const normalized = normalizeVaultPath(folderPath);
  if (!normalized || normalized === '.') {
    return '';
  }
  return normalized;
}

/**
 * Returns true if `targetPath` equals or resides inside `folderPath`.
 */
export function isPathInFolder(targetPath: string, folderPath: string): boolean {
  const prefix = normalizeFolderPrefix(folderPath);
  if (!prefix) {
    return true;
  }
  const normalizedTarget = normalizeVaultPath(targetPath);
  return normalizedTarget === prefix || normalizedTarget.startsWith(`${prefix}/`);
}

/**
 * Returns true if `file` is a Markdown TFile (including mock TFiles with `.md` path).
 */
export function isMarkdownFile(file: unknown): file is TFile {
  return (
    file instanceof TFile &&
    (file.extension === 'md' ||
      (!file.extension && typeof file.path === 'string' && file.path.toLowerCase().endsWith('.md')))
  );
}

/**
 * Recursively collects all Markdown TFiles under a folder node.
 */
export function collectMarkdownFilesInFolder(
  folder: { children?: unknown[] },
  out: TFile[] = []
): TFile[] {
  const children = folder.children;
  if (!Array.isArray(children)) {
    return out;
  }
  for (const child of children) {
    if (isMarkdownFile(child)) {
      out.push(child);
    } else if (child && typeof child === 'object' && 'children' in child) {
      collectMarkdownFilesInFolder(child as { children?: unknown[] }, out);
    }
  }
  return out;
}
