import path from 'path';
import RealHolidays from 'date-holidays';

const CustomHolidaysModule = require(
  path.resolve(process.cwd(), 'vendor/date-holidays-custom.min.js')
) as typeof RealHolidays & { default?: typeof RealHolidays };
const CustomHolidays: typeof RealHolidays = CustomHolidaysModule.default || CustomHolidaysModule;

describe('date-holidays-custom.min.js equivalence', () => {
  const targets: Array<[string, string | undefined]> = [
    ['US', undefined],
    ['US', 'CA'],
    ['PR', undefined],
    ['GB', undefined],
    ['DE', undefined],
    ['FR', undefined],
    ['JP', undefined],
    ['CN', undefined],
    ['IN', undefined],
    ['IL', undefined],
    ['SA', undefined],
    ['AE', undefined],
    ['EG', undefined],
    ['TR', undefined],
    ['IR', undefined],
    ['BD', undefined],
    ['BR', undefined],
    ['AU', undefined],
    ['CA', undefined],
    ['CA', 'QC'],
    ['MX', undefined],
    ['KR', undefined],
    ['ZA', undefined],
    ['ES', undefined],
    ['ES', 'CT'],
    ['IT', undefined],
    ['PL', undefined],
    ['SE', undefined],
    ['SG', undefined],
    ['AT', undefined],
    ['AT', '1'],
    ['AT', '9'],
    ['CH', undefined],
    ['CH', 'ZH'],
    ['CH', 'BE'],
    ['CH', 'GE'],
    ['CH', 'FR'],
    ['CH', 'TI'],
    ['AD', undefined],
    ['AD', '07'],
    ['BE', 'VLG'],
    ['BE', 'DE'],
    ['BA', 'BIH']
  ];

  const years = [2024, 2025, 2026, 2027];

  test.each(targets)('matches unpruned date-holidays for %s %s (2024-2027)', (country, state) => {
    const realHd = state ? new RealHolidays(country, state) : new RealHolidays(country);
    const customHd = state ? new CustomHolidays(country, state) : new CustomHolidays(country);

    for (const year of years) {
      const realList = (realHd.getHolidays(year) || []).map(h => ({
        date: h.date,
        name: h.name.replace(/\u2019/g, "'"),
        type: h.type
      }));
      const customList = (customHd.getHolidays(year) || []).map(
        (h: { date: string; name: string; type: string }) => {
          expect(typeof h.name).toBe('string');
          expect(h.name.length).toBeGreaterThan(0);
          return {
            date: h.date,
            name: h.name,
            type: h.type
          };
        }
      );
      expect(customList).toEqual(realList);
    }
  });

  it('matches unpruned date-holidays across all 207 countries for 2026 with non-empty string names', () => {
    const countries = Object.keys(new RealHolidays().getCountries());
    expect(countries.length).toBeGreaterThanOrEqual(200);

    for (const country of countries) {
      const realList = (new RealHolidays(country).getHolidays(2026) || []).map(h => ({
        date: h.date,
        name: h.name.replace(/\u2019/g, "'"),
        type: h.type
      }));
      const customList = (new CustomHolidays(country).getHolidays(2026) || []).map(
        (h: { date: string; name: string; type: string }) => {
          expect(typeof h.name).toBe('string');
          expect(h.name.length).toBeGreaterThan(0);
          return {
            date: h.date,
            name: h.name,
            type: h.type
          };
        }
      );
      expect(customList).toEqual(realList);
    }
  });

  it('supports getCountries(en), getStates, and getRegions metadata APIs', () => {
    const realHd = new RealHolidays();
    const customHd = new CustomHolidays();
    expect(Object.keys(customHd.getCountries('en'))).toEqual(
      Object.keys(realHd.getCountries('en'))
    );
    expect(customHd.getStates('US', 'en')).toEqual(realHd.getStates('US', 'en'));
    expect(customHd.getRegions('DE', 'BY', 'en')).toEqual(realHd.getRegions('DE', 'BY', 'en'));
  });
});
