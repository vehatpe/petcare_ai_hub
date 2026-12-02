'use strict';

const { weekdayOf } = require('./time');

const WEEKDAY_LABELS = {
  1: 'Thứ Hai',
  2: 'Thứ Ba',
  3: 'Thứ Tư',
  4: 'Thứ Năm',
  5: 'Thứ Sáu',
  6: 'Thứ Bảy',
  7: 'Chủ Nhật'
};

/**
 * Pure check whether a provider is open on a given YYYY-MM-DD date and HH:MM slot.
 * Days off always close the whole day regardless of weekly schedule.
 * When custom is false, all slots are open on non-day-off dates.
 */
function isSlotOpen(schedule, date, time) {
  const daysOffSet = schedule && schedule.daysOffSet;
  if (daysOffSet && daysOffSet.has(date)) return false;
  if (!schedule || !schedule.custom) return true;
  const wd = weekdayOf(date);
  const allowed = schedule.weeklyMap && schedule.weeklyMap.get(wd);
  return Boolean(allowed && allowed.has(time));
}

function toScheduleCheck(data) {
  const weeklyMap = new Map();
  if (data && data.custom && Array.isArray(data.weeklyRows)) {
    for (const row of data.weeklyRows) {
      const wd = Number(row.Weekday);
      if (!weeklyMap.has(wd)) weeklyMap.set(wd, new Set());
      weeklyMap.get(wd).add(row.SlotTime);
    }
  }
  const daysOffSet = new Set(Array.isArray(data?.daysOff) ? data.daysOff.map((d) => d.date) : []);
  return { custom: Boolean(data && data.custom), weeklyMap, daysOffSet };
}

module.exports = { WEEKDAY_LABELS, isSlotOpen, toScheduleCheck };
