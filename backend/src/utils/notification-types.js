'use strict';
/**
 * Danh mục loại thông báo trong ứng dụng (F6-A khung + 2 loại thử; F6-B 8 loại đặt lịch; F6-C 10 loại liên kết/giấy tờ/đăng ký/lịch vắng).
 * Các loại thật do F6-B/F6-C thêm vào DEFINITIONS.
 *
 * Quy tắc quyền riêng tư (bắt buộc cho mọi loại):
 *  - `params` CHỈ nhận id, tên dịch vụ/cơ sở/bác sĩ và ngày giờ đã định dạng.
 *  - KHÔNG nhận ghi chú tự do, bình luận, nội dung chat, số điện thoại, email.
 *    Ngoại lệ DUY NHẤT (R4): `booking.reminder` gửi KHÁCH nhận `providerPhone` = số điện thoại CÔNG KHAI của cơ sở
 *    (`Providers.Phone`), chỉ khi qua `optPhone` (đúng định dạng số điện thoại, nếu không thì bỏ qua). Không bao giờ
 *    nhận số cá nhân của bác sĩ/chủ cơ sở/khách.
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
  BOOKING_RESCHEDULED: 'booking.rescheduled',
  BOOKING_VET_ASSIGNED: 'booking.vet_assigned',
  BOOKING_VET_UNASSIGNED: 'booking.vet_unassigned',
  // Bác sĩ vừa gửi đơn thuốc / kết quả xét nghiệm / tệp cho chủ nuôi
  BOOKING_RECORD_UPDATED: 'booking.record_updated',
  // Cơ sở xác nhận hóa đơn / lịch đã hoàn tất còn thiếu tiền
  BOOKING_INVOICE_ISSUED: 'booking.invoice_issued',
  BOOKING_PAYMENT_DUE: 'booking.payment_due',
  // Khách báo đã chuyển khoản -> cơ sở cần đối chiếu; cơ sở đã trả tiền hoàn -> báo khách
  BOOKING_PAYMENT_CLAIMED: 'booking.payment_claimed',
  BOOKING_REFUND_DONE: 'booking.refund_done',
  // Cơ sở báo chưa nhận được tiền -> khách; khách khiếu nại -> quản trị viên
  BOOKING_PAYMENT_CLAIM_REJECTED: 'booking.payment_claim_rejected',
  PAYMENT_DISPUTED: 'payment.disputed',
  VISIT_MARKED_NO_SHOW: 'visit.marked_no_show',
  // Phiếu chuyển tiền thu hộ giữa các chi nhánh
  TRANSFER_CREATED: 'transfer.created',
  TRANSFER_SENT: 'transfer.sent',
  TRANSFER_NOT_RECEIVED: 'transfer.not_received',
  TRANSFER_RECEIVED: 'transfer.received',
  TRANSFER_OVERDUE: 'transfer.overdue',
  // Liên kết chuỗi chi nhánh
  CHAIN_REQUESTED: 'chain.requested',
  CHAIN_APPROVED: 'chain.approved',
  CHAIN_REJECTED: 'chain.rejected',
  CHAIN_REMOVED: 'chain.removed',
  VISIT_CHECKED_IN: 'visit.checked_in',
  VISIT_OVERDUE: 'visit.overdue',
  VISIT_OVERDUE_ADMIN: 'visit.overdue_admin',
  VISIT_UNFINISHED: 'visit.unfinished',
  VISIT_CANCELLED_OVERDUE: 'visit.system_cancelled',
  PROPOSAL_CREATED: 'proposal.created',
  PROPOSAL_ANSWERED: 'proposal.answered',
  VET_SWAP_UNRESOLVED: 'vet.swap_unresolved',
  COMPLAINT_NEW: 'complaint.new',
  COMPLAINT_UPDATE: 'complaint.update',
  COMPLAINT_CLOSED: 'complaint.closed',
  COMPLAINT_ESCALATED: 'complaint.escalated',
  CHARGE_ADDED: 'charge.added',
  REVIEW_REPLIED: 'review.replied',
  VET_NEEDED: 'vet.needed',
  PROPOSAL_EXPIRED: 'proposal.expired',
  // R1: cơ sở bị khóa -> báo khách có lịch pending/confirmed (không có bookingId, gom theo khách)
  BOOKING_FACILITY_SUSPENDED: 'booking.facility_suspended',
  // R3: lịch `pending` quá hạn xác nhận -> hệ thống tự hủy, báo khách và cơ sở
  BOOKING_EXPIRED: 'booking.expired',
  // R4: nhắc lịch `confirmed` sắp tới giờ hẹn (khách và bác sĩ được gắn)
  BOOKING_REMINDER: 'booking.reminder',
  HEALTH_VACCINE_DUE:'health.vaccine_due',
  HEALTH_FOLLOWUP_DUE:'health.followup_due',
  // F6-C: liên kết bác sĩ, giấy tờ, đăng ký, lịch vắng
  VETLINK_REQUESTED: 'vetlink.requested',
  VETLINK_APPROVED: 'vetlink.approved',
  VETLINK_REJECTED: 'vetlink.rejected',
  VETLINK_REMOVED: 'vetlink.removed',
  VETLINK_WORKMODE_CHANGED: 'vetlink.work_mode_changed',
  VET_REGISTERED: 'vet.registered',
  VETDOC_RENEWAL_SUBMITTED: 'vetdoc.renewal_submitted',
  VETDOC_RENEWAL_APPROVED: 'vetdoc.renewal_approved',
  VETDOC_RENEWAL_REJECTED: 'vetdoc.renewal_rejected',
  VETDOC_PRACTICE_LICENSE_REPLACED: 'vetdoc.practice_license_replaced',
  SCHEDULE_ABSENCE_AFFECTED: 'schedule.absence_affected'
});

/* eslint-disable no-control-regex */
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
/* eslint-enable no-control-regex */
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/;
// Ngày/giờ đã định dạng, ví dụ "15/06/2026", "10:00", "2026-06-15".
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

/** 'YYYY-MM-DD' -> 'dd/MM/yyyy' (ném lỗi nếu sai định dạng). */
function formatDate(date) {
  const m = YMD_RE.exec(String(date));
  if (!m) throw new Error('invalid_when');
  return `${m[3]}/${m[2]}/${m[1]}`;
}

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
function bookingLink(audience, bookingId, { pending = false, list = false, settlement = false } = {}) {
  // Phiếu thu hộ: nút xử lý nằm ở mục đối soát của trang doanh thu.
  if (settlement && audience === 'provider') return 'provider-dashboard.html#revSettlements';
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
        // `title` có thể là hàm theo người nhận (R3: khách và cơ sở đọc hai câu khác nhau).
        title: typeof title === 'function' ? title(audience) : title,
        body,
        linkUrl: bookingLink(audience, bookingId, link(audience)),
        entityType: 'booking',
        entityId: bookingId
      };
    }
  });
}

/** Hóa đơn: bấm thông báo mở thẳng bản hóa đơn. */
function invoiceDef() {
  const base = bookingDef({ title: 'Cơ sở đã gửi phiếu thanh toán', link: () => ({}) });
  return Object.freeze({
    ...base,
    build(params) {
      const out = base.build(params);
      return { ...out, linkUrl: `print.html?type=invoice&booking=${out.entityId}` };
    }
  });
}

// Số điện thoại công khai của cơ sở để HIỂN THỊ (không tạo liên kết): chỉ chữ số và + ( ) . - khoảng trắng, 6-20 ký tự, có >= 8 chữ số.
const PHONE_TEXT_RE = /^\+?[0-9][0-9 ().-]{5,19}$/;
function optPhone(params, key) {
  const v = params[key];
  if (v === undefined || v === null || v === '') return '';
  if (typeof v !== 'string') throw new Error(`invalid_param:${key}`);
  const s = v.trim();
  if (!PHONE_TEXT_RE.test(s) || s.replace(/\D/g, '').length < 8) return ''; // sai định dạng -> bỏ qua, không làm mất thông báo
  return s;
}

// SLOT-B: giờ dự kiến có mặt 'HH:mm' (ước tính). Sai định dạng -> bỏ qua, không làm mất thông báo.
function optEta(params, key) {
  const v = params[key];
  if (v === undefined || v === null || v === '') return '';
  if (typeof v !== 'string') throw new Error(`invalid_param:${key}`);
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : '';
}

/** R4: nhắc lịch. Khách: dịch vụ · cơ sở · giờ hẹn (+ số cơ sở); bác sĩ được gắn: "Bạn có lịch khám lúc ...". */
const BOOKING_REMINDER_DEF = Object.freeze({
  testOnly: false,
  allowed: Object.freeze([...BOOKING_PARAMS, 'providerPhone', 'etaTime']),
  build(params) {
    const audience = reqAudience(params);
    if (audience === 'provider') throw new Error('invalid_param:audience');
    const bookingId = reqId(params, 'bookingId');
    const serviceName = reqName(params, 'serviceName');
    const providerName = reqName(params, 'providerName');
    const when = reqWhen(params, 'whenText');
    const petName = optName(params, 'petName');
    const what = petName ? `${serviceName} cho ${petName}` : serviceName;
    let body;
    if (audience === 'vet') {
      body = `Bạn có lịch khám lúc ${when} · ${what} · ${providerName}`;
    } else {
      const phone = optPhone(params, 'providerPhone');
      const eta = optEta(params, 'etaTime');
      body = `${what} · ${providerName} · ${when}${eta ? ` · Dự kiến có mặt khoảng ${eta} (ước tính)` : ''}${phone ? ` · Gọi cơ sở: ${phone}` : ''}`;
    }
    return {
      title: audience === 'vet' ? 'Bạn có lịch khám sắp tới' : 'Nhắc lịch hẹn sắp tới',
      body,
      linkUrl: bookingLink(audience, bookingId),
      entityType: 'booking',
      entityId: bookingId
    };
  }
});

// ---------- F6-C ----------
const MAX_WHEN_LIST = 3;

function optId(params, key) {
  if (params[key] === undefined || params[key] === null || params[key] === '') return null;
  return reqId(params, key);
}

function reqWhenList(params, key) {
  const v = params[key];
  if (!Array.isArray(v) || v.length < 1 || v.length > MAX_WHEN_LIST) throw new Error(`invalid_param:${key}`);
  return v.map((item) => {
    if (typeof item !== 'string' || !WHEN_RE.test(item)) throw new Error(`invalid_param:${key}`);
    return item.trim();
  });
}

function optCount(params, key) {
  const v = params[key];
  if (v === undefined || v === null) return 0;
  if (!Number.isInteger(v) || v < 0 || v > 99999) throw new Error(`invalid_param:${key}`);
  return v;
}

/** Loại đơn giản: tiêu đề + nội dung dựng từ params đã whitelist; entity/liên kết cố định. */
function simpleDef({ title, allowed = [], body, link, entityType = null, entityIdKey = null }) {
  return Object.freeze({
    testOnly: false,
    allowed: Object.freeze([...allowed]),
    build(params) {
      const out = {
        title: typeof title === 'function' ? title(params) : title,
        body: body(params),
        linkUrl: typeof link === 'function' ? link(params) : link,
        entityType: null,
        entityId: null
      };
      if (entityType && entityIdKey) {
        const id = optId(params, entityIdKey);
        if (id) { out.entityType = entityType; out.entityId = id; }
      }
      return out;
    }
  });
}

const LINK_KIND = ['vet', 'provider'];

const chainDef = (title, body) => simpleDef({
  title: (p) => title(p.kind === 'leave' ? 'rời chuỗi' : 'liên kết chi nhánh'),
  allowed: ['actorName', 'kind'],
  body: (p) => body(reqName(p, 'actorName'), p.kind === 'leave' ? 'rời chuỗi' : 'liên kết chi nhánh'),
  link: 'provider-dashboard.html#providerChain'
});

// Thông báo một người nhận, nội dung = nhãn (dịch vụ · mã) + câu hướng dẫn cố định.
const careDef = (title, hint, link) => simpleDef({ title, allowed: ['label'], body: (p) => `${reqName(p, 'label')}. ${hint}.`, link });

const F6C_DEFINITIONS = {
  [NOTIFICATION_TYPES.VISIT_CHECKED_IN]: careDef('Cơ sở đã tiếp nhận thú cưng', 'Lịch đang được thực hiện', 'customer-dashboard.html'),
  [NOTIFICATION_TYPES.VISIT_OVERDUE]: careDef('Lịch quá giờ chưa được xử lý', 'Hãy check-in, ghi vắng mặt hoặc hủy lịch', 'provider-bookings.html'),
  [NOTIFICATION_TYPES.VISIT_OVERDUE_ADMIN]: careDef('Cơ sở bỏ lịch quá 48 giờ', 'Từ mốc 72 giờ, lịch đã thu tiền chờ bạn quyết định', 'admin-bookings.html'),
  [NOTIFICATION_TYPES.VISIT_UNFINISHED]: careDef('Lịch đã tiếp nhận chưa hoàn tất', 'Hãy hoàn tất lịch', 'provider-bookings.html'),
  [NOTIFICATION_TYPES.VISIT_CANCELLED_OVERDUE]: careDef('Lịch hẹn đã được hệ thống hủy', 'Tiền đã trả được lập phiếu hoàn', 'notifications.html'),
  [NOTIFICATION_TYPES.PROPOSAL_CREATED]: careDef('Cơ sở đề xuất giờ hẹn mới', 'Vui lòng đồng ý hoặc từ chối trước giờ cũ', 'customer-dashboard.html'),
  [NOTIFICATION_TYPES.PROPOSAL_ANSWERED]: careDef('Khách đã trả lời đề xuất đổi giờ', 'Xem lại lịch hẹn', 'provider-bookings.html'),
  [NOTIFICATION_TYPES.VET_SWAP_UNRESOLVED]: careDef('Bác sĩ xin đổi ca, chưa có người thay', 'Hãy gán bác sĩ khác hoặc đề xuất giờ mới', 'provider-bookings.html'),
  [NOTIFICATION_TYPES.COMPLAINT_NEW]: careDef('Có khiếu nại mới', 'Hãy trả lời trong 3 ngày', 'provider-bookings.html'),
  [NOTIFICATION_TYPES.COMPLAINT_UPDATE]: careDef('Khiếu nại đã có phản hồi', 'Xem kết quả xử lý', 'customer-dashboard.html'),
  [NOTIFICATION_TYPES.COMPLAINT_CLOSED]: careDef('Khiếu nại đã đóng', 'Kiểm tra khoản cần hoàn nếu có', 'provider-bookings.html'),
  [NOTIFICATION_TYPES.COMPLAINT_ESCALATED]: careDef('Khiếu nại cần quản trị viên quyết định', 'Xem và ra quyết định', 'admin-bookings.html'),
  [NOTIFICATION_TYPES.CHARGE_ADDED]: careDef('Cơ sở thêm phí vào lịch hẹn', 'Kiểm tra khung thanh toán', 'customer-dashboard.html'),
  [NOTIFICATION_TYPES.PROPOSAL_EXPIRED]: careDef('Đề xuất đổi giờ đã hết hạn', 'Lịch cũ được giữ nguyên, nếu không phục vụ được hãy hủy để khách được hoàn đủ', 'provider-bookings.html'),
  [NOTIFICATION_TYPES.VET_NEEDED]: careDef('Lịch đổi giờ chưa có bác sĩ', 'Hãy gán bác sĩ cho giờ mới', 'provider-bookings.html'),
  [NOTIFICATION_TYPES.REVIEW_REPLIED]: careDef('Cơ sở đã trả lời đánh giá của bạn', 'Xem phản hồi', 'customer-dashboard.html'),
  [NOTIFICATION_TYPES.CHAIN_REQUESTED]: chainDef((what) => `Có yêu cầu ${what}`, (name, what) => `${name} gửi yêu cầu ${what}.`),
  [NOTIFICATION_TYPES.CHAIN_APPROVED]: chainDef((what) => `Yêu cầu ${what} đã được duyệt`, (name, what) => `${name} đã duyệt yêu cầu ${what}.`),
  [NOTIFICATION_TYPES.CHAIN_REJECTED]: chainDef((what) => `Yêu cầu ${what} bị từ chối`, (name, what) => `${name} đã từ chối yêu cầu ${what}.`),
  [NOTIFICATION_TYPES.CHAIN_REMOVED]: simpleDef({
    title: 'Liên kết chi nhánh đã được gỡ',
    allowed: ['actorName'],
    body: (p) => `${reqName(p, 'actorName')} đã gỡ liên kết chi nhánh.`,
    link: 'provider-dashboard.html#providerChain'
  }),
  [NOTIFICATION_TYPES.VETLINK_REQUESTED]: simpleDef({
    title: 'Có yêu cầu liên kết từ bác sĩ',
    allowed: ['vetName', 'providerName', 'vetId'],
    body: (p) => `Bác sĩ ${reqName(p, 'vetName')} xin liên kết với ${reqName(p, 'providerName')}.`,
    link: 'provider-vet-links.html?status=pending',
    entityType: 'vet', entityIdKey: 'vetId'
  }),
  [NOTIFICATION_TYPES.VETLINK_APPROVED]: simpleDef({
    title: 'Yêu cầu liên kết đã được chấp nhận',
    allowed: ['providerName'],
    body: (p) => `${reqName(p, 'providerName')} đã chấp nhận yêu cầu liên kết của bạn.`,
    link: 'vet-facilities.html'
  }),
  [NOTIFICATION_TYPES.VETLINK_REJECTED]: simpleDef({
    title: 'Yêu cầu liên kết chưa được chấp nhận',
    allowed: ['providerName'],
    body: (p) => `${reqName(p, 'providerName')} đã từ chối yêu cầu liên kết của bạn.`,
    link: 'vet-facilities.html'
  }),
  [NOTIFICATION_TYPES.VETLINK_REMOVED]: simpleDef({
    title: (p) => (reqAudience2(p) === 'vet' ? 'Liên kết với cơ sở đã bị gỡ' : 'Bác sĩ đã rời cơ sở'),
    allowed: ['audience', 'providerName', 'vetName', 'vetId'],
    body: (p) => (reqAudience2(p) === 'vet'
      ? `${reqName(p, 'providerName')} đã gỡ liên kết với bạn.`
      : `Bác sĩ ${reqName(p, 'vetName')} đã rút khỏi liên kết với ${reqName(p, 'providerName')}.`),
    link: (p) => (reqAudience2(p) === 'vet' ? 'vet-facilities.html' : 'provider-vet-links.html'),
    entityType: 'vet', entityIdKey: 'vetId'
  }),
  [NOTIFICATION_TYPES.VETLINK_WORKMODE_CHANGED]: simpleDef({
    title: 'Hình thức làm việc đã thay đổi',
    allowed: ['providerName', 'workMode'],
    body: (p) => {
      if (p.workMode !== 'full_time' && p.workMode !== 'shift') throw new Error('invalid_param:workMode');
      return `${reqName(p, 'providerName')} đã chuyển hình thức làm việc của bạn sang ${p.workMode === 'full_time' ? 'toàn thời gian' : 'theo ca'}.`;
    },
    link: 'vet-schedule.html'
  }),
  [NOTIFICATION_TYPES.VET_REGISTERED]: simpleDef({
    title: 'Có hồ sơ đăng ký mới chờ duyệt',
    allowed: ['kind', 'subjectName'],
    body: (p) => {
      if (!LINK_KIND.includes(p.kind)) throw new Error('invalid_param:kind');
      return `${p.kind === 'vet' ? 'Bác sĩ' : 'Cơ sở'} ${reqName(p, 'subjectName')} vừa đăng ký và đang chờ duyệt.`;
    },
    link: 'admin-partners.html'
  }),
  [NOTIFICATION_TYPES.VETDOC_RENEWAL_SUBMITTED]: simpleDef({
    title: 'Có yêu cầu gia hạn chứng chỉ hành nghề',
    allowed: ['vetName', 'vetId'],
    body: (p) => `Bác sĩ ${reqName(p, 'vetName')} vừa gửi yêu cầu gia hạn kèm tệp chứng chỉ mới.`,
    link: 'admin-users.html',
    entityType: 'vet', entityIdKey: 'vetId'
  }),
  [NOTIFICATION_TYPES.VETDOC_RENEWAL_APPROVED]: simpleDef({
    title: 'Yêu cầu gia hạn đã được duyệt',
    allowed: ['expiresText'],
    body: (p) => `Chứng chỉ hành nghề của bạn đã được gia hạn đến ${reqWhen(p, 'expiresText')}.`,
    link: 'account.html'
  }),
  [NOTIFICATION_TYPES.VETDOC_RENEWAL_REJECTED]: simpleDef({
    title: 'Yêu cầu gia hạn chưa được chấp nhận',
    allowed: [],
    body: () => 'Yêu cầu gia hạn chứng chỉ hành nghề chưa được chấp nhận. Vui lòng kiểm tra hồ sơ và gửi lại.',
    link: 'account.html'
  }),
  [NOTIFICATION_TYPES.VETDOC_PRACTICE_LICENSE_REPLACED]: simpleDef({
    title: 'Bác sĩ đã cập nhật chứng chỉ hành nghề',
    allowed: ['vetName', 'vetId'],
    body: (p) => `Bác sĩ ${reqName(p, 'vetName')} vừa thay chứng chỉ hành nghề. Vui lòng xem lại hồ sơ.`,
    link: 'provider-vet-links.html?status=active',
    entityType: 'vet', entityIdKey: 'vetId'
  }),
  [NOTIFICATION_TYPES.SCHEDULE_ABSENCE_AFFECTED]: Object.freeze({
    testOnly: false,
    allowed: Object.freeze(['audience', 'absenceId', 'providerName', 'vetName', 'whenList', 'moreCount']),
    build(p) {
      const audience = reqAudience(p);
      if (audience === 'vet') throw new Error('invalid_param:audience');
      const absenceId = reqId(p, 'absenceId');
      const providerName = reqName(p, 'providerName');
      const list = reqWhenList(p, 'whenList').join(', ');
      const more = optCount(p, 'moreCount');
      const tail = more > 0 ? ` và ${more} lịch khác` : '';
      // KHÔNG có lý do vắng (bác sĩ gõ tay) và không tự hủy lịch.
      if (audience === 'customer') {
        return {
          title: 'Lịch hẹn có thể bị ảnh hưởng',
          body: `Lịch hẹn của bạn (${list}${tail}) tại ${providerName} có thể bị ảnh hưởng do bác sĩ vắng. Vui lòng kiểm tra lại lịch.`,
          linkUrl: 'customer-dashboard.html#bookingList',
          entityType: 'absence',
          entityId: absenceId
        };
      }
      return {
        title: 'Lịch hẹn bị ảnh hưởng bởi lịch vắng của bác sĩ',
        body: `Bác sĩ ${reqName(p, 'vetName')}: ${list}${tail} · ${providerName}.`,
        linkUrl: 'provider-bookings.html',
        entityType: 'absence',
        entityId: absenceId
      };
    }
  })
};

/** R1: khách có lịch tại cơ sở vừa bị khóa. KHÔNG nêu lý do khóa; dẫn tới trang lịch của khách. */
const FACILITY_SUSPENDED_DEF = Object.freeze({
  testOnly: false,
  allowed: Object.freeze(['audience', 'providerId', 'providerName', 'whenList', 'moreCount']),
  build(p) {
    if (reqAudience(p) !== 'customer') throw new Error('invalid_param:audience');
    const providerName = reqName(p, 'providerName');
    const list = reqWhenList(p, 'whenList').join(', ');
    const more = optCount(p, 'moreCount');
    const tail = more > 0 ? ` và ${more} lịch khác` : '';
    const providerId = optId(p, 'providerId');
    return {
      title: 'Cơ sở tạm ngừng hoạt động',
      body: `${providerName} đã tạm ngừng hoạt động. Lịch hẹn của bạn (${list}${tail}) có thể không được thực hiện; bạn có thể hủy lịch bất kỳ lúc nào.`,
      linkUrl: 'customer-dashboard.html#bookingList',
      entityType: providerId ? 'provider' : null,
      entityId: providerId
    };
  }
});

function reqAudience2(params) {
  const v = params.audience;
  if (v !== 'vet' && v !== 'provider') throw new Error('invalid_param:audience');
  return v;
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
  [NOTIFICATION_TYPES.BOOKING_RESCHEDULED]: bookingDef({
    title: 'Lịch hẹn được đổi ngày hoặc giờ',
    link: () => ({})
  }),
  [NOTIFICATION_TYPES.BOOKING_VET_ASSIGNED]: bookingDef({
    title: 'Bạn được giao một lịch hẹn',
    link: () => ({})
  }),
  [NOTIFICATION_TYPES.BOOKING_VET_UNASSIGNED]: bookingDef({
    title: 'Lịch hẹn không còn giao cho bạn',
    link: () => ({ list: true })
  }),
  [NOTIFICATION_TYPES.BOOKING_RECORD_UPDATED]: bookingDef({
    title: 'Bác sĩ đã gửi hồ sơ khám',
    link: () => ({})
  }),
  [NOTIFICATION_TYPES.BOOKING_INVOICE_ISSUED]: invoiceDef(),
  [NOTIFICATION_TYPES.BOOKING_PAYMENT_DUE]: bookingDef({
    title: 'Lịch hẹn còn khoản chưa thanh toán',
    link: () => ({})
  }),
  [NOTIFICATION_TYPES.BOOKING_PAYMENT_CLAIMED]: bookingDef({
    title: 'Khách báo đã chuyển khoản',
    link: () => ({})
  }),
  [NOTIFICATION_TYPES.BOOKING_PAYMENT_CLAIM_REJECTED]: bookingDef({
    title: 'Cơ sở báo chưa nhận được tiền của bạn',
    link: () => ({})
  }),
  [NOTIFICATION_TYPES.VISIT_MARKED_NO_SHOW]: careDef('Lịch được ghi nhận khách vắng mặt', 'Quản trị viên đã quyết định, khách có thể khiếu nại nếu không đúng', 'customer-dashboard.html'),
  [NOTIFICATION_TYPES.PAYMENT_DISPUTED]: careDef('Khách khiếu nại khoản chuyển tiền', 'Đối chiếu và quyết định', 'admin-bookings.html'),
  [NOTIFICATION_TYPES.BOOKING_REFUND_DONE]: bookingDef({
    title: 'Cơ sở đã hoàn tiền cho bạn',
    link: () => ({})
  }),
  [NOTIFICATION_TYPES.TRANSFER_CREATED]: bookingDef({ title: 'Có phiếu chuyển tiền thu hộ mới', link: () => ({ settlement: true }) }),
  [NOTIFICATION_TYPES.TRANSFER_SENT]: bookingDef({ title: 'Chi nhánh đã chuyển tiền thu hộ', link: () => ({ settlement: true }) }),
  [NOTIFICATION_TYPES.TRANSFER_NOT_RECEIVED]: bookingDef({ title: 'Chi nhánh báo chưa nhận được tiền', link: () => ({ settlement: true }) }),
  [NOTIFICATION_TYPES.TRANSFER_RECEIVED]: bookingDef({ title: 'Chi nhánh đã nhận tiền thu hộ', link: () => ({ settlement: true }) }),
  [NOTIFICATION_TYPES.TRANSFER_OVERDUE]: bookingDef({ title: 'Phiếu chuyển tiền quá 7 ngày chưa đóng', link: () => ({ settlement: true }) }),
  [NOTIFICATION_TYPES.BOOKING_FACILITY_SUSPENDED]: FACILITY_SUSPENDED_DEF,
  [NOTIFICATION_TYPES.BOOKING_EXPIRED]: bookingDef({
    title: (audience) => (audience === 'customer'
      ? 'Lịch hẹn đã tự hủy vì cơ sở chưa xác nhận kịp'
      : 'Lịch chờ xác nhận đã hết hạn'),
    link: () => ({})
  }),
  [NOTIFICATION_TYPES.BOOKING_REMINDER]: BOOKING_REMINDER_DEF,
  [NOTIFICATION_TYPES.HEALTH_VACCINE_DUE]: {testOnly:false,allowed:['petId','petName','whenText'],build: p => ({
    title:'Nhắc lịch tiêm chủng',body:`${reqName(p,'petName')} · Ngày đến hạn: ${reqWhen(p,'whenText')}`,
    linkUrl:`health-records.html?pet=${reqId(p,'petId')}`,entityType:'pet',entityId:reqId(p,'petId')
  })},
  [NOTIFICATION_TYPES.HEALTH_FOLLOWUP_DUE]: {testOnly:false,allowed:['petId','petName','whenText'],build: p => ({
    title:'Nhắc lịch tái khám',body:`${reqName(p,'petName')} · Ngày tái khám: ${reqWhen(p,'whenText')}`,
    linkUrl:`booking.html?pet=${reqId(p,'petId')}`,entityType:'pet',entityId:reqId(p,'petId')
  })},
  ...F6C_DEFINITIONS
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
  formatDate,
  MAX_WHEN_LIST,
  AUDIENCES,
  clip,
  cleanText
};
