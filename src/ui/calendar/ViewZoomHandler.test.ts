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

  it('steps directionally from unindexed custom baselines without skipping or deadlocking', () => {
    const createBaselineHandler = (slotDuration: string) => {
      const setOption = jest.fn();
      const ctx = {
        fullCalendarView: { view: { type: 'timeGridWeek' }, setOption },
        getBaselineSlotOptions: () => ({ slotDuration })
      } as unknown as ViewContext;
      return { handler: new ViewZoomHandler(ctx), setOption };
    };

    // 20m -> zoom in should land on 15m (not skip to 5m)
    const z20In = createBaselineHandler('00:20:00');
    expect(z20In.handler.stepZoom(1)).toBe(true);
    expect(z20In.setOption).toHaveBeenCalledWith('slotDuration', '00:15:00');

    // 10m -> zoom in should land on 5m; zoom out should land on 15m
    const z10In = createBaselineHandler('00:10:00');
    expect(z10In.handler.stepZoom(1)).toBe(true);
    expect(z10In.setOption).toHaveBeenCalledWith('slotDuration', '00:05:00');

    const z10Out = createBaselineHandler('00:10:00');
    expect(z10Out.handler.stepZoom(-1)).toBe(true);
    expect(z10Out.setOption).toHaveBeenCalledWith('slotDuration', '00:15:00');
  });

  it('preserves multi-day timeline zoom when keepMultiDayTimelineZoom is true', () => {
    const { handler } = createHandler('timeGridWeek');
    handler.zoomIndexByView.timeGrid = 3;
    handler.zoomIndexByView.resourceTimeline = 2;
    handler.zoomIndexByView.resourceTimelineWeek = 1;
    handler.zoomIndexByView.resourceTimelineMulti = 0;

    handler.resetZoom({ keepMultiDayTimelineZoom: true });
    expect(handler.zoomIndexByView.timeGrid).toBeUndefined();
    expect(handler.zoomIndexByView.resourceTimeline).toBeUndefined();
    expect(handler.zoomIndexByView.resourceTimelineWeek).toBe(1);
    expect(handler.zoomIndexByView.resourceTimelineMulti).toBe(0);

    handler.resetZoom();
    expect(handler.zoomIndexByView).toEqual({});
  });
});
