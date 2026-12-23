// src/chrono_analyser/modules/DetailPopup.ts

import { App, Modal } from 'obsidian';
import { t } from '../../../features/i18n/i18n';
import { TimeRecord } from '../../data/types';
import * as Utils from '../../data/utils';

function renderDetailStatsAndRows(
  statsEl: HTMLElement,
  tableBodyEl: HTMLTableSectionElement,
  recordsList: TimeRecord[],
  context: Record<string, unknown> & { value?: number | null }
): void {
  const isCountMetric = context.metric === 'count';
  const numSourceFiles = new Set(recordsList.map(r => r.path)).size;
  const displayTotal =
    context.value ??
    (isCountMetric
      ? recordsList.length
      : recordsList.reduce(
          (sum: number, r: TimeRecord) => sum + (r._effectiveDurationInPeriod || 0),
          0
        ));

  if (typeof statsEl.empty === 'function') statsEl.empty();
  else statsEl.textContent = '';

  const createStatCard = (value: string, label: string) => {
    if (typeof statsEl.createDiv !== 'function') {
      const wrapper = createDiv({ cls: 'summary-stat' });
      const valEl = createDiv({ cls: 'summary-stat-value', text: value });
      const labelEl = createDiv({ cls: 'summary-stat-label', text: label });
      wrapper.appendChild(valEl);
      wrapper.appendChild(labelEl);
      statsEl.appendChild(wrapper);
      return;
    }
    const card = statsEl.createDiv({ cls: 'summary-stat' });
    card.createDiv?.({ cls: 'summary-stat-value', text: value });
    card.createDiv?.({ cls: 'summary-stat-label', text: label });
  };

  createStatCard(String(numSourceFiles), 'Unique Files');
  createStatCard(
    isCountMetric ? String(Math.round(displayTotal)) : displayTotal.toFixed(2),
    isCountMetric ? 'Total Events' : 'Total Hours'
  );

  if (typeof tableBodyEl.empty === 'function') tableBodyEl.empty();
  else tableBodyEl.textContent = '';

  recordsList.forEach(record => {
    const row = tableBodyEl.insertRow();
    row.insertCell().textContent = record.project;
    row.insertCell().textContent = record.subprojectFull;
    row.insertCell().textContent = (record._effectiveDurationInPeriod || record.duration).toFixed(
      2
    );
    const dateCell = row.insertCell();
    dateCell.textContent = record.date ? Utils.getISODate(record.date) : 'Recurring';

    const pathCell = row.insertCell();
    if (typeof pathCell.createSpan === 'function') {
      pathCell.createSpan({
        cls: 'file-path-cell',
        text: record.path,
        attr: { title: record.path }
      });
    } else {
      pathCell.textContent = record.path;
    }
  });
}

class ChronoDetailModal extends Modal {
  constructor(
    app: App,
    private categoryName: string,
    private recordsList: TimeRecord[],
    private context: Record<string, unknown> & { value?: number | null },
    private onModalClosed?: () => void
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass('ofc-settings-modal-wide');
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('ofc-chrono-detail-modal');
    this.setTitle(t('chrono.analyser.detail.titleFor', { category: this.categoryName }));

    const statsEl = contentEl.createDiv({ cls: 'summary-stats' });
    const tableWrap = contentEl.createDiv({ cls: 'detail-table-container' });
    const table = tableWrap.createEl('table', { cls: 'detail-table' });
    const thead = table.createTHead();
    const headRow = thead.insertRow();
    for (const col of [
      t('chrono.analyser.detail.columns.project'),
      t('chrono.analyser.detail.columns.subproject'),
      t('chrono.analyser.detail.columns.duration'),
      t('chrono.analyser.detail.columns.date'),
      t('chrono.analyser.detail.columns.source')
    ]) {
      headRow.createEl('th', { text: col });
    }
    const tbody = table.createTBody();
    renderDetailStatsAndRows(statsEl, tbody, this.recordsList, this.context);
  }

  onClose(): void {
    this.contentEl.empty();
    this.onModalClosed?.();
  }
}

/**
 * Manages the detail popup modal, delegating to Obsidian's native ChronoDetailModal.
 */
export class DetailPopup {
  private static activeStaticModal: ChronoDetailModal | null = null;
  private activeModal: ChronoDetailModal | null = null;

  constructor(
    private app: App,
    _rootEl?: HTMLElement
  ) {}

  public static showInModal(
    app: App,
    categoryName: string,
    recordsList: TimeRecord[],
    context: Record<string, unknown> & { value?: number | null } = {}
  ): void {
    if (DetailPopup.activeStaticModal) {
      DetailPopup.activeStaticModal.close();
      DetailPopup.activeStaticModal = null;
    }
    const modal = new ChronoDetailModal(app, categoryName, recordsList, context, () => {
      if (DetailPopup.activeStaticModal === modal) {
        DetailPopup.activeStaticModal = null;
      }
    });
    DetailPopup.activeStaticModal = modal;
    modal.open();
  }

  public show = (
    categoryName: string,
    recordsList: TimeRecord[],
    context: Record<string, unknown> & { value?: number | null } = {}
  ): void => {
    this.hide();
    const modal = new ChronoDetailModal(this.app, categoryName, recordsList, context, () => {
      if (this.activeModal === modal) {
        this.activeModal = null;
      }
    });
    this.activeModal = modal;
    modal.open();
  };

  public hide = (): void => {
    if (this.activeModal) {
      this.activeModal.close();
      this.activeModal = null;
    }
  };

  public destroy = (): void => {
    this.hide();
  };
}
