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

  const traceCases: Array<{
    name: string;
    data: PlotlyTypes.Data[];
    layout?: Partial<PlotlyTypes.Layout>;
  }> = [
    {
      name: 'bar',
      data: [{ type: 'bar', x: ['Sunday', 'Monday', 'Tuesday'], y: [2, 5, 3] }]
    },
    {
      name: 'scatter (lines+markers)',
      data: [
        {
          type: 'scatter',
          mode: 'lines+markers',
          x: ['2026-01-01', '2026-01-02', '2026-01-03'],
          y: [10, 20, 15],
          name: 'Total Hours'
        }
      ],
      layout: { xaxis: { type: 'date' }, hovermode: 'x unified' }
    },
    {
      name: 'scatter (stackedArea)',
      data: [
        {
          type: 'scatter',
          mode: 'lines',
          stackgroup: 'one',
          x: ['2026-01-01', '2026-01-02'],
          y: [3, 4],
          name: 'Work',
          hoverinfo: 'x+y+name'
        },
        {
          type: 'scatter',
          mode: 'lines',
          stackgroup: 'one',
          x: ['2026-01-01', '2026-01-02'],
          y: [1, 2],
          name: 'Study',
          hoverinfo: 'x+y+name'
        }
      ],
      layout: { xaxis: { type: 'date' }, hovermode: 'x unified', showlegend: true }
    },
    {
      name: 'pie',
      data: [
        {
          type: 'pie',
          labels: ['Work', 'Break'],
          values: [80, 20],
          textinfo: 'label+percent',
          textposition: 'outside',
          hoverinfo: 'label+value+percent',
          marker: { line: { color: '#ffffff', width: 2 } }
        }
      ],
      layout: { showlegend: true }
    },
    {
      name: 'heatmap (Viridis)',
      data: [
        {
          type: 'heatmap',
          x: ['0', '1'],
          y: ['Sunday', 'Monday'],
          z: [
            [1, 2],
            [3, null]
          ],
          colorscale: 'Viridis',
          hoverongaps: false
        }
      ]
    },
    {
      name: 'heatmap (default RdBu)',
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
      name: 'sunburst (ids + branchvalues total)',
      data: [
        {
          type: 'sunburst',
          ids: ['All', 'Work', 'Deep'],
          labels: ['All', 'Work', 'Deep'],
          parents: ['', 'All', 'Work'],
          values: [10, 6, 4],
          branchvalues: 'total',
          hoverinfo: 'text'
        }
      ],
      layout: { showlegend: false }
    }
  ];

  test.each(traceCases)(
    'renders, resizes, reacts, and purges $name trace without errors',
    async ({ data, layout }) => {
      const el = document.createElement('div');
      document.body.appendChild(el);
      try {
        await CustomPlotly.newPlot(
          el,
          data,
          { width: 400, height: 300, ...layout },
          { responsive: true, displayModeBar: true }
        );
        CustomPlotly.Plots.resize(el);
        await CustomPlotly.react(el, data, { width: 420, height: 320, ...layout });
        expect(el.querySelector('.plot-container')).not.toBeNull();
        expect(el.querySelector('.modebar')).not.toBeNull();
        expect(el.querySelector('[data-val="select"]')).toBeNull();
        expect(el.querySelector('[data-val="lasso"]')).toBeNull();
      } finally {
        CustomPlotly.purge(el);
        el.remove();
      }
    }
  );
});
