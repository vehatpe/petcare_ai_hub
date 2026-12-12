'use strict';

/**
 * SLOT-A — hàm thuần cho NGÂN SÁCH PHÚT của một khung giờ. Không I/O.
 * Một khung có ngân sách `slotMinutes × capacity` phút; nhiều lịch chiếm cộng dồn theo thời lượng dịch vụ.
 * "Còn hiệu lực" = pending | confirmed | completed (cancelled / no_show không chiếm chỗ).
 * Hotel (lưu trú) KHÔNG dùng các hàm này: giữ cách đếm số lượng theo `SlotCapacity`.
 */
const { addMinutesHHmm } = require('./time-slots');

const ACTIVE_STATUSES = Object.freeze(['pending', 'confirmed', 'completed']);

const isActiveStatus = (status) => ACTIVE_STATUSES.includes(status);

const isPositiveInt = (n) => Number.isInteger(n) && n > 0;

/** Ngân sách phút của một làn trong một khung: slotMinutes × capacity. */
function slotBudget({ slotMinutes, capacity }) {
  if (!isPositiveInt(slotMinutes) || !isPositiveInt(capacity)) {
    throw new TypeError('slotBudget: slotMinutes và capacity phải là số nguyên dương.');
  }
  return slotMinutes * capacity;
}

/** Thêm một lịch `durationMinutes` có còn vừa ngân sách không (đúng đầy vẫn vừa). */
function fits({ usedMinutes, durationMinutes, budgetMinutes }) {
  const used = Number(usedMinutes);
  const dur = Number(durationMinutes);
  const budget = Number(budgetMinutes);
  if (![used, dur, budget].every(Number.isFinite) || used < 0 || dur <= 0 || budget < 0) return false;
  return used + dur <= budget;
}

/** Số phút còn lại (≥ 0). */
function remaining({ usedMinutes, budgetMinutes }) {
  const left = Number(budgetMinutes) - Number(usedMinutes);
  return Number.isFinite(left) && left > 0 ? left : 0;
}

/** Tổng thời lượng các lịch còn hiệu lực trong một danh sách. */
function sumActiveMinutes(bookings) {
  return (bookings || []).reduce((sum, b) => (isActiveStatus(b.status) ? sum + Number(b.durationMinutes || 0) : sum), 0);
}

const toTime = (v) => {
  if (v instanceof Date) return v.getTime();
  const n = new Date(v).getTime();
  return Number.isFinite(n) ? n : 0;
};
const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Giờ dự kiến (ETA) của các lịch trong MỘT làn, MỘT khung.
 * Thứ tự: theo thứ tự đặt (createdAt, rồi bookingId để phân giải khi cùng thời điểm).
 * ETA = giờ mở khung + tổng thời lượng các lịch còn hiệu lực đặt TRƯỚC nó. Lịch không còn hiệu lực → null.
 * @param {Array<{bookingId:string,status:string,durationMinutes:number,createdAt:Date|string}>} bookingsInLane
 * @param {string} slotStartHHmm giờ mở khung 'HH:mm'
 * @returns {Object<string,string|null>} bookingId → 'HH:mm' | null (giờ vượt nửa đêm → null)
 */
function computeEtas(bookingsInLane, slotStartHHmm) {
  const result = {};
  const ordered = [...(bookingsInLane || [])].sort(
    (a, b) => toTime(a.createdAt) - toTime(b.createdAt) || cmpStr(String(a.bookingId), String(b.bookingId))
  );
  let offset = 0;
  for (const b of ordered) {
    if (!isActiveStatus(b.status)) {
      result[b.bookingId] = null;
      continue;
    }
    result[b.bookingId] = addMinutesHHmm(slotStartHHmm, offset);
    offset += Number(b.durationMinutes || 0);
  }
  return result;
}

module.exports = { ACTIVE_STATUSES, isActiveStatus, slotBudget, fits, remaining, sumActiveMinutes, computeEtas, addMinutesHHmm };
