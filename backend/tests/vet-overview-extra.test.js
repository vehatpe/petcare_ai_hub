'use strict';

/** S33.1 G2 — bổ sung kiểm thử cho GET /vet/overview (múi giờ, vet chưa gắn cơ sở, cổng, cô lập, header). Không đổi hành vi. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startTestApp } = require('./helpers/harness');
const { nowInTz, addDays } = require('../src/utils/time');

async function makeProviderAndVets(app, admin, n, orgName) {
  const email = `vox-p${n}@clinic.vn`;
  const reg = await app.call('POST', '/auth/register', {
    body: {
      role: 'provider', fullName: `Chủ ${n}`, email, phone: `09150000${n}0`, password: 'Password123!',
      orgName, orgType: 'clinic', orgArea: 'Quận 1, TP.HCM', licenseNo: `GP-X${n}`, taxCode: `03123458${n}0`
    }
  });
  assert.equal(reg.status, 201);
  assert.equal((await app.call('POST', `/admin/users/${reg.data.user.id}/approve`, { token: admin.token })).status, 200);
  const pLogin = await app.call('POST', '/auth/login', { body: { identifier: email, password: 'Password123!' } });
  const providerId = pLogin.data.user.providerId;
  const createVet = async (i) => {
    const vEmail = `vetx${n}-${i}@clinic.vn`;
    const res = await app.call('POST', '/provider/vets', {
      token: pLogin.data.token, body: { fullName: `BS. X${n}-${i}`, email: vEmail, phone: `0915100${n}${i}0` }
    });
    assert.equal(res.status, 201);
    const first = await app.call('POST', '/auth/login', { body: { identifier: vEmail, password: res.data.tempPassword } });
    const tempToken = first.data.token;
    await app.call('POST', '/auth/change-password', {
      token: tempToken, body: { currentPassword: res.data.tempPassword, newPassword: 'VetPassword123!' }
    });
    const second = await app.call('POST', '/auth/login', { body: { identifier: vEmail, password: 'VetPassword123!' } });
    return { token: second.data.token, user: second.data.user, tempToken };
  };
  return { providerId, pToken: pLogin.data.token, createVet };
}

const PET = '11111111-1111-4111-8111-111111111111';
function seedPet(app, ownerId) {
  app.testHelpers.state.pets.push({ id: PET, ownerId, name: 'Mimi', species: 'cat' });
}
function addBk(app, ownerId, id, vet, providerId, date, status, time = '09:00') {
  app.testHelpers.state.bookings.push({
    id, code: `BK-${id.slice(0, 6)}`, vetId: vet.user.id, providerId, ownerId,
    petId: PET, petName: 'Mimi', serviceName: 'Khám', date, time, status, notes: ''
  });
}

test('S33.1 G2: ngày/biên của overview theo APP_TIMEZONE, không theo múi giờ máy', async (t) => {
  // 2026-06-10T17:30Z = 2026-06-11 00:30 ở Asia/Ho_Chi_Minh nhưng vẫn là 2026-06-10 ở UTC.
  const NOW = '2026-06-10T17:30:00Z';
  const run = async (tz) => {
    const app = await startTestApp({ now: NOW, env: { APP_TIMEZONE: tz } });
    try {
      const admin = await app.loginStaff('admin');
      const prov = await makeProviderAndVets(app, admin, 1, 'PK TZ');
      const vet = await prov.createVet(1);
      const cust = await app.registerCustomer();
      seedPet(app, cust.user.id);
      addBk(app, cust.user.id, 'd1000001-0000-4000-8000-000000000001', vet, prov.providerId, '2026-06-10', 'pending');
      addBk(app, cust.user.id, 'd1000002-0000-4000-8000-000000000002', vet, prov.providerId, '2026-06-11', 'confirmed');
      addBk(app, cust.user.id, 'd1000003-0000-4000-8000-000000000003', vet, prov.providerId, '2026-06-16', 'pending');
      const st = app.testHelpers.state;
      st.records.push({ id: 'rz1', bookingId: 'x1', petId: PET, vetId: vet.user.id, visitDate: '2026-05-13' });
      st.records.push({ id: 'rz2', bookingId: 'x2', petId: PET, vetId: vet.user.id, visitDate: '2026-05-12' });
      const r = await app.call('GET', '/vet/overview', { token: vet.token });
      assert.equal(r.status, 200);
      assert.equal(r.data.today, nowInTz(app.clock.current, tz).date);
      return r.data;
    } finally { await app.close(); }
  };

  await t.test('Asia/Ho_Chi_Minh: hôm nay = 2026-06-11', async () => {
    const d = await run('Asia/Ho_Chi_Minh');
    assert.equal(d.today, '2026-06-11');
    assert.deepEqual(d.bookings.today, { pending: 0, confirmed: 1, completed: 0, cancelled: 0, no_show: 0, total: 1 });
    // cửa sổ 7 ngày = 06-11..06-17 (hôm nay + 6): lịch 06-10 ngoài cửa sổ
    assert.equal(d.bookings.upcoming7Days, 2);
    // bệnh án: ngưỡng -29 ngày = 05-13 -> chỉ 05-13 tính, 05-12 (-30) không
    assert.deepEqual(d.records, { total: 2, last30Days: 1 });
  });

  await t.test('UTC: hôm nay = 2026-06-10', async () => {
    const d = await run('UTC');
    assert.equal(d.today, '2026-06-10');
    assert.deepEqual(d.bookings.today, { pending: 1, confirmed: 0, completed: 0, cancelled: 0, no_show: 0, total: 1 });
    // cửa sổ 06-10..06-16
    assert.equal(d.bookings.upcoming7Days, 3);
    // ngưỡng -29 ngày = 05-12 -> cả hai bệnh án tính
    assert.deepEqual(d.records, { total: 2, last30Days: 2 });
  });
});

test('S33.1 G2: biên upcoming7Days (0/+6/+7) và records.last30Days (-29/-30)', async (t) => {
  const app = await startTestApp();
  t.after(app.close);
  const admin = await app.loginStaff('admin');
  const prov = await makeProviderAndVets(app, admin, 1, 'PK Biên');
  const vet = await prov.createVet(1);
  const cust = await app.registerCustomer();
  seedPet(app, cust.user.id);
  const today = nowInTz(app.clock.current, app.config.timezone).date;
  addBk(app, cust.user.id, 'e1000000-0000-4000-8000-000000000000', vet, prov.providerId, today, 'pending');
  addBk(app, cust.user.id, 'e1000006-0000-4000-8000-000000000006', vet, prov.providerId, addDays(today, 6), 'confirmed');
  addBk(app, cust.user.id, 'e1000007-0000-4000-8000-000000000007', vet, prov.providerId, addDays(today, 7), 'confirmed');
  const st = app.testHelpers.state;
  st.records.push({ id: 'rb1', bookingId: 'y1', petId: PET, vetId: vet.user.id, visitDate: addDays(today, -29) });
  st.records.push({ id: 'rb2', bookingId: 'y2', petId: PET, vetId: vet.user.id, visitDate: addDays(today, -30) });
  const d = (await app.call('GET', '/vet/overview', { token: vet.token })).data;
  assert.equal(d.bookings.upcoming7Days, 2, 'today và +6 tính; +7 không');
  assert.deepEqual(d.records, { total: 2, last30Days: 1 });
});

test('S33.1 G2: vet chưa gắn cơ sở -> facility === null', async (t) => {
  const app = await startTestApp();
  t.after(app.close);
  const vet = await app.loginStaff('vet'); // harness tạo vet không có providerId
  const r = await app.call('GET', '/vet/overview', { token: vet.token });
  assert.equal(r.status, 200);
  assert.equal(r.data.facility, null);
  assert.equal(r.data.bookings.needsRecord, 0);
  assert.deepEqual(r.data.upcoming, []);
});

test('S33.1 G2: vet mustChangePassword -> 403 must_change_password', async (t) => {
  const app = await startTestApp();
  t.after(app.close);
  const admin = await app.loginStaff('admin');
  const prov = await makeProviderAndVets(app, admin, 1, 'PK Cổng');
  const vet = await prov.createVet(1);
  // tempToken lấy ở lần đăng nhập đầu, trước khi đổi mật khẩu => user vẫn mustChangePassword (token cũ bị thu hồi sau đổi),
  // nên dùng tài khoản vet mới tạo chưa đổi mật khẩu.
  const email = 'vetx-new@clinic.vn';
  const res = await app.call('POST', '/provider/vets', {
    token: prov.pToken, body: { fullName: 'BS. Mới', email, phone: '0915999990' }
  });
  assert.equal(res.status, 201);
  const login = await app.call('POST', '/auth/login', { body: { identifier: email, password: res.data.tempPassword } });
  assert.equal(login.data.user.mustChangePassword, true);
  const gated = await app.call('GET', '/vet/overview', { token: login.data.token });
  assert.equal(gated.status, 403);
  assert.equal(gated.body.code, 'must_change_password');
  assert.ok(vet.token);
});

test('S33.1 G2: vet bị khóa -> bị chặn giống GET /vet/bookings', async (t) => {
  const app = await startTestApp();
  t.after(app.close);
  const admin = await app.loginStaff('admin');
  const prov = await makeProviderAndVets(app, admin, 1, 'PK Khóa');
  const vet = await prov.createVet(1);
  assert.equal((await app.call('GET', '/vet/overview', { token: vet.token })).status, 200);
  app.testHelpers.state.users.find((u) => u.id === vet.user.id).status = 'disabled';
  const o = await app.call('GET', '/vet/overview', { token: vet.token });
  const b = await app.call('GET', '/vet/bookings', { token: vet.token });
  assert.equal(o.status, b.status);
  assert.equal(o.status, 403);
  assert.equal(o.body.code, b.body.code);
});

test('S33.1 G2: cô lập cùng cơ sở — vet A2 không làm đổi số của A1 và ngược lại', async (t) => {
  const app = await startTestApp();
  t.after(app.close);
  const admin = await app.loginStaff('admin');
  const prov = await makeProviderAndVets(app, admin, 1, 'PK Cùng');
  const a1 = await prov.createVet(1);
  const a2 = await prov.createVet(2);
  const cust = await app.registerCustomer();
  seedPet(app, cust.user.id);
  const today = nowInTz(app.clock.current, app.config.timezone).date;
  addBk(app, cust.user.id, 'f1000001-0000-4000-8000-000000000001', a1, prov.providerId, today, 'confirmed');
  const snap = async (v) => (await app.call('GET', '/vet/overview', { token: v.token })).data;
  const a1Before = await snap(a1);
  const a2Before = await snap(a2);
  assert.equal(a1Before.bookings.needsRecord, 1);
  assert.equal(a2Before.bookings.needsRecord, 0);

  // thêm lịch + bệnh án cho A2
  addBk(app, cust.user.id, 'f2000001-0000-4000-8000-000000000001', a2, prov.providerId, today, 'completed', '10:00');
  addBk(app, cust.user.id, 'f2000002-0000-4000-8000-000000000002', a2, prov.providerId, addDays(today, 1), 'pending', '11:00');
  app.testHelpers.state.records.push({ id: 'rf2', bookingId: 'f2000001-0000-4000-8000-000000000001', petId: PET, vetId: a2.user.id, visitDate: today });
  const a1After = await snap(a1);
  assert.deepEqual(a1After, a1Before, 'số liệu A1 không đổi khi A2 có thêm dữ liệu');
  const a2After = await snap(a2);
  assert.equal(a2After.bookings.today.total, 1);
  assert.equal(a2After.bookings.needsRecord, 0);
  assert.deepEqual(a2After.records, { total: 1, last30Days: 1 });

  // và ngược lại: A1 ghi bệnh án -> A2 không đổi
  const w = await app.call('POST', '/vet/bookings/f1000001-0000-4000-8000-000000000001/medical-record', {
    token: a1.token, body: { subjective: 's', objective: 'o', assessment: 'a', plan: 'p' }
  });
  assert.equal(w.status, 201);
  assert.deepEqual(await snap(a2), a2After, 'số liệu A2 không đổi khi A1 ghi bệnh án');
  assert.equal((await snap(a1)).bookings.needsRecord, 0);
});

const headerJsCode = fs.readFileSync(path.resolve(__dirname, '../../frontend/js/components/header.js'), 'utf8');
for (const role of ['customer', 'provider', 'admin', 'vet']) {
  test(`S33.1 G2 Header (${role}): link tới vet-dashboard.html chỉ dành cho vet (nav + popover)`, () => {
    const slots = { header: { innerHTML: '' } };
    let navHtml = '';
    const mockNav = { _defaultNavHtml: '<a href="index.html">Trang chủ</a>', get innerHTML() { return navHtml; }, set innerHTML(v) { navHtml = v; } };
    const sandbox = {
      window: { location: { pathname: '/pages/account.html', search: '' }, addEventListener() {}, dispatchEvent() {}, matchMedia: () => ({ addEventListener() {} }) },
      document: {
        querySelector: (sel) => (sel === '.main-nav' ? mockNav : null),
        querySelectorAll: (sel) => (sel === '[data-auth-slot="header"]' ? [slots.header] : []),
        getElementById: () => null, addEventListener() {}
      },
      Fmt: { esc: (s) => String(s ?? ''), initials: () => 'AB', firstName: (n) => n },
      AuthService: {
        pageUrl: (f) => f, homeUrl: () => '../index.html',
        currentUser: () => ({ id: 'u1', role, status: 'active', fullName: 'Người Test', email: 'x@y.vn', providerId: role === 'provider' ? 'c1' : undefined }),
        refresh() {}
      }
    };
    vm.createContext(sandbox);
    vm.runInContext(headerJsCode, sandbox);
    const all = navHtml + slots.header.innerHTML;
    if (role === 'vet') {
      assert.ok(/vet-dashboard\.html/.test(navHtml), 'nav vet có Tổng quan');
    } else {
      assert.ok(!/vet-dashboard\.html/.test(all), `${role} không có link tới vet-dashboard.html`);
    }
  });
}

test('S33.1 G2: GET /vet/bookings?status=<hợp lệ> lọc đúng (không 500), status lạ -> 422', async (t) => {
  const app = await startTestApp();
  t.after(app.close);
  const admin = await app.loginStaff('admin');
  const prov = await makeProviderAndVets(app, admin, 1, 'PK Status');
  const vet = await prov.createVet(1);
  const cust = await app.registerCustomer();
  seedPet(app, cust.user.id);
  const today = nowInTz(app.clock.current, app.config.timezone).date;
  addBk(app, cust.user.id, 'a9000001-0000-4000-8000-000000000001', vet, prov.providerId, today, 'pending');
  addBk(app, cust.user.id, 'a9000002-0000-4000-8000-000000000002', vet, prov.providerId, today, 'confirmed', '10:00');
  for (const st of ['pending', 'confirmed', 'completed', 'cancelled', 'no_show']) {
    const r = await app.call('GET', `/vet/bookings?status=${st}`, { token: vet.token });
    assert.equal(r.status, 200, `status=${st}`);
  }
  const p = await app.call('GET', '/vet/bookings?status=confirmed', { token: vet.token });
  assert.equal(p.body.meta.total, 1);
  assert.equal((await app.call('GET', '/vet/bookings?status=bogus', { token: vet.token })).status, 422);
});

test('S33.1 G2: GET /vet/bookings lọc date/from/to hợp lệ (không 500), sai định dạng/khoảng -> 422', async (t) => {
  const app = await startTestApp();
  t.after(app.close);
  const admin = await app.loginStaff('admin');
  const prov = await makeProviderAndVets(app, admin, 1, 'PK Ngày');
  const vet = await prov.createVet(1);
  const cust = await app.registerCustomer();
  seedPet(app, cust.user.id);
  const today = nowInTz(app.clock.current, app.config.timezone).date;
  addBk(app, cust.user.id, 'a8000001-0000-4000-8000-000000000001', vet, prov.providerId, today, 'confirmed');
  addBk(app, cust.user.id, 'a8000002-0000-4000-8000-000000000002', vet, prov.providerId, addDays(today, 3), 'confirmed', '10:00');
  const get = (q) => app.call('GET', `/vet/bookings?${q}`, { token: vet.token });
  assert.equal((await get(`date=${today}`)).body.meta.total, 1);
  assert.equal((await get(`from=${today}&to=${addDays(today, 3)}`)).body.meta.total, 2);
  assert.equal((await get(`from=${addDays(today, 1)}`)).body.meta.total, 1);
  assert.equal((await get('date=2026-02-30')).status, 422);
  assert.equal((await get(`from=${addDays(today, 3)}&to=${today}`)).status, 422);
  assert.equal((await get(`from=${today}&to=${addDays(today, 200)}`)).status, 422);
});
