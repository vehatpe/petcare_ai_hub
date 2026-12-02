'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');

const { startTestApp } = require('./helpers/harness');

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

function makeEvent(type, init = {}, defaultTarget = null) {
  return {
    type,
    target: init.target || defaultTarget,
    currentTarget: init.currentTarget || defaultTarget,
    defaultPrevented: false,
    ...init,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() {}
  };
}

function createDom(bodyAuth = 'provider') {
  const els = new Map();
  class El {
    constructor(id = '', tag = 'DIV') {
      this.id = id;
      this.tagName = tag.toUpperCase();
      this._html = '';
      this._text = '';
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.value = '';
      this.files = [];
      this.dataset = {};
      this.style = { setProperty() {}, removeProperty() {} };
      this.attributes = new Map();
      this._listeners = new Map();
      this.children = [];
      this.classList = {
        _s: new Set(),
        add: (...c) => c.forEach((x) => this.classList._s.add(x)),
        remove: (...c) => c.forEach((x) => this.classList._s.delete(x)),
        toggle: (c, f) => (f === undefined ? (this.classList._s.has(c) ? (this.classList._s.delete(c), false) : (this.classList._s.add(c), true)) : (f ? this.classList._s.add(c) : this.classList._s.delete(c), !!f)),
        contains: (c) => this.classList._s.has(c)
      };
    }
    set innerHTML(v) { this._html = String(v ?? ''); this.children = []; }
    get innerHTML() { return this._html; }
    set textContent(v) { this._text = String(v ?? ''); this._html = this._text; this.children = []; }
    get textContent() { return this._text; }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    hasAttribute(k) { return this.attributes.has(k); }
    removeAttribute(k) { this.attributes.delete(k); }
    appendChild(c) { this.children.push(c); return c; }
    remove() {}
    focus() {}
    blur() {}
    click() {}
    closest() { return null; }
    addEventListener(t, fn) {
      if (!this._listeners.has(t)) this._listeners.set(t, []);
      this._listeners.get(t).push(fn);
    }
    async dispatchEvent(ev) {
      const e = typeof ev === 'string' ? makeEvent(ev, {}, this) : makeEvent(ev.type, ev, this);
      for (const fn of this._listeners.get(e.type) || []) await fn(e);
      return !e.defaultPrevented;
    }
    async dispatch(t, ev = {}) {
      return this.dispatchEvent(makeEvent(t, ev, this));
    }
    querySelector() { return new El('', 'BUTTON'); }
    querySelectorAll() { return []; }
  }

  function getOrCreate(id, tag = 'DIV') {
    if (!els.has(id)) els.set(id, new El(id, tag));
    return els.get(id);
  }

  const docListeners = new Map();
  const body = new El('body', 'BODY');
  body.dataset = { pageAuth: bodyAuth };

  const document = {
    title: '',
    body,
    documentElement: new El('html', 'HTML'),
    getElementById: (id) => getOrCreate(id),
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => new El('', tag),
    addEventListener: (t, fn) => {
      if (!docListeners.has(t)) docListeners.set(t, []);
      docListeners.get(t).push(fn);
    },
    dispatchEvent: async (ev) => {
      const e = typeof ev === 'string' ? makeEvent(ev, {}, document) : ev;
      for (const fn of docListeners.get(e.type) || []) await fn(e);
    }
  };

  return { document, els, getOrCreate, El };
}

function makeStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); }
  };
}

class FakeFormData {
  constructor() { this.fields = []; }
  append(name, value, filename) { this.fields.push({ name, value, filename }); }
}

function loadPageIntoVm({ htmlPath, bodyAuth, url, sessionJson, fetchImpl, openImpl }) {
  const { document, els, getOrCreate, El } = createDom(bodyAuth);
  const sessionStorage = makeStorage(sessionJson ? { petcare_session: sessionJson } : {});
  const localStorage = makeStorage();

  const sessionUser = (() => { try { return sessionJson ? JSON.parse(sessionJson).user : null; } catch (_) { return null; } })();
  const wrappedFetch = async (u, opts) => {
    if (String(u).split('?')[0].endsWith('/auth/me')) {
      return { ok: true, status: 200, json: async () => ({ success: true, data: { user: sessionUser } }) };
    }
    return fetchImpl(u, opts);
  };

  const ctx = {
    console,
    // unref: Api.download hẹn revokeObjectURL sau 60s; không để timer đó giữ tiến trình test sống.
    setTimeout: (fn, ms, ...a) => { const h = setTimeout(fn, ms, ...a); if (h && h.unref) h.unref(); return h; },
    clearTimeout,
    URL,
    URLSearchParams,
    FormData: FakeFormData,
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    document,
    sessionStorage,
    localStorage,
    fetch: wrappedFetch,
    open: openImpl || (() => ({ closed: false, location: { href: '' }, close() { this.closed = true; } })),
    location: { protocol: 'http:', hostname: 'localhost', port: '3000', pathname: '/pages/' + path.basename(htmlPath), search: new URL(url).search, href: url, replace(u) { this.href = u; }, reload() {} },
    history: { replaceState() {} },
    matchMedia: () => ({ matches: false }),
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {}
  };
  ctx.window = ctx;
  ctx.window.URL = Object.assign(function (u, b) { return new URL(u, b); }, {
    createObjectURL: () => 'blob:http://localhost:3000/fake-doc',
    revokeObjectURL: () => {}
  });
  ctx.window.document = document;
  ctx.window.sessionStorage = sessionStorage;
  ctx.window.localStorage = localStorage;

  vm.createContext(ctx);
  for (const scriptPath of extractPageScripts(htmlPath)) {
    const code = fs.readFileSync(scriptPath, 'utf8');
    vm.runInContext(code, ctx, { filename: scriptPath });
  }
  return { ctx, document, els, getOrCreate, El, sessionStorage };
}

function makePdfBuffer() {
  return Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('test-pdf-content')]);
}

async function seedUsersAndProvider(app) {
  const { models, testHelpers } = app;
  const hash = await bcrypt.hash('ValidPass@123', 4);
  const providerUser = await models.users.create({
    id: crypto.randomUUID(),
    fullName: 'Đối tác A',
    email: 'provider-s25@example.com',
    phone: '0901111222',
    passwordHash: hash,
    role: 'provider',
    status: 'active',
    providerId: 'prov-s25-1',
    orgName: 'Phòng khám Thú Y S25',
    orgArea: 'Quận 1'
  });
  testHelpers.state.providers.push({
    id: 'prov-s25-1',
    name: 'Phòng khám Thú Y S25',
    area: 'Quận 1',
    type: 'clinic',
    active: true,
    isSample: false,
    address: null,
    phone: null,
    description: null,
    licenseNo: null,
    taxCode: null,
    updatedAt: null
  });
  await models.users.create({
    id: crypto.randomUUID(),
    fullName: 'Đối tác Chờ Duyệt',
    email: 'pending-s25@example.com',
    phone: '0903333444',
    passwordHash: hash,
    role: 'provider',
    status: 'pending',
    providerId: null,
    orgName: 'Cơ sở Chờ',
    orgArea: 'Quận 3'
  });
  const adminUser = await models.users.create({
    id: crypto.randomUUID(),
    fullName: 'Quản trị viên S25',
    email: 'admin-s25@example.com',
    phone: '0905555666',
    passwordHash: hash,
    role: 'admin',
    status: 'active'
  });
  return { providerUser, adminUser };
}

test('S25 Api.download: Blob on 200, ApiError on 404 JSON, network error, and 401 token_revoked clears session', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 's25-dl-'));
  try {
    const app = await startTestApp({ env: { PRIVATE_UPLOAD_DIR: tmpDir } });
    try {
      const { providerUser } = await seedUsersAndProvider(app);
      const loginRes = await fetch(`${app.baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: providerUser.email, password: 'ValidPass@123' })
      });
      const loginBody = await loginRes.json();
      const sessionJson = JSON.stringify({ token: loginBody.data.token, user: loginBody.data.user });

      const { ctx, sessionStorage } = loadPageIntoVm({
        htmlPath: path.join(PAGES_DIR, 'provider-profile.html'),
        bodyAuth: 'provider',
        url: 'http://localhost:3000/pages/provider-profile.html',
        sessionJson,
        fetchImpl: async (u, opts) => {
          if (String(u).endsWith('/test-ok')) {
            return { ok: true, status: 200, blob: async () => ({ type: 'application/pdf', size: 12 }) };
          }
          if (String(u).endsWith('/test-404')) {
            return { ok: false, status: 404, json: async () => ({ success: false, code: 'not_found', message: 'Không tìm thấy tệp.' }) };
          }
          if (String(u).endsWith('/test-net')) {
            throw new Error('ECONNREFUSED');
          }
          if (String(u).endsWith('/test-401')) {
            return { ok: false, status: 401, json: async () => ({ success: false, code: 'token_revoked', message: 'Phiên hết hạn.' }) };
          }
          return { ok: true, status: 200, json: async () => ({ success: true, data: {} }) };
        }
      });

      const blob = await ctx.Api.download('/test-ok');
      assert.equal(blob.type, 'application/pdf');

      await assert.rejects(() => ctx.Api.download('/test-404'), (err) => err.status === 404 && err.code === 'not_found' && err.message === 'Không tìm thấy tệp.');
      await assert.rejects(() => ctx.Api.download('/test-net'), (err) => err.status === 0 && err.code === 'network');
      await assert.rejects(() => ctx.Api.download('/test-401'), (err) => err.status === 401 && err.code === 'token_revoked');
      assert.equal(sessionStorage.getItem('petcare_session'), null);
    } finally {
      await app.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('S25 provider-profile: upload, view, delete license document, client validation, and lock behavior', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 's25-prov-'));
  try {
    const app = await startTestApp({ env: { PRIVATE_UPLOAD_DIR: tmpDir } });
    try {
      const { providerUser } = await seedUsersAndProvider(app);
      const loginRes = await fetch(`${app.baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: providerUser.email, password: 'ValidPass@123' })
      });
      const loginBody = await loginRes.json();
      const sessionJson = JSON.stringify({ token: loginBody.data.token, user: loginBody.data.user });

      const calls = [];
      const toasts = [];
      const openedTabs = [];
      let profileState = {
        id: 'prov-s25-1',
        name: 'Phòng khám Thú Y S25',
        area: 'Quận 1',
        type: 'clinic',
        address: '123 Lê Lợi',
        phone: '0901111222',
        description: '',
        licenseNo: '',
        taxCode: '',
        hasLicenseDocument: false,
        licenseDocumentUpdatedAt: null,
        isActive: true
      };

      const { ctx, document, getOrCreate } = loadPageIntoVm({
        htmlPath: path.join(PAGES_DIR, 'provider-profile.html'),
        bodyAuth: 'provider',
        url: 'http://localhost:3000/pages/provider-profile.html',
        sessionJson,
        openImpl: () => {
          const t = { closed: false, location: { href: '' }, close() { this.closed = true; } };
          openedTabs.push(t);
          return t;
        },
        fetchImpl: async (u, opts = {}) => {
          const urlStr = String(u);
          calls.push({ url: urlStr, method: opts.method || 'GET', body: opts.body });
          if (urlStr.endsWith('/provider/profile') && (!opts.method || opts.method === 'GET')) {
            return { ok: true, status: 200, json: async () => ({ success: true, data: profileState }) };
          }
          if (urlStr.endsWith('/provider/profile/license-document') && opts.method === 'PUT') {
            profileState = { ...profileState, hasLicenseDocument: true, licenseDocumentUpdatedAt: '2026-11-28T10:00:00.000Z' };
            return { ok: true, status: 200, json: async () => ({ success: true, data: { hasLicenseDocument: true, licenseDocumentUpdatedAt: profileState.licenseDocumentUpdatedAt } }) };
          }
          if (urlStr.endsWith('/provider/profile/license-document') && (!opts.method || opts.method === 'GET')) {
            return { ok: true, status: 200, blob: async () => ({ type: 'application/pdf', size: 100 }) };
          }
          if (urlStr.endsWith('/provider/profile/license-document') && opts.method === 'DELETE') {
            profileState = { ...profileState, hasLicenseDocument: false, licenseDocumentUpdatedAt: null };
            return { ok: true, status: 200, json: async () => ({ success: true, data: { hasLicenseDocument: false, licenseDocumentUpdatedAt: null } }) };
          }
          return { ok: true, status: 200, json: async () => ({ success: true, data: profileState }) };
        }
      });

      Object.assign(ctx.Toast, {
        show: (o) => toasts.push(o),
        success: (m) => toasts.push({ type: 'success', message: m }),
        error: (m) => toasts.push({ type: 'error', message: m }),
        info: (m) => toasts.push({ type: 'info', message: m }),
        warning: (m) => toasts.push({ type: 'warning', message: m })
      });
      if (ctx.Dialog) Object.assign(ctx.Dialog, { confirm: async () => true });
      else ctx.Dialog = { confirm: async () => true };

      // Real DOM replaces the buttons when innerHTML is re-rendered (old listeners vanish); mimic that.
      const statusEl = getOrCreate('licenseDocStatus');
      Object.defineProperty(statusEl, 'innerHTML', {
        get() { return this._html; },
        set(v) {
          this._html = String(v ?? '');
          ['uploadLicenseBtn', 'viewLicenseBtn', 'replaceLicenseBtn', 'deleteLicenseBtn'].forEach((id) => getOrCreate(id)._listeners.clear());
        }
      });

      await document.dispatchEvent('DOMContentLoaded');
      await new Promise((r) => setTimeout(r, 20));

      const container = getOrCreate('profileContainer');
      assert.match(container.innerHTML, /Chưa tải tệp giấy phép\. Việc này không bắt buộc\./);
      assert.match(container.innerHTML, /Tải tệp giấy phép/);

      // Client-side invalid type (.gif) -> no API call
      const callsBeforeInvalid = calls.length;
      const input = getOrCreate('licenseDocInput');
      input.files = [{ type: 'image/gif', size: 1024, name: 'bad.gif' }];
      await input.dispatch('change');
      assert.equal(calls.length, callsBeforeInvalid);
      assert.ok(toasts.some((t) => t.type === 'error' && /PDF, PNG hoặc JPEG/.test(t.message)));

      // Client-side > 5MB -> no API call
      input.files = [{ type: 'application/pdf', size: 6 * 1024 * 1024, name: 'big.pdf' }];
      await input.dispatch('change');
      assert.equal(calls.length, callsBeforeInvalid);
      assert.ok(toasts.some((t) => t.type === 'error' && /5 MB/.test(t.message)));

      // Valid PDF upload -> PUT FormData with 'document'
      input.files = [{ type: 'application/pdf', size: 1024, name: 'license.pdf' }];
      await input.dispatch('change');
      const putCall = calls.find((c) => c.method === 'PUT' && c.url.endsWith('/provider/profile/license-document'));
      assert.ok(putCall);
      assert.equal(putCall.body.fields[0].name, 'document');
      assert.match(getOrCreate('licenseDocStatus').innerHTML, /Đã tải lên ngày \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}/);
      assert.match(getOrCreate('licenseDocStatus').innerHTML, /Xem/);
      assert.match(getOrCreate('licenseDocStatus').innerHTML, /Thay tệp/);
      assert.match(getOrCreate('licenseDocStatus').innerHTML, /Xóa/);

      // View -> Api.download + open tab
      await getOrCreate('viewLicenseBtn').dispatch('click');
      assert.ok(calls.some((c) => c.method === 'GET' && c.url.endsWith('/provider/profile/license-document')));
      assert.equal(openedTabs.length, 1);
      assert.equal(openedTabs[0].location.href, 'blob:http://localhost:3000/fake-doc');

      // Delete -> Dialog.confirm + DELETE -> empty state
      await getOrCreate('deleteLicenseBtn').dispatch('click');
      assert.ok(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/provider/profile/license-document')));
      assert.match(getOrCreate('licenseDocStatus').innerHTML, /Chưa tải tệp giấy phép\. Việc này không bắt buộc\./);
    } finally {
      await app.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('S25 admin-users: renders View License button for approved provider with doc, text for without doc, nothing for pending', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 's25-adm-'));
  try {
    const app = await startTestApp({ env: { PRIVATE_UPLOAD_DIR: tmpDir } });
    try {
      const { adminUser } = await seedUsersAndProvider(app);
      const loginRes = await fetch(`${app.baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: adminUser.email, password: 'ValidPass@123' })
      });
      const loginBody = await loginRes.json();
      const sessionJson = JSON.stringify({ token: loginBody.data.token, user: loginBody.data.user });

      const calls = [];
      const openedTabs = [];
      const usersPayload = {
        users: [
          { id: 'u1', fullName: 'Provider Có Tệp', email: 'p1@e.com', phone: '0901', role: 'provider', status: 'active', providerId: 'prov-1', orgName: 'Cơ sở 1', orgArea: 'Q1', hasLicenseDocument: true, licenseDocumentUpdatedAt: '2026-11-28T05:00:00.000Z', createdAt: '2026-11-28T05:00:00.000Z' },
          { id: 'u2', fullName: 'Provider Chưa Tệp', email: 'p2@e.com', phone: '0902', role: 'provider', status: 'active', providerId: 'prov-2', orgName: 'Cơ sở 2', orgArea: 'Q2', hasLicenseDocument: false, licenseDocumentUpdatedAt: null, createdAt: '2026-11-28T05:00:00.000Z' },
          { id: 'u3', fullName: 'Provider Pending', email: 'p3@e.com', phone: '0903', role: 'provider', status: 'pending', providerId: null, orgName: 'Cơ sở 3', orgArea: 'Q3', hasLicenseDocument: false, licenseDocumentUpdatedAt: null, createdAt: '2026-11-28T05:00:00.000Z' }
        ]
      };

      const { ctx, document, getOrCreate, El } = loadPageIntoVm({
        htmlPath: path.join(PAGES_DIR, 'admin-users.html'),
        bodyAuth: 'admin',
        url: 'http://localhost:3000/pages/admin-users.html',
        sessionJson,
        openImpl: () => {
          const t = { closed: false, location: { href: '' }, close() { this.closed = true; } };
          openedTabs.push(t);
          return t;
        },
        fetchImpl: async (u) => {
          const urlStr = String(u);
          calls.push(urlStr);
          if (urlStr.includes('/admin/users')) {
            return { ok: true, status: 200, json: async () => ({ success: true, data: usersPayload, meta: { page: 1, limit: 20, total: 3, totalPages: 1 } }) };
          }
          if (urlStr.endsWith('/admin/providers/prov-1/license-document')) {
            return { ok: true, status: 200, blob: async () => ({ type: 'image/png', size: 64 }) };
          }
          return { ok: true, status: 200, json: async () => ({ success: true, data: {} }) };
        }
      });

      ctx.Pager = { render: () => '', bind: () => {} };
      await document.dispatchEvent('DOMContentLoaded');
      await new Promise((r) => setTimeout(r, 20));

      const listHtml = getOrCreate('userListContainer').innerHTML;
      assert.match(listHtml, /data-action="view-license" data-provider-id="prov-1"/);
      assert.match(listHtml, /Xem giấy phép/);
      assert.match(listHtml, /Cập nhật 28\/11\/2026/);
      assert.match(listHtml, /Tạo ngày:<\/strong> 28\/11\/2026/);
      assert.doesNotMatch(listHtml, /tải lên \)/);
      assert.doesNotMatch(listHtml, /Tạo ngày:<\/strong> —/);
      assert.match(listHtml, /title="Xem giấy phép \(cập nhật 28\/11\/2026 \d{2}:\d{2}\)"/);
      assert.match(listHtml, /Chưa có tệp giấy phép/);

      // Fmt.dateOnly & Fmt.dateTime unit checks
      assert.equal(ctx.Fmt.dateOnly('2026-11-28T05:00:00.000Z'), '28/11/2026');
      assert.equal(ctx.Fmt.dateOnly('2026-11-28'), '28/11/2026');
      assert.equal(ctx.Fmt.dateOnly(null), '');
      assert.equal(ctx.Fmt.dateOnly('not-a-date'), '');
      assert.match(ctx.Fmt.dateTime('2026-11-28T05:00:00.000Z'), /^28\/11\/2026 \d{2}:\d{2}$/);
      assert.equal(ctx.Fmt.dateTime(null), '');
      assert.equal(ctx.Fmt.dateTime('not-a-date'), '');

      // Click view-license button via event delegation
      const fakeBtn = new El('', 'BUTTON');
      fakeBtn.setAttribute('data-action', 'view-license');
      fakeBtn.setAttribute('data-provider-id', 'prov-1');
      const fakeTarget = { closest: (sel) => (sel === '[data-action]' ? fakeBtn : null) };
      await getOrCreate('userListContainer').dispatch('click', { target: fakeTarget });

      assert.ok(calls.some((u) => u.endsWith('/admin/providers/prov-1/license-document')));
      assert.equal(openedTabs.length, 1);
      assert.equal(openedTabs[0].location.href, 'blob:http://localhost:3000/fake-doc');
    } finally {
      await app.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
