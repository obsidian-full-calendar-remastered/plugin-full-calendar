import Color from 'color';
import { isDarkCssColor, isLightCssColor } from './colorContrast';

describe('colorContrast equivalence with color@4', () => {
  const samples = [
    '#000',
    '#fff',
    '#abc',
    '#abcd',
    '#123456',
    '#12345680',
    '#ff0000',
    '#00ff00',
    '#0000ff',
    '#808080',
    '#7f7f7f',
    '#818181',
    'rgb(0, 0, 0)',
    'rgb(255, 255, 255)',
    'rgb(128, 128, 128)',
    'rgb(127, 128, 128)',
    'rgba(255, 100, 50, 0.4)',
    'rgb(100%, 0%, 0%)',
    'rgb(50%, 50%, 50%)',
    'hsl(0, 100%, 50%)',
    'hsl(120, 100%, 50%)',
    'hsl(60, 100%, 50%)',
    'hsl(240, 100%, 50%)',
    'hsla(180, 50%, 40%, 0.7)',
    'hsl(0, 0%, 50%)',
    'hsl(360, 0%, 51%)',
    'white',
    'black',
    'red',
    'green',
    'blue',
    'yellow',
    'cyan',
    'magenta',
    'rebeccapurple',
    'lightgray',
    'lightgrey',
    'darkgray',
    'darkgrey',
    'slategray',
    'transparent',
    'aliceblue',
    'midnightblue',
    'gold',
    'coral',
    'indigo',
    'olive',
    'teal',
    'navy',
    'maroon',
    'silver',
    'wheat'
  ];

  test.each(samples)('matches color(%s).isLight() and isDark()', sample => {
    const expected = Color(sample.toLowerCase());
    expect(isLightCssColor(sample)).toBe(expected.isLight());
    expect(isDarkCssColor(sample)).toBe(expected.isDark());
  });

  it('matches across sampled RGB grid', () => {
    const steps = [0, 32, 64, 96, 127, 128, 160, 192, 224, 255];
    for (const r of steps) {
      for (const g of steps) {
        for (const b of steps) {
          const css = `rgb(${r}, ${g}, ${b})`;
          const hex = `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
          const expectedLight = Color(css).isLight();
          expect(isLightCssColor(css)).toBe(expectedLight);
          expect(isLightCssColor(hex)).toBe(expectedLight);
        }
      }
    }
  });

  it('matches across sampled HSL grid', () => {
    for (let h = 0; h < 360; h += 30) {
      for (let s = 0; s <= 100; s += 25) {
        for (let l = 0; l <= 100; l += 20) {
          const css = `hsl(${h}, ${s}%, ${l}%)`;
          expect(isLightCssColor(css)).toBe(Color(css).isLight());
        }
      }
    }
  });

  it('returns null for invalid or CSS variable strings', () => {
    expect(isLightCssColor('')).toBeNull();
    expect(isLightCssColor('var(--interactive-accent)')).toBeNull();
    expect(isLightCssColor('#12')).toBeNull();
    expect(isLightCssColor('#zzzzzz')).toBeNull();
    expect(isLightCssColor('notacolor')).toBeNull();
    expect(isDarkCssColor('var(--text-on-accent)')).toBeNull();
  });
});
