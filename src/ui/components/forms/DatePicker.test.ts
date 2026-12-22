import { DatePicker, createDatePicker } from './DatePicker';

describe('DatePicker (self-contained)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  function makeInput(): HTMLInputElement {
    const input = document.createElement('input');
    input.type = 'text';
    document.body.appendChild(input);
    return input;
  }

  it('parses YYYY-MM-DD in local civil time without UTC day shift', () => {
    const input = makeInput();
    const picker = new DatePicker(input, {
      mode: 'single',
      defaultDate: '2026-03-15'
    });
    const dates = picker.getSelectedDates();
    expect(dates).toHaveLength(1);
    expect(dates[0].getFullYear()).toBe(2026);
    expect(dates[0].getMonth()).toBe(2);
    expect(dates[0].getDate()).toBe(15);
    expect(input.value).toBe('2026-03-15');
    const altInput = input.nextElementSibling as HTMLInputElement;
    expect(altInput.value).toBe('Mar 15, 2026');
    picker.destroy();
  });

  it('supports single-date selection, Escape close, and destroy cleanup', () => {
    const input = makeInput();
    const onChange = jest.fn();
    const picker = createDatePicker(input, {
      mode: 'single',
      defaultDate: '2026-06-10',
      onChange
    });

    picker.open();
    const cal = document.body.querySelector('.flatpickr-calendar') as HTMLElement;
    expect(cal.classList.contains('open')).toBe(true);

    const targetCell = Array.from(cal.querySelectorAll('.flatpickr-day')).find(
      el => el.textContent === '22' && !el.classList.contains('prevMonthDay')
    ) as HTMLElement;
    targetCell.click();

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(input.value).toBe('2026-06-22');
    expect(cal.classList.contains('open')).toBe(false);

    picker.open();
    expect(cal.classList.contains('open')).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(cal.classList.contains('open')).toBe(false);

    picker.destroy();
    expect(document.body.querySelector('.flatpickr-calendar')).toBeNull();
    expect(input.type).toBe('text');
  });

  it('supports range selection (both forward and reverse order) and hover preview', () => {
    const input = makeInput();
    const onChange = jest.fn();
    const picker = new DatePicker(input, {
      mode: 'range',
      defaultDate: ['2026-05-01', '2026-05-05'],
      onChange
    });
    expect(input.value).toBe('2026-05-01 to 2026-05-05');

    picker.open();
    const cal = document.body.querySelector('.flatpickr-calendar') as HTMLElement;
    const currentDays = Array.from(cal.querySelectorAll('.flatpickr-day')).filter(
      el => !el.classList.contains('prevMonthDay') && !el.classList.contains('nextMonthDay')
    ) as HTMLElement[];

    // Click day 20 first, hover day 12, then click day 12 (reverse order)
    currentDays[19].click();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(picker.getSelectedDates()).toHaveLength(1);
    expect(cal.classList.contains('open')).toBe(true);

    currentDays[11].dispatchEvent(new MouseEvent('mouseenter'));
    expect(currentDays[11].classList.contains('startRange')).toBe(true);
    expect(currentDays[15].classList.contains('inRange')).toBe(true);
    expect(currentDays[19].classList.contains('endRange')).toBe(true);

    currentDays[11].click();
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(input.value).toBe('2026-05-12 to 2026-05-20');
    expect(cal.classList.contains('open')).toBe(false);
    picker.destroy();
  });

  it('supports setDate, clear(trigger, toInitial), month dropdown, and year navigation', () => {
    const input = makeInput();
    const onChange = jest.fn();
    const picker = new DatePicker(input, {
      mode: 'range',
      defaultDate: ['2026-01-02', '2026-01-04'],
      onChange
    });

    picker.setDate(['2026-02-10', '2026-02-05'], false);
    expect(onChange).not.toHaveBeenCalled();
    expect(input.value).toBe('2026-02-05 to 2026-02-10');

    picker.clear(true, true);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(input.value).toBe('2026-01-02 to 2026-01-04');

    picker.clear(false, false);
    expect(picker.getSelectedDates()).toEqual([]);
    expect(input.value).toBe('');

    picker.open();
    const cal = document.body.querySelector('.flatpickr-calendar') as HTMLElement;
    const monthSelect = cal.querySelector('.flatpickr-monthDropdown-months') as HTMLSelectElement;
    monthSelect.value = '10';
    monthSelect.dispatchEvent(new Event('change'));
    (cal.querySelector('.arrowUp') as HTMLElement).click();
    expect((cal.querySelector('.cur-year') as HTMLInputElement).value).toBe('2027');

    // Outside click closes picker
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(cal.classList.contains('open')).toBe(false);
    picker.destroy();
  });
});
