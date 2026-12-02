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
 * Date overrides (overridesMap) take precedence over weekly schedule:
 * - mode='closed' -> false
 * - mode='custom' -> slots.has(time) (even when weekly schedule is closed or custom=false)
 * Legacy daysOffSet is still respected as closed for backward compatibility.
 * When custom is false and no override exists, all slots are open.
 */
function isSlotOpen(schedule, date, time) {
  const ov = schedule && schedule.overridesMap && schedule.overridesMap.get(date);
  if (ov) {
    if (ov.mode === 'closed') return false;
    if (ov.mode === 'custom') return Boolean(ov.slots && ov.slots.has(time));
  }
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
  const daysOffSet = new Set();
  const overridesMap = new Map();
  if (Array.isArray(data?.daysOff)) {
    for (const d of data.daysOff) {
      const mode = d.mode === 'custom' ? 'custom' : 'closed';
      const slots = new Set(mode === 'custom' && Array.isArray(d.slots) ? d.slots : []);
      overridesMap.set(d.date, { mode, slots, reason: d.reason ?? null });
      if (mode === 'closed') daysOffSet.add(d.date);
    }
  }
  return { custom: Boolean(data && data.custom), weeklyMap, daysOffSet, overridesMap };
}

module.exports = { WEEKDAY_LABELS, isSlotOpen, toScheduleCheck };
