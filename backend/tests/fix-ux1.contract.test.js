'use strict';

/**
 * FIX-UX1 — Lỗi 3 (hồ sơ giấy tờ bác sĩ: cập nhật tại chỗ) và Lỗi 4 (lịch hẹn của khách: vá từng thẻ, không chớp).
 * Nạp script THẬT của frontend; chỉ giả phần mạng (Lỗi 4) hoặc dùng app thật + DB giả (Lỗi 3).
 * Kiểm bằng THAM CHIẾU đối tượng DOM (cùng đối tượng = không bị dựng lại).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startTestApp } = require('./helpers/harness');
const { createFakeStorageService } = require('./helpers/fake-storage');
const { openPage, FRONTEND } = require('./helpers/page-dom');
const { openHeaderPage, HEADER_SCRIPTS } = require('./helpers/mini-dom');

const SRC = (f) => fs.readFileSync(path.join(FRONTEND, f), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'ascii');
const pdfFile = () => new File([PDF], 'ban-goc.pdf', { type: 'application/pdf' });
const NOW = new Date('2026-06-10T03:00:00.000Z');

/* =====================  LỖI 3  ===================== */

function find(node, pred) {
  if (!node) return null;
  if (pred(node)) return node;
  for (const k of node._kids || []) { const r = find(k, pred); if (r) return r; }
  return null;
}
const rowOf = (page, type) => (page.el('vetDocsBody')._kids || []).find((k) => k.attributes['data-doc-type'] === type);

async function setupVet() {
  const app = await startTestApp({ now: NOW.toISOString(), storageService: createFakeStorageService() });
  const vet = await app.loginStaff('vet');
  const open = (extra = {}) => openPage(app, { html: 'account.html', session: { token: vet.token, user: vet.user }, now: NOW, ...extra });
  return { app, vet, open };
}
const pick = (page, type) => page.fire('vetDocsCard', 'change', { id: `vdocInput-${type}`, dataset: { docInput: type }, files: [pdfFile()], value: '' });

test('FIX-UX1 L3: tải tệp xong, dòng giấy tờ và ô chọn tệp vẫn là CÙNG đối tượng DOM; dòng khác không bị đụng', async (t) => {
  const { app, open } = await setupVet();
  t.after(() => app.close());
  const page = await open();
  const body = page.el('vetDocsBody');
  const before = {};
  for (const type of ['practice_license', 'degree', 'other']) {
    const li = rowOf(page, type);
    assert.ok(li, `có dòng ${type}`);
    before[type] = { li, input: find(li, (n) => n._tag === 'input'), html: li._kids.map((k) => k.textContent).join('|') };
  }
  const otherSnapshot = { pl: body._kids[0], ot: body._kids[2] };

  pick(page, 'degree');
  await page.settle(500);
  assert.equal(page.getCalls('PUT', '/documents/degree').length, 1);

  assert.equal(rowOf(page, 'degree'), before.degree.li, 'li của loại vừa tải là cùng đối tượng');
  assert.equal(find(rowOf(page, 'degree'), (n) => n._tag === 'input'), before.degree.input, 'ô chọn tệp không bị tạo lại');
  assert.equal(body._kids.length, 3);
  assert.equal(body._kids[0], otherSnapshot.pl);
  assert.equal(body._kids[2], otherSnapshot.ot);
  const degree = rowOf(page, 'degree');
  assert.match(degree._kids[1].textContent, /^Đã tải ngày /);
  assert.equal(find(degree, (n) => n.attributes['data-action'] === 'doc-pick').textContent, 'Thay tệp');
  assert.ok(find(degree, (n) => n.attributes['data-action'] === 'doc-view'), 'xuất hiện nút Xem');
  assert.equal(before.practice_license.li._kids.map((k) => k.textContent).join('|'), before.practice_license.html, 'dòng khác không đổi nội dung');
  assert.deepEqual(page.scrollCalls, [], 'không có lệnh cuộn nào khi cập nhật tại chỗ');
});

test('FIX-UX1 L3: nếu một lần cập nhật làm trang nhảy cuộn thì trả về đúng vị trí cũ (không smooth, không về 0)', async (t) => {
  const { app, open } = await setupVet();
  t.after(() => app.close());
  const page = await open();
  page.win.scrollY = 700;
  const status = page.el('vetDocsStatus');
  const d = Object.getOwnPropertyDescriptor(status, 'innerHTML');
  Object.defineProperty(status, 'innerHTML', { get: d.get, set(v) { d.set.call(this, v); page.win.scrollY = 0; }, configurable: true });
  pick(page, 'degree');
  await page.settle(500);
  assert.ok(page.scrollCalls.length >= 1, 'có khôi phục cuộn');
  for (const [arg] of page.scrollCalls) {
    assert.equal(arg.top, 700);
    assert.equal(arg.behavior, 'instant');
  }
});

test('FIX-UX1 L3: hủy xác nhận thay tệp không đổi DOM và không có PUT', async (t) => {
  const { app, vet, open } = await setupVet();
  t.after(() => app.close());
  const fd = new FormData();
  fd.append('document', new Blob([PDF]), 'x.pdf');
  const r = await fetch(`${app.baseUrl}/vet/profile/documents/degree`, { method: 'PUT', headers: { Authorization: `Bearer ${vet.token}` }, body: fd });
  assert.equal(r.status, 200);
  const page = await open();
  const li = rowOf(page, 'degree');
  const html = page.el('vetDocsBody').innerHTML;
  pick(page, 'degree');
  await page.settle();
  const dlg = page.dialogs[0];
  dlg.fire('click', { target: dlg.querySelector('[data-act="cancel"]') });
  await page.settle(450);
  assert.equal(page.getCalls('PUT', '/documents/degree').length, 0);
  assert.equal(rowOf(page, 'degree'), li);
  assert.equal(page.el('vetDocsBody').innerHTML, html, 'nội dung không đổi');
  assert.deepEqual(page.scrollCalls, []);
});

test('FIX-UX1 L3: luồng giấy tờ không scrollTo(0,…)/reload/focus đầu trang (grep)', () => {
  const src = SRC('js/pages/account-vet.js');
  assert.ok(!/scrollTo\(\s*0\s*,\s*0\s*\)/.test(src));
  assert.ok(!/location\.reload|window\.scroll\(/.test(src));
  assert.ok(!/console\./.test(src) && !/style=/.test(src));
});

test('FIX-UX1 L3: header KHÔNG dựng lại khi chỉ vetProfile đổi; dựng lại khi đổi tên/tài khoản/đăng xuất', () => {
  const user = { id: 'v1', role: 'vet', fullName: 'BS Minh', email: 'v@x.vn', status: 'active', vetProfile: { documents: [] } };
  const p = openHeaderPage({ file: 'account.html', session: { token: 't', user }, scripts: HEADER_SCRIPTS });
  const slot = p.$('[data-auth-slot="header"]');
  const menu = slot.querySelector('.account-menu');
  assert.ok(menu, 'header đã dựng');

  p.win.Api.session.updateUser({ ...user, vetProfile: { documents: [{ type: 'degree', updatedAt: '2026-12-09T00:00:00Z' }] } });
  assert.equal(slot.querySelector('.account-menu'), menu, 'cùng đối tượng DOM: không dựng lại');

  p.win.Api.session.updateUser({ ...user, fullName: 'BS Hoàng' });
  const menu2 = slot.querySelector('.account-menu');
  assert.notEqual(menu2, menu, 'đổi tên hiển thị → dựng lại');
  assert.match(menu2.textContent, /Hoàng/);

  p.win.Api.session.updateUser({ ...user, fullName: 'BS Hoàng', mustChangePassword: true });
  assert.notEqual(slot.querySelector('.account-menu'), menu2, 'cờ mustChangePassword đổi → dựng lại');

  p.win.Api.session.clear();
  assert.equal(slot.querySelector('.account-menu'), null, 'đăng xuất → dựng lại (khách)');
});

/* =====================  LỖI 4  ===================== */

const CUSTOMER = { id: 'c1', role: 'customer', fullName: 'An Nguyễn', email: 'an@x.vn' };
const mkBooking = (n, over = {}) => ({
  id: `bk-${n}`, code: `BK-${n}`, status: 'pending', date: '2026-12-2' + n, time: '09:00', serviceName: `Dịch vụ ${n}`,
  petName: 'Miu', providerName: 'Cơ sở A', priceVnd: 100000, cancelWindowHours: 2, ...over
});
const SCRIPTS_CUSTOMER = [
  'js/utils/format.js', 'js/components/rating.js', 'js/components/toast.js', 'js/components/panel.js', 'js/components/dialog.js',
  'js/config/api.config.js', 'js/services/auth.service.js', 'js/services/pet.service.js', 'js/services/catalog.service.js',
  'js/services/booking.service.js', 'js/services/booking-transfer.service.js', 'js/services/review.service.js',
  'js/services/dashboard.service.js', 'js/pages/booking-transfer-panel.js', 'js/pages/dashboard-customer.js'
];
const SHELL_CUSTOMER = `
  <main>
    <h1 id="greeting"></h1><a id="newBookingBtn" href="booking.html"></a>
    <div id="todayStrip"></div><div id="petList"></div><div id="bookingList"></div>
  </main>`;
const jsonRes = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function openCustomer({ bookings = [mkBooking(1), mkBooking(2), mkBooking(3)], total, extra } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url, 'http://127.0.0.1:3000');
    const method = (init.method || 'GET').toUpperCase();
    calls.push({ method, path: u.pathname + u.search });
    if (extra) { const r = extra(method, u.pathname, u); if (r) return r; }
    if (u.pathname.endsWith('/dashboard/customer')) {
      return jsonRes(200, { success: true, data: { petCount: 1, bookings: { next: null, upcomingCount: bookings.length, total: bookings.length }, vaccines: { nextDue: null, overdueCount: 0, dueSoonCount: 0 }, nextVisits: [] } });
    }
    if (u.pathname.endsWith('/pets')) return jsonRes(200, { success: true, data: [] });
    if (method === 'GET' && u.pathname.endsWith('/bookings')) {
      return jsonRes(200, { success: true, data: { items: bookings }, meta: { page: 1, limit: 20, total: total ?? bookings.length, totalPages: 1 } });
    }
    if (u.pathname.endsWith('/transfer-options')) return jsonRes(200, { success: true, data: { transferable: false, reason: 'no_branches', branches: [] } });
    return jsonRes(404, { success: false, message: 'không có' });
  };
  const p = openHeaderPage({ file: 'customer-dashboard.html', session: { token: 't', user: CUSTOMER }, scripts: SCRIPTS_CUSTOMER, shell: SHELL_CUSTOMER, fetchImpl });
  for (const fn of p.docListeners.get('DOMContentLoaded') || []) fn({ type: 'DOMContentLoaded' });
  await sleep(120);
  const lis = () => p.$$('li[data-booking-id]');
  const li = (n) => lis().find((x) => x.getAttribute('data-booking-id') === `bk-${n}`);
  return { p, calls, lis, li, ul: () => p.$('ul.booking-list') };
}

test('FIX-UX1 L4: dựng lần đầu có data-booking-id, hiệu ứng stagger chỉ ở lần nạp đầu', async () => {
  const c = await openCustomer();
  assert.equal(c.lis().length, 3);
  assert.ok(c.ul().hasAttribute('data-reveal-group'));
  assert.equal(c.lis().some((x) => x.hasAttribute('data-no-reveal')), false, 'lần đầu: để motion chạy hiệu ứng');
});

test('FIX-UX1 L4: mở/đóng bảng chuyển chi nhánh chỉ chạm phần bảng của thẻ đó; ul và mọi li là CÙNG đối tượng; focus về nút mở', async () => {
  const c = await openCustomer();
  const ul = c.ul();
  const refs = [1, 2, 3].map((n) => c.li(n));
  const openBtn = (n) => c.li(n).querySelector('[data-action="xfer-open"]');
  const host = (n) => c.li(n).querySelector('[data-xfer-host]');

  c.p.click(openBtn(2));
  await sleep(60);
  assert.equal(c.ul(), ul);
  [1, 2, 3].forEach((n, i) => assert.equal(c.li(n), refs[i], `li ${n} không bị dựng lại`));
  assert.ok(host(2).innerHTML.includes('xfer-panel'), 'bảng hiện trong thẻ 2');
  assert.equal(host(1).innerHTML, '');
  assert.equal(openBtn(2).hidden, true, 'nút mở ẩn khi bảng mở');
  assert.equal(openBtn(1).hidden, false);
  assert.ok(c.calls.some((x) => x.path.includes('/bookings/bk-2/transfer-options')));

  // Mở bảng của thẻ 1 → bảng thẻ 2 đóng, vẫn không dựng lại thẻ nào.
  c.p.click(openBtn(1));
  await sleep(60);
  [1, 2, 3].forEach((n, i) => assert.equal(c.li(n), refs[i]));
  assert.equal(host(2).innerHTML, '');
  assert.equal(openBtn(2).hidden, false);
  assert.ok(host(1).innerHTML.includes('xfer-panel'));

  // Đóng → focus về nút "Chuyển chi nhánh" của chính thẻ đó.
  c.p.click(c.li(1).querySelector('[data-action="xfer-close"]'));
  await sleep(30);
  assert.equal(c.ul(), ul);
  [1, 2, 3].forEach((n, i) => assert.equal(c.li(n), refs[i]));
  assert.equal(host(1).innerHTML, '');
  assert.equal(openBtn(1).hidden, false);
  assert.equal(c.p.doc.activeElement, openBtn(1));
  assert.equal(c.calls.filter((x) => x.method === 'GET' && x.path.split('?')[0].endsWith('/bookings')).length, 1, 'không tải lại danh sách');
});

test('FIX-UX1 L4: hủy lịch chỉ thay đúng thẻ đó (thẻ mới không chạy lại hiệu ứng), không tải lại cả danh sách', async () => {
  const c = await openCustomer({
    extra: (method, p) => (method === 'PATCH' && p.endsWith('/bk-2/cancel')
      ? jsonRes(200, { success: true, data: { id: 'bk-2', status: 'cancelled', cancelledBy: 'customer', cancelReason: 'Bận' }, message: 'ok' })
      : null)
  });
  const ul = c.ul();
  const [l1, l2, l3] = [1, 2, 3].map((n) => c.li(n));
  const cancelBtn = l2.querySelector('[data-cancel-booking]');
  c.p.click(cancelBtn);
  await sleep(10);
  const backdrop = c.p.$('.dialog-backdrop');
  assert.ok(backdrop, 'hộp xác nhận hủy mở');
  backdrop.querySelector('#cancelReasonInput').value = 'Bận';
  c.p.click(backdrop.querySelector('[data-modal-confirm]'));
  await sleep(150);

  assert.equal(c.ul(), ul);
  assert.equal(c.li(1), l1);
  assert.equal(c.li(3), l3);
  assert.notEqual(c.li(2), l2, 'thẻ bị hủy được thay');
  assert.ok(c.li(2).hasAttribute('data-no-reveal'), 'thẻ mới không chạy lại hiệu ứng hiện dần');
  assert.ok(c.li(2).classList.contains('is-cancelled'));
  assert.equal(c.calls.filter((x) => x.method === 'GET' && x.path.split('?')[0].endsWith('/bookings')).length, 1, 'không GET lại cả danh sách');
  assert.ok(c.calls.some((x) => x.method === 'GET' && x.path.split('?')[0].endsWith('/dashboard/customer')), 'dải "tiếp theo" được làm mới');
});

test('FIX-UX1 L4: "Lịch hẹn tiếp theo" giữ nội dung cũ khi làm mới (không hiện "Đang tổng hợp…")', () => {
  const src = SRC('js/pages/dashboard-customer.js');
  assert.match(src, /onTransferred: \(\) => refreshToday\(\)/);
  const fn = src.slice(src.indexOf('async function refreshToday'), src.indexOf('async function refreshToday') + 300);
  assert.ok(!fn.includes('Panel.load') && !fn.includes('Đang tổng hợp'));
});

test('FIX-UX1 L4: "Tải thêm" nối thẻ mới vào ul đang có; thẻ cũ đứng yên, thẻ mới không chạy hiệu ứng', async () => {
  const page2 = [mkBooking(4), mkBooking(5)];
  const c = await openCustomer({
    bookings: [mkBooking(1), mkBooking(2), mkBooking(3)], total: 5,
    extra: (method, p, u) => (method === 'GET' && p.endsWith('/bookings') && u.searchParams.get('page') === '2'
      ? jsonRes(200, { success: true, data: { items: page2 }, meta: { page: 2, limit: 20, total: 5, totalPages: 1 } })
      : null)
  });
  const ul = c.ul();
  const refs = [1, 2, 3].map((n) => c.li(n));
  c.p.click(c.p.$('[data-action="load-more-bookings"]'));
  await sleep(100);
  assert.equal(c.ul(), ul);
  [1, 2, 3].forEach((n, i) => assert.equal(c.li(n), refs[i]));
  assert.equal(c.lis().length, 5);
  assert.ok(c.li(4).hasAttribute('data-no-reveal') && c.li(5).hasAttribute('data-no-reveal'));
  assert.equal(c.p.$('[data-action="load-more-bookings"]'), null, 'hết trang: nút biến mất');
});

test('FIX-UX1 L4: motion.js bỏ qua phần tử data-no-reveal, vẫn animate phần tử còn lại', () => {
  const shell = '<main><ul data-reveal-group><li id="a">1</li><li id="b" data-no-reveal>2</li></ul></main>';
  const p = openHeaderPage({ file: 'x.html', scripts: ['js/components/motion.js'], shell });
  const a = p.$('#a');
  const b = p.$('#b');
  assert.ok(a.classList.contains('reveal-on-scroll') && a.classList.contains('stagger-1'), 'phần tử thường có hiệu ứng');
  assert.equal(b.classList.contains('reveal-on-scroll'), false, 'data-no-reveal: không gắn lớp hiệu ứng');
  assert.equal(b.className.includes('stagger'), false);
});
