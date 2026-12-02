'use strict';

/**
 * S32.1 F3 — provider-bookings đọc bộ lọc từ URL: nạp script thật theo <script src> của HTML thật,
 * fetch trỏ về app thật + DB giả. Không tự bơm AuthService/Fmt/Panel giả.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startTestApp } = require('./helpers/harness');

const FRONTEND = path.resolve(__dirname, '..', '..', 'frontend');
const HTML_PATH = path.join(FRONTEND, 'pages', 'provider-bookings.html');
const HTML = fs.readFileSync(HTML_PATH, 'utf8');
const SCRIPT_NAMES_SKIPPED = new Set(['auth-gate.js', 'header.js', 'motion-boot.js', 'motion.js']); // cổng/ header có test riêng

function scriptsOf(html) {
  const out = [];
  const re = /<script\s+src="([^"]+)"/g;
  let m;
  while ((m = re.exec(html))) out.push(path.resolve(path.dirname(HTML_PATH), m[1]));
  return out;
}

function makeEl(id) {
  const listeners = new Map();
  const el = {
    id, hidden: false, dataset: {}, className: '', value: '', attributes: {}, _html: '', _text: '',
    style: { setProperty() {} },
    get innerHTML() { return this._html; },
    set innerHTML(v) { this._html = String(v ?? ''); this._text = this._html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(); },
    get textContent() { return this._text; },
    set textContent(v) { this._text = String(v ?? ''); this._html = this._text; },
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return this.attributes[k] ?? null; },
    removeAttribute(k) { delete this.attributes[k]; },
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, []); listeners.get(t).push(fn); },
    fire(t) { for (const fn of listeners.get(t) || []) fn({ type: t, target: el, preventDefault() {} }); },
    querySelector(sel) {
      if (sel === '[data-panel-retry]' && this._html.includes('data-panel-retry')) {
        if (!this._retry) this._retry = makeEl('retry');
        return this._retry;
      }
      return null;
    },
    querySelectorAll() { return []; },
    closest() { return null; }, focus() {}, remove() {}, appendChild(c) { return c; }
  };
  return el;
}

function openPage(app, { token, user }, search, handler) {
  const elements = new Map();
  const dl = [];
  const document = {
    documentElement: { classList: { add() {}, remove() {} }, dataset: {}, style: { setProperty() {} } },
    body: Object.assign(makeEl('body'), { hasAttribute: () => false, getAttribute: (k) => (k === 'data-page-auth' ? 'provider' : null) }),
    getElementById(id) {
      if (!elements.has(id)) { const e = makeEl(id); e.hidden = new RegExp(`<[^>]*id="${id}"[^>]*\\bhidden\\b`).test(HTML); elements.set(id, e); }
      return elements.get(id);
    },
    querySelector() { return null; }, querySelectorAll() { return []; },
    createElement() { return makeEl(''); },
    addEventListener(t, fn) { if (t === 'DOMContentLoaded') dl.push(fn); }
  };
  const statuses = ['', 'pending', 'confirmed', 'completed', 'cancelled', 'no_show'];
  const tabs = statuses.map((v) => { const t = makeEl('tab'); t.dataset.status = v; t.setAttribute('aria-selected', v === '' ? 'true' : 'false'); t.className = v === '' ? 'btn btn-sm btn-primary' : 'btn btn-sm btn-outline'; return t; });
  const tabsEl = document.getElementById('statusTabs');
  tabsEl.querySelector = (sel) => { const m = /\[data-status="([^"]*)"\]/.exec(sel); return m ? tabs.find((t) => t.dataset.status === m[1]) || null : null; };
  tabsEl.querySelectorAll = () => tabs;
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    const apiPath = String(url).replace(/^https?:\/\/[^/]+/, '').replace('/api/v1', '');
    calls.push(apiPath);
    if (handler) { const h = await handler(apiPath); if (h) return h; }
    const r = await app.call(opts.method || 'GET', apiPath, { token, body: opts.body ? JSON.parse(opts.body) : undefined });
    return { ok: r.status < 300, status: r.status, json: async () => r.body };
  };
  const location = { protocol: 'http:', hostname: 'localhost', port: '3000', pathname: '/pages/provider-bookings.html', search, href: 'http://localhost:3000/pages/provider-bookings.html', assign() {}, replace() {} };
  const ctx = vm.createContext({
    document, location, URL, URLSearchParams, setTimeout, clearTimeout, console,
    sessionStorage: { getItem: (k) => (k === 'petcare_session' ? JSON.stringify({ token, user }) : null), setItem() {}, removeItem() {} },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    addEventListener() {}, removeEventListener() {}, history: { replaceState() {} },
    CustomEvent: function CustomEvent(n, o) { this.type = n; this.detail = o && o.detail; },
    MutationObserver: class { observe() {} disconnect() {} },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    requestAnimationFrame: (cb) => setTimeout(cb, 0),
    fetch: fetchImpl
  });
  ctx.window = ctx;
  ctx.location = location;
  for (const p of scriptsOf(HTML)) {
    if (SCRIPT_NAMES_SKIPPED.has(path.basename(p))) continue;
    vm.runInContext(fs.readFileSync(p, 'utf8'), ctx, { filename: p });
  }
  return {
    el: (id) => document.getElementById(id), calls, tabs,
    async boot() { for (const fn of dl) fn({}); await new Promise((r) => setTimeout(r, 60)); }
  };
}


async function makeProvider(app, admin) {
  const reg = await app.call('POST', '/auth/register', { body: {
    role: 'provider', fullName: 'Chủ Lọc', email: 'filter@clinic.vn', phone: '0916000010', password: 'Password123!',
    orgName: 'Phòng Khám Lọc', orgType: 'clinic', orgArea: 'Quận 1, TP.HCM' } });
  await app.call('POST', `/admin/users/${reg.data.user.id}/approve`, { token: admin.token });
  const login = await app.call('POST', '/auth/login', { body: { identifier: 'filter@clinic.vn', password: 'Password123!' } });
  return { token: login.data.token, user: login.data.user };
}

test('S32.1 F3: provider-bookings đọc status/date/from/to từ URL', async (t) => {
  const app = await startTestApp();
  t.after(app.close);
  const admin = await app.loginStaff('admin');
  const P = await makeProvider(app, admin);
  const today = new Date().toISOString().slice(0, 10);
  const bookingCalls = (page) => page.calls.filter((c) => c.startsWith('/provider/bookings'));
  const activeTab = (page) => page.tabs.filter((x) => x.attributes['aria-selected'] === 'true').map((x) => x.dataset.status);
  const open = async (search, handler) => { const page = openPage(app, P, search, handler); await page.boot(); return page; };

  await t.test('không có tham số: mặc định hôm nay, đúng 1 GET danh sách', async () => {
    const page = await open('');
    assert.equal(bookingCalls(page).length, 1);
    assert.equal(page.el('filterFromDate').value, page.el('filterToDate').value);
    assert.ok(bookingCalls(page)[0].includes('from=') && bookingCalls(page)[0].includes('to='));
    assert.deepEqual(activeTab(page), ['']);
  });

  await t.test('?date=D&status=pending → ô lọc + tab + request đầu tiên đúng, chỉ 1 GET', async () => {
    const page = await open('?date=2026-06-12&status=pending');
    assert.equal(page.el('filterFromDate').value, '2026-06-12');
    assert.equal(page.el('filterToDate').value, '2026-06-12');
    assert.deepEqual(activeTab(page), ['pending']);
    const calls = bookingCalls(page);
    assert.equal(calls.length, 1, 'chỉ 1 lần GET khi tải');
    assert.match(calls[0], /status=pending/);
    assert.match(calls[0], /from=2026-06-12/);
    assert.match(calls[0], /to=2026-06-12/);
  });

  await t.test('?status=pending&to=D → không đặt from mặc định (tránh from > to)', async () => {
    const page = await open('?status=pending&to=2026-06-09');
    assert.equal(page.el('filterFromDate').value, '');
    assert.equal(page.el('filterToDate').value, '2026-06-09');
    const calls = bookingCalls(page);
    assert.equal(calls.length, 1);
    assert.ok(!/from=/.test(calls[0]));
    assert.match(calls[0], /to=2026-06-09/);
  });

  await t.test('?status=confirmed một mình → mọi ngày (ô ngày trống)', async () => {
    const page = await open('?status=confirmed');
    assert.equal(page.el('filterFromDate').value, '');
    assert.equal(page.el('filterToDate').value, '');
    assert.deepEqual(activeTab(page), ['confirmed']);
  });

  await t.test('?status=pending&from=D (link "từ hôm nay" của Tổng quan)', async () => {
    const page = await open(`?status=pending&from=${today}`);
    assert.equal(page.el('filterFromDate').value, today);
    assert.equal(page.el('filterToDate').value, '');
    assert.match(bookingCalls(page)[0], new RegExp(`from=${today}`));
  });

  await t.test('giá trị lạ bị bỏ qua im lặng: status=hack, date=abc, to=2026-02-31', async () => {
    const page = await open('?status=hack&date=abc&to=2026-02-31');
    assert.deepEqual(activeTab(page), ['']);
    assert.equal(page.el('filterFromDate').value, page.el('filterToDate').value);
    assert.ok(page.el('filterFromDate').value, 'rơi về mặc định hôm nay');
    const calls = bookingCalls(page);
    assert.equal(calls.length, 1);
    assert.ok(!/status=hack/.test(calls[0]) && !/abc/.test(calls[0]));
    assert.ok(page.el('providerBookingList')._html.length > 0, 'trang vẫn hiển thị, không lỗi');
  });

  await t.test('date hợp lệ + to hợp lệ: date thắng (from=to=date)', async () => {
    const page = await open('?date=2026-06-12&to=2026-06-30');
    assert.equal(page.el('filterFromDate').value, '2026-06-12');
    assert.equal(page.el('filterToDate').value, '2026-06-12');
  });

  await t.test('S36.1: loài hiện tiếng Việt và dòng khách không có "·" treo khi thiếu SĐT', async () => {
    const page = await open('', async (apiPath) => {
      if (apiPath.startsWith('/provider/bookings')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              items: [{
                id: 'b-s36-1',
                code: 'BK-S361',
                status: 'pending',
                date: '2026-06-12',
                time: '09:00',
                serviceName: 'Khám tổng quát',
                priceVnd: 200000,
                petName: 'Milo',
                petSpecies: 'dog',
                customerName: 'Nguyễn Văn A',
                customerPhone: null
              }],
              summary: { total: 1, pending: 1, confirmed: 0, completed: 0, cancelled: 0, noShow: 0 },
              pagination: { page: 1, limit: 20, total: 1, totalPages: 1 }
            }
          })
        };
      }
      return null;
    });
    const html = page.el('providerBookingList')._html;
    assert.match(html, /Chó/, 'provider-bookings phải hiển thị loài tiếng Việt');
    assert.ok(!/\bdog\b/.test(html), 'provider-bookings không được hiển thị "dog" thô');
    assert.ok(!/Nguyễn Văn A\s*·/.test(html), 'không được có dấu "·" treo sau tên khách khi thiếu SĐT');
  });
});
