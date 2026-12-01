'use strict';

/**
 * S32 Việc 0.1 — Admin phải thấy hồ sơ cơ sở HIỆN HÀNH (bảng Providers) sau khi Provider sửa.
 * Chạy trên DB giả; đường SQL thật được kiểm bởi scripts/smoke-provider-overview.js.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestApp } = require('./helpers/harness');

async function registerProvider(app, { email, phone, orgName = 'Phòng Khám Đồng Bộ' }) {
  const r = await app.call('POST', '/auth/register', { body: {
    role: 'provider', fullName: 'Chủ Cơ Sở Đồng Bộ', email, phone, password: 'Password123!',
    orgName, orgType: 'clinic', orgArea: 'Quận 1, TP.HCM', licenseNo: 'GP-DK-01', taxCode: '0312345678'
  } });
  assert.equal(r.status, 201);
  return r.data.user;
}

test('S32.0.1: Admin thấy hồ sơ cơ sở mới của Provider (facility)', async (t) => {
  const app = await startTestApp();
  t.after(app.close);
  const admin = await app.loginStaff('admin');
  const listProviders = () => app.call('GET', '/admin/users?role=provider', { token: admin.token });

  const pendingUser = await registerProvider(app, { email: 'pending-sync@clinic.vn', phone: '0912000111' });
  const user = await registerProvider(app, { email: 'sync@clinic.vn', phone: '0912000222' });

  await t.test('provider chưa duyệt: KHÔNG có khóa facility', async () => {
    const res = await listProviders();
    assert.equal(res.status, 200);
    const u = res.data.users.find((x) => x.id === pendingUser.id);
    assert.ok(u);
    assert.equal('facility' in u, false);
  });

  const approve = await app.call('POST', `/admin/users/${user.id}/approve`, { token: admin.token });
  assert.equal(approve.status, 200);
  const login = await app.call('POST', '/auth/login', { body: { identifier: 'sync@clinic.vn', password: 'Password123!' } });
  assert.equal(login.status, 200);
  const providerToken = login.data.token;

  await t.test('vừa duyệt, chưa sửa hồ sơ: facility có giá trị null (không undefined)', async () => {
    const u = (await listProviders()).data.users.find((x) => x.id === user.id);
    assert.ok(u.facility, 'provider đã duyệt phải có facility');
    assert.equal(u.facility.address, null);
    assert.equal(u.facility.phone, null);
    assert.equal(u.facility.description, null);
    assert.equal(u.facility.isActive, true);
    assert.equal(u.facility.licenseNo, 'GP-DK-01');
    assert.equal(u.facility.taxCode, '0312345678');
    assert.equal(u.orgName, 'Phòng Khám Đồng Bộ');
  });

  await t.test('sau PUT /provider/profile, Admin thấy giá trị MỚI', async () => {
    const put = await app.call('PUT', '/provider/profile', { token: providerToken, body: {
      address: '99 Lê Lợi, Q.1', phone: '0909 111 222', description: 'Mô tả mới của cơ sở', licenseNo: 'GP-MOI-99', taxCode: '0109876543'
    } });
    assert.equal(put.status, 200);

    const res = await listProviders();
    const u = res.data.users.find((x) => x.id === user.id);
    assert.deepEqual(Object.keys(u.facility).sort(),
      ['address', 'description', 'isActive', 'licenseNo', 'phone', 'taxCode', 'updatedAt']);
    assert.equal(u.facility.address, '99 Lê Lợi, Q.1');
    assert.equal(u.facility.phone, '0909111222');
    assert.equal(u.facility.description, 'Mô tả mới của cơ sở');
    assert.equal(u.facility.licenseNo, 'GP-MOI-99');
    assert.equal(u.facility.taxCode, '0109876543');
    assert.equal(u.facility.isActive, true);
    assert.ok(u.facility.updatedAt);
    // SĐT tài khoản và SĐT cơ sở là hai thứ khác nhau
    assert.equal(u.phone, '0912000222');
    assert.notEqual(u.facility.phone, u.phone);
    // legacy fields cũng đọc từ Providers
    assert.equal(u.licenseNo, 'GP-MOI-99');
    assert.match(res.headers.get('cache-control') || '', /no-store/);
  });

  await t.test('orgName/orgArea/orgType của provider ĐÃ DUYỆT lấy từ Providers, không phải ảnh chụp lúc đăng ký', async () => {
    const providerId = (await listProviders()).data.users.find((x) => x.id === user.id).providerId;
    const row = app.testHelpers.state.providers.find((p) => p.id === providerId);
    row.name = 'Tên Cơ Sở Do Admin Đổi';
    row.area = 'Quận 7';
    row.type = 'spa';
    const u = (await listProviders()).data.users.find((x) => x.id === user.id);
    assert.equal(u.orgName, 'Tên Cơ Sở Do Admin Đổi');
    assert.equal(u.orgArea, 'Quận 7');
    assert.equal(u.orgType, 'spa');
    // provider chưa duyệt vẫn dùng ảnh chụp lúc đăng ký
    const p = (await listProviders()).data.users.find((x) => x.id === pendingUser.id);
    assert.equal(p.orgName, 'Phòng Khám Đồng Bộ');
  });

  await t.test('khách/bác sĩ/admin không có facility; thao tác duyệt/khóa cũ vẫn chạy', async () => {
    const all = (await app.call('GET', '/admin/users', { token: admin.token })).data.users;
    for (const u of all.filter((x) => x.role !== 'provider')) assert.equal('facility' in u, false, u.role);
    const dis = await app.call('POST', `/admin/users/${user.id}/disable`, { token: admin.token, body: {} });
    assert.equal(dis.status, 200);
    const u = (await listProviders()).data.users.find((x) => x.id === user.id);
    assert.equal(u.status, 'disabled');
    assert.equal(u.facility.isActive, false, 'khóa provider → cơ sở không hoạt động');
  });
});

test('S32.0.2: /auth/me của provider đọc tên/khu vực/loại hình từ Providers; vai trò khác không bị ảnh hưởng', async (t) => {
  const app = await startTestApp();
  t.after(app.close);
  const admin = await app.loginStaff('admin');

  const reg = await app.call('POST', '/auth/register', { body: {
    role: 'provider', fullName: 'Chủ Cơ Sở Me', email: 'me-sync@clinic.vn', phone: '0912333444', password: 'Password123!',
    orgName: 'Tên Lúc Đăng Ký', orgType: 'clinic', orgArea: 'Quận 1' } });
  assert.equal(reg.status, 201);
  const ap = await app.call('POST', `/admin/users/${reg.data.user.id}/approve`, { token: admin.token });
  assert.equal(ap.status, 200);
  const login = await app.call('POST', '/auth/login', { body: { identifier: 'me-sync@clinic.vn', password: 'Password123!' } });
  const token = login.data.token;

  const before = await app.call('GET', '/auth/me', { token });
  assert.equal(before.data.user.orgName, 'Tên Lúc Đăng Ký');

  const row = app.testHelpers.state.providers.find((p) => p.id === ap.data.providerId);
  row.name = 'Tên Cơ Sở Hiện Hành';
  row.area = 'Quận 7';
  row.type = 'hotel';

  const me = await app.call('GET', '/auth/me', { token });
  assert.equal(me.data.user.orgName, 'Tên Cơ Sở Hiện Hành');
  assert.equal(me.data.user.orgArea, 'Quận 7');
  assert.equal(me.data.user.orgType, 'hotel');
  const again = await app.call('POST', '/auth/login', { body: { identifier: '0912333444', password: 'Password123!' } });
  assert.equal(again.data.user.orgName, 'Tên Cơ Sở Hiện Hành', 'đăng nhập cũng đọc từ Providers');

  // customer / vet / admin không bị ảnh hưởng (không có orgName)
  const customer = await app.registerCustomer();
  assert.equal((await app.call('GET', '/auth/me', { token: customer.token })).data.user.orgName, undefined);
  const vet = await app.loginStaff('vet');
  app.testHelpers.state.users.find((u) => u.id === vet.user.id).providerId = ap.data.providerId;
  assert.equal((await app.call('GET', '/auth/me', { token: vet.token })).data.user.orgName, undefined, 'vet không lấy tên cơ sở');
  assert.equal((await app.call('GET', '/auth/me', { token: admin.token })).data.user.orgName, undefined);
});
