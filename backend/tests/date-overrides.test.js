'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { startTestApp } = require('./helpers/harness');
const { TIME_SLOTS } = require('../src/utils/validators');
const { todayInTz, addDays, weekdayOf } = require('../src/utils/time');

async function setupEnv(clockFn) {
  const app = await startTestApp(clockFn ? { clock: clockFn } : {});
  const admin = await app.loginStaff('admin');

  const mkProvider = async (n) => {
    const email = `ov-p${n}@clinic.vn`;
    const reg = await app.call('POST', '/auth/register', {
      body: {
        role: 'provider', fullName: `Chủ ${n}`, email, phone: `09160000${n}0`, password: 'Password123!',
        orgName: `Cơ sở OV ${n}`, orgType: 'clinic', orgArea: 'Quận 1, TP.HCM', licenseNo: `GP-OV${n}`, taxCode: `031334567${n}`
      }
    });
    assert.equal(reg.status, 201);
    assert.equal((await app.call('POST', `/admin/users/${reg.data.user.id}/approve`, { token: admin.token })).status, 200);
    const login = await app.call('POST', '/auth/login', { body: { identifier: email, password: 'Password123!' } });
    const token = login.data.token;
    const providerId = login.data.user.providerId;
    const svc = await app.call('POST', '/provider/services', {
      token,
      body: { name: `Khám OV ${n}`, category: 'medical', priceVnd: 150000, unit: 'lượt khám', slotCapacity: 2 }
    });
    assert.equal(svc.status, 201);
    return { token, userId: login.data.user.id, providerId, serviceId: svc.data.id };
  };

  const pA = await mkProvider(1);
  const pB = await mkProvider(2);
  const cust = await app.registerCustomer({ email: 'ov-cust@test.vn', phone: '0916999000' });
  const pet = await app.createPet(cust.token, { name: 'Bông', species: 'dog' });

  return { app, admin, pA, pB, cust, pet };
}

test('S37 date overrides & vet too_early', async (t) => {
  let now = new Date('2026-07-01T02:00:00.000Z'); // 09:00 VN
  const { app, admin, pA, pB, cust, pet } = await setupEnv(() => now);
  t.after(() => app.close());

  const tz = 'Asia/Ho_Chi_Minh';
  const today = todayInTz(now, tz); // 2026-07-01
  const d1 = addDays(today, 2); // 2026-07-03
  const d2 = addDays(today, 3); // 2026-07-04
  const d3 = addDays(today, 4); // 2026-07-05

  await t.test('(a) legacy row without mode defaults to closed', async () => {
    app.testHelpers.state.providerDaysOff.push({ id: 9001, providerId: pA.providerId, date: d1, reason: 'Cũ' });
    const sched = await app.call('GET', '/provider/schedule', { token: pA.token });
    assert.equal(sched.status, 200);
    assert.equal(sched.data.limits.rangeMaxDays, 60);
    const found = sched.data.daysOff.find((x) => x.date === d1);
    assert.equal(found.mode, 'closed');
    assert.deepEqual(found.slots, []);
    const sl = await app.call('GET', `/services/${pA.serviceId}/slots?date=${d1}`);
    assert.equal(sl.status, 200);
    assert.ok(sl.data.every((s) => s.available === false && s.reason === 'day_off' && s.note === 'Cũ'));
    await app.call('DELETE', `/provider/days-off/9001`, { token: pA.token });
  });

  await t.test('(b) custom override opens slot on closed weekday -> slots available + POST /bookings 201', async () => {
    // Đóng toàn bộ tuần
    await app.call('PUT', '/provider/schedule', {
      token: pA.token,
      body: { custom: true, weekly: [{ weekday: weekdayOf(d1), slots: [] }] }
    });
    const ov = await app.call('POST', '/provider/days-off', {
      token: pA.token,
      body: { date: d1, mode: 'custom', slots: ['14:00'], reason: 'Mở tăng cường' }
    });
    assert.equal(ov.status, 201);
    assert.equal(ov.data.created.length, 1);
    assert.equal(ov.data.dayOff.mode, 'custom');
    assert.deepEqual(ov.data.dayOff.slots, ['14:00']);

    const sl = await app.call('GET', `/services/${pA.serviceId}/slots?date=${d1}`);
    assert.equal(sl.status, 200);
    const s14 = sl.data.find((x) => x.time === '14:00');
    assert.equal(s14.available, true);
    assert.equal(s14.reason, null);
    assert.equal(s14.note, 'Mở tăng cường');

    const bk = await app.call('POST', '/bookings', {
      token: cust.token,
      body: { petId: pet.id, serviceId: pA.serviceId, date: d1, time: '14:00' }
    });
    assert.equal(bk.status, 201);
    await app.call('DELETE', `/provider/days-off/${ov.data.dayOff.id}`, { token: pA.token });
  });

  await t.test('(c) custom override excludes slot even when weekly open -> reason closed + 409 slot_closed', async () => {
    await app.call('PUT', '/provider/schedule', {
      token: pA.token,
      body: { custom: false }
    });
    const ov = await app.call('POST', '/provider/days-off', {
      token: pA.token,
      body: { date: d2, mode: 'custom', slots: ['08:30'], reason: 'Chỉ mở sáng' }
    });
    assert.equal(ov.status, 201);
    const sl = await app.call('GET', `/services/${pA.serviceId}/slots?date=${d2}`);
    const s09 = sl.data.find((x) => x.time === '09:30');
    assert.equal(s09.available, false);
    assert.equal(s09.reason, 'closed');
    assert.equal(s09.note, 'Chỉ mở sáng');

    const bk = await app.call('POST', '/bookings', {
      token: cust.token,
      body: { petId: pet.id, serviceId: pA.serviceId, date: d2, time: '09:30' }
    });
    assert.equal(bk.status, 409);
    assert.equal(bk.body.code, 'slot_closed');
    await app.call('DELETE', `/provider/days-off/${ov.data.dayOff.id}`, { token: pA.token });
  });

  await t.test('(d) override does not mutate weekly schedule', async () => {
    const before = await app.call('GET', '/provider/schedule', { token: pA.token });
    const ov = await app.call('POST', '/provider/days-off', {
      token: pA.token,
      body: { date: d3, mode: 'custom', slots: [TIME_SLOTS[5]] }
    });
    assert.equal(ov.status, 201);
    await app.call('PUT', `/provider/days-off/${ov.data.dayOff.id}`, {
      token: pA.token,
      body: { mode: 'closed', reason: 'Đóng' }
    });
    await app.call('DELETE', `/provider/days-off/${ov.data.dayOff.id}`, { token: pA.token });
    const after = await app.call('GET', '/provider/schedule', { token: pA.token });
    assert.deepEqual(after.data.weekly, before.data.weekly);
    assert.equal(after.data.custom, before.data.custom);
  });

  await t.test('(e) date range: N rows, from=to, 60 days OK, 61 -> 422, from>to -> 422, >365 -> 422, past -> 422', async () => {
    const rSame = await app.call('POST', '/provider/days-off', {
      token: pB.token,
      body: { from: d1, to: d1, mode: 'closed' }
    });
    assert.equal(rSame.status, 201);
    assert.equal(rSame.data.created.length, 1);
    await app.call('DELETE', `/provider/days-off/${rSame.data.dayOff.id}`, { token: pB.token });

    const r60 = await app.call('POST', '/provider/days-off', {
      token: pB.token,
      body: { from: addDays(today, 10), to: addDays(today, 69), mode: 'closed' }
    });
    assert.equal(r60.status, 201);
    assert.equal(r60.data.created.length, 60);
    for (const item of r60.data.created) {
      await app.call('DELETE', `/provider/days-off/${item.id}`, { token: pB.token });
    }

    assert.equal((await app.call('POST', '/provider/days-off', {
      token: pB.token, body: { from: addDays(today, 10), to: addDays(today, 70), mode: 'closed' }
    })).status, 422);
    assert.equal((await app.call('POST', '/provider/days-off', {
      token: pB.token, body: { from: d2, to: d1, mode: 'closed' }
    })).status, 422);
    assert.equal((await app.call('POST', '/provider/days-off', {
      token: pB.token, body: { from: addDays(today, 360), to: addDays(today, 366), mode: 'closed' }
    })).status, 422);
    assert.equal((await app.call('POST', '/provider/days-off', {
      token: pB.token, body: { from: addDays(today, -1), to: d1, mode: 'closed' }
    })).status, 422);
  });

  await t.test('(f) all-or-nothing: existing date in range -> 409 day_off_exists, 0 rows created', async () => {
    const single = await app.call('POST', '/provider/days-off', {
      token: pB.token, body: { date: d2, mode: 'closed' }
    });
    assert.equal(single.status, 201);
    const countBefore = app.testHelpers.state.providerDaysOff.filter((x) => x.providerId === pB.providerId).length;
    const rangeRes = await app.call('POST', '/provider/days-off', {
      token: pB.token, body: { from: d1, to: d3, mode: 'custom', slots: ['08:30'] }
    });
    assert.equal(rangeRes.status, 409);
    assert.equal(rangeRes.body.code, 'day_off_exists');
    assert.deepEqual(rangeRes.body.errors.date, [d2]);
    const countAfter = app.testHelpers.state.providerDaysOff.filter((x) => x.providerId === pB.providerId).length;
    assert.equal(countAfter, countBefore);
    await app.call('DELETE', `/provider/days-off/${single.data.dayOff.id}`, { token: pB.token });
  });

  await t.test('(g) limit_reached counts incoming range size', async () => {
    for (let i = 0; i < 198; i += 1) {
      app.testHelpers.state.providerDaysOff.push({ id: 50000 + i, providerId: pB.providerId, date: addDays(today, 100 + i), mode: 'closed', slots: [] });
    }
    const res = await app.call('POST', '/provider/days-off', {
      token: pB.token, body: { from: d1, to: d3, mode: 'closed' } // +3 > 200
    });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'limit_reached');
    app.testHelpers.state.providerDaysOff = app.testHelpers.state.providerDaysOff.filter((x) => x.providerId !== pB.providerId);
  });

  await t.test('(h) PUT /provider/days-off/:id: closed<->custom, past -> 409 day_off_past, other/unknown -> 404', async () => {
    const ov = await app.call('POST', '/provider/days-off', {
      token: pA.token, body: { date: d2, mode: 'closed', reason: 'Ban đầu' }
    });
    assert.equal(ov.status, 201);
    const upd1 = await app.call('PUT', `/provider/days-off/${ov.data.dayOff.id}`, {
      token: pA.token, body: { mode: 'custom', slots: [TIME_SLOTS[6], TIME_SLOTS[0]], reason: 'Mở lại 2 ca' }
    });
    assert.equal(upd1.status, 200);
    assert.equal(upd1.data.dayOff.mode, 'custom');
    assert.deepEqual(upd1.data.dayOff.slots, [TIME_SLOTS[0], TIME_SLOTS[6]]);
    assert.equal(upd1.data.dayOff.reason, 'Mở lại 2 ca');

    const upd2 = await app.call('PUT', `/provider/days-off/${ov.data.dayOff.id}`, {
      token: pA.token, body: { mode: 'closed' }
    });
    assert.equal(upd2.status, 200);
    assert.equal(upd2.data.dayOff.mode, 'closed');
    assert.deepEqual(upd2.data.dayOff.slots, []);

    assert.equal((await app.call('PUT', `/provider/days-off/${ov.data.dayOff.id}`, {
      token: pB.token, body: { mode: 'closed' }
    })).status, 404);
    assert.equal((await app.call('PUT', '/provider/days-off/999999', {
      token: pA.token, body: { mode: 'closed' }
    })).status, 404);

    app.testHelpers.state.providerDaysOff.push({ id: 9002, providerId: pA.providerId, date: addDays(today, -1), mode: 'closed', slots: [] });
    const pastRes = await app.call('PUT', '/provider/days-off/9002', {
      token: pA.token, body: { mode: 'closed' }
    });
    assert.equal(pastRes.status, 409);
    assert.equal(pastRes.body.code, 'day_off_past');
    await app.call('DELETE', `/provider/days-off/${ov.data.dayOff.id}`, { token: pA.token });
  });

  await t.test('(i) affectedBookings & affectedByDate accurate, bookings untouched', async () => {
    const dTest = addDays(today, 15);
    const b08 = (await app.call('POST', '/bookings', { token: cust.token, body: { petId: pet.id, serviceId: pA.serviceId, date: dTest, time: '08:30' } })).data;
    const b14 = (await app.call('POST', '/bookings', { token: cust.token, body: { petId: pet.id, serviceId: pA.serviceId, date: dTest, time: '14:00' } })).data;
    const bCan = (await app.call('POST', '/bookings', { token: cust.token, body: { petId: pet.id, serviceId: pA.serviceId, date: dTest, time: TIME_SLOTS[5] } })).data;
    await app.call('PATCH', `/bookings/${bCan.id}/cancel`, { token: cust.token, body: {} });

    const ov = await app.call('POST', '/provider/days-off', {
      token: pA.token, body: { date: dTest, mode: 'custom', slots: ['08:30'] }
    });
    assert.equal(ov.status, 201);
    assert.equal(ov.data.affectedBookings, 1); // chỉ b14 (b08 vẫn mở, bCan đã hủy)
    assert.deepEqual(ov.data.affectedByDate, [{ date: dTest, count: 1 }]);

    const upd = await app.call('PUT', `/provider/days-off/${ov.data.dayOff.id}`, {
      token: pA.token, body: { mode: 'closed' }
    });
    assert.equal(upd.status, 200);
    assert.equal(upd.data.affectedBookings, 2); // b08 + b14
    assert.equal(app.testHelpers.state.bookings.find((x) => x.id === b08.id).status, 'pending');
    assert.equal(app.testHelpers.state.bookings.find((x) => x.id === b14.id).status, 'pending');
    await app.call('DELETE', `/provider/days-off/${ov.data.dayOff.id}`, { token: pA.token });
  });

  await t.test('(j) slots() note is reason or null', async () => {
    const dNote = addDays(today, 20);
    const sl0 = await app.call('GET', `/services/${pA.serviceId}/slots?date=${dNote}`);
    assert.ok(sl0.data.every((s) => s.note === null));
    const ov = await app.call('POST', '/provider/days-off', {
      token: pA.token, body: { date: dNote, mode: 'closed', reason: 'Bảo trì' }
    });
    const sl1 = await app.call('GET', `/services/${pA.serviceId}/slots?date=${dNote}`);
    assert.ok(sl1.data.every((s) => s.note === 'Bảo trì' && s.reason === 'day_off'));
    await app.call('DELETE', `/provider/days-off/${ov.data.dayOff.id}`, { token: pA.token });
  });

  await t.test('(k) validation edge cases', async () => {
    const bad = [
      { date: d1, mode: 'weird' },
      { date: d1, mode: 'custom' },
      { date: d1, mode: 'custom', slots: [] },
      { date: d1, mode: 'custom', slots: ['99:99'] },
      { date: d1, mode: 'custom', slots: ['08:30', '08:30'] },
      { date: d1, from: d1, to: d2, mode: 'closed' },
      { mode: 'closed' },
      { date: d1, mode: 'closed', reason: 'x'.repeat(201) }
    ];
    for (const body of bad) {
      const r = await app.call('POST', '/provider/days-off', { token: pA.token, body });
      assert.equal(r.status, 422, `Expected 422 for ${JSON.stringify(body)}, got ${r.status}`);
    }
  });

  await t.test('(l) RBAC & facility_inactive', async () => {
    assert.equal((await app.call('POST', '/provider/days-off', { body: { date: d1 } })).status, 401);
    assert.equal((await app.call('POST', '/provider/days-off', { token: cust.token, body: { date: d1 } })).status, 403);
    assert.equal((await app.call('POST', '/provider/days-off', { token: admin.token, body: { date: d1 } })).status, 403);

    const vetId = crypto.randomUUID();
    await app.testHelpers.addStaff('vet', {
      id: vetId, email: 'ov-vet-lock@clinic.vn', phone: '0916888001', fullName: 'Vet Lock',
      status: 'active', providerId: pA.providerId, mustChangePassword: true, passwordHash: bcrypt.hashSync('Password123!', 4)
    });
    const vetLogin = await app.call('POST', '/auth/login', { body: { identifier: 'ov-vet-lock@clinic.vn', password: 'Password123!' } });
    assert.equal((await app.call('POST', '/provider/days-off', { token: vetLogin.data.token, body: { date: d1 } })).status, 403);

    const prov = app.testHelpers.state.providers.find((x) => x.id === pA.providerId);
    prov.isActive = false;
    assert.equal((await app.call('GET', '/provider/schedule', { token: pA.token })).status, 200);
    const postInact = await app.call('POST', '/provider/days-off', { token: pA.token, body: { date: d1 } });
    assert.equal(postInact.status, 403);
    assert.equal(postInact.body.code, 'facility_inactive');
    prov.isActive = true;
  });

  await t.test('(m) tenant isolation between pA and pB', async () => {
    const ovA = await app.call('POST', '/provider/days-off', { token: pA.token, body: { date: d3, mode: 'closed' } });
    assert.equal(ovA.status, 201);
    const slB = await app.call('GET', `/services/${pB.serviceId}/slots?date=${d3}`);
    assert.ok(slB.data.every((s) => s.available === true));
    assert.equal((await app.call('PUT', `/provider/days-off/${ovA.data.dayOff.id}`, { token: pB.token, body: { mode: 'closed' } })).status, 404);
    assert.equal((await app.call('DELETE', `/provider/days-off/${ovA.data.dayOff.id}`, { token: pB.token })).status, 404);
    await app.call('DELETE', `/provider/days-off/${ovA.data.dayOff.id}`, { token: pA.token });
  });

  await t.test('(n) timezone boundary for today in APP_TIMEZONE', async () => {
    // 2026-07-01T17:30:00Z = 2026-07-02 00:30 Asia/Ho_Chi_Minh -> 2026-07-01 is past
    now = new Date('2026-07-01T17:30:00.000Z');
    const pastRes = await app.call('POST', '/provider/days-off', { token: pA.token, body: { date: '2026-07-01', mode: 'closed' } });
    assert.equal(pastRes.status, 422);
    const okRes = await app.call('POST', '/provider/days-off', { token: pA.token, body: { date: '2026-07-02', mode: 'closed' } });
    assert.equal(okRes.status, 201);
    await app.call('DELETE', `/provider/days-off/${okRes.data.dayOff.id}`, { token: pA.token });
  });

  await t.test('(o) audit log: one row per range, string Detail without reason, rollback on audit failure', async () => {
    const beforeLen = app.testHelpers.state.auditLogs.length;
    const ov = await app.call('POST', '/provider/days-off', {
      token: pA.token, body: { from: addDays(today, 30), to: addDays(today, 31), mode: 'custom', slots: ['08:30'], reason: 'Bí mật nội bộ' }
    });
    assert.equal(ov.status, 201);
    assert.equal(app.testHelpers.state.auditLogs.length, beforeLen + 1);
    const log = app.testHelpers.state.auditLogs[app.testHelpers.state.auditLogs.length - 1];
    assert.equal(log.action, 'day_off_added');
    assert.equal(typeof log.detail, 'string');
    assert.ok(!log.detail.includes('Bí mật'));

    await app.call('PUT', `/provider/days-off/${ov.data.dayOff.id}`, { token: pA.token, body: { mode: 'closed' } });
    assert.equal(app.testHelpers.state.auditLogs[app.testHelpers.state.auditLogs.length - 1].action, 'day_off_updated');

    await app.call('DELETE', `/provider/days-off/${ov.data.dayOff.id}`, { token: pA.token });
    assert.equal(app.testHelpers.state.auditLogs[app.testHelpers.state.auditLogs.length - 1].action, 'day_off_removed');

    const origLog = app.models.audit.log;
    app.models.audit.log = async () => { throw new Error('audit_boom'); };
    const failRes = await app.call('POST', '/provider/days-off', {
      token: pA.token, body: { date: addDays(today, 35), mode: 'closed' }
    });
    assert.equal(failRes.status, 500);
    app.models.audit.log = origLog;
  });

  await t.test('(p) vet too_early blocks medical-record and vaccination before appointment time', async () => {
    const vetId = crypto.randomUUID();
    await app.testHelpers.addStaff('vet', {
      id: vetId, email: 'ov-vet@clinic.vn', phone: '0916888002', fullName: 'BS OV',
      status: 'active', providerId: pA.providerId, mustChangePassword: false, passwordHash: bcrypt.hashSync('Password123!', 4)
    });
    const vetUser = app.testHelpers.state.users.find((u) => u.id === vetId);
    if (vetUser) { vetUser.providerId = pA.providerId; vetUser.status = 'active'; }
    const vetLogin = await app.call('POST', '/auth/login', { body: { identifier: 'ov-vet@clinic.vn', password: 'Password123!' } });

    const futDate = addDays(today, 40);
    const bk = (await app.call('POST', '/bookings', {
      token: cust.token, body: { petId: pet.id, serviceId: pA.serviceId, date: futDate, time: '10:30' }
    })).data;
    await app.call('PATCH', `/bookings/${bk.id}/confirm`, { token: pA.token });
    await app.call('PATCH', `/bookings/${bk.id}/vet`, { token: pA.token, body: { vetId } });

    // GET detail still 200
    assert.equal((await app.call('GET', `/vet/bookings/${bk.id}`, { token: vetLogin.data.token })).status, 200);

    // Before appointment -> 409 too_early
    const mrEarly = await app.call('POST', `/vet/bookings/${bk.id}/medical-record`, {
      token: vetLogin.data.token,
      body: { subjective: 'S', objective: 'O', assessment: 'A', plan: 'P' }
    });
    assert.equal(mrEarly.status, 409);
    assert.equal(mrEarly.body.code, 'too_early');

    const vacEarly = await app.call('POST', `/vet/bookings/${bk.id}/vaccinations`, {
      token: vetLogin.data.token,
      body: { vaccineName: 'Rabies', administeredOn: today }
    });
    assert.equal(vacEarly.status, 409);
    assert.equal(vacEarly.body.code, 'too_early');

    // Advance clock past appointment time (10:30 VN = 03:30Z) -> 201
    now = new Date(`${futDate}T04:00:00.000Z`);
    const mrOk = await app.call('POST', `/vet/bookings/${bk.id}/medical-record`, {
      token: vetLogin.data.token,
      body: { subjective: 'S', objective: 'O', assessment: 'A', plan: 'P' }
    });
    assert.equal(mrOk.status, 201);
  });
});
