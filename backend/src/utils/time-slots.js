'use strict';

/**
 * SLOT-0 — NGUỒN SỰ THẬT DUY NHẤT cho lưới khung giờ (backend).
 * Frontend có bản song song `frontend/js/config/time-slots.js`; test hợp đồng khẳng định hai bản giống hệt nhau.
 *
 * 6 khung × 90 phút: sáng 07:00, 08:30, 10:00 (kết thúc 11:30); chiều 14:00, 15:30, 17:00 (kết thúc 18:30).
 * `BookingTime` của một lịch hẹn = giờ MỞ khung.
 */
const SLOT_LENGTH_MINUTES = 90;
const TIME_SLOTS = Object.freeze(['07:00', '08:30', '10:00', '14:00', '15:30', '17:00']);

/**
 * Lưới 8 khung CŨ (trước SLOT-0). CHỈ để đọc/xử lý lịch hẹn và lịch làm việc cũ; KHÔNG dùng để nhận đặt lịch mới.
 */
const LEGACY_SLOT_TIMES = Object.freeze(['08:30', '09:30', '10:30', '14:00', '15:30', '16:30', '18:00', '19:30']);

/**
 * Ánh xạ khung mới ← các khung cũ tương ứng (dùng cho migration 026; 19:30 bị bỏ).
 * Migration 026 khai báo cùng bảng này trong SQL; test `slot-grid.test.js` đối chiếu hai bản.
 */
const LEGACY_SLOT_MAP = Object.freeze({
  '07:00': Object.freeze(['08:30']),
  '08:30': Object.freeze(['08:30', '09:30']),
  '10:00': Object.freeze(['09:30', '10:30']),
  '14:00': Object.freeze(['14:00']),
  '15:30': Object.freeze(['15:30', '16:30']),
  '17:00': Object.freeze(['16:30', '18:00'])
});

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Cộng phút vào giờ 'HH:mm' (không qua nửa đêm). Giờ sai định dạng → null. */
function addMinutesHHmm(hhmm, minutes) {
  const m = HHMM_RE.exec(String(hhmm));
  if (!m) return null;
  const total = Number(m[1]) * 60 + Number(m[2]) + Number(minutes);
  if (!Number.isFinite(total) || total < 0 || total >= 24 * 60) return null;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/** Giờ kết thúc của một khung (giờ mở + 90 phút). Giờ không thuộc lưới mới → null. */
function slotEnd(time) {
  if (!TIME_SLOTS.includes(time)) return null;
  return addMinutesHHmm(time, SLOT_LENGTH_MINUTES);
}

const isValidSlot = (time) => TIME_SLOTS.includes(time);

/**
 * Hàm thuần: đổi một tập khung giờ CŨ sang khung mới. Khung mới có mặt nếu có ÍT NHẤT MỘT khung cũ tương ứng trong tập.
 * - Dùng cho lịch MỞ (khung mới mở nếu có ≥ 1 khung cũ tương ứng đang mở) và
 *   lịch ĐÓNG/NGHỈ (khung mới đóng nếu có ≥ 1 khung cũ tương ứng đang đóng: bảo thủ, thà đóng thừa còn hơn mở nhầm).
 * - Giá trị không thuộc lưới cũ bị bỏ qua. Kết quả theo thứ tự của TIME_SLOTS, không trùng.
 * @param {Iterable<string>} legacySet
 * @returns {string[]}
 */
function mapLegacySlots(legacySet) {
  const have = new Set(legacySet || []);
  return TIME_SLOTS.filter((nt) => LEGACY_SLOT_MAP[nt].some((ot) => have.has(ot)));
}

module.exports = {
  SLOT_LENGTH_MINUTES,
  TIME_SLOTS,
  LEGACY_SLOT_TIMES,
  LEGACY_SLOT_MAP,
  addMinutesHHmm,
  slotEnd,
  isValidSlot,
  mapLegacySlots
};
