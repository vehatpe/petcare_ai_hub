'use strict';
/**
 * R2A — Cổng gửi email duy nhất của hệ thống. ĐÂY là nơi DUY NHẤT được `require('nodemailer')`.
 *
 * Nguyên tắc (quy tắc 14 + R2A):
 *  - `send` KHÔNG BAO GIỜ ném lỗi ra ngoài: trả `{ sent: boolean }`. Lỗi gửi không được làm hỏng nghiệp vụ gốc.
 *  - Log chỉ ghi LOẠI email và MÃ lỗi. Tuyệt đối không ghi địa chỉ người nhận, tiêu đề, nội dung, token, liên kết.
 *  - `enabled=false` (mặc định cho dev/test): dùng transport rỗng, chỉ ghi "mail_skipped:<loại>".
 *  - Mọi kết nối có timeout <= 10 giây.
 */
const { EMAIL_RE } = require('../utils/validators');

const TIMEOUT_MS = 10000;

/** Mã lỗi an toàn để ghi log (chỉ mã, không bao giờ ghi message/tham số). */
function safeErrorCode(err) {
  const raw = err && (err.code || err.responseCode || err.name);
  return String(raw || 'unknown').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 40) || 'unknown';
}

/** Tên loại email dùng cho log: chỉ chữ/số/gạch, tối đa 30 ký tự. */
function safeType(type) {
  return String(type || 'unknown').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 30) || 'unknown';
}

/** Transport mặc định: nodemailer (nạp lười để môi trường không gửi thư không phải tải thư viện). */
function defaultTransportFactory(mailConfig, nodeEnv) {
  // eslint-disable-next-line global-require
  const nodemailer = require('nodemailer');
  const options = {
    host: mailConfig.host,
    port: mailConfig.port,
    secure: Boolean(mailConfig.secure),
    connectionTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    socketTimeout: TIMEOUT_MS
  };
  // Production + cổng STARTTLS: bắt buộc nâng cấp TLS, không gửi thư rõ qua mạng.
  if (nodeEnv === 'production' && !mailConfig.secure) options.requireTLS = true;
  if (mailConfig.user) options.auth = { user: mailConfig.user, pass: mailConfig.pass };
  return nodemailer.createTransport(options);
}

/**
 * @param {{ config: object, logger?: object, transportFactory?: (mailConfig:object, nodeEnv:string)=>{sendMail:Function} }} deps
 * @returns {{ enabled: boolean, send: (msg:{to:string, subject:string, text:string, html?:string, type?:string}) => Promise<{sent:boolean}> }}
 */
function createMailer({ config, logger = console, transportFactory = defaultTransportFactory }) {
  const mail = config.mail || { enabled: false };
  const enabled = Boolean(mail.enabled);
  let transport = null;

  function getTransport() {
    if (!transport) transport = transportFactory(mail, config.nodeEnv);
    return transport;
  }

  return {
    enabled,
    async send({ to, subject, text, html, type } = {}) {
      const kind = safeType(type);
      try {
        const address = String(to || '').trim();
        // Chặn tiêm tiêu đề thư (CR/LF) và địa chỉ sai định dạng trước khi chạm tới transport.
        if (!address || address.length > 254 || /[\r\n,;<>]/.test(address) || !EMAIL_RE.test(address)) {
          logger?.warn?.(`mail_failed:${kind}:invalid_recipient`);
          return { sent: false };
        }
        if (!enabled) {
          logger?.info?.(`mail_skipped:${kind}`);
          return { sent: false };
        }
        const message = { from: mail.from, to: address, subject: String(subject || ''), text: String(text || '') };
        if (html) message.html = String(html);
        let timer = null;
        const guard = new Promise((_, reject) => {
          timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })), TIMEOUT_MS + 2000);
          if (timer && typeof timer.unref === 'function') timer.unref();
        });
        try {
          await Promise.race([getTransport().sendMail(message), guard]);
        } finally {
          clearTimeout(timer);
        }
        return { sent: true };
      } catch (err) {
        logger?.warn?.(`mail_failed:${kind}:${safeErrorCode(err)}`);
        return { sent: false };
      }
    }
  };
}

module.exports = { createMailer, safeErrorCode };
