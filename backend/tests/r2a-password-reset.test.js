'use strict';

/**
 * R2A — quên mật khẩu / đặt lại mật khẩu (app thật + DB giả + mailer giả).
 * DB giả KHÔNG bắt lỗi kiểu dữ liệu/ràng buộc SQL: phần SQL thật do smoke-password-reset.js kiểm.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startTestApp } = require('./helpers/harness');
const { loadConfig } = require('../src/config');
const { createMailer } = require('../src/services/mailer');

const sha256 = (v) => crypto.createHash('sha256').update(v, 'utf8').digest('hex');
const flush = async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r)); };
const GENERIC = 'Nếu email tồn tại, chúng tôi đã gửi hướng dẫn đặt lại mật khẩu.';

function fakeMailer() {
  const sent = [];
  return { sent, async send(m) { sent.push(m); return { sent: true }; } };
}
const tokenOf = (m) => (/#token=([A-Za-z0-9_-]+)/.exec(m.text) || [])[1];

async function world(opts = {}) {
  const mailer = opts.mailer || fakeMailer();
  const app = await startTestApp({ now: '2026-06-10T03:00:00Z', mailer, ...opts.app });
  const c = await app.registerCustomer({ email: 'khach@example.com' });
  return { app, mailer, c, state: app.testHelpers.state };
}

test('forgot-password: cùng một phản hồi cho email có/không tồn tại; chỉ gửi thư cho tài khoản có thật', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const a = await w.app.call('POST', '/auth/forgot-password', { body: { email: 'khach@example.com' } });
  const b = await w.app.call('POST', '/auth/forgot-password', { body: { email: 'khong-ton-tai@example.com' } });
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.deepEqual(a.body, b.body);
  assert.equal(a.body.message, GENERIC);
  assert.equal(a.body.data, null);
  assert.equal(a.headers.get('cache-control'), 'no-store');
  await flush();
  assert.equal(w.mailer.sent.length, 1);
  assert.equal(w.mailer.sent[0].to, 'khach@example.com');
  assert.equal(w.mailer.sent[0].type, 'passwordReset');
});

test('forgot-password: email chuẩn hóa (hoa/thường, khoảng trắng); thiếu/sai định dạng → 422; công khai không cần đăng nhập', async (t) => {
  const w = await world();
  t.after(w.app.close);
  assert.equal((await w.app.call('POST', '/auth/forgot-password', { body: { email: '  KHACH@Example.com ' } })).status, 200);
  await flush();
  assert.equal(w.mailer.sent.length, 1);
  assert.equal((await w.app.call('POST', '/auth/forgot-password', { body: {} })).status, 422);
  assert.equal((await w.app.call('POST', '/auth/forgot-password', { body: { email: 'khong-phai-email' } })).status, 422);
  assert.equal((await w.app.call('POST', '/auth/forgot-password', { body: { email: ['a@b.vn'] } })).status, 422);
});

test('forgot-password: token ngẫu nhiên 32 byte, CSDL chỉ lưu SHA-256, hạn 30 phút, liên kết bắt đầu bằng APP_BASE_URL', async (t) => {
  const w = await world({ app: { env: { APP_BASE_URL: 'https://petcare.example.vn/' } } });
  t.after(w.app.close);
  await w.app.call('POST', '/auth/forgot-password', { body: { email: 'khach@example.com' } });
  await flush();
  const mail = w.mailer.sent[0];
  const token = tokenOf(mail);
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(Buffer.from(token, 'base64url').length, 32);
  assert.match(mail.text, /^.*\n[\s\S]*https:\/\/petcare\.example\.vn\/pages\/reset-password\.html#token=/);
  assert.ok(mail.html.includes('https://petcare.example.vn/pages/reset-password.html#token='));
  assert.equal(w.state.passwordResets.length, 1);
  const row = w.state.passwordResets[0];
  assert.equal(row.tokenHash, sha256(token));
  assert.equal(row.usedAt, null);
  assert.equal(new Date(row.expiresAt).getTime() - new Date(row.createdAt).getTime(), 30 * 60 * 1000);
  assert.ok(!JSON.stringify(w.state).includes(token), 'token gốc không được nằm ở bất kỳ đâu trong CSDL');
  assert.ok(row.requestIpHash === null || /^[0-9a-f]{64}$/.test(row.requestIpHash));
  assert.ok(!JSON.stringify(row).includes('127.0.0.1'));
});

test('forgot-password: yêu cầu mới vô hiệu hóa token cũ chưa dùng', async (t) => {
  const w = await world();
  t.after(w.app.close);
  await w.app.call('POST', '/auth/forgot-password', { body: { email: 'khach@example.com' } });
  await w.app.call('POST', '/auth/forgot-password', { body: { email: 'khach@example.com' } });
  await flush();
  const [first, second] = w.mailer.sent.map(tokenOf);
  assert.notEqual(first, second);
  const old = await w.app.call('POST', '/auth/reset-password', { body: { token: first, newPassword: 'matkhaumoi1' } });
  assert.equal(old.status, 400);
  assert.equal(old.body.code, 'invalid_or_expired_token');
  assert.equal((await w.app.call('POST', '/auth/reset-password', { body: { token: second, newPassword: 'matkhaumoi1' } })).status, 200);
});

test('forgot-password: tối đa 3 yêu cầu/giờ/tài khoản; vẫn trả phản hồi chung nhưng không gửi; sau 1 giờ được gửi lại', async (t) => {
  const w = await world();
  t.after(w.app.close);
  for (let i = 0; i < 5; i += 1) {
    const r = await w.app.call('POST', '/auth/forgot-password', { body: { email: 'khach@example.com' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.message, GENERIC);
  }
  await flush();
  assert.equal(w.mailer.sent.length, 3);
  assert.equal(w.state.passwordResets.length, 3);
  w.app.clock.current = new Date('2026-06-10T04:05:00Z'); // +65 phút
  await w.app.call('POST', '/auth/forgot-password', { body: { email: 'khach@example.com' } });
  await flush();
  assert.equal(w.mailer.sent.length, 4);
  // Chỉ token mới nhất dùng được.
  assert.equal(w.state.passwordResets.filter((r) => !r.usedAt).length, 1);
});

test('forgot-password: tài khoản không còn active (khóa / chờ duyệt / từ chối) → phản hồi chung, không gửi, không tạo token', async (t) => {
  const w = await world();
  t.after(w.app.close);
  for (const status of ['disabled', 'pending', 'rejected']) {
    w.state.users.find((u) => u.email === 'khach@example.com').status = status;
    const r = await w.app.call('POST', '/auth/forgot-password', { body: { email: 'khach@example.com' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.message, GENERIC);
  }
  await flush();
  assert.equal(w.mailer.sent.length, 0);
  assert.equal(w.state.passwordResets.length, 0);
});

test('forgot-password: sàn thời gian phản hồi như nhau cho email có và không tồn tại', async (t) => {
  const w = await world({ app: { env: { FORGOT_PASSWORD_MIN_MS: '150' } } });
  t.after(w.app.close);
  for (const email of ['khach@example.com', 'khong-ton-tai@example.com']) {
    const t0 = Date.now();
    await w.app.call('POST', '/auth/forgot-password', { body: { email } });
    assert.ok(Date.now() - t0 >= 140, `phản hồi cho ${email} quá nhanh`);
  }
});

test('reset-password: thành công → đăng nhập bằng mật khẩu mới, mật khẩu cũ và phiên cũ bị thu hồi, xóa cờ mustChangePassword, có AuditLog', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const u = w.state.users.find((x) => x.email === 'khach@example.com');
  u.mustChangePassword = true;
  const before = u.tokenVersion || 0;
  await w.app.call('POST', '/auth/forgot-password', { body: { email: 'khach@example.com' } });
  await flush();
  const token = tokenOf(w.mailer.sent[0]);
  const r = await w.app.call('POST', '/auth/reset-password', { body: { token, newPassword: 'MatKhauMoi99' } });
  assert.equal(r.status, 200);
  assert.equal(r.data, null);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(u.mustChangePassword, false);
  assert.equal(u.tokenVersion, before + 1);
  assert.equal((await w.app.call('POST', '/auth/login', { body: { identifier: 'khach@example.com', password: 'matkhau123' } })).status, 401);
  assert.equal((await w.app.call('POST', '/auth/login', { body: { identifier: 'khach@example.com', password: 'MatKhauMoi99' } })).status, 200);
  const stale = await w.app.call('GET', '/auth/me', { token: w.c.token });
  assert.equal(stale.status, 401);
  assert.equal(stale.body.code, 'token_revoked');
  const logs = w.state.auditLogs.filter((l) => l.action === 'password_reset');
  assert.equal(logs.length, 1);
  assert.equal(logs[0].targetId, u.id);
  assert.equal(logs[0].detail, null);
  assert.ok(!JSON.stringify(w.state.auditLogs).includes('MatKhauMoi99'));
  assert.ok(!JSON.stringify(w.state.auditLogs).includes(token));
});

test('reset-password: dùng lại token, token hết hạn, token sai/rác → cùng một lỗi 400 invalid_or_expired_token', async (t) => {
  const w = await world();
  t.after(w.app.close);
  await w.app.call('POST', '/auth/forgot-password', { body: { email: 'khach@example.com' } });
  await flush();
  const token = tokenOf(w.mailer.sent[0]);
  assert.equal((await w.app.call('POST', '/auth/reset-password', { body: { token, newPassword: 'MatKhauMoi99' } })).status, 200);
  const reuse = await w.app.call('POST', '/auth/reset-password', { body: { token, newPassword: 'KhacNua12345' } });
  assert.equal(reuse.status, 400);
  assert.equal(reuse.body.code, 'invalid_or_expired_token');

  await w.app.call('POST', '/auth/forgot-password', { body: { email: 'khach@example.com' } });
  await flush();
  const token2 = tokenOf(w.mailer.sent[1]);
  w.app.clock.current = new Date('2026-06-10T03:31:00Z'); // +31 phút
  const expired = await w.app.call('POST', '/auth/reset-password', { body: { token: token2, newPassword: 'KhacNua12345' } });
  assert.equal(expired.status, 400);
  assert.equal(expired.body.code, 'invalid_or_expired_token');

  const msgs = new Set([reuse.body.message, expired.body.message]);
  for (const bad of ['', 'abc', 'x'.repeat(43), 'x'.repeat(5000), null, 12345, { $ne: 1 }]) {
    const r = await w.app.call('POST', '/auth/reset-password', { body: { token: bad, newPassword: 'KhacNua12345' } });
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.equal(r.body.code, 'invalid_or_expired_token');
    msgs.add(r.body.message);
  }
  assert.equal(msgs.size, 1, 'mọi trường hợp lỗi token dùng chung một thông báo');
  assert.equal((await w.app.call('POST', '/auth/reset-password', { body: {} })).status, 400);
});

test('reset-password: mật khẩu yếu → 422 và token CHƯA bị đốt (đặt lại được ngay sau đó)', async (t) => {
  const w = await world();
  t.after(w.app.close);
  await w.app.call('POST', '/auth/forgot-password', { body: { email: 'khach@example.com' } });
  await flush();
  const token = tokenOf(w.mailer.sent[0]);
  for (const weak of ['', 'ngan1', 'chitoanchu', '12345678', 'a1'.repeat(40)]) {
    const r = await w.app.call('POST', '/auth/reset-password', { body: { token, newPassword: weak } });
    assert.equal(r.status, 422, weak);
  }
  assert.equal(w.state.passwordResets[0].usedAt, null);
  assert.equal((await w.app.call('POST', '/auth/reset-password', { body: { token, newPassword: 'MatKhauMoi99' } })).status, 200);
});

test('reset-password: hai yêu cầu song song cùng một token → đúng một thành công, mật khẩu thắng là mật khẩu đăng nhập được', async (t) => {
  const w = await world();
  t.after(w.app.close);
  await w.app.call('POST', '/auth/forgot-password', { body: { email: 'khach@example.com' } });
  await flush();
  const token = tokenOf(w.mailer.sent[0]);
  const [a, b] = await Promise.all([
    w.app.call('POST', '/auth/reset-password', { body: { token, newPassword: 'MatKhauMotA1' } }),
    w.app.call('POST', '/auth/reset-password', { body: { token, newPassword: 'MatKhauHaiB2' } })
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 400]);
  const winner = a.status === 200 ? 'MatKhauMotA1' : 'MatKhauHaiB2';
  const loser = a.status === 200 ? 'MatKhauHaiB2' : 'MatKhauMotA1';
  assert.equal((await w.app.call('POST', '/auth/login', { body: { identifier: 'khach@example.com', password: winner } })).status, 200);
  assert.equal((await w.app.call('POST', '/auth/login', { body: { identifier: 'khach@example.com', password: loser } })).status, 401);
  assert.equal(w.state.auditLogs.filter((l) => l.action === 'password_reset').length, 1);
});

test('reset-password: tài khoản bị khóa sau khi xin liên kết → 400 chung, token bị đốt, mật khẩu không đổi', async (t) => {
  const w = await world();
  t.after(w.app.close);
  await w.app.call('POST', '/auth/forgot-password', { body: { email: 'khach@example.com' } });
  await flush();
  const token = tokenOf(w.mailer.sent[0]);
  const u = w.state.users.find((x) => x.email === 'khach@example.com');
  const hashBefore = u.passwordHash;
  u.status = 'disabled';
  const r = await w.app.call('POST', '/auth/reset-password', { body: { token, newPassword: 'MatKhauMoi99' } });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'invalid_or_expired_token');
  assert.equal(u.passwordHash, hashBefore);
  assert.ok(w.state.passwordResets[0].usedAt);
});

test('mailer ném lỗi (đồng bộ hoặc bất đồng bộ) → forgot-password vẫn 200 cùng phản hồi', async (t) => {
  for (const mailer of [
    { async send() { throw new Error('smtp down'); } },
    { send() { throw new Error('sync boom'); } },
    { send() { return Promise.reject(new Error('rejected')); } }
  ]) {
    const w = await world({ mailer });
    t.after(w.app.close);
    const r = await w.app.call('POST', '/auth/forgot-password', { body: { email: 'khach@example.com' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.message, GENERIC);
    await flush();
    assert.equal(w.state.passwordResets.length, 1, 'yêu cầu vẫn được ghi nhận');
  }
});

test('log không chứa email, token, liên kết hay nội dung thư khi gửi thất bại (chỉ loại email + mã lỗi)', async (t) => {
  const lines = [];
  const logger = { info: (...a) => lines.push(a.join(' ')), warn: (...a) => lines.push(a.join(' ')), error: (...a) => lines.push(a.join(' ')) };
  const cfg = loadConfig({ NODE_ENV: 'test', JWT_SECRET: 'test-secret-test-secret-test-secret-123', MAIL_ENABLED: 'true', SMTP_HOST: 'smtp.test', MAIL_FROM: 'PetCare <no-reply@petcare.test>' });
  const captured = [];
  const mailer = createMailer({
    config: cfg,
    logger,
    transportFactory: () => ({ async sendMail(m) { captured.push(m); throw Object.assign(new Error(`lỗi gửi tới ${m.to}: ${m.text}`), { code: 'ECONNREFUSED' }); } })
  });
  const w = await world({ mailer, app: { logger } });
  t.after(w.app.close);
  await w.app.call('POST', '/auth/forgot-password', { body: { email: 'khach@example.com' } });
  await flush();
  assert.equal(captured.length, 1);
  const token = tokenOf(captured[0]);
  const all = lines.join('\n');
  assert.match(all, /mail_failed:passwordReset:ECONNREFUSED/);
  assert.ok(!all.includes('khach@example.com'));
  assert.ok(!all.includes(token));
  assert.ok(!all.includes('reset-password.html'));
});

test('limiter của forgot/reset-password tách biệt nhau và tách khỏi login', async (t) => {
  const w = await world({ app: { env: { AUTH_RATE_LIMIT_MAX: '2' } } });
  t.after(w.app.close);
  const forgot = () => w.app.call('POST', '/auth/forgot-password', { body: { email: 'khach@example.com' } });
  assert.equal((await forgot()).status, 200);
  assert.equal((await forgot()).status, 200);
  const blocked = await forgot();
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.code, 'rate_limited');
  // login và reset-password có kho đếm riêng nên không bị ảnh hưởng.
  assert.equal((await w.app.call('POST', '/auth/login', { body: { identifier: 'khach@example.com', password: 'matkhau123' } })).status, 200);
  assert.equal((await w.app.call('POST', '/auth/reset-password', { body: { token: 'x', newPassword: 'MatKhauMoi99' } })).status, 400);
});

test('thiếu mailer (app cũ/test cũ) → forgot-password vẫn hoạt động, không ném lỗi', async (t) => {
  const app = await startTestApp({ now: '2026-06-10T03:00:00Z' }); // mailer mặc định: enabled=false → chỉ ghi mail_skipped
  t.after(app.close);
  await app.registerCustomer({ email: 'khach@example.com' });
  const r = await app.call('POST', '/auth/forgot-password', { body: { email: 'khach@example.com' } });
  assert.equal(r.status, 200);
  assert.equal(app.testHelpers.state.passwordResets.length, 1);
});
