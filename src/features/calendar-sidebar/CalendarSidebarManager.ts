import { Component, setIcon } from 'obsidian';
import { t } from '../i18n/i18n';
import FullCalendarPlugin from '../../main';
import { SidebarContext } from './types';
import { SidebarStateStore } from './SidebarStateStore';
import { SidebarResizer } from './SidebarResizer';
import { SidebarModuleRegistry } from './modules/SidebarModuleRegistry';
import './styles/calendar-sidebar.css';

export interface CalendarSidebarManagerOptions {
  plugin: FullCalendarPlugin;
  shellEl: HTMLElement;
  calendarEl: HTMLElement;
  calendarApi: () => import('@fullcalendar/core').Calendar | null;
  triggerResize: () => void;
  gotoDate: (date: Date) => void;
  getActiveDate: () => Date;
}

export const COMPACT_SHELL_BREAKPOINT = 600;
const MIN_CALENDAR_WIDTH_BESIDE_COCKPIT = 310;

export class CalendarSidebarManager extends Component {
  private plugin: FullCalendarPlugin;
  private shellEl: HTMLElement;
  private calendarEl: HTMLElement;
  private options: CalendarSidebarManagerOptions;

  private sidebarEl!: HTMLElement;
  private expandTabEl!: HTMLElement;
  private scrollContainerEl!: HTMLElement;
  private sidebarContext!: SidebarContext;
  private mountState: 'unmounted' | 'mounting' | 'mounted' = 'unmounted';
  private isUnloaded = false;
  private pendingCacheUpdateRaf: number | null = null;
  private hasDeferredCacheUpdate = false;
  private deferredDate: Date | null = null;
  private deferredDateRange: { start: Date; end: Date } | null = null;
  private backdropEl!: HTMLElement;
  private resizer!: SidebarResizer;
  private resizeObserver: ResizeObserver | null = null;
  private store: SidebarStateStore;
  private registry: SidebarModuleRegistry;

  private isCollapsed = false;
  private isCompactShell = false;
  private pendingResizeRaf: number | null = null;
  private onKeyDownBound: ((ev: KeyboardEvent) => void) | null = null;

  constructor(options: CalendarSidebarManagerOptions) {
    super();
    this.options = options;
    this.plugin = options.plugin;
    this.shellEl = options.shellEl;
    this.calendarEl = options.calendarEl;

    this.store = new SidebarStateStore();
    this.registry = new SidebarModuleRegistry(this.store);
  }

  private measureShellWidth(): number {
    return this.shellEl.getBoundingClientRect().width || this.shellEl.clientWidth;
  }

  private getCompactBreakpoint(): number {
    return Math.max(
      COMPACT_SHELL_BREAKPOINT,
      this.store.getSettings().width + MIN_CALENDAR_WIDTH_BESIDE_COCKPIT
    );
  }

  public onload(): void {
    const config = this.store.getSettings();

    // Set initial width CSS variable
    this.shellEl.style.setProperty('--sidebar-width', `${config.width}px`);

    // Create sidebar container before calendarEl
    this.sidebarEl = createDiv({ cls: 'ofc-calendar-sidebar' });
    this.shellEl.insertBefore(this.sidebarEl, this.calendarEl);

    // Build Top Bar
    this.renderTopBar();

    // Scroll container for module cards
    this.scrollContainerEl = this.sidebarEl.createDiv({ cls: 'ofc-sidebar-scroll-container' });

    // Backdrop for compact overlay mode
    this.backdropEl = this.shellEl.createDiv({ cls: 'ofc-sidebar-backdrop is-hidden' });
    this.backdropEl.addEventListener('click', () => {
      this.setCollapsed(true);
    });

    // Expand tab (visible when collapsed)
    this.expandTabEl = this.shellEl.createDiv({ cls: 'ofc-sidebar-expand-tab is-hidden' });
    this.expandTabEl.setAttribute('title', t('ui.sidebar.expandCockpit'));
    this.expandTabEl.setAttribute('aria-label', t('ui.sidebar.expandCockpit'));
    setIcon(this.expandTabEl, 'chevron-right');
    this.expandTabEl.addEventListener('click', () => {
      this.setCollapsed(false);
    });

    // Create Resizer
    this.resizer = new SidebarResizer({
      shellEl: this.shellEl,
      sidebarEl: this.sidebarEl,
      store: this.store,
      onResize: width => {
        this.shellEl.style.setProperty('--sidebar-width', `${width}px`);
      },
      onResizeEnd: () => {
        this.syncCompactMode();
        this.options.triggerResize();
      },
      onDoubleClick: () => {
        this.toggleCollapse();
      }
    });
    this.shellEl.insertBefore(this.resizer.getElement(), this.calendarEl);

    // Prepare Context (mount modules lazily only when expanded)
    this.sidebarContext = {
      plugin: this.plugin,
      parentComponent: this,
      calendarApi: this.options.calendarApi,
      sidebarContainerEl: this.sidebarEl,
      triggerResize: this.options.triggerResize,
      gotoDate: this.options.gotoDate,
      getActiveDate: this.options.getActiveDate
    };

    // Detect compact panes (e.g. calendar placed in Obsidian left/right sidebar)
    const initialWidth = this.measureShellWidth();
    this.isCompactShell = initialWidth > 0 && initialWidth < this.getCompactBreakpoint();
    this.shellEl.toggleClass('is-compact-shell', this.isCompactShell);

    // Auto-collapse in compact panes without overwriting the user's desktop preference
    this.applyCollapsedState(this.isCompactShell ? true : config.isCollapsed, false);

    this.onKeyDownBound = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !ev.defaultPrevented && this.isCompactShell && !this.isCollapsed) {
        if (this.shellEl.ownerDocument.querySelector('.modal-container')) {
          return;
        }
        this.setCollapsed(true);
      }
    };
    this.shellEl.ownerDocument.addEventListener('keydown', this.onKeyDownBound);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.syncCompactMode();
      });
      this.resizeObserver.observe(this.shellEl);
    }
  }

  private isHiddenInBackgroundLeaf(): boolean {
    if (!this.shellEl.isConnected) {
      return false;
    }
    const ownerWin = this.shellEl.ownerDocument.defaultView ?? window;
    let current: HTMLElement | null = this.shellEl;
    while (current) {
      if (
        current.classList.contains('mod-hidden') ||
        current.style.display === 'none' ||
        ownerWin.getComputedStyle(current).display === 'none'
      ) {
        return true;
      }
      if (current.classList.contains('workspace-leaf')) {
        break;
      }
      current = current.parentElement;
    }
    return false;
  }

  private syncCompactMode(): void {
    const width = this.measureShellWidth();
    if (width <= 0) {
      return;
    }

    const shouldBeCompact = width < this.getCompactBreakpoint();
    if (shouldBeCompact === this.isCompactShell) {
      if (!this.isCollapsed && this.mountState === 'unmounted') {
        this.ensureModulesMounted();
      }
      return;
    }

    this.isCompactShell = shouldBeCompact;
    this.shellEl.toggleClass('is-compact-shell', shouldBeCompact);
    this.applyCollapsedState(shouldBeCompact ? true : this.store.getSettings().isCollapsed, true);
  }

  private renderTopBar(): void {
    const topBar = this.sidebarEl.createDiv({ cls: 'ofc-sidebar-top-bar' });

    const brand = topBar.createDiv({ cls: 'ofc-sidebar-brand' });
    const brandIcon = brand.createSpan({ cls: 'ofc-sidebar-section-icon' });
    setIcon(brandIcon, 'layout-sidebar-left');
    brand.createSpan({ text: t('ui.sidebar.cockpit') });

    const actions = topBar.createDiv({ cls: 'ofc-sidebar-top-actions' });

    // 1. Toggle all sections (Expand/Collapse all)
    const toggleAllBtn = actions.createEl('button', {
      cls: 'ofc-sidebar-icon-btn ofc-sidebar-toggle-all-btn',
      attr: {
        'aria-label': t('ui.sidebar.collapseAllSections'),
        title: t('ui.sidebar.collapseAllSections')
      }
    });
    setIcon(toggleAllBtn, 'chevrons-up-down');
    toggleAllBtn.addEventListener('click', () => {
      const allCollapsed = this.registry.areAllCollapsed();
      this.registry.setAllCollapsed(!allCollapsed);
      const nextLabel = allCollapsed
        ? t('ui.sidebar.collapseAllSections')
        : t('ui.sidebar.expandAllSections');
      toggleAllBtn.setAttribute('aria-label', nextLabel);
      toggleAllBtn.setAttribute('title', nextLabel);
    });

    // 2. Refresh cockpit data
    const refreshBtn = actions.createEl('button', {
      cls: 'ofc-sidebar-icon-btn ofc-sidebar-refresh-btn',
      attr: { 'aria-label': 'Refresh cockpit', title: 'Refresh cockpit' }
    });
    setIcon(refreshBtn, 'refresh-cw');
    refreshBtn.addEventListener('click', () => {
      refreshBtn.addClass('is-spinning');
      this.notifyCacheUpdate(true);
      window.setTimeout(() => {
        refreshBtn.removeClass('is-spinning');
      }, 500);
    });

    // 3. Collapse Cockpit sidebar
    const collapseBtn = actions.createEl('button', {
      cls: 'ofc-sidebar-icon-btn ofc-sidebar-collapse-btn',
      attr: {
        'aria-label': 'Collapse cockpit (double-click border to toggle)',
        title: 'Collapse cockpit (double-click border to toggle)'
      }
    });
    setIcon(collapseBtn, 'panel-left-close');
    collapseBtn.addEventListener('click', () => {
      this.setCollapsed(true);
    });
  }

  public toggleCollapse(): void {
    this.setCollapsed(!this.isCollapsed);
  }

  public isCollapsedState(): boolean {
    return this.isCollapsed;
  }

  public setCollapsed(collapsed: boolean, notify = true): void {
    if (!this.isCompactShell) {
      this.store.setCollapsed(collapsed);
    }
    this.applyCollapsedState(collapsed, notify);
  }

  private ensureModulesMounted(): void {
    if (
      this.isUnloaded ||
      this.mountState !== 'unmounted' ||
      !this.scrollContainerEl ||
      !this.sidebarContext
    ) {
      return;
    }
    if (this.measureShellWidth() === 0 && this.isHiddenInBackgroundLeaf()) {
      return;
    }
    // Modules read live date & cache inside mount(); only replay updates arriving mid-mount.
    this.deferredDate = null;
    this.hasDeferredCacheUpdate = false;
    this.mountState = 'mounting';
    void this.registry.mountAll(this.scrollContainerEl, this.sidebarContext).then(() => {
      if (this.isUnloaded) {
        return;
      }
      this.mountState = 'mounted';
      if (!this.isCollapsed) {
        this.flushDeferredNotifications();
      }
    });
  }

  private flushDeferredNotifications(): void {
    if (this.mountState !== 'mounted' || this.isCollapsed || this.isUnloaded) {
      return;
    }
    if (this.deferredDate) {
      const d = this.deferredDate;
      this.deferredDate = null;
      this.registry.notifyDateChange(d);
    }
    if (this.deferredDateRange) {
      const r = this.deferredDateRange;
      this.deferredDateRange = null;
      this.registry.notifyDateRangeChange(r);
    }
    if (this.hasDeferredCacheUpdate) {
      this.hasDeferredCacheUpdate = false;
      this.notifyCacheUpdate();
    }
  }

  private applyCollapsedState(collapsed: boolean, notify: boolean): void {
    this.isCollapsed = collapsed;
    this.sidebarEl.toggleClass('is-collapsed', collapsed);
    this.expandTabEl.toggleClass('is-hidden', !collapsed);
    this.shellEl.toggleClass('is-sidebar-collapsed', collapsed);
    this.backdropEl.toggleClass('is-hidden', collapsed || !this.isCompactShell);

    if (!collapsed) {
      this.ensureModulesMounted();
      this.flushDeferredNotifications();
    }

    if (notify) {
      if (this.pendingResizeRaf !== null) {
        window.cancelAnimationFrame(this.pendingResizeRaf);
      }
      this.pendingResizeRaf = window.requestAnimationFrame(() => {
        this.pendingResizeRaf = null;
        this.options.triggerResize();
      });
    }
  }

  public notifyDateChange(date: Date): void {
    if (this.isCollapsed || this.mountState !== 'mounted') {
      this.deferredDate = date;
      return;
    }
    this.registry.notifyDateChange(date);
  }

  public notifyDateRangeChange(range: { start: Date; end: Date }): void {
    if (this.isCollapsed || this.mountState !== 'mounted') {
      this.deferredDateRange = range;
      return;
    }
    this.registry.notifyDateRangeChange(range);
  }

  public notifyCacheUpdate(immediate = false): void {
    if (this.isUnloaded) {
      return;
    }
    if (this.isCollapsed || this.mountState !== 'mounted') {
      this.hasDeferredCacheUpdate = true;
      return;
    }
    if (immediate) {
      if (this.pendingCacheUpdateRaf !== null) {
        window.cancelAnimationFrame(this.pendingCacheUpdateRaf);
        this.pendingCacheUpdateRaf = null;
      }
      this.registry.notifyCacheUpdate();
      return;
    }
    if (this.pendingCacheUpdateRaf !== null) {
      return;
    }
    this.pendingCacheUpdateRaf = window.requestAnimationFrame(() => {
      this.pendingCacheUpdateRaf = null;
      if (this.isUnloaded || this.mountState !== 'mounted') {
        return;
      }
      if (this.isCollapsed) {
        this.hasDeferredCacheUpdate = true;
        return;
      }
      this.registry.notifyCacheUpdate();
    });
  }

  public onunload(): void {
    this.isUnloaded = true;
    this.mountState = 'unmounted';
    if (this.pendingCacheUpdateRaf !== null) {
      window.cancelAnimationFrame(this.pendingCacheUpdateRaf);
      this.pendingCacheUpdateRaf = null;
    }
    if (this.pendingResizeRaf !== null) {
      window.cancelAnimationFrame(this.pendingResizeRaf);
      this.pendingResizeRaf = null;
    }
    if (this.onKeyDownBound) {
      this.shellEl.ownerDocument.removeEventListener('keydown', this.onKeyDownBound);
      this.onKeyDownBound = null;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.registry.destroyAll();
    this.resizer.destroy();
    this.store.destroy();
    this.backdropEl.remove();
    this.expandTabEl.remove();
    this.sidebarEl.remove();
    this.shellEl.removeClass('is-compact-shell');
    this.shellEl.removeClass('is-sidebar-collapsed');
  }
}
