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

/**
 * SLOT-B — QUYẾT ĐỊNH nhận/từ chối một lịch mới theo ngân sách phút. Hàm THUẦN: model (SQL thật) và fake-models (bộ nhớ)
 * cùng gọi hàm này, chỉ khác cách thu thập số phút đã dùng.
 *
 * Thứ tự kiểm (khớp thứ tự lấy khóa): (5) làn bác sĩ → (6) làn dịch vụ.
 *  - hotel: đếm số lịch cũ (`serviceCount >= capacity` → 'full'), KHÔNG cộng phút, KHÔNG có làn bác sĩ.
 *  - medical có bác sĩ đề nghị: quỹ 90 phút RIÊNG của bác sĩ đó trong khung (toàn hệ thống) → hết: 'vet_slot_taken'.
 *  - medical KHÔNG chọn bác sĩ ("cơ sở sắp xếp") và cơ sở CÓ bác sĩ đủ điều kiện (`pool.eligible` khác rỗng):
 *      (a) Σ remaining − unassignedMinutes ≥ duration  và  (b) có ít nhất một bác sĩ remaining ≥ duration → không thỏa: 'full'.
 *    Cơ sở không có bác sĩ đủ điều kiện: bỏ qua bước này (giữ hành vi cũ: vẫn nhận, chỉ bị trần làn dịch vụ).
 *  - medical/grooming: làn dịch vụ, ngân sách `slotMinutes × capacity` → 'full'.
 * @param {object} p
 * @param {'medical'|'grooming'|'hotel'|string} p.category
 * @param {number} p.durationMinutes thời lượng dịch vụ tại thời điểm đặt
 * @param {number} p.slotMinutes ngân sách một làn trong một khung (90)
 * @param {number} p.capacity SlotCapacity của dịch vụ
 * @param {number} p.serviceUsedMinutes tổng phút các lịch còn hiệu lực của dịch vụ trong khung
 * @param {number} p.serviceCount số lịch (không hủy) của dịch vụ trong khung — chỉ dùng cho hotel
 * @param {{usedMinutes:number}|null} p.preferredVet làn bác sĩ đề nghị (null nếu không chọn)
 * @param {{eligible:Array<{vetId:string,usedMinutes:number}>, unassignedMinutes:number}|null} p.pool quỹ chung khi không chọn bác sĩ
 * @returns {{ok:true}|{ok:false,reason:'vet_slot_taken'|'full'}}
 */
function decideBooking({ category, durationMinutes, slotMinutes, capacity, serviceUsedMinutes = 0, serviceCount = 0, preferredVet = null, pool = null }) {
  if (category === 'hotel') {
    return serviceCount >= capacity ? { ok: false, reason: 'full' } : { ok: true };
  }
  if (category === 'medical') {
    if (preferredVet) {
      if (!fits({ usedMinutes: preferredVet.usedMinutes, durationMinutes, budgetMinutes: slotMinutes })) return { ok: false, reason: 'vet_slot_taken' };
    } else if (pool && Array.isArray(pool.eligible) && pool.eligible.length > 0) {
      const lefts = pool.eligible.map((v) => remaining({ usedMinutes: v.usedMinutes, budgetMinutes: slotMinutes }));
      const total = lefts.reduce((a, b) => a + b, 0);
      const best = Math.max(...lefts);
      if (total - Number(pool.unassignedMinutes || 0) < durationMinutes || best < durationMinutes) return { ok: false, reason: 'full' };
    }
  }
  const budget = slotBudget({ slotMinutes, capacity });
  if (!fits({ usedMinutes: serviceUsedMinutes, durationMinutes, budgetMinutes: budget })) return { ok: false, reason: 'full' };
  return { ok: true };
}

/** ETA từ kết quả truy vấn: `ahead` = số lịch còn hiệu lực đứng trước, `minutes` = tổng phút của chúng. null → không có ETA. */
function etaFromAhead(time, ahead, minutes) {
  if (ahead === null || ahead === undefined) return { queueOrder: null, etaTime: null };
  return { queueOrder: Number(ahead) + 1, etaTime: addMinutesHHmm(time, Number(minutes) || 0) };
}

module.exports = { ACTIVE_STATUSES, isActiveStatus, slotBudget, fits, remaining, sumActiveMinutes, computeEtas, addMinutesHHmm, decideBooking, etaFromAhead };
