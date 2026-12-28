'use strict';

/**
 * R2A — email theo sự kiện (duyệt/từ chối hồ sơ, cơ sở xác nhận/hủy lịch) và mật khẩu tạm do admin đặt.
 * App thật + DB giả + mailer giả. SQL thật do smoke-password-reset.js / smoke-notifications.js kiểm.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { startTestApp } = require('./helpers/harness');
const { makeToken } = require('./helpers/test-harness');

const flush = async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r)); };
const SECRET = 'GHI-CHU-BI-MAT';
const NOW = '2026-06-15T03:00:00.000Z'; // 10:00 giờ VN, thứ Hai
const TODAY = '2026-06-15';

function fakeMailer() {
  const sent = [];
  return { sent, async send(m) { sent.push(m); return { sent: true }; } };
}

async function world(extra = {}) {
  const mailer = extra.mailer || fakeMailer();
  const app = await startTestApp({ now: NOW, mailer });
  const { state } = app.testHelpers;
  const adminId = crypto.randomUUID();
  await app.testHelpers.addStaff('admin', { id: adminId, email: 'admin@petcare.vn', phone: '0988888888', passwordHash: bcrypt.hashSync('AdminPass123', 4) });
  const admin = (await app.call('POST', '/auth/login', { body: { identifier: 'admin@petcare.vn', password: 'AdminPass123' } })).data;
  return { app, mailer, state, admin };
}

const providerBody = (n = 1) => ({
  role: 'provider', fullName: `Chủ cơ sở ${n}`, email: `prov${n}@clinic.vn`, phone: `093300000${n}`, password: 'matkhau123',
  orgName: `Phòng khám ${n}`, orgType: 'clinic', orgArea: 'Quận 3'
});

// ---------------- duyệt / từ chối hồ sơ ----------------
test('admin duyệt hồ sơ → email accountApproved tới đúng người đó (chưa đăng nhập được nên chuông không tới)', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const reg = await w.app.call('POST', '/auth/register', { body: providerBody(1) });
  const id = reg.data.user.id;
  const r = await w.app.call('POST', `/admin/users/${id}/approve`, { token: w.admin.token, body: { area: 'Quận 3' } });
  assert.equal(r.status, 200);
  await flush();
  assert.equal(w.mailer.sent.length, 1);
  const m = w.mailer.sent[0];
  assert.equal(m.to, 'prov1@clinic.vn');
  assert.equal(m.type, 'accountApproved');
  assert.match(m.subject, /phê duyệt/);
  assert.ok(m.text.includes('/pages/login.html'));
  assert.ok(m.text.includes('đối tác'));
});

test('admin từ chối hồ sơ → email accountRejected, KHÔNG chứa lý do do admin gõ', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const reg = await w.app.call('POST', '/auth/register', { body: providerBody(2) });
  const r = await w.app.call('POST', `/admin/users/${reg.data.user.id}/reject`, { token: w.admin.token, body: { reason: 'LY-DO-BI-MAT' } });
  assert.equal(r.status, 200);
  await flush();
  assert.equal(w.mailer.sent.length, 1);
  assert.equal(w.mailer.sent[0].type, 'accountRejected');
  assert.equal(w.mailer.sent[0].to, 'prov2@clinic.vn');
  assert.ok(!(w.mailer.sent[0].text + w.mailer.sent[0].html + w.mailer.sent[0].subject).includes('LY-DO-BI-MAT'));
});

test('bác sĩ độc lập được duyệt/từ chối cũng nhận email; duyệt thất bại (409) hoặc không có quyền thì KHÔNG gửi', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const vet = (n) => ({ role: 'vet', fullName: `Bác sĩ ${n}`, email: `vet${n}@b.test`, phone: `096100000${n}`, password: 'matkhau123', licenseNo: `HN-${n}/2020`, orgArea: 'Quận 3', licenseExpiresOn: '2030-12-31' });
  const v1 = (await w.app.call('POST', '/auth/register', { body: vet(1) })).data.user.id;
  const v2 = (await w.app.call('POST', '/auth/register', { body: vet(2) })).data.user.id;
  assert.equal((await w.app.call('POST', `/admin/users/${v1}/approve`, { token: w.admin.token, body: {} })).status, 200);
  assert.equal((await w.app.call('POST', `/admin/users/${v2}/reject`, { token: w.admin.token, body: { reason: 'Thiếu hồ sơ' } })).status, 200);
  await flush();
  assert.deepEqual(w.mailer.sent.map((m) => [m.type, m.to]), [['accountApproved', 'vet1@b.test'], ['accountRejected', 'vet2@b.test']]);
  assert.match(w.mailer.sent[0].text, /bác sĩ thú y/);
  w.mailer.sent.length = 0;
  // Duyệt lần hai → 409; không phải admin → 403; không đăng nhập → 401: đều không gửi thư.
  assert.equal((await w.app.call('POST', `/admin/users/${v1}/approve`, { token: w.admin.token, body: {} })).status, 409);
  const cust = await w.app.registerCustomer();
  assert.equal((await w.app.call('POST', `/admin/users/${v2}/approve`, { token: cust.token, body: {} })).status, 403);
  assert.equal((await w.app.call('POST', `/admin/users/${v2}/approve`, { body: {} })).status, 401);
  await flush();
  assert.equal(w.mailer.sent.length, 0);
});

test('mailer lỗi khi duyệt/từ chối → nghiệp vụ vẫn thành công', async (t) => {
  for (const mailer of [{ async send() { throw new Error('smtp'); } }, { send() { throw new Error('sync'); } }]) {
    const w = await world({ mailer });
    t.after(w.app.close);
    const reg = await w.app.call('POST', '/auth/register', { body: providerBody(3) });
    const r = await w.app.call('POST', `/admin/users/${reg.data.user.id}/approve`, { token: w.admin.token, body: {} });
    assert.equal(r.status, 200);
    assert.equal(w.state.users.find((u) => u.id === reg.data.user.id).status, 'active');
  }
});

// ---------------- đặt lịch ----------------
async function bookingWorld() {
  const w = await world();
  const { state } = w;
  state.providers.push({ id: 'r2a-prov', name: 'Phòng khám Thử', area: 'Quận 1', type: 'clinic', isActive: true, isSample: false });
  state.services.push({
    id: 'r2a-svc', providerId: 'r2a-prov', category: 'medical', categoryLabel: 'Khám & điều trị', name: 'Khám tổng quát',
    priceVnd: 100000, unit: 'lượt', slotCapacity: 5, isSample: false, active: true
  });
  const provUser = { id: crypto.randomUUID(), role: 'provider', status: 'active', fullName: 'NV cơ sở', email: 'nv@clinic.vn', phone: '0950000001', providerId: 'r2a-prov' };
  state.users.push(provUser);
  const tok = (u) => makeToken(u, w.app.config);
  const cust = await w.app.registerCustomer({ email: 'khach-dat-lich@example.com' });
  const pet = await w.app.createPet(cust.token, { name: 'Bơ' });
  const book = async (time = '14:00') => {
    const res = await w.app.call('POST', '/bookings', { token: cust.token, body: { petId: pet.id, serviceId: 'r2a-svc', date: TODAY, time, notes: SECRET } });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.data.id;
  };
  return { ...w, provUser, cust, book, provCall: (method, path, body) => w.app.call(method, path, { token: tok(provUser), body }) };
}

test('cơ sở xác nhận lịch → email bookingConfirmed tới KHÁCH (tên dịch vụ, cơ sở, giờ hẹn), không có ghi chú', async (t) => {
  const w = await bookingWorld();
  t.after(w.app.close);
  const id = await w.book();
  await flush();
  assert.equal(w.mailer.sent.length, 0, 'đặt lịch không gửi email');
  assert.equal((await w.provCall('PATCH', `/bookings/${id}/confirm`)).status, 200);
  await flush();
  assert.equal(w.mailer.sent.length, 1);
  const m = w.mailer.sent[0];
  assert.equal(m.to, 'khach-dat-lich@example.com');
  assert.equal(m.type, 'bookingConfirmed');
  assert.ok(m.text.includes('Khám tổng quát') && m.text.includes('Phòng khám Thử') && m.text.includes('15/06/2026 14:00'));
  assert.ok(!(m.text + m.html).includes(SECRET));
  assert.ok(m.text.includes('/pages/customer-dashboard.html'));
});

test('cơ sở hủy lịch → email bookingCancelled tới khách, KHÔNG có lý do hủy; khách tự hủy thì không gửi email', async (t) => {
  const w = await bookingWorld();
  t.after(w.app.close);
  const id1 = await w.book('14:00');
  const id2 = await w.book('17:00');
  const r = await w.provCall('PATCH', `/bookings/${id1}/cancel`, { reason: 'LY-DO-BI-MAT' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await flush();
  assert.equal(w.mailer.sent.length, 1);
  assert.equal(w.mailer.sent[0].type, 'bookingCancelled');
  assert.equal(w.mailer.sent[0].to, 'khach-dat-lich@example.com');
  assert.ok(!(w.mailer.sent[0].text + w.mailer.sent[0].html).includes('LY-DO-BI-MAT'));
  w.mailer.sent.length = 0;
  assert.equal((await w.app.call('PATCH', `/bookings/${id2}/cancel`, { token: w.cust.token, body: { reason: SECRET } })).status, 200);
  await flush();
  assert.equal(w.mailer.sent.length, 0);
});

test('không gửi email cho khách đã bị khóa hoặc không có email; hoàn tất lịch không gửi email', async (t) => {
  const w = await bookingWorld();
  t.after(w.app.close);
  const id1 = await w.book('14:00');
  w.state.users.find((u) => u.email === 'khach-dat-lich@example.com').status = 'disabled';
  assert.equal((await w.provCall('PATCH', `/bookings/${id1}/confirm`)).status, 200);
  await flush();
  assert.equal(w.mailer.sent.length, 0);
  w.state.users.find((u) => u.email === 'khach-dat-lich@example.com').status = 'active';
  w.app.clock.current = new Date('2026-06-15T09:30:00Z'); // 17:00 giờ VN: lịch 14:00 đã qua
  w.app.testHelpers.addClinicalRecord(id1);
  assert.equal((await w.provCall('PATCH', `/bookings/${id1}/complete`)).status, 200);
  await flush();
  assert.equal(w.mailer.sent.length, 0);
});

test('mailer lỗi khi xác nhận/hủy lịch → nghiệp vụ vẫn thành công; thiếu mailer thật → no-op', async (t) => {
  const w = await bookingWorld();
  t.after(w.app.close);
  // Thay mailer bằng bản ném lỗi ngay trong cùng app (service giữ tham chiếu `mailer` → dùng mailer.send động).
  w.mailer.send = async () => { throw new Error('smtp down'); };
  const id = await w.book();
  assert.equal((await w.provCall('PATCH', `/bookings/${id}/confirm`)).status, 200);
  assert.equal(w.state.bookings.find((b) => b.id === id).status, 'confirmed');
  const app2 = await startTestApp({ now: NOW }); // mailer mặc định (tắt)
  t.after(app2.close);
  const c = await app2.registerCustomer();
  assert.equal((await app2.call('GET', '/bookings', { token: c.token })).status, 200);
});

// ---------------- mật khẩu tạm ----------------
async function tempWorld() {
  const w = await world();
  const reg = await w.app.registerCustomer({ email: 'nguoi-dung@example.com' });
  const user = w.state.users.find((u) => u.email === 'nguoi-dung@example.com');
  return { ...w, reg, user };
}

test('temp-password: chỉ admin; trả mật khẩu tạm đúng một lần (no-store); đăng nhập được, bắt đổi mật khẩu, phiên cũ bị thu hồi', async (t) => {
  const w = await tempWorld();
  t.after(w.app.close);
  assert.equal((await w.app.call('POST', `/admin/users/${w.user.id}/temp-password`)).status, 401);
  assert.equal((await w.app.call('POST', `/admin/users/${w.user.id}/temp-password`, { token: w.reg.token })).status, 403);
  const r = await w.app.call('POST', `/admin/users/${w.user.id}/temp-password`, { token: w.admin.token });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('pragma'), 'no-cache');
  const temp = r.data.temporaryPassword;
  assert.equal(temp.length, 12);
  assert.match(temp, /[a-z]/); assert.match(temp, /[A-Z]/); assert.match(temp, /\d/);
  assert.equal(r.data.mustChangePassword, true);
  assert.equal(r.data.id, w.user.id);
  // Phiên cũ bị thu hồi; mật khẩu cũ không còn; mật khẩu tạm đăng nhập được và buộc đổi mật khẩu.
  const stale = await w.app.call('GET', '/auth/me', { token: w.reg.token });
  assert.equal(stale.status, 401);
  assert.equal(stale.body.code, 'token_revoked');
  assert.equal((await w.app.call('POST', '/auth/login', { body: { identifier: 'nguoi-dung@example.com', password: 'matkhau123' } })).status, 401);
  const login = await w.app.call('POST', '/auth/login', { body: { identifier: 'nguoi-dung@example.com', password: temp } });
  assert.equal(login.status, 200);
  assert.equal(login.data.user.mustChangePassword, true);
  // Không lộ lại: GET danh sách người dùng không chứa mật khẩu tạm / hash.
  const list = await w.app.call('GET', '/admin/users', { token: w.admin.token });
  assert.ok(!JSON.stringify(list.body).includes(temp));
});

test('temp-password: AuditLog có hành động nhưng KHÔNG chứa mật khẩu; không đặt cho chính mình / admin khác; không đặt cho tài khoản không hoạt động', async (t) => {
  const w = await tempWorld();
  t.after(w.app.close);
  const r = await w.app.call('POST', `/admin/users/${w.user.id}/temp-password`, { token: w.admin.token });
  const temp = r.data.temporaryPassword;
  const logs = w.state.auditLogs.filter((l) => l.action === 'temp_password_set');
  assert.equal(logs.length, 1);
  assert.equal(logs[0].actorUserId, w.admin.user.id);
  assert.equal(logs[0].targetId, w.user.id);
  assert.ok(!JSON.stringify(w.state.auditLogs).includes(temp));

  const self = await w.app.call('POST', `/admin/users/${w.admin.user.id}/temp-password`, { token: w.admin.token });
  assert.equal(self.status, 403);
  const other = crypto.randomUUID();
  await w.app.testHelpers.addStaff('admin', { id: other, email: 'admin2@petcare.vn', phone: '0988888889', passwordHash: bcrypt.hashSync('AdminPass123', 4) });
  const adm2 = await w.app.call('POST', `/admin/users/${other}/temp-password`, { token: w.admin.token });
  assert.equal(adm2.status, 403);
  assert.equal((await w.app.call('POST', '/auth/login', { body: { identifier: 'admin2@petcare.vn', password: 'AdminPass123' } })).status, 200, 'mật khẩu admin khác không đổi');

  // Sau rollback giả, các đối tượng trong state bị thay bằng bản sao → tìm lại trước khi sửa.
  w.state.users.find((u) => u.email === 'nguoi-dung@example.com').status = 'disabled';
  const dis = await w.app.call('POST', `/admin/users/${w.user.id}/temp-password`, { token: w.admin.token });
  assert.equal(dis.status, 409);
  assert.equal(dis.body.code, 'not_active');
  assert.equal((await w.app.call('POST', `/admin/users/${crypto.randomUUID()}/temp-password`, { token: w.admin.token })).status, 404);
  assert.equal((await w.app.call('POST', '/admin/users/khong-phai-uuid/temp-password', { token: w.admin.token })).status, 404);
});

test('temp-password: vô hiệu hóa liên kết đặt lại mật khẩu còn hiệu lực của người dùng', async (t) => {
  const w = await tempWorld();
  t.after(w.app.close);
  await w.app.call('POST', '/auth/forgot-password', { body: { email: 'nguoi-dung@example.com' } });
  await flush();
  const token = (/#token=([A-Za-z0-9_-]+)/.exec(w.mailer.sent[0].text) || [])[1];
  assert.ok(token);
  assert.equal((await w.app.call('POST', `/admin/users/${w.user.id}/temp-password`, { token: w.admin.token })).status, 200);
  const r = await w.app.call('POST', '/auth/reset-password', { body: { token, newPassword: 'MatKhauMoi99' } });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'invalid_or_expired_token');
});
