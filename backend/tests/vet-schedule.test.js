'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestContext, jsonRequest } = require('./helpers/test-harness');
const { isVetSlotOpen, isBookingHoldingVet, HELD_VET_SQL, ACTIVE_HOLD_SQL } = require('../src/utils/vet-availability');
const { toScheduleCheck } = require('../src/utils/schedule');
const { addDays, weekdayOf } = require('../src/utils/time');

test('utils/vet-availability: isVetSlotOpen & isBookingHoldingVet', () => {
  const facOpen = toScheduleCheck({ custom: false, weeklyRows: [], daysOff: [] });
  const facClosedDay = toScheduleCheck({ custom: false, weeklyRows: [], daysOff: [{ date: '2026-06-01', mode: 'closed', slots: [] }] });
  const wd = weekdayOf('2026-06-01');
  assert.equal(typeof wd, 'number');

  // Facility closed -> false
  assert.equal(isVetSlotOpen({ facilitySchedule: facClosedDay, vetCustom: false, vetWeekSlots: null, vetAbsences: [] }, '2026-06-01', '08:30'), false);
  // Vet follows facility -> true
  assert.equal(isVetSlotOpen({ facilitySchedule: facOpen, vetCustom: false, vetWeekSlots: null, vetAbsences: [] }, '2026-06-01', '08:30'), true);
  // Vet custom missing slot -> false
  assert.equal(isVetSlotOpen({ facilitySchedule: facOpen, vetCustom: true, vetWeekSlots: new Set(['09:30']), vetAbsences: [] }, '2026-06-01', '08:30'), false);
  // Vet absence closed -> false
  assert.equal(isVetSlotOpen({ facilitySchedule: facOpen, vetCustom: false, vetWeekSlots: null, vetAbsences: [{ from: '2026-06-01', to: '2026-06-02', mode: 'closed', slots: new Set() }] }, '2026-06-01', '08:30'), false);
  // Vet absence custom -> only listed slot false
  const absCustom = [{ from: '2026-06-01', to: '2026-06-01', mode: 'custom', slots: new Set(['14:00']) }];
  assert.equal(isVetSlotOpen({ facilitySchedule: facOpen, vetCustom: false, vetWeekSlots: null, vetAbsences: absCustom }, '2026-06-01', '14:00'), false);
  assert.equal(isVetSlotOpen({ facilitySchedule: facOpen, vetCustom: false, vetWeekSlots: null, vetAbsences: absCustom }, '2026-06-01', '08:30'), true);

  // Hold logic
  assert.equal(isBookingHoldingVet({ status: 'pending', vetId: null, preferredVetId: 'v1' }, 'v1'), true);
  assert.equal(isBookingHoldingVet({ status: 'confirmed', vetId: 'v2', preferredVetId: 'v1' }, 'v1'), false);
  assert.equal(isBookingHoldingVet({ status: 'confirmed', vetId: 'v2', preferredVetId: 'v1' }, 'v2'), true);
  assert.equal(isBookingHoldingVet({ status: 'cancelled', vetId: 'v1', preferredVetId: 'v1' }, 'v1'), false);
  assert.equal(isBookingHoldingVet({ status: 'no_show', vetId: null, preferredVetId: 'v1' }, 'v1'), false);
  assert.equal(HELD_VET_SQL('b'), 'COALESCE(b.VetId, b.PreferredVetId)');
  assert.equal(ACTIVE_HOLD_SQL('b'), "(b.Status <> 'cancelled' AND b.Status <> 'no_show')");
});

test('B2: vet schedule, absences, public /services/:id/vets, preferredVetId, confirm, assignVet, completeByVet', async () => {
  const ctx = await createTestContext({ now: new Date('2026-06-01T01:00:00.000Z') }); // 08:00 VN
  try {
    const p1 = ctx.testHelpers.seedProvider({ id: 'p-b2-1', name: 'Clinic 1', area: 'Q1', isSample: false });
    const p2 = ctx.testHelpers.seedProvider({ id: 'p-b2-2', name: 'Clinic 2', area: 'Q2', isSample: false });
    const pSample = ctx.testHelpers.seedProvider({ id: 'p-b2-sample', name: 'Sample', area: 'Q3', isSample: true });
    const s1 = ctx.testHelpers.seedService({ id: 's-b2-1', providerId: p1.id, name: 'Kham 1', slotCapacity: 3 });
    const s1b = ctx.testHelpers.seedService({ id: 's-b2-1b', providerId: p1.id, name: 'Spa 1', slotCapacity: 3 });
    const s2 = ctx.testHelpers.seedService({ id: 's-b2-2', providerId: p2.id, name: 'Kham 2', slotCapacity: 3 });
    const sSample = ctx.testHelpers.seedService({ id: 's-b2-sample', providerId: pSample.id, name: 'Sample Svc', slotCapacity: 3 });

    const prov1 = await ctx.createUser({ email: 'p1@b2.test', role: 'provider', providerId: p1.id });
    const prov2 = await ctx.createUser({ email: 'p2@b2.test', role: 'provider', providerId: p2.id });
    const vet1 = await ctx.createUser({ email: 'v1@b2.test', role: 'vet', providerId: p1.id, fullName: 'BS Mot' });
    const vet2 = await ctx.createUser({ email: 'v2@b2.test', role: 'vet', providerId: p2.id, fullName: 'BS Hai' });
    const cust1 = await ctx.createUser({ email: 'c1@b2.test', role: 'customer', fullName: 'Khach 1' });
    const cust2 = await ctx.createUser({ email: 'c2@b2.test', role: 'customer', fullName: 'Khach 2' });

    await ctx.models.vetFacilities.createActive(vet1.user.id, p1.id, prov1.user.id);
    await ctx.models.vetFacilities.createActive(vet1.user.id, p2.id, prov2.user.id);
    await ctx.models.vetFacilities.createActive(vet2.user.id, p2.id, prov2.user.id);

    const pet1 = await ctx.models.pets.create(cust1.user.id, { name: 'Milo', species: 'dog', ageMonths: 12, weightKg: 5 });
    const pet2 = await ctx.models.pets.create(cust2.user.id, { name: 'Luna', species: 'cat', ageMonths: 10, weightKg: 3 });

    const d1 = addDays('2026-06-01', 2); // 2026-06-03
    const wd1 = weekdayOf(d1);

    // 1. Role guard & unlinked facility 404
    const nonVet = await jsonRequest(ctx.baseUrl, 'GET', '/vet/schedule', { token: cust1.token });
    assert.equal(nonVet.status, 403);
    const unlinked = await jsonRequest(ctx.baseUrl, 'GET', `/vet/schedule?providerId=${p1.id}`, { token: vet2.token });
    assert.equal(unlinked.status, 404);

    // 2. Vet schedule PUT custom:true + conflictsWithFacility
    await jsonRequest(ctx.baseUrl, 'PUT', '/provider/schedule', {
      token: prov1.token,
      body: { custom: true, weekly: [{ weekday: wd1, slots: ['08:30', '09:30', '10:30'] }] }
    });
    const putSched = await jsonRequest(ctx.baseUrl, 'PUT', '/vet/schedule', {
      token: vet1.token,
      body: { providerId: p1.id, custom: true, weekly: [{ weekday: wd1, slots: ['08:30', '14:00'] }] }
    });
    assert.equal(putSched.status, 200);
    assert.deepEqual(putSched.body.data.conflictsWithFacility, [{ weekday: wd1, time: '14:00' }]);

    // 3. Public /services/:id/vets
    const pubSample = await jsonRequest(ctx.baseUrl, 'GET', `/services/${sSample.id}/vets?date=${d1}`);
    assert.equal(pubSample.status, 200);
    assert.deepEqual(pubSample.body.data.vets, []);

    const pubBadDate = await jsonRequest(ctx.baseUrl, 'GET', `/services/${s1.id}/vets?date=2026-05-01`);
    assert.equal(pubBadDate.status, 422);

    const pubVets = await jsonRequest(ctx.baseUrl, 'GET', `/services/${s1.id}/vets?date=${d1}`);
    assert.equal(pubVets.status, 200);
    assert.equal(pubVets.body.data.vets.length, 1);
    assert.equal(pubVets.body.data.vets[0].slots.find((s) => s.time === '08:30').available, true);
    assert.equal(pubVets.body.data.vets[0].slots.find((s) => s.time === '09:30').reason, 'vet_off');
    assert.equal(pubVets.body.data.vets[0].slots.find((s) => s.time === '14:00').reason, 'closed');

    // Reset to custom:false
    await jsonRequest(ctx.baseUrl, 'PUT', '/vet/schedule', {
      token: vet1.token,
      body: { providerId: p1.id, custom: false }
    });

    // 4. Vet absences CRUD + isolation
    const absPast = await jsonRequest(ctx.baseUrl, 'POST', '/vet/absences', {
      token: vet1.token,
      body: { from: '2026-05-30', to: '2026-05-30', mode: 'closed' }
    });
    assert.equal(absPast.status, 422);

    const absAdd = await jsonRequest(ctx.baseUrl, 'POST', '/vet/absences', {
      token: vet1.token,
      body: { from: d1, to: d1, mode: 'custom', slots: ['10:30'], reason: 'Rieng tu' }
    });
    assert.equal(absAdd.status, 201);
    const absId = absAdd.body.data.id;

    // Other vet cannot update/delete -> 404
    const absOther = await jsonRequest(ctx.baseUrl, 'DELETE', `/vet/absences/${absId}`, { token: vet2.token });
    assert.equal(absOther.status, 404);

    // 5. Booking with preferredVetId + concurrent race
    const [r1, r2] = await Promise.all([
      jsonRequest(ctx.baseUrl, 'POST', '/bookings', {
        token: cust1.token,
        body: { petId: pet1.id, serviceId: s1.id, date: d1, time: '08:30', preferredVetId: vet1.user.id }
      }),
      jsonRequest(ctx.baseUrl, 'POST', '/bookings', {
        token: cust2.token,
        body: { petId: pet2.id, serviceId: s1b.id, date: d1, time: '08:30', preferredVetId: vet1.user.id }
      })
    ]);
    assert.deepEqual([r1.status, r2.status].sort(), [201, 409]);
    const winner = r1.status === 201 ? r1.body.data : r2.body.data;
    assert.equal(winner.preferredVet.id, vet1.user.id);

    // Cross-facility vet_busy at p2
    const pubP2 = await jsonRequest(ctx.baseUrl, 'GET', `/services/${s2.id}/vets?date=${d1}`);
    const v1AtP2 = pubP2.body.data.vets.find((v) => v.vetId === vet1.user.id);
    assert.equal(v1AtP2.slots.find((s) => s.time === '08:30').reason, 'vet_busy');

    // Confirm auto-assigns preferredVetId
    const conf = await jsonRequest(ctx.baseUrl, 'PATCH', `/bookings/${winner.id}/confirm`, { token: prov1.token });
    assert.equal(conf.status, 200);
    assert.equal(conf.body.data.vet.id, vet1.user.id);

    // /provider/vets/options at p2 includes linked vet1
    const opts = await jsonRequest(ctx.baseUrl, 'GET', '/provider/vets/options', { token: prov2.token });
    assert.equal(opts.status, 200);
    assert.ok(opts.body.data.some((v) => v.id === vet1.user.id && v.isPrimary === false));

    // completeByVet at linked facility p2
    const bP2 = await ctx.models.bookings.create({
      id: '00000000-0000-4000-8000-000000000b21',
      code: 'BK-B2LINK1',
      ownerId: cust1.user.id,
      petId: pet1.id,
      petName: pet1.name,
      serviceId: s2.id,
      providerId: p2.id,
      serviceName: s2.name,
      providerName: p2.name,
      priceVnd: s2.priceVnd,
      date: '2026-05-31',
      time: '08:30',
      notes: null,
      status: 'confirmed',
      vetId: vet1.user.id,
      createdAt: '2026-05-30T00:00:00.000Z'
    }, { capacity: 3 });
    assert.equal(bP2.ok, true);
    const comp = await jsonRequest(ctx.baseUrl, 'PATCH', `/vet/bookings/${bP2.booking.id}/complete`, { token: vet1.token });
    assert.equal(comp.status, 200);
    assert.equal(comp.body.data.status, 'completed');
  } finally {
    await ctx.close();
  }
});
