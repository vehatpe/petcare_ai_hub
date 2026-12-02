'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { weekdayOf } = require('../src/utils/time');
const { isSlotOpen, toScheduleCheck } = require('../src/utils/schedule');

test('weekdayOf computes ISO weekday 1..7 purely in UTC', () => {
  assert.equal(weekdayOf('2026-12-07'), 1); // Monday
  assert.equal(weekdayOf('2026-12-13'), 7); // Sunday
  assert.equal(weekdayOf('2028-02-29'), 2); // Leap day (Tuesday)
});

test('isSlotOpen handles custom=false, missing weekday, day off override, and all-closed', () => {
  const monday = '2026-12-07';
  const tuesday = '2026-12-08';

  assert.equal(isSlotOpen({ custom: false, weeklyMap: new Map(), daysOffSet: new Set() }, monday, '08:30'), true);
  assert.equal(isSlotOpen({ custom: false, weeklyMap: new Map(), daysOffSet: new Set([monday]) }, monday, '08:30'), false);

  const weeklyMap = new Map([[1, new Set(['08:30', '09:30'])]]);
  assert.equal(isSlotOpen({ custom: true, weeklyMap, daysOffSet: new Set() }, monday, '08:30'), true);
  assert.equal(isSlotOpen({ custom: true, weeklyMap, daysOffSet: new Set() }, monday, '14:00'), false);
  assert.equal(isSlotOpen({ custom: true, weeklyMap, daysOffSet: new Set() }, tuesday, '08:30'), false);
  assert.equal(isSlotOpen({ custom: true, weeklyMap, daysOffSet: new Set([monday]) }, monday, '08:30'), false);
  assert.equal(isSlotOpen({ custom: true, weeklyMap: new Map(), daysOffSet: new Set() }, monday, '08:30'), false);
});

test('isSlotOpen handles overridesMap (custom opens closed weekday, custom narrows open weekday, closed wins, custom=false + override)', () => {
  const monday = '2026-12-07';
  const tuesday = '2026-12-08';
  const wednesday = '2026-12-09';
  const weeklyMap = new Map([[1, new Set(['08:30', '09:30'])]]); // Monday open 08:30, 09:30; Tuesday closed
  const overridesMap = new Map([
    [monday, { mode: 'custom', slots: new Set(['08:30', '14:00']) }],
    [tuesday, { mode: 'custom', slots: new Set(['14:00']) }],
    [wednesday, { mode: 'closed', slots: new Set() }]
  ]);

  // custom override opens slot on closed weekday (Tuesday)
  assert.equal(isSlotOpen({ custom: true, weeklyMap, overridesMap }, tuesday, '14:00'), true);
  assert.equal(isSlotOpen({ custom: true, weeklyMap, overridesMap }, tuesday, '08:30'), false);

  // custom override narrows/replaces open weekday (Monday: 09:30 removed, 14:00 added)
  assert.equal(isSlotOpen({ custom: true, weeklyMap, overridesMap }, monday, '08:30'), true);
  assert.equal(isSlotOpen({ custom: true, weeklyMap, overridesMap }, monday, '09:30'), false);
  assert.equal(isSlotOpen({ custom: true, weeklyMap, overridesMap }, monday, '14:00'), true);

  // closed override wins
  assert.equal(isSlotOpen({ custom: false, weeklyMap: new Map(), overridesMap }, wednesday, '08:30'), false);

  // custom=false + custom override still restricts to override slots
  assert.equal(isSlotOpen({ custom: false, weeklyMap: new Map(), overridesMap }, tuesday, '14:00'), true);
  assert.equal(isSlotOpen({ custom: false, weeklyMap: new Map(), overridesMap }, tuesday, '08:30'), false);

  // toScheduleCheck builds overridesMap and defaults missing mode to closed
  const checked = toScheduleCheck({
    custom: true,
    weeklyRows: [{ Weekday: 1, SlotTime: '08:30' }],
    daysOff: [
      { date: tuesday, mode: 'custom', slots: ['14:00'], reason: 'Làm chiều' },
      { date: wednesday, reason: 'Nghỉ lễ' }
    ]
  });
  assert.equal(isSlotOpen(checked, monday, '08:30'), true);
  assert.equal(isSlotOpen(checked, tuesday, '14:00'), true);
  assert.equal(isSlotOpen(checked, tuesday, '08:30'), false);
  assert.equal(isSlotOpen(checked, wednesday, '08:30'), false);
  assert.equal(checked.overridesMap.get(tuesday).reason, 'Làm chiều');
});
