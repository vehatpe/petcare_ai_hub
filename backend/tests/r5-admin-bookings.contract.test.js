'use strict';

/**
 * R5 Việc 3 — contract giao diện admin-bookings: script THẬT theo <script src> của HTML thật,
 * fetch trỏ về app thật + DB giả (không stub Panel/Pager/Fmt/Api).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { startTestApp } = require('./helpers/harness');
const { openPage, FRONTEND } = require('./helpers/page-dom');

const XSS = '<img src=x onerror=alert(1)>';
const SECRET = 'GHI-CHU-BI-MAT-FE';

async function setup(t) {
  const app = await startTestApp();
  t.after(app.close);
  const admin = await app.loginStaff('admin');
  const customer = await app.registerCustomer({ fullName: 'Khách FE', email: 'khach.fe@example.com', phone: '0987000111' });
  const session = { token: admin.token, user: { id: admin.user.id, role: 'admin', fullName: admin.user.fullName, email: admin.user.email } };
  let n = 0;
  const add = (over = {}) => {
    n += 1;
    const b = {
      id: crypto.randomUUID(), code: `BK-FE${String(n).padStart(6, '0')}`, ownerId: customer.user.id, petId: crypto.randomUUID(),
      serviceId: 'medical-general', serviceName: 'Khám tổng quát', providerId: 'clinic-a', providerName: 'Phòng khám A (Quận 1)',
      petName: 'Bơ', priceVnd: 250000, date: '2026-06-12', time: '09:00', notes: SECRET, healthDeclaration: false, healthNotes: SECRET,
      status: 'pending', vetId: null, cancelledBy: null, cancelReason: null, createdAt: '2026-06-10T03:00:00.000Z', ...over
    };
    app.testHelpers.state.bookings.push(b);
    return b;
  };
  const open = (opts = {}) => openPage(app, { html: 'admin-bookings.html', session, ...opts });
  return { app, admin, session, add, open };
}

const listCalls = (page) => page.getCalls('GET', '/admin/bookings').filter((c) => !/\/admin\/bookings\/[0-9a-f-]{36}/.test(c.url));

test('R5 admin-bookings (giao diện): danh sách, lọc, trống, lỗi, phân trang', async (t) => {
  const { add, open } = await setup(t);
  const a = add({ status: 'confirmed', serviceName: XSS });
  add({ status: 'cancelled', cancelledBy: 'customer', cancelReason: SECRET, date: '2026-06-13' });

  await t.test('tải trang: gọi đúng API, hiện lịch, thoát chuỗi, không lộ ghi chú', async () => {
    const page = await open();
    const first = listCalls(page)[0];
    assert.ok(first, 'không gọi /admin/bookings');
    assert.match(first.url, /page=1/);
    assert.match(first.url, /limit=20/);
    const html = page.el('bookingListContainer').innerHTML;
    assert.ok(html.includes(a.code));
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'chuỗi phải được thoát');
    assert.ok(!html.includes(XSS));
    assert.ok(!html.includes(SECRET));
    assert.equal(page.el('bookingTotal').textContent, '2');
    assert.ok(page.getCalls('GET', '/admin/providers').length >= 1, 'phải nạp danh sách cơ sở cho bộ lọc');
  });

  await t.test('lọc theo trạng thái / cơ sở / ngày / từ khóa: tham số đúng, về trang 1', async () => {
    const page = await open();
    page.el('statusFilter').value = 'confirmed';
    page.el('fromDate').value = '2026-06-01';
    page.el('toDate').value = '2026-06-30';
    page.el('searchInput').value = '  BK-FE  ';
    page.el('filterForm').fire('submit');
    await page.settle();
    const last = listCalls(page).pop();
    assert.match(last.url, /status=confirmed/);
    assert.match(last.url, /from=2026-06-01/);
    assert.match(last.url, /to=2026-06-30/);
    assert.match(last.url, /q=BK-FE(&|$)/);
    assert.match(last.url, /page=1/);
    assert.equal(page.el('bookingTotal').textContent, '1');
  });

  await t.test('ngày bắt đầu sau ngày kết thúc: báo lỗi, KHÔNG gọi API', async () => {
    const page = await open();
    const before = listCalls(page).length;
    page.el('fromDate').value = '2026-07-01';
    page.el('toDate').value = '2026-06-01';
    page.el('filterForm').fire('submit');
    await page.settle();
    assert.match(page.el('filterError').textContent, /Ngày bắt đầu/);
    assert.equal(listCalls(page).length, before);
  });

  await t.test('kết quả trống khi đang lọc: thông báo + hành động xóa bộ lọc, xóa xong tải lại đủ', async () => {
    const page = await open();
    page.el('searchInput').value = 'khong-co-lich-nay';
    page.el('filterForm').fire('submit');
    await page.settle();
    const html = page.el('bookingListContainer').innerHTML;
    assert.match(html, /Không có lịch hẹn nào phù hợp bộ lọc/);
    assert.match(html, /data-action="reset-filters"/);
    page.click('bookingListContainer', 'reset-filters');
    await page.settle();
    assert.equal(page.el('searchInput').value, '');
    assert.equal(page.el('bookingTotal').textContent, '2');
  });

  await t.test('lỗi máy chủ: hiện lỗi trung thực + nút thử lại, không hiện "chưa có lịch hẹn"', async () => {
    const page = await open({
      fetchOverride: async (method, url) => (url.includes('/admin/bookings')
        ? new Response(JSON.stringify({ success: false, message: 'Máy chủ đang bận.' }), { status: 500, headers: { 'content-type': 'application/json' } })
        : null)
    });
    const html = page.el('bookingListContainer').innerHTML;
    assert.match(html, /Máy chủ đang bận\./);
    assert.match(html, /data-panel-retry/);
    assert.doesNotMatch(html, /chưa có lịch hẹn/);
  });

  await t.test('lỗi tải danh sách cơ sở không chặn trang: vẫn có lịch, có gợi ý', async () => {
    const page = await open({
      fetchOverride: async (method, url) => (url.includes('/admin/providers')
        ? new Response(JSON.stringify({ success: false, message: 'lỗi' }), { status: 500, headers: { 'content-type': 'application/json' } })
        : null)
    });
    assert.ok(page.el('bookingListContainer').innerHTML.includes(a.code));
    assert.equal(page.el('providerHint').hidden, false);
  });
});

test('R5 admin-bookings (giao diện): phân trang và chi tiết', async (t) => {
  const { app, admin, add, open } = await setup(t);
  for (let i = 0; i < 24; i += 1) add({ date: `2026-06-${String(1 + i).padStart(2, '0')}` });
  const target = add({ status: 'cancelled', cancelledBy: 'system', cancelReason: 'Lịch chờ xác nhận quá hạn nên hệ thống đã tự hủy.', date: '2026-07-01' });

  await t.test('25 lịch → có phân trang; bấm Sau gọi page=2', async () => {
    const page = await open();
    assert.equal(page.el('pagerWrap').hidden, false);
    assert.match(page.el('pagerWrap').innerHTML, /data-action="page-next"/);
    page.click('pagerWrap', 'page-next', { page: '2' });
    await page.settle();
    assert.match(listCalls(page).pop().url, /page=2/);
  });

  await t.test('xem chi tiết: mở ngăn, gọi API chi tiết, hiện người hủy + lý do hệ thống, ghi AuditLog', async () => {
    const page = await open();
    page.click('bookingListContainer', 'view-booking', { id: target.id });
    await page.settle();
    assert.equal(page.el('detailBackdrop').hidden, false);
    const html = page.el('detailBody').innerHTML;
    assert.ok(html.includes(target.code));
    assert.match(html, /Hệ thống/);
    assert.match(html, /tự hủy/);
    assert.ok(!html.includes(SECRET));
    assert.ok(page.getCalls('GET', `/admin/bookings/${target.id}`).length === 1);
    const logs = app.testHelpers.state.auditLogs.filter((x) => x.action === 'admin_booking_view');
    assert.equal(logs.length, 1);
    assert.equal(logs[0].actorUserId, admin.user.id);
    page.el('detailCloseBtn').fire('click');
    assert.equal(page.el('detailBackdrop').hidden, true);
    assert.equal(page.el('detailBody').innerHTML, '');
  });

  await t.test('chi tiết lỗi: hiện lỗi + thử lại, không để trống im lặng', async () => {
    const page = await open({
      fetchOverride: async (method, url) => (new RegExp(`/admin/bookings/${target.id}`).test(url)
        ? new Response(JSON.stringify({ success: false, message: 'Không tìm thấy lịch hẹn.' }), { status: 404, headers: { 'content-type': 'application/json' } })
        : null)
    });
    page.click('bookingListContainer', 'view-booking', { id: target.id });
    await page.settle();
    assert.match(page.el('detailBody').innerHTML, /Không tìm thấy lịch hẹn\./);
    assert.match(page.el('detailBody').innerHTML, /data-action="retry-detail"/);
  });
});

test('R5 admin-bookings: menu admin có mục "Lịch hẹn", vai trò khác không có; không style=""', () => {
  const header = fs.readFileSync(path.join(FRONTEND, 'js/components/header.js'), 'utf8');
  const start = header.indexOf('NAV_BY_ROLE');
  const block = header.slice(start, header.indexOf('const esc = Fmt.esc;', start));
  const adminAt = block.indexOf('admin: [');
  assert.ok(adminAt > 0);
  const adminBlock = block.slice(adminAt);
  const others = block.slice(0, adminAt);
  assert.match(adminBlock, /text: 'Lịch hẹn', file: 'admin-bookings\.html'/);
  assert.ok(!others.includes('admin-bookings'), 'vai trò khác không được có mục này');
  const html = fs.readFileSync(path.join(FRONTEND, 'pages/admin-bookings.html'), 'utf8');
  assert.doesNotMatch(html, /\sstyle\s*=/i);
  const js = fs.readFileSync(path.join(FRONTEND, 'js/pages/admin-bookings.js'), 'utf8');
  assert.doesNotMatch(js, /res\.data\b|\.data\?\./);
});
