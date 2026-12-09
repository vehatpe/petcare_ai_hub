'use strict';

/**
 * S32 Việc 0.1 — Contract trang admin-users (khối hồ sơ cơ sở): nạp script thật theo <script src> của HTML thật,
 * fetch trỏ về app thật + DB giả. Không tự bơm AuthService/Fmt/Panel giả.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startTestApp } = require('./helpers/harness');

const FRONTEND = path.resolve(__dirname, '..', '..', 'frontend');
const HTML_PATH = path.join(FRONTEND, 'pages', 'admin-users.html');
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

function openPage(app, { token, user }, handler) {
  const elements = new Map();
  const dl = [];
  const document = {
    documentElement: { classList: { add() {}, remove() {} }, dataset: {}, style: { setProperty() {} } },
    body: Object.assign(makeEl('body'), { hasAttribute: () => false, getAttribute: (k) => (k === 'data-page-auth' ? 'admin' : null) }),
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
  const location = { protocol: 'http:', hostname: 'localhost', port: '3000', pathname: '/pages/admin-users.html', search: '', href: 'http://localhost:3000/pages/admin-users.html', assign() {}, replace() {} };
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
    el: (id) => document.getElementById(id), calls, ctx,
    async boot() {
      await Promise.all(dl.map((fn) => fn({})));
      // Chờ có điều kiện thay vì ngủ cố định: máy chậm/đang bận vẫn render kịp.
      const end = Date.now() + 5000;
      while (Date.now() < end) {
        const h = document.getElementById('userListContainer')._html;
        if (h && !h.includes('panel-loading')) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      await new Promise((r) => setTimeout(r, 30));
    }
  };
}


async function makeProvider(app, admin, n, orgName) {
  const email = `fac${n}@clinic.vn`;
  const reg = await app.call('POST', '/auth/register', { body: {
    role: 'provider', fullName: `Chủ ${n}`, email, phone: `09150000${n}0`, password: 'Password123!',
    orgName, orgType: 'clinic', orgArea: 'Quận 1, TP.HCM', licenseNo: `GP-${n}`, taxCode: `031234567${n}`
  } });
  assert.equal(reg.status, 201);
  return reg.data.user;
}

test('S32 admin-users: khối hồ sơ cơ sở hiện hành', async (t) => {
  const app = await startTestApp();
  t.after(app.close);
  const admin = await app.loginStaff('admin');
  const session = { token: admin.token, user: { id: admin.user.id, role: 'admin', fullName: admin.user.fullName } };

  const edited = await makeProvider(app, admin, 1, 'Phòng Khám Sửa');
  const untouched = await makeProvider(app, admin, 2, 'Phòng Khám Trống');
  const pending = await makeProvider(app, admin, 3, 'Phòng Khám Chờ');
  for (const u of [edited, untouched]) {
    assert.equal((await app.call('POST', `/admin/users/${u.id}/approve`, { token: admin.token })).status, 200);
  }
  const login = await app.call('POST', '/auth/login', { body: { identifier: 'fac1@clinic.vn', password: 'Password123!' } });
  const put = await app.call('PUT', '/provider/profile', { token: login.data.token, body: {
    address: '99 Lê Lợi, Q.1', phone: '0909111222', description: '<img src=x onerror=alert(1)> Mô tả', licenseNo: 'GP-MOI', taxCode: '0109876543' } });
  assert.equal(put.status, 200);

  const page = openPage(app, session);
  await page.boot();
  const ctxFmt = page.ctx.Fmt;
  const html = page.el('userListContainer')._html;

  const card = (name) => {
    const cards = html.split('<li class="pet-row"').slice(1);
    const found = cards.find((c) => c.includes(name));
    assert.ok(found, `thẻ ${name}`);
    return found;
  };

  await t.test('provider đã sửa: hiện địa chỉ, SĐT cơ sở, số GP, MST, mô tả; nhãn SĐT tài khoản', () => {
    const h = card('Chủ 1');
    assert.ok(h.includes('99 Lê Lợi, Q.1'));
    assert.ok(h.includes('0909111222'));
    assert.ok(h.includes('GP-MOI'));
    assert.ok(h.includes('0109876543'));
    assert.ok(h.includes('SĐT cơ sở'));
    assert.ok(h.includes('SĐT tài khoản'));
  });

  await t.test('mô tả chứa HTML được thoát (không có thẻ img thật)', () => {
    assert.ok(!html.includes('<img src=x'), 'không được chèn thẻ img thô');
    assert.ok(html.includes('&lt;img'));
  });

  await t.test('provider đã duyệt nhưng chưa nhập: "Chưa cập nhật"', () => {
    assert.ok(card('Chủ 2').includes('Chưa cập nhật'));
  });

  await t.test('provider chờ duyệt: không có khối hồ sơ cơ sở', () => {
    assert.ok(!card('Chủ 3').includes('admin-facility'));
  });

  await t.test('S32.1 F4: khối hồ sơ không còn style=; lớp mới đều có CSS', () => {
    const blocks = html.split('<div class="admin-facility">').slice(1).map((b) => b.slice(0, b.indexOf('</div>')));
    assert.equal(blocks.length, 2, 'đúng 2 provider đã duyệt có khối hồ sơ');
    for (const b of blocks) assert.ok(!/style=/.test(b), 'khối hồ sơ không có style=');
    const css = fs.readFileSync(path.join(FRONTEND, 'css', 'dashboard.css'), 'utf8') + fs.readFileSync(path.join(FRONTEND, 'css', 'pages.css'), 'utf8');
    for (const cls of ['admin-facility', 'admin-facility-desc', 'admin-facility-empty']) {
      assert.ok(new RegExp(`\\.${cls}\\b`).test(css), `thiếu CSS .${cls}`);
    }
    assert.match(css, /\.admin-facility-desc\s*\{[^}]*line-clamp:\s*2/);
  });

  await t.test('S32.1 F4: Mô tả cắt gọn có title đầy đủ; dòng "Cập nhật hồ sơ" đúng giờ; chưa có → "Chưa cập nhật"', () => {
    const h = card('Chủ 1');
    assert.match(h, /class="admin-facility-desc" title="[^"]*Mô tả[^"]*"/);
    assert.ok(!/title="[^"]*<img/.test(h), 'title đã được thoát HTML');
    assert.ok(h.includes('Cập nhật hồ sơ'));
    const expected = ctxFmt.dateTime(put.data.updatedAt);
    assert.ok(expected && h.includes(expected), `hiện ${expected}`);
    const h2 = card('Chủ 2');
    assert.match(h2, /Cập nhật hồ sơ:<\/strong> <span class="admin-facility-empty">Chưa cập nhật/);
  });
});
