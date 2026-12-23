/**
 * @jest-environment jsdom
 *
 * Weather is keyed by the calendar day FullCalendar shows (`data-date` and `datesSet` strings),
 * never by converting FullCalendar's `Date` objects in the system timezone.
 */
jest.mock('../../../../features/weather/Weather', () => ({
  ...jest.requireActual<typeof import('../../../../features/weather/Weather')>(
    '../../../../features/weather/Weather'
  ),
  fetchWeatherForecast: jest.fn()
}));
jest.mock('../../../../features/weather/WeatherDetailModal', () => ({
  WeatherDetailModal: jest.fn()
}));

import { PluginState } from '../../../../core/PluginState';
import { DEFAULT_SETTINGS } from '../../../../types/settings';
import { fetchWeatherForecast, type WeatherInfo } from '../../../../features/weather/Weather';
import { createWeatherDecorator } from './calendarWeather';

const sunny: WeatherInfo = { emoji: '☀️', desc: 'Sunny', minTemp: 1, maxTemp: 5 };

/** A month cell as FullCalendar renders it, with its day in `data-date`. */
const monthCell = (day: string): HTMLElement => {
  const cell = document.createElement('td');
  cell.dataset.date = day;
  cell.createDiv({ cls: 'fc-daygrid-day-top' });
  document.body.appendChild(cell);
  return cell;
};

describe('weather day keys', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z') });
    jest.mocked(fetchWeatherForecast).mockReset();
    PluginState.setSettings({
      ...DEFAULT_SETTINGS,
      weatherHide: false,
      weatherLatitude: 35.68,
      weatherLongitude: 139.69
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    document.body.innerHTML = '';
  });

  it('shows each forecast on the cell whose data-date matches, ignoring the Date object', async () => {
    jest.mocked(fetchWeatherForecast).mockResolvedValue({ '2026-12-24': sunny });
    const decorator = createWeatherDecorator(document.body, { timeZone: 'Asia/Tokyo' });
    const christmasEve = monthCell('2026-12-24');
    const christmas = monthCell('2026-12-25');

    decorator.handleDayCellDidMount({ el: christmasEve });
    decorator.handleDayCellDidMount({ el: christmas });
    await decorator.handleViewChangeAndFetchWeather({
      startStr: '2026-12-21T00:00:00+09:00',
      endStr: '2026-12-28T00:00:00+09:00'
    });

    expect(christmasEve.querySelector('.ofc-weather-month-emoji')?.textContent).toBe('☀️');
    expect(christmas.querySelector('.ofc-weather-month-emoji')).toBeNull();
  });

  it('requests the visible days, clamped to the forecast window around today in the display timezone', async () => {
    jest.mocked(fetchWeatherForecast).mockResolvedValue({});
    const decorator = createWeatherDecorator(document.body, { timeZone: 'Asia/Tokyo' });

    await decorator.handleViewChangeAndFetchWeather({
      startStr: '2026-11-30T00:00:00+09:00',
      endStr: '2027-01-11T00:00:00+09:00'
    });

    // Today in Tokyo is 2026-12-23, so the window is 2026-12-20 to 2027-01-06.
    expect(fetchWeatherForecast).toHaveBeenCalledWith(35.68, 139.69, '2026-12-20', '2027-01-06');
  });

  it('uses the last visible day, not the exclusive range end', async () => {
    jest.mocked(fetchWeatherForecast).mockResolvedValue({});
    const decorator = createWeatherDecorator(document.body, { timeZone: 'Asia/Tokyo' });

    await decorator.handleViewChangeAndFetchWeather({
      startStr: '2026-12-21',
      endStr: '2026-12-28'
    });

    expect(fetchWeatherForecast).toHaveBeenCalledWith(35.68, 139.69, '2026-12-21', '2026-12-27');
  });
});
