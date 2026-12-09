'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startTestApp } = require('./helpers/harness');
const { openPage } = require('./helpers/page-dom');

const ROOT = path.resolve(__dirname, '../..');

test('S41-FE: booking-flow chỉ hiện khai báo sức khỏe cho grooming/hotel, thoát HTML, gửi payload đúng', async (t) => {
  const html = fs.readFileSync(path.join(ROOT, 'frontend/pages/booking.html'), 'utf8');
  for (const id of ['healthScreeningBox', 'hscrVaccines', 'hscrOverdueWarn', 'healthDeclarationInput', 'healthNotesInput', 'healthDeclarationError']) {
    assert.ok(html.includes(`id="${id}"`), `thiếu #${id}`);
  }
  assert.match(html, /id="healthScreeningBox"[^>]*\shidden/, 'khối khai báo ẩn mặc định');
  assert.match(html, /id="healthNotesInput"[^>]*maxlength="500"/);

  const src = fs.readFileSync(path.join(ROOT, 'frontend/js/pages/booking-flow.js'), 'utf8');
  assert.match(src, /service\.category === 'grooming' \|\| service\.category === 'hotel'/);
  assert.match(src, /hscrBox\.hidden = !needHealth/);
  assert.match(src, /if \(needHealth\) \{\s*payload\.healthDeclaration = true;/);
  assert.match(src, /\$\{esc\(v\.vaccineName\)\}/, 'tên vaccine phải được escape');
  assert.ok(!/console\./.test(src) && !/style=/.test(src));

  // Nạp script thật của trang: không lỗi khi khởi động.
  const app = await startTestApp({ now: '2026-06-10T03:00:00.000Z' });
  t.after(() => app.close());
  const cust = await app.registerCustomer();
  const page = await openPage(app, {
    html: 'booking.html',
    session: { token: cust.token, user: { id: cust.user.id, role: 'customer', fullName: 'Khách', email: 'k@x.vn' } },
    now: new Date('2026-06-10T03:00:00.000Z')
  });
  assert.ok(page.getCalls('GET', '/pets').length >= 1, 'trang tải danh sách thú cưng');
  assert.equal(page.getCalls('GET', '/health-records').length, 0, 'chưa chọn dịch vụ thì chưa tải tiêm chủng');
});

test('S41-FE: provider-bookings has quickNeedsReassignBtn and vet-booking has nextVisitDate input', () => {
  const pbHtml = fs.readFileSync(path.join(ROOT, 'frontend/pages/provider-bookings.html'), 'utf8');
  assert.match(pbHtml, /id="quickNeedsReassignBtn"/);
  const pbJs = fs.readFileSync(path.join(ROOT, 'frontend/js/pages/provider-bookings.js'), 'utf8');
  assert.match(pbJs, /health-screening/);
  assert.match(pbJs, /needsReassign/);
  const vbJs = fs.readFileSync(path.join(ROOT, 'frontend/js/pages/vet-booking.js'), 'utf8');
  assert.match(vbJs, /mr_nextVisitDate/);
  const dcJs = fs.readFileSync(path.join(ROOT, 'frontend/js/pages/dashboard-customer.js'), 'utf8');
  assert.match(dcJs, /nextVisits/);
  const hrJs = fs.readFileSync(path.join(ROOT, 'frontend/js/pages/health-records.js'), 'utf8');
  assert.match(hrJs, /nextVisitDate/);
});
