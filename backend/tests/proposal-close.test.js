'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestApp } = require('./helpers/harness');
const { makeToken } = require('./helpers/test-harness');

/** Chuỗi 2 cơ sở. Đồng hồ cố định 2026-06-10 10:00 (giờ VN). */
async function world() {
  const app = await startTestApp({ env: { BOOKING_REQUIRE_CHECKIN: 'true' } });
  const { state } = app.testHelpers;
  const facility = (id, parent) => state.providers.push({ id, name: id, area: 'Q1', type: 'spa', isActive: true, isSample: false, parentProviderId: parent });
  facility('g-p', null); facility('g-q', 'g-p');
  for (const [id, providerId] of [['g-s', 'g-p'], ['g-t', 'g-q']]) {
    state.services.push({ id, providerId, category: 'grooming', categoryLabel: 'Spa', name: 'Tắm', priceVnd: 200000, unit: 'lượt', slotCapacity: 9, durationMinutes: 30, isSample: false, depositPercent: 0 });
  }
  state.users.push({ id: 'abababab-abab-4bab-8bab-000000000001', role: 'provider', status: 'active', fullName: 'P', email: 'p@g.test', phone: '0966666661', providerId: 'g-p' });
  const provider = makeToken(state.users.at(-1), app.config);
  const c = await app.registerCustomer();
  const pet = await app.createPet(c.token);
  const call = (m, url, token, body) => app.call(m, url, { token, body });
  const row = (id) => state.bookings.find((b) => b.id === id);
  /** Lịch đã xác nhận ngày 20, cơ sở đề xuất chuyển sang ngày 22. */
  async function proposed({ confirm = true } = {}) {
    const res = await call('POST', '/bookings', c.token, { petId: pet.id, serviceId: 'g-s', date: '2026-06-20', time: '10:00', healthDeclaration: true });
    assert.equal(res.status, 201, res.message);
    const id = res.data.id;
    if (confirm) assert.equal((await call('PATCH', `/bookings/${id}/confirm`, provider)).status, 200);
    assert.equal((await call('POST', `/bookings/${id}/proposals`, provider, { date: '2026-06-22', time: '14:00', reason: 'Bận' })).status, 200);
    return id;
  }
  const proposalOf = (id) => state.proposals.find((p) => p.bookingId === id);
  const accept = (id) => call('PATCH', `/proposals/${proposalOf(id).id}`, c.token, { accept: true });
  /** Đề xuất đã đóng, đồng ý bị từ chối và lịch không bị kéo đi. */
  async function assertClosed(id) {
    assert.equal(proposalOf(id).status, 'cancelled');
    const before = { ...row(id) };
    assert.equal((await accept(id)).status, 409);
    assert.deepEqual([row(id).date, row(id).time, row(id).status], [before.date, before.time, before.status]);
  }
  return { app, state, call, row, proposed, proposalOf, accept, assertClosed, provider, cust: c.token };
}
const scenario = (name, fn) => test(name, async () => { const w = await world(); try { await fn(w); } finally { await w.app.close(); } });

scenario('khách tự đổi lịch thì đề xuất cũ đóng', async (w) => {
  const id = await w.proposed();
  assert.equal((await w.call('POST', `/bookings/${id}/reschedule`, w.cust, { serviceId: 'g-s', date: '2026-06-25', time: '10:00' })).status, 200);
  await w.assertClosed(id);
  assert.equal(w.row(id).date, '2026-06-25');
});

scenario('chuyển chi nhánh thì đề xuất cũ đóng', async (w) => {
  const id = await w.proposed();
  assert.equal((await w.call('POST', `/bookings/${id}/transfer-branch`, w.cust, { serviceId: 'g-t', date: '2026-06-25', time: '10:00' })).status, 200);
  await w.assertClosed(id);
});

scenario('khách hủy thì đề xuất đóng', async (w) => {
  const id = await w.proposed();
  assert.equal((await w.call('PATCH', `/bookings/${id}/cancel`, w.cust, {})).status, 200);
  await w.assertClosed(id);
});

scenario('cơ sở hủy thì đề xuất đóng', async (w) => {
  const id = await w.proposed();
  assert.equal((await w.call('PATCH', `/bookings/${id}/cancel`, w.provider, { reason: 'Đóng cửa' })).status, 200);
  await w.assertClosed(id);
});

scenario('hoàn tất thì đề xuất đóng', async (w) => {
  const id = await w.proposed();
  Object.assign(w.row(id), { date: '2026-06-10', time: '07:00', checkinRequired: false });
  assert.equal((await w.call('PATCH', `/bookings/${id}/complete`, w.provider)).status, 200);
  await w.assertClosed(id);
});

scenario('ghi vắng mặt thì đề xuất đóng', async (w) => {
  const id = await w.proposed();
  Object.assign(w.row(id), { date: '2026-06-10', time: '07:00' });
  assert.equal((await w.call('PATCH', `/bookings/${id}/no-show`, w.provider)).status, 200);
  await w.assertClosed(id);
});

scenario('lịch chờ tự hết hạn thì đề xuất đóng', async (w) => {
  const id = await w.proposed({ confirm: false });
  const res = await w.app.models.bookings.expirePendingOne(id, { cancelledAt: new Date().toISOString(), cancelReason: 'Quá hạn xác nhận', decide: () => 'stale' });
  assert.equal(res.ok, true);
  await w.assertClosed(id);
});

scenario('không trả lời đến giờ cũ: chỉ đóng đề xuất, giữ lịch, báo cơ sở một lần', async (w) => {
  const id = await w.proposed();
  Object.assign(w.row(id), { date: '2026-06-10', time: '08:30' });
  const care = w.app.app.app_services.careService;
  await care.runOverdue();
  await care.runOverdue();
  assert.equal(w.proposalOf(id).status, 'expired');
  assert.equal(w.row(id).status, 'confirmed');
  assert.equal((await w.accept(id)).status, 409);
  assert.equal(w.state.notifications.filter((n) => n.title === 'Đề xuất đổi giờ đã hết hạn').length, 1);
});
