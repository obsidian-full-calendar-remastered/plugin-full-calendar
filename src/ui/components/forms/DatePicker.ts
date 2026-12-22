/**
 * @file DatePicker.ts
 * @brief Lightweight self-contained date picker component (single & range modes).
 *
 * @license See LICENSE.md
 */

import '../../../styles/flatpickr.css';
import { setCssProps } from '../../../utils/domUtils';

const MONTHS_FULL = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
];
const MONTHS_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
];
const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export interface DatePickerOptions {
  /** Mode: 'single' for single date selection, 'range' for date range selection */
  mode?: 'single' | 'range';
  /** Date format for internal storage */
  dateFormat?: string;
  /** Alternative date format for display */
  altFormat?: string;
  /** Enable alternative input display */
  altInput?: boolean;
  /** Callback when date(s) are selected */
  onChange?: (selectedDates: Date[], dateStr: string, instance: DatePicker) => void;
  /** Default date(s) to set */
  defaultDate?: string | Date | (string | Date)[];
  /** Enable time selection */
  enableTime?: boolean;
  /** Placeholder text for the input */
  placeholder?: string;
}

function toLocalDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function parseDateInput(value: string | Date): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : toLocalDay(value);
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]) - 1;
    const d = Number(isoMatch[3]);
    const dt = new Date(y, m, d);
    return dt.getFullYear() === y && dt.getMonth() === m && dt.getDate() === d ? dt : null;
  }
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : toLocalDay(parsed);
}

function parseDateList(input?: string | Date | (string | Date)[]): Date[] {
  if (!input) return [];
  const raw = Array.isArray(input) ? input : [input];
  const out: Date[] = [];
  for (const item of raw) {
    const d = parseDateInput(item);
    if (d) out.push(d);
  }
  return out;
}

function formatWithPattern(d: Date, pattern: string): string {
  const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n));
  return pattern.replace(/Y|m|d|M|j/g, tok => {
    switch (tok) {
      case 'Y':
        return String(d.getFullYear());
      case 'm':
        return pad2(d.getMonth() + 1);
      case 'd':
        return pad2(d.getDate());
      case 'M':
        return MONTHS_SHORT[d.getMonth()];
      case 'j':
        return String(d.getDate());
      default:
        return tok;
    }
  });
}

function formatDates(dates: Date[], pattern: string): string {
  return dates.map(d => formatWithPattern(d, pattern)).join(' to ');
}

function dayKey(d: Date): number {
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
}

/**
 * Reusable DatePicker component supporting single and range selection
 */
export class DatePicker {
  private element: HTMLInputElement;
  private altInputEl: HTMLInputElement | null = null;
  private calendarEl: HTMLElement | null = null;
  private monthSelectEl: HTMLSelectElement | null = null;
  private yearInputEl: HTMLInputElement | null = null;
  private dayContainerEl: HTMLElement | null = null;
  private dayCells: { el: HTMLElement; date: Date; key: number }[] = [];

  private options: Required<
    Pick<DatePickerOptions, 'mode' | 'dateFormat' | 'altFormat' | 'altInput'>
  > &
    DatePickerOptions;
  private selectedDates: Date[] = [];
  private initialDates: Date[] = [];
  private hoverKey: number | null = null;
  private viewYear: number;
  private viewMonth: number;
  private opened = false;
  private destroyed = false;

  private readonly onTriggerClick = (e: Event): void => {
    e.stopPropagation();
    if (this.opened) this.close();
    else this.open();
  };

  private readonly onDocMouseDown = (e: MouseEvent): void => {
    const target = e.target as Node | null;
    if (!target) return;
    if (
      this.calendarEl?.contains(target) ||
      target === this.element ||
      target === this.altInputEl
    ) {
      return;
    }
    this.close();
  };

  private readonly onDocKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      this.close();
    }
  };

  constructor(element: HTMLInputElement, options: DatePickerOptions = {}) {
    this.element = element;
    this.options = {
      mode: 'single',
      dateFormat: 'Y-m-d',
      altFormat: 'M j, Y',
      altInput: true,
      ...options
    };

    const initial = parseDateList(this.options.defaultDate);
    this.initialDates = initial.map(d => new Date(d.getTime()));
    this.selectedDates = initial;

    const anchor = this.selectedDates[0] ?? new Date();
    this.viewYear = anchor.getFullYear();
    this.viewMonth = anchor.getMonth();

    this.initializeInput();
    this.syncInputValues();
  }

  private get doc(): Document {
    return this.element.ownerDocument;
  }

  private initializeInput(): void {
    const isHiddenElement = this.element.style.display === 'none';
    if (this.options.placeholder) {
      this.element.placeholder = this.options.placeholder;
    }
    if (this.options.altInput && !isHiddenElement) {
      const alt = this.doc.createElement('input');
      alt.type = 'text';
      alt.readOnly = true;
      alt.className = `${this.element.className} flatpickr-input form-control input`.trim();
      if (this.options.placeholder) {
        alt.placeholder = this.options.placeholder;
      }
      this.element.type = 'hidden';
      this.element.parentNode?.insertBefore(alt, this.element.nextSibling);
      alt.addEventListener('click', this.onTriggerClick);
      this.altInputEl = alt;
    } else if (!isHiddenElement) {
      this.element.readOnly = true;
      this.element.classList.add('flatpickr-input');
      this.element.addEventListener('click', this.onTriggerClick);
    }
  }

  private syncInputValues(): void {
    const rawStr = formatDates(this.selectedDates, this.options.dateFormat);
    this.element.value = rawStr;
    if (this.altInputEl) {
      this.altInputEl.value = formatDates(this.selectedDates, this.options.altFormat);
    }
  }

  private emitChange(): void {
    const copy = this.selectedDates.map(d => new Date(d.getTime()));
    this.options.onChange?.(copy, this.element.value, this);
  }

  private ensureCalendar(): void {
    if (this.calendarEl) return;
    const doc = this.doc;
    const cal = doc.createElement('div');
    cal.className = 'flatpickr-calendar animate';

    // Header: prev / month-year / next
    const months = doc.createElement('div');
    months.className = 'flatpickr-months';

    const createNavIcon = (d: string) => {
      const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 17 17');
      const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', d);
      svg.appendChild(path);
      return svg;
    };

    const prevBtn = doc.createElement('span');
    prevBtn.className = 'flatpickr-prev-month';
    prevBtn.appendChild(
      createNavIcon(
        'M5.207 8.471l7.146 7.147-0.707 0.707-7.853-7.854 7.854-7.853 0.707 0.707-7.147 7.145z'
      )
    );
    prevBtn.addEventListener('click', () => this.shiftMonth(-1));

    const monthWrap = doc.createElement('div');
    monthWrap.className = 'flatpickr-month';
    const currentMonth = doc.createElement('div');
    currentMonth.className = 'flatpickr-current-month';

    const monthSelect = doc.createElement('select');
    monthSelect.className = 'flatpickr-monthDropdown-months';
    monthSelect.setAttribute('aria-label', 'Month');
    for (let i = 0; i < 12; i++) {
      const opt = doc.createElement('option');
      opt.value = String(i);
      opt.textContent = MONTHS_FULL[i];
      monthSelect.appendChild(opt);
    }
    monthSelect.addEventListener('change', () => {
      this.viewMonth = Number(monthSelect.value);
      this.renderDays();
    });

    const yearWrap = doc.createElement('div');
    yearWrap.className = 'numInputWrapper';
    const yearInput = doc.createElement('input');
    yearInput.type = 'number';
    yearInput.className = 'numInput cur-year';
    yearInput.setAttribute('aria-label', 'Year');
    yearInput.addEventListener('change', () => {
      const y = Number.parseInt(yearInput.value, 10);
      if (Number.isFinite(y) && y >= 1900 && y <= 2100) {
        this.viewYear = y;
        this.renderDays();
      } else {
        yearInput.value = String(this.viewYear);
      }
    });
    const arrowUp = doc.createElement('span');
    arrowUp.className = 'arrowUp';
    arrowUp.addEventListener('click', () => {
      this.viewYear++;
      this.renderDays();
    });
    const arrowDown = doc.createElement('span');
    arrowDown.className = 'arrowDown';
    arrowDown.addEventListener('click', () => {
      this.viewYear--;
      this.renderDays();
    });
    yearWrap.append(yearInput, arrowUp, arrowDown);
    currentMonth.append(monthSelect, yearWrap);
    monthWrap.appendChild(currentMonth);

    const nextBtn = doc.createElement('span');
    nextBtn.className = 'flatpickr-next-month';
    nextBtn.appendChild(
      createNavIcon(
        'M13.207 8.472l-7.854 7.854-0.707-0.707 7.146-7.146-7.146-7.148 0.707-0.707 7.854 7.854z'
      )
    );
    nextBtn.addEventListener('click', () => this.shiftMonth(1));

    months.append(prevBtn, monthWrap, nextBtn);

    // Body: weekdays + days
    const inner = doc.createElement('div');
    inner.className = 'flatpickr-innerContainer';
    const rContainer = doc.createElement('div');
    rContainer.className = 'flatpickr-rContainer';

    const weekdays = doc.createElement('div');
    weekdays.className = 'flatpickr-weekdays';
    const weekdayContainer = doc.createElement('div');
    weekdayContainer.className = 'flatpickr-weekdaycontainer';
    for (const label of WEEKDAYS_SHORT) {
      const span = doc.createElement('span');
      span.className = 'flatpickr-weekday';
      span.textContent = label;
      weekdayContainer.appendChild(span);
    }
    weekdays.appendChild(weekdayContainer);

    const days = doc.createElement('div');
    days.className = 'flatpickr-days';
    const dayContainer = doc.createElement('div');
    dayContainer.className = 'dayContainer';
    dayContainer.addEventListener('mouseleave', () => {
      if (this.hoverKey !== null) {
        this.hoverKey = null;
        this.refreshSelectionClasses();
      }
    });
    days.appendChild(dayContainer);

    rContainer.append(weekdays, days);
    inner.appendChild(rContainer);
    cal.append(months, inner);
    doc.body.appendChild(cal);

    this.calendarEl = cal;
    this.monthSelectEl = monthSelect;
    this.yearInputEl = yearInput;
    this.dayContainerEl = dayContainer;
  }

  private shiftMonth(delta: number): void {
    const dt = new Date(this.viewYear, this.viewMonth + delta, 1);
    this.viewYear = dt.getFullYear();
    this.viewMonth = dt.getMonth();
    this.renderDays();
  }

  private renderDays(): void {
    if (!this.dayContainerEl || !this.monthSelectEl || !this.yearInputEl) return;
    this.monthSelectEl.value = String(this.viewMonth);
    this.yearInputEl.value = String(this.viewYear);

    const container = this.dayContainerEl;
    container.textContent = '';
    this.dayCells = [];

    const firstOfMonth = new Date(this.viewYear, this.viewMonth, 1);
    const startOffset = firstOfMonth.getDay();
    const todayK = dayKey(new Date());
    const viewYm = this.viewYear * 12 + this.viewMonth;

    for (let i = 0; i < 42; i++) {
      const cellDate = new Date(this.viewYear, this.viewMonth, 1 - startOffset + i);
      const cellKey = dayKey(cellDate);
      const cell = this.doc.createElement('span');
      cell.className = 'flatpickr-day';
      cell.tabIndex = -1;
      cell.textContent = String(cellDate.getDate());
      const cellYm = cellDate.getFullYear() * 12 + cellDate.getMonth();
      if (cellYm < viewYm) {
        cell.classList.add('prevMonthDay');
      } else if (cellYm > viewYm) {
        cell.classList.add('nextMonthDay');
      }
      if (cellKey === todayK) {
        cell.classList.add('today');
      }

      cell.addEventListener('click', e => {
        e.stopPropagation();
        this.handleDayClick(cellDate);
      });
      cell.addEventListener('mouseenter', () => {
        if (this.options.mode === 'range' && this.selectedDates.length === 1) {
          this.hoverKey = cellKey;
          this.refreshSelectionClasses();
        }
      });

      container.appendChild(cell);
      this.dayCells.push({ el: cell, date: cellDate, key: cellKey });
    }

    this.refreshSelectionClasses();
  }

  private refreshSelectionClasses(): void {
    const sel0 = this.selectedDates[0] ? dayKey(this.selectedDates[0]) : null;
    const sel1 = this.selectedDates[1] ? dayKey(this.selectedDates[1]) : null;
    const isRange = this.options.mode === 'range';

    let rangeStart: number | null = sel0;
    let rangeEnd: number | null = sel1;
    if (isRange && sel0 !== null && sel1 === null && this.hoverKey !== null) {
      rangeStart = Math.min(sel0, this.hoverKey);
      rangeEnd = Math.max(sel0, this.hoverKey);
    }

    for (const { el, key } of this.dayCells) {
      el.classList.remove('selected', 'startRange', 'endRange', 'inRange');
      if (!isRange) {
        if (sel0 !== null && key === sel0) {
          el.classList.add('selected');
        }
        continue;
      }
      if (rangeStart !== null && rangeEnd !== null) {
        if (key === rangeStart) el.classList.add('selected', 'startRange');
        if (key === rangeEnd) el.classList.add('selected', 'endRange');
        if (key > rangeStart && key < rangeEnd) el.classList.add('inRange');
      } else if (sel0 !== null && key === sel0) {
        el.classList.add('selected', 'startRange', 'endRange');
      }
    }
  }

  private handleDayClick(clicked: Date): void {
    const day = toLocalDay(clicked);
    if (this.options.mode === 'range') {
      if (this.selectedDates.length === 1) {
        const first = this.selectedDates[0];
        this.selectedDates = first.getTime() <= day.getTime() ? [first, day] : [day, first];
        this.hoverKey = null;
        this.syncInputValues();
        this.refreshSelectionClasses();
        this.emitChange();
        this.close();
      } else {
        this.selectedDates = [day];
        this.hoverKey = dayKey(day);
        this.syncInputValues();
        this.refreshSelectionClasses();
        this.emitChange();
      }
    } else {
      this.selectedDates = [day];
      this.syncInputValues();
      this.refreshSelectionClasses();
      this.emitChange();
      this.close();
    }
  }

  private positionCalendar(): void {
    if (!this.calendarEl) return;
    const anchor =
      this.altInputEl ??
      (this.element.style.display !== 'none' ? this.element : this.element.parentElement);
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const win = this.doc.defaultView;
    const scrollX = win?.scrollX ?? 0;
    const scrollY = win?.scrollY ?? 0;
    const viewportW = win?.innerWidth ?? 1024;
    const calWidth = 312;
    const left = Math.max(8, Math.min(rect.left + scrollX, scrollX + viewportW - calWidth - 8));
    const top = rect.bottom + scrollY + 4;
    setCssProps(this.calendarEl, { top: `${top}px`, left: `${left}px` });
  }

  /**
   * Set the selected date(s)
   */
  public setDate(date: string | Date | (string | Date)[], triggerChange = true): void {
    let parsed = parseDateList(date);
    if (this.options.mode === 'range' && parsed.length === 2) {
      if (parsed[0].getTime() > parsed[1].getTime()) {
        parsed = [parsed[1], parsed[0]];
      }
    } else if (this.options.mode === 'single' && parsed.length > 1) {
      parsed = [parsed[0]];
    }
    this.selectedDates = parsed;
    if (parsed[0]) {
      this.viewYear = parsed[0].getFullYear();
      this.viewMonth = parsed[0].getMonth();
    }
    this.syncInputValues();
    if (this.opened) {
      this.renderDays();
    }
    if (triggerChange) {
      this.emitChange();
    }
  }

  /**
   * Get the selected date(s)
   */
  public getSelectedDates(): Date[] {
    return this.selectedDates.map(d => new Date(d.getTime()));
  }

  /**
   * Clear the selected date(s)
   */
  public clear(triggerChange = true, toInitial = false): void {
    this.selectedDates = toInitial ? this.initialDates.map(d => new Date(d.getTime())) : [];
    this.hoverKey = null;
    this.syncInputValues();
    if (this.opened) {
      this.refreshSelectionClasses();
    }
    if (triggerChange) {
      this.emitChange();
    }
  }

  /**
   * Open the date picker
   */
  public open(): void {
    if (this.destroyed || this.opened) return;
    this.ensureCalendar();
    if (this.selectedDates[0]) {
      this.viewYear = this.selectedDates[0].getFullYear();
      this.viewMonth = this.selectedDates[0].getMonth();
    }
    this.renderDays();
    this.calendarEl?.classList.add('open');
    this.positionCalendar();
    this.opened = true;
    this.doc.addEventListener('mousedown', this.onDocMouseDown);
    this.doc.addEventListener('keydown', this.onDocKeyDown);
  }

  /**
   * Close the date picker
   */
  public close(): void {
    if (!this.opened) return;
    this.opened = false;
    this.hoverKey = null;
    this.calendarEl?.classList.remove('open');
    this.doc.removeEventListener('mousedown', this.onDocMouseDown);
    this.doc.removeEventListener('keydown', this.onDocKeyDown);
  }

  /**
   * Destroy the date picker instance
   */
  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.close();
    this.altInputEl?.removeEventListener('click', this.onTriggerClick);
    this.altInputEl?.remove();
    this.altInputEl = null;
    this.element.removeEventListener('click', this.onTriggerClick);
    if (this.element.type === 'hidden') {
      this.element.type = 'text';
    }
    this.calendarEl?.remove();
    this.calendarEl = null;
    this.dayCells = [];
  }
}

/**
 * Factory function to create a date picker instance
 */
export function createDatePicker(
  element: HTMLInputElement,
  options: DatePickerOptions = {}
): DatePicker {
  return new DatePicker(element, options);
}

/**
 * Utility function to create a hidden date picker input for programmatic use
 */
export function createHiddenDatePicker(
  container: HTMLElement,
  options: DatePickerOptions = {}
): DatePicker {
  const input = container.createEl('input', {
    cls: 'hidden-date-picker-input',
    attr: { type: 'text' }
  });
  setCssProps(input, { display: 'none' });
  return new DatePicker(input, options);
}
