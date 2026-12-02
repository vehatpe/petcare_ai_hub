'use strict';

/**
 * S35 Việc 4 — Contract trang booking.html:
 * hiển thị reason của slots (closed, day_off, past, full, thiếu reason) và tải lại slots sau 409.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startTestApp } = require('./helpers/harness');

const FRONTEND = path.resolve(__dirname, '..', '..', 'frontend');
const HTML_PATH = path.join(FRONTEND, 'pages', 'booking.html');
const HTML = fs.readFileSync(HTML_PATH, 'utf8');
const SCRIPT_NAMES_SKIPPED = new Set(['auth-gate.js', 'header.js', 'motion-boot.js', 'motion.js']);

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
    id, hidden: false, disabled: false, dataset: {}, className: '', value: '', attributes: {}, _html: '', _text: '',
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
    fire(t, ev = {}) {
      const event = { type: t, target: ev.target || el, preventDefault() {}, ...ev };
      for (const fn of listeners.get(t) || []) fn(event);
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    closest() { return null; },
    focus() {}, remove() {}, appendChild(c) { return c; }
  };
  return el;
}

async function openBookingPage(app, session, { query = '', fetchOverride } = {}) {
  const elements = new Map();
  const docListeners = new Map();
  const store = new Map();
  if (session) store.set('petcare_session', JSON.stringify(session));

  const document = {
    documentElement: { classList: { add() {}, remove() {} }, dataset: {}, style: { setProperty() {} } },
    body: { dataset: { pageAuth: 'customer' }, appendChild(c) { return c; } },
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, makeEl(id));
      return elements.get(id);
    },
    createElement(tag) { return makeEl(tag); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener(t, fn) { if (!docListeners.has(t)) docListeners.set(t, []); docListeners.get(t).push(fn); }
  };

  const apiCalls = [];
  const fetchFn = async (url, init = {}) => {
    const u = new URL(url);
    const method = (init.method || 'GET').toUpperCase();
    apiCalls.push({ method, path: u.pathname + u.search });
    if (fetchOverride) {
      const ov = await fetchOverride({ method, path: u.pathname + u.search, init });
      if (ov) {
        return {
          ok: ov.status >= 200 && ov.status < 300,
          status: ov.status,
          headers: { get: () => 'application/json' },
          async json() { return ov.body; }
        };
      }
    }
    const headers = { 'Content-Type': 'application/json' };
    if (init.headers && init.headers.Authorization) headers.Authorization = init.headers.Authorization;
    const res = await fetch(`${app.baseUrl}${u.pathname.replace('/api/v1', '')}${u.search}`, {
      method,
      headers,
      body: init.body
    });
    const text = await res.text();
    let json = {};
    try { json = JSON.parse(text); } catch { json = {}; }
    return { ok: res.ok, status: res.status, headers: res.headers, async json() { return json; } };
  };

  const ctx = {
    window: null,
    document,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    },
    location: { protocol: 'http:', hostname: '127.0.0.1', port: new URL(app.baseUrl).port, pathname: '/pages/booking.html', search: query, href: '' },
    fetch: fetchFn,
    AbortController: globalThis.AbortController,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    URL,
    URLSearchParams,
    console
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;

  const vmCtx = vm.createContext(ctx);
  for (const file of scriptsOf(HTML)) {
    const base = path.basename(file);
    if (SCRIPT_NAMES_SKIPPED.has(base)) continue;
    vm.runInContext(fs.readFileSync(file, 'utf8'), vmCtx, { filename: file });
  }

  for (const fn of docListeners.get('DOMContentLoaded') || []) await fn();
  await new Promise((r) => setTimeout(r, 30));

  return {
    elements,
    apiCalls,
    slotsEl: () => elements.get('bookingSlots'),
    dateEl: () => elements.get('bookingDate'),
    msgEl: () => elements.get('bookingMessage'),
    btnNext: () => elements.get('btnNext')
  };
}

test('booking.html slots reason contract', async (t) => {
  await t.test('(p) & (q) đóng chiều Thứ Bảy + ngày nghỉ + kín chỗ + đã qua giờ', async () => {
    const app = await startTestApp({ clock: () => new Date('2026-12-12T02:00:00.000Z') }); // Saturday 09:00+07
    try {
      const cust = app.testHelpers.state.users.find((u) => u.role === 'customer');
      const custLogin = await app.call('POST', '/auth/login', { body: { identifier: cust.email, password: 'Password123!' } });
      const prov = app.testHelpers.state.providers[0];
      const provUser = app.testHelpers.state.users.find((u) => u.role === 'provider' && u.providerId === prov.id);
      const provLogin = await app.call('POST', '/auth/login', { body: { identifier: provUser.email, password: 'Password123!' } });
      const svc = app.testHelpers.state.services.find((s) => s.providerId === prov.id);

      await app.call('PUT', '/provider/schedule', {
        token: provLogin.data.token,
        body: { custom: true, weekly: [{ weekday: 6, slots: ['08:30', '09:30', '10:30'] }] }
      });
      await app.call('POST', '/provider/days-off', {
        token: provLogin.data.token,
        body: { date: '2026-12-13' }
      });

      const page = await openBookingPage(app, { token: custLogin.data.token, user: custLogin.data.user }, {
        query: `?serviceId=${svc.id}`
      });
      page.dateEl().value = '2026-12-12';
      page.dateEl().fire('change');
      await new Promise((r) => setTimeout(r, 30));

      const satHtml = page.slotsEl().innerHTML;
      assert.ok(satHtml.includes('đã qua giờ'));
      assert.ok(satHtml.includes('cơ sở không nhận lịch'));

      page.dateEl().value = '2026-12-13';
      page.dateEl().fire('change');
      await new Promise((r) => setTimeout(r, 30));
      const sunHtml = page.slotsEl().innerHTML;
      assert.ok(sunHtml.includes('cơ sở nghỉ'));
      assert.ok(sunHtml.includes('Cơ sở nghỉ vào ngày này. Vui lòng chọn ngày khác.'));
    } finally {
      await app.close();
    }
  });

  await t.test('(r) server cũ không có reason -> nhãn "kín"', async () => {
    const app = await startTestApp();
    try {
      const cust = app.testHelpers.state.users.find((u) => u.role === 'customer');
      const custLogin = await app.call('POST', '/auth/login', { body: { identifier: cust.email, password: 'Password123!' } });
      const svc = app.testHelpers.state.services[0];

      const page = await openBookingPage(app, { token: custLogin.data.token, user: custLogin.data.user }, {
        query: `?serviceId=${svc.id}`,
        fetchOverride: async ({ path: p }) => {
          if (p.includes('/slots')) {
            return { status: 200, body: { success: true, data: [{ time: '08:30', available: false }] } };
          }
          return null;
        }
      });
      page.dateEl().value = '2026-12-20';
      page.dateEl().fire('change');
      await new Promise((r) => setTimeout(r, 30));
      assert.ok(page.slotsEl().innerHTML.includes('· kín'));
    } finally {
      await app.close();
    }
  });

  await t.test('(s) POST /bookings trả 409 slot_closed -> về bước 3, hiện errors.time và tải lại khung giờ', async () => {
    const app = await startTestApp({ clock: () => new Date('2026-12-07T02:00:00.000Z') });
    try {
      const cust = app.testHelpers.state.users.find((u) => u.role === 'customer');
      const custLogin = await app.call('POST', '/auth/login', { body: { identifier: cust.email, password: 'Password123!' } });
      const svc = app.testHelpers.state.services[0];
      const provUser = app.testHelpers.state.users.find((u) => u.role === 'provider' && u.providerId === svc.providerId);
      const provLogin = await app.call('POST', '/auth/login', { body: { identifier: provUser.email, password: 'Password123!' } });

      const page = await openBookingPage(app, { token: custLogin.data.token, user: custLogin.data.user }, {
        query: `?serviceId=${svc.id}`
      });
      page.dateEl().value = '2026-12-12';
      page.dateEl().fire('change');
      await new Promise((r) => setTimeout(r, 30));

      page.slotsEl().fire('change', { target: { name: 'time', value: '14:00' } });
      page.btnNext().fire('click'); // -> step 4
      await app.call('PUT', '/provider/schedule', {
        token: provLogin.data.token,
        body: { custom: true, weekly: [{ weekday: 6, slots: ['08:30'] }] }
      });

      const slotsCallsBefore = page.apiCalls.filter((c) => c.path.includes('/slots')).length;
      page.btnNext().fire('click'); // submit -> 409
      await new Promise((r) => setTimeout(r, 40));

      const slotsCallsAfter = page.apiCalls.filter((c) => c.path.includes('/slots')).length;
      assert.ok(slotsCallsAfter > slotsCallsBefore);
      assert.ok(page.slotsEl().innerHTML.includes('cơ sở không nhận lịch'));
    } finally {
      await app.close();
    }
  });
});
