'use strict';

/**
 * S31 contract test — trang "Tài khoản của tôi" (frontend/pages/account.html).
 * Nạp ĐÚNG các script thật theo <script src> của account.html (Fmt, Api, AuthService, header, account.js...).
 * Máy chủ là app thật qua harness (DB giả); fetch của trang được chuyển thẳng tới app thật.
 * Chỉ Toast.show và Dialog.confirm được thay bằng bản ghi/điều khiển được (không có DOM thật để vẽ).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');

const { startTestApp } = require('./helpers/harness');
const { createFakeStorageService } = require('./helpers/fake-storage');

const FRONTEND_DIR = path.resolve(__dirname, '..', '..', 'frontend');
const HTML_PATH = path.join(FRONTEND_DIR, 'pages', 'account.html');
const HTML = fs.readFileSync(HTML_PATH, 'utf8');
const ACCOUNT_JS = fs.readFileSync(path.join(FRONTEND_DIR, 'js', 'pages', 'account.js'), 'utf8');

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

function scriptList() {
  const out = [];
  const re = /<script\s+src="([^"]+)"/g;
  let m;
  while ((m = re.exec(HTML)) !== null) out.push(path.resolve(path.dirname(HTML_PATH), m[1]));
  return out;
}

/* ───────── DOM tối thiểu, dựng từ các id có thật trong account.html ───────── */
function makeEl(tag, id, hidden) {
  const listeners = new Map();
  const attrs = new Map();
  const classes = new Set();
  const el = {
    id,
    tagName: String(tag).toUpperCase(),
    hidden: Boolean(hidden),
    disabled: false,
    value: '',
    files: null,
    parentElement: null,
    innerHTMLWrites: 0,
    _html: '',
    _text: '',
    removed: false,
    get innerHTML() { return this._html; },
    set innerHTML(v) { this._html = String(v ?? ''); this.innerHTMLWrites += 1; this._text = this._html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(); },
    get textContent() { return this._text; },
    set textContent(v) { this._text = String(v ?? ''); this._html = this._text; },
    attributes: attrs,
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); },
    hasAttribute(k) { return attrs.has(k); },
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle: (c, f) => { const on = f === undefined ? !classes.has(c) : Boolean(f); if (on) classes.add(c); else classes.delete(c); return on; }
    },
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
    removeEventListener() {},
    /** Chạy các listener (async) và trả về Promise để test chờ. */
    fire(type, extra = {}) {
      const ev = { type, target: el, preventDefault() {}, ...extra };
      return Promise.all((listeners.get(type) || []).map((fn) => fn(ev)));
    },
    click() { return el.fire('click'); },
    focus() { if (el._doc) el._doc.activeElement = el; },
    remove() { el.removed = true; },
    appendChild(c) { return c; },
    querySelectorAll() { return []; },
    querySelector(sel) {
      if (sel === '[data-panel-retry]' && el._html.includes('data-panel-retry')) {
        if (!el._retry) el._retry = makeEl('button', 'retry');
        return el._retry;
      }
      if (sel === '#mobileDrawerClose') return el._drawerClose || (el._drawerClose = makeEl('button', 'mobileDrawerClose'));
      return null;
    }
  };
  return el;
}

function buildDom() {
  const byId = new Map();
  const re = /<(\w+)\b([^>]*)>/g;
  let m;
  while ((m = re.exec(HTML)) !== null) {
    const idm = /\bid="([^"]+)"/.exec(m[2]);
    if (idm) byId.set(idm[1], makeEl(m[1], idm[1], /\shidden(?:\s|$|=)/.test(m[2])));
  }
  const docListeners = new Map();
  const nav = makeEl('nav', '');
  nav.innerHTML = '<a href="../index.html" class="nav-link">Trang chủ</a><a href="booking.html" class="nav-link">Đặt lịch hẹn</a>';
  nav.querySelectorAll = () => [];
  const headerSlot = makeEl('div', '');
  const footerSlot = makeEl('ul', '');
  const drawerAuth = makeEl('div', '');
  const toggle = makeEl('button', 'mobileMenuToggle');
  const body = makeEl('body', '');
  const doc = {
    activeElement: null,
    documentElement: { classList: { add() {}, remove() {}, contains: () => false }, dataset: {}, style: { setProperty() {} }, setAttribute() {}, getAttribute: () => null },
    body,
    getElementById: (id) => byId.get(id) || (id === 'mobileMenuToggle' ? toggle : null),
    querySelector(sel) {
      if (sel === '.main-nav') return nav;
      if (sel === '[data-drawer-auth]') return drawerAuth;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '[data-auth-slot="header"]') return [headerSlot];
      if (sel === '[data-auth-slot="footer-account"]') return [footerSlot];
      return [];
    },
    createElement: (tag) => makeEl(tag, ''),
    createComment: () => ({}),
    addEventListener(type, fn) { if (!docListeners.has(type)) docListeners.set(type, []); docListeners.get(type).push(fn); }
  };
  body.getAttribute = (k) => (k === 'data-page-auth' ? 'authenticated' : null);
  body.appendChild = () => {};
  byId.forEach((e) => { e._doc = doc; });
  [headerSlot, footerSlot, drawerAuth, nav, toggle].forEach((e) => { e._doc = doc; });
  return { doc, byId, docListeners, headerSlot, footerSlot, drawerAuth, nav };
}

/* ───────── Mở trang trong vm với script thật ───────── */
function openPage(app, session, { failNetwork = false, overrides = [] } = {}) {
  const dom = buildDom();
  const store = new Map();
  if (session) store.set('petcare_session', JSON.stringify(session));
  const fetchLog = [];
  const toasts = [];
  const replaced = [];
  const control = { failNetwork, overrides: overrides.slice(), confirmAnswer: false, confirms: [] };
  const bus = new EventTarget();

  const fetchImpl = async (url, opts = {}) => {
    const entry = { method: opts.method || 'GET', url, headers: opts.headers || {}, body: opts.body };
    fetchLog.push(entry);
    if (control.failNetwork) throw new TypeError('network down');
    if (entry.method === 'PUT' && control.hold) await control.hold;
    const idx = control.overrides.findIndex((o) => o.method === entry.method && url.endsWith(o.suffix));
    if (idx !== -1) {
      const o = control.overrides.splice(idx, 1)[0];
      return { ok: false, status: o.status, json: async () => o.json };
    }
    const real = url.replace('http://localhost:3000/api/v1', app.baseUrl);
    return fetch(real, opts);
  };

  const location = {
    protocol: 'http:', hostname: 'localhost', port: '5500', pathname: '/pages/account.html', search: '',
    href: 'http://localhost:5500/pages/account.html',
    replace(u) { replaced.push(u); }, assign(u) { replaced.push(u); }
  };
  const mkStorage = (m) => ({ getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) });
  const local = new Map();

  const ctx = vm.createContext({
    location, document: dom.doc,
    sessionStorage: mkStorage(store), localStorage: mkStorage(local),
    addEventListener: (t, fn) => bus.addEventListener(t, fn),
    removeEventListener: () => {},
    dispatchEvent: (e) => bus.dispatchEvent(e),
    CustomEvent, URL, URLSearchParams, FormData, Blob, File, EventTarget,
    setTimeout, clearTimeout, console,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    MutationObserver: class { observe() {} disconnect() {} },
    IntersectionObserver: class { observe() {} disconnect() {} unobserve() {} },
    requestAnimationFrame: (cb) => setTimeout(cb, 0),
    fetch: fetchImpl
  });
  ctx.window = ctx;
  ctx.history = { replaceState() {} };

  for (const file of scriptList()) vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });

  // Toast/Dialog: chỉ ghi lại lời gọi (không có DOM thật để vẽ).
  ctx.__toasts = toasts;
  vm.runInContext('Toast.show = (o) => __toasts.push(o);', ctx);
  ctx.Dialog = { confirm: async (o) => { control.confirms.push(o); return control.confirmAnswer; } };

  const el = (id) => dom.byId.get(id);
  const sessionUser = () => JSON.parse(store.get('petcare_session')).user;

  async function boot() {
    for (const fn of dom.docListeners.get('DOMContentLoaded') || []) fn({});
    await settle();
  }
  async function settle() { for (let i = 0; i < 8; i += 1) await new Promise((r) => setTimeout(r, 15)); }
  const type = (id, value) => { el(id).value = value; return el(id).fire('input'); };
  const submit = () => el('profileForm').fire('submit');
  const puts = () => fetchLog.filter((f) => f.method === 'PUT' && f.url.endsWith('/auth/me'));

  return { dom, ctx, el, boot, settle, type, submit, puts, fetchLog, toasts, replaced, control, store, sessionUser, local };
}

const asSession = (r) => ({ token: r.token, user: r.user });

async function makeProvider(app) {
  const id = crypto.randomUUID();
  const email = `prov-${id.slice(0, 6)}@clinic.vn`;
  await app.models.users.create({
    id, role: 'provider', status: 'active', fullName: 'Chủ Phòng Khám', email, phone: `0933${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`,
    passwordHash: bcrypt.hashSync('matkhau123', 4), orgName: 'Phòng khám Bơ', orgType: 'clinic', orgArea: 'Quận 1', createdAt: '2026-06-10T03:00:00.000Z'
  });
  const r = await app.call('POST', '/auth/login', { body: { identifier: email, password: 'matkhau123' } });
  return { token: r.data.token, user: r.data.user };
}

/* ═════════════════════════════════════════════════════════════════════════ */
test('S31 account page contract', async (t) => {
  const storage = createFakeStorageService();
  const app = await startTestApp({ storageService: storage });
  t.after(app.close);

  await t.test('account.html: thứ tự script đúng quy tắc và file tồn tại', () => {
    const names = scriptList().map((p) => path.basename(p));
    const order = ['format.js', 'toast.js', 'dialog.js', 'panel.js', 'api.config.js', 'auth.service.js', 'auth-gate.js', 'header.js', 'account.js'];
    let last = -1;
    for (const n of order) {
      const i = names.indexOf(n);
      assert.ok(i > last, `${n} phải đứng sau script trước nó (vị trí ${i} <= ${last})`);
      last = i;
    }
    scriptList().forEach((p) => assert.ok(fs.existsSync(p), `thiếu ${p}`));
    assert.match(HTML, /<body data-page-auth="authenticated">/);
  });

  await t.test('tải trang: hiển thị đúng tên, SĐT, email, vai trò, ngày tham gia từ GET /auth/me', async () => {
    const c = await app.registerCustomer({ fullName: 'Nguyễn Văn An' });
    const page = openPage(app, asSession(c));
    await page.boot();
    assert.equal(page.el('accountContent').hidden, false);
    assert.equal(page.el('fullName').value, 'Nguyễn Văn An');
    assert.equal(page.el('phone').value, c.user.phone);
    assert.equal(page.el('email').value, c.user.email);
    assert.equal(page.el('acctName').textContent, 'Nguyễn Văn An');
    assert.equal(page.el('acctRole').textContent, 'Chủ nuôi');
    assert.equal(page.el('factRole').textContent, 'Chủ nuôi');
    const d = new Date(c.user.createdAt);
    const expected = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
    assert.equal(page.el('factJoined').textContent, expected);
    assert.equal(page.el('acctInitials').textContent, 'NA');
    assert.equal(page.el('saveBtn').disabled, true);
    assert.equal(page.el('revertBtn').disabled, true);
    assert.equal(page.el('avatarRemove').hidden, true, 'chưa có ảnh thì không có nút Xóa ảnh');
    assert.equal(page.el('orgCard').hidden, true);
    assert.ok(!/undefined|null/.test(page.el('accountContent').textContent));
  });

  await t.test('lỗi mạng khi tải: có nút Thử lại, KHÔNG xóa phiên; thử lại thành công thì hiện trang', async () => {
    const c = await app.registerCustomer({ fullName: 'Lê Thị Bình' });
    const page = openPage(app, asSession(c), { failNetwork: true });
    await page.boot();
    assert.equal(page.el('accountContent').hidden, true);
    assert.ok(page.el('accountStatus').innerHTML.includes('data-panel-retry'));
    assert.ok(page.el('accountStatus').textContent.includes('Thử lại'));
    assert.ok(page.store.get('petcare_session'), 'phiên phải còn nguyên sau lỗi mạng');
    page.control.failNetwork = false;
    await page.el('accountStatus').querySelector('[data-panel-retry]').click();
    await page.settle();
    assert.equal(page.el('accountContent').hidden, false);
    assert.equal(page.el('fullName').value, 'Lê Thị Bình');
  });

  await t.test('Lưu tắt khi chưa đổi; đổi tên → chỉ gửi { fullName }, cập nhật form + session + header; Hoàn tác khôi phục', async () => {
    const c = await app.registerCustomer({ fullName: 'Trần Văn Cường' });
    const page = openPage(app, asSession(c));
    await page.boot();
    assert.equal(page.el('saveBtn').disabled, true);

    await page.type('fullName', '  Trần   Văn Dũng ');
    assert.equal(page.el('saveBtn').disabled, false);
    assert.equal(page.el('revertBtn').disabled, false);
    await page.type('fullName', 'Trần Văn Cường'); // về giá trị cũ → không còn thay đổi
    assert.equal(page.el('saveBtn').disabled, true);

    await page.type('fullName', 'Trần Văn Dũng');
    await page.submit();
    await page.settle();
    assert.equal(page.puts().length, 1);
    assert.deepEqual(JSON.parse(page.puts()[0].body), { fullName: 'Trần Văn Dũng' });
    assert.equal(page.el('fullName').value, 'Trần Văn Dũng');
    assert.equal(page.el('acctName').textContent, 'Trần Văn Dũng');
    assert.equal(page.sessionUser().fullName, 'Trần Văn Dũng', 'Api.session.updateUser phải cập nhật phiên');
    assert.ok(page.dom.headerSlot.innerHTML.includes('Dũng'), 'header phải hiện tên mới');
    assert.equal(page.el('saveBtn').disabled, true);
    assert.ok(page.toasts.some((x) => x.type === 'success'));

    await page.type('fullName', 'Tên khác');
    await page.el('revertBtn').click();
    assert.equal(page.el('fullName').value, 'Trần Văn Dũng');
    assert.equal(page.el('saveBtn').disabled, true);
  });

  await t.test('đổi SĐT "+84 912 345 678" → gửi dạng chuẩn hóa 0912345678', async () => {
    const c = await app.registerCustomer();
    const page = openPage(app, asSession(c));
    await page.boot();
    await page.type('phone', '+84 912 345 678');
    await page.submit();
    await page.settle();
    assert.deepEqual(JSON.parse(page.puts()[0].body), { phone: '0912345678' });
    assert.equal(page.el('phone').value, '0912345678');
    assert.equal(page.sessionUser().phone, '0912345678');
  });

  await t.test('SĐT trùng người khác → 409: lỗi gắn đúng ô phone, focus ô đó, dữ liệu form giữ nguyên', async () => {
    const other = await app.registerCustomer();
    const c = await app.registerCustomer();
    const page = openPage(app, asSession(c));
    await page.boot();
    await page.type('phone', other.user.phone);
    await page.type('fullName', 'Tên Mới Chưa Lưu');
    await page.submit();
    await page.settle();
    assert.equal(page.puts().length, 1);
    assert.equal(page.el('phone-error').hidden, false);
    assert.ok(page.el('phone-error').textContent.length > 5);
    assert.equal(page.el('phone').getAttribute('aria-invalid'), 'true');
    assert.equal(page.dom.doc.activeElement, page.el('phone'));
    assert.equal(page.el('phone').value, other.user.phone);
    assert.equal(page.el('fullName').value, 'Tên Mới Chưa Lưu');
    assert.equal(page.el('formAlert').hidden, true);
    assert.equal(page.el('saveBtn').disabled, false, 'vẫn cho sửa và gửi lại');
  });

  await t.test('SĐT sai → lỗi phía client, KHÔNG gọi API', async () => {
    const c = await app.registerCustomer();
    const page = openPage(app, asSession(c));
    await page.boot();
    await page.type('phone', '123');
    await page.submit();
    await page.settle();
    assert.equal(page.puts().length, 0);
    assert.equal(page.el('phone-error').hidden, false);
    assert.equal(page.dom.doc.activeElement, page.el('phone'));
  });

  await t.test('422 errors.body và 429 → hiện form-alert (không gắn vào ô)', async () => {
    const c = await app.registerCustomer();
    const page = openPage(app, asSession(c), {
      overrides: [
        { method: 'PUT', suffix: '/auth/me', status: 422, json: { success: false, code: 'validation', message: 'Không có thông tin nào để cập nhật.', errors: { body: 'Không có thông tin nào để cập nhật.' } } },
        { method: 'PUT', suffix: '/auth/me', status: 429, json: { success: false, code: 'rate_limited', message: 'Bạn thao tác quá nhanh. Vui lòng thử lại sau.' } }
      ]
    });
    await page.boot();
    await page.type('fullName', 'Tên Thử Một');
    await page.submit();
    await page.settle();
    assert.equal(page.el('formAlert').hidden, false);
    assert.equal(page.el('formAlert').textContent, 'Không có thông tin nào để cập nhật.');
    assert.equal(page.el('fullName-error').hidden, true);

    await page.submit();
    await page.settle();
    assert.equal(page.el('formAlert').hidden, false);
    assert.equal(page.el('formAlert').textContent, 'Bạn thao tác quá nhanh. Vui lòng thử lại sau.');
  });

  await t.test('chống gửi đúp: hai lần bấm nhanh → 1 PUT', async () => {
    const c = await app.registerCustomer();
    const page = openPage(app, asSession(c));
    await page.boot();
    await page.type('fullName', 'Phạm Đúp Một');
    const a = page.submit();
    const b = page.submit();
    await Promise.all([a, b]);
    await page.settle();
    assert.equal(page.puts().length, 1);
  });

  await t.test('S32 0.3: gõ tiếp trong lúc PUT đang chờ → ô đã gõ tiếp giữ nguyên, ô đã gửi nhận giá trị server, Lưu vẫn bật', async () => {
    const c = await app.registerCustomer({ fullName: 'Lê Hoa' });
    const page = openPage(app, asSession(c));
    await page.boot();
    let release;
    page.control.hold = new Promise((r) => { release = r; });

    await page.type('fullName', '  Lê   Hoa Mới ');
    const pending = page.submit();                       // PUT { fullName } đang chờ máy chủ
    await new Promise((r) => setTimeout(r, 30));
    await page.type('phone', '0987 111 222');             // người dùng gõ tiếp sang ô SĐT
    release();
    await pending;
    await page.settle();

    assert.equal(page.puts().length, 1);
    assert.deepEqual(JSON.parse(page.puts()[0].body), { fullName: 'Lê Hoa Mới' });
    assert.equal(page.el('fullName').value, 'Lê Hoa Mới', 'ô đã gửi nhận giá trị đã chuẩn hóa từ server');
    assert.equal(page.el('phone').value, '0987 111 222', 'ô SĐT đang gõ không bị ghi đè');
    assert.equal(page.el('saveBtn').disabled, false, 'còn thay đổi chưa lưu → nút Lưu vẫn bật');
    assert.equal(page.el('acctName').textContent, 'Lê Hoa Mới');

    // Gõ tiếp CHÍNH ô vừa gửi trong lúc chờ → cũng được giữ nguyên
    page.control.hold = new Promise((r) => { release = r; });
    await page.type('phone', '0987111222');
    const pending2 = page.submit();
    await new Promise((r) => setTimeout(r, 30));
    await page.type('phone', '0987 111 333');
    release();
    await pending2;
    await page.settle();
    assert.equal(page.el('phone').value, '0987 111 333', 'nội dung gõ thêm không bị server ghi đè');
    assert.equal(page.el('saveBtn').disabled, false);
    page.control.hold = null;
  });

  await t.test('avatar: GIF / SVG / > 5MB bị chặn ở client, KHÔNG gọi API', async () => {
    const c = await app.registerCustomer();
    const page = openPage(app, asSession(c));
    await page.boot();
    const bad = [
      new File([PNG], 'a.gif', { type: 'image/gif' }),
      new File(['<svg xmlns="http://www.w3.org/2000/svg"/>'], 'a.svg', { type: 'image/svg+xml' }),
      new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'big.png', { type: 'image/png' })
    ];
    for (const file of bad) {
      page.el('avatarInput').files = [file];
      await page.el('avatarInput').fire('change');
      await page.settle();
      assert.equal(page.el('avatarInput').value, '', 'input phải được reset để chọn lại cùng tệp');
    }
    assert.equal(page.fetchLog.filter((f) => f.url.endsWith('/auth/me/avatar')).length, 0);
    const errs = page.toasts.filter((x) => x.type === 'danger' || x.type === 'error');
    assert.equal(errs.length, 3, 'mỗi tệp sai một thông báo lỗi');
    assert.ok(errs[0].message.includes('PNG'));
    assert.ok(errs[2].message.includes('5 MB'));
  });

  await t.test('avatar hợp lệ: PUT multipart field "avatar" → trang + header đổi sang <img> qua Api.assetUrl; ảnh lỗi → về chữ cái; xóa có xác nhận', async () => {
    const c = await app.registerCustomer({ fullName: 'Hoàng Gia Huy' });
    const page = openPage(app, asSession(c));
    await page.boot();

    page.el('avatarInput').files = [new File([PNG], 'me.png', { type: 'image/png' })];
    await page.el('avatarInput').fire('change');
    await page.settle();

    const put = page.fetchLog.find((f) => f.url.endsWith('/auth/me/avatar'));
    assert.ok(put, 'phải gọi PUT /auth/me/avatar');
    assert.equal(put.method, 'PUT');
    assert.ok(put.body instanceof FormData);
    assert.ok(put.body.get('avatar'), 'field phải tên "avatar"');
    assert.equal(put.headers['Content-Type'], undefined, 'không tự đặt Content-Type cho multipart');

    const img = page.el('acctAvatarImg');
    assert.equal(img.hidden, false);
    assert.match(img.getAttribute('src'), /^http:\/\/localhost:3000\/uploads\/avatars\/.+\.png$/);
    assert.equal(page.el('avatarRemove').hidden, false);
    assert.ok(page.dom.headerSlot.innerHTML.includes('<img class="account-avatar-img" src="http://localhost:3000/uploads/avatars/'));
    assert.ok(page.toasts.some((x) => x.type === 'success'));

    // ảnh trên trang tải lỗi → quay về chữ cái đầu
    await img.fire('error');
    assert.equal(img.hidden, true);
    assert.equal(page.el('acctInitials').textContent, 'HH');

    // ảnh lỗi trong header → bỏ <img>, khôi phục chữ cái (listener capture ở header.js)
    const errListener = page.dom.docListeners.get('error')[0];
    const wrap = makeEl('span', ''); wrap.classList.add('has-photo');
    const fakeImg = { tagName: 'IMG', hasAttribute: (k) => k === 'data-avatar-img', parentElement: wrap, remove() { fakeImg.removed = true; } };
    errListener({ target: fakeImg });
    assert.equal(fakeImg.removed, true);
    assert.equal(wrap.classList.contains('has-photo'), false);

    // xóa: hủy → không gọi DELETE
    page.control.confirmAnswer = false;
    await page.el('avatarRemove').click();
    assert.equal(page.fetchLog.filter((f) => f.method === 'DELETE').length, 0);
    assert.equal(page.control.confirms.length, 1);
    // xác nhận → DELETE
    page.control.confirmAnswer = true;
    await page.el('avatarRemove').click();
    await page.settle();
    assert.equal(page.fetchLog.filter((f) => f.method === 'DELETE').length, 1);
    assert.equal(page.el('acctAvatarImg').hidden, true);
    assert.equal(page.el('avatarRemove').hidden, true);
    assert.equal(page.sessionUser().avatarUrl, null);
    assert.ok(!page.dom.headerSlot.innerHTML.includes('account-avatar-img'));
  });

  await t.test('XSS: fullName chứa HTML chỉ hiện thành chữ, không tạo phần tử', async () => {
    const raw = '<img src=x onerror=alert(1)>';
    const c = await app.registerCustomer({ fullName: raw });
    const page = openPage(app, asSession(c));
    await page.boot();
    assert.equal(page.el('acctName').textContent, raw);
    assert.equal(page.el('fullName').value, raw);
    ['acctName', 'acctRole', 'factRole', 'factJoined', 'acctInitials', 'orgName', 'orgType', 'orgArea'].forEach((id) => {
      assert.equal(page.el(id).innerHTMLWrites, 0, `${id} không được ghi bằng innerHTML`);
    });
    assert.ok(page.dom.headerSlot.innerHTML.includes('&lt;img src=x'), 'header phải escape tên');
    assert.ok(!page.dom.headerSlot.innerHTML.includes('<img src=x'));
  });

  await t.test('cả 4 vai trò mở được trang; chỉ provider thấy khối cơ sở', async () => {
    const customer = await app.registerCustomer();
    const vet = await app.loginStaff('vet');
    const admin = await app.loginStaff('admin');
    const provider = await makeProvider(app);
    for (const [role, s] of [['customer', customer], ['vet', vet], ['admin', admin], ['provider', provider]]) {
      const page = openPage(app, asSession(s));
      await page.boot();
      assert.equal(page.el('accountContent').hidden, false, `${role} phải thấy trang`);
      assert.equal(page.el('email').value, s.user.email);
      assert.equal(page.el('orgCard').hidden, role !== 'provider', `${role}: khối cơ sở`);
      if (role === 'provider') {
        assert.equal(page.el('orgName').textContent, 'Phòng khám Bơ');
        assert.equal(page.el('orgType').textContent, 'Phòng khám / Bệnh viện thú y');
        assert.equal(page.el('orgArea').textContent, 'Quận 1');
        assert.equal(page.el('acctRole').textContent, 'Đối tác dịch vụ');
      }
      // Đổi tên thật cho từng vai trò
      await page.type('fullName', `Tên ${role} mới`);
      await page.submit();
      await page.settle();
      assert.equal(page.el('fullName').value, `Tên ${role} mới`);
      assert.ok(page.dom.headerSlot.innerHTML.includes('mới'), `${role}: header đổi ngay`);
    }
    assert.match(HTML, /href="provider-profile\.html"[^>]*>Chỉnh sửa hồ sơ cơ sở/);
    assert.match(HTML, /href="change-password\.html"[^>]*>Đổi mật khẩu/);
  });

  await t.test('header: 4 vai trò có "Tài khoản của tôi" (popover, drawer, footer) → account.html, đứng trước Đổi mật khẩu', async () => {
    const customer = await app.registerCustomer();
    const vet = await app.loginStaff('vet');
    const admin = await app.loginStaff('admin');
    const provider = await makeProvider(app);
    for (const s of [customer, vet, admin, provider]) {
      const page = openPage(app, asSession(s));
      await page.boot();
      for (const [name, html] of [['popover', page.dom.headerSlot.innerHTML], ['drawer', page.dom.drawerAuth.innerHTML], ['footer', page.dom.footerSlot.innerHTML]]) {
        assert.ok(/href="account\.html"[^>]*>Tài khoản của tôi</.test(html), `${s.user.role}/${name}: thiếu mục`);
        assert.ok(html.indexOf('account.html') < html.indexOf('change-password.html'), `${s.user.role}/${name}: phải đứng trước Đổi mật khẩu`);
      }
    }
  });

  await t.test('mustChangePassword: không có mục mới ở header; trang chuyển sang đổi mật khẩu, không gọi API ghi', async () => {
    const id = crypto.randomUUID();
    const email = 'tmp-pass@clinic.vn';
    await app.models.users.create({
      id, role: 'vet', status: 'active', fullName: 'Bác sĩ Tạm', email, phone: '0944000111',
      passwordHash: bcrypt.hashSync('matkhau123', 4), mustChangePassword: true, createdAt: '2026-06-10T03:00:00.000Z'
    });
    const r = await app.call('POST', '/auth/login', { body: { identifier: email, password: 'matkhau123' } });
    assert.equal(r.data.user.mustChangePassword, true);
    const page = openPage(app, asSession(r.data));
    await page.boot();
    assert.ok(page.replaced.some((u) => u.endsWith('change-password.html')), 'phải chuyển sang change-password.html');
    assert.equal(page.el('accountContent').hidden, true);
    assert.equal(page.puts().length, 0);
    for (const html of [page.dom.headerSlot.innerHTML, page.dom.drawerAuth.innerHTML, page.dom.footerSlot.innerHTML]) {
      assert.ok(html.includes('change-password.html'));
      assert.ok(!html.includes('account.html'), 'mustChangePassword không được có mục Tài khoản của tôi');
    }
    // chỉ header gọi /auth/me một lần; trang không tự gọi thêm
    assert.equal(page.fetchLog.filter((f) => f.method === 'GET' && f.url.endsWith('/auth/me')).length, 1);
  });

  await t.test('tĩnh: account.js/account.html không có res.data, style=, console., innerHTML', () => {
    for (const [name, text] of [['account.js', ACCOUNT_JS], ['account.html', HTML]]) {
      assert.ok(!/res\.data|\.data\?\./.test(text), `${name}: res.data`);
      assert.ok(!/\sstyle\s*=/.test(text), `${name}: style=`);
      assert.ok(!/console\./.test(text), `${name}: console.`);
      assert.ok(!/\son[a-z]+\s*=/.test(text), `${name}: inline handler`);
    }
    assert.ok(!/innerHTML/.test(ACCOUNT_JS), 'account.js không dùng innerHTML');
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/.test(HTML), 'không có inline script (CSP)');
  });
});
