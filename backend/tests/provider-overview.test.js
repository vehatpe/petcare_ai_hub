'use strict';

/** S32 Việc 1+2 — GET /provider/overview và serviceCategories (DB giả; SQL thật do smoke-provider-overview.js kiểm). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestApp } = require('./helpers/harness');
const { nowInTz, addDays } = require('../src/utils/time');

async function makeProvider(app, admin, n, orgName) {
  const email = `ov${n}@clinic.vn`;
  const reg = await app.call('POST', '/auth/register', { body: {
    role: 'provider', fullName: `Chủ ${n}`, email, phone: `09130000${n}0`, password: 'Password123!',
    orgName, orgType: 'clinic', orgArea: 'Quận 1, TP.HCM', licenseNo: `GP-${n}`, taxCode: `031234567${n}`
  } });
  assert.equal(reg.status, 201);
  assert.equal((await app.call('POST', `/admin/users/${reg.data.user.id}/approve`, { token: admin.token })).status, 200);
  const login = await app.call('POST', '/auth/login', { body: { identifier: email, password: 'Password123!' } });
  return { token: login.data.token, user: login.data.user, providerId: login.data.user.providerId };
}

test('S32 Việc 1: GET /provider/overview', async (t) => {
  const app = await startTestApp();
  t.after(app.close);
  const admin = await app.loginStaff('admin');
  const A = await makeProvider(app, admin, 1, 'Phòng Khám A');
  const B = await makeProvider(app, admin, 2, 'Phòng Khám B');
  const st = app.testHelpers.state;
  const today = nowInTz(app.clock.current, app.config.timezone).date;
  const bk = (providerId, date, status, i) => st.bookings.push({ id: `bk-${providerId}-${date}-${status}-${i}`, providerId, date, status, userId: 'u-x' });

  // A: hôm nay 2 pending, 1 confirmed, 1 completed, 1 cancelled, 1 no_show; quá khứ 1 pending; +6 ngày 1 confirmed; +7 ngày 1 pending
  bk(A.providerId, today, 'pending', 1); bk(A.providerId, today, 'pending', 2);
  bk(A.providerId, today, 'confirmed', 1); bk(A.providerId, today, 'completed', 1);
  bk(A.providerId, today, 'cancelled', 1); bk(A.providerId, today, 'no_show', 1);
  bk(A.providerId, addDays(today, -1), 'pending', 1);
  bk(A.providerId, addDays(today, 6), 'confirmed', 1);
  bk(A.providerId, addDays(today, 7), 'pending', 1);
  bk(B.providerId, today, 'pending', 9);
  st.users.push({ id: 'vet-a1', role: 'vet', status: 'active', providerId: A.providerId });
  st.users.push({ id: 'vet-a2', role: 'vet', status: 'disabled', providerId: A.providerId });
  st.users.push({ id: 'vet-b1', role: 'vet', status: 'active', providerId: B.providerId });
  st.services.push({ id: 's1', providerId: A.providerId, category: 'grooming', categoryLabel: 'Spa', active: true });
  st.services.push({ id: 's2', providerId: A.providerId, category: 'grooming', categoryLabel: 'Spa', active: true });
  st.services.push({ id: 's3', providerId: A.providerId, category: 'checkup', categoryLabel: 'Khám', active: true });
  st.services.push({ id: 's4', providerId: A.providerId, category: 'checkup', categoryLabel: 'Khám', active: false });
  st.services.push({ id: 's5', providerId: B.providerId, category: 'spa', categoryLabel: 'X', active: true });

  await t.test('đếm đúng, đúng biên 7 ngày, cô lập giữa 2 cơ sở, no-store', async () => {
    const res = await app.call('GET', '/provider/overview', { token: A.token });
    assert.equal(res.status, 200);
    const d = res.data;
    assert.equal(d.today, today);
    assert.deepEqual(d.facility, { id: A.providerId, name: 'Phòng Khám A', isActive: true });
    assert.deepEqual(d.bookings.today, { pending: 2, confirmed: 1, completed: 1, cancelled: 1, no_show: 1, total: 6 });
    assert.equal(d.bookings.pendingFromToday, 3);   // 2 hôm nay + 1 ở +7
    assert.equal(d.bookings.pendingBeforeToday, 1);
    assert.equal(d.bookings.upcoming7Days, 4);      // hôm nay: 2 pending + 1 confirmed; +6: 1 confirmed; +7 nằm ngoài cửa sổ
  });

  await t.test('cơ sở khác chỉ thấy số của mình', async () => {
    const d = (await app.call('GET', '/provider/overview', { token: B.token })).data;
    assert.equal(d.bookings.today.total, 1);
    assert.equal(d.vets.active, 1);
    assert.equal(d.vets.disabled, 0);
    assert.deepEqual(d.services, { active: 1, inactive: 0 });
  });

  await t.test('bác sĩ & dịch vụ của A', async () => {
    const d = (await app.call('GET', '/provider/overview', { token: A.token })).data;
    assert.deepEqual(d.vets, { active: 1, disabled: 1 });
    assert.deepEqual(d.services, { active: 3, inactive: 1 });
  });

  await t.test('profile.missing phản ánh hồ sơ và cập nhật sau PUT', async () => {
    let d = (await app.call('GET', '/provider/overview', { token: A.token })).data;
    assert.deepEqual(d.profile.missing, ['address', 'phone', 'description', 'licenseDocument']);
    assert.equal(d.profile.hasLicenseDocument, false);
    const put = await app.call('PUT', '/provider/profile', { token: A.token, body: { address: '1 Lê Lợi', phone: '0909111222', description: 'Mô tả' } });
    assert.equal(put.status, 200);
    d = (await app.call('GET', '/provider/overview', { token: A.token })).data;
    assert.deepEqual(d.profile.missing, ['licenseDocument']);
  });

  await t.test('không lộ dữ liệu cá nhân và có Cache-Control: no-store', async () => {
    const r = await fetch(`${app.baseUrl}/provider/overview`, { headers: { Authorization: `Bearer ${A.token}` } });
    assert.match(r.headers.get('cache-control') || '', /no-store/);
    const text = await r.text();
    assert.ok(!/@clinic\.vn|u-x|0913/.test(text));
  });

  await t.test('cơ sở bị khóa vẫn trả 200 với isActive=false', async () => {
    st.providers.find((p) => p.id === B.providerId).active = false;
    const res = await app.call('GET', '/provider/overview', { token: B.token });
    assert.equal(res.status, 200);
    assert.equal(res.data.facility.isActive, false);
  });

  await t.test('phân quyền: ẩn danh 401, customer/vet/admin 403, provider thiếu providerId 404', async () => {
    assert.equal((await app.call('GET', '/provider/overview')).status, 401);
    const c = await app.registerCustomer({});
    assert.equal((await app.call('GET', '/provider/overview', { token: c.token })).status, 403);
    const v = await app.loginStaff('vet');
    assert.equal((await app.call('GET', '/provider/overview', { token: v.token })).status, 403);
    assert.equal((await app.call('GET', '/provider/overview', { token: admin.token })).status, 403);
    const lone = await app.loginStaff('provider');
    assert.equal((await app.call('GET', '/provider/overview', { token: lone.token })).status, 404);
  });
});

test('S32 Việc 2: serviceCategories trong GET/PUT /provider/profile', async (t) => {
  const app = await startTestApp();
  t.after(app.close);
  const admin = await app.loginStaff('admin');
  const A = await makeProvider(app, admin, 3, 'Phòng Khám C');
  const st = app.testHelpers.state;

  const get = async () => (await app.call('GET', '/provider/profile', { token: A.token })).data;
  assert.deepEqual((await get()).serviceCategories, []);

  st.services.push({ id: 'c1', providerId: A.providerId, category: 'grooming', categoryLabel: 'Spa', active: true });
  st.services.push({ id: 'c2', providerId: A.providerId, category: 'grooming', categoryLabel: 'Spa', active: true });
  st.services.push({ id: 'c3', providerId: A.providerId, category: 'checkup', categoryLabel: 'Khám', active: true });
  st.services.push({ id: 'c4', providerId: A.providerId, category: 'vaccine', categoryLabel: 'Tiêm', active: false });

  const expected = [
    { category: 'checkup', categoryLabel: 'Khám', count: 1 },
    { category: 'grooming', categoryLabel: 'Spa', count: 2 }
  ];
  assert.deepEqual((await get()).serviceCategories, expected);
  const changed = await app.call('PUT', '/provider/profile', { token: A.token, body: { address: '5 Nguyễn Huệ' } });
  assert.equal(changed.status, 200);
  assert.deepEqual(changed.data.serviceCategories, expected);
  const same = await app.call('PUT', '/provider/profile', { token: A.token, body: { address: '5 Nguyễn Huệ' } });
  assert.deepEqual(same.data.serviceCategories, expected, 'nhánh "không đổi" cũng có serviceCategories');
});
