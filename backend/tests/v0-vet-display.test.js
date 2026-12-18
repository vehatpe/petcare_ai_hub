'use strict';

/**
 * V0 — Hiển thị bác sĩ độc lập:
 *  (a) GET /vet/overview: `facilities` (liên kết active) + `pendingLinkCount`, giữ nguyên `facility`;
 *  (b) GET /provider/vet-links: licenseNo/area mọi trạng thái, email/phone chỉ khi active;
 *  (c) GET /provider/vet-links/:vetId/schedule: lịch hiệu lực chỉ tại cơ sở của người gọi.
 * App thật + DB giả (fake-models song song model thật). SQL thật → smoke-vet-links.js / smoke-independent-vet.js
 * (chủ dự án chạy). Kết quả ở đây KHÔNG thay cho smoke trên SQL Server thật.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestApp } = require('./helpers/harness');
const { makeToken } = require('./helpers/test-harness');
const { todayInTz, addDays } = require('../src/utils/time');

const NOW = new Date('2026-06-10T03:00:00.000Z');
const uid = (n) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const TS = (d) => `2026-05-${String(d).padStart(2, '0')}T12:00:00.000Z`;
const SLOTS = ['07:00', '08:30', '10:00', '14:00', '15:30', '17:00'];

async function setup() {
  const app = await startTestApp({ now: NOW.toISOString() });
  const { state } = app.testHelpers;
  const today = todayInTz(NOW, app.config.timezone);
  const prov = (id, name, extra = {}) => {
    const p = { id, name, area: 'Quận 1', type: 'clinic', isActive: true, isSample: false, ...extra };
    state.providers.push(p);
    return p;
  };
  let n = 0;
  const user = (role, extra = {}) => {
    n += 1;
    const u = {
      id: uid(n), role, status: 'active', fullName: `ND ${n}`, email: `v0u${n}@v0.test`,
      phone: `09700000${String(n).padStart(2, '0')}`, providerId: null, ...extra
    };
    state.users.push(u);
    return u;
  };
  const link = (vet, facId, status, decidedDay = 1) => state.vetFacilities.push({
    vetId: vet.id, providerId: facId, status, requestedAt: TS(1), decidedAt: status === 'pending' ? null : TS(decidedDay),
    scheduleCustom: false
  });
  const tok = (u) => makeToken(u, app.config);
  return { app, state, today, prov, user, link, tok };
}

// ---------- (a) GET /vet/overview ----------
test('V0 (a) bác sĩ độc lập có 2 liên kết active: facilities đủ 2, facility = null, thứ tự DecidedAt rồi ProviderId', async (t) => {
  const { app, prov, user, link, tok } = await setup();
  t.after(() => app.close());
  prov('f-z', 'Cơ sở Z'); prov('f-a', 'Cơ sở A'); prov('f-m', 'Cơ sở M');
  const vet = user('vet', { fullName: 'BS Độc Lập', orgLicenseNo: 'HN-1/2020', orgArea: 'Quận 3' });
  link(vet, 'f-z', 'active', 2);
  link(vet, 'f-a', 'active', 5);
  link(vet, 'f-m', 'active', 2); // cùng DecidedAt với f-z → theo ProviderId: f-m < f-z

  const r = await app.call('GET', '/vet/overview', { token: tok(vet) });
  assert.equal(r.status, 200);
  assert.equal(r.data.facility, null, 'cơ sở chính giữ nguyên (NULL với bác sĩ độc lập)');
  assert.deepEqual(r.data.facilities.map((f) => f.providerId), ['f-m', 'f-z', 'f-a']);
  assert.deepEqual(r.data.facilities[0], { providerId: 'f-m', name: 'Cơ sở M', isActive: true });
  assert.equal(r.data.pendingLinkCount, 0);
});

test('V0 (a) pending/rejected/removed không vào facilities; pendingLinkCount chỉ đếm pending', async (t) => {
  const { app, prov, user, link, tok } = await setup();
  t.after(() => app.close());
  ['f-1', 'f-2', 'f-3', 'f-4', 'f-5'].forEach((id) => prov(id, `Cơ sở ${id}`));
  const vet = user('vet');
  link(vet, 'f-1', 'active');
  link(vet, 'f-2', 'pending');
  link(vet, 'f-3', 'pending');
  link(vet, 'f-4', 'rejected');
  link(vet, 'f-5', 'removed');
  const r = await app.call('GET', '/vet/overview', { token: tok(vet) });
  assert.deepEqual(r.data.facilities.map((f) => f.providerId), ['f-1']);
  assert.equal(r.data.pendingLinkCount, 2);
});

test('V0 (a) không có liên kết nào: facilities rỗng, facility null, pendingLinkCount 0', async (t) => {
  const { app, user, tok } = await setup();
  t.after(() => app.close());
  const vet = user('vet');
  const r = await app.call('GET', '/vet/overview', { token: tok(vet) });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.facilities, []);
  assert.equal(r.data.facility, null);
  assert.equal(r.data.pendingLinkCount, 0);
});

test('V0 (a) bác sĩ do cơ sở tạo: có cả facility (chính) và facilities; cơ sở bị khóa → isActive=false', async (t) => {
  const { app, prov, user, link, tok } = await setup();
  t.after(() => app.close());
  prov('f-main', 'Cơ sở Chính');
  prov('f-lock', 'Cơ sở Khóa', { isActive: false });
  const vet = user('vet', { providerId: 'f-main' });
  link(vet, 'f-main', 'active', 1);
  link(vet, 'f-lock', 'active', 3);
  const r = await app.call('GET', '/vet/overview', { token: tok(vet) });
  assert.deepEqual(r.data.facility, { id: 'f-main', name: 'Cơ sở Chính', isActive: true });
  assert.deepEqual(r.data.facilities.map((f) => [f.providerId, f.isActive]), [['f-main', true], ['f-lock', false]]);
});

test('V0 (a) không lộ liên kết của bác sĩ khác trong tổng quan', async (t) => {
  const { app, prov, user, link, tok } = await setup();
  t.after(() => app.close());
  prov('f-a', 'Cơ sở A'); prov('f-b', 'Cơ sở B');
  const v1 = user('vet'); const v2 = user('vet');
  link(v1, 'f-a', 'active');
  link(v2, 'f-b', 'active');
  link(v2, 'f-a', 'pending');
  const r = await app.call('GET', '/vet/overview', { token: tok(v1) });
  assert.deepEqual(r.data.facilities.map((f) => f.providerId), ['f-a']);
  assert.equal(r.data.pendingLinkCount, 0);
});

// ---------- (b) GET /provider/vet-links ----------
test('V0 (b) licenseNo/area ở mọi trạng thái; email/phone CHỈ khi active, còn lại null', async (t) => {
  const { app, prov, user, link, tok } = await setup();
  t.after(() => app.close());
  prov('f-a', 'Cơ sở A');
  const owner = user('provider', { providerId: 'f-a' });
  const mk = (name, status) => {
    const v = user('vet', { fullName: name, orgLicenseNo: `CCHN-${name}`, orgArea: `Khu ${name}`, email: `${name}@secret.test`, phone: `0988${name.length}00000` });
    link(v, 'f-a', status);
    return v;
  };
  const vs = { active: mk('act', 'active'), pending: mk('pen', 'pending'), rejected: mk('rej', 'rejected'), removed: mk('rem', 'removed') };
  for (const [status, v] of Object.entries(vs)) {
    const r = await app.call('GET', `/provider/vet-links?status=${status}`, { token: tok(owner) });
    assert.equal(r.status, 200);
    assert.equal(r.data.length, 1, status);
    const row = r.data[0];
    assert.equal(row.vetId, v.id);
    assert.equal(row.licenseNo, v.orgLicenseNo, `licenseNo ở ${status}`);
    assert.equal(row.area, v.orgArea, `area ở ${status}`);
    if (status === 'active') {
      assert.equal(row.email, v.email);
      assert.equal(row.phone, v.phone);
    } else {
      assert.equal(row.email, null, `email phải null ở ${status}`);
      assert.equal(row.phone, null, `phone phải null ở ${status}`);
    }
    // Không có trường nhạy cảm nào khác
    assert.deepEqual(Object.keys(row).sort(), ['area', 'bio', 'decidedAt', 'documents', 'email', 'experienceYears', 'isPrimary', 'licenseExpiresOn', 'licenseNo', 'licenseStatus', 'phone', 'qualifications', 'requestedAt', 'requestedWorkMode', 'specialty', 'status', 'vetId', 'vetName', 'workMode']);
    const raw = JSON.stringify(r.body);
    assert.ok(!/passwordHash|password|birth|licenseDoc/i.test(raw), 'không lộ mật khẩu/giấy tờ khác');
  }
});

test('V0 (b) bác sĩ chưa có CCHN/khu vực → licenseNo/area = null (không bịa)', async (t) => {
  const { app, prov, user, link, tok } = await setup();
  t.after(() => app.close());
  prov('f-a', 'Cơ sở A');
  const owner = user('provider', { providerId: 'f-a' });
  const v = user('vet', { providerId: 'f-a' });
  link(v, 'f-a', 'active');
  const r = await app.call('GET', '/provider/vet-links?status=active', { token: tok(owner) });
  assert.equal(r.data[0].licenseNo, null);
  assert.equal(r.data[0].area, null);
  assert.equal(r.data[0].isPrimary, true);
});

test('V0 (b) API công khai /services/:id/vets KHÔNG lộ licenseNo/email/phone của bác sĩ', async (t) => {
  const { app, state, prov, user, link } = await setup();
  t.after(() => app.close());
  prov('f-a', 'Cơ sở A');
  state.services.push({ id: 'sv-a', providerId: 'f-a', category: 'medical', categoryLabel: 'Khám', name: 'Khám A', priceVnd: 1, unit: 'lượt', slotCapacity: 2, isSample: false, active: true });
  const v = user('vet', { orgLicenseNo: 'SECRET-LICENSE-99', orgArea: 'Khu bí mật', email: 'leak@leak.test', phone: '0999888777' });
  link(v, 'f-a', 'active');
  const r = await app.call('GET', '/services/sv-a/vets?date=2026-06-15');
  assert.equal(r.status, 200);
  const raw = JSON.stringify(r.body);
  assert.ok(raw.includes(v.id), 'bác sĩ có trong danh sách');
  assert.ok(!raw.includes('SECRET-LICENSE-99') && !raw.includes('leak.test') && !raw.includes('0999888777'));
});

// ---------- (c) GET /provider/vet-links/:vetId/schedule ----------
test('V0 (c) custom=false: lịch hiệu lực = lịch cơ sở (mặc định đủ khung giờ); trả vetName; không có lý do vắng', async (t) => {
  const { app, prov, user, link, tok } = await setup();
  t.after(() => app.close());
  prov('f-a', 'Cơ sở A');
  const owner = user('provider', { providerId: 'f-a' });
  const v = user('vet', { fullName: 'BS Xem Giờ' });
  link(v, 'f-a', 'active');
  const r = await app.call('GET', `/provider/vet-links/${v.id}/schedule`, { token: tok(owner) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.data.vetId, v.id);
  assert.equal(r.data.vetName, 'BS Xem Giờ');
  assert.equal(r.data.custom, false);
  assert.equal(r.data.weekly.length, 7);
  assert.deepEqual(r.data.weekly.map((d) => d.weekday), [1, 2, 3, 4, 5, 6, 7]);
  for (const d of r.data.weekly) assert.deepEqual(d.slots, SLOTS);
  assert.deepEqual(r.data.absences, []);
});

test('V0 (c) custom=false và cơ sở có lịch riêng: theo lịch cơ sở (không phải mặc định)', async (t) => {
  const { app, state, prov, user, link, tok } = await setup();
  t.after(() => app.close());
  prov('f-a', 'Cơ sở A', { scheduleCustom: true });
  state.providerSchedules.push({ providerId: 'f-a', weekday: 2, slotTime: '08:30' }, { providerId: 'f-a', weekday: 2, slotTime: '14:00' });
  const owner = user('provider', { providerId: 'f-a' });
  const v = user('vet');
  link(v, 'f-a', 'active');
  const r = await app.call('GET', `/provider/vet-links/${v.id}/schedule`, { token: tok(owner) });
  assert.equal(r.data.custom, false);
  assert.deepEqual(r.data.weekly.find((d) => d.weekday === 2).slots, ['08:30', '14:00']);
  assert.deepEqual(r.data.weekly.find((d) => d.weekday === 1).slots, [], 'ngày cơ sở đóng cửa → không có khung giờ');
});

test('V0 (c) custom=true: lịch riêng của bác sĩ tại cơ sở này, giao với giờ mở cửa của cơ sở', async (t) => {
  const { app, state, prov, user, link, tok } = await setup();
  t.after(() => app.close());
  prov('f-a', 'Cơ sở A', { scheduleCustom: true });
  state.providerSchedules.push(
    { providerId: 'f-a', weekday: 1, slotTime: '07:00' }, { providerId: 'f-a', weekday: 1, slotTime: '08:30' }
  );
  const owner = user('provider', { providerId: 'f-a' });
  const v = user('vet');
  link(v, 'f-a', 'active');
  state.vetFacilities.find((x) => x.vetId === v.id).scheduleCustom = true;
  state.vetSchedules.push(
    { vetId: v.id, providerId: 'f-a', weekday: 1, slotTime: '08:30' },
    { vetId: v.id, providerId: 'f-a', weekday: 1, slotTime: '18:00' }, // ngoài giờ mở cửa cơ sở → không hiệu lực
    { vetId: v.id, providerId: 'f-a', weekday: 3, slotTime: '08:30' }  // cơ sở đóng thứ Tư → không hiệu lực
  );
  const r = await app.call('GET', `/provider/vet-links/${v.id}/schedule`, { token: tok(owner) });
  assert.equal(r.data.custom, true);
  assert.deepEqual(r.data.weekly.find((d) => d.weekday === 1).slots, ['08:30']);
  assert.deepEqual(r.data.weekly.find((d) => d.weekday === 3).slots, []);
});

test('V0 (c) không lộ lịch của cơ sở khác: bác sĩ có lịch riêng khác nhau ở hai cơ sở', async (t) => {
  const { app, state, prov, user, link, tok } = await setup();
  t.after(() => app.close());
  prov('f-a', 'Cơ sở A'); prov('f-b', 'Cơ sở B');
  const ownerA = user('provider', { providerId: 'f-a' });
  const ownerB = user('provider', { providerId: 'f-b' });
  const v = user('vet');
  link(v, 'f-a', 'active', 1);
  link(v, 'f-b', 'active', 2);
  state.vetFacilities.find((x) => x.vetId === v.id && x.providerId === 'f-a').scheduleCustom = true;
  state.vetFacilities.find((x) => x.vetId === v.id && x.providerId === 'f-b').scheduleCustom = true;
  state.vetSchedules.push(
    { vetId: v.id, providerId: 'f-a', weekday: 1, slotTime: '07:00' },
    { vetId: v.id, providerId: 'f-b', weekday: 1, slotTime: '17:00' }
  );
  const ra = await app.call('GET', `/provider/vet-links/${v.id}/schedule`, { token: tok(ownerA) });
  const rb = await app.call('GET', `/provider/vet-links/${v.id}/schedule`, { token: tok(ownerB) });
  assert.deepEqual(ra.data.weekly.find((d) => d.weekday === 1).slots, ['07:00']);
  assert.deepEqual(rb.data.weekly.find((d) => d.weekday === 1).slots, ['17:00']);
  assert.ok(!JSON.stringify(ra.body).includes('17:00'));
  assert.ok(!JSON.stringify(rb.body).includes('07:00'));
});

test('V0 (c) lịch vắng: chỉ khoảng ngày + chế độ, từ hôm nay; không lý do, không khung giờ', async (t) => {
  const { app, state, today, prov, user, link, tok } = await setup();
  t.after(() => app.close());
  prov('f-a', 'Cơ sở A');
  const owner = user('provider', { providerId: 'f-a' });
  const v = user('vet');
  link(v, 'f-a', 'active');
  const SECRET = 'Đi khám bệnh riêng tư';
  state.vetAbsences.push(
    { id: uid(901), vetId: v.id, from: addDays(today, -10), to: addDays(today, -3), mode: 'closed', slots: [], reason: 'Quá khứ' },
    { id: uid(902), vetId: v.id, from: addDays(today, -1), to: addDays(today, 1), mode: 'closed', slots: [], reason: SECRET },
    { id: uid(903), vetId: v.id, from: addDays(today, 5), to: addDays(today, 5), mode: 'custom', slots: ['08:30'], reason: SECRET }
  );
  const r = await app.call('GET', `/provider/vet-links/${v.id}/schedule`, { token: tok(owner) });
  assert.deepEqual(r.data.absences, [
    { fromDate: addDays(today, -1), toDate: addDays(today, 1), mode: 'closed' },
    { fromDate: addDays(today, 5), toDate: addDays(today, 5), mode: 'custom' }
  ]);
  const raw = JSON.stringify(r.body);
  assert.ok(!raw.includes(SECRET) && !raw.includes('Quá khứ'), 'không lộ lý do vắng');
  assert.ok(!('reason' in r.data.absences[0]) && !('slots' in r.data.absences[1]));
});

test('V0 (c) 404 cho: cơ sở khác, liên kết pending/rejected/removed, chưa từng liên kết, vetId không phải bác sĩ của cơ sở', async (t) => {
  const { app, prov, user, link, tok } = await setup();
  t.after(() => app.close());
  prov('f-a', 'Cơ sở A'); prov('f-b', 'Cơ sở B');
  const ownerA = user('provider', { providerId: 'f-a' });
  const ownerB = user('provider', { providerId: 'f-b' });
  const vActive = user('vet'); const vPending = user('vet'); const vRejected = user('vet'); const vRemoved = user('vet'); const vNone = user('vet');
  link(vActive, 'f-a', 'active');
  link(vPending, 'f-a', 'pending');
  link(vRejected, 'f-a', 'rejected');
  link(vRemoved, 'f-a', 'removed');
  const get = (vetId, owner) => app.call('GET', `/provider/vet-links/${vetId}/schedule`, { token: tok(owner) });
  assert.equal((await get(vActive.id, ownerA)).status, 200);
  assert.equal((await get(vActive.id, ownerB)).status, 404, 'cơ sở khác luôn là 404');
  for (const v of [vPending, vRejected, vRemoved, vNone]) {
    const r = await get(v.id, ownerA);
    assert.equal(r.status, 404, v.id);
  }
  assert.equal((await get(uid(5000), ownerA)).status, 404, 'uuid không tồn tại');
  assert.equal((await get('khong-phai-uuid', ownerA)).status, 404);
});

test('V0 (c) phân quyền: vet/customer/admin/khách không gọi được; không ghi AuditLog khi đọc', async (t) => {
  const { app, state, prov, user, link, tok } = await setup();
  t.after(() => app.close());
  prov('f-a', 'Cơ sở A');
  const owner = user('provider', { providerId: 'f-a' });
  const vet = user('vet');
  const admin = user('admin');
  link(vet, 'f-a', 'active');
  const path = `/provider/vet-links/${vet.id}/schedule`;
  assert.equal((await app.call('GET', path)).status, 401);
  assert.equal((await app.call('GET', path, { token: tok(vet) })).status, 403);
  assert.equal((await app.call('GET', path, { token: tok(admin) })).status, 403);
  const cust = await app.registerCustomer();
  assert.equal((await app.call('GET', path, { token: cust.token })).status, 403);
  const before = state.auditLogs.length;
  assert.equal((await app.call('GET', path, { token: tok(owner) })).status, 200);
  assert.equal(state.auditLogs.length, before, 'endpoint đọc không ghi audit');
});
