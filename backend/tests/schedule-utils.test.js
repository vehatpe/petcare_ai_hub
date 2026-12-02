'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { weekdayOf } = require('../src/utils/time');
const { isSlotOpen } = require('../src/utils/schedule');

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
