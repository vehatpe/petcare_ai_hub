'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { plannedTransfers } = require('../src/utils/settlements');
const { startTestApp } = require('./helpers/harness');
const { makeToken } = require('./helpers/test-harness');

const pay = (providerId, amountVnd, kind = 'balance') => ({ providerId, amountVnd, kind, status: 'confirmed' });
const plan = (payments, totalVnd, transfers = [], status = 'completed') => plannedTransfers({ status, performerId: 'C', totalVnd, payments, transfers });
const slip = (fromProviderId, toProviderId, amountVnd, status = 'sent') => ({ fromProviderId, toProviderId, amountVnd, status });

test('phép tính: giá cao/thấp/bằng, trả đủ trước, chuyển hai lần, mất cọc', () => {
  assert.equal(plan([pay('A', 60), pay('C', 140)], 200)[0].amountVnd, 60);
  assert.equal(plan([pay('A', 200)], 150)[0].amountVnd, 150, 'giá thấp hơn chỉ chuyển phần giá mới');
  assert.equal(plan([pay('A', 200)], 300)[0].amountVnd, 200);
  assert.deepEqual(plan([pay('A', 150), pay('B', 100)], 200).map((p) => [p.fromProviderId, p.amountVnd]), [['A', 150], ['B', 50]]);
  assert.deepEqual(plan([pay('A', 60)], 200, [], 'cancelled'), []);
  assert.deepEqual(plan([pay('A', 60)], 200, [], 'no_show'), []);
});

test('phép tính: phiếu đã gửi giữ nguyên, lệch thì điều chỉnh đúng chiều', () => {
  assert.deepEqual(plan([pay('A', 200)], 200, [slip('A', 'C', 200)]), []);
  assert.deepEqual(plan([pay('A', 200)], 170, [slip('A', 'C', 200)]), [{ fromProviderId: 'C', toProviderId: 'A', amountVnd: 30 }]);
  assert.deepEqual(plan([pay('A', 250)], 250, [slip('A', 'C', 200, 'received')]), [{ fromProviderId: 'A', toProviderId: 'C', amountVnd: 50 }]);
});

/** Chuỗi 2 chi nhánh (p = gốc, q) và một cơ sở ngoài chuỗi. now = 2026-06-10 10:00 giờ VN. */
async function world() {
  const app = await startTestApp();
  const { state } = app.testHelpers;
  const facility = (id, parent) => state.providers.push({ id, name: `CS ${id}`, area: 'Q1', type: 'spa', isActive: true, isSample: false, parentProviderId: parent });
  facility('s-p', null); facility('s-q', 's-p'); facility('s-x', null);
  for (const [id, providerId, price] of [['sv-p', 's-p', 200000], ['sv-q', 's-q', 200000]]) {
    state.services.push({ id, providerId, category: 'grooming', categoryLabel: 'Spa', name: 'Tam', priceVnd: price, unit: 'lượt', slotCapacity: 5, isSample: false, depositPercent: 30 });
  }
  const account = (n, providerId) => {
    state.users.push({ id: `bbbbbbbb-bbbb-4bbb-8bbb-00000000000${n}`, role: 'provider', status: 'active', fullName: `P${n}`, email: `p${n}@s.test`, phone: `095222222${n}`, providerId });
    return makeToken(state.users.at(-1), app.config);
  };
  const P = account(1, 's-p'); const Q = account(2, 's-q'); const X = account(3, 's-x');
  const c = await app.registerCustomer();
  const pet = await app.createPet(c.token);
  const call = (m, url, token, body) => app.call(m, url, { token, body });
  /** Đặt ở chi nhánh p, cọc ở p, chuyển sang q, trả phần còn lại ở q và hoàn tất. */
  async function movedAndDone() {
    const id = (await call('POST', '/bookings', c.token, { petId: pet.id, serviceId: 'sv-p', date: '2026-06-20', time: '07:00', healthDeclaration: true })).data.id;
    const claim = await call('POST', `/bookings/${id}/payments`, c.token, { purpose: 'deposit' });
    await call('PATCH', `/bookings/${id}/payments/${claim.data.pendingClaim}/decision`, P, { decision: 'confirm' });
    const quote = await call('GET', `/bookings/${id}/transfer-quote?serviceId=sv-q`, c.token);
    assert.deepEqual(quote.data, { newPriceVnd: 200000, paidVnd: 60000, remainingVnd: 140000, refundVnd: 0, depositVnd: 60000 });
    assert.equal((await call('POST', `/bookings/${id}/transfer-branch`, c.token, { serviceId: 'sv-q', date: '2026-06-22', time: '10:00' })).status, 200);
    assert.equal((await call('PATCH', `/bookings/${id}/confirm`, Q)).status, 200);
    await call('POST', `/bookings/${id}/payments/cash`, Q);
    state.bookings.find((b) => b.id === id).status = 'completed';
    return id;
  }
  const view = async (token) => (await call('GET', '/provider/settlements', token)).data;
  return { app, state, call, movedAndDone, view, P, Q, X, cust: c.token };
}

test('phiếu đi hết vòng đời, tổng chuỗi khớp tiền khách trả', async () => {
  const w = await world();
  try {
    await w.movedAndDone();
    const q = await w.view(w.Q);
    await w.view(w.Q);
    assert.equal(w.state.slips.length, 1, 'xem lại không sinh phiếu trùng');
    assert.equal(q.receivableVnd, 60000);
    const id = q.items[0].id;
    const url = (a) => `/provider/settlements/${id}/${a}`;
    assert.equal((await w.call('PATCH', url('send'), w.X, {})).status, 404);
    assert.equal((await w.call('PATCH', url('send'), w.Q, {})).status, 404, 'bên nhận không bấm thay bên gửi');
    assert.equal((await w.call('PATCH', url('receive'), w.Q)).status, 409);
    assert.equal((await w.call('PATCH', url('send'), w.P, { amountVnd: 60000 })).status, 200);
    assert.equal((await w.call('PATCH', url('send'), w.P, {})).status, 409);
    assert.equal((await w.view(w.P)).heldVnd, 60000, 'chưa nhận thì chưa đổi tiền thực giữ');
    assert.equal((await w.call('PATCH', url('not-received'), w.Q, { reason: 'Chưa thấy' })).status, 200);
    assert.equal((await w.view(w.P)).payableVnd, 60000);
    await w.call('PATCH', url('send'), w.P, {});
    assert.equal((await w.call('PATCH', url('receive'), w.Q)).status, 200);
    const [p, after] = [await w.view(w.P), await w.view(w.Q)];
    assert.equal(p.heldVnd, 0);
    assert.equal(after.heldVnd, 200000);
    assert.equal(p.moved.length, 1);
    assert.equal((await w.view(w.X)).items.length, 0);
  } finally { await w.app.close(); }
});

test('phí thêm sau khi hoàn tất: phiếu chờ chuyển được tính lại', async () => {
  const w = await world();
  try {
    const id = await w.movedAndDone();
    await w.view(w.Q);
    // Giảm giá lớn: chi nhánh làm đã giữ 140.000, chỉ còn thiếu 10.000
    const r = await w.call('POST', `/bookings/${id}/charges`, w.Q, { category: 'discount', description: 'Giảm', unitPriceVnd: 50000 });
    assert.equal(r.status, 409, 'ngày hẹn chưa tới');
    w.state.bookings.find((b) => b.id === id).date = '2026-06-10';
    assert.equal((await w.call('POST', `/bookings/${id}/charges`, w.Q, { category: 'discount', description: 'Giảm', unitPriceVnd: 50000 })).status, 200);
    assert.equal((await w.view(w.Q)).receivableVnd, 10000);
    assert.equal(w.state.slips.length, 1);
  } finally { await w.app.close(); }
});

test('liên kết chuỗi: xin, duyệt, chặn gỡ khi còn việc dở dang, cha chỉ xem', async () => {
  const w = await world();
  try {
    const x = () => w.state.providers.find((p) => p.id === 's-x').parentProviderId;
    assert.equal((await w.call('POST', '/provider/chain/requests', w.Q, { parentProviderId: 's-p' })).status, 409, 'đã thuộc chuỗi');
    assert.equal((await w.call('POST', '/provider/chain/requests', w.P, { parentProviderId: 's-x' })).status, 409, 'cha có con không làm con');
    assert.equal((await w.call('POST', '/provider/chain/requests', w.X, { parentProviderId: 's-q' })).status, 409, 'chỉ một cấp');
    assert.equal((await w.call('POST', '/provider/chain/requests', w.X, { parentProviderId: 's-p' })).status, 200);
    assert.equal(x(), null);
    assert.equal((await w.call('POST', '/provider/chain/requests', w.X, { parentProviderId: 's-p' })).status, 409);
    const id = (await w.call('GET', '/provider/chain', w.P)).data.incoming[0].id;
    assert.equal((await w.call('PATCH', `/provider/chain/requests/${id}`, w.X, { decision: 'approve' })).status, 404);
    assert.equal((await w.call('PATCH', `/provider/chain/requests/${id}`, w.P, { decision: 'approve' })).status, 200);
    assert.equal(x(), 's-p');

    const booking = await w.movedAndDone();
    await w.view(w.Q);
    assert.equal((await w.call('DELETE', '/provider/chain/branches/s-q', w.P)).status, 409, 'còn phiếu mở');
    assert.equal((await w.call('DELETE', '/provider/chain/branches/s-q', w.Q)).status, 404);
    assert.equal((await w.call('GET', '/provider/chain/report', w.Q)).status, 403);
    w.state.slips[0].createdAt = '2026-06-01T00:00:00.000Z';
    const report = (await w.call('GET', '/provider/chain/report?from=2026-06-01&to=2026-06-30', w.P)).data;
    assert.equal(report.total.revenueVnd, 200000);
    assert.equal(report.total.heldVnd, 200000);
    assert.equal(report.total.payableVnd, report.total.receivableVnd);
    assert.equal(report.slips[0].overdue, true);
    const slip = report.slips[0].id;
    assert.equal((await w.call('PATCH', `/provider/settlements/${slip}/receive`, w.X)).status, 404);
    // Cha là bên gửi của phiếu này nên gửi được, nhưng không bấm thay bên nhận
    assert.equal((await w.call('PATCH', `/provider/settlements/${slip}/send`, w.P, {})).status, 200);
    assert.equal((await w.call('PATCH', `/provider/settlements/${slip}/receive`, w.P)).status, 404);
    assert.equal((await w.call('PATCH', `/provider/settlements/${slip}/receive`, w.Q)).status, 200);
    assert.ok(booking);
    assert.equal((await w.call('DELETE', '/provider/chain/branches/s-q', w.P)).status, 200);
    assert.equal(w.state.providers.find((p) => p.id === 's-q').parentProviderId, null);
  } finally { await w.app.close(); }
});

test('rời chuỗi: chi nhánh xin, cha duyệt, chặn khi còn phiếu mở; admin thấy yêu cầu quá 7 ngày; số dư lũy kế', async () => {
  const w = await world();
  try {
    w.state.users.push({ id: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000009', role: 'admin', status: 'active', fullName: 'A', email: 'admin@s.test', phone: '0952222229' });
    const admin = makeToken(w.state.users.at(-1), w.app.config);
    await w.movedAndDone();
    await w.view(w.Q);
    assert.equal((await w.call('POST', '/provider/chain/leave', w.P)).status, 409, 'cha không thuộc chuỗi nào');
    const res = await w.call('POST', '/provider/chain/leave', w.Q);
    assert.equal(res.data.outgoing.kind, 'leave');
    const id = res.data.outgoing.id;
    assert.equal((await w.call('PATCH', `/provider/chain/requests/${id}`, w.Q, { decision: 'approve' })).status, 404);
    assert.equal((await w.call('PATCH', `/provider/chain/requests/${id}`, w.P, { decision: 'approve' })).status, 409, 'còn phiếu mở');
    assert.equal((await w.call('GET', '/admin/chain/overdue-leaves', admin)).data.items.length, 0);
    w.state.chainRequests[0].createdAt = '2026-06-01T00:00:00.000Z';
    assert.equal((await w.call('GET', '/admin/chain/overdue-leaves', admin)).data.items.length, 1);

    const slip = w.state.slips[0].id;
    await w.call('PATCH', `/provider/settlements/${slip}/send`, w.P, {});
    await w.call('PATCH', `/provider/settlements/${slip}/receive`, w.Q);
    // Kỳ sau kỳ thu tiền: chênh lệch bằng 0, số dư vẫn còn
    const later = (await w.call('GET', '/provider/settlements?from=2026-07-01&to=2026-07-31', w.Q)).data;
    assert.equal(later.heldVnd, 0);
    assert.equal(later.balanceVnd, 200000);
    assert.equal((await w.call('PATCH', `/provider/chain/requests/${id}`, w.P, { decision: 'approve' })).status, 200);
    assert.equal(w.state.providers.find((p) => p.id === 's-q').parentProviderId, null);
    const titles = w.state.notifications.map((n) => n.title);
    assert.ok(titles.includes('Có yêu cầu rời chuỗi') && titles.includes('Yêu cầu rời chuỗi đã được duyệt'), titles.join('|'));
  } finally { await w.app.close(); }
});
