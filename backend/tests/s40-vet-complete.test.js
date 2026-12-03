'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createTestApp, request, makeToken } = require('./helpers/test-harness');
const { isAwaitingClose } = require('../src/utils/booking-state');

describe('S40: isAwaitingClose & vet complete', () => {
  it('isAwaitingClose truth table', () => {
    const clock = () => new Date('2026-12-03T03:00:00.000Z'); // 10:00 +07:00
    const tz = 'Asia/Ho_Chi_Minh';
    assert.equal(isAwaitingClose({ status: 'confirmed', date: '2026-12-03', time: '09:30' }, clock, tz), true);
    assert.equal(isAwaitingClose({ status: 'confirmed', date: '2026-12-03', time: '10:00' }, clock, tz), true);
    assert.equal(isAwaitingClose({ status: 'confirmed', date: '2026-12-03', time: '10:01' }, clock, tz), false);
    assert.equal(isAwaitingClose({ status: 'confirmed', date: '2026-12-04', time: '08:30' }, clock, tz), false);
    assert.equal(isAwaitingClose({ status: 'pending', date: '2026-12-03', time: '08:30' }, clock, tz), false);
    assert.equal(isAwaitingClose({ status: 'completed', date: '2026-12-03', time: '08:30' }, clock, tz), false);
  });

  it('vet complete lifecycle, privacy, overview, filter, and concurrency', async () => {
    const fixedNow = new Date('2026-12-03T05:00:00.000Z'); // 12:00 +07:00
    const { app, state, config } = createTestApp({ clock: () => fixedNow });

    const provId = 'p-s40';
    const otherProvId = 'p-s40-other';
    state.providers.push(
      { id: provId, name: 'Clinic S40', type: 'clinic', area: 'Q1', isActive: true, isSample: false },
      { id: otherProvId, name: 'Other Clinic', type: 'clinic', area: 'Q2', isActive: true, isSample: false }
    );

    const vetA = { id: '11111111-1111-4111-8111-111111111111', role: 'vet', providerId: provId, status: 'active', fullName: 'Vet A' };
    const vetB = { id: '22222222-2222-4222-8222-222222222222', role: 'vet', providerId: provId, status: 'active', fullName: 'Vet B' };
    const provUser = { id: '33333333-3333-4333-8333-333333333333', role: 'provider', providerId: provId, status: 'active', fullName: 'Prov' };
    const cust = { id: '44444444-4444-4444-8444-444444444444', role: 'customer', providerId: null, status: 'active', fullName: 'Cust', phone: '0901234567', email: 'cust@test.local' };
    const admin = { id: '55555555-5555-4555-8555-555555555555', role: 'admin', providerId: null, status: 'active', fullName: 'Admin' };
    state.users.push(vetA, vetB, provUser, cust, admin);

    const petId = '66666666-6666-4666-8666-666666666666';
    state.pets.push({ id: petId, ownerId: cust.id, name: 'Miu', species: 'cat' });

    const pastConfirmedId = '77777777-7777-4777-8777-777777777771';
    const futureConfirmedId = '77777777-7777-4777-8777-777777777772';
    const pendingId = '77777777-7777-4777-8777-777777777773';
    const raceId = '77777777-7777-4777-8777-777777777774';

    state.bookings.push(
      { id: pastConfirmedId, code: 'BK-PAST', ownerId: cust.id, petId, petName: 'Miu', serviceId: 's1', serviceName: 'Kham', providerId: provId, vetId: vetA.id, date: '2026-12-03', time: '09:30', status: 'confirmed', priceVnd: 100000, notes: '' },
      { id: futureConfirmedId, code: 'BK-FUT', ownerId: cust.id, petId, petName: 'Miu', serviceId: 's1', serviceName: 'Kham', providerId: provId, vetId: vetA.id, date: '2026-12-04', time: '09:30', status: 'confirmed', priceVnd: 100000, notes: '' },
      { id: pendingId, code: 'BK-PND', ownerId: cust.id, petId, petName: 'Miu', serviceId: 's1', serviceName: 'Kham', providerId: provId, vetId: vetA.id, date: '2026-12-03', time: '08:30', status: 'pending', priceVnd: 100000, notes: '' },
      { id: raceId, code: 'BK-RACE', ownerId: cust.id, petId, petName: 'Miu', serviceId: 's1', serviceName: 'Kham', providerId: provId, vetId: vetA.id, date: '2026-12-03', time: '08:30', status: 'confirmed', priceVnd: 100000, notes: '' }
    );

    const vetATok = makeToken(vetA, config);
    const vetBTok = makeToken(vetB, config);
    const provTok = makeToken(provUser, config);
    const custTok = makeToken(cust, config);
    const adminTok = makeToken(admin, config);

    // Privacy: vet list & detail do not expose customerPhone/customerEmail
    const vList = await request(app, 'GET', '/api/v1/vet/bookings', null, vetATok);
    assert.equal(vList.status, 200);
    assert.equal(vList.body.data[0].customerPhone, undefined);
    assert.equal(vList.body.data[0].customerEmail, undefined);

    const vDet = await request(app, 'GET', `/api/v1/vet/bookings/${pastConfirmedId}`, null, vetATok);
    assert.equal(vDet.status, 200);
    assert.equal(vDet.body.data.booking.customerPhone, undefined);
    assert.equal(vDet.body.data.booking.customerEmail, undefined);
    assert.equal(vDet.body.data.booking.awaitingClose, true);

    // Overview awaitingClose
    const vOv = await request(app, 'GET', '/api/v1/vet/overview', null, vetATok);
    assert.equal(vOv.status, 200);
    assert.equal(vOv.body.data.awaitingClose, 2); // pastConfirmedId + raceId

    const pOv = await request(app, 'GET', '/api/v1/provider/overview', null, provTok);
    assert.equal(pOv.status, 200);
    assert.equal(pOv.body.data.awaitingClose, 2);

    // Filter awaitingClose=1 and invalid awaitingClose=2
    const vFilt = await request(app, 'GET', '/api/v1/vet/bookings?awaitingClose=1', null, vetATok);
    assert.equal(vFilt.status, 200);
    assert.equal(vFilt.body.data.length, 2);

    const vBadFilt = await request(app, 'GET', '/api/v1/vet/bookings?awaitingClose=2', null, vetATok);
    assert.equal(vBadFilt.status, 422);
    assert.ok(vBadFilt.body.errors.awaitingClose);

    const pBadFilt = await request(app, 'GET', '/api/v1/provider/bookings?awaitingClose=2', null, provTok);
    assert.equal(pBadFilt.status, 422);
    assert.ok(pBadFilt.body.errors.awaitingClose);

    // Role checks
    assert.equal((await request(app, 'PATCH', `/api/v1/vet/bookings/${pastConfirmedId}/complete`, {}, provTok)).status, 403);
    assert.equal((await request(app, 'PATCH', `/api/v1/vet/bookings/${pastConfirmedId}/complete`, {}, custTok)).status, 403);
    assert.equal((await request(app, 'PATCH', `/api/v1/vet/bookings/${pastConfirmedId}/complete`, {}, adminTok)).status, 403);
    assert.equal((await request(app, 'PATCH', `/api/v1/bookings/${pastConfirmedId}/complete`, {}, vetATok)).status, 403);
    assert.equal((await request(app, 'PATCH', `/api/v1/bookings/${pastConfirmedId}/no-show`, {}, vetATok)).status, 403);
    assert.equal((await request(app, 'PATCH', `/api/v1/bookings/${pastConfirmedId}/cancel`, { reason: 'test' }, vetATok)).status, 403);

    // Wrong vet -> 404
    assert.equal((await request(app, 'PATCH', `/api/v1/vet/bookings/${pastConfirmedId}/complete`, {}, vetBTok)).status, 404);

    // Pending -> 409 invalid_transition
    const pRes = await request(app, 'PATCH', `/api/v1/vet/bookings/${pendingId}/complete`, {}, vetATok);
    assert.equal(pRes.status, 409);
    assert.equal(pRes.body.code, 'invalid_transition');

    // Future -> 409 too_early
    const fRes = await request(app, 'PATCH', `/api/v1/vet/bookings/${futureConfirmedId}/complete`, {}, vetATok);
    assert.equal(fRes.status, 409);
    assert.equal(fRes.body.code, 'too_early');

    // Vet A completes pastConfirmedId -> 200
    const okRes = await request(app, 'PATCH', `/api/v1/vet/bookings/${pastConfirmedId}/complete`, {}, vetATok);
    assert.equal(okRes.status, 200);
    assert.equal(okRes.body.data.status, 'completed');
    assert.equal(okRes.body.data.awaitingClose, false);

    // Audit log
    const audit = state.auditLogs.find((a) => a.targetId === pastConfirmedId && a.action === 'booking_complete');
    assert.ok(audit);
    assert.equal(audit.actorUserId, vetA.id);
    assert.equal(audit.detail, JSON.stringify({ by: 'vet' }));

    // Customer sees canReview: true
    const cList = await request(app, 'GET', '/api/v1/bookings', null, custTok);
    assert.equal(cList.status, 200);
    const cItem = cList.body.data.find((x) => x.id === pastConfirmedId);
    assert.equal(cItem.canReview, true);

    // Concurrent race between provider and vet
    const [r1, r2] = await Promise.all([
      request(app, 'PATCH', `/api/v1/vet/bookings/${raceId}/complete`, {}, vetATok),
      request(app, 'PATCH', `/api/v1/bookings/${raceId}/complete`, {}, provTok)
    ]);
    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [200, 409]);

    // Facility inactive -> 409 facility_inactive
    state.providers[0].isActive = false;
    const lockedRes = await request(app, 'PATCH', `/api/v1/vet/bookings/${futureConfirmedId}/complete`, {}, vetATok);
    assert.equal(lockedRes.status, 409);
    assert.equal(lockedRes.body.code, 'facility_inactive');
  });
});
