'use strict';
/**
 * R4: quy tắc NHẮC LỊCH (hàm thuần, không đụng DB/đồng hồ hệ thống).
 *
 * Một lịch được nhắc khi đồng thời:
 *  - `status === 'confirmed'` (lịch chờ xác nhận/đã hủy/đã hoàn tất/vắng mặt KHÔNG được nhắc);
 *  - chưa nhắc lần nào (`reminderSentAt` rỗng) — mỗi lịch chỉ nhắc MỘT lần;
 *  - số phút còn lại tới giờ hẹn (theo múi giờ dự án) `<= leadHours * 60` VÀ `> minMinutes`.
 *
 * Số phút còn lại tính ở độ phân giải PHÚT (cùng `minutesUntil` dùng cho cửa sổ hủy), nên mọi biên theo nghĩa:
 *  đúng 24h còn lại -> nhắc; 24h01 -> chưa; đúng 60 phút -> KHÔNG nhắc (cần > 60); 61 phút -> nhắc.
 * Lịch được xác nhận muộn (còn < 24h) đủ điều kiện ngay ở lần quét kế tiếp.
 */
const { minutesUntil } = require('./booking-state');
const { nowInTz } = require('./time');

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DEFAULT_TZ = 'Asia/Ho_Chi_Minh';
const DEFAULT_POLICY = Object.freeze({ leadHours: 24, minMinutes: 60, timezone: DEFAULT_TZ });

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Chuẩn hóa tham số; giá trị thiếu/sai kiểu rơi về mặc định (cấu hình thật đã được kiểm biên ở config). */
function resolvePolicy(opts = {}) {
  const o = opts || {};
  const num = (v, def, min) => (typeof v === 'number' && Number.isFinite(v) && v >= min ? v : def);
  return {
    leadHours: num(o.leadHours, DEFAULT_POLICY.leadHours, 1),
    minMinutes: num(o.minMinutes, DEFAULT_POLICY.minMinutes, 0),
    timezone: typeof o.timezone === 'string' && o.timezone ? o.timezone : DEFAULT_TZ
  };
}

/** Lấy chính sách từ `config` ứng dụng (`config.booking.reminderLeadHours/reminderMinMinutes`, `config.timezone`). */
function policyFromConfig(config) {
  const b = (config && config.booking) || {};
  return resolvePolicy({
    leadHours: b.reminderLeadHours,
    minMinutes: b.reminderMinMinutes,
    timezone: config && config.timezone
  });
}

function hasSlot(booking) {
  return typeof booking.date === 'string' && YMD_RE.test(booking.date) && typeof booking.time === 'string' && HM_RE.test(booking.time);
}

function toMs(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value) return Date.parse(value);
  return NaN;
}

/**
 * @param {{status:string, date:string, time:string, reminderSentAt?:string|Date|null}} booking
 * @param {Date|number|string} now
 * @param {{leadHours?:number, minMinutes?:number, timezone?:string}} [opts]
 * @returns {boolean}
 */
function isReminderDue(booking, now, opts = {}) {
  if (!booking || booking.status !== 'confirmed') return false;
  if (booking.reminderSentAt) return false;
  if (!hasSlot(booking)) return false; // dữ liệu thiếu -> không nhắc
  const nowMs = toMs(now);
  if (!Number.isFinite(nowMs)) return false;
  const policy = resolvePolicy(opts);
  const remaining = minutesUntil(booking.date, booking.time, new Date(nowMs), policy.timezone);
  return remaining <= policy.leadHours * 60 && remaining > policy.minMinutes;
}

/**
 * Ngưỡng cho vòng lọc thô trong SQL (PHẢI là tập CHA của `isReminderDue`; `isReminderDue` chốt lại từng dòng):
 * lịch có (ngày, giờ) hẹn trong khoảng [from, to] theo giờ dự án, cả hai đầu ĐÓNG để không bao giờ lọt biên do làm tròn phút.
 */
function candidateWindow(now, opts = {}) {
  const nowMs = toMs(now);
  const policy = resolvePolicy(opts);
  const from = nowInTz(new Date(nowMs + policy.minMinutes * MINUTE_MS), policy.timezone);
  const to = nowInTz(new Date(nowMs + policy.leadHours * HOUR_MS), policy.timezone);
  return { fromDate: from.date, fromTime: from.time, toDate: to.date, toTime: to.time };
}

module.exports = { DEFAULT_POLICY, resolvePolicy, policyFromConfig, isReminderDue, candidateWindow };
