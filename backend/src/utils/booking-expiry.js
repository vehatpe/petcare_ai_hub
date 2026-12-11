'use strict';
/**
 * R3: quy tắc lịch `pending` hết hạn xác nhận (hàm thuần, không đụng DB/đồng hồ hệ thống).
 *
 * Một lịch `pending` bị hệ thống tự hủy khi:
 *  - 'stale'     : đã chờ xác nhận QUÁ `pendingTtlHours` giờ (tính từ mốc bắt đầu chờ), HOẶC
 *  - 'too_close' : còn DƯỚI `minLeadMinutes` phút tới giờ hẹn (giờ dự án) mà vẫn chưa xác nhận,
 *                  nhưng CHỈ sau khi đã chờ quá `graceMinutes` phút (ân hạn cho lịch đặt gấp, tránh hủy ngay lập tức).
 *
 * Mốc bắt đầu chờ (`pendingSince`) = muộn hơn giữa `createdAt` và lần chuyển chi nhánh gần nhất:
 * chuyển chi nhánh đưa lịch về `pending` nhưng giữ nguyên `CreatedAt`, nên nếu chỉ dùng `createdAt` thì
 * lịch vừa được khách chuyển có thể bị hủy ngay.
 *
 * Mọi biên đều "quá/dưới" theo nghĩa chặt: đúng 24h, đúng 120 phút, đúng 30 phút ân hạn CHƯA hết hạn.
 */
const { minutesUntil } = require('./booking-state');
const { nowInTz } = require('./time');

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DEFAULT_TZ = 'Asia/Ho_Chi_Minh';
const DEFAULT_POLICY = Object.freeze({ pendingTtlHours: 24, minLeadMinutes: 120, graceMinutes: 30, timezone: DEFAULT_TZ });

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Chuẩn hóa tham số; giá trị thiếu/sai kiểu rơi về mặc định (cấu hình thật đã được kiểm biên ở config). */
function resolvePolicy(opts = {}) {
  const o = opts || {};
  const num = (v, def) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : def);
  return {
    pendingTtlHours: num(o.pendingTtlHours, DEFAULT_POLICY.pendingTtlHours),
    minLeadMinutes: num(o.minLeadMinutes, DEFAULT_POLICY.minLeadMinutes),
    graceMinutes: num(o.graceMinutes, DEFAULT_POLICY.graceMinutes),
    timezone: typeof o.timezone === 'string' && o.timezone ? o.timezone : DEFAULT_TZ
  };
}

/** Lấy chính sách từ `config` ứng dụng (`config.booking`, `config.timezone`). */
function policyFromConfig(config) {
  const b = (config && config.booking) || {};
  return resolvePolicy({
    pendingTtlHours: b.pendingTtlHours,
    minLeadMinutes: b.minLeadMinutes,
    graceMinutes: b.graceMinutes,
    timezone: config && config.timezone
  });
}

function toMs(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value) return Date.parse(value);
  return NaN;
}

/** Mốc bắt đầu chờ xác nhận (ms) = max(createdAt, lần chuyển chi nhánh gần nhất); NaN nếu thiếu `createdAt`. */
function pendingSinceMs(booking) {
  const created = toMs(booking && booking.createdAt);
  if (!Number.isFinite(created)) return NaN;
  const transferred = toMs(booking.transferredAt !== undefined ? booking.transferredAt : booking.transferredFrom && booking.transferredFrom.at);
  return Number.isFinite(transferred) && transferred > created ? transferred : created;
}

function hasSlot(booking) {
  return typeof booking.date === 'string' && YMD_RE.test(booking.date) && typeof booking.time === 'string' && HM_RE.test(booking.time);
}

/**
 * @param {{status:string, createdAt:string|Date, transferredAt?:string|Date, transferredFrom?:{at?:string}, date:string, time:string}} booking
 * @param {Date|number|string} now
 * @param {{pendingTtlHours?:number, minLeadMinutes?:number, graceMinutes?:number, timezone?:string}} [opts]
 * @returns {'stale'|'too_close'|null}
 */
function expiryReason(booking, now, opts = {}) {
  if (!booking || booking.status !== 'pending') return null;
  const nowMs = toMs(now);
  const since = pendingSinceMs(booking);
  if (!Number.isFinite(nowMs) || !Number.isFinite(since)) return null; // dữ liệu thiếu -> không hủy
  const policy = resolvePolicy(opts);
  const age = nowMs - since;
  if (age > policy.pendingTtlHours * HOUR_MS) return 'stale';
  if (hasSlot(booking) && age > policy.graceMinutes * MINUTE_MS) {
    const remaining = minutesUntil(booking.date, booking.time, new Date(nowMs), policy.timezone);
    if (remaining < policy.minLeadMinutes) return 'too_close';
  }
  return null;
}

/**
 * Thời điểm (ISO) mà lịch `pending` sẽ bị hủy nếu chưa được xác nhận (cơ sở cần xác nhận TRƯỚC mốc này); null khi không phải `pending`.
 * Nhất quán với `expiryReason`: lịch còn hạn tới đúng mốc này, quá mốc là hết hạn.
 */
function expiresAt(booking, opts = {}) {
  if (!booking || booking.status !== 'pending') return null;
  const since = pendingSinceMs(booking);
  if (!Number.isFinite(since)) return null;
  const policy = resolvePolicy(opts);
  let deadline = since + policy.pendingTtlHours * HOUR_MS;
  if (hasSlot(booking)) {
    // Giờ hẹn quy ra mili-giây qua phần chênh phút tại mốc `since` (cùng tiện ích thời gian với `cancel`).
    const remainingAtSince = minutesUntil(booking.date, booking.time, new Date(since), policy.timezone);
    const slotMs = Math.floor(since / MINUTE_MS) * MINUTE_MS + remainingAtSince * MINUTE_MS;
    const closeAt = Math.max(slotMs - policy.minLeadMinutes * MINUTE_MS, since + policy.graceMinutes * MINUTE_MS);
    deadline = Math.min(deadline, closeAt);
  }
  return new Date(deadline).toISOString();
}

/**
 * Ngưỡng cho vòng lọc thô trong SQL (phải là TẬP CHA của `expiryReason`; `expiryReason` chốt lại từng dòng):
 *  - stale     : mốc bắt đầu chờ < `staleBefore`
 *  - too_close : mốc bắt đầu chờ < `graceBefore` VÀ (ngày, giờ) hẹn < (`closeDate`, `closeTime`) theo giờ dự án
 */
function candidateWindow(now, opts = {}) {
  const nowMs = toMs(now);
  const policy = resolvePolicy(opts);
  const close = nowInTz(new Date(nowMs + policy.minLeadMinutes * MINUTE_MS), policy.timezone);
  return {
    staleBefore: new Date(nowMs - policy.pendingTtlHours * HOUR_MS),
    graceBefore: new Date(nowMs - policy.graceMinutes * MINUTE_MS),
    closeDate: close.date,
    closeTime: close.time
  };
}

module.exports = { DEFAULT_POLICY, resolvePolicy, policyFromConfig, pendingSinceMs, expiryReason, expiresAt, candidateWindow };
