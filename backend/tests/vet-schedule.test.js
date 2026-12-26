'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestApp, request, makeToken } = require('./helpers/test-harness');
const { isVetSlotOpen, isBookingHoldingVet, HELD_VET_SQL, ACTIVE_HOLD_SQL } = require('../src/utils/vet-availability');
const { toScheduleCheck } = require('../src/utils/schedule');
const { addDays, weekdayOf } = require('../src/utils/time');

test('utils/vet-availability: isVetSlotOpen & isBookingHoldingVet', () => {
  const facOpen = toScheduleCheck({ custom: false, weeklyRows: [], daysOff: [] });
  const facClosedDay = toScheduleCheck({ custom: false, weeklyRows: [], daysOff: [{ date: '2026-06-01', mode: 'closed', slots: [] }] });
  const wd = weekdayOf('2026-06-01');
  assert.equal(typeof wd, 'number');

  // Facility closed -> false
  assert.equal(isVetSlotOpen({ facilitySchedule: facClosedDay, vetCustom: false, vetWeekSlots: null, vetAbsences: [] }, '2026-06-01', '07:00'), false);
  // Vet follows facility -> true
  assert.equal(isVetSlotOpen({ facilitySchedule: facOpen, vetCustom: false, vetWeekSlots: null, vetAbsences: [] }, '2026-06-01', '07:00'), true);
  // Vet custom missing slot -> false
  assert.equal(isVetSlotOpen({ facilitySchedule: facOpen, vetCustom: true, vetWeekSlots: new Set(['08:30']), vetAbsences: [] }, '2026-06-01', '07:00'), false);
  // Vet absence closed -> false
  assert.equal(isVetSlotOpen({ facilitySchedule: facOpen, vetCustom: false, vetWeekSlots: null, vetAbsences: [{ from: '2026-06-01', to: '2026-06-02', mode: 'closed', slots: new Set() }] }, '2026-06-01', '07:00'), false);
  // Vet absence custom -> only listed slot false
  const absCustom = [{ from: '2026-06-01', to: '2026-06-01', mode: 'custom', slots: new Set(['14:00']) }];
  assert.equal(isVetSlotOpen({ facilitySchedule: facOpen, vetCustom: false, vetWeekSlots: null, vetAbsences: absCustom }, '2026-06-01', '14:00'), false);
  assert.equal(isVetSlotOpen({ facilitySchedule: facOpen, vetCustom: false, vetWeekSlots: null, vetAbsences: absCustom }, '2026-06-01', '07:00'), true);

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
  const fixedNow = new Date('2026-06-01T01:00:00.000Z'); // 08:00 giờ VN
  const { app, state, config, testHelpers } = createTestApp({ clock: () => fixedNow });
  const api = (method, path, body, token) => request(app, method, `/api/v1${path}`, body, token);
  const mkProvider = (id, name, isSample = false) => ({ id, name, area: 'Quận 1', type: 'clinic', isActive: true, isSample });
  const mkService = (id, providerId, name) => ({ id, providerId, category: 'medical', categoryLabel: 'Khám & điều trị', name, priceVnd: 100000, unit: 'lượt', slotCapacity: 3, durationMinutes: 90, isSample: false, active: true });
  state.providers.push(mkProvider('p-b2-1', 'Clinic 1'), mkProvider('p-b2-2', 'Clinic 2'), mkProvider('p-b2-sample', 'Sample', true));
  state.services.push(
    mkService('s-b2-1', 'p-b2-1', 'Kham 1'), mkService('s-b2-1b', 'p-b2-1', 'Spa 1'),
    mkService('s-b2-2', 'p-b2-2', 'Kham 2'), { ...mkService('s-b2-sample', 'p-b2-sample', 'Sample Svc'), isSample: true }
  );
  const mkUser = (n, role, extra = {}) => ({
    id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`, role, status: 'active',
    fullName: `User ${n}`, email: `u${n}@b2.test`, phone: `09100000${String(n).padStart(2, '0')}`, providerId: null, ...extra
  });
  const prov1 = mkUser(1, 'provider', { providerId: 'p-b2-1' });
  const prov2 = mkUser(2, 'provider', { providerId: 'p-b2-2' });
  const vet1 = mkUser(3, 'vet', { providerId: 'p-b2-1', fullName: 'BS Mot' });
  const vet2 = mkUser(4, 'vet', { providerId: 'p-b2-2', fullName: 'BS Hai' });
  const cust1 = mkUser(5, 'customer', { fullName: 'Khach 1' });
  const cust2 = mkUser(6, 'customer', { fullName: 'Khach 2' });
  state.users.push(prov1, prov2, vet1, vet2, cust1, cust2);
  const tok = (u) => makeToken(u, config);
  const link = (vetId, providerId) => state.vetFacilities.push({ vetId, providerId, status: 'active', workMode: 'shift', requestedAt: '2026-05-01T00:00:00.000Z', decidedAt: '2026-05-01T00:00:00.000Z' });
  link(vet1.id, 'p-b2-1'); link(vet1.id, 'p-b2-2'); link(vet2.id, 'p-b2-2');
  // Chặn cứng trùng lịch: lúc bác sĩ lưu lịch ở cơ sở 1, cơ sở 2 chưa có khung nào (lịch riêng rỗng) để không chồng nhau.
  const link2 = state.vetFacilities.find((x) => x.vetId === vet1.id && x.providerId === 'p-b2-2');
  link2.scheduleCustom = true;

  const petRes1 = await api('POST', '/pets', { name: 'Milo', species: 'dog', sex: 'male', birthDate: '2024-01-15' }, tok(cust1));
  const petRes2 = await api('POST', '/pets', { name: 'Luna', species: 'cat', sex: 'female', birthDate: '2024-02-15' }, tok(cust2));
  assert.equal(petRes1.status, 201);
  assert.equal(petRes2.status, 201);
  const pet1 = petRes1.body.data;
  const pet2 = petRes2.body.data;

  const d1 = addDays('2026-06-01', 2);
  const wd1 = weekdayOf(d1);

  // 1. Role guard & unlinked facility 404
  assert.equal((await api('GET', '/vet/schedule', null, tok(cust1))).status, 403);
  assert.equal((await api('GET', '/vet/schedule?providerId=p-b2-1', null, tok(vet2))).status, 404);

  // 2. Vet schedule PUT custom:true + conflictsWithFacility
  const facPut = await api('PUT', '/provider/schedule', { custom: true, weekly: [{ weekday: wd1, slots: ['07:00', '08:30', '10:00'] }] }, tok(prov1));
  assert.equal(facPut.status, 200);
  const putSched = await api('PUT', '/vet/schedule', { providerId: 'p-b2-1', custom: true, weekly: [{ weekday: wd1, slots: ['07:00', '14:00'] }] }, tok(vet1));
  assert.equal(putSched.status, 200);
  assert.deepEqual(putSched.body.data.conflictsWithFacility, [{ weekday: wd1, time: '14:00' }]);
  // Dữ liệu cũ (legacy): cơ sở 2 theo giờ cơ sở nên chồng lịch ở cơ sở 1. Dữ liệu mới không tạo được nữa (409), nhưng
  // logic vet_busy chéo cơ sở vẫn phải đúng với dữ liệu đã tồn tại.
  link2.scheduleCustom = false;

  // 3. Public /services/:id/vets
  const pubSample = await api('GET', `/services/s-b2-sample/vets?date=${d1}`);
  assert.equal(pubSample.status, 200);
  assert.deepEqual(pubSample.body.data.vets, []);
  assert.equal((await api('GET', '/services/s-b2-1/vets?date=2026-05-01')).status, 422);

  const pubVets = await api('GET', `/services/s-b2-1/vets?date=${d1}`);
  assert.equal(pubVets.status, 200);
  assert.equal(pubVets.body.data.vets.length, 1);
  const slotsOf = (v) => Object.fromEntries(v.slots.map((s) => [s.time, s]));
  assert.equal(slotsOf(pubVets.body.data.vets[0])['07:00'].available, true);
  assert.equal(slotsOf(pubVets.body.data.vets[0])['08:30'].reason, 'vet_off');
  assert.equal(slotsOf(pubVets.body.data.vets[0])['14:00'].reason, 'closed');

  // Bác sĩ theo ca (shift) phải tự chọn giờ: không được tắt lịch riêng (đã chốt hình thức làm việc).
  const lockedOff = await api('PUT', '/vet/schedule', { providerId: 'p-b2-1', custom: false }, tok(vet1));
  assert.equal(lockedOff.status, 409);
  assert.equal(lockedOff.body.code, 'work_mode_locked');

  // 4. Absences CRUD + isolation
  assert.equal((await api('POST', '/vet/absences', { from: '2026-05-30', to: '2026-05-30', mode: 'closed' }, tok(vet1))).status, 422);
  const absAdd = await api('POST', '/vet/absences', { from: d1, to: d1, mode: 'custom', slots: ['10:00'], reason: 'Rieng tu' }, tok(vet1));
  assert.equal(absAdd.status, 201);
  const absId = absAdd.body.data.id;
  assert.equal((await api('DELETE', `/vet/absences/${absId}`, null, tok(vet2))).status, 404);
  assert.ok(!state.auditLogs.map((l) => String(l.detail || l.Detail || '')).join('|').includes('Rieng tu'));

  // 5. preferredVetId + đua hai khách
  const [r1, r2] = await Promise.all([
    api('POST', '/bookings', { petId: pet1.id, serviceId: 's-b2-1', date: d1, time: '07:00', preferredVetId: vet1.id }, tok(cust1)),
    api('POST', '/bookings', { petId: pet2.id, serviceId: 's-b2-1b', date: d1, time: '07:00', preferredVetId: vet1.id }, tok(cust2))
  ]);
  assert.deepEqual([r1.status, r2.status].sort(), [201, 409]);
  const winner = r1.status === 201 ? r1.body.data : r2.body.data;
  assert.equal(winner.preferredVet.id, vet1.id);

  // vet_busy ở cơ sở 2
  const pubP2 = await api('GET', `/services/s-b2-2/vets?date=${d1}`);
  const v1AtP2 = pubP2.body.data.vets.find((v) => v.vetId === vet1.id);
  assert.equal(slotsOf(v1AtP2)['07:00'].reason, 'vet_busy');

  // Xác nhận tự gán preferredVetId
  const conf = await api('PATCH', `/bookings/${winner.id}/confirm`, null, tok(prov1));
  assert.equal(conf.status, 200);
  assert.equal(conf.body.data.vet.id, vet1.id);

  // /provider/vets/options ở p2 có bác sĩ liên kết
  const opts = await api('GET', '/provider/vets/options', null, tok(prov2));
  assert.equal(opts.status, 200);
  assert.ok(opts.body.data.vets.some((v) => v.id === vet1.id && v.isPrimary === false));

  // completeByVet ở cơ sở liên kết (không phải cơ sở chính)
  const bP2 = await (async (b) => { state.bookings.push(b); return b; })({
    id: '00000000-0000-4000-8000-000000000b21', code: 'BK-B2LINK1', ownerId: cust1.id, petId: pet1.id, petName: pet1.name,
    serviceId: 's-b2-2', providerId: 'p-b2-2', serviceName: 'Kham 2', providerName: 'Clinic 2', priceVnd: 100000,
    date: '2026-05-31', time: '07:00', notes: null, status: 'confirmed', vetId: vet1.id, createdAt: '2026-05-30T00:00:00.000Z'
  });
  testHelpers.addClinicalRecord(bP2.id);
  const comp = await api('PATCH', `/vet/bookings/${bP2.id}/complete`, null, tok(vet1));
  assert.equal(comp.status, 200);
  assert.equal(comp.body.data.status, 'completed');
});
