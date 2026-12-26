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

  it('applies baseline slot and snap options on non-zoomable views (month/list)', () => {
    for (const viewType of ['dayGridMonth', 'listWeek']) {
      const setOption = jest.fn();
      const ctx = {
        fullCalendarView: {
          view: { type: viewType },
          getOption: () => undefined,
          setOption
        },
        getBaselineSlotOptions: () => ({ slotDuration: '00:15:00', snapDuration: '00:05:00' })
      } as unknown as ViewContext;

      new ViewZoomHandler(ctx).applyZoomForView(viewType);
      expect(setOption).toHaveBeenCalledWith('slotDuration', '00:15:00');
      expect(setOption).toHaveBeenCalledWith('snapDuration', '00:05:00');
    }
  });

  it('ignores 1px pinch micro-jitter on unindexed baselines and steps directionally without skipping', () => {
    const makeTouchEvent = (distance: number) =>
      ({
        touches: [
          { clientX: 0, clientY: 0 },
          { clientX: distance, clientY: 0 }
        ],
        preventDefault: jest.fn()
      }) as unknown as TouchEvent;

    const setOption = jest.fn();
    const ctx = {
      fullCalendarView: {
        view: { type: 'timeGridDay' },
        getOption: () => '00:20:00',
        setOption
      },
      getBaselineSlotOptions: () => ({ slotDuration: '00:20:00', slotLabelInterval: '01:00:00' })
    } as unknown as ViewContext;

    const handler = new ViewZoomHandler(ctx);
    handler.handleTouchStart(makeTouchEvent(100));
    handler.handleTouchMove(makeTouchEvent(101)); // 1px jitter -> steps === 0
    expect(setOption).not.toHaveBeenCalled();

    // 1 pinch-in step (50px) from 20m must land on 15m (not skip to 5m)
    handler.handleTouchMove(makeTouchEvent(155));
    expect(setOption).toHaveBeenCalledWith('slotDuration', '00:15:00');
    expect(handler.zoomIndexByView.timeGrid).toBe(2);
    handler.handleTouchEnd({ touches: [] } as unknown as TouchEvent);

    // Pinch-out from 20m must land on 30m
    const outSetOption = jest.fn();
    const outHandler = new ViewZoomHandler({
      fullCalendarView: {
        view: { type: 'timeGridDay' },
        getOption: () => '00:20:00',
        setOption: outSetOption
      },
      getBaselineSlotOptions: () => ({ slotDuration: '00:20:00' })
    } as unknown as ViewContext);
    outHandler.handleTouchStart(makeTouchEvent(150));
    outHandler.handleTouchMove(makeTouchEvent(95)); // -55px -> steps === -1
    expect(outSetOption).toHaveBeenCalledWith('slotDuration', '00:30:00');
  });
});
