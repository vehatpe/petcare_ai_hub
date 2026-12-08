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
  SYSTEM_TEST_BOOKING: 'system.test_booking'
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
  clip,
  cleanText
};
