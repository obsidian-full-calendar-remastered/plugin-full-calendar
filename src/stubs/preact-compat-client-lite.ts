/**
 * @file preact-compat-client-lite.ts
 * @brief Minimal React 18 createRoot shim backed by preact-compat-lite.
 *
 * @license See LICENSE.md
 */

import type { ComponentChildren } from 'preact';
import { render, unmountComponentAtNode } from './preact-compat-lite';

export interface Root {
  render(children: ComponentChildren): void;
  unmount(): void;
}

export function createRoot(container: Element): Root {
  return {
    render(children: ComponentChildren): void {
      render(children, container);
    },
    unmount(): void {
      unmountComponentAtNode(container);
    }
  };
}

export default { createRoot };
