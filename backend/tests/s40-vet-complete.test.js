'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { startTestApp } = require('./helpers/harness');
const { isAwaitingClose } = require('../src/utils/booking-state');

describe('S40: isAwaitingClose & vet complete', () => {
  it('isAwaitingClose truth table', () => {
    const clock = () => new Date('2026-12-03T03:00:00.000Z'); // 10:00 +07:00
    const tz = 'Asia/Ho_Chi_Minh';
    assert.equal(isAwaitingClose({ status: 'confirmed', date: '2026-12-03', time: '08:30' }, clock, tz), true);
    assert.equal(isAwaitingClose({ status: 'confirmed', date: '2026-12-03', time: '10:00' }, clock, tz), true);
    assert.equal(isAwaitingClose({ status: 'confirmed', date: '2026-12-03', time: '10:01' }, clock, tz), false);
    assert.equal(isAwaitingClose({ status: 'confirmed', date: '2026-12-04', time: '07:00' }, clock, tz), false);
    assert.equal(isAwaitingClose({ status: 'pending', date: '2026-12-03', time: '07:00' }, clock, tz), false);
    assert.equal(isAwaitingClose({ status: 'completed', date: '2026-12-03', time: '07:00' }, clock, tz), false);
  });

  it('vet complete lifecycle, privacy, overview, filter, and concurrency', async (t) => {
    const app = await startTestApp({ now: '2026-12-03T05:00:00.000Z' }); // 12:00 +07:00
    t.after(app.close);
    const { call } = app;
    const { state } = app.testHelpers;

    const provId = 'clinic-s40';
    state.providers.push({ id: provId, name: 'Clinic S40', area: 'Q1', isSample: false, isActive: true });
    const svcId = crypto.randomUUID();
    state.services.push({
      id: svcId, providerId: provId, category: 'medical', name: 'Khám tổng quát', priceVnd: 100000, slotCapacity: 5, isActive: true
    });

    const pwHash = bcrypt.hashSync('matkhau123', 4);
    let seq = 1;
    async function makeUser({ role, providerId = null, fullName }) {
      const idx = seq++;
      const id = crypto.randomUUID();
      const email = `s40-${idx}@clinic.vn`;
      await app.testHelpers.addStaff(role, {
        id, email, phone: `09660000${String(idx).padStart(2, '0')}`, fullName, status: 'active', providerId, passwordHash: pwHash
      });
      const u = state.users.find((x) => x.id === id);
      if (u) { u.providerId = providerId; u.status = 'active'; }
      const r = await call('POST', '/auth/login', { body: { identifier: email, password: 'matkhau123' } });
      return { token: r.data.token, user: r.data.user };
    }

    const { token: custToken } = await app.registerCustomer({ email: 'cust@s40.vn', phone: '0909555000' });
    const pet = await app.createPet(custToken, { name: 'Miu', species: 'cat' });
    const prov = await makeUser({ role: 'provider', providerId: provId, fullName: 'Chủ cơ sở' });
    const vetA = await makeUser({ role: 'vet', providerId: provId, fullName: 'Vet A' });
    const vetB = await makeUser({ role: 'vet', providerId: provId, fullName: 'Vet B' });
    const admin = await makeUser({ role: 'admin', fullName: 'Admin' });

    async function newBooking(date, time) {
      const r = await call('POST', '/bookings', { token: custToken, body: { petId: pet.id, serviceId: svcId, date, time } });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return r.data.id;
    }
    const pastId = await newBooking('2026-12-05', '07:00');
    const futureId = await newBooking('2026-12-06', '07:00');
    const pendingId = await newBooking('2026-12-07', '07:00');
    const raceId = await newBooking('2026-12-08', '07:00');

    for (const id of [pastId, futureId, raceId]) {
      assert.equal((await call('PATCH', `/bookings/${id}/confirm`, { token: prov.token })).status, 200);
    }
    for (const id of [pastId, futureId, pendingId, raceId]) {
      assert.equal((await call('PATCH', `/bookings/${id}/vet`, { token: prov.token, body: { vetId: vetA.user.id } })).status, 200);
    }
    // Đưa 2 lịch về quá khứ (so với đồng hồ giả 12:00 ngày 2026-12-03); lịch tương lai giữ nguyên.
    const setWhen = (id, date, time) => {
      const row = state.bookings.find((x) => x.id === id);
      row.date = date;
      row.time = time;
    };
    setWhen(pastId, '2026-12-03', '08:30');
    setWhen(raceId, '2026-12-03', '07:00');

    // Privacy: vet list & detail không lộ SĐT/email khách
    const vList = await call('GET', '/vet/bookings', { token: vetA.token });
    assert.equal(vList.status, 200);
    assert.ok(vList.data.items.length >= 1);
    for (const it2 of vList.data.items) {
      assert.equal(it2.customerPhone, undefined);
      assert.equal(it2.customerEmail, undefined);
    }
    const vDet = await call('GET', `/vet/bookings/${pastId}`, { token: vetA.token });
    assert.equal(vDet.status, 200);
    assert.equal(vDet.data.booking.customerPhone, undefined);
    assert.equal(vDet.data.booking.customerEmail, undefined);
    assert.equal(vDet.data.booking.awaitingClose, true);

    // Overview awaitingClose
    const vOv = await call('GET', '/vet/overview', { token: vetA.token });
    assert.equal(vOv.status, 200);
    assert.equal(vOv.data.awaitingClose, 2);
    const pOv = await call('GET', '/provider/overview', { token: prov.token });
    assert.equal(pOv.status, 200);
    assert.equal(pOv.data.awaitingClose, 2);

    // Filter awaitingClose=1 và giá trị sai awaitingClose=2
    const vFilt = await call('GET', '/vet/bookings?awaitingClose=1', { token: vetA.token });
    assert.equal(vFilt.status, 200);
    assert.equal(vFilt.data.items.length, 2);
    assert.ok(vFilt.data.items.every((x) => x.awaitingClose === true));
    const vBad = await call('GET', '/vet/bookings?awaitingClose=2', { token: vetA.token });
    assert.equal(vBad.status, 422);
    assert.ok(vBad.body.errors.awaitingClose);
    const pBad = await call('GET', '/provider/bookings?awaitingClose=2', { token: prov.token });
    assert.equal(pBad.status, 422);
    assert.ok(pBad.body.errors.awaitingClose);

    // Phân quyền
    assert.equal((await call('PATCH', `/vet/bookings/${pastId}/complete`, { token: prov.token, body: {} })).status, 403);
    assert.equal((await call('PATCH', `/vet/bookings/${pastId}/complete`, { token: custToken, body: {} })).status, 403);
    assert.equal((await call('PATCH', `/vet/bookings/${pastId}/complete`, { token: admin.token, body: {} })).status, 403);
    assert.equal((await call('PATCH', `/bookings/${pastId}/complete`, { token: vetA.token, body: {} })).status, 403);
    assert.equal((await call('PATCH', `/bookings/${pastId}/no-show`, { token: vetA.token, body: {} })).status, 403);
    assert.equal((await call('PATCH', `/bookings/${pastId}/cancel`, { token: vetA.token, body: { reason: 'test' } })).status, 403);

    // Vet khác (cùng cơ sở, không được gán) -> 404
    assert.equal((await call('PATCH', `/vet/bookings/${pastId}/complete`, { token: vetB.token, body: {} })).status, 404);

    // Pending -> 409 invalid_transition
    const pRes = await call('PATCH', `/vet/bookings/${pendingId}/complete`, { token: vetA.token, body: {} });
    assert.equal(pRes.status, 409);
    assert.equal(pRes.body.code, 'invalid_transition');

    // Tương lai -> 409 too_early
    const fRes = await call('PATCH', `/vet/bookings/${futureId}/complete`, { token: vetA.token, body: {} });
    assert.equal(fRes.status, 409);
    assert.equal(fRes.body.code, 'too_early');

    // Vet A hoàn tất lịch đã quá giờ -> 200
    app.testHelpers.addClinicalRecord(pastId);
    const okRes = await call('PATCH', `/vet/bookings/${pastId}/complete`, { token: vetA.token, body: {} });
    assert.equal(okRes.status, 200, JSON.stringify(okRes.body));
    assert.equal(okRes.data.status, 'completed');
    assert.equal(okRes.data.awaitingClose, false);

    // AuditLog
    const audit = state.auditLogs.find((a) => a.targetId === pastId && a.action === 'booking_complete');
    assert.ok(audit);
    assert.equal(audit.actorUserId, vetA.user.id);
    assert.equal(audit.detail, JSON.stringify({ by: 'vet' }));

    // Customer thấy canReview: true
    const cList = await call('GET', '/bookings', { token: custToken });
    assert.equal(cList.status, 200);
    const cItem = cList.data.items.find((x) => x.id === pastId);
    assert.ok(cItem);
    assert.equal(cItem.canReview, true);

    // Đua giữa provider và vet: đúng một bên thắng
    app.testHelpers.addClinicalRecord(raceId);
    const [r1, r2] = await Promise.all([
      call('PATCH', `/vet/bookings/${raceId}/complete`, { token: vetA.token, body: {} }),
      call('PATCH', `/bookings/${raceId}/complete`, { token: prov.token, body: {} })
    ]);
    assert.deepEqual([r1.status, r2.status].sort(), [200, 409]);

    // Cơ sở bị khóa -> 409 facility_inactive
    state.providers.find((p) => p.id === provId).isActive = false;
    const locked = await call('PATCH', `/vet/bookings/${futureId}/complete`, { token: vetA.token, body: {} });
    assert.equal(locked.status, 409);
    assert.equal(locked.body.code, 'facility_inactive');
  });
});
