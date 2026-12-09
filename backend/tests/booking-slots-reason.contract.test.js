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

async function openBookingPage(app, session, { query = '', fetchOverride, now = app.clock.current } = {}) {
  const FIXED = new Date(now).getTime();
  class FixedDate extends Date {
    constructor(...a) { if (a.length) super(...a); else super(FIXED); }
    static now() { return FIXED; }
  }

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
    const u = new URL(url, app.baseUrl);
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
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: { userAgent: 'node-test' },
    AbortController: globalThis.AbortController,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    Date: FixedDate,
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
    cardEl: () => elements.get('bookingWizardCard'),
    slotsEl: () => elements.get('timeSlots'),
    dateEl: () => elements.get('bookingDateInput'),
    msgEl: () => elements.get('wizardMessage'),
    btnNext: () => elements.get('bookingNextBtn')
  };
}

async function waitFor(cond, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return cond();
}

const pick = (page, name, value) => page.cardEl().fire('change', { target: { name, value } });

/** Chọn thú cưng + dịch vụ rồi tới bước 3 (khung giờ). */
async function reachStep3(page, petId, serviceId) {
  await waitFor(() => page.apiCalls.some((c) => c.path.includes('/services')) && page.apiCalls.some((c) => c.path.includes('/pets')));
  await new Promise((r) => setTimeout(r, 60));
  pick(page, 'pet', petId);
  page.btnNext().fire('click');
  pick(page, 'service', serviceId);
  page.btnNext().fire('click');
}

async function chooseDate(page, ymd) {
  const before = page.apiCalls.filter((c) => c.path.includes('/slots')).length;
  pick(page, 'date', ymd);
  await waitFor(() => page.apiCalls.filter((c) => c.path.includes('/slots')).length > before);
  await new Promise((r) => setTimeout(r, 80));
}

let seq = 0;
/** Dựng khách + cơ sở đã duyệt + dịch vụ của cơ sở đó qua API (DB giả bắt đầu rỗng, chỉ có catalog mẫu). */
async function setupActors(app) {
  seq += 1;
  const admin = await app.loginStaff('admin');
  const reg = await app.call('POST', '/auth/register', { body: {
    role: 'provider', fullName: `Chủ ${seq}`, email: `slots-p${seq}@clinic.vn`, phone: `09160000${String(seq).padStart(2, '0')}`,
    password: 'Password123!', orgName: `Cơ sở Slots ${seq}`, orgType: 'clinic', orgArea: 'Quận 1, TP.HCM',
    licenseNo: `GP-SL${seq}`, taxCode: `031234560${seq}`
  } });
  const ap = await app.call('POST', `/admin/users/${reg.data.user.id}/approve`, { token: admin.token });
  assert.equal(ap.status, 200);
  const provLogin = await app.call('POST', '/auth/login', { body: { identifier: `slots-p${seq}@clinic.vn`, password: 'Password123!' } });
  assert.equal(provLogin.status, 200);
  const svcRes = await app.call('POST', '/provider/services', { token: provLogin.data.token, body: {
    name: `Khám slots ${seq}`, category: 'medical', priceVnd: 150000, unit: 'lượt khám', slotCapacity: 1
  } });
  assert.equal(svcRes.status, 201);
  const cust = await app.registerCustomer();
  assert.ok(cust.token, 'customer register');
  return {
    custLogin: { data: { token: cust.token, user: cust.user } },
    provLogin,
    svc: { id: svcRes.data.id, providerId: provLogin.data.user.providerId }
  };
}

test('booking.html slots reason contract', async (t) => {
  await t.test('(p) & (q) đóng chiều Thứ Bảy + ngày nghỉ + kín chỗ + đã qua giờ', async () => {
    const app = await startTestApp({ now: '2026-12-12T02:00:00.000Z' }); // Thứ Bảy 09:00+07
    try {
      const { custLogin, provLogin, svc } = await setupActors(app);
      const pet = await app.createPet(custLogin.data.token);

      await app.call('PUT', '/provider/schedule', {
        token: provLogin.data.token,
        body: { custom: true, weekly: [{ weekday: 6, slots: ['08:30', '09:30', '10:30'] }] }
      });
      await app.call('POST', '/provider/days-off', { token: provLogin.data.token, body: { date: '2026-12-13' } });

      const page = await openBookingPage(app, { token: custLogin.data.token, user: custLogin.data.user }, { query: `?service=${svc.id}` });
      await reachStep3(page, pet.id, svc.id);
      await chooseDate(page, '2026-12-12');

      const satHtml = page.slotsEl().innerHTML;
      assert.ok(satHtml.includes('đã qua giờ'), satHtml);
      assert.ok(satHtml.includes('cơ sở không nhận lịch'), satHtml);

      await chooseDate(page, '2026-12-13');
      const sunHtml = page.slotsEl().innerHTML;
      assert.ok(sunHtml.includes('cơ sở nghỉ'), sunHtml);
      assert.ok(sunHtml.includes('Cơ sở nghỉ vào ngày này. Vui lòng chọn ngày khác.'), sunHtml);
    } finally {
      await app.close();
    }
  });

  await t.test('(r) server cũ không có reason -> nhãn "kín"', async () => {
    const app = await startTestApp();
    try {
      const cust = await app.registerCustomer();
      const custLogin = { data: { token: cust.token, user: cust.user } };
      const pet = await app.createPet(cust.token);
      const svc = app.testHelpers.state.services[0];

      const page = await openBookingPage(app, { token: custLogin.data.token, user: custLogin.data.user }, {
        query: `?service=${svc.id}`,
        fetchOverride: async ({ path: p }) => {
          if (p.includes('/slots')) {
            return { status: 200, body: { success: true, data: [{ time: '08:30', available: false }] } };
          }
          return null;
        }
      });
      await reachStep3(page, pet.id, svc.id);
      await chooseDate(page, '2026-12-20');
      assert.ok(page.slotsEl().innerHTML.includes('· kín'), page.slotsEl().innerHTML);
    } finally {
      await app.close();
    }
  });

  await t.test('(s) POST /bookings trả 409 slot_closed -> về bước 3, hiện errors.time và tải lại khung giờ', async () => {
    const app = await startTestApp({ now: '2026-12-07T02:00:00.000Z' });
    try {
      const { custLogin, provLogin, svc } = await setupActors(app);
      const pet = await app.createPet(custLogin.data.token);

      const page = await openBookingPage(app, { token: custLogin.data.token, user: custLogin.data.user }, { query: `?service=${svc.id}` });
      await reachStep3(page, pet.id, svc.id);
      await chooseDate(page, '2026-12-12');
      pick(page, 'time', '14:00');
      page.btnNext().fire('click'); // -> bước 4

      // Cơ sở đổi lịch sau khi khách đã chọn giờ.
      const put = await app.call('PUT', '/provider/schedule', {
        token: provLogin.data.token,
        body: { custom: true, weekly: [{ weekday: 6, slots: ['08:30'] }] }
      });
      assert.equal(put.status, 200);

      const slotsCallsBefore = page.apiCalls.filter((c) => c.path.includes('/slots')).length;
      page.btnNext().fire('click'); // gửi -> 409
      await waitFor(() => page.apiCalls.filter((c) => c.path.includes('/slots')).length > slotsCallsBefore);
      await new Promise((r) => setTimeout(r, 80));

      const post = page.apiCalls.find((c) => c.method === 'POST' && c.path.includes('/bookings'));
      assert.ok(post, 'đã gọi POST /bookings');
      assert.ok(page.msgEl().textContent.length > 0, 'hiện thông báo lỗi errors.time');
      assert.ok(page.slotsEl().innerHTML.includes('cơ sở không nhận lịch'), page.slotsEl().innerHTML);
    } finally {
      await app.close();
    }
  });
});
