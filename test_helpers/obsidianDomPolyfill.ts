/**
 * @file obsidianDomPolyfill.ts
 * @brief Jest jsdom polyfill for Obsidian's global and prototype DOM helper methods.
 *
 * Keeps runtime source files using Obsidian's native DOM helpers (`createEl`,
 * `createDiv`, `createSpan`, `createSvg`, `createFragment`, etc.) without
 * requiring `document.createElement` fallbacks in plugin code.
 */

interface PolyfillDomElementInfo {
  cls?: string | string[];
  text?: string | DocumentFragment;
  attr?: Record<string, string | number | boolean | null | undefined>;
  title?: string;
  parent?: Node;
  value?: string;
  type?: string;
  href?: string;
  placeholder?: string;
  prepend?: boolean;
}

interface PolyfillSvgElementInfo {
  cls?: string | string[];
  attr?: Record<string, string | number | boolean | null | undefined>;
  parent?: Node;
  prepend?: boolean;
}

function attachToParent(el: Node, parent: Node, prepend?: boolean): void {
  if (prepend && parent.firstChild) {
    parent.insertBefore(el, parent.firstChild);
  } else {
    parent.appendChild(el);
  }
}

function applyDomInfo(el: HTMLElement, o?: PolyfillDomElementInfo | string): void {
  if (typeof o === 'string') {
    if (o) {
      el.className = o;
    }
    return;
  }
  if (!o || typeof o !== 'object') {
    return;
  }
  if (o.cls) {
    const cls = Array.isArray(o.cls) ? o.cls.filter(Boolean).join(' ') : o.cls;
    if (cls) {
      el.className = cls;
    }
  }
  if (o.text !== undefined) {
    if (typeof o.text === 'string') {
      el.textContent = o.text;
    } else {
      el.appendChild(o.text);
    }
  }
  if (o.title !== undefined) {
    el.title = o.title;
  }
  if (o.value !== undefined) {
    (el as HTMLInputElement).value = o.value;
  }
  if (o.type !== undefined) {
    (el as HTMLInputElement).type = o.type;
  }
  if (o.href !== undefined) {
    el.setAttribute('href', o.href);
  }
  if (o.placeholder !== undefined) {
    (el as HTMLInputElement).placeholder = o.placeholder;
  }
  if (o.attr) {
    for (const [k, v] of Object.entries(o.attr)) {
      if (v !== null && v !== undefined) {
        el.setAttribute(k, String(v));
      }
    }
  }
}

function applySvgInfo(el: SVGElement, o?: PolyfillSvgElementInfo | string): void {
  if (typeof o === 'string') {
    if (o) {
      el.setAttribute('class', o);
    }
    return;
  }
  if (!o || typeof o !== 'object') {
    return;
  }
  if (o.cls) {
    const cls = Array.isArray(o.cls) ? o.cls.filter(Boolean).join(' ') : o.cls;
    if (cls) {
      el.setAttribute('class', cls);
    }
  }
  if (o.attr) {
    for (const [k, v] of Object.entries(o.attr)) {
      if (v !== null && v !== undefined) {
        el.setAttribute(k, String(v));
      }
    }
  }
}

function getOwnerDocument(node: Node): Document {
  return node.nodeType === Node.DOCUMENT_NODE ? (node as Document) : (node.ownerDocument ?? document);
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const nodeProto = Node.prototype as unknown as Record<string, unknown>;

  if (typeof nodeProto.createEl !== 'function') {
    nodeProto.createEl = function createEl<K extends keyof HTMLElementTagNameMap>(
      this: Node,
      tag: K,
      o?: PolyfillDomElementInfo | string,
      callback?: (el: HTMLElementTagNameMap[K]) => void
    ): HTMLElementTagNameMap[K] {
      const el = getOwnerDocument(this).createElement(tag);
      applyDomInfo(el, o);
      callback?.(el);
      const targetParent = typeof o === 'object' && o?.parent ? o.parent : this;
      attachToParent(el, targetParent, typeof o === 'object' ? o?.prepend : undefined);
      return el;
    };
  }

  if (typeof nodeProto.createDiv !== 'function') {
    nodeProto.createDiv = function createDiv(
      this: Node,
      o?: PolyfillDomElementInfo | string,
      callback?: (el: HTMLDivElement) => void
    ): HTMLDivElement {
      return (
        this as unknown as {
          createEl: (
            tag: 'div',
            opts?: PolyfillDomElementInfo | string,
            cb?: (el: HTMLDivElement) => void
          ) => HTMLDivElement;
        }
      ).createEl('div', o, callback);
    };
  }

  if (typeof nodeProto.createSpan !== 'function') {
    nodeProto.createSpan = function createSpan(
      this: Node,
      o?: PolyfillDomElementInfo | string,
      callback?: (el: HTMLSpanElement) => void
    ): HTMLSpanElement {
      return (
        this as unknown as {
          createEl: (
            tag: 'span',
            opts?: PolyfillDomElementInfo | string,
            cb?: (el: HTMLSpanElement) => void
          ) => HTMLSpanElement;
        }
      ).createEl('span', o, callback);
    };
  }

  if (typeof nodeProto.createSvg !== 'function') {
    nodeProto.createSvg = function createSvg<K extends keyof SVGElementTagNameMap>(
      this: Node,
      tag: K,
      o?: PolyfillSvgElementInfo | string,
      callback?: (el: SVGElementTagNameMap[K]) => void
    ): SVGElementTagNameMap[K] {
      const el = getOwnerDocument(this).createElementNS('http://www.w3.org/2000/svg', tag);
      applySvgInfo(el, o);
      callback?.(el);
      const targetParent = typeof o === 'object' && o?.parent ? o.parent : this;
      attachToParent(el, targetParent, typeof o === 'object' ? o?.prepend : undefined);
      return el;
    };
  }

  if (typeof nodeProto.empty !== 'function') {
    nodeProto.empty = function empty(this: Node): void {
      while (this.firstChild) {
        this.removeChild(this.firstChild);
      }
    };
  }

  const htmlProto = HTMLElement.prototype as unknown as Record<string, unknown>;

  if (typeof htmlProto.setText !== 'function') {
    htmlProto.setText = function setText(this: HTMLElement, text: string | DocumentFragment): void {
      if (typeof text === 'string') {
        this.textContent = text;
      } else {
        this.empty();
        this.appendChild(text);
      }
    };
  }

  if (typeof htmlProto.addClass !== 'function') {
    htmlProto.addClass = function addClass(this: HTMLElement, ...classes: string[]): void {
      for (const cls of classes) {
        if (cls) {
          this.classList.add(...cls.split(/\s+/).filter(Boolean));
        }
      }
    };
  }

  if (typeof htmlProto.removeClass !== 'function') {
    htmlProto.removeClass = function removeClass(this: HTMLElement, ...classes: string[]): void {
      for (const cls of classes) {
        if (cls) {
          this.classList.remove(...cls.split(/\s+/).filter(Boolean));
        }
      }
    };
  }

  if (typeof htmlProto.toggleClass !== 'function') {
    htmlProto.toggleClass = function toggleClass(
      this: HTMLElement,
      classes: string | string[],
      value: boolean
    ): void {
      const list = Array.isArray(classes) ? classes : classes.split(/\s+/).filter(Boolean);
      for (const cls of list) {
        if (cls) {
          this.classList.toggle(cls, value);
        }
      }
    };
  }

  if (typeof htmlProto.setCssProps !== 'function') {
    htmlProto.setCssProps = function setCssProps(
      this: HTMLElement,
      props: Record<string, string>
    ): void {
      for (const [k, v] of Object.entries(props)) {
        this.style.setProperty(k, v);
      }
    };
  }

  if (typeof htmlProto.hide !== 'function') {
    htmlProto.hide = function hide(this: HTMLElement): void {
      (this as HTMLElement & { setCssProps: (props: Record<string, string>) => void }).setCssProps({
        display: 'none'
      });
    };
  }

  if (typeof htmlProto.show !== 'function') {
    htmlProto.show = function show(this: HTMLElement): void {
      (this as HTMLElement & { setCssProps: (props: Record<string, string>) => void }).setCssProps({
        display: ''
      });
    };
  }

  const globalCreateEl = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    o?: PolyfillDomElementInfo | string,
    callback?: (el: HTMLElementTagNameMap[K]) => void
  ): HTMLElementTagNameMap[K] => {
    const el = document.createElement(tag);
    applyDomInfo(el, o);
    callback?.(el);
    if (typeof o === 'object' && o?.parent) {
      attachToParent(el, o.parent, o.prepend);
    }
    return el;
  };

  const globalCreateDiv = (
    o?: PolyfillDomElementInfo | string,
    callback?: (el: HTMLDivElement) => void
  ): HTMLDivElement => globalCreateEl('div', o, callback);

  const globalCreateSpan = (
    o?: PolyfillDomElementInfo | string,
    callback?: (el: HTMLSpanElement) => void
  ): HTMLSpanElement => globalCreateEl('span', o, callback);

  const globalCreateSvg = <K extends keyof SVGElementTagNameMap>(
    tag: K,
    o?: PolyfillSvgElementInfo | string,
    callback?: (el: SVGElementTagNameMap[K]) => void
  ): SVGElementTagNameMap[K] => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    applySvgInfo(el, o);
    callback?.(el);
    if (typeof o === 'object' && o?.parent) {
      attachToParent(el, o.parent, o.prepend);
    }
    return el;
  };

  const globalCreateFragment = (callback?: (el: DocumentFragment) => void): DocumentFragment => {
    const frag = document.createDocumentFragment();
    callback?.(frag);
    return frag;
  };

  const target = window as unknown as Record<string, unknown>;
  if (typeof target.activeDocument === 'undefined') {
    target.activeDocument = document;
  }
  if (typeof target.createEl !== 'function') {
    target.createEl = globalCreateEl;
  }
  if (typeof target.createDiv !== 'function') {
    target.createDiv = globalCreateDiv;
  }
  if (typeof target.createSpan !== 'function') {
    target.createSpan = globalCreateSpan;
  }
  if (typeof target.createSvg !== 'function') {
    target.createSvg = globalCreateSvg;
  }
  if (typeof target.createFragment !== 'function') {
    target.createFragment = globalCreateFragment;
  }
}
