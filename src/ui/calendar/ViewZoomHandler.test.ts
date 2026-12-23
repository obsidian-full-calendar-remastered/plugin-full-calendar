import { VIEW_ZOOM_CONFIG, ViewZoomHandler } from './ViewZoomHandler';
import type { ViewContext } from './ViewContext';

describe('ViewZoomHandler.stepZoom', () => {
  function createHandler(viewType = 'timeGridWeek') {
    const setOption = jest.fn();
    const ctx = {
      fullCalendarView: {
        view: { type: viewType },
        setOption
      }
    } as unknown as ViewContext;
    return { handler: new ViewZoomHandler(ctx), setOption };
  }

  it('zooms in and out and clamps at both ends', () => {
    const { handler, setOption } = createHandler('timeGridWeek');
    const configKey = handler.findBestZoomConfigKey('timeGridWeek')!;
    const cfg = VIEW_ZOOM_CONFIG[configKey];
    const maxIndex = cfg.levels.length - 1;

    // Zoom all the way in past maxIndex
    for (let i = 0; i < cfg.levels.length + 2; i++) {
      expect(handler.stepZoom(1)).toBe(true);
    }
    expect(handler.zoomIndexByView[configKey]).toBe(maxIndex);
    const callCountAfterMax = setOption.mock.calls.length;
    handler.stepZoom(1);
    expect(setOption.mock.calls.length).toBe(callCountAfterMax);

    // Zoom all the way out past 0
    for (let i = 0; i < cfg.levels.length + 2; i++) {
      expect(handler.stepZoom(-1)).toBe(true);
    }
    expect(handler.zoomIndexByView[configKey]).toBe(0);
    const callCountAfterMin = setOption.mock.calls.length;
    handler.stepZoom(-1);
    expect(setOption.mock.calls.length).toBe(callCountAfterMin);
  });

  it('returns false on unsupported views', () => {
    const { handler, setOption } = createHandler('dayGridMonth');
    expect(handler.stepZoom(1)).toBe(false);
    expect(setOption).not.toHaveBeenCalled();
  });
});
