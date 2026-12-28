'use strict';

/**
 * B3d — Bác sĩ độc lập (Users.Role='vet', ProviderId NULL): đăng ký, duyệt, API vận hành, ranh giới với cơ sở.
 * App thật + DB giả (fake-models mô phỏng CK_Users_ProviderLink). SQL thật → smoke-independent-vet.js (chủ dự án chạy).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestApp } = require('./helpers/harness');
const { makeToken } = require('./helpers/test-harness');
const { validateRegister } = require('../src/utils/validators');

const NOW = new Date('2026-06-10T03:00:00.000Z');
const uid = (n) => `cccccccc-cccc-4ccc-8ccc-${String(n).padStart(12, '0')}`;
const VET_BODY = { role: 'vet', fullName: 'Bác sĩ Độc Lập', email: 'dv1@b3d.test', phone: '0961000001', password: 'matkhau123', licenseNo: 'HN-123/2020', orgArea: 'Quận 3', licenseExpiresOn: '2030-12-31' };

async function setup() {
  const app = await startTestApp({ now: NOW.toISOString() });
  const { state } = app.testHelpers;
  state.providers.push(
    { id: 'f-a', name: 'Cơ sở A', area: 'Quận 1', type: 'clinic', isActive: true, isSample: false },
    { id: 'f-b', name: 'Cơ sở B', area: 'Quận 2', type: 'clinic', isActive: true, isSample: false }
  );
  const mk = (n, role, providerId, extra = {}) => ({ id: uid(n), role, status: 'active', fullName: `ND ${n}`, email: `u${n}@b3d.test`, phone: `09620000${String(n).padStart(2, '0')}`, providerId, ...extra });
  const admin = mk(1, 'admin', null);
  const admin2 = mk(2, 'admin', null);
  const provA = mk(3, 'provider', 'f-a');
  const provB = mk(4, 'provider', 'f-b');
  const facVet = mk(5, 'vet', 'f-a');
  state.users.push(admin, admin2, provA, provB, facVet);
  state.vetFacilities.push({ vetId: facVet.id, providerId: 'f-a', status: 'active', requestedAt: '2026-05-01T00:00:00.000Z', decidedAt: '2026-05-01T00:00:00.000Z' });
  const tok = (u) => makeToken(u, app.config);
  const t = { admin: tok(admin), admin2: tok(admin2), provA: tok(provA), provB: tok(provB), facVet: tok(facVet) };

  // đăng ký + duyệt một bác sĩ độc lập
  async function makeIndependent(over = {}, approve = true) {
    const body = { ...VET_BODY, ...over };
    const reg = await app.call('POST', '/auth/register', { body });
    assert.equal(reg.status, 201, JSON.stringify(reg.body));
    const row = state.users.find((u) => u.email === body.email);
    app.testHelpers.completeVetProfile(row.id); // cổng hồ sơ DOC-BE: làm đủ hồ sơ để được xin liên kết
    if (approve) {
      const ap = await app.call('POST', `/admin/users/${row.id}/approve`, { token: t.admin, body: {} });
      assert.equal(ap.status, 200, JSON.stringify(ap.body));
    }
    return { row, token: tok(row) };
  }
  return { app, state, t, admin, provA, provB, facVet, makeIndependent };
}

test('validateRegister: vet cần licenseNo + orgArea, từ chối orgName/orgType/taxCode', () => {
  const ok = validateRegister({ ...VET_BODY });
  assert.deepEqual(ok.errors, {});
  assert.equal(ok.value.licenseNo, 'HN-123/2020');
  assert.equal(ok.value.orgArea, 'Quận 3');
  assert.ok(validateRegister({ ...VET_BODY, licenseNo: undefined }).errors.licenseNo);
  assert.ok(validateRegister({ ...VET_BODY, licenseNo: '   ' }).errors.licenseNo);
  assert.ok(validateRegister({ ...VET_BODY, licenseNo: 'abc@#' }).errors.licenseNo);
  assert.ok(validateRegister({ ...VET_BODY, licenseNo: 'A'.repeat(51) }).errors.licenseNo);
  assert.ok(validateRegister({ ...VET_BODY, orgArea: '' }).errors.orgArea);
  assert.ok(validateRegister({ ...VET_BODY, orgArea: 'x'.repeat(101) }).errors.orgArea);
  assert.equal(validateRegister({ ...VET_BODY, orgArea: 'x'.repeat(100) }).errors.orgArea, undefined);
  assert.ok(validateRegister({ ...VET_BODY, orgName: 'Phòng khám' }).errors.orgName);
  assert.ok(validateRegister({ ...VET_BODY, orgType: 'clinic' }).errors.orgType);
  assert.ok(validateRegister({ ...VET_BODY, taxCode: '0123456789' }).errors.taxCode);
  assert.ok(validateRegister({ ...VET_BODY, role: 'admin' }).errors.role);
});

test('đăng ký vet: pending, ProviderId NULL, không token, không lộ giấy phép', async (t) => {
  const { app, state } = await setup();
  t.after(() => app.close());
  const reg = await app.call('POST', '/auth/register', { body: VET_BODY });
  assert.equal(reg.status, 201);
  assert.equal(reg.data.token, null);
  assert.equal(reg.data.user.role, 'vet');
  assert.equal(reg.data.user.status, 'pending');
  assert.equal(reg.data.user.providerId, null);
  assert.ok(!JSON.stringify(reg.data).includes('HN-123/2020'), 'không lộ OrgLicenseNo');
  const row = state.users.find((u) => u.email === VET_BODY.email);
  assert.equal(row.providerId, null);
  assert.equal(row.orgLicenseNo, 'HN-123/2020');
  assert.equal(row.orgArea, 'Quận 3');
  assert.equal(row.orgName, null);

  const bad = await app.call('POST', '/auth/register', { body: { ...VET_BODY, email: 'dv2@b3d.test', phone: '0961000002', licenseNo: undefined, orgArea: '' } });
  assert.equal(bad.status, 422);
  assert.ok(bad.body.errors.licenseNo && bad.body.errors.orgArea);
  const withOrg = await app.call('POST', '/auth/register', { body: { ...VET_BODY, email: 'dv3@b3d.test', phone: '0961000003', orgName: 'X' } });
  assert.equal(withOrg.status, 422);
});

test('đăng nhập: pending/rejected cho vet (thông điệp trung tính) + hồi quy thông điệp provider', async (t) => {
  const { app, state, t: tk } = await setup();
  t.after(() => app.close());
  await app.call('POST', '/auth/register', { body: VET_BODY });
  const login = () => app.call('POST', '/auth/login', { body: { identifier: VET_BODY.email, password: 'matkhau123' } });
  const p = await login();
  assert.equal(p.status, 403);
  assert.equal(p.body.code, 'pending');
  assert.ok(/bác sĩ/.test(p.body.message) && !/đối tác/.test(p.body.message));

  const row = state.users.find((u) => u.email === VET_BODY.email);
  const rj = await app.call('POST', `/admin/users/${row.id}/reject`, { token: tk.admin, body: { reason: 'Giấy phép không hợp lệ' } });
  assert.equal(rj.status, 200);
  const r = await login();
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'rejected');
  assert.ok(r.body.message.includes('Giấy phép không hợp lệ'));

  // hồi quy provider
  await app.call('POST', '/auth/register', { body: { role: 'provider', fullName: 'Chủ cơ sở', email: 'pv@b3d.test', phone: '0961000009', password: 'matkhau123', orgName: 'Cơ sở Mới', orgType: 'clinic', orgArea: 'Q1' } });
  const pp = await app.call('POST', '/auth/login', { body: { identifier: 'pv@b3d.test', password: 'matkhau123' } });
  assert.equal(pp.status, 403);
  assert.equal(pp.body.message, 'Tài khoản đối tác của bạn đang chờ quản trị viên phê duyệt. Chúng tôi sẽ liên hệ qua email hoặc số điện thoại đã đăng ký.');
});

test('admin duyệt/từ chối vet: nhánh lỗi, audit, race, list có licenseNo', async (t) => {
  const { app, state, t: tk, makeIndependent } = await setup();
  t.after(() => app.close());
  await app.call('POST', '/auth/register', { body: VET_BODY });
  const row = state.users.find((u) => u.email === VET_BODY.email);

  const provCount = state.providers.length;
  const list = await app.call('GET', '/admin/users?role=vet&status=pending', { token: tk.admin });
  assert.equal(list.status, 200);
  const item = list.data.users.find((u) => u.id === row.id);
  assert.equal(item.licenseNo, 'HN-123/2020');
  assert.equal(item.orgArea, 'Quận 3');
  assert.ok(item.phone && item.email && item.fullName);

  // reject cần lý do
  assert.equal((await app.call('POST', `/admin/users/${row.id}/reject`, { token: tk.admin, body: {} })).status, 422);

  // race hai admin: đúng một thành công
  const [a, b] = await Promise.all([
    app.call('POST', `/admin/users/${row.id}/approve`, { token: tk.admin, body: {} }),
    app.call('POST', `/admin/users/${row.id}/approve`, { token: tk.admin2, body: {} })
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  const ok = a.status === 200 ? a : b;
  assert.equal(ok.data.status, 'active');
  assert.equal(ok.data.providerId, null);
  assert.equal(state.users.find((u) => u.id === row.id).providerId, null);
  assert.equal(state.providers.length, provCount, 'không tạo provider');
  const logs = state.auditLogs.filter((l) => l.action === 'approve_vet');
  assert.equal(logs.length, 1);
  assert.equal(logs[0].targetType, 'user');
  assert.equal(logs[0].targetId, row.id);
  assert.equal(logs[0].detail, null);

  // đã active → 409
  assert.equal((await app.call('POST', `/admin/users/${row.id}/approve`, { token: tk.admin, body: {} })).status, 409);
  assert.equal((await app.call('POST', `/admin/users/${row.id}/reject`, { token: tk.admin, body: { reason: 'x' } })).status, 409);

  // vet có ProviderId (tạo bởi cơ sở) ở trạng thái pending → 409
  const odd = { id: uid(50), role: 'vet', status: 'pending', providerId: 'f-a', fullName: 'Odd', email: 'odd@b3d.test', phone: '0962999999' };
  state.users.push(odd);
  assert.equal((await app.call('POST', `/admin/users/${odd.id}/approve`, { token: tk.admin, body: {} })).status, 409);

  // role khác provider|vet → 400 invalid_role
  const inv = await app.call('POST', `/admin/users/${uid(3)}/approve`, { token: tk.admin, body: {} });
  assert.equal(inv.status, 409); // provider đã active
  const cust = await app.registerAndLogin({ email: 'c@b3d.test' });
  const invRole = await app.call('POST', `/admin/users/${cust.user.id}/approve`, { token: tk.admin, body: {} });
  assert.equal(invRole.status, 400);
  assert.equal(invRole.body.code, 'invalid_role');

  // reject vet khác → audit reject_vet
  const second = await makeIndependent({ email: 'dv9@b3d.test', phone: '0961000009' }, false);
  const rj = await app.call('POST', `/admin/users/${second.row.id}/reject`, { token: tk.admin, body: { reason: 'Thiếu giấy phép' } });
  assert.equal(rj.status, 200);
  assert.equal(state.auditLogs.filter((l) => l.action === 'reject_vet').length, 1);
  for (const l of state.auditLogs) {
    assert.ok(!/HN-123|@b3d\.test|0961000/.test(String(l.detail || '')), 'audit không chứa PII');
  }
  // không-admin → 403
  assert.equal((await app.call('POST', `/admin/users/${row.id}/approve`, { token: tk.provA, body: {} })).status, 403);
});

test('fake mô phỏng CK_Users_ProviderLink (role × status × ProviderId)', async () => {
  const { models, testHelpers } = require('./helpers/fake-models').createFakeModels();
  const base = { fullName: 'A', passwordHash: 'x', createdAt: 'now' };
  let n = 0;
  const mk = (role, status, providerId) => { n += 1; return models.users.create({ ...base, id: uid(100 + n), role, status, providerId, email: `k${n}@x.test`, phone: `097000000${n}` }); };
  await mk('vet', 'active', null);
  await mk('vet', 'pending', null);
  await mk('vet', 'active', 'p');
  await mk('provider', 'pending', null);
  await mk('provider', 'active', 'p');
  // provider active không ProviderId bị từ chối ở các đường UPDATE (duyệt/mở khóa)
  const pend = await mk('provider', 'pending', null);
  await assert.rejects(() => models.admin.updateUserApproval(null, { userId: pend.id, providerId: null, approvedBy: uid(1), approvedAt: 'now' }), /CK_Users_ProviderLink/);
  // vet pending ProviderId NULL duyệt được
  const vp = await mk('vet', 'pending', null);
  await models.admin.updateUserApproval(null, { userId: vp.id, providerId: null, approvedBy: uid(1), approvedAt: 'now' });
  assert.ok(testHelpers);
  await assert.rejects(() => mk('customer', 'active', 'p'), /CK_Users_ProviderLink/);
  await assert.rejects(() => mk('admin', 'active', 'p'), /CK_Users_ProviderLink/);
  await mk('customer', 'active', null);
});

test('API vận hành của vet độc lập (ProviderId NULL)', async (t) => {
  const { app, state, t: tk, makeIndependent } = await setup();
  t.after(() => app.close());
  const { row, token } = await makeIndependent();

  const me = await app.call('GET', '/auth/me', { token });
  assert.equal(me.status, 200);
  assert.equal(me.data.user.providerId, null);
  const login = await app.call('POST', '/auth/login', { body: { identifier: VET_BODY.email, password: 'matkhau123' } });
  assert.equal(login.data.user.providerId, null);

  const table = [
    ['GET', '/vet/overview'], ['GET', '/vet/bookings'], ['GET', '/vet/facilities'], ['GET', '/vet/schedule?providerId=f-a']
  ];
  // chưa có liên kết: facilities rỗng, schedule không providerId → 404 no_active_link
  const fac0 = await app.call('GET', '/vet/facilities', { token });
  assert.equal(fac0.status, 200);
  assert.equal((fac0.data.items || fac0.data).length, 0);
  const s0 = await app.call('GET', '/vet/schedule', { token });
  assert.equal(s0.status, 404);
  assert.equal(s0.body.code, 'no_active_link');
  const put0 = await app.call('PUT', '/vet/schedule', { token, body: { custom: false } });
  assert.equal(put0.status, 422);
  assert.ok(put0.body.errors.providerId);
  assert.equal((await app.call('GET', '/vet/overview', { token })).status, 200);
  assert.equal((await app.call('GET', '/vet/bookings', { token })).status, 200);

  // xin liên kết f-a rồi f-b; provider duyệt
  assert.equal((await app.call('POST', '/vet/facilities/requests', { token, body: { providerId: 'f-a' } })).status, 201);
  assert.equal((await app.call('POST', '/vet/facilities/requests', { token, body: { providerId: 'f-b' } })).status, 201);
  assert.equal((await app.call('POST', `/provider/vet-links/${row.id}/approve`, { token: tk.provB, body: {} })).status, 200);
  state.vetFacilities.find((v) => v.vetId === row.id && v.providerId === 'f-b').decidedAt = '2026-06-02T00:00:00.000Z';
  assert.equal((await app.call('POST', `/provider/vet-links/${row.id}/approve`, { token: tk.provA, body: {} })).status, 200);
  state.vetFacilities.find((v) => v.vetId === row.id && v.providerId === 'f-a').decidedAt = '2026-06-05T00:00:00.000Z';

  const fac = await app.call('GET', '/vet/facilities', { token });
  const items = fac.data.items || fac.data;
  assert.equal(items.length, 2);
  assert.ok(items.every((i) => i.isPrimary === false));

  // schedule: liên kết active đầu tiên theo DecidedAt (f-b)
  const s1 = await app.call('GET', '/vet/schedule', { token });
  assert.equal(s1.status, 200);
  assert.equal(s1.data.providerId, 'f-b');
  assert.equal((await app.call('GET', '/vet/schedule?providerId=f-a', { token })).data.providerId, 'f-a');
  assert.equal((await app.call('GET', '/vet/schedule?providerId=f-zzz', { token })).status, 404);
  assert.ok(table.length);

  // rời cơ sở bất kỳ (không có lịch tương lai) → 200, không primary_link
  const leave = await app.call('POST', '/vet/facilities/f-a/leave', { token });
  assert.equal(leave.status, 200);
  assert.equal(state.users.find((u) => u.id === row.id).providerId, null);

  // absences
  const abs = await app.call('POST', '/vet/absences', { token, body: { from: '2026-06-20', to: '2026-06-21', mode: 'full' } });
  assert.ok([200, 201, 422].includes(abs.status));
});

test('cơ sở bị khóa: vet độc lập không bị khóa theo, biến mất khỏi danh sách; admin khóa/mở được', async (t) => {
  const { app, state, t: tk, makeIndependent } = await setup();
  t.after(() => app.close());
  const { row, token } = await makeIndependent();
  await app.call('POST', '/vet/facilities/requests', { token, body: { providerId: 'f-a' } });
  await app.call('POST', `/provider/vet-links/${row.id}/approve`, { token: tk.provA, body: {} });
  state.services.push({ id: 'sv-a', providerId: 'f-a', category: 'medical', categoryLabel: 'Khám', name: 'Khám A', priceVnd: 1, unit: 'lượt', slotCapacity: 2, isSample: false, active: true });

  const before = await app.call('GET', '/services/sv-a/vets?date=2026-06-15');
  assert.equal(before.status, 200);
  assert.ok(JSON.stringify(before.data).includes(row.id), 'vet độc lập hiện trong danh sách');

  const lock = await app.call('POST', `/admin/users/${uid(3)}/disable`, { token: tk.admin });
  assert.equal(lock.status, 200);
  assert.equal(state.users.find((u) => u.id === row.id).status, 'active', 'không bị khóa theo cơ sở');
  const after = await app.call('GET', '/services/sv-a/vets?date=2026-06-15');
  assert.ok(!JSON.stringify(after.data).includes(row.id), 'biến mất khỏi cơ sở bị khóa');

  // admin khóa/mở vet độc lập (không cần cơ sở active)
  assert.equal((await app.call('POST', `/admin/users/${row.id}/disable`, { token: tk.admin })).status, 200);
  assert.equal((await app.call('POST', `/admin/users/${row.id}/enable`, { token: tk.admin })).status, 200);
  assert.equal(state.users.find((u) => u.id === row.id).status, 'active');

  // hồi quy: vet có ProviderId vẫn cần cơ sở active để mở khóa
  const fv = state.users.find((u) => u.id === uid(5));
  fv.status = 'disabled';
  const en = await app.call('POST', `/admin/users/${fv.id}/enable`, { token: tk.admin });
  assert.equal(en.status, 409);
});

test('provider không quản lý được vet độc lập; vet do cơ sở tạo không đổi', async (t) => {
  const { app, state, t: tk, makeIndependent } = await setup();
  t.after(() => app.close());
  const { row, token } = await makeIndependent();
  await app.call('POST', '/vet/facilities/requests', { token, body: { providerId: 'f-a' } });
  await app.call('POST', `/provider/vet-links/${row.id}/approve`, { token: tk.provA, body: {} });

  const list = await app.call('GET', '/provider/vets', { token: tk.provA });
  assert.equal(list.status, 200);
  assert.ok(!JSON.stringify(list.data).includes(row.id), 'không liệt kê vet độc lập');
  for (const act of ['disable', 'enable']) {
    assert.equal((await app.call('POST', `/provider/vets/${row.id}/${act}`, { token: tk.provA })).status, 404, act);
  }
  assert.equal(state.users.find((u) => u.id === row.id).status, 'active');

  // vet do cơ sở tạo: isPrimary true, leave primary → 409 primary_link
  const fac = await app.call('GET', '/vet/facilities', { token: tk.facVet });
  const items = fac.data.items || fac.data;
  assert.equal(items.find((i) => i.providerId === 'f-a').isPrimary, true);
  const leave = await app.call('POST', '/vet/facilities/f-a/leave', { token: tk.facVet });
  assert.equal(leave.status, 409);
  assert.equal(leave.body.code, 'primary_link');
});

test('hoàn tất lịch đã qua tại cơ sở không phải chính của vet độc lập', async (t) => {
  const { app, state, t: tk, makeIndependent } = await setup();
  t.after(() => app.close());
  const { row, token } = await makeIndependent();
  await app.call('POST', '/vet/facilities/requests', { token, body: { providerId: 'f-b' } });
  await app.call('POST', `/provider/vet-links/${row.id}/approve`, { token: tk.provB, body: {} });
  const cust = await app.registerAndLogin({ email: 'cc@b3d.test' });
  const pet = await app.createPet(cust.token);
  const bk = {
    id: uid(900), code: 'BK-IND-1', userId: cust.user.id, petId: pet.id, providerId: 'f-b', vetId: row.id,
    serviceId: 'sv-b', serviceName: 'Khám', petName: 'Bơ', priceVnd: 100000, date: '2026-06-09', time: '08:30', status: 'confirmed'
  };
  state.bookings.push(bk);
  app.testHelpers.addClinicalRecord(bk.id);
  const done = await app.call('PATCH', `/vet/bookings/${bk.id}/complete`, { token, body: {} });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(state.bookings.find((b) => b.id === bk.id).status, 'completed');
});
