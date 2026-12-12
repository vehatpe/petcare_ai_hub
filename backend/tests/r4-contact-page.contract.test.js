'use strict';

/**
 * R4 — Contract frontend: "Gọi cơ sở" trên thẻ lịch sát giờ (customer-dashboard.html).
 * Script THẬT + app thật + DB giả (không giả Fmt/Panel/Api/Toast). SQL thật do smoke-bookings.js kiểm.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startTestApp } = require('./helpers/harness');
const { openPage, FRONTEND } = require('./helpers/page-dom');

const NOW = new Date('2026-06-10T03:00:00.000Z'); // 10:00 giờ VN
const read = (rel) => fs.readFileSync(path.join(FRONTEND, rel), 'utf8');

test('R4 (a) tĩnh: tel: chỉ được tạo trong callHtml với regex chặt; không style=/console./inline handler', () => {
  const panel = read('js/pages/booking-transfer-panel.js');
  const dash = read('js/pages/dashboard-customer.js');
  assert.match(panel, /const TEL_RE = \/\^\\\+\?\\d\{8,15\}\$\/;/);
  assert.equal((panel.match(/href="tel:/g) || []).length, 1, 'đúng một nơi tạo href tel:');
  assert.ok(!/tel:/.test(dash), 'dashboard-customer.js không tự dựng href tel:');
  for (const [name, src] of [['panel', panel], ['dashboard', dash]]) {
    assert.ok(!/\sstyle="/.test(src), `${name}: không style=""`);
    assert.ok(!/console\.(log|error|warn)/.test(src), `${name}: không console.*`);
    assert.ok(!/\son(click|change|input|submit)=/i.test(src), `${name}: không inline handler`);
    assert.ok(!/res\.data|\.data\?\./.test(src), `${name}: không res.data`);
  }
});

test('R4 (b) thẻ lịch confirmed sát giờ: hiện "Gọi cơ sở" kèm liên kết chỉ khi số hợp lệ; số lạ chỉ là chữ đã escape', async (t) => {
  const app = await startTestApp({ now: NOW.toISOString() });
  t.after(() => app.close());
  const { state } = app.testHelpers;
  const phones = { 'p-ok': '0281234567', 'p-intl': '+84281234567', 'p-js': 'javascript:alert(1)', 'p-sp': '0912 345 678', 'p-xss': '<img src=x onerror=alert(1)>', 'p-none': null };
  const mkSvc = (id, providerId) => ({ id, providerId, category: 'medical', categoryLabel: 'Khám & điều trị', name: `Khám ${id}`, priceVnd: 100000, unit: 'lượt', slotCapacity: 5, isSample: false, active: true });
  for (const [id, phone] of Object.entries(phones)) {
    state.providers.push({ id, name: `Cơ sở ${id}`, area: 'Quận 1', type: 'clinic', isActive: true, isSample: false, phone });
    state.services.push(mkSvc(`sv-${id}`, id));
  }
  const c = await app.registerCustomer();
  const pet = await app.createPet(c.token);
  let i = 0;
  for (const id of Object.keys(phones)) {
    i += 1;
    const r = await app.call('POST', '/bookings', { token: c.token, body: { petId: pet.id, serviceId: `sv-${id}`, date: `2026-07-${String(i).padStart(2, '0')}`, time: '08:30' } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    Object.assign(state.bookings.find((b) => b.id === r.data.id), { status: 'confirmed', date: '2026-06-10', time: '11:00', confirmedAt: NOW.toISOString() }); // còn 60 phút < cửa sổ hủy
  }
  const page = await openPage(app, { html: 'customer-dashboard.html', session: { token: c.token, user: c.user }, now: NOW });
  const html = page.el('bookingList').innerHTML;
  assert.equal((html.match(/Lịch sát giờ hẹn, vui lòng liên hệ cơ sở/g) || []).length, 6, 'dòng cũ giữ nguyên ở cả 6 thẻ');
  assert.match(html, /Gọi cơ sở: <a href="tel:0281234567">0281234567<\/a>/);
  assert.match(html, /Gọi cơ sở: <a href="tel:\+84281234567">\+84281234567<\/a>/);
  assert.equal((html.match(/href="tel:/g) || []).length, 2, 'chỉ hai số hợp lệ thành liên kết');
  assert.ok(!html.includes('tel:javascript'));
  assert.match(html, /Gọi cơ sở: javascript:alert\(1\)(?!<a)/);
  assert.match(html, /Gọi cơ sở: 0912 345 678/);
  assert.ok(!html.includes('<img src=x'), 'chuỗi lạ được escape');
  assert.equal((html.match(/Gọi cơ sở/g) || []).length, 5, 'cơ sở không có số thì không có dòng gọi');
});
