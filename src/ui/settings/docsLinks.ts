/**
 * @file docsLinks.ts
 * @brief Shared helpers for adding documentation links to settings descriptions.
 * @license See LICENSE.md
 */

import { t } from '../../features/i18n/i18n';
import {
  createLinksFragment,
  createMarkdownLinksFragment,
  LinkItem,
  linkItemsToSegments
} from './linkTextFragments';

export interface DocsLink {
  text: string;
  path: string;
}

const DOCS_ROOT = 'https://obsidian-full-calendar-remastered.github.io/plugin-full-calendar/';

export function toDocsUrl(path: string): string {
  const cleaned = path.replace(/^\/+/, '');
  const match = cleaned.match(/^([^#?]+)(.*)$/);
  if (!match) {
    return DOCS_ROOT;
  }
  const [, rawPagePath, suffix] = match;
  if (!rawPagePath || rawPagePath.endsWith('/') || /\.[\w-]+$/.test(rawPagePath)) {
    return `${DOCS_ROOT}${cleaned}`;
  }
  return `${DOCS_ROOT}${rawPagePath}/${suffix}`;
}

function newDocumentFragment(): DocumentFragment {
  return typeof createFragment === 'function'
    ? createFragment()
    : document.createDocumentFragment();
}

export function createDocsLinksFragment(
  links: DocsLink[],
  prefix = t('global.learnMore')
): DocumentFragment {
  if (links.length === 0) {
    return newDocumentFragment();
  }

  const fragment = newDocumentFragment();
  fragment.append(prefix, ' ');

  const linkItems: LinkItem[] = links.map(link => ({
    text: link.text,
    href: toDocsUrl(link.path)
  }));

  fragment.append(createLinksFragment(linkItemsToSegments(linkItems), { betweenLinksText: ' | ' }));
  return fragment;
}

export function createDescWithDocs(description: string, links: DocsLink[]): DocumentFragment {
  const fragment = newDocumentFragment();
  fragment.append(createMarkdownLinksFragment(description));
  if (links.length > 0) {
    fragment.append(' ');
    fragment.append(createDocsLinksFragment(links));
  }
  return fragment;
}
