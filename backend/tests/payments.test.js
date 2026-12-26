'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestApp } = require('./helpers/harness');
const { refundDue } = require('../src/utils/payments');
const { makeToken } = require('./helpers/test-harness');

const base = { status: 'cancelled', cancelledBy: 'customer', confirmedAt: '2026-06-01T00:00:00Z', date: '2026-06-20', time: '07:00', priceVnd: 1000, depositVnd: 300 };
const paid = [{ kind: 'deposit', method: 'online', amountVnd: 300 }, { kind: 'balance', method: 'online', amountVnd: 700 }];

test('quy tắc hoàn tiền', () => {
  const tz = 'Asia/Ho_Chi_Minh';
  assert.equal(refundDue({ ...base, cancelledAt: '2026-06-18T00:00:00Z' }, paid, tz), 1000);
  assert.equal(refundDue({ ...base, cancelledAt: '2026-06-19T12:00:00Z' }, paid, tz), 700);
  assert.equal(refundDue({ ...base, cancelledAt: '2026-06-19T12:00:00Z', confirmedAt: null }, paid, tz), 1000);
  assert.equal(refundDue({ ...base, cancelledBy: 'provider', cancelledAt: '2026-06-19T12:00:00Z' }, paid, tz), 1000);
  assert.equal(refundDue({ ...base, status: 'no_show' }, paid, tz), 700);
  assert.equal(refundDue({ ...base, status: 'completed' }, paid, tz), 0);
  assert.equal(refundDue({ ...base, status: 'confirmed' }, paid, tz), 0);
  assert.equal(refundDue({ ...base, cancelledBy: 'system' }, [...paid, { kind: 'refund', amountVnd: 1000 }], tz), 0);
});

async function world() {
  const app = await startTestApp();
  const { state } = app.testHelpers;
  state.providers.push({ id: 'pay-p', name: 'Cơ sở Thu Phí', area: 'Q1', type: 'spa', isActive: true, isSample: false });
  state.services.push({ id: 'pay-s', providerId: 'pay-p', category: 'grooming', categoryLabel: 'Spa', name: 'Tắm', priceVnd: 200000, unit: 'lượt', slotCapacity: 5, isSample: false, depositPercent: 30 });
  state.users.push({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001', role: 'provider', status: 'active', fullName: 'Chủ Cơ Sở', email: 'o@pay.test', phone: '0951111111', providerId: 'pay-p' });
  const provider = makeToken(state.users.at(-1), app.config);
  const c = await app.registerCustomer();
  const pet = await app.createPet(c.token);
  const call = (method, path, token, body) => app.call(method, path, { token, body });
  const book = async (time, date = '2026-06-20') => (await call('POST', '/bookings', c.token, { petId: pet.id, serviceId: 'pay-s', date, time, healthDeclaration: true })).data;
  return { app, state, call, book, cust: c.token, provider };
}

test('đặt cọc → xác nhận → thu tại quầy → hóa đơn', async () => {
  const w = await world();
  try {
    const b = await w.book('07:00');
    assert.equal((await w.call('PATCH', `/bookings/${b.id}/confirm`, w.provider)).status, 409);
    const dep = await w.call('POST', `/bookings/${b.id}/payments`, w.cust, { purpose: 'deposit' });
    assert.equal(dep.status, 200);
    assert.equal(dep.data.paidVnd, 60000);
    assert.equal((await w.call('POST', `/bookings/${b.id}/payments`, w.cust, { purpose: 'deposit' })).status, 409);
    assert.equal((await w.call('PATCH', `/bookings/${b.id}/confirm`, w.provider)).status, 200);
    const cash = await w.call('POST', `/bookings/${b.id}/payments/cash`, w.provider);
    assert.equal(cash.data.outstandingVnd, 0);
    assert.equal(cash.data.invoice, null);
    w.state.bookings.find((x) => x.id === b.id).status = 'completed';
    const waiting = await w.call('GET', `/bookings/${b.id}/payments`, w.cust);
    assert.equal(waiting.data.invoice, null);
    assert.equal(waiting.data.canIssueInvoice, true);
    assert.equal((await w.call('POST', `/bookings/${b.id}/invoice`, w.cust)).status, 403);
    const done = await w.call('POST', `/bookings/${b.id}/invoice`, w.provider);
    assert.equal(done.status, 200);
    assert.match(done.data.invoice.number, /^HD-/);
    assert.equal((await w.call('POST', `/bookings/${b.id}/invoice`, w.provider)).status, 200);
    const notes = w.state.notifications.filter((n) => n.type === 'booking.invoice_issued');
    assert.equal(notes.length, 1);
    assert.match(notes[0].linkUrl, /^print\.html\?type=invoice&booking=/);
    const other = await w.app.registerCustomer({ email: 'k@pay.test', phone: '0952222222' });
    assert.equal((await w.call('GET', `/bookings/${b.id}/payments`, other.token)).status, 404);
  } finally {
    await w.app.close();
  }
});

test('cơ sở hủy thì hoàn đủ tiền cọc, đúng một lần', async () => {
  const w = await world();
  try {
    const b = await w.book('08:30');
    await w.call('POST', `/bookings/${b.id}/payments`, w.cust, { purpose: 'deposit' });
    assert.equal((await w.call('PATCH', `/bookings/${b.id}/cancel`, w.provider, { reason: 'Hết chỗ' })).status, 200);
    for (let i = 0; i < 2; i += 1) {
      const r = await w.call('GET', `/bookings/${b.id}/payments`, w.cust);
      assert.equal(r.data.paidVnd, 0);
      assert.equal(r.data.payments.filter((p) => p.kind === 'refund').length, 1);
    }
  } finally {
    await w.app.close();
  }
});

test('doanh thu tách 3 số và lọc lịch chưa thu đủ', async () => {
  const w = await world();
  try {
    const b = await w.book('10:00');
    await w.call('POST', `/bookings/${b.id}/payments`, w.cust, { purpose: 'deposit' });
    assert.equal((await w.call('POST', `/bookings/${b.id}/invoice`, w.provider)).status, 409);
    // Giao dịch bị hủy đã thay bản ghi trong kho giả nên phải tìm lại.
    w.state.bookings.find((x) => x.id === b.id).status = 'completed';
    assert.equal((await w.call('POST', `/bookings/${b.id}/invoice`, w.provider)).status, 409);
    const rev = (await w.call('GET', '/provider/revenue?period=day&year=2026&month=6', w.provider)).data;
    assert.equal(rev.totalRevenueVnd, 200000);
    assert.equal(rev.collectedVnd, 60000);
    assert.equal(rev.outstandingVnd, 140000);
    const list = (await w.call('GET', '/provider/bookings?unpaid=1', w.provider)).data;
    assert.equal(list.summary.unpaid, 1);
    assert.equal((list.bookings || list.items)[0].paidVnd, 60000);
  } finally {
    await w.app.close();
  }
});
