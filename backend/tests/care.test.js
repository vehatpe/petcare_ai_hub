'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestApp } = require('./helpers/harness');
const { makeToken } = require('./helpers/test-harness');

/** now = 2026-06-10 10:00 giờ VN; bật bắt buộc check-in. */
async function world() {
  const app = await startTestApp({ env: { BOOKING_REQUIRE_CHECKIN: 'true' } });
  const { state } = app.testHelpers;
  state.providers.push({ id: 'k-p', name: 'CS K', area: 'Q1', type: 'spa', isActive: true, isSample: false });
  state.services.push({ id: 'k-s', providerId: 'k-p', category: 'grooming', categoryLabel: 'Spa', name: 'Tắm', priceVnd: 200000, unit: 'lượt', slotCapacity: 5, isSample: false, depositPercent: 30 });
  const staff = (n, role, providerId) => {
    state.users.push({ id: `dddddddd-dddd-4ddd-8ddd-00000000000${n}`, role, status: 'active', fullName: `U${n}`, email: `u${n}@k.test`, phone: `096444444${n}`, providerId });
    return makeToken(state.users.at(-1), app.config);
  };
  const provider = staff(1, 'provider', 'k-p');
  const admin = staff(2, 'admin', null);
  const c = await app.registerCustomer();
  const pet = await app.createPet(c.token);
  const call = (m, url, token, body) => app.call(m, url, { token, body });
  const care = () => app.app.app_services.careService;
  const row = (id) => state.bookings.find((b) => b.id === id);
  /** Lịch đã cọc và được xác nhận. */
  async function confirmed(date = '2026-06-10', time = '10:00') {
    const res = await call('POST', '/bookings', c.token, { petId: pet.id, serviceId: 'k-s', date, time: date === '2026-06-10' ? '14:00' : time, healthDeclaration: true });
    assert.equal(res.status, 201, res.message);
    const id = res.data.id;
    const claim = await call('POST', `/bookings/${id}/payments`, c.token, { purpose: 'deposit' });
    await call('PATCH', `/bookings/${id}/payments/${claim.data.pendingClaim}/decision`, provider, { decision: 'confirm' });
    assert.equal((await call('PATCH', `/bookings/${id}/confirm`, provider)).status, 200);
    row(id).time = time; row(id).date = date;
    return id;
  }
  const refunds = async (id) => (await call('GET', `/bookings/${id}/payments`, c.token)).data.payments.filter((p) => p.kind === 'refund').reduce((n, p) => n + p.amountVnd, 0);
  return { app, state, call, care, row, confirmed, refunds, provider, admin, cust: c.token, pet };
}

test('check-in: chặn hoàn tất khi chưa đến; đã đến thì không hủy, không vắng mặt', async () => {
  const w = await world();
  try {
    const id = await w.confirmed('2026-06-10', '10:00');
    assert.equal((await w.call('PATCH', `/bookings/${id}/complete`, w.provider)).status, 409);
    assert.equal((await w.call('POST', `/bookings/${id}/check-in`, w.cust, {})).status, 403);
    assert.equal((await w.call('POST', `/bookings/${id}/check-in`, w.provider, {})).status, 200);
    assert.equal((await w.call('PATCH', `/bookings/${id}/cancel`, w.cust, {})).status, 409);
    assert.equal((await w.call('PATCH', `/bookings/${id}/no-show`, w.provider)).status, 409);
    assert.ok((await w.call('GET', '/bookings', w.cust)).data.items[0].checkedInAt);
    assert.equal((await w.call('DELETE', `/bookings/${id}/check-in`, w.provider)).status, 200);
    await w.call('POST', `/bookings/${id}/check-in`, w.provider, {});
    assert.equal((await w.call('PATCH', `/bookings/${id}/complete`, w.provider)).status, 200);
  } finally { await w.app.close(); }
});

test('quá giờ: nhắc 2/24/48 giờ (48 giờ báo Admin), 72 giờ hủy và hoàn đủ; lịch cũ được miễn', async () => {
  const w = await world();
  try {
    const id = await w.confirmed('2026-06-20', '10:00');
    const old = await w.confirmed('2026-06-20', '14:00');
    w.row(old).checkinRequired = false;
    const at = (date, time) => { w.row(id).date = date; w.row(id).time = time; w.row(old).date = date; };
    const run = async (date, time) => { at(date, time); return w.care().runOverdue(); };
    const count = (title) => w.state.notifications.filter((n) => n.title === title).length;
    await run('2026-06-10', '07:00');
    await run('2026-06-10', '07:00');
    assert.equal(count('Lịch quá giờ chưa được xử lý'), 1);
    await run('2026-06-09', '07:00');
    await run('2026-06-08', '07:00');
    assert.equal(count('Cơ sở bỏ lịch quá 48 giờ'), 1);
    assert.equal(w.row(id).status, 'confirmed');
    await run('2026-06-07', '07:00');
    assert.equal(w.row(id).status, 'confirmed', 'đang giữ cọc thì chờ admin');
    await run('2026-05-30', '07:00');
    assert.equal(w.row(id).status, 'cancelled', 'quá 10 ngày thì hoàn đủ');
    assert.equal(w.row(id).cancelledBy, 'system');
    assert.equal(await w.refunds(id), 60000);
    assert.equal(w.row(old).status, 'confirmed');
  } finally { await w.app.close(); }
});

test('đề xuất đổi giờ: đồng ý giữ xác nhận, từ chối được hoàn đủ', async () => {
  const w = await world();
  try {
    const a = await w.confirmed('2026-06-20', '10:00');
    const b = await w.confirmed('2026-06-21', '10:00');
    for (const id of [a, b]) assert.equal((await w.call('POST', `/bookings/${id}/proposals`, w.provider, { date: '2026-06-25', time: id === a ? '08:30' : '07:00', reason: 'Máy hỏng' })).status, 200);
    const list = (await w.call('GET', '/bookings', w.cust)).data.items;
    const prop = (id) => list.find((x) => x.id === id).proposal.id;
    assert.equal((await w.call('PATCH', `/proposals/${prop(a)}`, w.cust, { accept: true })).status, 200);
    assert.deepEqual([w.row(a).date, w.row(a).time, w.row(a).status], ['2026-06-25', '08:30', 'confirmed']);
    assert.equal((await w.call('PATCH', `/proposals/${prop(b)}`, w.cust, { accept: false })).status, 200);
    assert.equal(w.row(b).status, 'cancelled');
    assert.equal(await w.refunds(b), 60000);
  } finally { await w.app.close(); }
});

test('tại quầy: tra đúng số, tạo khách buộc đổi mật khẩu, lịch xác nhận không cọc, check-in ngay', async () => {
  const w = await world();
  try {
    assert.equal((await w.call('POST', '/provider/counter/lookup', w.provider, { phone: '0970000001' })).data.customer, null);
    const made = await w.call('POST', '/provider/counter/customers', w.provider, { fullName: 'Khách Quầy', phone: '0970000001', email: 'quay@k.test', pet: { name: 'Mực', species: 'dog', sex: 'male', birthDate: '2024-01-01' } });
    assert.equal(made.status, 200, made.message);
    const user = w.state.users.find((u) => u.email === 'quay@k.test');
    assert.equal(user.mustChangePassword, true);
    const res = await w.call('POST', '/provider/counter/bookings', w.provider, { customerId: user.id, petId: made.data.pets[0].id, serviceId: 'k-s', date: '2026-06-10', time: '10:00', healthDeclaration: true, checkInNow: true });
    assert.equal(res.status, 200, res.message);
    const row = w.row(res.data.id);
    assert.deepEqual([row.status, row.source, row.depositVnd, Boolean(row.checkedInAt)], ['confirmed', 'counter', 0, true]);
    assert.equal((await w.call('GET', '/provider/source-report?from=2026-06-01&to=2026-06-30', w.provider)).data.sources[0].source, 'counter');
  } finally { await w.app.close(); }
});

test('khiếu nại vắng mặt: cơ sở trả lời, khách chuyển Admin, hoàn một phần', async () => {
  const w = await world();
  try {
    const id = await w.confirmed('2026-06-20', '10:00');
    Object.assign(w.row(id), { date: '2026-06-10', time: '07:00' });
    assert.equal((await w.call('PATCH', `/bookings/${id}/no-show`, w.provider)).status, 200);
    assert.equal((await w.call('POST', `/bookings/${id}/complaints`, w.cust, { kind: 'no_show', content: 'Tôi có đến' })).status, 200);
    assert.equal((await w.call('POST', `/bookings/${id}/complaints`, w.cust, { kind: 'no_show', content: 'Gửi lần hai' })).status, 409);
    const c = (await w.call('GET', '/complaints', w.cust)).data.items[0];
    assert.equal(c.maxRefundVnd, 60000);
    await w.call('PATCH', `/complaints/${c.id}`, w.provider, { action: 'reply', reply: 'Không thấy khách đến' });
    await w.call('PATCH', `/complaints/${c.id}`, w.cust, { action: 'escalate' });
    assert.equal((await w.call('PATCH', `/complaints/${c.id}`, w.provider, { action: 'resolve', decision: 'keep' })).status, 403);
    assert.equal((await w.call('PATCH', `/complaints/${c.id}`, w.admin, { action: 'resolve', decision: 'partial', refundVnd: 25000 })).status, 200);
    assert.equal(await w.refunds(id), 25000);
  } finally { await w.app.close(); }
});

test('khiếu nại phí: hoàn đủ phí thì tổng tiền giảm, khách không bị ghi nợ', async () => {
  const w = await world();
  try {
    const id = await w.confirmed('2026-06-10', '10:00');
    await w.call('POST', `/bookings/${id}/check-in`, w.provider, {});
    const url = `/bookings/${id}/charges`;
    assert.equal((await w.call('POST', url, w.provider, { category: 'surcharge', description: 'Phụ thu', unitPriceVnd: 50000 })).status, 422);
    assert.equal((await w.call('POST', url, w.provider, { category: 'surcharge', description: 'Phụ thu', unitPriceVnd: 50000, consent: 'in_person' })).status, 200);
    await w.call('PATCH', `/bookings/${id}/complete`, w.provider);
    await w.call('POST', `/bookings/${id}/payments/cash`, w.provider);
    await w.call('POST', `/bookings/${id}/complaints`, w.cust, { kind: 'charge', content: 'Không đồng ý phụ thu' });
    const c = (await w.call('GET', '/complaints', w.cust)).data.items[0];
    await w.call('PATCH', `/complaints/${c.id}`, w.provider, { action: 'reply', reply: 'Đồng ý hoàn', offerVnd: 50000 });
    assert.equal((await w.call('PATCH', `/complaints/${c.id}`, w.cust, { action: 'accept' })).status, 200);
    const sum = (await w.call('GET', `/bookings/${id}/payments`, w.cust)).data;
    assert.equal(sum.totalVnd, 200000);
    assert.equal(sum.outstandingVnd, 0);
    assert.equal(await w.refunds(id), 50000);
  } finally { await w.app.close(); }
});

test('đánh giá: trả lời một lần, bị ẩn thì không tính điểm', async () => {
  const w = await world();
  try {
    const id = await w.confirmed('2026-06-10', '10:00');
    await w.call('POST', `/bookings/${id}/check-in`, w.provider, {});
    await w.call('PATCH', `/bookings/${id}/complete`, w.provider);
    assert.equal((await w.call('POST', `/bookings/${id}/review`, w.cust, { rating: 1, comment: 'Tệ' })).status, 201);
    const r = (await w.call('GET', '/provider/review-replies', w.provider)).data.items[0];
    assert.equal((await w.call('POST', `/provider/reviews/${r.id}/reply`, w.provider, { reply: 'Xin lỗi bạn' })).status, 200);
    assert.equal((await w.call('POST', `/provider/reviews/${r.id}/reply`, w.provider, { reply: 'Lần hai' })).status, 409);
    assert.equal((await w.call('POST', `/admin/reviews/${r.id}/hide`, w.provider, { reason: 'abc' })).status, 403);
    assert.equal((await w.call('POST', `/admin/reviews/${r.id}/hide`, w.admin, { reason: 'Xúc phạm' })).status, 200);
    assert.equal((await w.call('GET', '/provider/reviews', w.provider)).data.items?.length ?? 0, 0);
  } finally { await w.app.close(); }
});

test('lịch bỏ quá 72 giờ: admin quyết vắng mặt thì giữ cọc, không phục vụ thì hoàn đủ', async () => {
  const w = await world();
  try {
    const a = await w.confirmed('2026-06-20', '10:00');
    const b = await w.confirmed('2026-06-21', '10:00');
    const decide = (id, token, decision) => w.call('POST', `/admin/overdue-bookings/${id}/decision`, token, { decision, note: 'Đã gọi xác minh' });
    assert.equal((await decide(a, w.admin, 'no_show')).status, 409, 'chưa quá 72 giờ');
    w.row(a).date = '2026-06-06';
    w.row(b).date = '2026-06-06';
    assert.equal((await w.call('GET', '/admin/overdue-bookings', w.admin)).data.items.length, 2);
    assert.equal((await decide(a, w.provider, 'no_show')).status, 403);
    assert.equal((await decide(a, w.admin, 'no_show')).status, 200);
    assert.equal(w.row(a).status, 'no_show');
    assert.equal(await w.refunds(a), 0);
    assert.equal((await decide(b, w.admin, 'refund')).status, 200);
    assert.equal(await w.refunds(b), 60000);
  } finally { await w.app.close(); }
});

test('đã check-in sớm thì hoàn tất được trước giờ hẹn; chưa check-in thì không', async () => {
  const w = await world();
  try {
    const id = await w.confirmed('2026-06-10', '10:45');
    assert.equal((await w.call('PATCH', `/bookings/${id}/complete`, w.provider)).status, 409);
    assert.equal((await w.call('POST', `/bookings/${id}/check-in`, w.provider, {})).status, 200);
    assert.equal((await w.call('PATCH', `/bookings/${id}/complete`, w.provider)).status, 200);
  } finally { await w.app.close(); }
});

test('vắng mặt: đặt lại được đúng ngày giờ đó cho cùng thú cưng', async () => {
  const w = await world();
  try {
    const id = await w.confirmed('2026-06-12', '14:00');
    const again = () => w.call('POST', '/bookings', w.cust, { petId: w.pet.id, serviceId: 'k-s', date: '2026-06-12', time: '14:00', healthDeclaration: true });
    assert.equal((await again()).status, 409);
    w.row(id).status = 'no_show';
    assert.equal((await again()).status, 201);
  } finally { await w.app.close(); }
});
