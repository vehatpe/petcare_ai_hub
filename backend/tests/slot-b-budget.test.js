'use strict';

/**
 * SLOT-B — hành vi đặt lịch theo NGÂN SÁCH PHÚT (DB GIẢ: fake-models dùng cùng hàm quyết định `decideBooking` với model thật,
 * nhưng câu SQL, khóa ứng dụng và song song thật chỉ được kiểm bởi smoke-slot-budget.js trên SQL Server thật).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startTestApp } = require('./helpers/harness');
const { makeToken } = require('./helpers/test-harness');
const { todayInTz, addDays } = require('../src/utils/time');
const { decideBooking, etaFromAhead } = require('../src/utils/slot-budget');
const { bookingReminder } = require('../src/utils/email-templates');
const { NOTIFICATION_TYPES, build: buildNotification } = require('../src/utils/notification-types');

const NOW = '2026-06-10T03:00:00.000Z';
const FULL_MSG = 'Bác sĩ đã kín khung giờ này, vui lòng chọn khung khác hoặc bác sĩ khác.';
const uid = (n) => `bbbbbbbb-bbbb-4bbb-8bbb-${String(n).padStart(12, '0')}`;

async function setup() {
  const app = await startTestApp({ now: NOW });
  const testHelpers = app.testHelpers;
  const state = testHelpers.state;
  const today = todayInTz(new Date(NOW), app.config.timezone);
  const day = (n) => addDays(today, n);
  const prov = (id, name) => ({ id, name, area: 'Quận 1', type: 'clinic', isActive: true, isSample: false });
  state.providers.push(prov('sb-p1', 'Phòng khám SB1'), prov('sb-p2', 'Phòng khám SB2'), prov('sb-p3', 'Phòng khám SB3 không bác sĩ'));
  const svc = (id, providerId, category, durationMinutes, slotCapacity) => ({
    id, providerId, category, categoryLabel: category, name: `Dịch vụ ${id}`, priceVnd: 100000, unit: 'lượt',
    slotCapacity, durationMinutes, isSample: false, active: true
  });
  state.services.push(
    svc('sb-spa30', 'sb-p1', 'grooming', 30, 1),
    svc('sb-spa30c2', 'sb-p1', 'grooming', 30, 2),
    svc('sb-hotel', 'sb-p1', 'hotel', 30, 2),
    svc('sb-med45', 'sb-p1', 'medical', 45, 2),
    svc('sb-med45c5', 'sb-p1', 'medical', 45, 5),
    svc('sb-med45c1', 'sb-p1', 'medical', 45, 1),
    svc('sb-med60', 'sb-p1', 'medical', 60, 5),
    svc('sb-med30', 'sb-p1', 'medical', 30, 5),
    svc('sb-med45-p2', 'sb-p2', 'medical', 45, 3),
    svc('sb-med30-p2', 'sb-p2', 'medical', 30, 3),
    svc('sb-med45-p3', 'sb-p3', 'medical', 45, 2)
  );
  const mkUser = (n, role, extra = {}) => ({
    id: uid(n), role, status: 'active', fullName: `Người dùng ${n}`, email: `sb${n}@slotb.test`, phone: `09500000${String(n).padStart(2, '0')}`, providerId: null, ...extra
  });
  const provider1 = mkUser(1, 'provider', { providerId: 'sb-p1' });
  const provider2 = mkUser(2, 'provider', { providerId: 'sb-p2' });
  const vetA = mkUser(3, 'vet', { providerId: 'sb-p1', fullName: 'BS A' });
  const vetB = mkUser(4, 'vet', { providerId: 'sb-p1', fullName: 'BS B' });
  const vetC = mkUser(5, 'vet', { providerId: 'sb-p1', fullName: 'BS C (hai cơ sở)' });
  const vetD = mkUser(6, 'vet', { providerId: 'sb-p1', fullName: 'BS D' });
  state.users.push(provider1, provider2, vetA, vetB, vetC, vetD);
  const link = (vetId, providerId) => state.vetFacilities.push({ vetId, providerId, status: 'active', requestedAt: '2026-05-01T00:00:00.000Z', decidedAt: '2026-05-01T00:00:00.000Z' });
  [vetA, vetB, vetC, vetD].forEach((v) => link(v.id, 'sb-p1'));
  link(vetC.id, 'sb-p2');
  const tok = (u) => makeToken(u, app.config);

  const cust = async (petCount = 8) => {
    const c = await app.registerCustomer();
    c.pets = [];
    for (let i = 0; i < petCount; i += 1) c.pets.push(await app.createPet(c.token, { name: `Pet${i}` }));
    return c;
  };
  const book = (c, serviceId, date, time, { pet = 0, vet = null } = {}) => app.call('POST', '/bookings', {
    token: c.token,
    body: {
      petId: c.pets[pet].id, serviceId, date, time,
      ...(vet ? { preferredVetId: vet.id } : {}),
      ...(/spa|hotel/.test(serviceId) ? { healthDeclaration: true } : {})
    }
  });
  const ok = async (c, serviceId, date, time, opts) => {
    const r = await book(c, serviceId, date, time, opts);
    assert.equal(r.status, 201, `${serviceId} ${time}: ${JSON.stringify(r.body)}`);
    return r.data;
  };
  const row = (id) => state.bookings.find((b) => b.id === id);
  return { app, state, testHelpers, day, cust, book, ok, row, tok, provider1, provider2, vetA, vetB, vetC, vetD };
}

// ======================================================================================================
// Hàm thuần
// ======================================================================================================
test('SLOT-B decideBooking: bảng biên theo nhóm dịch vụ', () => {
  const base = { slotMinutes: 90 };
  // grooming 30+30+30 vừa, thêm 30 → full
  assert.deepEqual(decideBooking({ ...base, category: 'grooming', durationMinutes: 30, capacity: 1, serviceUsedMinutes: 60 }), { ok: true });
  assert.deepEqual(decideBooking({ ...base, category: 'grooming', durationMinutes: 30, capacity: 1, serviceUsedMinutes: 90 }), { ok: false, reason: 'full' });
  // capacity 2 → ngân sách 180
  assert.deepEqual(decideBooking({ ...base, category: 'grooming', durationMinutes: 30, capacity: 2, serviceUsedMinutes: 150 }), { ok: true });
  assert.deepEqual(decideBooking({ ...base, category: 'grooming', durationMinutes: 30, capacity: 2, serviceUsedMinutes: 180 }), { ok: false, reason: 'full' });
  // hotel: đếm theo SlotCapacity, không cộng phút
  assert.deepEqual(decideBooking({ ...base, category: 'hotel', durationMinutes: 90, capacity: 2, serviceCount: 1, serviceUsedMinutes: 999 }), { ok: true });
  assert.deepEqual(decideBooking({ ...base, category: 'hotel', durationMinutes: 5, capacity: 2, serviceCount: 2 }), { ok: false, reason: 'full' });
  // làn bác sĩ: vet_slot_taken đi TRƯỚC làn dịch vụ
  assert.deepEqual(decideBooking({ ...base, category: 'medical', durationMinutes: 45, capacity: 2, preferredVet: { usedMinutes: 45 } }), { ok: true });
  assert.deepEqual(decideBooking({ ...base, category: 'medical', durationMinutes: 45, capacity: 2, preferredVet: { usedMinutes: 60 } }), { ok: false, reason: 'vet_slot_taken' });
  assert.deepEqual(decideBooking({ ...base, category: 'medical', durationMinutes: 45, capacity: 1, serviceUsedMinutes: 90, preferredVet: { usedMinutes: 0 } }), { ok: false, reason: 'full' });
  // quỹ chung: (a) Σ remaining − unassigned ≥ duration, (b) có bác sĩ còn ≥ duration
  const pool = (usedA, usedB, unassigned) => ({ eligible: [{ vetId: 'a', usedMinutes: usedA }, { vetId: 'b', usedMinutes: usedB }], unassignedMinutes: unassigned });
  const med = (p) => decideBooking({ ...base, category: 'medical', durationMinutes: 45, capacity: 10, pool: p });
  assert.equal(med(pool(0, 0, 135)).ok, true);
  assert.equal(med(pool(0, 0, 136)).ok, false); // 180 − 136 < 45
  assert.equal(med(pool(60, 60, 0)).ok, false, 'vụn phút: 30 + 30 không nhận 45 dù tổng 60');
  assert.equal(med(pool(0, 45, 0)).ok, true);
  // cơ sở không có bác sĩ đủ điều kiện: chỉ còn làn dịch vụ (giữ hành vi cũ)
  assert.equal(decideBooking({ ...base, category: 'medical', durationMinutes: 45, capacity: 2, serviceUsedMinutes: 135, pool: { eligible: [], unassignedMinutes: 0 } }).ok, true);
  assert.equal(decideBooking({ ...base, category: 'medical', durationMinutes: 45, capacity: 2, serviceUsedMinutes: 180, pool: null }).ok, false);
  // ETA
  assert.deepEqual(etaFromAhead('07:00', 2, 60), { queueOrder: 3, etaTime: '08:00' });
  assert.deepEqual(etaFromAhead('07:00', null, null), { queueOrder: null, etaTime: null });
});

// ======================================================================================================
// Việc 2 — tạo lịch
// ======================================================================================================
test('SLOT-B tạo lịch: tắm/spa 30+30+30 vừa khung 90, thêm 30 → full; slots trả remainingMinutes (hotel: null)', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  const c = await w.cust();
  const d = w.day(3);
  for (let i = 0; i < 3; i += 1) await w.ok(c, 'sb-spa30', d, '07:00', { pet: i });
  const full = await w.book(c, 'sb-spa30', d, '07:00', { pet: 3 });
  assert.equal(full.status, 409);
  assert.ok(full.body.errors && full.body.errors.time);
  const slots = (await w.app.call('GET', `/services/sb-spa30/slots?date=${d}`)).data;
  const s0700 = slots.find((s) => s.time === '07:00');
  assert.equal(s0700.available, false);
  assert.equal(s0700.reason, 'full');
  assert.equal(s0700.remainingMinutes, 0);
  const s0830 = slots.find((s) => s.time === '08:30');
  assert.equal(s0830.available, true);
  assert.equal(s0830.remainingMinutes, 90);
  const hotelSlots = (await w.app.call('GET', `/services/sb-hotel/slots?date=${d}`)).data;
  assert.equal(hotelSlots[0].remainingMinutes, null, 'hotel không tính phút');
});

test('SLOT-B tạo lịch: capacity=2 → ngân sách 180 (6 lịch 30 phút), lịch thứ 7 → full', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  const c = await w.cust();
  const d = w.day(3);
  for (let i = 0; i < 6; i += 1) await w.ok(c, 'sb-spa30c2', d, '10:00', { pet: i });
  const full = await w.book(c, 'sb-spa30c2', d, '10:00', { pet: 6 });
  assert.equal(full.status, 409);
  const s = (await w.app.call('GET', `/services/sb-spa30c2/slots?date=${d}`)).data.find((x) => x.time === '10:00');
  assert.equal(s.remainingMinutes, 0);
});

test('SLOT-B tạo lịch: hotel vẫn đếm theo SlotCapacity (không cộng phút)', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  const c = await w.cust();
  const d = w.day(3);
  await w.ok(c, 'sb-hotel', d, '07:00', { pet: 0 });
  await w.ok(c, 'sb-hotel', d, '07:00', { pet: 1 });
  assert.equal((await w.book(c, 'sb-hotel', d, '07:00', { pet: 2 })).status, 409);
});

test('SLOT-B tạo lịch: khám 45+45 cùng bác sĩ vừa, thứ ba vet_slot_taken (thông điệp mới); khám và tắm khác làn không ảnh hưởng nhau', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  const c = await w.cust();
  const d = w.day(3);
  const b1 = await w.ok(c, 'sb-med45', d, '07:00', { pet: 0, vet: w.vetA });
  await w.ok(c, 'sb-med45', d, '07:00', { pet: 1, vet: w.vetA });
  assert.equal(b1.durationMinutes, 45);
  const third = await w.book(c, 'sb-med45', d, '07:00', { pet: 2, vet: w.vetA });
  assert.equal(third.status, 409);
  assert.equal(third.body.code, 'vet_slot_taken');
  assert.equal(third.body.message, FULL_MSG);
  // cùng khung, bác sĩ B còn trống → nhận
  await w.ok(c, 'sb-med45', d, '07:00', { pet: 2, vet: w.vetB });
  // tắm 30 cùng cơ sở, cùng khung: làn khác → không bị ảnh hưởng
  await w.ok(c, 'sb-spa30', d, '07:00', { pet: 3 });
});

test('SLOT-B tạo lịch: một bác sĩ chỉ nhận lịch tại một cơ sở trong mỗi khung 90 phút', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  const c = await w.cust();
  const d = w.day(4);
  await w.ok(c, 'sb-med30', d, '08:30', { pet: 0, vet: w.vetC });
  const cross = await w.book(c, 'sb-med45-p2', d, '08:30', { pet: 1, vet: w.vetC });
  assert.equal(cross.status, 409);
  assert.equal(cross.body.code, 'vet_slot_taken');
  await w.ok(c, 'sb-med30', d, '08:30', { pet: 1, vet: w.vetC });
  await w.ok(c, 'sb-med45-p2', d, '10:00', { pet: 2, vet: w.vetC });
});

test('SLOT-B tạo lịch: hủy lịch giải phóng phút; lịch no_show không còn chiếm chỗ', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  const c = await w.cust();
  const d = w.day(3);
  const ids = [];
  for (let i = 0; i < 3; i += 1) ids.push((await w.ok(c, 'sb-spa30', d, '15:30', { pet: i })).id);
  assert.equal((await w.book(c, 'sb-spa30', d, '15:30', { pet: 3 })).status, 409);
  w.row(ids[0]).status = 'no_show'; // hành vi đổi CÓ CHỦ ĐÍCH: no_show không giữ chỗ
  await w.ok(c, 'sb-spa30', d, '15:30', { pet: 3 });
  assert.equal((await w.book(c, 'sb-spa30', d, '15:30', { pet: 4 })).status, 409);
});

// ======================================================================================================
// Việc 2b — quỹ phút chung khi "cơ sở sắp xếp"
// ======================================================================================================
test('SLOT-B 2b: hai bác sĩ cùng mở khung → nhận đúng 4 lịch khám 45 phút không chọn bác sĩ, lịch thứ 5 → full', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  // vetC/vetD cũng liên kết cơ sở 1: tạm khóa họ để chỉ còn A và B đủ điều kiện
  w.state.users.find((u) => u.id === w.vetC.id).status = 'disabled';
  w.state.users.find((u) => u.id === w.vetD.id).status = 'disabled';
  const c = await w.cust();
  const d = w.day(3);
  for (let i = 0; i < 4; i += 1) await w.ok(c, 'sb-med45c5', d, '07:00', { pet: i });
  const fifth = await w.book(c, 'sb-med45c5', d, '07:00', { pet: 4 });
  assert.equal(fifth.status, 409);
  assert.ok(fifth.body.errors && fifth.body.errors.time);
});

test('SLOT-B 2b: bác sĩ A có 60 phút (chọn đích danh), B trống → nhận 2 lịch "cơ sở sắp xếp" 45 phút, lịch thứ 3 bị từ chối', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  w.state.users.find((u) => u.id === w.vetC.id).status = 'disabled';
  w.state.users.find((u) => u.id === w.vetD.id).status = 'disabled';
  const c = await w.cust();
  const d = w.day(3);
  await w.ok(c, 'sb-med60', d, '07:00', { pet: 0, vet: w.vetA });
  await w.ok(c, 'sb-med45c5', d, '07:00', { pet: 1 });
  await w.ok(c, 'sb-med45c5', d, '07:00', { pet: 2 });
  assert.equal((await w.book(c, 'sb-med45c5', d, '07:00', { pet: 3 })).status, 409);
});

test('SLOT-B 2b: hai bác sĩ còn 30 + 30 → khám 45 bị từ chối dù tổng 60 (tránh vụn phút)', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  w.state.users.find((u) => u.id === w.vetC.id).status = 'disabled';
  w.state.users.find((u) => u.id === w.vetD.id).status = 'disabled';
  const c = await w.cust();
  const d = w.day(3);
  await w.ok(c, 'sb-med60', d, '07:00', { pet: 0, vet: w.vetA });
  await w.ok(c, 'sb-med60', d, '07:00', { pet: 1, vet: w.vetB });
  assert.equal((await w.book(c, 'sb-med45c5', d, '07:00', { pet: 2 })).status, 409);
  // khám 30 vẫn nhận được (mỗi bác sĩ còn 30)
  await w.ok(c, 'sb-med30', d, '07:00', { pet: 3 });
});

test('SLOT-B 2b: bác sĩ vắng cả ngày không được tính vào quỹ; SlotCapacity=1 giữ vai trò trần', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  for (const v of [w.vetC, w.vetD]) w.state.users.find((u) => u.id === v.id).status = 'disabled';
  const c = await w.cust();
  const dOk = w.day(3);
  const dAbs = w.day(4);
  // B có 60 phút ở cả hai ngày; ngày dAbs bác sĩ A vắng cả ngày
  await w.ok(c, 'sb-med60', dOk, '07:00', { pet: 0, vet: w.vetB });
  await w.ok(c, 'sb-med60', dAbs, '07:00', { pet: 1, vet: w.vetB });
  w.state.vetAbsences.push({ id: crypto.randomUUID(), vetId: w.vetA.id, from: dAbs, to: dAbs, mode: 'closed', slots: [] });
  await w.ok(c, 'sb-med45c5', dOk, '07:00', { pet: 2 }); // A trống → còn quỹ
  const blocked = await w.book(c, 'sb-med45c5', dAbs, '07:00', { pet: 3 }); // chỉ B (còn 30) → không nhận
  assert.equal(blocked.status, 409);
  // SlotCapacity=1 → trần 90 phút của dịch vụ dù hai bác sĩ còn 180
  const d3 = w.day(5);
  await w.ok(c, 'sb-med45c1', d3, '07:00', { pet: 4 });
  await w.ok(c, 'sb-med45c1', d3, '07:00', { pet: 5 });
  assert.equal((await w.book(c, 'sb-med45c1', d3, '07:00', { pet: 6 })).status, 409);
});

test('SLOT-B 2b: cơ sở KHÔNG có bác sĩ đủ điều kiện vẫn nhận lịch khám (hành vi cũ), chỉ bị trần làn dịch vụ', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  const c = await w.cust();
  const d = w.day(3);
  for (let i = 0; i < 4; i += 1) await w.ok(c, 'sb-med45-p3', d, '07:00', { pet: i }); // capacity 2 × 90 = 180 = 4 × 45
  assert.equal((await w.book(c, 'sb-med45-p3', d, '07:00', { pet: 4 })).status, 409);
});

// ======================================================================================================
// Việc 3 / 3b — xác nhận, gán bác sĩ, danh sách bác sĩ có thể gán
// ======================================================================================================
test('SLOT-B xác nhận: bác sĩ đề nghị đã kín (lịch ở nơi khác chiếm phút) → vetAutoAssign=unavailable, xác nhận vẫn thành công', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  const c = await w.cust();
  const d = w.day(3);
  const mine = await w.ok(c, 'sb-med45', d, '07:00', { pet: 0, vet: w.vetA });
  // mô phỏng đua giữa hai cơ sở: một lịch 60 phút khác của A xuất hiện ở khung này
  w.state.bookings.push({
    id: crypto.randomUUID(), code: 'BK-OTHER', ownerId: c.user.id, petId: null, providerId: 'sb-p2', serviceId: 'sb-med45-p2',
    serviceName: 'x', petName: 'x', priceVnd: 1, date: d, time: '07:00', status: 'confirmed', vetId: w.vetA.id, preferredVetId: null,
    durationMinutes: 60, createdAt: '2026-06-01T00:00:00.000Z'
  });
  const r = await w.app.call('PATCH', `/bookings/${mine.id}/confirm`, { token: w.tok(w.provider1) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.data.vetAutoAssign, 'unavailable');
  assert.equal(w.row(mine.id).vetId ?? null, null);
  assert.equal(w.row(mine.id).status, 'confirmed');
});

test('SLOT-B xác nhận: bác sĩ đề nghị còn phút → assigned (lịch của chính nó không bị trừ hai lần)', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  const c = await w.cust();
  const d = w.day(3);
  await w.ok(c, 'sb-med45', d, '07:00', { pet: 0, vet: w.vetA });
  const mine = await w.ok(c, 'sb-med45', d, '07:00', { pet: 1, vet: w.vetA }); // A đủ 90 = 45 + 45
  const r = await w.app.call('PATCH', `/bookings/${mine.id}/confirm`, { token: w.tok(w.provider1) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.data.vetAutoAssign, 'assigned');
  assert.equal(w.row(mine.id).vetId, w.vetA.id);
});

test('SLOT-B gán bác sĩ: thiếu phút → 409 vet_slot_taken; đủ phút → 200; gán lại cùng bác sĩ idempotent', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  for (const v of [w.vetC, w.vetD]) w.state.users.find((u) => u.id === v.id).status = 'disabled';
  const c = await w.cust();
  const d = w.day(3);
  await w.ok(c, 'sb-med60', d, '07:00', { pet: 0, vet: w.vetA }); // A còn 30
  const target = await w.ok(c, 'sb-med45c5', d, '07:00', { pet: 1 });
  const tight = await w.app.call('PATCH', `/bookings/${target.id}/vet`, { token: w.tok(w.provider1), body: { vetId: w.vetA.id } });
  assert.equal(tight.status, 409);
  assert.equal(tight.body.code, 'vet_slot_taken');
  assert.equal(tight.body.message, FULL_MSG);
  const good = await w.app.call('PATCH', `/bookings/${target.id}/vet`, { token: w.tok(w.provider1), body: { vetId: w.vetB.id } });
  assert.equal(good.status, 200, JSON.stringify(good.body));
  const again = await w.app.call('PATCH', `/bookings/${target.id}/vet`, { token: w.tok(w.provider1), body: { vetId: w.vetB.id } });
  assert.equal(again.status, 200, 'gán lại chính bác sĩ hiện tại là idempotent');
});

test('SLOT-B assignable-vets: canAssign theo phút, sắp xếp, loại bác sĩ vắng, không trừ hai lần, 404/409', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  w.state.users.find((u) => u.id === w.vetC.id).status = 'disabled';
  const c = await w.cust();
  const d = w.day(3);
  await w.ok(c, 'sb-med60', d, '07:00', { pet: 0, vet: w.vetA }); // A còn 30
  w.state.vetAbsences.push({ id: crypto.randomUUID(), vetId: w.vetD.id, from: d, to: d, mode: 'closed', slots: [] }); // D vắng
  const target = await w.ok(c, 'sb-med45c5', d, '07:00', { pet: 1 }); // 45 phút, chưa có bác sĩ
  const call = (id, user = w.provider1) => w.app.call('GET', `/bookings/${id}/assignable-vets`, { token: w.tok(user) });

  const r = await call(target.id);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.data.map((v) => v.vetId), [w.vetB.id, w.vetA.id], 'canAssign trước, rồi remainingMinutes giảm dần');
  assert.deepEqual(r.data.map((v) => v.canAssign), [true, false]);
  assert.deepEqual(r.data.map((v) => v.remainingMinutes), [90, 30]);
  assert.deepEqual(Object.keys(r.data[0]).sort(), ['canAssign', 'fullName', 'remainingMinutes', 'vetId'], 'chỉ id + họ tên + số phút');
  assert.ok(!r.data.some((v) => v.vetId === w.vetD.id), 'bác sĩ vắng không có trong danh sách');

  // PATCH vẫn là cổng cuối
  assert.equal((await w.app.call('PATCH', `/bookings/${target.id}/vet`, { token: w.tok(w.provider1), body: { vetId: w.vetA.id } })).status, 409);

  // đã gán cho B: B vẫn canAssign=true với 90 phút (lịch của chính nó không bị trừ)
  assert.equal((await w.app.call('PATCH', `/bookings/${target.id}/vet`, { token: w.tok(w.provider1), body: { vetId: w.vetB.id } })).status, 200);
  const after = (await call(target.id)).data;
  const b = after.find((v) => v.vetId === w.vetB.id);
  assert.equal(b.canAssign, true);
  assert.equal(b.remainingMinutes, 90);

  // cơ sở khác → 404; không phải lịch khám → 409 not_applicable; lịch đã hủy → 409
  assert.equal((await call(target.id, w.provider2)).status, 404);
  const spa = await w.ok(c, 'sb-spa30', d, '08:30', { pet: 2 });
  const hotel = await w.ok(c, 'sb-hotel', d, '08:30', { pet: 3 });
  for (const id of [spa.id, hotel.id]) {
    const x = await call(id);
    assert.equal(x.status, 409);
    assert.equal(x.body.code, 'not_applicable');
  }
  w.row(target.id).status = 'cancelled';
  assert.equal((await call(target.id)).status, 409);
  assert.equal((await w.app.call('GET', `/bookings/${target.id}/assignable-vets`, { token: c.token })).status, 403);
  assert.equal((await w.app.call('GET', '/bookings/not-a-uuid/assignable-vets', { token: w.tok(w.provider1) })).status, 404, 'uuidParam: id sai định dạng như các route khác');
});

// ======================================================================================================
// Việc 5 — khung trống, bác sĩ theo phút, ETA
// ======================================================================================================
test('SLOT-B vets(): bác sĩ kín theo phút (vet_busy) gồm lịch ở cơ sở khác; còn phút thì vẫn chọn được', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  const c = await w.cust();
  const d = w.day(3);
  await w.ok(c, 'sb-med30-p2', d, '10:00', { pet: 0, vet: w.vetC }); // 30 phút ở cơ sở 2
  await w.ok(c, 'sb-med45-p2', d, '10:00', { pet: 1, vet: w.vetC }); // +45 = 75 → C còn 15 phút
  const r = await w.app.call('GET', `/services/sb-med60/vets?date=${d}`); // dịch vụ khám 60 phút của cơ sở 1
  assert.equal(r.status, 200);
  const slot = (vet) => r.data.vets.find((v) => v.vetId === vet.id).slots.find((x) => x.time === '10:00');
  assert.equal(slot(w.vetC).reason, 'vet_busy', 'C còn 15 phút < 60 (đã gồm lịch ở cơ sở 2)');
  assert.equal(slot(w.vetC).available, false);
  assert.equal(slot(w.vetA).reason, null);
  assert.equal(slot(w.vetA).available, true);
  // khám 30 phút (sb-med30) vẫn vừa? C còn 15 < 30 → kín; nhưng khung 08:30 của C còn nguyên
  const r30 = await w.app.call('GET', `/services/sb-med30/vets?date=${d}`);
  assert.equal(r30.data.vets.find((v) => v.vetId === w.vetC.id).slots.find((x) => x.time === '08:30').available, true);
});

test('SLOT-B ETA: queueOrder/etaTime đúng thứ tự đặt (khách, cơ sở, bác sĩ); hủy lịch giữa → ETA dời; hotel = null', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  const c = await w.cust();
  const d = w.day(3);
  const ids = [];
  for (let i = 0; i < 3; i += 1) ids.push((await w.ok(c, 'sb-spa30', d, '07:00', { pet: i })).id);
  const list = async () => {
    const r = await w.app.call('GET', '/bookings?scope=all&limit=50', { token: c.token });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return Array.isArray(r.data) ? r.data : r.data.items;
  };
  const find = (items, id) => items.find((x) => x.id === id);
  let items = await list();
  assert.deepEqual(ids.map((id) => find(items, id).queueOrder), [1, 2, 3]);
  assert.deepEqual(ids.map((id) => find(items, id).etaTime), ['07:00', '07:30', '08:00']);
  assert.equal(find(items, ids[2]).durationMinutes, 30);
  assert.equal(find(items, ids[2]).time, '07:00', 'bookingTime giữ nguyên là mốc khung');

  const cancel = await w.app.call('PATCH', `/bookings/${ids[1]}/cancel`, { token: c.token, body: {} });
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  items = await list();
  assert.equal(find(items, ids[1]).etaTime, null, 'lịch đã hủy không có ETA');
  assert.equal(find(items, ids[2]).queueOrder, 2);
  assert.equal(find(items, ids[2]).etaTime, '07:30', 'hủy lịch giữa → ETA dời sớm');

  // cơ sở thấy cùng ETA
  const provList = (await w.app.call('GET', `/provider/bookings?date=${d}`, { token: w.tok(w.provider1) })).data.items;
  assert.equal(find(provList, ids[2]).etaTime, '07:30');
  assert.equal(find(provList, ids[2]).durationMinutes, 30);

  // hotel: không ETA
  const h = await w.ok(c, 'sb-hotel', d, '10:00', { pet: 3 });
  items = await list();
  assert.equal(find(items, h.id).etaTime, null);
  assert.equal(find(items, h.id).queueOrder, null);
});

test('SLOT-B ETA bác sĩ: lịch của bác sĩ xếp theo làn bác sĩ (toàn hệ thống) và bác sĩ thấy etaTime', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  const c = await w.cust();
  const d = w.day(3);
  const first = await w.ok(c, 'sb-med45', d, '07:00', { pet: 0, vet: w.vetA });
  const second = await w.ok(c, 'sb-med45', d, '07:00', { pet: 1, vet: w.vetA });
  for (const id of [first.id, second.id]) {
    const r = await w.app.call('PATCH', `/bookings/${id}/confirm`, { token: w.tok(w.provider1) });
    assert.equal(r.status, 200);
  }
  const vetList = await w.app.call('GET', `/vet/bookings?date=${d}`, { token: w.tok(w.vetA) });
  assert.equal(vetList.status, 200, JSON.stringify(vetList.body));
  const rows = vetList.data.items || vetList.data;
  assert.equal(rows.find((x) => x.id === first.id).etaTime, '07:00');
  assert.equal(rows.find((x) => x.id === second.id).etaTime, '07:45');
  assert.equal(rows.find((x) => x.id === second.id).queueOrder, 2);
});

// ======================================================================================================
// Nhắc hẹn (R4) + lịch vắng (Việc 6)
// ======================================================================================================
test('SLOT-B nhắc hẹn: có ETA thì thêm "Dự kiến có mặt khoảng HH:mm (ước tính)" (thông báo + email), sai định dạng thì bỏ qua', () => {
  const base = { bookingId: crypto.randomUUID(), serviceName: 'Khám', providerName: 'Cơ sở', whenText: '12/06/2026 08:30', audience: 'customer' };
  const withEta = buildNotification(NOTIFICATION_TYPES.BOOKING_REMINDER, { ...base, etaTime: '09:15' });
  assert.match(withEta.body, /Dự kiến có mặt khoảng 09:15 \(ước tính\)/);
  const bad = buildNotification(NOTIFICATION_TYPES.BOOKING_REMINDER, { ...base, etaTime: '9h15' });
  assert.doesNotMatch(bad.body, /Dự kiến/);
  const vet = buildNotification(NOTIFICATION_TYPES.BOOKING_REMINDER, { ...base, audience: 'vet', etaTime: '09:15' });
  assert.doesNotMatch(vet.body, /Dự kiến/, 'bác sĩ không nhận dòng ETA');
  const mail = bookingReminder({ appBaseUrl: 'https://app.example.test', serviceName: 'Khám', providerName: 'Cơ sở', whenText: '12/06/2026 08:30', etaTime: '09:15' });
  assert.match(JSON.stringify(mail), /Dự kiến có mặt khoảng 09:15 \(ước tính\)/);
  assert.doesNotMatch(JSON.stringify(bookingReminder({ appBaseUrl: 'https://app.example.test', serviceName: 'Khám', providerName: 'Cơ sở', whenText: 'x' })), /Dự kiến/);
});

test('SLOT-B nhắc hẹn: ngữ cảnh thông báo trả etaTime của lịch', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  const c = await w.cust();
  const d = w.day(3);
  await w.ok(c, 'sb-spa30', d, '07:00', { pet: 0 });
  const second = await w.ok(c, 'sb-spa30', d, '07:00', { pet: 1 });
  const ctx = await w.app.models.bookings.getNotificationContext(second.id);
  assert.equal(ctx.etaTime, '07:30');
});

test('SLOT-B lịch vắng: một khách có hai lịch cùng bác sĩ/khung → MỘT thông báo, mốc giờ chỉ liệt kê một lần', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  const c = await w.cust();
  const d = w.day(3);
  await w.ok(c, 'sb-med30', d, '10:00', { pet: 0, vet: w.vetA });
  await w.ok(c, 'sb-med30', d, '10:00', { pet: 1, vet: w.vetA });
  w.testHelpers.completeVetProfile(w.vetA.id);
  const before = w.state.notifications.length;
  const r = await w.app.call('POST', '/vet/absences', { token: w.tok(w.vetA), body: { from: d, to: d, mode: 'closed' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.data.affectedBookings, 2, 'đếm đúng số lịch bị ảnh hưởng');
  const mine = w.state.notifications.slice(before).filter((n) => n.type === 'schedule.absence_affected' && n.userId === c.user.id);
  assert.equal(mine.length, 1, 'gom theo khách');
  assert.equal((mine[0].body.match(/\d{2}\/\d{2}\/\d{4}/g) || []).length, 1, 'mốc giờ trùng chỉ nêu một lần');
});
