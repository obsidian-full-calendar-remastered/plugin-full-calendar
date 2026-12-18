import path from 'path';
import type * as PlotlyTypes from 'plotly.js';

const CustomPlotly = require(
  path.resolve(process.cwd(), 'vendor/plotly-custom.min.js')
) as typeof PlotlyTypes;

describe('plotly-custom.min.js smoke test', () => {
  beforeAll(() => {
    // JSDOM lacks SVG getBBox/getComputedTextLength; provide minimal stubs for Plotly layout
    const proto = window.SVGElement?.prototype as unknown as Record<string, unknown>;
    if (proto && typeof proto.getBBox !== 'function') {
      proto.getBBox = () => ({ x: 0, y: 0, width: 50, height: 14 });
    }
    if (proto && typeof proto.getComputedTextLength !== 'function') {
      proto.getComputedTextLength = () => 40;
    }
    if (typeof HTMLCanvasElement !== 'undefined') {
      HTMLCanvasElement.prototype.getContext = (() => ({
        createImageData: (w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(w * h * 4)
        }),
        putImageData: () => {},
        fillRect: () => {},
        clearRect: () => {},
        drawImage: () => {},
        save: () => {},
        restore: () => {},
        scale: () => {},
        translate: () => {}
      })) as unknown as HTMLCanvasElement['getContext'];
    }
  });

  const traceCases: Array<{ name: string; data: PlotlyTypes.Data[] }> = [
    {
      name: 'bar',
      data: [{ type: 'bar', x: ['Mon', 'Tue', 'Wed'], y: [2, 5, 3] }]
    },
    {
      name: 'scatter',
      data: [{ type: 'scatter', mode: 'lines+markers', x: [1, 2, 3], y: [10, 20, 15] }]
    },
    {
      name: 'pie',
      data: [{ type: 'pie', labels: ['Work', 'Break'], values: [80, 20] }]
    },
    {
      name: 'heatmap',
      data: [
        {
          type: 'heatmap',
          x: ['Mon', 'Tue'],
          y: ['AM', 'PM'],
          z: [
            [1, 2],
            [3, 4]
          ]
        }
      ]
    },
    {
      name: 'sunburst',
      data: [
        {
          type: 'sunburst',
          labels: ['All', 'Work', 'Deep'],
          parents: ['', 'All', 'Work'],
          values: [10, 6, 4]
        }
      ]
    }
  ];

  test.each(traceCases)('renders and purges $name trace without errors', async ({ data }) => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    try {
      await CustomPlotly.newPlot(el, data, { width: 400, height: 300 });
      await CustomPlotly.react(el, data, { width: 420, height: 320 });
      expect(el.querySelector('.plot-container')).not.toBeNull();
    } finally {
      CustomPlotly.purge(el);
      el.remove();
    }
  });
});
