'use strict';

/** R2A — mailer, mẫu email, cấu hình email (không cần DB). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadConfig } = require('../src/config');
const { createMailer } = require('../src/services/mailer');
const T = require('../src/utils/email-templates');
const { generateTempPassword } = require('../src/utils/temp-password');

const BASE = { NODE_ENV: 'test', JWT_SECRET: 'test-secret-test-secret-test-secret-123' };
const PROD = { NODE_ENV: 'production', JWT_SECRET: 'Zk9vQ2pYw8Lr3Tn6Bd1Hs5Ma7Ec4Fu0Xg' };
const APP = 'https://petcare.example.vn';

// ---------- cấu hình ----------
test('config.mail: mặc định TẮT, có APP_BASE_URL dự phòng khi không phải production, cổng theo SMTP_SECURE', () => {
  const c = loadConfig(BASE);
  assert.equal(c.mail.enabled, false);
  assert.equal(c.mail.port, 587);
  assert.equal(c.mail.appBaseUrl, 'http://localhost:3000');
  assert.equal(loadConfig({ ...BASE, SMTP_SECURE: 'true' }).mail.port, 465);
  assert.equal(loadConfig({ ...BASE, APP_BASE_URL: 'http://localhost:5500///' }).mail.appBaseUrl, 'http://localhost:5500');
  assert.equal(c.passwordReset.minResponseMs, 250);
});

test('config.mail: production bật email mà thiếu host/from/appBaseUrl → lỗi rõ ràng, không in giá trị bí mật', () => {
  assert.throws(() => loadConfig({ ...PROD, MAIL_ENABLED: 'true', SMTP_PASS: 'MAT-KHAU-SMTP-BI-MAT' }), (e) => {
    assert.match(e.message, /SMTP_HOST/);
    assert.match(e.message, /MAIL_FROM/);
    assert.match(e.message, /APP_BASE_URL/);
    assert.ok(!e.message.includes('MAT-KHAU-SMTP-BI-MAT'));
    assert.ok(!e.message.includes(PROD.JWT_SECRET));
    return true;
  });
  const ok = loadConfig({ ...PROD, MAIL_ENABLED: 'true', SMTP_HOST: 'smtp.example.vn', MAIL_FROM: 'PetCare <no-reply@example.vn>', APP_BASE_URL: APP });
  assert.equal(ok.mail.enabled, true);
  // Production nhưng không bật email: không bắt buộc cấu hình thư.
  assert.equal(loadConfig(PROD).mail.enabled, false);
});

test('config.mail: APP_BASE_URL sai định dạng / có tham số / production http → lỗi', () => {
  for (const bad of ['petcare.vn', 'ftp://x.vn', 'https://u:p@x.vn', 'https://x.vn/?a=1', 'https://x.vn/#h']) {
    assert.throws(() => loadConfig({ ...BASE, APP_BASE_URL: bad }), /APP_BASE_URL/, bad);
  }
  assert.throws(() => loadConfig({ ...PROD, MAIL_ENABLED: 'true', SMTP_HOST: 'h', MAIL_FROM: 'a@b.vn', APP_BASE_URL: 'http://petcare.vn' }), /https/);
  assert.throws(() => loadConfig({ ...BASE, SMTP_PORT: 'abc' }), /SMTP_PORT/);
  assert.throws(() => loadConfig({ ...BASE, FORGOT_PASSWORD_MIN_MS: '99999' }), /FORGOT_PASSWORD_MIN_MS/);
});

// ---------- mailer ----------
function logSink() {
  const lines = [];
  return { lines, info: (...a) => lines.push(a.join(' ')), warn: (...a) => lines.push(a.join(' ')), error: (...a) => lines.push(a.join(' ')) };
}
const enabledCfg = () => loadConfig({ ...BASE, MAIL_ENABLED: 'true', SMTP_HOST: 'smtp.test', SMTP_USER: 'u', SMTP_PASS: 'p', MAIL_FROM: 'PetCare <no-reply@petcare.test>' });

test('mailer tắt: không tạo transport, không gửi, chỉ ghi "mail_skipped:<loại>" (không in nội dung/người nhận)', async () => {
  const logger = logSink();
  let factoryCalls = 0;
  const mailer = createMailer({ config: loadConfig(BASE), logger, transportFactory: () => { factoryCalls += 1; return { sendMail: async () => {} }; } });
  const r = await mailer.send({ to: 'a@b.vn', type: 'passwordReset', subject: 'BÍ MẬT', text: 'token-bi-mat' });
  assert.deepEqual(r, { sent: false });
  assert.equal(factoryCalls, 0);
  assert.deepEqual(logger.lines, ['mail_skipped:passwordReset']);
});

test('mailer bật: gửi qua transport với from/to/subject/text/html; trả { sent: true }', async () => {
  const calls = [];
  const mailer = createMailer({ config: enabledCfg(), logger: logSink(), transportFactory: (mail) => { calls.push({ factory: mail }); return { sendMail: async (m) => { calls.push(m); return { messageId: 'x' }; } }; } });
  const r = await mailer.send({ to: 'khach@example.com', type: 'accountApproved', subject: 'Tiêu đề', text: 'Nội dung', html: '<p>Nội dung</p>' });
  assert.deepEqual(r, { sent: true });
  const msg = calls.find((c) => c.to);
  assert.equal(msg.from, 'PetCare <no-reply@petcare.test>');
  assert.equal(msg.to, 'khach@example.com');
  assert.equal(msg.html, '<p>Nội dung</p>');
  assert.equal(calls.filter((c) => c.factory).length, 1, 'transport được dựng một lần rồi dùng lại');
  await mailer.send({ to: 'khach@example.com', type: 'accountApproved', subject: 's', text: 't' });
  assert.equal(calls.filter((c) => c.factory).length, 1);
});

test('mailer: lỗi transport KHÔNG ném ra; log chỉ có loại + mã lỗi (không có người nhận/nội dung/message lỗi)', async () => {
  const logger = logSink();
  const mailer = createMailer({
    config: enabledCfg(),
    logger,
    transportFactory: () => ({ sendMail: async (m) => { throw Object.assign(new Error(`SMTP từ chối ${m.to} ${m.text}`), { code: 'EAUTH' }); } })
  });
  const r = await mailer.send({ to: 'khach@example.com', type: 'bookingConfirmed', subject: 's', text: 'LIEN-KET-BI-MAT' });
  assert.deepEqual(r, { sent: false });
  assert.deepEqual(logger.lines, ['mail_failed:bookingConfirmed:EAUTH']);
  // Lỗi khi dựng transport cũng không ném.
  const m2 = createMailer({ config: enabledCfg(), logger: logSink(), transportFactory: () => { throw new Error('không dựng được'); } });
  assert.deepEqual(await m2.send({ to: 'khach@example.com', subject: 's', text: 't' }), { sent: false });
});

test('mailer: từ chối người nhận sai định dạng / có xuống dòng (chống tiêm tiêu đề) mà không chạm transport', async () => {
  let touched = 0;
  const mailer = createMailer({ config: enabledCfg(), logger: logSink(), transportFactory: () => { touched += 1; return { sendMail: async () => {} }; } });
  for (const to of ['', 'khong-phai-email', 'a@b.vn\r\nBcc: x@y.vn', 'a@b.vn,c@d.vn', '<a@b.vn>', undefined, null]) {
    assert.deepEqual(await mailer.send({ to, subject: 's', text: 't' }), { sent: false }, String(to));
  }
  assert.equal(touched, 0);
});

test('nodemailer chỉ được require trong services/mailer.js', () => {
  const root = path.resolve(__dirname, '../src');
  const hits = [];
  (function walk(dir) {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, f.name);
      if (f.isDirectory()) walk(full);
      else if (f.name.endsWith('.js') && /require\(\s*['"]nodemailer['"]\s*\)/.test(fs.readFileSync(full, 'utf8'))) hits.push(path.relative(root, full).replace(/\\/g, '/'));
    }
  }(root));
  assert.deepEqual(hits, ['services/mailer.js']);
});

// ---------- mẫu email ----------
const SAMPLES = () => ({
  passwordReset: T.passwordReset({ appBaseUrl: APP, token: 'abc_DEF-123' }),
  accountApproved: T.accountApproved({ appBaseUrl: APP, role: 'provider' }),
  accountRejected: T.accountRejected({ appBaseUrl: APP, role: 'vet' }),
  bookingConfirmed: T.bookingConfirmed({ appBaseUrl: APP, serviceName: 'Tiêm phòng', providerName: 'Phòng khám A', whenText: '10/06/2026 14:00' }),
  bookingCancelled: T.bookingCancelled({ appBaseUrl: APP, serviceName: 'Tiêm phòng', providerName: 'Phòng khám A', whenText: '10/06/2026 14:00' })
});

test('mẫu email: có subject/text/html, không chứa undefined/null, liên kết bắt đầu bằng appBaseUrl', () => {
  for (const [name, m] of Object.entries(SAMPLES())) {
    assert.ok(m.subject && m.text && m.html, name);
    for (const part of [m.subject, m.text, m.html]) {
      assert.ok(!/undefined|null|\[object/i.test(part), `${name} chứa chuỗi hỏng`);
    }
    const links = [...m.text.matchAll(/https?:\/\/\S+/g)].map((x) => x[0]);
    assert.ok(links.length >= 1, name);
    for (const l of links) assert.ok(l.startsWith(APP + '/'), `${name}: ${l}`);
    assert.ok(!/[\r\n]/.test(m.subject), `${name}: subject không được xuống dòng`);
    assert.ok(m.html.startsWith('<!doctype html>') && m.html.includes('lang="vi"'));
  }
  assert.ok(SAMPLES().passwordReset.text.includes(`${APP}/pages/reset-password.html#token=abc_DEF-123`));
  assert.ok(SAMPLES().accountApproved.text.includes(`${APP}/pages/login.html`));
  assert.ok(SAMPLES().bookingConfirmed.text.includes(`${APP}/pages/customer-dashboard.html`));
});

test('mẫu email: thiếu dữ liệu → chữ dự phòng, không bao giờ in undefined/null', () => {
  const m = T.bookingConfirmed({ appBaseUrl: APP });
  assert.ok(!/undefined|null/i.test(m.text + m.html + m.subject));
  assert.match(m.text, /Cơ sở đối tác/);
  assert.ok(!/undefined|null/i.test(T.accountApproved({ appBaseUrl: APP }).text));
  assert.throws(() => T.passwordReset({ appBaseUrl: APP }), /token/);
  assert.throws(() => T.accountApproved({}), /appBaseUrl/);
});

test('mẫu email: escape HTML khi tên dịch vụ/cơ sở có <script>; subject không bị tiêm xuống dòng', () => {
  const evil = '<script>alert("x")</script> & "q" \'s\'';
  const m = T.bookingConfirmed({ appBaseUrl: APP, serviceName: evil, providerName: `Cơ sở\r\nBcc: x@y.vn ${evil}`, whenText: '<b>1</b>' });
  assert.ok(!m.html.includes('<script>'));
  assert.ok(!m.html.includes('<b>1</b>'));
  assert.ok(m.html.includes('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &quot;q&quot; &#39;s&#39;'));
  assert.ok(!/[\r\n]Bcc:/i.test(m.subject));
  assert.ok(!/\r\nBcc:/.test(m.text), 'tên cơ sở có CR/LF phải được gộp về một dòng');
});

test('mẫu email: không có chỗ nào nhận lý do hủy/từ chối hay ghi chú gõ tay', () => {
  // Chữ ký chỉ nhận trường hệ thống; truyền thêm `reason`/`notes` không được lọt vào nội dung.
  const m = T.bookingCancelled({ appBaseUrl: APP, serviceName: 'S', providerName: 'P', whenText: 'W', reason: 'LY-DO-BI-MAT', notes: 'GHI-CHU-BI-MAT' });
  assert.ok(!(m.text + m.html).includes('BI-MAT'));
  const r = T.accountRejected({ appBaseUrl: APP, role: 'provider', reason: 'LY-DO-BI-MAT' });
  assert.ok(!(r.text + r.html).includes('BI-MAT'));
});

// ---------- mật khẩu tạm ----------
test('generateTempPassword: 12 ký tự, luôn có chữ thường + chữ hoa + chữ số, không ký tự dễ nhầm, không lặp', () => {
  const seen = new Set();
  for (let i = 0; i < 300; i += 1) {
    const p = generateTempPassword();
    assert.equal(p.length, 12);
    assert.match(p, /[a-z]/);
    assert.match(p, /[A-Z]/);
    assert.match(p, /\d/);
    assert.ok(!/[0OIl1]/.test(p), p);
    seen.add(p);
  }
  assert.equal(seen.size, 300);
});
