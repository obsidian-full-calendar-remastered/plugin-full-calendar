/**
 * @file TasksUpdateTimeInLineStatus.test.ts
 * @brief updateTimeInLine in day planner format on tasks with non-standard
 *        status characters and list markers (issue #445).
 */

import { updateTimeInLine } from '../TasksPluginProvider';

const SCHEDULED = String.fromCodePoint(0x23f3);

const write = (line: string, start: string | null, end: string | null) =>
  updateTimeInLine(line, start, end, true, SCHEDULED, 'dayPlanner');

describe('updateTimeInLine day planner format', () => {
  it.each(['- [/]', '- [-]', '- [>]', '* [ ]', '+ [x]', '1. [/]', '  * [-]'])(
    'keeps "%s" in front of the time, and replaces or removes it',
    prefix => {
      const timed = `${prefix} 7:00 - 8:00 Task text`;

      expect(write(`${prefix} Task text`, '07:00', '08:00')).toBe(timed);
      expect(write(timed, '09:00', null)).toBe(`${prefix} 9:00 Task text`);
      expect(write(timed, null, null)).toBe(`${prefix} Task text`);
    }
  );
});
