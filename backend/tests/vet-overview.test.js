'use strict';

/** S33 Việc 1+2 — GET /vet/overview và GET /vet/bookings?record=none|done (DB giả; SQL thật do smoke-vet-overview.js kiểm). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestApp } = require('./helpers/harness');
const { nowInTz, addDays } = require('../src/utils/time');

async function makeProviderAndVet(app, admin, n, orgName) {
  const email = `vov-p${n}@clinic.vn`;
  const reg = await app.call('POST', '/auth/register', {
    body: {
      role: 'provider', fullName: `Chủ ${n}`, email, phone: `09140000${n}0`, password: 'Password123!',
      orgName, orgType: 'clinic', orgArea: 'Quận 1, TP.HCM', licenseNo: `GP-V${n}`, taxCode: `03123457${n}0`
    }
  });
  assert.equal(reg.status, 201);
  assert.equal((await app.call('POST', `/admin/users/${reg.data.user.id}/approve`, { token: admin.token })).status, 200);
  const pLogin = await app.call('POST', '/auth/login', { body: { identifier: email, password: 'Password123!' } });
  const providerId = pLogin.data.user.providerId;

  const createVet = async (vIdx) => {
    const vEmail = `vet${n}-${vIdx}@clinic.vn`;
    const res = await app.call('POST', '/provider/vets', {
      token: pLogin.data.token,
      body: { fullName: `BS. ${n}-${vIdx}`, email: vEmail, phone: `0914100${n}${vIdx}0` }
    });
    assert.equal(res.status, 201);
    const vLogin1 = await app.call('POST', '/auth/login', {
      body: { identifier: vEmail, password: res.data.tempPassword }
    });
    await app.call('POST', '/auth/change-password', {
      token: vLogin1.data.token,
      body: { currentPassword: res.data.tempPassword, newPassword: 'VetPassword123!' }
    });
    const vLogin2 = await app.call('POST', '/auth/login', {
      body: { identifier: vEmail, password: 'VetPassword123!' }
    });
    return { token: vLogin2.data.token, user: vLogin2.data.user, providerId, tempToken: vLogin1.data.token };
  };

  return { providerId, pToken: pLogin.data.token, createVet };
}

test('S33 Việc 1+2: GET /vet/overview & record filter', async (t) => {
  const app = await startTestApp();
  t.after(app.close);
  const admin = await app.loginStaff('admin');
  const provA = await makeProviderAndVet(app, admin, 1, 'Phòng Khám A');
  const provB = await makeProviderAndVet(app, admin, 2, 'Phòng Khám B');
  const vetA1 = await provA.createVet(1);
  const vetA2 = await provA.createVet(2);
  const vetB1 = await provB.createVet(1);

  // 401/403
  assert.equal((await app.call('GET', '/vet/overview')).status, 401);
  const cust = await app.registerCustomer();
  assert.equal((await app.call('GET', '/vet/overview', { token: cust.token })).status, 403);
  assert.equal((await app.call('GET', '/vet/overview', { token: provA.pToken })).status, 403);
  assert.equal((await app.call('GET', '/vet/overview', { token: admin.token })).status, 403);

  const st = app.testHelpers.state;
  const today = nowInTz(app.clock.current, app.config.timezone).date;

  const petId = '11111111-1111-4111-8111-111111111111';
  st.pets.push({ id: petId, ownerId: cust.user.id, name: 'Mimi', species: 'cat' });

  const addBk = (id, vetId, providerId, date, time, status) => st.bookings.push({
    id, code: `BK-${id.slice(0, 6)}`, vetId, providerId, ownerId: cust.user.id,
    petId, petName: 'Mimi', serviceName: 'Khám tổng quát', date, time, status, notes: 'Ghi chú bí mật'
  });

  // Vet A1:
  // Today: 1 pending, 1 confirmed (chưa có bệnh án -> needsRecord), 1 completed (chưa có bệnh án -> needsRecord), 1 cancelled, 1 no_show
  addBk('a1000001-0000-4000-8000-000000000001', vetA1.user.id, provA.providerId, today, '09:00', 'pending');
  addBk('a1000002-0000-4000-8000-000000000002', vetA1.user.id, provA.providerId, today, '10:00', 'confirmed');
  addBk('a1000003-0000-4000-8000-000000000003', vetA1.user.id, provA.providerId, today, '11:00', 'completed');
  addBk('a1000004-0000-4000-8000-000000000004', vetA1.user.id, provA.providerId, today, '12:00', 'cancelled');
  addBk('a1000005-0000-4000-8000-000000000005', vetA1.user.id, provA.providerId, today, '13:00', 'no_show');
  // Past confirmed có bệnh án -> không tính needsRecord
  addBk('a1000006-0000-4000-8000-000000000006', vetA1.user.id, provA.providerId, addDays(today, -2), '09:00', 'confirmed');
  st.records.push({
    id: 'r1000001-0000-4000-8000-000000000001', bookingId: 'a1000006-0000-4000-8000-000000000006',
    petId, vetId: vetA1.user.id, visitDate: addDays(today, -29)
  });
  // Record cũ -30 ngày -> tổng tăng nhưng last30Days không tăng
  st.records.push({
    id: 'r1000002-0000-4000-8000-000000000002', bookingId: 'other-bk',
    petId, vetId: vetA1.user.id, visitDate: addDays(today, -30)
  });
  // Upcoming +1, +2, +3, +6 (tính vào upcoming7Days) và +7 (không tính vào upcoming7Days, nhưng vẫn có thể vào upcoming list nếu < 5)
  addBk('a1000007-0000-4000-8000-000000000007', vetA1.user.id, provA.providerId, addDays(today, 1), '09:00', 'confirmed');
  addBk('a1000008-0000-4000-8000-000000000008', vetA1.user.id, provA.providerId, addDays(today, 2), '09:00', 'pending');
  addBk('a1000009-0000-4000-8000-000000000009', vetA1.user.id, provA.providerId, addDays(today, 6), '09:00', 'confirmed');
  addBk('a1000010-0000-4000-8000-000000000010', vetA1.user.id, provA.providerId, addDays(today, 7), '09:00', 'pending');

  // Vet A2 (cùng cơ sở) & Vet B1 (khác cơ sở) -> không được lẫn vào A1
  addBk('a2000001-0000-4000-8000-000000000001', vetA2.user.id, provA.providerId, today, '08:00', 'confirmed');
  addBk('b1000001-0000-4000-8000-000000000001', vetB1.user.id, provB.providerId, today, '08:00', 'confirmed');
  st.records.push({ id: 'r-other', bookingId: 'b1000001-0000-4000-8000-000000000001', petId, vetId: vetB1.user.id, visitDate: today });

  const auditBefore = st.auditLogs.length;
  const ov = await app.call('GET', '/vet/overview', { token: vetA1.token });
  assert.equal(ov.status, 200);
  assert.equal(ov.headers.get('cache-control'), 'no-store');
  assert.equal(st.auditLogs.length, auditBefore, 'GET /vet/overview không ghi AuditLog');

  const d = ov.data;
  assert.equal(d.today, today);
  assert.equal(d.vet.name, 'BS. 1-1');
  assert.equal(d.facility.name, 'Phòng Khám A');
  assert.equal(d.facility.isActive, true);
  assert.deepEqual(d.bookings.today, { pending: 1, confirmed: 1, completed: 1, cancelled: 1, no_show: 1, total: 5 });
  // upcoming7Days: 2 hôm nay (pending + confirmed) + (+1) + (+2) + (+6) = 5; (+7) không tính
  assert.equal(d.bookings.upcoming7Days, 5);
  // needsRecord: a1000002 (confirmed today) + a1000003 (completed today) = 2; a1000007 (+1) tương lai không tính
  assert.equal(d.bookings.needsRecord, 2);
  assert.deepEqual(d.records, { total: 2, last30Days: 1 });
  assert.equal(d.upcoming.length, 5);
  assert.equal(d.upcoming[0].id, 'a1000001-0000-4000-8000-000000000001');
  assert.equal(d.upcoming[0].customerName, undefined);
  assert.equal(d.upcoming[0].notes, undefined);

  // Sau khi ghi bệnh án cho a1000002 -> needsRecord giảm 1, records.total tăng 1
  const addMr = await app.call('POST', '/vet/bookings/a1000002-0000-4000-8000-000000000002/medical-record', {
    token: vetA1.token,
    body: { subjective: 'Ho nhẹ', objective: '38.5C', assessment: 'Viêm họng', plan: 'Nghỉ ngơi' }
  });
  assert.equal(addMr.status, 201);
  const ov2 = await app.call('GET', '/vet/overview', { token: vetA1.token });
  assert.equal(ov2.data.bookings.needsRecord, 1);
  assert.equal(ov2.data.records.total, 3);

  // record filter trên GET /vet/bookings
  const recNone = await app.call('GET', '/vet/bookings?record=none&limit=2', { token: vetA1.token });
  assert.equal(recNone.status, 200);
  assert.ok(recNone.data.items.every((x) => x.hasMedicalRecord === false));
  assert.equal(recNone.body.meta.total, 8);

  const recDone = await app.call('GET', '/vet/bookings?record=done', { token: vetA1.token });
  assert.equal(recDone.status, 200);
  assert.equal(recDone.data.items.length, 2);
  assert.ok(recDone.data.items.every((x) => x.hasMedicalRecord === true));

  const recBad = await app.call('GET', '/vet/bookings?record=invalid', { token: vetA1.token });
  assert.equal(recBad.status, 422);
  assert.ok(recBad.body.errors.record);
});

test('S33.1 G1: GET /vet/bookings?record=needed khớp đúng thẻ needsRecord', async (t) => {
  const app = await startTestApp();
  t.after(app.close);
  const admin = await app.loginStaff('admin');
  const prov = await makeProviderAndVet(app, admin, 1, 'Phòng Khám A');
  const vet = await prov.createVet(1);
  const cust = await app.registerCustomer();
  const st = app.testHelpers.state;
  const today = nowInTz(app.clock.current, app.config.timezone).date;
  const petId = '11111111-1111-4111-8111-111111111111';
  st.pets.push({ id: petId, ownerId: cust.user.id, name: 'Mimi', species: 'cat' });
  const ids = {};
  let seq = 0;
  const addBk = (key, date, status) => {
    seq += 1;
    const id = `c${String(seq).padStart(7, '0')}-0000-4000-8000-000000000000`;
    ids[key] = id;
    st.bookings.push({
      id, code: `BK-N${seq}`, vetId: vet.user.id, providerId: prov.providerId, ownerId: cust.user.id,
      petId, petName: 'Mimi', serviceName: 'Khám', date, time: `0${seq}:00`.slice(-5), status, notes: ''
    });
  };
  addBk('confToday', today, 'confirmed');
  addBk('doneToday', today, 'completed');
  addBk('confPast', addDays(today, -3), 'confirmed');
  addBk('pending', today, 'pending');
  addBk('cancelled', today, 'cancelled');
  addBk('noShow', today, 'no_show');
  addBk('future', addDays(today, 2), 'confirmed');
  // đã có bệnh án -> không "cần"
  addBk('recorded', today, 'confirmed');
  st.records.push({ id: 'r1', bookingId: ids.recorded, petId, vetId: vet.user.id, visitDate: today });

  const ov = await app.call('GET', '/vet/overview', { token: vet.token });
  assert.equal(ov.data.bookings.needsRecord, 3);

  const needed = await app.call('GET', '/vet/bookings?record=needed', { token: vet.token });
  assert.equal(needed.status, 200);
  assert.equal(needed.body.meta.total, ov.data.bookings.needsRecord, 'danh sách khớp số trên thẻ');
  assert.deepEqual(needed.data.items.map((x) => x.id).sort(), [ids.confToday, ids.doneToday, ids.confPast].sort());
  for (const it of needed.data.items) {
    assert.ok(it.status === 'confirmed' || it.status === 'completed');
    assert.equal(it.hasMedicalRecord, false);
    assert.ok(it.date <= today);
  }
  const present = new Set(needed.data.items.map((x) => x.id));
  for (const k of ['pending', 'cancelled', 'noShow', 'future', 'recorded']) assert.ok(!present.has(ids[k]), `${k} không thuộc needed`);

  // lỗi cũ: record=none trả nhiều hơn hẳn
  const none = await app.call('GET', '/vet/bookings?record=none', { token: vet.token });
  assert.ok(none.body.meta.total > needed.body.meta.total);

  // phân trang vẫn cho total đúng
  const page = await app.call('GET', '/vet/bookings?record=needed&limit=1', { token: vet.token });
  assert.equal(page.data.items.length, 1);
  assert.equal(page.body.meta.total, 3);

  // giao với status / from / to
  const inter = await app.call('GET', '/vet/bookings?record=needed&status=completed', { token: vet.token });
  assert.equal(inter.status, 200, JSON.stringify(inter.body));
  assert.deepEqual(inter.data.items.map((x) => x.id), [ids.doneToday]);
  const range = await app.call('GET', `/vet/bookings?record=needed&from=${today}&to=${today}`, { token: vet.token });
  assert.equal(range.status, 200, JSON.stringify(range.body));
  assert.equal(range.body.meta.total, 2);
  const fut = await app.call('GET', `/vet/bookings?record=needed&date=${addDays(today, 2)}`, { token: vet.token });
  assert.equal(fut.body.meta.total, 0, 'lịch tương lai không bao giờ vào needed dù lọc đúng ngày đó');

  // ghi 1 bệnh án -> giảm 1
  const w = await app.call('POST', `/vet/bookings/${ids.confToday}/medical-record`, {
    token: vet.token, body: { subjective: 'a', objective: 'b', assessment: 'c', plan: 'd' }
  });
  assert.equal(w.status, 201);
  const after = await app.call('GET', '/vet/bookings?record=needed', { token: vet.token });
  assert.equal(after.body.meta.total, 2);
  assert.equal((await app.call('GET', '/vet/overview', { token: vet.token })).data.bookings.needsRecord, 2);

  // giá trị lạ -> 422; thông điệp liệt kê đủ 3 giá trị
  const bad = await app.call('GET', '/vet/bookings?record=lạ', { token: vet.token });
  assert.equal(bad.status, 422);
  assert.match(bad.body.errors.record, /needed/);
});
