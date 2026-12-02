'use strict';

/**
 * S32.1 F2 — provider-profile: Nhóm dịch vụ đang cung cấp: nạp script thật theo <script src> của HTML thật,
 * fetch trỏ về app thật + DB giả. Không tự bơm AuthService/Fmt/Panel giả.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startTestApp } = require('./helpers/harness');

const FRONTEND = path.resolve(__dirname, '..', '..', 'frontend');
const HTML_PATH = path.join(FRONTEND, 'pages', 'provider-profile.html');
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
  const location = { protocol: 'http:', hostname: 'localhost', port: '3000', pathname: '/pages/provider-profile.html', search: '', href: 'http://localhost:3000/pages/provider-profile.html', assign() {}, replace() {} };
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


test('S32.1 F2: provider-profile hiện nhóm dịch vụ đang cung cấp', async (t) => {
  const app = await startTestApp();
  t.after(app.close);
  const admin = await app.loginStaff('admin');
  const reg = await app.call('POST', '/auth/register', { body: {
    role: 'provider', fullName: 'Chủ Nhóm', email: 'cats@clinic.vn', phone: '0917000010', password: 'Password123!',
    orgName: 'Phòng Khám Nhóm', orgType: 'clinic', orgArea: 'Quận 1, TP.HCM' } });
  await app.call('POST', `/admin/users/${reg.data.user.id}/approve`, { token: admin.token });
  const login = await app.call('POST', '/auth/login', { body: { identifier: 'cats@clinic.vn', password: 'Password123!' } });
  const P = { token: login.data.token, user: login.data.user };
  const st = app.testHelpers.state;
  const pid = P.user.providerId;
  const render = async () => { const page = openPage(app, P); await page.boot(); return page.el('profileContainer')._html; };

  await t.test('chưa có dịch vụ → thông điệp trống + link provider-services.html', async () => {
    const html = await render();
    assert.match(html, /Nhóm dịch vụ đang cung cấp/);
    assert.match(html, /Chưa có dịch vụ đang hoạt động/);
    assert.ok(html.includes('provider-services.html'));
  });

  st.services.push({ id: 'g1', providerId: pid, category: 'grooming', categoryLabel: 'Spa & Grooming', active: true });
  st.services.push({ id: 'g2', providerId: pid, category: 'grooming', categoryLabel: 'Spa & Grooming', active: true });
  st.services.push({ id: 'm1', providerId: pid, category: 'medical', categoryLabel: 'Khám & điều trị', active: true });
  st.services.push({ id: 'h1', providerId: pid, category: 'hotel', categoryLabel: 'Lưu trú', active: false });

  await t.test('hiện đúng nhãn + số dịch vụ đang hoạt động; nhóm chỉ có dịch vụ ẩn không hiện', async () => {
    const html = await render();
    assert.ok(html.includes('Khám &amp; điều trị · 1') || html.includes('Khám & điều trị · 1'));
    assert.ok(html.includes('Spa &amp; Grooming · 2') || html.includes('Spa & Grooming · 2'));
    assert.ok(!html.includes('Lưu trú'));
    assert.match(html, /Loại hình/, '"Loại hình" vẫn hiển thị chỉ đọc');
  });

  await t.test('ẩn hết dịch vụ của một nhóm rồi tải lại → nhóm biến mất', async () => {
    st.services.find((x) => x.id === 'm1').active = false;
    const html = await render();
    assert.ok(!html.includes('điều trị'));
    assert.ok(html.includes('Grooming'));
  });

  await t.test('categoryLabel chứa HTML được thoát thành chữ', async () => {
    st.services.push({ id: 'x1', providerId: pid, category: 'emergency', categoryLabel: '<img src=x onerror=alert(1)>', active: true });
    const html = await render();
    assert.ok(!html.includes('<img src=x'), 'không được có thẻ img thô');
    assert.ok(html.includes('&lt;img'));
  });

  await t.test('tĩnh: không style="" trong khối mới, có CSS cho các lớp mới', () => {
    const css = fs.readFileSync(path.join(FRONTEND, 'css', 'dashboard.css'), 'utf8');
    for (const cls of ['profile-categories', 'profile-categories-label', 'profile-category-list', 'profile-category-empty']) {
      assert.ok(new RegExp(`\\.${cls}\\b`).test(css), `thiếu CSS .${cls}`);
    }
    const js = fs.readFileSync(path.join(FRONTEND, 'js', 'pages', 'provider-profile.js'), 'utf8');
    const block = js.slice(js.indexOf('const cats ='), js.indexOf('const lockBanner'));
    assert.ok(!/style=/.test(block));
  });
});
