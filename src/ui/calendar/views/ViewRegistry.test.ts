import {
  assignViewSpans,
  clampMultiDayCount,
  clampMultiWeekCount,
  isDayGridView,
  isListView,
  isMultiDayTimeGridPinchZoomSupported,
  isResourceTimelineView,
  isRollingMultiView,
  isTimeGridView,
  negateDurationDelta,
  parseSpanShorthand,
  pickInheritedEmbeddedSpans,
  pickViewSpans,
  resolveEffectiveViewSpan,
  resolveEmbeddedViewAndSpans,
  resolveNavigationSteps,
  resolveViewSpans,
  sanitizeViewForCategorization,
  shouldInheritEmbeddedDuration
} from './ViewRegistry';

describe('ViewRegistry', () => {
  describe('family predicates', () => {
    it('identifies dayGrid family views', () => {
      expect(isDayGridView('dayGridMonth')).toBe(true);
      expect(isDayGridView('dayGridMultiWeek')).toBe(true);
      expect(isDayGridView('timeGridWeek')).toBe(false);
    });

    it('identifies timeGrid, list, and resourceTimeline families', () => {
      expect(isTimeGridView('timeGridWeek')).toBe(true);
      expect(isTimeGridView('timeGridMultiDay')).toBe(true);
      expect(isTimeGridView('timeGrid3Days')).toBe(true);
      expect(isListView('listWeek')).toBe(true);
      expect(isListView('listMulti')).toBe(true);
      expect(isResourceTimelineView('resourceTimelineWeek')).toBe(true);
      expect(isResourceTimelineView('resourceTimelineMulti')).toBe(true);
    });

    it('supports pinch zoom on day, 3-day, and multi-day timeGrid views', () => {
      expect(isMultiDayTimeGridPinchZoomSupported('timeGridDay')).toBe(true);
      expect(isMultiDayTimeGridPinchZoomSupported('timeGrid3Days')).toBe(true);
      expect(isMultiDayTimeGridPinchZoomSupported('timeGridMultiDay')).toBe(true);
      expect(isMultiDayTimeGridPinchZoomSupported('timeGridWeek')).toBe(false);
    });
  });

  describe('clamping & shorthand duration parsing', () => {
    it('clamps multiWeekCount to [2, 8] with default 4', () => {
      expect(clampMultiWeekCount(undefined)).toBe(4);
      expect(clampMultiWeekCount(1)).toBe(2);
      expect(clampMultiWeekCount(4)).toBe(4);
      expect(clampMultiWeekCount(12)).toBe(8);
    });

    it('clamps multiDayCount to [2, 7] with default 3', () => {
      expect(clampMultiDayCount(undefined)).toBe(3);
      expect(clampMultiDayCount(1)).toBe(2);
      expect(clampMultiDayCount(5)).toBe(5);
      expect(clampMultiDayCount(10)).toBe(7);
    });

    it('parses duration shorthand strings and objects', () => {
      expect(parseSpanShorthand('4w')).toEqual({ unit: 'week', count: 4 });
      expect(parseSpanShorthand('2 weeks')).toEqual({ unit: 'week', count: 2 });
      expect(parseSpanShorthand('5d')).toEqual({ unit: 'day', count: 5 });
      expect(parseSpanShorthand('14 days')).toEqual({ unit: 'day', count: 14 });
      expect(parseSpanShorthand({ unit: 'week', count: 3 })).toEqual({ unit: 'week', count: 3 });
      expect(parseSpanShorthand('invalid')).toBeUndefined();
      expect(parseSpanShorthand('0d')).toBeUndefined();
    });

    it('resolves embedded view and spans from shorthand duration', () => {
      expect(resolveEmbeddedViewAndSpans(undefined, '4w')).toEqual({
        resolvedView: 'dayGridMultiWeek',
        spans: { multiWeekCount: 4 }
      });
      expect(resolveEmbeddedViewAndSpans(undefined, '5d')).toEqual({
        resolvedView: 'timeGridMultiDay',
        spans: { multiDayCount: 5 }
      });
      expect(resolveEmbeddedViewAndSpans('listWeek', '14d')).toEqual({
        resolvedView: 'listMulti',
        spans: { listSpan: { unit: 'day', count: 14 } }
      });
      expect(resolveEmbeddedViewAndSpans('resourceTimelineWeek', '3w')).toEqual({
        resolvedView: 'resourceTimelineMulti',
        spans: { timelineSpan: { unit: 'week', count: 3 } }
      });
      // Explicit dayGridMonth stays dayGridMonth
      expect(resolveEmbeddedViewAndSpans('dayGridMonth', '4w')).toEqual({
        resolvedView: 'dayGridMonth',
        spans: {}
      });
    });
  });

  describe('universal dual-step navigation law', () => {
    it('resolves effective spans for all views', () => {
      expect(resolveEffectiveViewSpan('dayGridMultiWeek', { multiWeekCount: 4 })).toEqual({
        unit: 'week',
        count: 4
      });
      expect(resolveEffectiveViewSpan('timeGridMultiDay', { multiDayCount: 5 })).toEqual({
        unit: 'day',
        count: 5
      });
      expect(resolveEffectiveViewSpan('timeGrid3Days')).toEqual({
        unit: 'day',
        count: 3
      });
    });

    it('uses parent unit for single-unit views', () => {
      expect(resolveNavigationSteps('timeGridDay')).toMatchObject({
        fineStep: { days: 1 },
        coarseStep: { weeks: 1 }
      });
      expect(resolveNavigationSteps('timeGridWeek')).toMatchObject({
        fineStep: { weeks: 1 },
        coarseStep: { months: 1 }
      });
      expect(resolveNavigationSteps('listWeek')).toMatchObject({
        fineStep: { weeks: 1 },
        coarseStep: { months: 1 }
      });
      expect(resolveNavigationSteps('resourceTimelineWeek')).toMatchObject({
        fineStep: { weeks: 1 },
        coarseStep: { months: 1 }
      });
      expect(resolveNavigationSteps('dayGridMonth')).toMatchObject({
        fineStep: { months: 1 },
        coarseStep: { years: 1 }
      });
    });

    it('uses 1 unit fine step and N units coarse step for multi-unit views', () => {
      expect(resolveNavigationSteps('dayGridMultiWeek', { multiWeekCount: 4 })).toMatchObject({
        fineStep: { weeks: 1 },
        coarseStep: { weeks: 4 }
      });
      expect(resolveNavigationSteps('timeGridMultiDay', { multiDayCount: 5 })).toMatchObject({
        fineStep: { days: 1 },
        coarseStep: { days: 5 }
      });
      expect(resolveNavigationSteps('timeGrid3Days')).toMatchObject({
        fineStep: { days: 1 },
        coarseStep: { days: 3 }
      });
      expect(
        resolveNavigationSteps('listMulti', { listSpan: { unit: 'day', count: 14 } })
      ).toMatchObject({
        fineStep: { days: 1 },
        coarseStep: { days: 14 }
      });
      expect(
        resolveNavigationSteps('resourceTimelineMulti', {
          timelineSpan: { unit: 'week', count: 3 }
        })
      ).toMatchObject({
        fineStep: { weeks: 1 },
        coarseStep: { weeks: 3 }
      });
    });

    it('negates duration deltas cleanly', () => {
      expect(negateDurationDelta({ weeks: 4 })).toEqual({ weeks: -4 });
      expect(negateDurationDelta({ days: 0 })).toEqual({ days: 0 });
    });
  });

  describe('SSOT span helpers, categorization guard, and 1d/1w duration handling', () => {
    it('picks, resolves, and assigns ViewSpanSettings without leaking undefined keys', () => {
      const picked = pickViewSpans({ multiWeekCount: 4, multiDayCount: undefined });
      expect(picked).toEqual({ multiWeekCount: 4 });
      expect('multiDayCount' in picked).toBe(false);

      const resolved = resolveViewSpans(
        { multiWeekCount: undefined },
        { multiDayCount: 5 },
        { multiWeekCount: 6, multiDayCount: 3 }
      );
      expect(resolved).toEqual({ multiWeekCount: 6, multiDayCount: 5 });

      const target: Record<string, unknown> = { multiWeekCount: 4, multiDayCount: 5 };
      assignViewSpans(target, { multiWeekCount: 6 });
      expect(target).toEqual({ multiWeekCount: 6 });
    });

    it('sanitizes resourceTimeline views when categorization is disabled', () => {
      expect(sanitizeViewForCategorization('resourceTimelineMulti', false, false)).toBe(
        'timeGridWeek'
      );
      expect(sanitizeViewForCategorization('resourceTimelineWeek', false, true)).toBe(
        'timeGrid3Days'
      );
      expect(sanitizeViewForCategorization('resourceTimelineMulti', true, false)).toBe(
        'resourceTimelineMulti'
      );
    });

    it('restricts top-level duration inheritance to rolling or omitted child views', () => {
      expect(isRollingMultiView('dayGridMultiWeek')).toBe(true);
      expect(isRollingMultiView('listWeek')).toBe(false);
      expect(shouldInheritEmbeddedDuration(undefined)).toBe(true);
      expect(shouldInheritEmbeddedDuration('timeGridMultiDay')).toBe(true);
      expect(shouldInheritEmbeddedDuration('listWeek')).toBe(false);
    });

    it('handles 1d and 1w duration shorthands without clamping up to 2', () => {
      expect(resolveEmbeddedViewAndSpans(undefined, '1d')).toEqual({
        resolvedView: 'timeGridDay',
        spans: {}
      });
      expect(resolveEmbeddedViewAndSpans('listWeek', '1d')).toEqual({
        resolvedView: 'listMulti',
        spans: { listSpan: { unit: 'day', count: 1 } }
      });
      expect(
        resolveEffectiveViewSpan('listMulti', { listSpan: { unit: 'day', count: 1 } })
      ).toEqual({
        unit: 'day',
        count: 1
      });
      expect(resolveEmbeddedViewAndSpans('resourceTimelineMulti', '1w')).toEqual({
        resolvedView: 'resourceTimelineWeek',
        spans: {}
      });
      expect(resolveEmbeddedViewAndSpans(undefined, '1w')).toEqual({
        resolvedView: 'timeGridWeek',
        spans: {}
      });
      expect(resolveEmbeddedViewAndSpans('dayGridMultiWeek', '1w')).toEqual({
        resolvedView: 'timeGridWeek',
        spans: {}
      });
      expect(resolveEmbeddedViewAndSpans('dayGridMultiWeek', '14d')).toEqual({
        resolvedView: 'dayGridMultiWeek',
        spans: { multiWeekCount: 2 }
      });
    });

    it('inherits only matching rolling spans for explicit layout.views children', () => {
      const parentSpans = {
        multiWeekCount: 4,
        multiDayCount: 5,
        listSpan: { unit: 'day' as const, count: 14 },
        timelineSpan: { unit: 'week' as const, count: 3 }
      };

      expect(pickInheritedEmbeddedSpans(parentSpans, undefined)).toEqual(parentSpans);
      expect(pickInheritedEmbeddedSpans(parentSpans, 'timeGridWeek')).toEqual({});
      expect(pickInheritedEmbeddedSpans(parentSpans, 'listWeek')).toEqual({});
      expect(pickInheritedEmbeddedSpans(parentSpans, 'resourceTimelineWeek')).toEqual({});
      expect(pickInheritedEmbeddedSpans(parentSpans, 'timeGridMultiDay')).toEqual({
        multiDayCount: 5
      });
      expect(pickInheritedEmbeddedSpans(parentSpans, 'dayGridMultiWeek')).toEqual({
        multiWeekCount: 4
      });
    });
  });
});
