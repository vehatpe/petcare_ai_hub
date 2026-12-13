'use strict';
/**
 * R2A — Mẫu email tiếng Việt (chỉ dựng nội dung, không gửi). Mỗi hàm trả { subject, text, html }.
 *
 * Quy tắc bắt buộc:
 *  - Nội dung CHỈ gồm dữ liệu hệ thống (tên dịch vụ/cơ sở, ngày giờ, đường dẫn). KHÔNG đưa ghi chú / lý do do người dùng gõ.
 *  - Mọi chuỗi chèn vào HTML đi qua `esc`; luôn kèm bản văn bản thuần.
 *  - Mọi liên kết bắt đầu bằng `appBaseUrl`. Thiếu dữ liệu -> dùng chữ dự phòng, không bao giờ in "undefined"/"null".
 */

const BRAND = 'PetCare AI Hub';
const FOOTER_TEXT = `Đây là email tự động từ ${BRAND}, vui lòng không trả lời email này.`;

const esc = (v) => String(v === undefined || v === null ? '' : v)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

/** Chuỗi một dòng, giới hạn độ dài (tiêu đề thư không được chứa xuống dòng). */
function oneLine(v, fallback, max = 120) {
  const s = String(v === undefined || v === null ? '' : v).replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  return (s || fallback).slice(0, max);
}

function baseUrlOf(appBaseUrl) {
  const base = String(appBaseUrl || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s/]+/i.test(base)) throw new Error('appBaseUrl is required for email templates');
  return base;
}

const ROLE_LABEL = { provider: 'đối tác (cơ sở)', vet: 'bác sĩ thú y', customer: 'chủ nuôi' };
const roleLabel = (role) => ROLE_LABEL[role] || 'thành viên';

function layout({ heading, paragraphs, cta, note }) {
  const paras = paragraphs.map((p) => `<p style="margin:0 0 12px;line-height:1.55;">${esc(p)}</p>`).join('');
  const button = cta
    ? `<p style="margin:20px 0;"><a href="${esc(cta.url)}" style="background:#163300;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:999px;display:inline-block;font-weight:600;">${esc(cta.label)}</a></p>`
      + `<p style="margin:0 0 12px;font-size:13px;color:#555;line-height:1.5;">Nếu nút không bấm được, hãy sao chép liên kết sau vào trình duyệt:<br>${esc(cta.url)}</p>`
    : '';
  const noteHtml = note ? `<p style="margin:0 0 12px;font-size:13px;color:#555;line-height:1.5;">${esc(note)}</p>` : '';
  return `<!doctype html><html lang="vi"><body style="margin:0;padding:24px;background:#ecf9f9;font-family:Arial,Helvetica,sans-serif;color:#101008;">`
    + `<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:24px;padding:28px;">`
    + `<h1 style="margin:0 0 16px;font-size:20px;color:#163300;">${esc(heading)}</h1>${paras}${button}${noteHtml}`
    + `<hr style="border:none;border-top:1px solid #e3e3dc;margin:20px 0;"><p style="margin:0;font-size:12px;color:#777;">${esc(FOOTER_TEXT)}</p>`
    + `</div></body></html>`;
}

function textOf({ heading, paragraphs, cta, note }) {
  const lines = [heading, '', ...paragraphs];
  if (cta) lines.push('', `${cta.label}: ${cta.url}`);
  if (note) lines.push('', note);
  lines.push('', '--', FOOTER_TEXT);
  return lines.join('\n');
}

function build(subject, parts) {
  return { subject: oneLine(subject, BRAND, 150), text: textOf(parts), html: layout(parts) };
}

/** Email đặt lại mật khẩu. `token` đi trong phần fragment (#) để không bị ghi vào log máy chủ/Referer. */
function passwordReset({ appBaseUrl, token, expiresMinutes = 30 } = {}) {
  const base = baseUrlOf(appBaseUrl);
  if (!token) throw new Error('token is required for passwordReset');
  const url = `${base}/pages/reset-password.html#token=${encodeURIComponent(String(token))}`;
  return build(`${BRAND}: đặt lại mật khẩu`, {
    heading: 'Đặt lại mật khẩu',
    paragraphs: [
      'Chúng tôi nhận được yêu cầu đặt lại mật khẩu cho tài khoản của bạn.',
      `Liên kết dưới đây chỉ dùng được một lần và có hiệu lực trong ${Number(expiresMinutes) || 30} phút.`
    ],
    cta: { label: 'Đặt lại mật khẩu', url },
    note: 'Nếu bạn không yêu cầu, hãy bỏ qua email này; mật khẩu hiện tại vẫn giữ nguyên.'
  });
}

function accountApproved({ appBaseUrl, role } = {}) {
  const base = baseUrlOf(appBaseUrl);
  return build(`${BRAND}: tài khoản đã được phê duyệt`, {
    heading: 'Tài khoản đã được phê duyệt',
    paragraphs: [
      `Tài khoản ${roleLabel(role)} của bạn trên ${BRAND} đã được quản trị viên phê duyệt.`,
      'Bạn có thể đăng nhập và bắt đầu sử dụng ngay bây giờ.'
    ],
    cta: { label: 'Đăng nhập', url: `${base}/pages/login.html` }
  });
}

/** Không đưa lý do từ chối (do quản trị viên gõ tay) vào email: người dùng đăng nhập để xem. */
function accountRejected({ appBaseUrl, role } = {}) {
  const base = baseUrlOf(appBaseUrl);
  return build(`${BRAND}: hồ sơ chưa được phê duyệt`, {
    heading: 'Hồ sơ chưa được phê duyệt',
    paragraphs: [
      `Rất tiếc, hồ sơ ${roleLabel(role)} của bạn trên ${BRAND} chưa được phê duyệt.`,
      'Bạn có thể đăng nhập để xem chi tiết lý do.'
    ],
    cta: { label: 'Đăng nhập để xem chi tiết', url: `${base}/pages/login.html` }
  });
}

function bookingLines({ serviceName, providerName, whenText }) {
  return [
    `Dịch vụ: ${oneLine(serviceName, 'Dịch vụ', 150)}`,
    `Cơ sở: ${oneLine(providerName, 'Cơ sở đối tác', 150)}`,
    `Thời gian: ${oneLine(whenText, 'Theo lịch đã đặt', 40)}`
  ];
}

function bookingConfirmed({ appBaseUrl, serviceName, providerName, whenText } = {}) {
  const base = baseUrlOf(appBaseUrl);
  return build(`${BRAND}: lịch hẹn đã được xác nhận`, {
    heading: 'Lịch hẹn đã được xác nhận',
    paragraphs: ['Cơ sở đã xác nhận lịch hẹn của bạn.', ...bookingLines({ serviceName, providerName, whenText })],
    cta: { label: 'Xem lịch hẹn', url: `${base}/pages/customer-dashboard.html` }
  });
}

/** Chỉ dùng khi CƠ SỞ hủy lịch. Không đưa lý do hủy (do cơ sở gõ tay) vào email. */
function bookingCancelled({ appBaseUrl, serviceName, providerName, whenText } = {}) {
  const base = baseUrlOf(appBaseUrl);
  return build(`${BRAND}: lịch hẹn đã bị hủy`, {
    heading: 'Lịch hẹn đã bị hủy',
    paragraphs: ['Rất tiếc, cơ sở đã hủy lịch hẹn của bạn.', ...bookingLines({ serviceName, providerName, whenText }), 'Bạn có thể xem chi tiết hoặc đặt lại lịch mới.'],
    cta: { label: 'Xem lịch hẹn', url: `${base}/pages/customer-dashboard.html` }
  });
}

const PHONE_TEXT_RE = /^\+?[0-9][0-9 ().-]{5,19}$/;

/**
 * R4: nhắc lịch cho KHÁCH. Chỉ dữ liệu hệ thống (dịch vụ, cơ sở, giờ hẹn) + số điện thoại CÔNG KHAI của cơ sở nếu hợp lệ
 * (hiển thị dạng chữ, không tạo liên kết `tel:`). Không đưa ghi chú/lý do do người dùng gõ.
 */
function bookingReminder({ appBaseUrl, serviceName, providerName, whenText, providerPhone, etaTime } = {}) {
  const base = baseUrlOf(appBaseUrl);
  const phone = typeof providerPhone === 'string' && PHONE_TEXT_RE.test(providerPhone.trim()) && providerPhone.replace(/\D/g, '').length >= 8
    ? providerPhone.trim()
    : '';
  const paragraphs = ['Bạn có lịch hẹn sắp tới.', ...bookingLines({ serviceName, providerName, whenText })];
  if (typeof etaTime === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(etaTime)) paragraphs.push(`Dự kiến có mặt khoảng ${etaTime} (ước tính).`);
  if (phone) paragraphs.push(`Gọi cơ sở: ${phone}`);
  return build(`${BRAND}: nhắc lịch hẹn sắp tới`, {
    heading: 'Nhắc lịch hẹn sắp tới',
    paragraphs,
    cta: { label: 'Xem lịch hẹn', url: `${base}/pages/customer-dashboard.html` }
  });
}

module.exports = { passwordReset, accountApproved, accountRejected, bookingConfirmed, bookingCancelled, bookingReminder, esc };
