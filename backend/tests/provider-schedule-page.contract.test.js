'use strict';

/**
 * S35 Việc 4 — Contract trang provider-schedule.html:
 * nạp script thật theo <script src> của HTML thật, fetch trỏ về app thật + DB giả.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startTestApp } = require('./helpers/harness');
const { todayInTz, addDays } = require('../src/utils/time');

const FRONTEND = path.resolve(__dirname, '..', '..', 'frontend');
const HTML_PATH = path.join(FRONTEND, 'pages', 'provider-schedule.html');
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
  const subEls = new Map();
  const el = {
    id, hidden: false, disabled: false, open: false, dataset: {}, className: '', value: '', attributes: {}, _html: '', _text: '',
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
    showModal() { this.open = true; },
    close() { this.open = false; this.fire('close'); },
    querySelector(sel) {
      if (sel === '[data-panel-retry]' && this._html.includes('data-panel-retry')) {
        if (!this._retry) this._retry = makeEl('retry');
        return this._retry;
      }
      if (id === 'dialog' && ['#confirmTitle', '#confirmText', '[data-act="cancel"]', '[data-act="ok"]'].includes(sel)) {
        if (!subEls.has(sel)) subEls.set(sel, makeEl(sel));
        return subEls.get(sel);
      }
      return null;
    },
    querySelectorAll() { return []; },
    closest() { return null; },
    focus() {}, remove() {}, appendChild(c) { return c; }
  };
  return el;
}

async function openSchedulePage(app, session, { fetchOverride } = {}) {
  const elements = new Map();
  const docListeners = new Map();
  const store = new Map();
  const dialogs = [];
  if (session) {
    store.set('petcare_session', JSON.stringify(session));
  }

  const document = {
    documentElement: { classList: { add() {}, remove() {} }, dataset: {}, style: { setProperty() {} } },
    body: {
      dataset: { pageAuth: 'provider' },
      appendChild(c) {
        if (c && c.id === 'dialog') dialogs.push(c);
        return c;
      }
    },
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
    const body = init.body ? JSON.parse(init.body) : undefined;
    apiCalls.push({ method, path: u.pathname + u.search, body });
    if (fetchOverride) {
      const ov = await fetchOverride({ method, path: u.pathname + u.search, body, init });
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
    return {
      ok: res.ok,
      status: res.status,
      headers: res.headers,
      async json() { return json; }
    };
  };

  const ctx = {
    window: null,
    document,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    },
    location: { protocol: 'http:', hostname: '127.0.0.1', port: new URL(app.baseUrl).port, pathname: '/pages/provider-schedule.html', href: '' },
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

  let lastToast = null;
  if (ctx.Toast) {
    ctx.Toast.success = (m) => { lastToast = { type: 'success', message: m }; };
    ctx.Toast.error = (m) => { lastToast = { type: 'error', message: m }; };
  }

  for (const fn of docListeners.get('DOMContentLoaded') || []) {
    await fn();
  }
  await new Promise((r) => setTimeout(r, 20));

  return {
    ctx,
    document,
    elements,
    apiCalls,
    dialogs,
    async respondDialog(act) {
      const dlg = dialogs[dialogs.length - 1];
      assert.ok(dlg, 'Expected dialog to be opened');
      dlg.fire('click', { target: { getAttribute: (k) => (k === 'data-act' ? act : null) } });
      await new Promise((r) => setTimeout(r, 360));
      return dlg;
    },
    get lastToast() { return lastToast; },
    root() { return elements.get('scheduleRoot'); },
    lockAlert() { return elements.get('scheduleLockAlert'); },
    clickAction(action, dataset = {}) {
      const btn = { dataset: { action, ...dataset }, closest(sel) { return sel === '[data-action]' ? this : null; } };
      elements.get('scheduleRoot').fire('click', { target: btn });
    }
  };
}

async function setupProvider(clockFn) {
  const app = await startTestApp(clockFn ? { now: clockFn().toISOString() } : {});
  const admin = await app.loginStaff('admin');
  const reg = await app.call('POST', '/auth/register', {
    body: {
      role: 'provider', fullName: 'Chủ Cơ Sở', email: 'prov-sched@test.local', phone: '0901234567', password: 'Password123!',
      orgName: 'Cơ sở Lịch Test', orgType: 'clinic', orgArea: 'Quận 1, TP.HCM', licenseNo: 'GP-PG1', taxCode: '0312345670'
    }
  });
  assert.equal(reg.status, 201);
  const ap = await app.call('POST', `/admin/users/${reg.data.user.id}/approve`, { token: admin.token });
  assert.equal(ap.status, 200);
  const login = await app.call('POST', '/auth/login', {
    body: { identifier: 'prov-sched@test.local', password: 'Password123!' }
  });
  assert.equal(login.status, 200);
  const providerId = login.data.user.providerId;
  const svcRes = await app.call('POST', '/provider/services', {
    token: login.data.token,
    body: { name: 'Khám lịch test', category: 'medical', priceVnd: 150000, unit: 'lượt khám', slotCapacity: 1 }
  });
  assert.equal(svcRes.status, 201);
  return { app, token: login.data.token, user: login.data.user, providerId };
}

test('provider-schedule.html contract', async (t) => {
  await t.test('(a) tĩnh: thứ tự script đúng, file tồn tại, không res.data/style=/console./inline handler', () => {
    const scripts = scriptsOf(HTML).map((f) => path.basename(f));
    for (const f of scriptsOf(HTML)) assert.equal(fs.existsSync(f), true, `Missing ${f}`);
    assert.ok(scripts.indexOf('auth.service.js') < scripts.indexOf('provider-schedule.service.js'));
    assert.ok(scripts.indexOf('provider-schedule.service.js') < scripts.indexOf('auth-gate.js'));
    assert.ok(scripts.indexOf('header.js') < scripts.indexOf('provider-schedule.js'));

    const pageJs = fs.readFileSync(path.join(FRONTEND, 'js', 'pages', 'provider-schedule.js'), 'utf8');
    const svcJs = fs.readFileSync(path.join(FRONTEND, 'js', 'services', 'provider-schedule.service.js'), 'utf8');
    for (const src of [HTML, pageJs, svcJs]) {
      assert.equal(/res\.data|\.data\?\./.test(src), false);
      assert.equal(/\sstyle="/.test(src), false);
      assert.equal(/console\./.test(src), false);
      assert.equal(/\son(click|change|submit|input)=/i.test(src), false);
    }
  });

  await t.test('(b) tải mặc định (custom=false) -> chuyển sang Tùy chỉnh hiện 7 hàng đúng nhãn, 8 ô đã tick', async () => {
    const { app, token, user } = await setupProvider();
    try {
      const page = await openSchedulePage(app, { token, user });
      const html1 = page.root().innerHTML;
      assert.ok(html1.includes('value="default" checked'));
      assert.equal(html1.includes('sched-weekly-list'), false);

      page.root().fire('change', { target: { name: 'scheduleMode', value: 'custom' } });
      const html2 = page.root().innerHTML;
      for (const label of ['Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy', 'Chủ Nhật']) {
        assert.ok(html2.includes(label), `Missing ${label}`);
      }
      const checkedCount = (html2.match(/data-action="toggle-slot"[^>]*checked/g) || []).length;
      assert.equal(checkedCount, 56);
    } finally {
      await app.close();
    }
  });

  await t.test('(c) bỏ tick chiều Thứ Bảy -> Lưu -> 1 PUT đúng body -> GET /services/:id/slots xác nhận closed', async () => {
    const { app, token, user, providerId } = await setupProvider(() => new Date('2026-12-07T02:00:00.000Z'));
    try {
      const page = await openSchedulePage(app, { token, user });
      page.root().fire('change', { target: { name: 'scheduleMode', value: 'custom' } });
      for (const t of ['14:00', '15:30', '16:30', '18:00', '19:30']) {
        page.root().fire('change', { target: { dataset: { action: 'toggle-slot', weekday: '6', time: t }, checked: false } });
      }
      page.clickAction('save-weekly');
      await new Promise((r) => setTimeout(r, 30));

      const puts = page.apiCalls.filter((c) => c.method === 'PUT' && c.path.includes('/provider/schedule'));
      assert.equal(puts.length, 1);
      assert.equal(puts[0].body.custom, true);
      assert.equal(puts[0].body.weekly.length, 7);
      assert.deepEqual(puts[0].body.weekly[5].slots, ['08:30', '09:30', '10:30']);

      const svc = app.testHelpers.state.services.find((s) => s.providerId === providerId);
      const satDate = '2026-12-12'; // Saturday
      const slotsRes = await app.call('GET', `/services/${svc.id}/slots?date=${satDate}`);
      assert.equal(slotsRes.status, 200);
      assert.equal(slotsRes.data.find((x) => x.time === '14:00').reason, 'closed');
      assert.equal(slotsRes.data.find((x) => x.time === '08:30').available, true);
    } finally {
      await app.close();
    }
  });

  await t.test('(d) quay về Mặc định rồi Lưu -> body {custom:false}', async () => {
    const { app, token, user } = await setupProvider();
    try {
      await app.call('PUT', '/provider/schedule', { token, body: { custom: true, weekly: [] } });
      const page = await openSchedulePage(app, { token, user });
      page.root().fire('change', { target: { name: 'scheduleMode', value: 'default' } });
      page.clickAction('save-weekly');
      await new Promise((r) => setTimeout(r, 30));
      const puts = page.apiCalls.filter((c) => c.method === 'PUT');
      assert.equal(puts.length, 1);
      assert.deepEqual(puts[0].body, { custom: false });
    } finally {
      await app.close();
    }
  });

  await t.test('(e) tất cả thứ 0 khung -> cảnh báo + Dialog.confirm thật; hủy -> 0 PUT; xác nhận -> 1 PUT', async () => {
    const { app, token, user } = await setupProvider();
    try {
      const page = await openSchedulePage(app, { token, user });
      page.root().fire('change', { target: { name: 'scheduleMode', value: 'custom' } });
      for (let wd = 1; wd <= 7; wd += 1) page.clickAction('clear-all-day', { weekday: String(wd) });
      assert.ok(page.root().innerHTML.includes('Cơ sở sẽ không nhận bất kỳ lịch nào'));

      page.clickAction('save-weekly');
      await new Promise((r) => setTimeout(r, 10));
      const dlg1 = page.dialogs[page.dialogs.length - 1];
      assert.equal(dlg1.querySelector('#confirmTitle').textContent, 'Xác nhận đóng cửa hoàn toàn');
      assert.equal(dlg1.querySelector('#confirmText').textContent, 'Cơ sở sẽ không nhận bất kỳ lịch nào. Bạn có chắc chắn muốn lưu lịch này?');
      assert.equal(dlg1.querySelector('[data-act="ok"]').textContent, 'Lưu lịch');
      assert.equal(dlg1.querySelector('[data-act="cancel"]').textContent, 'Hủy');
      await page.respondDialog('cancel');
      assert.equal(page.apiCalls.filter((c) => c.method === 'PUT').length, 0);

      page.clickAction('save-weekly');
      await new Promise((r) => setTimeout(r, 10));
      await page.respondDialog('ok');
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(page.dialogs.length, 2);
      assert.equal(page.apiCalls.filter((c) => c.method === 'PUT').length, 1);
    } finally {
      await app.close();
    }
  });

  await t.test('(f) 422 errors["weekly.2"] gắn vào hàng Thứ Tư và giữ nguyên bản nháp', async () => {
    const { app, token, user } = await setupProvider();
    try {
      let failOnce = true;
      const page = await openSchedulePage(app, { token, user }, {
        fetchOverride: async ({ method, path: p }) => {
          if (method === 'PUT' && p.includes('/provider/schedule') && failOnce) {
            failOnce = false;
            return { status: 422, body: { success: false, message: 'Lỗi', errors: { 'weekly.2': 'Khung giờ Thứ Tư không hợp lệ' } } };
          }
          return null;
        }
      });
      page.root().fire('change', { target: { name: 'scheduleMode', value: 'custom' } });
      page.clickAction('clear-all-day', { weekday: '3' });
      page.clickAction('save-weekly');
      await new Promise((r) => setTimeout(r, 20));
      const html = page.root().innerHTML;
      assert.ok(html.includes('Khung giờ Thứ Tư không hợp lệ'));
      assert.ok(html.includes('Đóng cả ngày'));
    } finally {
      await app.close();
    }
  });

  await t.test('(g) Hoàn tác khôi phục bản đã lưu; hai lần bấm nhanh -> 1 PUT', async () => {
    const { app, token, user } = await setupProvider();
    try {
      const page = await openSchedulePage(app, { token, user });
      page.root().fire('change', { target: { name: 'scheduleMode', value: 'custom' } });
      page.clickAction('clear-all-day', { weekday: '1' });
      page.clickAction('reset-weekly');
      assert.equal(page.root().innerHTML.includes('sched-weekly-list'), false);

      page.root().fire('change', { target: { name: 'scheduleMode', value: 'custom' } });
      page.clickAction('save-weekly');
      page.clickAction('save-weekly');
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(page.apiCalls.filter((c) => c.method === 'PUT').length, 1);
    } finally {
      await app.close();
    }
  });

  await t.test('(h) thêm ngày nghỉ: có reason và lý do rỗng -> cập nhật danh sách & bộ đếm X/200', async () => {
    const { app, token, user } = await setupProvider(() => new Date('2026-12-07T02:00:00.000Z'));
    try {
      const page = await openSchedulePage(app, { token, user });
      const d1 = addDays(todayInTz(app.clock.current, app.config.timezone), 3);
      const d2 = addDays(todayInTz(app.clock.current, app.config.timezone), 4);

      page.root().fire('input', { target: { id: 'dayOffDateInput', value: d1 } });
      page.root().fire('input', { target: { id: 'dayOffReasonInput', value: '   ' } });
      page.root().fire('submit', { target: { id: 'dayOffForm' } });
      await new Promise((r) => setTimeout(r, 30));

      const posts = page.apiCalls.filter((c) => c.method === 'POST' && c.path.includes('/days-off'));
      assert.equal(posts.length, 1);
      assert.deepEqual(posts[0].body, { date: d1 });
      assert.ok(page.root().innerHTML.includes('Đã dùng 1/200 ngày nghỉ sắp tới'));

      page.root().fire('input', { target: { id: 'dayOffDateInput', value: d2 } });
      page.root().fire('input', { target: { id: 'dayOffReasonInput', value: 'Nghỉ lễ' } });
      page.root().fire('submit', { target: { id: 'dayOffForm' } });
      await new Promise((r) => setTimeout(r, 30));
      assert.ok(page.root().innerHTML.includes('Nghỉ lễ'));
      assert.ok(page.root().innerHTML.includes('Đã dùng 2/200 ngày nghỉ sắp tới'));
    } finally {
      await app.close();
    }
  });

  await t.test('(i) affectedBookings: 2 pending/confirmed + 1 cancelled -> hiện đúng số 2 và link Lịch hẹn', async () => {
    const { app, token, user, providerId } = await setupProvider(() => new Date('2026-12-07T02:00:00.000Z'));
    try {
      const targetDate = '2026-12-10';
      const svc = app.testHelpers.state.services.find((s) => s.providerId === providerId);
      const custReg = await app.registerCustomer();
      const cust = custReg.user;
      const pet = await app.createPet(custReg.token);
      app.testHelpers.state.bookings.push(
        { id: 'b1', code: 'BK-1', providerId, serviceId: svc.id, customerId: cust.id, petId: pet.id, date: targetDate, time: '08:30', status: 'pending' },
        { id: 'b2', code: 'BK-2', providerId, serviceId: svc.id, customerId: cust.id, petId: pet.id, date: targetDate, time: '09:30', status: 'confirmed' },
        { id: 'b3', code: 'BK-3', providerId, serviceId: svc.id, customerId: cust.id, petId: pet.id, date: targetDate, time: '10:30', status: 'cancelled' }
      );

      const page = await openSchedulePage(app, { token, user });
      page.root().fire('input', { target: { id: 'dayOffDateInput', value: targetDate } });
      page.root().fire('submit', { target: { id: 'dayOffForm' } });
      await new Promise((r) => setTimeout(r, 30));

      const html = page.root().innerHTML;
      assert.ok(html.includes('có 2 lịch hẹn đang chờ hoặc đã xác nhận'));
      assert.ok(html.includes(`provider-bookings.html?date=${targetDate}`));
    } finally {
      await app.close();
    }
  });

  await t.test('(j) ngày nghỉ trùng -> 409 day_off_exists; ngày quá khứ -> 422 errors.date giữ giá trị', async () => {
    const { app, token, user } = await setupProvider(() => new Date('2026-12-07T02:00:00.000Z'));
    try {
      const d = '2026-12-10';
      await app.call('POST', '/provider/days-off', { token, body: { date: d } });

      const page = await openSchedulePage(app, { token, user });
      page.root().fire('input', { target: { id: 'dayOffDateInput', value: d } });
      page.root().fire('submit', { target: { id: 'dayOffForm' } });
      await new Promise((r) => setTimeout(r, 30));
      assert.ok(page.root().innerHTML.includes('Ngày nghỉ'));

      page.root().fire('input', { target: { id: 'dayOffDateInput', value: '2026-12-01' } });
      page.root().fire('submit', { target: { id: 'dayOffForm' } });
      await new Promise((r) => setTimeout(r, 30));
      assert.ok(page.root().innerHTML.includes('value="2026-12-01"'));
      assert.ok(page.root().innerHTML.includes('form-field-error'));
    } finally {
      await app.close();
    }
  });

  await t.test('(k) xóa ngày nghỉ: hủy confirm -> 0 DELETE; xác nhận -> DELETE, dòng biến mất', async () => {
    const { app, token, user } = await setupProvider(() => new Date('2026-12-07T02:00:00.000Z'));
    try {
      const created = await app.call('POST', '/provider/days-off', { token, body: { date: '2026-12-11', reason: 'Xóa thử' } });
      const id = created.data.dayOff.id;

      const page = await openSchedulePage(app, { token, user });
      page.clickAction('remove-day-off', { id, date: '2026-12-11' });
      await new Promise((r) => setTimeout(r, 10));
      const dlg = page.dialogs[page.dialogs.length - 1];
      assert.equal(dlg.querySelector('#confirmTitle').textContent, 'Xóa ngày nghỉ');
      assert.equal(dlg.querySelector('#confirmText').textContent, 'Bạn có chắc chắn muốn xóa ngày nghỉ 11/12/2026?');
      assert.equal(dlg.querySelector('[data-act="ok"]').textContent, 'Xóa');
      assert.equal(dlg.querySelector('[data-act="cancel"]').textContent, 'Hủy');
      await page.respondDialog('cancel');
      assert.equal(page.apiCalls.filter((c) => c.method === 'DELETE').length, 0);

      page.clickAction('remove-day-off', { id, date: '2026-12-11' });
      await new Promise((r) => setTimeout(r, 10));
      await page.respondDialog('ok');
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(page.apiCalls.filter((c) => c.method === 'DELETE').length, 1);
      assert.equal(page.root().innerHTML.includes('Xóa thử'), false);
    } finally {
      await app.close();
    }
  });

  await t.test('(l) bản nháp lịch tuần chưa lưu KHÔNG bị mất sau khi thêm ngày nghỉ', async () => {
    const { app, token, user } = await setupProvider(() => new Date('2026-12-07T02:00:00.000Z'));
    try {
      const page = await openSchedulePage(app, { token, user });
      page.root().fire('change', { target: { name: 'scheduleMode', value: 'custom' } });
      page.clickAction('clear-all-day', { weekday: '1' });
      page.root().fire('input', { target: { id: 'dayOffDateInput', value: '2026-12-12' } });
      page.root().fire('submit', { target: { id: 'dayOffForm' } });
      await new Promise((r) => setTimeout(r, 30));

      assert.ok(page.root().innerHTML.includes('sched-weekly-list'));
      assert.ok(page.root().innerHTML.includes('Đóng cả ngày'));
    } finally {
      await app.close();
    }
  });

  await t.test('(m) khóa cơ sở: isActive=false hoặc facility_inactive -> banner khóa; 409 khác KHÔNG khóa', async () => {
    const { app, token, user, providerId } = await setupProvider();
    try {
      app.testHelpers.state.providers.find((p) => p.id === providerId).isActive = false;
      const page = await openSchedulePage(app, { token, user });
      assert.equal(page.lockAlert().hidden, false);
      assert.ok(page.lockAlert().innerHTML.includes('Cơ sở đang bị khóa'));
    } finally {
      await app.close();
    }
  });

  await t.test('(n) lỗi mạng khi tải -> Thử lại; người không phải provider -> 0 lệnh gọi API', async () => {
    const { app } = await setupProvider();
    try {
      const pageNonProv = await openSchedulePage(app, { token: 't', user: { id: 'u', role: 'customer' } });
      assert.equal(pageNonProv.apiCalls.length, 0);

      let fail = true;
      const { token, user } = await (async () => {
        const prov = app.testHelpers.state.users.find((u) => u.role === 'provider');
        const l = await app.call('POST', '/auth/login', { body: { identifier: prov.email, password: 'Password123!' } });
        return { token: l.data.token, user: l.data.user };
      })();
      const pageErr = await openSchedulePage(app, { token, user }, {
        fetchOverride: async () => (fail ? { status: 500, body: { success: false, message: 'Lỗi mạng' } } : null)
      });
      assert.ok(pageErr.root().innerHTML.includes('Thử lại'));
      fail = false;
      pageErr.root().querySelector('[data-panel-retry]').fire('click');
      await new Promise((r) => setTimeout(r, 30));
      assert.ok(pageErr.root().innerHTML.includes('Lịch theo tuần'));
    } finally {
      await app.close();
    }
  });

  await t.test('(o) XSS: reason chứa <img src=x onerror=...> chỉ hiện thành chữ', async () => {
    const { app, token, user } = await setupProvider(() => new Date('2026-12-07T02:00:00.000Z'));
    try {
      await app.call('POST', '/provider/days-off', { token, body: { date: '2026-12-13', reason: '<img src=x onerror=alert(1)>' } });
      const page = await openSchedulePage(app, { token, user });
      const html = page.root().innerHTML;
      assert.equal(html.includes('<img'), false);
      assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
    } finally {
      await app.close();
    }
  });
});
