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
  /** Khách báo chuyển khoản rồi cơ sở xác nhận đã nhận. */
  const pay = async (id, purpose) => {
    const claim = await call('POST', `/bookings/${id}/payments`, c.token, { purpose });
    assert.equal(claim.status, 200);
    return call('PATCH', `/bookings/${id}/payments/${claim.data.pendingClaim}/decision`, provider, { decision: 'confirm' });
  };
  return { app, state, call, book, pay, cust: c.token, provider };
}

test('đặt cọc → xác nhận → thu tại quầy → hóa đơn', async () => {
  const w = await world();
  try {
    const b = await w.book('07:00');
    assert.equal((await w.call('PATCH', `/bookings/${b.id}/confirm`, w.provider)).status, 409);
    const claim = await w.call('POST', `/bookings/${b.id}/payments`, w.cust, { purpose: 'deposit' });
    assert.equal(claim.data.paidVnd, 0);
    assert.equal((await w.call('POST', `/bookings/${b.id}/payments`, w.cust, { purpose: 'deposit' })).status, 409);
    assert.equal((await w.call('PATCH', `/bookings/${b.id}/confirm`, w.provider)).status, 409);
    const dep = await w.call('PATCH', `/bookings/${b.id}/payments/${claim.data.pendingClaim}/decision`, w.provider, { decision: 'confirm' });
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
    await w.pay(b.id, 'deposit');
    assert.equal((await w.call('PATCH', `/bookings/${b.id}/cancel`, w.provider, { reason: 'Hết chỗ' })).status, 200);
    let refund;
    for (let i = 0; i < 2; i += 1) {
      const r = await w.call('GET', `/bookings/${b.id}/payments`, w.cust);
      const refunds = r.data.payments.filter((p) => p.kind === 'refund');
      assert.equal(refunds.length, 1);
      [refund] = refunds;
      assert.equal(refund.status, 'pending');
      assert.equal(r.data.paidVnd, 60000, 'chưa trả thì chưa trừ');
    }
    assert.equal((await w.call('PATCH', `/bookings/${b.id}/payments/${refund.id}/refunded`, w.cust, {})).status, 403);
    const paid = await w.call('PATCH', `/bookings/${b.id}/payments/${refund.id}/refunded`, w.provider, { method: 'transfer' });
    assert.equal(paid.data.paidVnd, 0);
  } finally {
    await w.app.close();
  }
});

test('doanh thu tách 3 số và lọc lịch chưa thu đủ', async () => {
  const w = await world();
  try {
    const b = await w.book('10:00');
    await w.pay(b.id, 'deposit');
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

// now = 10:00 ngày 2026-06-10 (giờ VN)
async function confirmedToday(w) {
  const b = await w.book('14:00', '2026-06-10');
  await w.pay(b.id, 'full');
  assert.equal((await w.call('PATCH', `/bookings/${b.id}/confirm`, w.provider)).status, 200);
  return b;
}
const refundTotal = async (w, id) => (await w.call('GET', `/bookings/${id}/payments`, w.cust)).data.payments
  .filter((p) => p.kind === 'refund').reduce((n, p) => n + p.amountVnd, 0);

test('đổi lịch sát giờ rồi hủy vẫn mất cọc', async () => {
  const w = await world();
  try {
    const b = await confirmedToday(w);
    assert.equal((await w.call('POST', `/bookings/${b.id}/reschedule`, w.cust, { serviceId: 'pay-s', date: '2026-06-20', time: '10:00' })).status, 200);
    assert.equal((await w.call('PATCH', `/bookings/${b.id}/cancel`, w.cust, {})).status, 200);
    assert.equal(await refundTotal(w, b.id), 140000);
  } finally { await w.app.close(); }
});

test('cơ sở bị khóa: khách hủy được hoàn đủ', async () => {
  const w = await world();
  try {
    const b = await confirmedToday(w);
    w.state.providers.find((p) => p.id === 'pay-p').isActive = false;
    assert.equal((await w.call('PATCH', `/bookings/${b.id}/cancel`, w.cust, {})).status, 200);
    assert.equal(await refundTotal(w, b.id), 200000);
  } finally { await w.app.close(); }
});

test('từ chối khoản báo chuyển, thu tại quầy khi đang chờ, hủy phiếu ghi nhầm', async () => {
  const w = await world();
  try {
    const b = await w.book('07:00');
    const claim = await w.call('POST', `/bookings/${b.id}/payments`, w.cust, { purpose: 'deposit' });
    const url = `/bookings/${b.id}/payments`;
    assert.equal((await w.call('POST', `${url}/cash`, w.provider)).status, 409, 'phải đối chiếu trước');
    const no = await w.call('PATCH', `${url}/${claim.data.pendingClaim}/decision`, w.provider, { decision: 'reject', reason: 'Chưa thấy tiền' });
    assert.equal(no.data.paidVnd, 0);
    const counter = await w.call('POST', `${url}/cash`, w.provider, { method: 'card', amountVnd: 60000 });
    assert.equal(counter.data.paidVnd, 60000);
    const row = counter.data.payments.find((p) => p.status === 'confirmed');
    assert.equal(row.kind, 'deposit');
    assert.equal((await w.call('POST', `${url}/${row.id}/void`, w.provider, { reason: 'Ghi nhầm' })).data.paidVnd, 0);
  } finally { await w.app.close(); }
});

test('phí phát sinh đổi tổng tiền, doanh thu và khóa sau khi gửi phiếu', async () => {
  const w = await world();
  try {
    const b = await confirmedToday(w);
    const url = `/bookings/${b.id}/charges`;
    const add = await w.call('POST', url, w.provider, { category: 'medicine', description: 'Thuốc nhỏ tai', consent: 'phone', quantity: 2, unitPriceVnd: 30000 });
    assert.equal(add.data.totalVnd, 260000);
    assert.equal(add.data.outstandingVnd, 60000);
    assert.equal((await w.call('POST', url, w.cust, {})).status, 403);
    assert.equal((await w.call('POST', url, w.provider, { category: 'discount', description: 'Giảm quá tay', unitPriceVnd: 999999 })).status, 422);
    w.state.bookings.find((x) => x.id === b.id).status = 'completed';
    assert.equal((await w.call('POST', `/bookings/${b.id}/invoice`, w.provider)).status, 409);
    await w.call('POST', `/bookings/${b.id}/payments/cash`, w.provider);
    const done = await w.call('POST', `/bookings/${b.id}/invoice`, w.provider);
    assert.equal(done.data.invoice.totalVnd, 260000);
    assert.equal((await w.call('POST', url, w.provider, { category: 'lab', description: 'Máu', consent: 'phone', unitPriceVnd: 1000 })).status, 409);
    const rev = (await w.call('GET', '/provider/revenue?period=day&year=2026&month=6', w.provider)).data;
    assert.equal(rev.totalRevenueVnd, 260000);
    assert.equal(rev.collectedVnd, 260000);
  } finally { await w.app.close(); }
});

/** Thêm chi nhánh thứ hai cùng chuỗi, dịch vụ cọc cao hơn. */
function addBranch(w) {
  w.state.providers.push({ id: 'pay-q', name: 'CN2', area: 'Q3', type: 'spa', isActive: true, isSample: false, parentProviderId: 'pay-p' });
  w.state.services.push({ id: 'pay-t', providerId: 'pay-q', category: 'grooming', categoryLabel: 'Spa', name: 'VIP', priceVnd: 1000000, unit: 'lượt', slotCapacity: 5, isSample: false, depositPercent: 50 });
  w.state.users.push({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002', role: 'provider', status: 'active', fullName: 'Q', email: 'q@pay.test', phone: '0951111112', providerId: 'pay-q' });
  return makeToken(w.state.users.at(-1), w.app.config);
}

test('chuyển chi nhánh sát giờ: cọc giữ số ban đầu, chi nhánh thu tiền vẫn xử lý được', async () => {
  const w = await world();
  try {
    const other = addBranch(w);
    const b = await w.book('14:00', '2026-06-10');
    await w.pay(b.id, 'deposit');
    await w.call('PATCH', `/bookings/${b.id}/confirm`, w.provider);
    assert.equal((await w.call('POST', `/bookings/${b.id}/transfer-branch`, w.cust, { serviceId: 'pay-t', date: '2026-06-20', time: '10:00' })).status, 200);
    const url = `/bookings/${b.id}/payments`;
    assert.equal((await w.call('GET', url, w.cust)).data.booking.depositVnd, 60000);
    const oldView = (await w.call('GET', url, w.provider)).data;
    assert.equal(oldView.formerBranch, true);
    assert.equal(oldView.paidVnd, 60000);
    const newView = (await w.call('GET', url, other)).data;
    assert.equal(newView.payments.length, 0);
    assert.equal(newView.otherBranchPaidVnd, 60000);
    assert.equal((await w.call('POST', `${url}/cash`, w.provider)).status, 404, 'chi nhánh cũ không thu thêm');

    assert.equal((await w.call('PATCH', `/bookings/${b.id}/cancel`, w.cust, {})).status, 200);
    assert.equal(await refundTotal(w, b.id), 0, 'chỉ mất đúng cọc ban đầu');
  } finally { await w.app.close(); }
});

test('hoàn tiền sau khi chuyển chi nhánh thuộc về bên đã thu', async () => {
  const w = await world();
  try {
    const other = addBranch(w);
    const b = await w.book('07:00');
    await w.pay(b.id, 'deposit');
    assert.equal((await w.call('POST', `/bookings/${b.id}/transfer-branch`, w.cust, { serviceId: 'pay-t', date: '2026-06-22', time: '10:00' })).status, 200);
    await w.call('PATCH', `/bookings/${b.id}/cancel`, w.cust, {});
    const url = `/bookings/${b.id}/payments`;
    const refund = (await w.call('GET', url, w.cust)).data.payments.find((p) => p.kind === 'refund');
    assert.equal((await w.call('PATCH', `${url}/${refund.id}/refunded`, other, {})).status, 404);
    assert.equal((await w.call('GET', '/provider/money-tasks', w.provider)).data.items.length, 1);
    assert.equal((await w.call('PATCH', `${url}/${refund.id}/refunded`, w.provider, {})).status, 200);
    assert.equal((await w.call('GET', '/provider/money-tasks', w.provider)).data.items.length, 0);
  } finally { await w.app.close(); }
});

test('cơ sở bị khóa: admin đối chiếu khoản chờ, khách được lập phiếu hoàn', async () => {
  const w = await world();
  try {
    w.state.users.push({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003', role: 'admin', status: 'active', fullName: 'A', email: 'a@pay.test', phone: '0951111113' });
    const admin = makeToken(w.state.users.at(-1), w.app.config);
    const b = await w.book('07:00');
    const claim = await w.call('POST', `/bookings/${b.id}/payments`, w.cust, { purpose: 'deposit' });
    const url = `/bookings/${b.id}/payments/${claim.data.pendingClaim}/decision`;
    assert.equal((await w.call('PATCH', url, admin, { decision: 'confirm' })).status, 409, 'cơ sở còn hoạt động');
    w.state.providers.find((p) => p.id === 'pay-p').isActive = false;
    assert.equal((await w.call('GET', '/admin/money-tasks', admin)).data.items.length, 1);
    await w.call('PATCH', `/bookings/${b.id}/cancel`, w.cust, {});
    assert.equal((await w.call('PATCH', url, admin, { decision: 'confirm' })).status, 200);
    assert.equal(await refundTotal(w, b.id), 60000);
  } finally { await w.app.close(); }
});

test('cơ sở báo chưa nhận: khách khiếu nại được kể cả khi đã hủy, admin xác nhận thì sinh phiếu hoàn', async () => {
  const w = await world();
  try {
    w.state.users.push({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000009', role: 'admin', status: 'active', fullName: 'Quản Trị', email: 'ad@pay.test', phone: '0959999999' });
    const admin = makeToken(w.state.users.at(-1), w.app.config);
    const b = await w.book('07:00');
    const url = `/bookings/${b.id}/payments`;
    const id = (await w.call('POST', url, w.cust, { purpose: 'deposit' })).data.pendingClaim;
    const reject = { decision: 'reject', reason: 'Chưa thấy tiền' };
    assert.equal((await w.call('PATCH', `${url}/${id}/decision`, w.provider, reject)).status, 200);
    assert.equal((await w.call('PATCH', `/bookings/${b.id}/cancel`, w.cust, {})).status, 200);
    assert.equal((await w.call('POST', `${url}/${id}/dispute`, w.cust, {})).status, 422, 'cần mã giao dịch');
    assert.equal((await w.call('POST', `${url}/${id}/dispute`, w.provider, { reference: 'FT1234' })).status, 403);
    assert.equal((await w.call('POST', `${url}/${id}/dispute`, w.cust, { reference: 'FT1234' })).status, 200);
    assert.equal((await w.call('PATCH', `${url}/${id}/decision`, w.provider, reject)).status, 409, 'cơ sở không tự bác khiếu nại');
    const tasks = await w.call('GET', '/admin/money-tasks', admin);
    assert.equal(tasks.data.items.filter((t) => t.disputed).length, 1);
    const ok = await w.call('PATCH', `${url}/${id}/decision`, admin, { decision: 'confirm' });
    assert.equal(ok.status, 200);
    const refunds = ok.data.payments.filter((p) => p.kind === 'refund');
    assert.equal(refunds.length, 1);
    assert.equal(refunds[0].amountVnd, 60000);
    assert.equal(refunds[0].status, 'pending');
  } finally { await w.app.close(); }
});

test('admin bác khiếu nại là quyết định cuối', async () => {
  const w = await world();
  try {
    w.state.users.push({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000009', role: 'admin', status: 'active', fullName: 'Quản Trị', email: 'ad@pay.test', phone: '0959999999' });
    const admin = makeToken(w.state.users.at(-1), w.app.config);
    const b = await w.book('07:00');
    const url = `/bookings/${b.id}/payments`;
    const id = (await w.call('POST', url, w.cust, { purpose: 'deposit' })).data.pendingClaim;
    const reject = { decision: 'reject', reason: 'Chưa thấy tiền' };
    await w.call('PATCH', `${url}/${id}/decision`, w.provider, reject);
    await w.call('POST', `${url}/${id}/dispute`, w.cust, { reference: 'FT1234' });
    assert.equal((await w.call('PATCH', `${url}/${id}/decision`, admin, { decision: 'reject', reason: 'Sao kê không có' })).status, 200);
    assert.equal((await w.call('POST', `${url}/${id}/dispute`, w.cust, { reference: 'FT1234' })).status, 409);
  } finally { await w.app.close(); }
});

test('khách báo chưa nhận tiền hoàn: mở lại phiếu, cơ sở phải có mã giao dịch, admin chốt là cuối', async () => {
  const w = await world();
  try {
    w.state.users.push({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000009', role: 'admin', status: 'active', fullName: 'Quản Trị', email: 'ad@pay.test', phone: '0959999999' });
    const admin = makeToken(w.state.users.at(-1), w.app.config);
    const b = await w.book('07:00');
    const url = `/bookings/${b.id}/payments`;
    await w.pay(b.id, 'deposit');
    await w.call('PATCH', `/bookings/${b.id}/cancel`, w.cust, {});
    const refund = (await w.call('GET', url, w.cust)).data.payments.find((p) => p.kind === 'refund');
    const rurl = `${url}/${refund.id}`;
    assert.equal((await w.call('POST', `${rurl}/dispute`, w.cust, { note: 'Chưa thấy' })).status, 409, 'chưa đánh dấu hoàn');
    await w.call('PATCH', `${rurl}/refunded`, w.provider, {});
    const opened = await w.call('POST', `${rurl}/dispute`, w.cust, { note: 'Sao kê không có' });
    assert.equal(opened.status, 200);
    assert.equal(opened.data.payments.filter((p) => p.kind === 'refund').length, 1, 'không sinh phiếu hoàn thứ hai');
    assert.equal(opened.data.paidVnd, 60000);
    assert.equal((await w.call('GET', '/admin/money-tasks', admin)).data.items.filter((t) => t.disputed).length, 1);
    assert.equal((await w.call('PATCH', `${rurl}/refunded`, w.provider, {})).status, 422);
    assert.equal((await w.call('PATCH', `${rurl}/refunded`, admin, { method: 'transfer' })).status, 200);
    assert.equal((await w.call('POST', `${rurl}/dispute`, w.cust, { note: 'Vẫn chưa thấy' })).status, 409);
  } finally { await w.app.close(); }
});

test('quầy lấy thuốc từ đơn: giá theo bảng giá, không thêm trùng, không vượt số lượng kê', async () => {
  const w = await world();
  try {
    const drug = { name: 'Men vi sinh', unit: 'gói', priceVnd: 5000 };
    assert.equal((await w.call('POST', '/provider/drugs', w.provider, drug)).status, 200);
    assert.equal((await w.call('POST', '/provider/drugs', w.provider, drug)).status, 409);
    assert.equal((await w.call('POST', '/provider/drugs', w.cust, drug)).status, 403);
    const b = await w.book('07:00');
    await w.pay(b.id, 'deposit');
    await w.call('PATCH', `/bookings/${b.id}/confirm`, w.provider);
    w.state.bookings.find((x) => x.id === b.id).date = '2026-06-01';
    w.state.clinical[b.id] = { prescription: [{ drugName: 'men vi sinh', dosage: 'bí mật', frequency: '2', days: 5, quantity: 10, unit: 'gói' }] };
    const url = `/bookings/${b.id}/dispense`;
    assert.equal((await w.call('GET', url, w.cust)).status, 403);
    const list = await w.call('GET', url, w.provider);
    assert.deepEqual(list.data.items[0], { index: 0, drugName: 'men vi sinh', unit: 'gói', quantity: 10, unitPriceVnd: 5000, added: false });
    const line = { index: 0, drugName: 'men vi sinh', quantity: 10, unitPriceVnd: 5000 };
    assert.equal((await w.call('POST', url, w.provider, { consent: 'in_person', items: [{ ...line, quantity: 11 }] })).status, 422);
    const added = await w.call('POST', url, w.provider, { consent: 'in_person', items: [line] });
    assert.equal(added.status, 200);
    assert.equal(added.data.totalVnd, 250000);
    assert.equal((await w.call('POST', url, w.provider, { consent: 'in_person', items: [line] })).status, 409);
  } finally { await w.app.close(); }
});
