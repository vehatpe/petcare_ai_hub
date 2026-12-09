'use strict';

/** S33 Việc 6 — Hợp đồng FE cho vet-dashboard.html, vet-bookings.html URL/recordFilter và điều hướng vet. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const FRONTEND_DIR = path.resolve(__dirname, '../../frontend');
const PAGES_DIR = path.join(FRONTEND_DIR, 'pages');

function extractPageScripts(htmlFile) {
  const html = fs.readFileSync(htmlFile, 'utf8');
  const dir = path.dirname(htmlFile);
  const out = [];
  const re = /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const src = m[1];
    if (/^https?:\/\//i.test(src) || src.startsWith('//') || src.includes('motion')) continue;
    out.push(path.resolve(dir, src.split('?')[0]));
  }
  return out;
}

function makeEl(id, tag = 'div') {
  const listeners = new Map();
  const classes = new Set();
  return {
    id, tagName: tag.toUpperCase(), innerHTML: '', textContent: '', value: '', hidden: false,
    dataset: {}, children: [],
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, f) => (f === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (f ? classes.add(c) : classes.delete(c))),
      contains: (c) => classes.has(c)
    },
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    dispatchEvent: (ev) => {
      for (const fn of (listeners.get(ev.type) || [])) fn(ev);
    },
    attrs: {},
    setAttribute(n, v) { this.attrs[n] = String(v); },
    getAttribute(n) { return n in this.attrs ? this.attrs[n] : null; },
    removeAttribute(n) { delete this.attrs[n]; },
    contains: () => false,
    focus: () => {},
    style: {},
    querySelector: (sel) => (String(sel).includes('data-panel-retry') ? makeEl('retry', 'button') : null),
    querySelectorAll: () => [],
    closest: () => null,
    appendChild: (c) => c,
    remove: () => {}
  };
}

function runPage(htmlName, { user, search = '', overviewData, overviewError, bookingsData }) {
  const htmlPath = path.join(PAGES_DIR, htmlName);
  const scripts = extractPageScripts(htmlPath);
  const elements = new Map();
  const ids = [
    'vetDashSubtitle', 'vetLockBanner', 'vetOverviewContainer',
    'vetBookingsList', 'vetFilterForm', 'statusFilter', 'recordFilter',
    'fromDateFilter', 'toDateFilter', 'searchFilter', 'quickTodayBtn', 'quickAllBtn',
    'quickUpcomingBtn', 'quickAwaitingCloseBtn', 'vetListInfo'
  ];
  for (const id of ids) elements.set(id, makeEl(id));
  elements.get('vetLockBanner').hidden = true; // HTML khai báo hidden sẵn
  const navEl = makeEl('mainNav', 'nav');
  const headerSlot = makeEl('headerSlot');
  const footerSlot = makeEl('footerSlot');
  const docListeners = [];
  const clickListeners = [];
  const apiCalls = [];

  const storage = new Map();
  if (user) storage.set('petcare_session', JSON.stringify({ token: 'tok-test', user }));

  const document = {
    body: { dataset: { pageAuth: user?.role || 'vet' }, getAttribute: (n) => (n === 'data-page-auth' ? (user?.role || 'vet') : null), classList: makeEl('body').classList, appendChild: () => {} },
    documentElement: { dataset: {} },
    getElementById: (id) => elements.get(id) || null,
    querySelector: (sel) => {
      if (sel === '.main-nav') return navEl;
      if (sel === '[data-auth-slot="header"]') return headerSlot;
      if (sel === '[data-auth-slot="footer-account"]') return footerSlot;
      return null;
    },
    querySelectorAll: () => [],
    createElement: (tag) => makeEl('dyn', tag),
    addEventListener: (ev, fn) => {
      if (ev === 'DOMContentLoaded') docListeners.push(fn);
      if (ev === 'click') clickListeners.push(fn);
    }
  };

  const ctx = vm.createContext({
    window: null, document, console, URL, URLSearchParams, Intl, Date, Set, Map, JSON, Promise, setTimeout, clearTimeout,
    encodeURIComponent, decodeURIComponent,
    location: { pathname: `/pages/${htmlName}`, search, href: `http://localhost:3000/pages/${htmlName}${search}`, replace: () => {} },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k)
    },
    sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    fetch: async (url) => {
      apiCalls.push(String(url));
      if (String(url).includes('/vet/overview')) {
        if (overviewError) return { ok: false, status: overviewError.status || 500, json: async () => ({ success: false, message: overviewError.message || 'Lỗi' }) };
        return { ok: true, status: 200, json: async () => ({ success: true, data: overviewData }) };
      }
      return { ok: true, status: 200, json: async () => ({ success: true, data: bookingsData || { items: [] }, meta: { page: 1, limit: 20, total: 0, totalPages: 1 } }) };
    }
  });
  ctx.window = ctx;
  ctx.addEventListener = () => {};
  ctx.removeEventListener = () => {};
  ctx.dispatchEvent = () => true;
  ctx.matchMedia = () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} });
  ctx.CustomEvent = class CustomEvent { constructor(type, init) { this.type = type; this.detail = init && init.detail; } };
  ctx.window.location = ctx.location;

  for (const s of scripts) vm.runInContext(fs.readFileSync(s, 'utf8'), ctx, { filename: s });
  for (const fn of docListeners) fn();
  const click = (action) => {
    const btn = makeEl('btn', 'button');
    btn.dataset.action = action;
    btn.closest = (sel) => (sel === '[data-action]' ? btn : null);
    for (const fn of clickListeners) { try { fn({ type: 'click', target: btn }); } catch (_) { /* listener khác của header */ } }
  };
  return { elements, navEl, apiCalls, click };
}

test('S33 Contract: vet-dashboard renders stats, empty states, XSS escape, lock banner & guards', async () => {
  const sampleOverview = {
    today: '2026-12-01',
    vet: { name: 'BS. Minh' },
    facility: { id: 'p1', name: 'Phòng khám PetCare', isActive: true },
    bookings: { today: { pending: 1, confirmed: 2, completed: 0, cancelled: 0, no_show: 0, total: 3 }, upcoming7Days: 4, needsRecord: 2 },
    records: { total: 10, last30Days: 3 },
    upcoming: [
      { id: 'b1', code: 'BK-1', date: '2026-12-01', time: '09:00', status: 'confirmed', serviceName: 'Khám', petName: '<img onerror=alert(1)>', petSpecies: 'dog', hasMedicalRecord: false }
    ]
  };
  const r = runPage('vet-dashboard.html', { user: { id: 'v1', role: 'vet', fullName: 'BS. Minh' }, overviewData: sampleOverview });
  await new Promise((res) => setTimeout(res, 20));
  const html = r.elements.get('vetOverviewContainer').innerHTML;
  assert.match(html, /Hôm nay/);
  // S33.1: nút + số trong thẻ "Cần ghi bệnh án" trỏ tới record=needed (server tự áp ngày), không còn record=none
  assert.match(html, /href="vet-bookings\.html\?record=needed"/);
  assert.ok(!html.includes('record=none'), 'không dùng record=none cho thẻ Cần ghi bệnh án');
  assert.ok(!/record=needed[^"]*to=/.test(html), 'không gắn &to= vào link needed');
  assert.match(html, /vet-booking\.html\?id=b1/);
  assert.ok(!html.includes('<img onerror=alert(1)>'), 'XSS phải được escape');
  assert.equal(r.elements.get('vetLockBanner').hidden, true);
  assert.match(r.navEl.innerHTML, /vet-dashboard\.html.*Tổng quan/);

  // facility = null & needsRecord = 0 & today = 0
  const emptyOv = {
    today: '2026-12-01',
    vet: { name: 'BS. Minh' },
    facility: null,
    bookings: { today: { pending: 0, confirmed: 0, completed: 0, cancelled: 0, no_show: 0, total: 0 }, upcoming7Days: 0, needsRecord: 0 },
    records: { total: 0, last30Days: 0 },
    upcoming: []
  };
  const rEmpty = runPage('vet-dashboard.html', { user: { id: 'v1', role: 'vet', fullName: 'BS. Minh' }, overviewData: emptyOv });
  await new Promise((res) => setTimeout(res, 20));
  assert.match(rEmpty.elements.get('vetDashSubtitle').textContent, /Chưa liên kết cơ sở nào/); // V0: đổi từ "Chưa gắn cơ sở"
  assert.match(rEmpty.elements.get('vetOverviewContainer').innerHTML, /Hôm nay chưa có lịch khám nào/);
  assert.match(rEmpty.elements.get('vetOverviewContainer').innerHTML, /Không có hồ sơ nào đang chờ/);

  // facility.isActive = false -> banner
  const lockedOv = { ...emptyOv, facility: { id: 'p1', name: 'PK', isActive: false } };
  const rLocked = runPage('vet-dashboard.html', { user: { id: 'v1', role: 'vet' }, overviewData: lockedOv });
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(rLocked.elements.get('vetLockBanner').hidden, false);

  // 403 khác khóa -> không hiện lock banner, hiện retry
  const rErr = runPage('vet-dashboard.html', { user: { id: 'v1', role: 'vet' }, overviewError: { status: 403, message: 'Không có quyền' } });
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(rErr.elements.get('vetLockBanner').hidden, true);
  assert.match(rErr.elements.get('vetOverviewContainer').innerHTML, /Thử lại/);

  // mustChangePassword & non-vet -> không gọi API
  const rMcp = runPage('vet-dashboard.html', { user: { id: 'v1', role: 'vet', mustChangePassword: true }, overviewData: sampleOverview });
  assert.equal(rMcp.apiCalls.filter((u) => u.includes('/vet/overview')).length, 0);
  const rCust = runPage('vet-dashboard.html', { user: { id: 'c1', role: 'customer' }, overviewData: sampleOverview });
  assert.equal(rCust.apiCalls.filter((u) => u.includes('/vet/overview')).length, 0);
});

test('S33 Contract: vet-bookings reads URL filters & sends single initial GET', async () => {
  const r = runPage('vet-bookings.html', {
    user: { id: 'v1', role: 'vet', fullName: 'BS. Minh' },
    search: '?record=none&to=2026-12-01&status=bogus'
  });
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(r.elements.get('recordFilter').value, 'none');
  assert.equal(r.elements.get('toDateFilter').value, '2026-12-01');
  assert.equal(r.elements.get('statusFilter').value, '');
  const bookingCalls = r.apiCalls.filter((u) => u.includes('/vet/bookings'));
  assert.equal(bookingCalls.length, 1);
  assert.equal((bookingCalls[0].match(/\?/g) || []).length, 1, 'URL chỉ có một dấu ?');
  assert.match(bookingCalls[0], /record=none/);
  assert.match(bookingCalls[0], /to=2026-12-01/);
});

test('S33.1 Contract: vet-bookings?record=needed chọn đúng bộ lọc, ô ngày trống, một GET', async () => {
  const html = fs.readFileSync(path.join(PAGES_DIR, 'vet-bookings.html'), 'utf8');
  const opts = [...html.matchAll(/<option value="([^"]*)">([^<]*)<\/option>/g)].map((m) => m[1]);
  const iNeeded = opts.indexOf('needed');
  assert.ok(iNeeded > 0, 'có option needed');
  assert.ok(iNeeded < opts.indexOf('none'), 'needed đặt trước "Chưa có bệnh án"');
  assert.match(html, /<option value="needed">Cần ghi bệnh án<\/option>/);

  const r = runPage('vet-bookings.html', {
    user: { id: 'v1', role: 'vet', fullName: 'BS. Minh' },
    search: '?record=needed'
  });
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(r.elements.get('recordFilter').value, 'needed');
  assert.equal(r.elements.get('fromDateFilter').value, '');
  assert.equal(r.elements.get('toDateFilter').value, '');
  const calls = r.apiCalls.filter((u) => u.includes('/vet/bookings'));
  assert.equal(calls.length, 1);
  assert.match(calls[0], /record=needed/);
  assert.ok(!/[?&](from|to)=/.test(calls[0]), 'không gửi from/to');
});

/* ---------- FIX-UX1 Lỗi 2: mặc định "Sắp tới" thay vì chỉ hôm nay ---------- */
const todayVn = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const bookingCalls = (r) => r.apiCalls.filter((u) => u.includes('/vet/bookings'));

test('FIX-UX1 L2: vào trang không tham số → từ hôm nay, KHÔNG giới hạn "đến ngày", nút Sắp tới được chọn', async () => {
  const today = todayVn();
  const r = runPage('vet-bookings.html', { user: { id: 'v1', role: 'vet' } });
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(r.elements.get('fromDateFilter').value, today);
  assert.equal(r.elements.get('toDateFilter').value, '');
  const calls = bookingCalls(r);
  assert.equal(calls.length, 1);
  assert.match(calls[0], new RegExp(`[?&]from=${today}`));
  assert.ok(!/[?&]to=/.test(calls[0]), 'không gửi to=');
  assert.equal(r.elements.get('quickUpcomingBtn').getAttribute('aria-pressed'), 'true');
  assert.equal(r.elements.get('quickTodayBtn').getAttribute('aria-pressed'), 'false');
  assert.equal(r.elements.get('quickAllBtn').getAttribute('aria-pressed'), 'false');
  assert.match(r.elements.get('vetListInfo').textContent, /^Đang hiển thị 0 lịch từ /);
  assert.equal(r.elements.get('vetListInfo').hidden, false);
});

test('FIX-UX1 L2: bấm Hôm nay → từ=đến=hôm nay; Sắp tới → bỏ "đến"; Tất cả → bỏ cả hai', async () => {
  const today = todayVn();
  const r = runPage('vet-bookings.html', { user: { id: 'v1', role: 'vet' } });
  await new Promise((res) => setTimeout(res, 20));
  r.click('filter-today');
  await new Promise((res) => setTimeout(res, 20));
  let last = bookingCalls(r).at(-1);
  assert.match(last, new RegExp(`[?&]from=${today}`));
  assert.match(last, new RegExp(`[?&]to=${today}`));
  assert.equal(r.elements.get('quickTodayBtn').getAttribute('aria-pressed'), 'true');
  assert.equal(r.elements.get('quickUpcomingBtn').getAttribute('aria-pressed'), 'false');
  assert.match(r.elements.get('vetListInfo').textContent, /^Đang hiển thị 0 lịch ngày /);

  r.click('filter-upcoming');
  await new Promise((res) => setTimeout(res, 20));
  last = bookingCalls(r).at(-1);
  assert.ok(!/[?&]to=/.test(last));
  assert.equal(r.elements.get('quickUpcomingBtn').getAttribute('aria-pressed'), 'true');

  r.click('filter-all');
  await new Promise((res) => setTimeout(res, 20));
  last = bookingCalls(r).at(-1);
  assert.ok(!/[?&](from|to)=/.test(last));
  assert.equal(r.elements.get('quickAllBtn').getAttribute('aria-pressed'), 'true');
  assert.match(r.elements.get('vetListInfo').textContent, /ở mọi thời điểm$/);
});

test('FIX-UX1 L2: tham số URL cũ (from/to, date, status, record, awaitingClose) vẫn đúng; ?view=upcoming = mặc định mới', async () => {
  const today = todayVn();
  const a = runPage('vet-bookings.html', { user: { id: 'v1', role: 'vet' }, search: '?from=2026-12-10&to=2026-12-10' });
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(a.elements.get('fromDateFilter').value, '2026-12-10');
  assert.equal(a.elements.get('toDateFilter').value, '2026-12-10');
  assert.equal(a.elements.get('quickTodayBtn').getAttribute('aria-pressed'), 'false');
  assert.match(bookingCalls(a)[0], /from=2026-12-10/);
  assert.match(bookingCalls(a)[0], /to=2026-12-10/);

  const b = runPage('vet-bookings.html', { user: { id: 'v1', role: 'vet' }, search: '?date=2026-12-11' });
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(b.elements.get('fromDateFilter').value, '2026-12-11');
  assert.equal(b.elements.get('toDateFilter').value, '2026-12-11');

  const c = runPage('vet-bookings.html', { user: { id: 'v1', role: 'vet' }, search: '?awaitingClose=1' });
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(c.elements.get('fromDateFilter').value, '');
  assert.match(bookingCalls(c)[0], /awaitingClose=1/);
  assert.ok(!/[?&]from=/.test(bookingCalls(c)[0]));
  assert.equal(c.elements.get('quickAwaitingCloseBtn').getAttribute('aria-pressed'), 'true');
  assert.equal(c.elements.get('quickUpcomingBtn').getAttribute('aria-pressed'), 'false');

  const d = runPage('vet-bookings.html', { user: { id: 'v1', role: 'vet' }, search: '?view=upcoming' });
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(d.elements.get('fromDateFilter').value, today);
  assert.equal(d.elements.get('toDateFilter').value, '');
});

test('FIX-UX1 L2: vet-dashboard "Xem danh sách" mở chế độ Sắp tới (không còn bộ lọc chỉ-hôm-nay)', async () => {
  const ov = {
    today: '2026-12-01', vet: { name: 'BS. Minh' }, facility: { id: 'p1', name: 'PK', isActive: true },
    bookings: { today: { pending: 0, confirmed: 0, completed: 0, cancelled: 0, no_show: 0, total: 0 }, upcoming7Days: 0, needsRecord: 0 },
    records: { total: 0, last30Days: 0 }, upcoming: []
  };
  const r = runPage('vet-dashboard.html', { user: { id: 'v1', role: 'vet' }, overviewData: ov });
  await new Promise((res) => setTimeout(res, 20));
  const html = r.elements.get('vetOverviewContainer').innerHTML;
  assert.match(html, /href="vet-bookings\.html\?view=upcoming"[^>]*>Xem danh sách/);
});
