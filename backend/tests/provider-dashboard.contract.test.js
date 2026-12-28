'use strict';

/**
 * S32 Việc 3 — Contract trang provider-dashboard: nạp script thật theo <script src> của HTML thật,
 * fetch trỏ về app thật + DB giả. Không tự bơm AuthService/Fmt/Panel giả.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startTestApp } = require('./helpers/harness');
const { nowInTz } = require('../src/utils/time');

const FRONTEND = path.resolve(__dirname, '..', '..', 'frontend');
const HTML_PATH = path.join(FRONTEND, 'pages', 'provider-dashboard.html');
const HTML = fs.readFileSync(HTML_PATH, 'utf8');
const SCRIPT_NAMES_SKIPPED = new Set(['auth-gate.js', 'header.js']); // cổng/ header có test riêng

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

function openPage(app, { token, user }, handler) {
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
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    const apiPath = String(url).replace(/^https?:\/\/[^/]+/, '').replace('/api/v1', '');
    calls.push(apiPath);
    if (handler) { const h = await handler(apiPath); if (h) return h; }
    const r = await app.call(opts.method || 'GET', apiPath, { token, body: opts.body ? JSON.parse(opts.body) : undefined });
    return { ok: r.status < 300, status: r.status, json: async () => r.body };
  };
  const location = { protocol: 'http:', hostname: 'localhost', port: '3000', pathname: '/pages/provider-dashboard.html', search: '', href: 'http://localhost:3000/pages/provider-dashboard.html', assign() {}, replace() {} };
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
    el: (id) => document.getElementById(id), calls,
    async boot() { for (const fn of dl) fn({}); await new Promise((r) => setTimeout(r, 60)); }
  };
}

async function makeProvider(app, admin, n = 1) {
  const email = `dash${n}@clinic.vn`;
  const reg = await app.call('POST', '/auth/register', { body: {
    role: 'provider', fullName: `Chủ ${n}`, email, phone: `09140000${n}0`, password: 'Password123!',
    orgName: `Phòng Khám <b>${n}</b>`, orgType: 'clinic', orgArea: 'Quận 1, TP.HCM', licenseNo: `GP-${n}`, taxCode: `031234567${n}`
  } });
  assert.equal(reg.status, 201);
  await app.call('POST', `/admin/users/${reg.data.user.id}/approve`, { token: admin.token });
  const login = await app.call('POST', '/auth/login', { body: { identifier: email, password: 'Password123!' } });
  return { token: login.data.token, user: login.data.user };
}

test('S32 provider-dashboard contract', async (t) => {
  const app = await startTestApp();
  t.after(app.close);
  const admin = await app.loginStaff('admin');
  const P = await makeProvider(app, admin);
  const st = app.testHelpers.state;
  const today = nowInTz(app.clock.current, app.config.timezone).date;
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
  const prov = P.user.providerId;

  await t.test('script: service nằm sau auth.service.js, page script nằm cuối; không dùng res.data/style=/console.', () => {
    const names = scriptsOf(HTML).map((p) => path.basename(p));
    assert.ok(names.indexOf('provider-dashboard.service.js') > names.indexOf('auth.service.js'));
    assert.ok(names.indexOf('dashboard-provider.js') > names.indexOf('header.js'));
    assert.match(HTML, /data-page-auth="provider"/);
    assert.ok(!/style="/.test(HTML));
    for (const f of ['js/pages/dashboard-provider.js', 'js/services/provider-dashboard.service.js']) {
      const src = fs.readFileSync(path.join(FRONTEND, f), 'utf8');
      assert.ok(!/res\.data|\.data\?\./.test(src), `${f}: không dùng res.data`);
      assert.ok(!/console\./.test(src), `${f}: không console.*`);
      assert.ok(!/style="/.test(src), `${f}: không style=""`);
    }
  });

  await t.test('hồ sơ thiếu: liệt kê mục còn thiếu + link provider-profile.html; quá hạn = 0 → ẩn thẻ', async () => {
    const page = openPage(app, P);
    await page.boot();
    const html = page.el('providerOverviewContainer')._html;
    assert.match(html, /Còn thiếu 4 mục/);
    for (const label of ['Địa chỉ', 'SĐT cơ sở', 'Mô tả cơ sở', 'Tệp giấy phép']) assert.ok(html.includes(label), label);
    assert.ok(html.includes('provider-profile.html'));
    assert.ok(!html.includes('quá hạn'));
    assert.equal(page.el('providerLockBanner').hidden, true);
    assert.ok(page.el('dashFacilityName').textContent.includes('<b>'), 'tên cơ sở đưa vào textContent, không parse HTML');
  });

  await t.test('có lịch: số liệu, link lọc đúng; lịch quá hạn hiện thẻ cảnh báo', async () => {
    st.bookings.push({ id: 'b1', providerId: prov, date: today, status: 'pending', userId: 'x' });
    st.bookings.push({ id: 'b2', providerId: prov, date: today, status: 'confirmed', userId: 'x' });
    st.bookings.push({ id: 'b3', providerId: prov, date: yesterday, status: 'pending', userId: 'x' });
    const page = openPage(app, P);
    await page.boot();
    const html = page.el('providerOverviewContainer')._html;
    assert.match(html, /quá hạn/i);
    assert.ok(html.includes(`provider-bookings.html?date=${today}`));
    assert.ok(html.includes('status=pending'));
    assert.ok(html.includes(`to=${yesterday}`));
  });

  await t.test('hồ sơ đầy đủ → thông báo đầy đủ, không có danh sách thiếu', async () => {
    const pr = st.providers.find((x) => x.id === prov);
    Object.assign(pr, { address: '1 A', phone: '0909111222', description: 'mô tả', licenseDocKey: 'k' });
    const page = openPage(app, P);
    await page.boot();
    const html = page.el('providerOverviewContainer')._html;
    assert.match(html, /Hồ sơ cơ sở đã đầy đủ/);
    assert.ok(!html.includes('Còn thiếu'));
  });

  await t.test('banner khóa chỉ hiện khi facility.isActive === false', async () => {
    const pr = st.providers.find((x) => x.id === prov);
    pr.active = false;
    let page = openPage(app, P);
    await page.boot();
    assert.equal(page.el('providerLockBanner').hidden, false);
    assert.match(page.el('providerLockBanner')._html, /chỉ đọc/);
    pr.active = true;
    page = openPage(app, P);
    await page.boot();
    assert.equal(page.el('providerLockBanner').hidden, true);
  });

  await t.test('lỗi 500 → panel lỗi có Thử lại; bấm Thử lại tải lại và thành công', async () => {
    let fail = true;
    const page = openPage(app, P, async (apiPath) => {
      if (fail && apiPath.startsWith('/provider/overview')) {
        return { ok: false, status: 500, json: async () => ({ success: false, message: 'Lỗi máy chủ', error: { code: 'server_error' } }) };
      }
      return null;
    });
    await page.boot();
    const c = page.el('providerOverviewContainer');
    assert.ok(c._html.includes('data-panel-retry'));
    assert.equal(page.el('providerLockBanner').hidden, true);
    fail = false;
    c.querySelector('[data-panel-retry]').fire('click');
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(c._html.includes('Lịch hôm nay'));
    assert.equal(page.calls.filter((x) => x.startsWith('/provider/overview')).length, 2);
  });

  await t.test('403 (không phải khóa cơ sở) → lỗi hiển thị, KHÔNG hiện banner khóa', async () => {
    const page = openPage(app, P, async (apiPath) => (apiPath.startsWith('/provider/overview')
      ? { ok: false, status: 403, json: async () => ({ success: false, message: 'Không có quyền', error: { code: 'forbidden' } }) }
      : null));
    await page.boot();
    assert.ok(page.el('providerOverviewContainer')._html.includes('data-panel-retry'));
    assert.equal(page.el('providerLockBanner').hidden, true);
  });

  await t.test('cơ sở spa/hotel: ẩn phần bác sĩ và nút Liên kết bác sĩ trên trang tổng quan', async () => {
    for (const orgType of ['spa', 'hotel']) {
      const page = openPage(app, { token: P.token, user: { ...P.user, orgType } });
      await page.boot();
      const html = page.el('providerOverviewContainer')._html;
      assert.ok(html.includes('<h2 id="pdTeamHeading">Dịch vụ</h2>'), orgType);
      assert.ok(html.includes('Quản lý dịch vụ'), orgType);
      assert.ok(!html.includes('provider-vet-links.html'), `${orgType}: ẩn nút Liên kết bác sĩ`);
      assert.ok(!html.includes('Bác sĩ đang hoạt động'), `${orgType}: ẩn số bác sĩ hoạt động`);
      assert.ok(!html.includes('Bác sĩ bị khóa'), `${orgType}: ẩn số bác sĩ bị khóa`);
      assert.ok(html.includes('Dịch vụ đang bán'), orgType);
      assert.ok(html.includes('Dịch vụ đang ẩn'), orgType);
    }
  });

  await t.test('người không phải provider: trang không gọi API', async () => {
    const c = await app.registerCustomer({});
    const page = openPage(app, { token: c.token, user: { id: c.user.id, role: 'customer' } });
    await page.boot();
    assert.equal(page.calls.length, 0);
  });
});
