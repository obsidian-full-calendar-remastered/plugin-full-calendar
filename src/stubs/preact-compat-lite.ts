/**
 * @file preact-compat-lite.ts
 * @brief Lightweight React-to-Preact compatibility shim without Suspense/lazy/PureComponent/Server bloat.
 *
 * @license See LICENSE.md
 */

import {
  Component,
  Fragment,
  cloneElement,
  createContext,
  createElement,
  createRef,
  isValidElement,
  options,
  render as preactRender,
  toChildArray,
  type ComponentChildren,
  type ComponentType,
  type FunctionComponent,
  type Ref,
  type VNode
} from 'preact';
import * as hooks from 'preact/hooks';

export {
  Component,
  Fragment,
  Fragment as StrictMode,
  cloneElement,
  createContext,
  createElement,
  createRef,
  isValidElement
};

export const {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useMemo,
  useCallback,
  useContext,
  useId,
  useReducer
} = hooks;

const REACT_ELEMENT_TYPE =
  (typeof Symbol !== 'undefined' && Symbol.for && Symbol.for('react.element')) || 60103;
const CAMEL_PROP_RE =
  /^(?:accent|alignment|arabic|baseline|cap|clip(?!PathU)|color|dominant|fill|flood|font|glyph(?!R)|horiz|image(!S)|letter|lighting|marker(?!H|W|U)|overline|paint|pointer|shape|stop|strikethrough|stroke|text(?!L)|transform|underline|unicode|units|v|vector|vert|word|writing|x(?!C))[A-Z]/;
const DOM_EVENT_RE = /^on(Ani|Tra|Tou|BeforeInp|Compo)/;
const UPPER_OR_NUM_RE = /[A-Z0-9]/g;
const CHECK_OR_RADIO_RE = /fil|che|rad/;

type AnyRecord = Record<string, unknown>;
type OptionsInternal = typeof options & {
  __b?: (vnode: VNode) => void;
  event?: (e: Event) => Event;
  vnode?: (vnode: VNode) => void;
  diffed?: (vnode: VNode) => void;
};
const opts = options as OptionsInternal;
const isNil = (v: unknown): v is null | undefined => v === null || v === undefined;
const toStr = (v: unknown): string =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';

const prevEvent = opts.event?.bind(opts);
opts.event = (e: Event): Event => {
  const ev = (prevEvent ? prevEvent(e) : e) as Event & {
    persist?: () => void;
    isPropagationStopped?: () => boolean;
    isDefaultPrevented?: () => boolean;
    nativeEvent?: Event;
  };
  let stopped = false;
  const origStop = ev.stopPropagation?.bind(ev);
  ev.stopPropagation = () => {
    stopped = true;
    origStop?.();
  };
  ev.persist = () => {};
  ev.isPropagationStopped = () => stopped;
  ev.isDefaultPrevented = () => ev.defaultPrevented;
  ev.nativeEvent = ev;
  return ev;
};

const prevVnode = opts.vnode?.bind(opts);
opts.vnode = (vnode: VNode): void => {
  if (typeof vnode.type === 'string') {
    const props = vnode.props as AnyRecord;
    const tag = vnode.type;
    const out: AnyRecord = {};
    const isStandardEl = tag.indexOf('-') === -1;
    for (const key in props) {
      let val = props[key];
      if (
        (key === 'value' && 'defaultValue' in props && isNil(val)) ||
        (typeof document !== 'undefined' && key === 'children' && tag === 'noscript') ||
        key === 'class' ||
        key === 'className'
      ) {
        continue;
      }
      let nextKey = key;
      const lower = key.toLowerCase();
      if (key === 'defaultValue' && 'value' in props && isNil(props.value)) {
        nextKey = 'value';
      } else if (key === 'download' && val === true) {
        val = '';
      } else if (lower === 'translate' && val === 'no') {
        val = false;
      } else if (lower[0] === 'o' && lower[1] === 'n') {
        if (lower === 'ondoubleclick') nextKey = 'ondblclick';
        else if (
          lower === 'onchange' &&
          (tag === 'input' || tag === 'textarea') &&
          !CHECK_OR_RADIO_RE.test(toStr(props.type))
        ) {
          nextKey = 'oninput';
        } else if (lower === 'onfocus') nextKey = 'onfocusin';
        else if (lower === 'onblur') nextKey = 'onfocusout';
        else if (DOM_EVENT_RE.test(key)) nextKey = lower;
      } else if (isStandardEl && CAMEL_PROP_RE.test(key)) {
        nextKey = key.replace(UPPER_OR_NUM_RE, '-$&').toLowerCase();
      } else if (val === null) {
        val = undefined;
      }
      if (nextKey === 'oninput' && out.oninput) {
        nextKey = 'oninputCapture';
      }
      out[nextKey] = val;
    }
    if (tag === 'select') {
      const children = toChildArray(props.children as ComponentChildren);
      const syncSelected = (selVal: unknown) => {
        for (const ch of children) {
          if (ch && typeof ch === 'object' && 'props' in ch) {
            const chProps = ch.props as AnyRecord;
            chProps.selected = out.multiple
              ? Array.isArray(selVal) && selVal.indexOf(chProps.value) !== -1
              : selVal === chProps.value;
          }
        }
      };
      if (out.multiple && Array.isArray(out.value)) {
        syncSelected(out.value);
        out.value = undefined;
      } else if (!isNil(out.defaultValue)) {
        syncSelected(out.defaultValue);
        out.value = undefined;
      }
    }
    if (props.class && !props.className) {
      out.class = props.class;
      Object.defineProperty(out, 'className', {
        configurable: true,
        get() {
          return (this as AnyRecord).class;
        }
      });
    } else if (props.className) {
      out.class = props.className;
      out.className = props.className;
    }
    vnode.props = out as typeof vnode.props;
  }
  (vnode as VNode & { $$typeof?: unknown }).$$typeof = REACT_ELEMENT_TYPE;
  prevVnode?.(vnode);
};

const prevDiffed = opts.diffed?.bind(opts);
opts.diffed = (vnode: VNode): void => {
  prevDiffed?.(vnode);
  const props = vnode.props as AnyRecord;
  const dom = (vnode as VNode & { __e?: HTMLTextAreaElement }).__e;
  if (!isNil(dom) && vnode.type === 'textarea' && 'value' in props && props.value !== dom.value) {
    dom.value = isNil(props.value) ? '' : toStr(props.value);
  }
};

export function render(
  vnode: ComponentChildren,
  container: Element | Document | ShadowRoot | DocumentFragment,
  callback?: () => void
): unknown {
  const c = container as Element & { __k?: unknown };
  if (isNil(c.__k)) c.textContent = '';
  preactRender(vnode, container);
  if (typeof callback === 'function') callback();
  return vnode && typeof vnode === 'object' && '__c' in vnode
    ? (vnode as { __c?: unknown }).__c
    : null;
}

export function unmountComponentAtNode(container: Element): boolean {
  const c = container as Element & { __k?: unknown };
  if (c.__k) {
    preactRender(null, container);
    return true;
  }
  return false;
}

interface PortalProps {
  __v: ComponentChildren;
  h: Element;
}

class Portal extends Component<PortalProps> {
  private v: Element | null = null;
  private h: Element | null = null;

  componentWillUnmount(): void {
    if (this.v) {
      preactRender(null, this.v);
      this.v = null;
    }
    this.h = null;
  }

  render(props: PortalProps): null {
    const target = props.h;
    if (this.h && this.h !== target) {
      this.componentWillUnmount();
    }
    if (!this.v) {
      let cur: unknown = (this as unknown as { __v?: { __m?: unknown; __?: unknown } }).__v;
      while (
        !isNil(cur) &&
        !(cur as { __m?: unknown }).__m &&
        !isNil((cur as { __?: unknown }).__)
      ) {
        cur = (cur as { __?: unknown }).__;
      }
      this.h = target;
      const childrenNodes: Node[] = [];
      const host = target;
      this.v = {
        nodeType: 1,
        parentNode: host,
        childNodes: childrenNodes,
        __k: { __m: (cur as { __m?: unknown } | null)?.__m },
        contains: () => true,
        namespaceURI: host.namespaceURI,
        insertBefore(node: Node, refNode: Node | null) {
          childrenNodes.push(node);
          return host.insertBefore(node, refNode);
        },
        removeChild(node: Node) {
          const idx = childrenNodes.indexOf(node);
          if (idx !== -1) childrenNodes.splice(idx, 1);
          return host.removeChild(node);
        }
      } as unknown as Element;
    }
    preactRender(createElement(Fragment, null, props.__v), this.v);
    return null;
  }
}

export function createPortal(vnode: ComponentChildren, container: Element): VNode {
  return createElement(Portal as unknown as FunctionComponent<PortalProps>, {
    __v: vnode,
    h: container
  }) as unknown as VNode;
}

export function forwardRef<T, P = Record<string, unknown>>(
  fn: (props: P, ref: Ref<T>) => ComponentChildren
): FunctionComponent<P & { ref?: Ref<T> }> {
  const Forwarded: FunctionComponent<P & { ref?: Ref<T> }> = props => {
    const { ref, ...rest } = props;
    return fn(rest as P, (ref ?? null) as Ref<T>);
  };
  return Forwarded;
}

export function memo<P extends Record<string, unknown>>(comp: ComponentType<P>): ComponentType<P> {
  return comp;
}

const mapChildren = <T>(
  children: ComponentChildren,
  fn: (child: ReturnType<typeof toChildArray>[number], idx: number) => T
) => (isNil(children) ? null : toChildArray(children).map(fn));

export const Children = {
  map: mapChildren,
  forEach: mapChildren,
  count: (children: ComponentChildren) => (children ? toChildArray(children).length : 0),
  only: (children: ComponentChildren) => {
    const arr = toChildArray(children);
    if (arr.length !== 1) throw new Error('Children.only');
    return arr[0];
  },
  toArray: toChildArray
};

const compatDefault = {
  Component,
  Fragment,
  StrictMode: Fragment,
  Children,
  cloneElement,
  createContext,
  createElement,
  createPortal,
  createRef,
  forwardRef,
  isValidElement,
  memo,
  render,
  unmountComponentAtNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState
};

export default compatDefault;
