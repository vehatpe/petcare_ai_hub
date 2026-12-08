'use strict';
/**
 * Danh mục loại thông báo trong ứng dụng (F6-A: chỉ khung + 2 loại thử).
 * Các loại thật do F6-B/F6-C thêm vào DEFINITIONS.
 *
 * Quy tắc quyền riêng tư (bắt buộc cho mọi loại):
 *  - `params` CHỈ nhận id, tên dịch vụ/cơ sở/bác sĩ và ngày giờ đã định dạng.
 *  - KHÔNG nhận ghi chú tự do, bình luận, nội dung chat, số điện thoại, email.
 *  - Mỗi loại khai báo danh sách `allowed`; khóa lạ trong `params` làm `build` ném lỗi (không âm thầm bỏ qua).
 *  - Mọi chuỗi đưa vào nội dung đều bị bỏ ký tự điều khiển và cắt độ dài.
 */

const TITLE_MAX = 200;
const BODY_MAX = 500;
const LINK_MAX = 300;

/** Loại thông báo (đóng băng). Giá trị là chuỗi lưu ở cột `Type` (VARCHAR(50)). */
const NOTIFICATION_TYPES = Object.freeze({
  SYSTEM_TEST: 'system.test',
  SYSTEM_TEST_BOOKING: 'system.test_booking',
  // F6-B: sự kiện đặt lịch
  BOOKING_CREATED: 'booking.created',
  BOOKING_CONFIRMED: 'booking.confirmed',
  BOOKING_CANCELLED_BY_CUSTOMER: 'booking.cancelled_by_customer',
  BOOKING_CANCELLED_BY_PROVIDER: 'booking.cancelled_by_provider',
  BOOKING_COMPLETED: 'booking.completed',
  BOOKING_TRANSFERRED: 'booking.transferred',
  BOOKING_VET_ASSIGNED: 'booking.vet_assigned',
  BOOKING_VET_UNASSIGNED: 'booking.vet_unassigned'
});

/* eslint-disable no-control-regex */
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
/* eslint-enable no-control-regex */
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/;
// Ngày/giờ đã định dạng, ví dụ "15/06/2026", "09:30", "2026-06-15".
const WHEN_RE = /^[0-9][0-9 :/.-]{0,29}$/;
// Danh sách ký tự cho phép của LinkUrl: PHẢI khớp CHECK CK_Notifications_LinkUrl trong migration 022.
const LINK_RE = /^[A-Za-z0-9._~/?&=#%+-]+$/;

/** Cắt chuỗi theo đơn vị UTF-16 (giống NVARCHAR), không để lại nửa cặp surrogate. */
function clip(text, max) {
  let s = String(text);
  if (s.length <= max) return s;
  s = s.slice(0, max);
  const last = s.charCodeAt(s.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) s = s.slice(0, -1);
  return s;
}

/** Làm sạch chuỗi hiển thị: bỏ ký tự điều khiển, gộp khoảng trắng, cắt độ dài. */
function cleanText(value, max) {
  return clip(String(value).replace(CONTROL_RE, ' ').replace(/\s+/g, ' ').trim(), max);
}

/** LinkUrl hợp lệ = đường dẫn nội bộ; phản chiếu CHECK trong migration 022. */
function isSafeLinkUrl(url) {
  if (typeof url !== 'string' || url.length === 0 || url.length > LINK_MAX) return false;
  if (!LINK_RE.test(url)) return false;
  if (url.includes('://') || url.startsWith('//')) return false;
  return url.startsWith('/') || url.includes('.html');
}

function reqId(params, key) {
  const v = params[key];
  if (typeof v !== 'string' || !ID_RE.test(v)) throw new Error(`invalid_param:${key}`);
  return v;
}

function reqName(params, key, max = 80) {
  const v = params[key];
  if (typeof v !== 'string') throw new Error(`invalid_param:${key}`);
  const s = cleanText(v, max);
  if (!s) throw new Error(`invalid_param:${key}`);
  return s;
}

function reqWhen(params, key) {
  const v = params[key];
  if (typeof v !== 'string' || !WHEN_RE.test(v)) throw new Error(`invalid_param:${key}`);
  return v.trim();
}

const AUDIENCES = Object.freeze(['customer', 'provider', 'vet']);
const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** 'YYYY-MM-DD' + 'HH:mm' -> 'dd/MM/yyyy HH:mm' (ném lỗi nếu sai định dạng). */
function formatWhen(date, time) {
  const m = YMD_RE.exec(String(date));
  if (!m || !HM_RE.test(String(time))) throw new Error('invalid_when');
  return `${m[3]}/${m[2]}/${m[1]} ${time}`;
}

function reqAudience(params) {
  const v = params.audience;
  if (typeof v !== 'string' || !AUDIENCES.includes(v)) throw new Error('invalid_param:audience');
  return v;
}

function optName(params, key, max = 40) {
  if (params[key] === undefined || params[key] === null || params[key] === '') return '';
  if (typeof params[key] !== 'string') throw new Error(`invalid_param:${key}`);
  return cleanText(params[key], max);
}

/**
 * Liên kết theo vai trò người nhận. Chỉ dùng trang và tham số ĐÃ CÓ ở frontend (không đoán):
 * customer-dashboard.html#bookingList, provider-bookings.html[?status=pending], vet-bookings.html, vet-booking.html?id=.
 */
function bookingLink(audience, bookingId, { pending = false, list = false } = {}) {
  if (audience === 'customer') return 'customer-dashboard.html#bookingList';
  if (audience === 'provider') return pending ? 'provider-bookings.html?status=pending' : 'provider-bookings.html';
  return list ? 'vet-bookings.html' : `vet-booking.html?id=${bookingId}`;
}

const BOOKING_PARAMS = ['audience', 'bookingId', 'serviceName', 'providerName', 'petName', 'whenText'];

/** Định nghĩa chung cho loại thông báo lịch hẹn: tiêu đề cố định, nội dung = dịch vụ · thú cưng · cơ sở · giờ hẹn. */
function bookingDef({ title, link, extraAllowed = [], lead }) {
  return Object.freeze({
    testOnly: false,
    allowed: Object.freeze([...BOOKING_PARAMS, ...extraAllowed]),
    build(params) {
      const audience = reqAudience(params);
      const bookingId = reqId(params, 'bookingId');
      const serviceName = reqName(params, 'serviceName');
      const providerName = reqName(params, 'providerName');
      const when = reqWhen(params, 'whenText');
      const petName = optName(params, 'petName');
      const parts = [petName ? `${serviceName} cho ${petName}` : serviceName, providerName, when];
      const body = lead ? `${lead(params)} · ${parts.join(' · ')}` : parts.join(' · ');
      return {
        title,
        body,
        linkUrl: bookingLink(audience, bookingId, link(audience)),
        entityType: 'booking',
        entityId: bookingId
      };
    }
  });
}

/**
 * Định nghĩa từng loại: { allowed, testOnly?, build(params) -> { title, body, linkUrl, entityType, entityId } }.
 * `testOnly` = chỉ để thử khung, service từ chối khi chạy production.
 */
const DEFINITIONS = Object.freeze({
  [NOTIFICATION_TYPES.SYSTEM_TEST]: Object.freeze({
    testOnly: true,
    allowed: Object.freeze([]),
    build() {
      return {
        title: 'Thông báo thử nghiệm',
        body: 'Đây là thông báo thử nghiệm của hệ thống.',
        linkUrl: null,
        entityType: null,
        entityId: null
      };
    }
  }),
  [NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING]: Object.freeze({
    testOnly: true,
    allowed: Object.freeze(['bookingId', 'serviceName', 'providerName', 'dateText', 'timeText']),
    build(params) {
      const bookingId = reqId(params, 'bookingId');
      const serviceName = reqName(params, 'serviceName');
      const providerName = reqName(params, 'providerName');
      const when = `${reqWhen(params, 'timeText')} ${reqWhen(params, 'dateText')}`;
      return {
        title: `Thử nghiệm lịch hẹn: ${serviceName}`,
        body: `${providerName} · ${when}`,
        linkUrl: `customer-dashboard.html?booking=${bookingId}`,
        entityType: 'booking',
        entityId: bookingId
      };
    }
  }),
  [NOTIFICATION_TYPES.BOOKING_CREATED]: bookingDef({
    title: 'Có lịch hẹn mới',
    link: (a) => ({ pending: a === 'provider' })
  }),
  [NOTIFICATION_TYPES.BOOKING_CONFIRMED]: bookingDef({
    title: 'Lịch hẹn đã được xác nhận',
    link: () => ({})
  }),
  [NOTIFICATION_TYPES.BOOKING_CANCELLED_BY_CUSTOMER]: bookingDef({
    title: 'Khách đã hủy lịch hẹn',
    link: () => ({})
  }),
  [NOTIFICATION_TYPES.BOOKING_CANCELLED_BY_PROVIDER]: bookingDef({
    title: 'Cơ sở đã hủy lịch hẹn',
    link: () => ({})
  }),
  [NOTIFICATION_TYPES.BOOKING_COMPLETED]: bookingDef({
    title: 'Lịch hẹn đã hoàn tất — đánh giá dịch vụ',
    link: () => ({})
  }),
  [NOTIFICATION_TYPES.BOOKING_TRANSFERRED]: bookingDef({
    title: 'Lịch hẹn được chuyển chi nhánh',
    link: () => ({}),
    extraAllowed: ['fromProviderName', 'toProviderName'],
    lead: (p) => `Từ ${reqName(p, 'fromProviderName')} sang ${reqName(p, 'toProviderName')}`
  }),
  [NOTIFICATION_TYPES.BOOKING_VET_ASSIGNED]: bookingDef({
    title: 'Bạn được giao một lịch hẹn',
    link: () => ({})
  }),
  [NOTIFICATION_TYPES.BOOKING_VET_UNASSIGNED]: bookingDef({
    title: 'Lịch hẹn không còn giao cho bạn',
    link: () => ({ list: true })
  })
});

const isKnownType = (type) => typeof type === 'string' && Object.prototype.hasOwnProperty.call(DEFINITIONS, type);
const isTestOnlyType = (type) => isKnownType(type) && DEFINITIONS[type].testOnly === true;

/**
 * Dựng nội dung thông báo tiếng Việt. Ném Error (không phải AppError) khi loại lạ,
 * khóa params không được phép hoặc giá trị không hợp lệ; service bắt lỗi này (best-effort).
 * @returns {{title:string, body:string|null, linkUrl:string|null, entityType:string|null, entityId:string|null}}
 */
function build(type, params = {}) {
  if (!isKnownType(type)) throw new Error('unknown_type');
  const def = DEFINITIONS[type];
  const p = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
  for (const key of Object.keys(p)) {
    if (!def.allowed.includes(key)) throw new Error(`param_not_allowed:${key}`);
  }
  const out = def.build(p);
  const title = cleanText(out.title, TITLE_MAX);
  if (!title) throw new Error('empty_title');
  const body = out.body ? cleanText(out.body, BODY_MAX) : '';
  return {
    title,
    body: body || null,
    linkUrl: out.linkUrl && isSafeLinkUrl(out.linkUrl) ? out.linkUrl : null,
    entityType: out.entityType ? clip(out.entityType, 30) : null,
    entityId: out.entityId ? clip(out.entityId, 50) : null
  };
}

module.exports = {
  NOTIFICATION_TYPES,
  DEFINITIONS,
  TITLE_MAX,
  BODY_MAX,
  LINK_MAX,
  build,
  isKnownType,
  isTestOnlyType,
  isSafeLinkUrl,
  formatWhen,
  AUDIENCES,
  clip,
  cleanText
};
