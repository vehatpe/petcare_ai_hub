'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestApp } = require('./helpers/harness');
const { makeToken } = require('./helpers/test-harness');

const V1 = 'eeeeeeee-eeee-4eee-8eee-000000000001';
const V2 = 'eeeeeeee-eeee-4eee-8eee-000000000002';

/** Phòng khám 2 bác sĩ. Đồng hồ cố định 2026-06-10 10:00 (giờ VN). */
async function world() {
  const app = await startTestApp({ env: { BOOKING_REQUIRE_CHECKIN: 'true' } });
  const { state } = app.testHelpers;
  state.providers.push({ id: 'f-p', name: 'PK F', area: 'Q1', type: 'clinic', isActive: true, isSample: false });
  state.services.push({ id: 'f-m', providerId: 'f-p', category: 'medical', categoryLabel: 'Khám', name: 'Khám', priceVnd: 200000, unit: 'lượt', slotCapacity: 5, durationMinutes: 45, isSample: false, depositPercent: 30 });
  const staff = (id, role, n) => {
    state.users.push({ id, role, status: 'active', fullName: `U${n}`, email: `u${n}@f.test`, phone: `097555555${n}`, providerId: 'f-p' });
    return makeToken(state.users.at(-1), app.config);
  };
  const provider = staff('eeeeeeee-eeee-4eee-8eee-00000000000f', 'provider', 0);
  staff(V1, 'vet', 1); staff(V2, 'vet', 2);
  for (const vetId of [V1, V2]) state.vetFacilities.push({ vetId, providerId: 'f-p', status: 'active' });
  const c = await app.registerCustomer();
  const pet = await app.createPet(c.token);
  const call = (m, url, token, body) => app.call(m, url, { token, body });
  const row = (id) => state.bookings.find((b) => b.id === id);
  async function confirmed() {
    const res = await call('POST', '/bookings', c.token, { petId: pet.id, serviceId: 'f-m', date: '2026-06-20', time: '10:00', preferredVetId: V1 });
    assert.equal(res.status, 201, res.message);
    const id = res.data.id;
    const claim = await call('POST', `/bookings/${id}/payments`, c.token, { purpose: 'deposit' });
    await call('PATCH', `/bookings/${id}/payments/${claim.data.pendingClaim}/decision`, provider, { decision: 'confirm' });
    const done = await call('PATCH', `/bookings/${id}/confirm`, provider, { vetId: V1 });
    assert.equal(done.status, 200, done.message);
    row(id).vetId = V1;
    return id;
  }
  async function moveByClinic(id) {
    assert.equal((await call('POST', `/bookings/${id}/proposals`, provider, { date: '2026-06-25', time: '14:00', reason: 'Máy hỏng' })).status, 200);
    const prop = state.proposals.find((p) => p.bookingId === id && p.status === 'pending').id;
    const res = await call('PATCH', `/proposals/${prop}`, c.token, { accept: true });
    assert.equal(res.status, 200, res.message);
  }
  const away = (vetId) => state.vetAbsences.push({ id: `a-${vetId}`, vetId, from: '2026-06-25', to: '2026-06-25', mode: 'closed', slots: [] });
  return { app, state, call, row, confirmed, moveByClinic, away, provider, cust: c.token, pet };
}
const noVetNotice = (w) => w.state.notifications.filter((n) => n.title === 'Lịch đổi giờ chưa có bác sĩ').length;

test('(1) giờ mới: giữ bác sĩ cũ nếu còn trống', async () => {
  const w = await world();
  try {
    const id = await w.confirmed();
    await w.moveByClinic(id);
    assert.deepEqual([w.row(id).time, w.row(id).status, w.row(id).vetId], ['14:00', 'confirmed', V1]);
    assert.equal(noVetNotice(w), 0);
  } finally { await w.app.close(); }
});

test('(1) giờ mới: bác sĩ cũ nghỉ thì gán người khác', async () => {
  const w = await world();
  try {
    const id = await w.confirmed();
    w.away(V1);
    await w.moveByClinic(id);
    assert.equal(w.row(id).vetId, V2);
  } finally { await w.app.close(); }
});

test('(1) giờ mới: không còn bác sĩ nào thì vẫn đổi giờ và báo cơ sở', async () => {
  const w = await world();
  try {
    const id = await w.confirmed();
    w.away(V1); w.away(V2);
    await w.moveByClinic(id);
    assert.deepEqual([w.row(id).time, w.row(id).vetId], ['14:00', null]);
    assert.equal(noVetNotice(w), 1);
  } finally { await w.app.close(); }
});

test('(2) đổi giờ do cơ sở đề xuất giữ nguyên số cọc dù mức cọc dịch vụ đã đổi', async () => {
  const w = await world();
  try {
    const id = await w.confirmed();
    assert.equal(w.row(id).depositVnd, 60000);
    w.state.services.find((s) => s.id === 'f-m').depositPercent = 50;
    await w.moveByClinic(id);
    assert.equal(w.row(id).depositVnd, 60000);
  } finally { await w.app.close(); }
});

test('(3) tại quầy: giờ xa vẫn đặt thành công, không check-in; giờ hiện tại thì check-in', async () => {
  const w = await world();
  try {
    const me = w.state.users.find((u) => u.role === 'customer');
    const book = (date, time) => w.call('POST', '/provider/counter/bookings', w.provider, { customerId: me.id, petId: w.pet.id, serviceId: 'f-m', date, time, checkInNow: true });
    const far = await book('2026-06-20', '10:00');
    assert.equal(far.status, 200, far.message);
    assert.equal(far.data.checkedIn, false);
    assert.equal(Boolean(w.row(far.data.id).checkedInAt), false);
    const near = await book('2026-06-10', '10:00');
    assert.equal(near.status, 200, near.message);
    assert.equal(near.data.checkedIn, true);
  } finally { await w.app.close(); }
});
