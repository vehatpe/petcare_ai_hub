'use strict';

const { TIME_SLOTS } = require('./time-slots');
const { formatWeeklyDto } = require('../services/provider-schedule.service');

/**
 * Hình thức làm việc của bác sĩ tại MỘT cơ sở (cột Vet_Facilities.WorkMode, migration 030):
 * - full_time: cơ hữu; theo giờ mở cửa cơ sở (ScheduleCustom = 0); cơ sở này là "cơ sở nhà" (Users.ProviderId).
 * - shift: theo ca; bác sĩ tự chọn khung giờ tuần (ScheduleCustom = 1); không có cơ sở nhà.
 * Mỗi bác sĩ chỉ có tối đa MỘT liên kết full_time (active hoặc đang xin).
 */
const WORK_MODES = Object.freeze(['full_time', 'shift']);
const MAX_CONFLICTS_SHOWN = 30;

/** undefined/null/'' -> fallback; giá trị hợp lệ -> chính nó; còn lại -> null (không hợp lệ). */
function parseWorkMode(value, fallback = 'shift') {
  if (value === undefined || value === null || value === '') return fallback;
  return typeof value === 'string' && WORK_MODES.includes(value) ? value : null;
}

/** Các ô (thứ, giờ) bật ở CẢ HAI bản đồ Map<weekday, Set<slot>>. */
function overlapSlots(mapA, mapB) {
  const out = [];
  for (let wd = 1; wd <= 7; wd += 1) {
    const a = mapA.get(wd);
    const b = mapB.get(wd);
    if (!a || !b) continue;
    for (const time of TIME_SLOTS) {
      if (a.has(time) && b.has(time)) out.push({ weekday: wd, time });
    }
  }
  return out;
}

/** Giao hai bản đồ khung giờ. */
function intersectMaps(mapA, mapB) {
  const out = new Map();
  for (let wd = 1; wd <= 7; wd += 1) {
    const a = mapA.get(wd) || new Set();
    const b = mapB.get(wd) || new Set();
    out.set(wd, new Set([...a].filter((t) => b.has(t))));
  }
  return out;
}

const LABELS = formatWeeklyDto(false, []).map((d) => d.label);
function weekdayLabel(weekday) {
  return LABELS[weekday - 1] || `Thứ ${weekday}`;
}

/** Dữ liệu `data` của lỗi 409 liệt kê ô vướng (tối đa MAX_CONFLICTS_SHOWN), mỗi ô kèm cơ sở vướng. */
function conflictData(items) {
  const list = items.map((c) => ({
    providerId: c.providerId,
    providerName: c.providerName,
    weekday: c.weekday,
    label: weekdayLabel(c.weekday),
    time: c.time,
    ...(c.date ? { date: c.date } : {})
  }));
  return { conflicts: list.slice(0, MAX_CONFLICTS_SHOWN), conflictTotal: list.length };
}

module.exports = { WORK_MODES, parseWorkMode, overlapSlots, intersectMaps, weekdayLabel, conflictData };
