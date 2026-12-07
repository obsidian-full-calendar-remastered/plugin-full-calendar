import { Component, setIcon } from 'obsidian';
import FullCalendarPlugin from '../../main';
import { t } from '../i18n/i18n';
import { SidebarContext } from './types';
import { SidebarStateStore } from './SidebarStateStore';
import { SidebarResizer } from './SidebarResizer';
import { SidebarModuleRegistry } from './modules/SidebarModuleRegistry';
import './styles/calendar-sidebar.css';

export interface CalendarSidebarManagerOptions {
  plugin: FullCalendarPlugin;
  shellEl: HTMLElement;
  calendarEl: HTMLElement;
  anchorEl?: HTMLElement;
  embeddedInObsidianSidebar?: boolean;
  calendarApi: () => import('@fullcalendar/core').Calendar | null;
  triggerResize: () => void;
  gotoDate: (date: Date) => void;
  getActiveDate: () => Date;
  onCreateTaskForDate?: (date: Date) => void;
}

export class CalendarSidebarManager extends Component {
  private plugin: FullCalendarPlugin;
  private shellEl: HTMLElement;
  private calendarEl: HTMLElement;
  private options: CalendarSidebarManagerOptions;

  private sidebarEl!: HTMLElement;
  private expandTabEl: HTMLElement | null = null;
  private resizer: SidebarResizer | null = null;
  private store: SidebarStateStore;
  private registry: SidebarModuleRegistry;

  private isCollapsed = false;
  private selectedDate: Date;
  private sidebarResizeObserver: ResizeObserver | null = null;
  private resizeRafId: number | null = null;

  constructor(options: CalendarSidebarManagerOptions) {
    super();
    this.options = options;
    this.plugin = options.plugin;
    this.shellEl = options.shellEl;
    this.calendarEl = options.calendarEl;
    this.selectedDate = new Date(options.getActiveDate());

    this.store = new SidebarStateStore();
    this.registry = new SidebarModuleRegistry(this.store);
  }

  public onload(): void {
    const config = this.store.getSettings();
    const isEmbedded = Boolean(this.options.embeddedInObsidianSidebar);

    if (!isEmbedded) {
      // Set initial width CSS variable
      this.shellEl.style.setProperty('--sidebar-width', `${config.width}px`);
    }

    // Create sidebar container before anchorEl/calendarEl
    this.sidebarEl = createDiv({
      cls: `ofc-calendar-sidebar${isEmbedded ? ' is-embedded-obsidian-sidebar' : ''}`
    });
    const insertAnchor = this.options.anchorEl ?? this.calendarEl;
    if (insertAnchor.parentElement === this.shellEl) {
      this.shellEl.insertBefore(this.sidebarEl, insertAnchor);
    } else {
      this.shellEl.appendChild(this.sidebarEl);
    }

    // Build Top Bar
    this.renderTopBar(isEmbedded);

    // Scroll container for module cards
    const scrollContainer = this.sidebarEl.createDiv({ cls: 'ofc-sidebar-scroll-container' });

    if (!isEmbedded) {
      // Expand tab (visible when collapsed)
      this.expandTabEl = this.shellEl.createDiv({ cls: 'ofc-sidebar-expand-tab is-hidden' });
      this.expandTabEl.setAttribute('title', t('sidebar.cockpit.expand'));
      this.expandTabEl.setAttribute('aria-label', t('sidebar.cockpit.expand'));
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
          this.syncCompactState(width);
          this.scheduleCalendarResize();
        },
        onResizeEnd: width => {
          this.syncCompactState(width);
          this.options.triggerResize();
        },
        onDoubleClick: () => {
          this.toggleCollapse();
        }
      });
      if (insertAnchor.parentElement === this.shellEl) {
        this.shellEl.insertBefore(this.resizer.getElement(), insertAnchor);
      } else {
        this.shellEl.appendChild(this.resizer.getElement());
      }
    }

    // Prepare Context & Mount Modules
    const context: SidebarContext = {
      plugin: this.plugin,
      parentComponent: this,
      calendarApi: this.options.calendarApi,
      sidebarContainerEl: this.sidebarEl,
      triggerResize: this.options.triggerResize,
      gotoDate: this.options.gotoDate,
      getActiveDate: this.options.getActiveDate,
      onSelectDate: (date: Date) => {
        this.selectedDate = new Date(date);
        this.registry.notifyDateChange(this.selectedDate);
      },
      getSelectedDate: () => new Date(this.selectedDate),
      onCreateTaskForDate: this.options.onCreateTaskForDate
    };

    void this.registry.mountAll(scrollContainer, context);

    this.syncCompactState(config.width);
    if (typeof ResizeObserver !== 'undefined') {
      this.sidebarResizeObserver = new ResizeObserver(entries => {
        const entryWidth = entries[0]?.contentRect?.width;
        if (typeof entryWidth === 'number' && entryWidth > 0) {
          this.syncCompactState(entryWidth);
        }
      });
      this.sidebarResizeObserver.observe(this.sidebarEl);
    }

    if (!isEmbedded) {
      // Apply collapsed state
      this.setCollapsed(config.isCollapsed, false);
    }
  }

  private syncCompactState(measuredWidth?: number): void {
    if (!this.sidebarEl) {
      return;
    }
    const width = measuredWidth ?? this.sidebarEl.getBoundingClientRect().width;
    if (width > 0) {
      this.sidebarEl.toggleClass('is-compact-sidebar', width < 260);
    }
  }

  private scheduleCalendarResize(): void {
    if (this.resizeRafId !== null) {
      return;
    }
    this.resizeRafId = window.requestAnimationFrame(() => {
      this.resizeRafId = null;
      this.options.triggerResize();
    });
  }

  public getSidebarEl(): HTMLElement {
    return this.sidebarEl;
  }

  public getSelectedDate(): Date {
    return new Date(this.selectedDate);
  }

  private renderTopBar(isEmbedded: boolean): void {
    const topBar = this.sidebarEl.createDiv({ cls: 'ofc-sidebar-top-bar' });

    const brand = topBar.createDiv({ cls: 'ofc-sidebar-brand' });
    const brandIcon = brand.createSpan({ cls: 'ofc-sidebar-section-icon' });
    setIcon(brandIcon, 'layout-sidebar-left');
    brand.createSpan({ text: t('sidebar.cockpit.title') });

    const actions = topBar.createDiv({ cls: 'ofc-sidebar-top-actions' });

    // 1. Toggle all sections (Expand/Collapse all)
    const toggleAllBtn = actions.createEl('button', {
      cls: 'ofc-sidebar-icon-btn ofc-sidebar-toggle-all-btn',
      attr: {
        'aria-label': t('sidebar.cockpit.collapseAll'),
        title: t('sidebar.cockpit.collapseAll')
      }
    });
    setIcon(toggleAllBtn, 'chevrons-up-down');
    toggleAllBtn.addEventListener('click', () => {
      const allCollapsed = this.registry.areAllCollapsed();
      this.registry.setAllCollapsed(!allCollapsed);
      const nextLabel = allCollapsed
        ? t('sidebar.cockpit.collapseAll')
        : t('sidebar.cockpit.expandAll');
      toggleAllBtn.setAttribute('aria-label', nextLabel);
      toggleAllBtn.setAttribute('title', nextLabel);
    });

    // 2. Refresh cockpit data
    const refreshBtn = actions.createEl('button', {
      cls: 'ofc-sidebar-icon-btn ofc-sidebar-refresh-btn',
      attr: {
        'aria-label': t('sidebar.cockpit.refresh'),
        title: t('sidebar.cockpit.refresh')
      }
    });
    setIcon(refreshBtn, 'refresh-cw');
    refreshBtn.addEventListener('click', () => {
      refreshBtn.addClass('is-spinning');
      this.notifyCacheUpdate();
      window.setTimeout(() => {
        refreshBtn.removeClass('is-spinning');
      }, 500);
    });

    if (!isEmbedded) {
      // 3. Collapse Cockpit sidebar
      const collapseBtn = actions.createEl('button', {
        cls: 'ofc-sidebar-icon-btn ofc-sidebar-collapse-btn',
        attr: {
          'aria-label': t('sidebar.cockpit.collapse'),
          title: t('sidebar.cockpit.collapse')
        }
      });
      setIcon(collapseBtn, 'panel-left-close');
      collapseBtn.addEventListener('click', () => {
        this.setCollapsed(true);
      });
    }
  }

  public toggleCollapse(): void {
    this.setCollapsed(!this.isCollapsed);
  }

  public setCollapsed(collapsed: boolean, notify = true): void {
    if (this.options.embeddedInObsidianSidebar) {
      return;
    }
    this.isCollapsed = collapsed;
    this.sidebarEl.toggleClass('is-collapsed', collapsed);
    this.expandTabEl?.toggleClass('is-hidden', !collapsed);

    this.store.setCollapsed(collapsed);

    if (notify) {
      window.requestAnimationFrame(() => {
        this.options.triggerResize();
      });
    }
  }

  public notifyDateChange(date: Date): void {
    this.selectedDate = new Date(date);
    this.registry.notifyDateChange(date);
  }

  public notifyDateRangeChange(range: { start: Date; end: Date }): void {
    this.registry.notifyDateRangeChange(range);
  }

  public notifyCacheUpdate(): void {
    this.registry.notifyCacheUpdate();
  }

  public onunload(): void {
    if (this.resizeRafId !== null) {
      window.cancelAnimationFrame(this.resizeRafId);
      this.resizeRafId = null;
    }
    this.sidebarResizeObserver?.disconnect();
    this.sidebarResizeObserver = null;
    this.registry.destroyAll();
    this.resizer?.destroy();
    this.store.destroy();
    this.expandTabEl?.remove();
    this.sidebarEl?.remove();
  }
}
