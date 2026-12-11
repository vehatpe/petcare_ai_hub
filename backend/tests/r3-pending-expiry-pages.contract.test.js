'use strict';

/**
 * R3 Việc 5 — Contract giao diện: hạn xác nhận của lịch `pending` và nhãn "Tự hủy: quá hạn xác nhận".
 * Script THẬT + app thật + DB giả (không giả Fmt/Api/Dialog).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startTestApp } = require('./helpers/harness');
const { makeToken } = require('./helpers/test-harness');
const { openPage, FRONTEND } = require('./helpers/page-dom');
const { todayInTz, addDays } = require('../src/utils/time');

const NOW = new Date('2026-06-10T03:00:00.000Z'); // 10:00 giờ VN

test('R3 (a) tĩnh: hai trang không res.data, không style="", không console.*', () => {
  for (const rel of ['js/pages/dashboard-customer.js', 'js/pages/provider-bookings.js']) {
    const src = fs.readFileSync(path.join(FRONTEND, rel), 'utf8');
    assert.ok(!/res\.data\b/.test(src), `${rel}: không được dùng res.data`);
    assert.ok(!/style="/i.test(src), `${rel}: không được chèn style=""`);
    assert.ok(!/console\./.test(src), `${rel}: không được có console.*`);
    assert.ok(src.includes("cancelledBy === 'system'"), `${rel}: phải xử lý cancelledBy === 'system'`);
    assert.ok(src.includes('expiresAt'), `${rel}: phải đọc expiresAt`);
  }
});

test('R3 (b) khách và cơ sở thấy hạn xác nhận; lịch tự hủy hiện nhãn riêng', async (t) => {
  const app = await startTestApp({ now: NOW.toISOString() });
  t.after(() => app.close());
  const { state } = app.testHelpers;
  const today = todayInTz(NOW, app.config.timezone);
  state.providers.push({ id: 'y-b1', name: 'Chi nhánh Một', area: 'Quận 1', type: 'clinic', isActive: true, isSample: false });
  state.services.push({
    id: 'y-sv', providerId: 'y-b1', category: 'medical', categoryLabel: 'Khám & điều trị', name: 'Khám tổng quát',
    priceVnd: 100000, unit: 'lượt', slotCapacity: 3, isSample: false, active: true
  });
  const prov = { id: 'eeeeeeee-eeee-4eee-8eee-000000000001', role: 'provider', status: 'active', fullName: 'CS Một', email: 'y1@r3.test', phone: '0961000001', providerId: 'y-b1' };
  state.users.push(prov);

  const c = await app.registerCustomer();
  const pet = await app.createPet(c.token);
  const book = async (date, time) => {
    const r = await app.call('POST', '/bookings', { token: c.token, body: { petId: pet.id, serviceId: 'y-sv', date, time } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.data;
  };
  const pending = await book(addDays(today, 5), '09:30');
  const expired = await book(addDays(today, 5), '14:00');
  assert.ok(pending.expiresAt, 'DTO tạo mới có expiresAt');

  // Hệ thống tự hủy một lịch (ghi trực tiếp vào DB giả như expirePending).
  const row = state.bookings.find((b) => b.id === expired.id);
  Object.assign(row, { status: 'cancelled', cancelledBy: 'system', cancelledAt: NOW.toISOString(), cancelReason: 'Quá hạn xác nhận' });

  const session = { token: c.token, user: c.user };
  const dash = await openPage(app, { html: 'customer-dashboard.html', session, now: NOW });
  const html = dash.el('bookingList').innerHTML;
  const cardOf = (code) => html.split('<li class="booking-item').find((x) => x.includes(`Mã ${code}`)) || '';
  const pendingCard = cardOf(pending.code);
  assert.match(pendingCard, /Cơ sở cần xác nhận trước \d{2}\/\d{2} \d{2}:\d{2}</, pendingCard);
  assert.ok(!/Cơ sở cần xác nhận trước \d{2}\/\d{2}\/\d{4}/.test(pendingCard), 'không hiện năm');
  const expiredCard = cardOf(expired.code);
  assert.ok(expiredCard.includes('Tự hủy: quá hạn xác nhận'), expiredCard);
  assert.ok(!expiredCard.includes('Bạn đã hủy'), 'không được ghi là khách tự hủy');
  assert.ok(!expiredCard.includes('Cơ sở đã hủy'));
  assert.ok(!expiredCard.includes('Cơ sở cần xác nhận trước'), 'lịch đã hủy không còn hạn xác nhận');

  const pageProv = await openPage(app, {
    html: 'provider-bookings.html',
    session: { token: makeToken(prov, app.config), user: { id: prov.id, role: 'provider', fullName: prov.fullName, email: prov.email } },
    now: NOW,
    search: `?from=${today}&to=${addDays(today, 20)}`
  });
  const list = pageProv.el('providerBookingList').innerHTML;
  const provCard = (code) => list.split('<li class="pet-row').find((x) => x.includes(`Mã ${code}`)) || '';
  assert.match(provCard(pending.code), /Cơ sở cần xác nhận trước<\/strong> \d{2}\/\d{2} \d{2}:\d{2}/);
  const pe = provCard(expired.code);
  assert.ok(pe.includes('Tự hủy:</strong> quá hạn xác nhận'), pe);
  assert.ok(!pe.includes('Lý do hủy'), 'lý do cố định không in lặp');
});
