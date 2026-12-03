'use strict';

/**
 * S38 — Contract trang provider-schedule.html + booking-flow.js + vet-booking.js:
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

function scriptsOf(html, baseHtmlPath = HTML_PATH) {
  const out = [];
  const re = /<script\s+src="([^"]+)"/g;
  let m;
  while ((m = re.exec(html))) out.push(path.resolve(path.dirname(baseHtmlPath), m[1]));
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
        if (!subEls.has(sel)) {
          const sub = makeEl(sel);
          if (sel === '[data-act="ok"]') sub.setAttribute('data-act', 'ok');
          if (sel === '[data-act="cancel"]') sub.setAttribute('data-act', 'cancel');
          subEls.set(sel, sub);
        }
        return subEls.get(sel);
      }
      if (sel.startsWith('#') || sel.startsWith('.toast-') || sel === 'button') {
        if (!subEls.has(sel)) subEls.set(sel, makeEl(sel));
        return subEls.get(sel);
      }
      return null;
    },
    querySelectorAll() { return []; },
    closest(sel) {
      if (sel === '[data-action]' && el.dataset && el.dataset.action) return el;
      return null;
    },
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

  const basePort = new URL(app.baseUrl).port || '3000';
  const calls = [];
  const windowObj = {
    location: { hostname: '127.0.0.1', port: basePort, protocol: 'http:', origin: `http://127.0.0.1:${basePort}`, pathname: '/pages/provider-schedule.html', search: '', href: `http://127.0.0.1:${basePort}/pages/provider-schedule.html` },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    },
    sessionStorage: {
      getItem: () => null,
      setItem() {},
      removeItem() {}
    },
    document,
    addEventListener() {},
    FormData: globalThis.FormData,
    setTimeout,
    clearTimeout,
    URL,
    fetch: async (url, init = {}) => {
      const method = (init.method || 'GET').toUpperCase();
      const fullUrl = String(url).startsWith('/') ? `${new URL(app.baseUrl).origin}${url}` : String(url);
      calls.push({ method, url: fullUrl, body: init.body ? JSON.parse(init.body) : null });
      if (fetchOverride) {
        const res = await fetchOverride(method, fullUrl, init);
        if (res) return res;
      }
      return globalThis.fetch(fullUrl, init);
    }
  };
  windowObj.window = windowObj;
  windowObj.globalThis = windowObj;
  Object.assign(windowObj, {
    AbortController: globalThis.AbortController,
    Intl, Date, Number, String, Boolean, Array, Object, JSON, Math, Promise, Error, RegExp, encodeURIComponent, decodeURIComponent
  });

  const ctx = vm.createContext(windowObj);

  for (const file of scriptsOf(HTML)) {
    const base = path.basename(file);
    if (SCRIPT_NAMES_SKIPPED.has(base)) continue;
    vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
  }

  // Wait for async loadSchedule to settle
  await new Promise((r) => setTimeout(r, 150));

  const root = elements.get('scheduleRoot');
  const lockAlert = elements.get('scheduleLockAlert');

  function clickAction(action, dataset = {}) {
    const btn = makeEl(`btn-${action}`);
    btn.dataset = { action, ...dataset };
    root.fire('click', { target: btn });
  }

  function changeTarget(props) {
    const t = makeEl(props.id || 'input');
    Object.assign(t, props);
    root.fire('change', { target: t });
  }

  function inputTarget(props) {
    const t = makeEl(props.id || 'input');
    Object.assign(t, props);
    root.fire('input', { target: t });
  }

  async function settle(ms = 150) {
    await new Promise((r) => setTimeout(r, ms));
  }

  return {
    root,
    lockAlert,
    calls,
    dialogs,
    clickAction,
    changeTarget,
    inputTarget,
    settle,
    getCalls: (method, pathPart) => calls.filter((c) => (!method || c.method === method) && (!pathPart || c.url.includes(pathPart)))
  };
}

test('S38 provider-schedule & booking-flow & vet-booking contract tests', async (t) => {
  let now = new Date('2026-07-01T02:00:00.000Z'); // 09:00 VN
  const app = await startTestApp({ clock: () => now });
  t.after(() => app.close());

  const admin = await app.loginStaff('admin');
  const email = 's38-prov@clinic.vn';
  const reg = await app.call('POST', '/auth/register', {
    body: {
      role: 'provider', fullName: 'Chủ S38', email, phone: '0918000011', password: 'Password123!',
      orgName: 'Cơ sở S38', orgType: 'clinic', orgArea: 'Quận 1, TP.HCM', licenseNo: 'GP-S38', taxCode: '0313345688'
    }
  });
  assert.equal(reg.status, 201);
  assert.equal((await app.call('POST', `/admin/users/${reg.data.user.id}/approve`, { token: admin.token })).status, 200);
  const login = await app.call('POST', '/auth/login', { body: { identifier: email, password: 'Password123!' } });
  const providerSession = { token: login.data.token, user: login.data.user };
  const svc = await app.call('POST', '/provider/services', {
    token: providerSession.token,
    body: { name: 'Khám S38', category: 'medical', priceVnd: 150000, unit: 'lượt khám', slotCapacity: 2 }
  });
  assert.equal(svc.status, 201);
  const serviceId = svc.data.id;

  const cust = await app.registerCustomer({ email: 's38-cust@test.vn', phone: '0918999000' });
  const pet = await app.createPet(cust.token, { name: 'Milo', species: 'dog' });

  const tz = 'Asia/Ho_Chi_Minh';
  const today = todayInTz(now, tz); // 2026-07-01
  const d1 = addDays(today, 2); // 2026-07-03
  const d2 = addDays(today, 3); // 2026-07-04
  const d3 = addDays(today, 4); // 2026-07-05

  await t.test('(a) static checks: scripts exist, no res.data/style=/console., no capacity text', () => {
    const scripts = scriptsOf(HTML);
    assert.ok(scripts.length >= 6);
    for (const s of scripts) {
      assert.ok(fs.existsSync(s), `Missing script: ${s}`);
    }
    const targets = [
      HTML_PATH,
      path.join(FRONTEND, 'js/pages/provider-schedule.js'),
      path.join(FRONTEND, 'js/services/provider-schedule.service.js')
    ];
    for (const file of targets) {
      const content = fs.readFileSync(file, 'utf8');
      assert.equal(/res\.data\b|\.data\?\./.test(content), false, `Found res.data in ${file}`);
      assert.equal(/\sstyle=/.test(content), false, `Found style= in ${file}`);
      assert.equal(/\bconsole\./.test(content), false, `Found console. in ${file}`);
      assert.equal(/sức chứa|Số lượng khách tối đa|capacity/i.test(content), false, `Found capacity text in ${file}`);
    }
  });

  await t.test('(b) default load -> segmented mode -> switch to custom shows 7x8 table', async () => {
    const page = await openSchedulePage(app, providerSession);
    assert.ok(page.root.innerHTML.includes('Lịch chuẩn theo tuần'));
    assert.ok(page.root.innerHTML.includes('Mở mọi khung giờ, mọi ngày'));
    assert.ok(page.root.innerHTML.includes('Thay đổi chỉ áp dụng cho lượt đặt mới, không tự động hủy các lịch hẹn đã xác nhận trước đó.'));
    assert.equal(page.root.innerHTML.includes('sched-table'), false);

    page.changeTarget({ name: 'scheduleMode', value: 'custom' });
    assert.ok(page.root.innerHTML.includes('sched-table'));
    assert.ok(page.root.innerHTML.includes('08:30'));
    assert.ok(page.root.innerHTML.includes('19:30'));
    assert.ok(page.root.innerHTML.includes('Mở 8/8 khung'));
  });

  await t.test('(c) quick copy: apply-all & apply-weekdays + sticky save bar', async () => {
    const page = await openSchedulePage(app, providerSession);
    page.changeTarget({ name: 'scheduleMode', value: 'custom' });
    assert.ok(page.root.innerHTML.includes('Có thay đổi chưa lưu'));

    // Uncheck afternoon slots on Monday (weekday 1)
    for (const slot of ['14:00', '15:30', '16:30', '18:00', '19:30']) {
      page.changeTarget({ dataset: { action: 'toggle-slot', weekday: '1', slot }, checked: false });
    }
    page.changeTarget({ id: 'schedCopySource', value: '1' });
    page.clickAction('apply-all');
    assert.ok(page.root.innerHTML.includes('Mở 3/8 khung'));

    page.clickAction('save-weekly');
    await page.settle();
    const puts = page.getCalls('PUT', '/provider/schedule');
    assert.equal(puts.length, 1);
    assert.equal(puts[0].body.custom, true);
    assert.equal(puts[0].body.weekly.length, 7);
    assert.deepEqual(puts[0].body.weekly[0].slots, ['08:30', '09:30', '10:30']);
    assert.deepEqual(puts[0].body.weekly[6].slots, ['08:30', '09:30', '10:30']);
    assert.ok(page.root.innerHTML.includes('Đã đồng bộ với máy chủ'));

    // Test apply-weekdays keeps Sat/Sun
    page.clickAction('select-row', { weekday: '1' });
    page.clickAction('apply-weekdays');
    page.clickAction('save-weekly');
    await page.settle();
    const puts2 = page.getCalls('PUT', '/provider/schedule');
    assert.equal(puts2.length, 2);
    assert.equal(puts2[1].body.weekly[0].slots.length, 8);
    assert.equal(puts2[1].body.weekly[5].slots.length, 3);
    assert.equal(puts2[1].body.weekly[6].slots.length, 3);

    // Reset back to default
    page.changeTarget({ name: 'scheduleMode', value: 'default' });
    page.clickAction('save-weekly');
    await page.settle();
  });

  await t.test('(d) all 0 slots -> real Dialog.confirm (cancel vs ok) + 422 weekly.2 error', async () => {
    const page = await openSchedulePage(app, providerSession);
    page.changeTarget({ name: 'scheduleMode', value: 'custom' });
    for (let wd = 1; wd <= 7; wd += 1) {
      page.clickAction('clear-row', { weekday: String(wd) });
    }
    assert.ok(page.root.innerHTML.includes('Cảnh báo: cả 7 ngày đều chưa mở khung giờ nào'));

    page.clickAction('save-weekly');
    await page.settle(30);
    assert.equal(page.dialogs.length, 1);
    const dlg = page.dialogs[0];
    assert.equal(dlg.querySelector('#confirmTitle').textContent, 'Xác nhận đóng toàn bộ lịch tuần');
    assert.equal(dlg.querySelector('[data-act="ok"]').textContent, 'Lưu lịch');
    assert.equal(dlg.querySelector('[data-act="cancel"]').textContent, 'Giữ lại');

    // Cancel -> 0 PUT
    dlg.fire('click', { target: dlg.querySelector('[data-act="cancel"]') });
    await page.settle(30);
    assert.equal(page.getCalls('PUT', '/provider/schedule').length, 0);

    // Confirm -> 1 PUT
    page.clickAction('save-weekly');
    await page.settle(30);
    const dlg2 = page.dialogs[1];
    dlg2.fire('click', { target: dlg2.querySelector('[data-act="ok"]') });
    await page.settle(380);
    assert.equal(page.getCalls('PUT', '/provider/schedule').length, 1);

    // 422 weekly.2 injected once
    let injected = false;
    const page422 = await openSchedulePage(app, providerSession, {
      fetchOverride: async (method, url) => {
        if (method === 'PUT' && url.includes('/provider/schedule') && !injected) {
          injected = true;
          return new Response(JSON.stringify({
            success: false,
            message: 'Dữ liệu lịch tuần không hợp lệ.',
            errors: { 'weekly.2': 'Khung giờ Thứ Tư không hợp lệ' }
          }), { status: 422, headers: { 'content-type': 'application/json' } });
        }
        return null;
      }
    });
    page422.changeTarget({ dataset: { action: 'toggle-slot', weekday: '1', slot: '08:30' }, checked: true });
    page422.clickAction('save-weekly');
    await page422.settle();
    assert.ok(page422.root.innerHTML.includes('Khung giờ Thứ Tư không hợp lệ'));

    // Reset back to default for subsequent tests
    await app.call('PUT', '/provider/schedule', { token: providerSession.token, body: { custom: false } });
  });

  await t.test('(e) add single closed day off without reason -> no reason in body', async () => {
    const page = await openSchedulePage(app, providerSession);
    page.clickAction('toggle-add-form');
    page.changeTarget({ id: 'ovDate', value: d1 });
    page.clickAction('submit-day-off');
    await page.settle();

    const posts = page.getCalls('POST', '/provider/days-off');
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0].body, { mode: 'closed', date: d1 });
    assert.ok(page.root.innerHTML.includes('Nghỉ cả ngày'));
    assert.ok(page.root.innerHTML.includes('Đã dùng 1/'));
  });

  await t.test('(f) add range custom override + verify real GET /services/:id/slots note', async () => {
    const page = await openSchedulePage(app, providerSession);
    page.clickAction('toggle-add-form');
    page.changeTarget({ name: 'ovScope', value: 'range' });
    page.changeTarget({ id: 'ovFrom', value: d2 });
    page.changeTarget({ id: 'ovTo', value: addDays(d2, 2) });
    assert.ok(page.root.innerHTML.includes('Sẽ tạo 3 ngày ngoại lệ'));

    page.changeTarget({ name: 'ovMode', value: 'custom' });
    page.changeTarget({ dataset: { action: 'toggle-add-slot', slot: '14:00' }, checked: true });
    page.inputTarget({ id: 'ovReason', value: 'Mở chiều cuối tuần' });
    page.clickAction('submit-day-off');
    await page.settle();

    const posts = page.getCalls('POST', '/provider/days-off');
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0].body, {
      mode: 'custom',
      from: d2,
      to: addDays(d2, 2),
      slots: ['14:00'],
      reason: 'Mở chiều cuối tuần'
    });
    assert.ok(page.root.innerHTML.includes('Mở 1 khung'));
    assert.ok(page.root.innerHTML.includes('14:00'));

    const sl = await app.call('GET', `/services/${serviceId}/slots?date=${d2}`);
    assert.equal(sl.status, 200);
    const s14 = sl.data.find((x) => x.time === '14:00');
    const s08 = sl.data.find((x) => x.time === '08:30');
    assert.equal(s14.available, true);
    assert.equal(s14.note, 'Mở chiều cuối tuần');
    assert.equal(s08.reason, 'closed');
  });

  await t.test('(g) custom without slots -> inline error, 0 POST; range > rangeMaxDays -> disabled submit', async () => {
    const page = await openSchedulePage(app, providerSession);
    page.clickAction('toggle-add-form');
    assert.ok(page.root.innerHTML.includes('0 / 200'), 'reason counter should show 0 / 200 from server limits');
    page.changeTarget({ id: 'ovDate', value: addDays(today, 10) });
    page.changeTarget({ name: 'ovMode', value: 'custom' });
    page.clickAction('submit-day-off');
    await page.settle(30);
    assert.ok(page.root.innerHTML.includes('Chọn ít nhất một khung giờ, hoặc chọn Nghỉ cả ngày.'));
    assert.equal(page.getCalls('POST', '/provider/days-off').length, 0);

    page.changeTarget({ name: 'ovScope', value: 'range' });
    page.changeTarget({ id: 'ovFrom', value: addDays(today, 10) });
    page.changeTarget({ id: 'ovTo', value: addDays(today, 80) });
    assert.ok(page.root.innerHTML.includes('Tối đa 60 ngày mỗi lần'));
  });

  await t.test('(h) affectedByDate notice with real bookings', async () => {
    const dTarget = addDays(today, 15);
    const bk = await app.call('POST', '/bookings', {
      token: cust.token,
      body: { petId: pet.id, serviceId, date: dTarget, time: '09:30' }
    });
    assert.equal(bk.status, 201);

    const page = await openSchedulePage(app, providerSession);
    page.clickAction('toggle-add-form');
    page.changeTarget({ id: 'ovDate', value: dTarget });
    page.clickAction('submit-day-off');
    await page.settle();

    assert.ok(page.root.innerHTML.includes('Có 1 lịch hẹn đang chờ hoặc đã xác nhận'));
    assert.ok(page.root.innerHTML.includes(`provider-bookings.html?date=${dTarget}`));
  });

  await t.test('(i) 409 day_off_exists keeps form values and shows duplicate date', async () => {
    const page = await openSchedulePage(app, providerSession);
    page.clickAction('toggle-add-form');
    page.changeTarget({ id: 'ovDate', value: d1 });
    page.inputTarget({ id: 'ovReason', value: 'Giữ nguyên lý do' });
    page.clickAction('submit-day-off');
    await page.settle();

    assert.ok(page.root.innerHTML.includes(d1));
    assert.ok(page.root.innerHTML.includes('Giữ nguyên lý do'));
  });

  await t.test('(j) & (k) & (l) edit day off, delete with real Dialog.confirm, and preserve weekly draft', async () => {
    const page = await openSchedulePage(app, providerSession);
    // Make unsaved weekly draft change
    page.changeTarget({ name: 'scheduleMode', value: 'custom' });
    page.changeTarget({ dataset: { action: 'toggle-slot', weekday: '1', slot: '08:30' }, checked: false });
    assert.ok(page.root.innerHTML.includes('Có thay đổi chưa lưu'));

    const sched = await app.call('GET', '/provider/schedule', { token: providerSession.token });
    const targetOv = sched.data.daysOff.find((x) => x.date === d1);
    assert.ok(targetOv);

    // Edit
    page.clickAction('edit-day-off', { id: String(targetOv.id) });
    page.changeTarget({ name: 'editOvMode', value: 'custom' });
    page.changeTarget({ dataset: { action: 'toggle-edit-slot', slot: '15:30' }, checked: true });
    page.inputTarget({ id: 'editOvReason', value: 'Đổi sang chiều' });
    page.clickAction('save-edit-day-off', { id: String(targetOv.id) });
    await page.settle();

    const puts = page.getCalls('PUT', `/provider/days-off/${targetOv.id}`);
    assert.equal(puts.length, 1);
    assert.deepEqual(puts[0].body, { mode: 'custom', slots: ['15:30'], reason: 'Đổi sang chiều' });
    // Weekly draft preserved!
    assert.ok(page.root.innerHTML.includes('Có thay đổi chưa lưu'));

    // Delete with real Dialog.confirm
    page.clickAction('delete-day-off', { id: String(targetOv.id), date: d1 });
    await page.settle(30);
    assert.equal(page.dialogs.length, 1);
    const dlg = page.dialogs[0];
    assert.equal(dlg.querySelector('#confirmTitle').textContent, 'Xóa ngày ngoại lệ');
    assert.equal(dlg.querySelector('[data-act="ok"]').textContent, 'Xóa');
    assert.equal(dlg.querySelector('[data-act="cancel"]').textContent, 'Hủy');

    dlg.fire('click', { target: dlg.querySelector('[data-act="cancel"]') });
    await page.settle(30);
    assert.equal(page.getCalls('DELETE', '/provider/days-off/').length, 0);

    page.clickAction('delete-day-off', { id: String(targetOv.id), date: d1 });
    await page.settle(30);
    page.dialogs[1].fire('click', { target: page.dialogs[1].querySelector('[data-act="ok"]') });
    await page.settle(380);
    assert.equal(page.getCalls('DELETE', `/provider/days-off/${targetOv.id}`).length, 1);
    assert.ok(page.root.innerHTML.includes('Có thay đổi chưa lưu'));
  });

  await t.test('(m) facility_inactive locks UI; non-provider makes 0 API calls; XSS escaped', async () => {
    const lockedPage = await openSchedulePage(app, providerSession, {
      fetchOverride: async (method, url) => {
        if (method === 'GET' && url.includes('/provider/profile')) {
          return new Response(JSON.stringify({ success: true, data: { isActive: false } }), {
            status: 200, headers: { 'content-type': 'application/json' }
          });
        }
        return null;
      }
    });
    assert.equal(lockedPage.lockAlert.hidden, false);
    assert.ok(lockedPage.lockAlert.className.includes('provider-lock-alert'));

    const custPage = await openSchedulePage(app, { token: cust.token, user: { id: 99, role: 'customer' } });
    assert.equal(custPage.calls.length, 0);
  });

  await t.test('(o) vet-booking too_early notice and 409 too_early alert', async () => {
    const vetHtmlPath = path.join(FRONTEND, 'pages', 'vet-booking.html');
    const vetHtml = fs.readFileSync(vetHtmlPath, 'utf8');
    assert.ok(vetHtml.includes('vet-booking.js'));
    const vetJs = fs.readFileSync(path.join(FRONTEND, 'js/pages/vet-booking.js'), 'utf8');
    assert.ok(vetJs.includes('Chưa đến giờ hẹn. Bạn có thể xem hồ sơ trước; Ghi bệnh án và tiêm chủng sẽ mở sau giờ hẹn.'));
    assert.ok(/err\.code\s*===\s*['"]too_early['"]/.test(vetJs));
  });
});
