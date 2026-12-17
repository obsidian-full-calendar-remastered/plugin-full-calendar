import { SidebarStateStore } from './SidebarStateStore';
import { t } from '../i18n/i18n';

export interface SidebarResizerOptions {
  shellEl: HTMLElement;
  sidebarEl: HTMLElement;
  store: SidebarStateStore;
  onResize: (width: number) => void;
  onResizeEnd: (width: number) => void;
  onDoubleClick: () => void;
  minWidth?: number;
  maxWidth?: number;
}

export class SidebarResizer {
  private resizerEl: HTMLElement;
  private shellEl: HTMLElement;
  private sidebarEl: HTMLElement;
  private store: SidebarStateStore;
  private onResize: (width: number) => void;
  private onResizeEnd: (width: number) => void;
  private onDoubleClick: () => void;
  private minWidth: number;
  private maxWidth: number;

  private isDragging = false;
  private startX = 0;
  private startWidth = 0;
  private currentWidth = 0;

  private boundPointerMove: (e: PointerEvent) => void;
  private boundPointerUp: (e: PointerEvent) => void;

  constructor(options: SidebarResizerOptions) {
    this.shellEl = options.shellEl;
    this.sidebarEl = options.sidebarEl;
    this.store = options.store;
    this.onResize = options.onResize;
    this.onResizeEnd = options.onResizeEnd;
    this.onDoubleClick = options.onDoubleClick;
    this.minWidth = options.minWidth ?? 200;
    this.maxWidth = options.maxWidth ?? 520;

    this.resizerEl = createDiv({ cls: 'ofc-calendar-sidebar-resizer' });
    this.resizerEl.setAttribute('role', 'separator');
    this.resizerEl.setAttribute('aria-orientation', 'vertical');
    this.resizerEl.setAttribute('title', t('ui.sidebar.resizerTitle'));
    this.resizerEl.createDiv({ cls: 'ofc-resizer-handle' });

    this.boundPointerMove = this.handlePointerMove.bind(this);
    this.boundPointerUp = this.handlePointerUp.bind(this);

    this.resizerEl.addEventListener('pointerdown', this.handlePointerDown.bind(this));
    this.resizerEl.addEventListener('dblclick', (e: MouseEvent) => {
      e.preventDefault();
      this.onDoubleClick();
    });
  }

  public getElement(): HTMLElement {
    return this.resizerEl;
  }

  private getOwnerDocument(): Document {
    return this.shellEl.ownerDocument;
  }

  private getOwnerWindow(): Window {
    return this.getOwnerDocument().defaultView ?? window;
  }

  private handlePointerDown(e: PointerEvent): void {
    if (e.button !== 0) return; // Only primary mouse button
    e.preventDefault();

    this.isDragging = true;
    this.startX = e.clientX;
    this.startWidth = this.sidebarEl.getBoundingClientRect().width;
    this.currentWidth = this.startWidth;

    const ownerDoc = this.getOwnerDocument();
    const ownerWin = this.getOwnerWindow();
    this.resizerEl.setPointerCapture(e.pointerId);
    ownerDoc.body.addClass('ofc-sidebar-is-resizing');

    ownerWin.addEventListener('pointermove', this.boundPointerMove);
    ownerWin.addEventListener('pointerup', this.boundPointerUp);
    ownerWin.addEventListener('pointercancel', this.boundPointerUp);
  }

  private handlePointerMove(e: PointerEvent): void {
    if (!this.isDragging) return;

    const shellWidth = this.shellEl.getBoundingClientRect().width || this.shellEl.clientWidth;
    const dynamicMax =
      shellWidth > 0
        ? Math.max(this.minWidth, Math.min(this.maxWidth, shellWidth - 310))
        : this.maxWidth;
    const deltaX = e.clientX - this.startX;
    const nextWidth = Math.max(this.minWidth, Math.min(dynamicMax, this.startWidth + deltaX));

    this.currentWidth = nextWidth;
    this.onResize(nextWidth);
  }

  private handlePointerUp(e: PointerEvent): void {
    if (!this.isDragging) return;

    this.isDragging = false;
    try {
      this.resizerEl.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore capture release error if already released
    }

    const ownerDoc = this.getOwnerDocument();
    const ownerWin = this.getOwnerWindow();
    ownerDoc.body.removeClass('ofc-sidebar-is-resizing');
    ownerWin.removeEventListener('pointermove', this.boundPointerMove);
    ownerWin.removeEventListener('pointerup', this.boundPointerUp);
    ownerWin.removeEventListener('pointercancel', this.boundPointerUp);

    this.store.setWidth(this.currentWidth);
    this.onResizeEnd(this.currentWidth);
  }

  public destroy(): void {
    const ownerDoc = this.getOwnerDocument();
    const ownerWin = this.getOwnerWindow();
    ownerDoc.body.removeClass('ofc-sidebar-is-resizing');
    ownerWin.removeEventListener('pointermove', this.boundPointerMove);
    ownerWin.removeEventListener('pointerup', this.boundPointerUp);
    ownerWin.removeEventListener('pointercancel', this.boundPointerUp);
    this.resizerEl.remove();
  }
}
