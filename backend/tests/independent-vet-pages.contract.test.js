'use strict';

/**
 * B3d-FE — Contract giao diện bác sĩ độc lập: đăng ký vet, admin duyệt vet (tab Bác sĩ),
 * vet-schedule/vet-facilities/dashboard-vet khi providerId = null.
 * Nạp script THẬT theo <script src> của HTML thật (không stub Dialog/Fmt/Toast/Panel/Api);
 * chỉ giả `fetch` ở tầng thấp. Không cần DB/app vì mọi phản hồi mạng được giả tại đây.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { makeEl, FRONTEND } = require('./helpers/page-dom');

const SKIPPED = new Set(['auth-gate.js', 'header.js', 'motion-boot.js', 'motion.js']);
const XSS = '<img src=x onerror=alert(1)>';
const XSS_ESCAPED = '&lt;img src=x onerror=alert(1)&gt;';
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const read = (rel) => fs.readFileSync(path.join(FRONTEND, rel), 'utf8');

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ok = (data, meta) => json(200, { success: true, data, ...(meta ? { meta } : {}) });
const fail = (status, code, message, errors) => json(status, { success: false, code, message, ...(errors ? { errors } : {}) });

/** Nạp một trang thật vào DOM giả tối thiểu. `setup(ctx)` chạy trước khi nạp script. */
async function boot(html, { search = '', session = null, handler, setup } = {}) {
  const htmlPath = path.join(FRONTEND, 'pages', html);
  const elements = new Map();
  const created = [];
  const appended = [];
  const docListeners = new Map();
  const calls = [];
  const store = new Map();
  if (session) store.set('petcare_session', JSON.stringify(session));
  const location = {
    hostname: '127.0.0.1', port: '3000', protocol: 'http:', origin: 'http://127.0.0.1:3000',
    pathname: `/pages/${html}`, search, href: '', redirected: null,
    replace(u) { this.redirected = u; }
  };
  const document = {
    title: '', activeElement: null,
    documentElement: { classList: { add() {}, remove() {} }, dataset: {}, style: { setProperty() {} } },
    body: { dataset: {}, classList: { add() {}, remove() {} }, appendChild(c) { appended.push(c); return c; } },
    getElementById(id) { if (!elements.has(id)) elements.set(id, makeEl(id)); return elements.get(id); },
    createElement(tag) { const e = makeEl(tag); created.push(e); return e; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener(t, fn) { if (!docListeners.has(t)) docListeners.set(t, []); docListeners.get(t).push(fn); },
    removeEventListener() {}
  };
  const windowObj = {
    location, document,
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    addEventListener() {}, dispatchEvent() {}, CustomEvent: class { constructor(t) { this.type = t; } },
    FormData: globalThis.FormData, setTimeout, clearTimeout, URL, URLSearchParams,
    fetch: async (url, init = {}) => {
      const method = (init.method || 'GET').toUpperCase();
      const u = new URL(String(url), 'http://127.0.0.1:3000');
      const body = init.body ? JSON.parse(init.body) : null;
      const call = { method, path: u.pathname.replace(/^\/api\/v1/, ''), query: Object.fromEntries(u.searchParams), body };
      calls.push(call);
      const res = await handler(call);
      return res || ok([]);
    }
  };
  windowObj.window = windowObj;
  windowObj.globalThis = windowObj;
  Object.assign(windowObj, {
    AbortController: globalThis.AbortController, Intl, Date, Number, String, Boolean, Array, Object, JSON, Math, Promise, Error, RegExp, Set, Map,
    encodeURIComponent, decodeURIComponent
  });
  const ctx = vm.createContext(windowObj);
  if (setup) setup({ document, elements, windowObj });
  const htmlSrc = fs.readFileSync(htmlPath, 'utf8');
  for (const m of htmlSrc.matchAll(/<script\s+src="([^"]+)"/g)) {
    const file = path.resolve(path.dirname(htmlPath), m[1]);
    if (SKIPPED.has(path.basename(file))) continue;
    vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
  }
  for (const fn of docListeners.get('DOMContentLoaded') || []) fn({ type: 'DOMContentLoaded' });
  await wait(80);
  const el = (id) => document.getElementById(id);
  const toasts = () => created.map((e) => e._subs.get('.toast-message')).filter(Boolean).map((e) => e.textContent);
  const dialogs = () => appended.filter((c) => c && c.id === 'dialog' && !c.removed);
  return { el, calls, location, docListeners, created, appended, toasts, dialogs, store };
}

/* ---------- DOM giả cho form đăng ký / đăng nhập ---------- */
function formSetup(fieldNames, roles) {
  return ({ document, elements }) => {
    const radios = roles.map((r) => { const e = makeEl(`radio-${r}`); e.value = r;
      let on = r === roles[0];
      // Như trình duyệt: các radio cùng nhóm loại trừ nhau.
      Object.defineProperty(e, 'checked', { get: () => on, set: (v) => { if (v) radios.forEach((o) => { if (o !== e) o.checked = false; }); on = Boolean(v); } });
      return e; });
    const form = makeEl('form');
    form.radios = radios;
    for (const n of fieldNames) {
      const f = makeEl(n); f.value = ''; f.checked = false;
      form[n] = f; elements.set(n, f);
    }
    form.querySelector = (sel) => {
      if (sel.includes(':checked')) return radios.find((r) => r.checked) || null;
      const m = /\[value="(\w+)"\]/.exec(sel);
      return m ? radios.find((r) => r.value === m[1]) || null : null;
    };
    form.querySelectorAll = (sel) => (sel.includes('name="role"') ? radios : []);
    elements.set(fieldNames.includes('identifier') ? 'loginForm' : 'registerForm', form);
    document.__form = form;
  };
}
const REG_FIELDS = ['fullName', 'email', 'phone', 'password', 'orgName', 'orgType', 'orgArea', 'licenseNo', 'taxCode', 'vetLicenseNo', 'vetOrgArea', 'remember'];
const pickRole = (form, role) => form.radios.forEach((r) => { r.checked = r.value === role; });
const submit = async (form) => { form.fire('submit', { preventDefault() {} }); await wait(120); };
const fillVet = (form, over = {}) => [
  ['fullName', 'Bác sĩ Minh'], ['email', 'Minh@Example.com'], ['phone', '0912 345 678'], ['password', 'matkhau123'],
  ['vetLicenseNo', '123/CCHN-TY'], ['vetOrgArea', 'Quận 1, TP.HCM'],
  // giá trị ở khối đối tác phải bị bỏ qua khi chọn vet
  ['orgName', 'Không được gửi'], ['orgType', 'clinic'], ['taxCode', '0101234567']
].forEach(([k, v]) => { form[k].value = k in over ? over[k] : v; });

// ---------- (g) tĩnh ----------
test('B3d-FE tĩnh: register.html, CSS, nguồn JS', () => {
  const html = read('pages/register.html');
  assert.match(html, /name="role" value="vet"/);
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'id trùng nhau trong register.html');
  const vetBlock = html.slice(html.indexOf('id="vetFields"'), html.indexOf('for="fullName"'));
  assert.ok(vetBlock.includes('vetLicenseNo') && vetBlock.includes('vetOrgArea'));
  assert.ok(!/style=/.test(vetBlock), 'khối vet có style=');
  assert.ok(/\.vreg-fields\b/.test(read('css/auth.css')), 'thiếu CSS .vreg-fields');
  const partners = read('pages/admin-partners.html');
  assert.ok(partners.includes('role="tablist"') && partners.includes('data-role="vet"'));
  for (const f of ['js/pages/auth.js', 'js/services/auth.service.js', 'js/pages/admin-partners.js', 'js/pages/vet-schedule.js', 'js/pages/vet-facilities.js', 'js/pages/dashboard-vet.js']) {
    const src = read(f);
    assert.ok(!/console\./.test(src), `${f}: console.`);
    assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(src), `${f}: inline handler`);
  }
  // PUT lịch luôn mang providerId tường minh
  const sched = read('js/pages/vet-schedule.js');
  assert.ok(sched.includes('providerId: selectedProviderId, custom: true') && sched.includes('providerId: selectedProviderId, custom: false'));
  // admin-users: nhãn bác sĩ độc lập
  assert.ok(read('js/pages/admin-users.js').includes('Bác sĩ độc lập'));
});

// ---------- (a) đăng ký ----------
test('B3d-FE đăng ký: payload vet sạch, lỗi theo trường, 409, trang chờ duyệt, XSS', async (t) => {
  await t.test('chọn vet: payload không có orgName/orgType/taxCode, khối vet hiện, khối đối tác ẩn', async () => {
    const page = await boot('register.html', {
      setup: formSetup(REG_FIELDS, ['customer', 'provider', 'vet']),
      handler: () => json(201, { success: true, data: { user: { role: 'vet', status: 'pending', fullName: 'Bác sĩ Minh', email: 'minh@example.com' }, token: null } })
    });
    const form = page.el('registerForm');
    pickRole(form, 'vet');
    form.radios.find((r) => r.value === 'vet').fire('change');
    assert.equal(page.el('vetFields').hidden, false);
    assert.equal(page.el('partnerFields').hidden, true);
    fillVet(form);
    await submit(form);
    const call = page.calls.find((c) => c.path === '/auth/register');
    assert.ok(call, 'không gọi /auth/register');
    // R5: payload đăng ký luôn mang `remember` (boolean, mặc định không tích → false) để máy chủ chọn thời hạn token.
    assert.deepEqual(Object.keys(call.body).sort(), ['email', 'fullName', 'licenseExpiresOn', 'licenseNo', 'orgArea', 'password', 'phone', 'remember', 'role']);
    assert.equal(call.body.remember, false);
    assert.equal(call.body.role, 'vet');
    assert.equal(call.body.licenseNo, '123/CCHN-TY');
    assert.equal(call.body.orgArea, 'Quận 1, TP.HCM');
    assert.equal(call.body.phone, '0912345678');
    assert.match(page.el('registerWrap').innerHTML, /Đã gửi hồ sơ bác sĩ/);
  });

  await t.test('?role=vet chọn sẵn vet', async () => {
    const page = await boot('register.html', { search: '?role=vet', setup: formSetup(REG_FIELDS, ['customer', 'provider', 'vet']), handler: () => ok([]) });
    const form = page.el('registerForm');
    assert.equal(form.radios.find((r) => r.value === 'vet').checked, true);
    assert.equal(page.el('vetFields').hidden, false);
    assert.equal(page.el('partnerFields').hidden, true);
  });

  await t.test('thiếu số chứng chỉ/khu vực: lỗi hiện đúng ô vet, không gọi API', async () => {
    const page = await boot('register.html', { setup: formSetup(REG_FIELDS, ['customer', 'provider', 'vet']), handler: () => ok([]) });
    const form = page.el('registerForm');
    pickRole(form, 'vet');
    fillVet(form, { vetLicenseNo: '', vetOrgArea: '' });
    await submit(form);
    assert.equal(page.calls.filter((c) => c.path === '/auth/register').length, 0);
    assert.equal(page.el('vetLicenseNo-error').hidden, false);
    assert.equal(page.el('vetOrgArea-error').hidden, false);
    assert.ok(page.el('licenseNo-error').textContent === '');
  });

  await t.test('422 từ server theo licenseNo/orgArea hiện ở ô vet', async () => {
    const page = await boot('register.html', {
      setup: formSetup(REG_FIELDS, ['customer', 'provider', 'vet']),
      handler: () => fail(422, 'validation', 'Dữ liệu chưa hợp lệ.', { licenseNo: 'Số chứng chỉ không hợp lệ.', orgArea: 'Khu vực quá dài.' })
    });
    const form = page.el('registerForm');
    pickRole(form, 'vet');
    fillVet(form);
    await submit(form);
    assert.equal(page.el('vetLicenseNo-error').textContent, 'Số chứng chỉ không hợp lệ.');
    assert.equal(page.el('vetOrgArea-error').textContent, 'Khu vực quá dài.');
    assert.equal(page.el('licenseNo-error').textContent, '');
  });

  await t.test('409 trùng email hiển thị thông báo ở ô email', async () => {
    const page = await boot('register.html', {
      setup: formSetup(REG_FIELDS, ['customer', 'provider', 'vet']),
      handler: () => fail(409, 'duplicate', 'Email đã được sử dụng.', { email: 'Email đã được sử dụng.' })
    });
    const form = page.el('registerForm');
    pickRole(form, 'vet');
    fillVet(form);
    await submit(form);
    assert.equal(page.el('email-error').textContent, 'Email đã được sử dụng.');
  });

  await t.test('thành công: tên có HTML bị escape', async () => {
    const page = await boot('register.html', {
      setup: formSetup(REG_FIELDS, ['customer', 'provider', 'vet']),
      handler: () => json(201, { success: true, data: { user: { role: 'vet', status: 'pending', fullName: XSS, email: 'a@b.vn' }, token: null } })
    });
    const form = page.el('registerForm');
    pickRole(form, 'vet');
    fillVet(form);
    await submit(form);
    const html = page.el('registerWrap').innerHTML;
    assert.ok(html.includes(XSS_ESCAPED));
    assert.ok(!html.includes(XSS));
    assert.ok(html.includes('login.html'));
  });

  await t.test('hồi quy: provider vẫn gửi orgName/orgType/taxCode như cũ', async () => {
    const page = await boot('register.html', {
      setup: formSetup(REG_FIELDS, ['customer', 'provider', 'vet']),
      handler: () => json(201, { success: true, data: { user: { role: 'provider', status: 'pending', fullName: 'A', orgName: 'PK Một', email: 'a@b.vn' }, token: null } })
    });
    const form = page.el('registerForm');
    pickRole(form, 'provider');
    Object.entries({ fullName: 'Chủ cơ sở', email: 'cs@example.com', phone: '0912345678', password: 'matkhau123', orgName: 'PK Một', orgType: 'clinic', orgArea: 'Quận 1', licenseNo: '', taxCode: '' })
      .forEach(([k, v]) => { form[k].value = v; });
    await submit(form);
    const call = page.calls.find((c) => c.path === '/auth/register');
    assert.equal(call.body.role, 'provider');
    assert.equal(call.body.orgName, 'PK Một');
    assert.equal(call.body.orgType, 'clinic');
    assert.ok('taxCode' in call.body);
    assert.match(page.el('registerWrap').innerHTML, /Đã gửi hồ sơ đối tác/);
  });
});

// ---------- (b) đăng nhập ----------
test('B3d-FE đăng nhập: pending/rejected hiển thị message của server', async (t) => {
  for (const [code, msg] of [['pending', 'Tài khoản bác sĩ đang chờ duyệt (từ server).'], ['rejected', 'Hồ sơ bác sĩ bị từ chối: thiếu chứng chỉ.']]) {
    await t.test(code, async () => {
      const page = await boot('login.html', {
        setup: formSetup(['identifier', 'password', 'remember'], ['customer']),
        handler: () => fail(403, code, msg)
      });
      const form = page.el('loginForm');
      form.identifier.value = 'vet@example.com';
      form.password.value = 'matkhau123';
      await submit(form);
      assert.equal(page.el('formAlert').textContent, msg);
    });
  }
});

// ---------- (c) admin-partners ----------
const ADMIN = { token: 't', user: { id: 'ad000000-0000-4000-8000-000000000001', role: 'admin', fullName: 'Admin', status: 'active' } };
const vetRow = (n, over = {}) => ({ id: `ve00000${n}-0000-4000-8000-000000000000`, role: 'vet', status: 'pending', fullName: `BS ${n}`, email: `bs${n}@x.vn`, phone: '0912345678', orgArea: 'Quận 1', licenseNo: `CC-${n}`, createdAt: '2026-12-01T03:00:00.000Z', ...over });
const provRow = (n) => ({ id: `pr00000${n}-0000-4000-8000-000000000000`, role: 'provider', status: 'pending', fullName: `Chủ ${n}`, orgName: `PK ${n}`, orgType: 'clinic', orgArea: 'Quận 2', email: `p${n}@x.vn`, phone: '0912345678', createdAt: '2026-12-01T03:00:00.000Z' });
const usersRes = (users, meta) => ok({ users }, meta || { page: 1, limit: 20, total: users.length, totalPages: 1 });

async function clickTab(page, role) {
  const btn = makeEl(`tab-${role}`);
  btn.dataset = { role };
  btn.closest = (sel) => (sel === '[data-role]' ? btn : null);
  page.el('roleTabs').fire('click', { target: btn });
  await wait(80);
}
function clickAction(page, action, id, name) {
  const btn = makeEl(`btn-${action}`);
  btn.dataset = { action, id, name, hasArea: '1' };
  btn.parentElement = { querySelector: () => null };
  for (const fn of page.docListeners.get('click') || []) fn({ type: 'click', target: btn });
  return btn;
}
async function answerConfirm(page) {
  await wait(30);
  const dlg = page.dialogs().pop();
  assert.ok(dlg, 'không có hộp thoại xác nhận');
  dlg.fire('click', { target: dlg._subs.get('[data-act="ok"]') });
  await wait(450);
}
async function answerPrompt(page, text) {
  await wait(30);
  const dlg = page.dialogs().pop();
  assert.ok(dlg, 'không có hộp thoại nhập lý do');
  dlg.querySelector('#promptDlgInput').value = text;
  dlg.fire('click', { target: { getAttribute: (k) => (k === 'data-prompt-act' ? 'ok' : null) } });
  await wait(450);
  return dlg;
}

test('B3d-FE admin-partners: tab Bác sĩ', async (t) => {
  await t.test('mặc định tab Đối tác gọi role=provider; tab Bác sĩ gọi role=vet&status=pending, hiển thị đủ trường, escape XSS', async () => {
    const page = await boot('admin-partners.html', {
      session: ADMIN,
      handler: (c) => (c.path === '/admin/users'
        ? (c.query.role === 'vet' ? usersRes([vetRow(1, { fullName: XSS, orgArea: XSS, licenseNo: XSS }), vetRow(2, { licenseNo: null })]) : usersRes([provRow(1)]))
        : null)
    });
    assert.equal(page.calls[0].query.role, 'provider');
    assert.equal(page.calls[0].query.status, 'pending');
    assert.match(page.el('partnerListContainer').innerHTML, /PK 1/);
    await clickTab(page, 'vet');
    const last = page.calls[page.calls.length - 1];
    assert.equal(last.query.role, 'vet');
    assert.equal(last.query.status, 'pending');
    assert.equal(last.query.page, '1');
    const html = page.el('partnerListContainer').innerHTML;
    assert.ok(html.includes(XSS_ESCAPED) && !html.includes(XSS));
    assert.match(html, /Chưa cung cấp/);
    assert.match(html, /bs2@x\.vn/);
    assert.equal(page.el('partnerTotal').textContent, '2');
  });

  await t.test('duyệt bác sĩ: không hỏi khu vực, gửi body rỗng {} rồi tải lại', async () => {
    const v = vetRow(1);
    let approved = false;
    const page = await boot('admin-partners.html', {
      session: ADMIN,
      handler: (c) => {
        if (c.path === '/admin/users') return usersRes(approved ? [] : [v]);
        if (c.method === 'POST' && c.path === `/admin/users/${v.id}/approve`) { approved = true; return ok({ id: v.id, status: 'active' }); }
        return null;
      }
    });
    await clickTab(page, 'vet');
    clickAction(page, 'approve', v.id, v.fullName);
    await answerConfirm(page);
    const call = page.calls.find((c) => c.path.endsWith('/approve'));
    assert.ok(call);
    assert.deepEqual(call.body, {});
    assert.ok(!page.appended.some((d) => d._html && d._html.includes('promptDlgInput')), 'không được hỏi khu vực');
    assert.match(page.el('partnerListContainer').innerHTML, /Không có bác sĩ nào đang chờ duyệt/);
  });

  await t.test('từ chối cần lý do ≤ 200 ký tự', async () => {
    const v = vetRow(1);
    const page = await boot('admin-partners.html', {
      session: ADMIN,
      handler: (c) => (c.path === '/admin/users' ? usersRes([v]) : (c.path.endsWith('/reject') ? ok({ id: v.id, status: 'rejected' }) : null))
    });
    await clickTab(page, 'vet');
    clickAction(page, 'reject', v.id, v.fullName);
    const dlg = await answerPrompt(page, 'x'.repeat(201));
    assert.equal(page.calls.filter((c) => c.path.endsWith('/reject')).length, 0, 'lý do quá dài vẫn bị gửi');
    assert.equal(dlg.open, true);
    dlg.querySelector('#promptDlgInput').value = 'Thiếu chứng chỉ';
    dlg.fire('click', { target: { getAttribute: (k) => (k === 'data-prompt-act' ? 'ok' : null) } });
    await wait(450);
    const call = page.calls.find((c) => c.path.endsWith('/reject'));
    assert.deepEqual(call.body, { reason: 'Thiếu chứng chỉ' });
  });

  await t.test('409 khi duyệt: báo đã xử lý và tải lại danh sách', async () => {
    const v = vetRow(1);
    const page = await boot('admin-partners.html', {
      session: ADMIN,
      handler: (c) => (c.path === '/admin/users' ? usersRes([v]) : (c.path.endsWith('/approve') ? fail(409, 'conflict', 'Đã xử lý.') : null))
    });
    await clickTab(page, 'vet');
    const before = page.calls.filter((c) => c.path === '/admin/users').length;
    clickAction(page, 'approve', v.id, v.fullName);
    await answerConfirm(page);
    assert.ok(page.calls.filter((c) => c.path === '/admin/users').length > before, 'không tải lại sau 409');
    assert.ok(page.toasts().some((m) => /đã được xử lý/.test(m)));
  });

  await t.test('đổi tab hủy kết quả cũ: trả về muộn của tab trước không ghi đè', async () => {
    let releaseProvider;
    const slowProvider = new Promise((r) => { releaseProvider = r; });
    let first = true;
    const page = await boot('admin-partners.html', {
      session: ADMIN,
      handler: async (c) => {
        if (c.path !== '/admin/users') return null;
        if (c.query.role === 'provider' && first) { first = false; await slowProvider; return usersRes([provRow(9)]); }
        return usersRes([vetRow(1)]);
      }
    });
    await clickTab(page, 'vet');
    assert.match(page.el('partnerListContainer').innerHTML, /BS 1/);
    releaseProvider();
    await wait(80);
    const html = page.el('partnerListContainer').innerHTML;
    assert.ok(html.includes('BS 1') && !html.includes('PK 9'), 'kết quả muộn của tab Đối tác đã ghi đè tab Bác sĩ');
  });

  await t.test('phân trang giữ nguyên: nhảy trang 2 gửi page=2 cùng role=vet', async () => {
    const page = await boot('admin-partners.html', {
      session: ADMIN,
      handler: (c) => (c.path === '/admin/users'
        ? usersRes([vetRow(Number(c.query.page) || 1)], { page: Number(c.query.page) || 1, limit: 20, total: 40, totalPages: 2 })
        : null)
    });
    await clickTab(page, 'vet');
    const btn = makeEl('pg');
    btn.dataset = { action: 'page-next', page: '2' };
    page.el('loadMoreWrap').fire('click', { target: btn });
    await wait(80);
    const last = page.calls[page.calls.length - 1];
    assert.equal(last.query.page, '2');
    assert.equal(last.query.role, 'vet');
  });

  await t.test('hồi quy tab Đối tác: duyệt provider có khu vực dùng xác nhận, body {}', async () => {
    const p = provRow(1);
    const page = await boot('admin-partners.html', {
      session: ADMIN,
      handler: (c) => (c.path === '/admin/users' ? usersRes([p]) : (c.path.endsWith('/approve') ? ok({ id: p.id }) : null))
    });
    clickAction(page, 'approve', p.id, 'PK 1');
    await answerConfirm(page);
    assert.deepEqual(page.calls.find((c) => c.path.endsWith('/approve')).body, {});
  });
});

// ---------- (d)(e) bác sĩ độc lập ----------
const VET = { token: 't', user: { id: 'ee000000-0000-4000-8000-000000000001', role: 'vet', fullName: 'BS Độc Lập', status: 'active', providerId: null } };

test('B3d-FE vet-schedule: không có liên kết active -> trạng thái rỗng + liên kết', async (t) => {
  await t.test('danh sách cơ sở rỗng', async () => {
    const page = await boot('vet-schedule.html', { session: VET, handler: (c) => (c.path === '/vet/facilities' ? ok([]) : null) });
    const html = page.el('vetScheduleRoot').innerHTML;
    assert.equal(page.calls.filter((c) => c.path === '/vet/schedule').length, 0, 'không được gọi lịch khi không có cơ sở');
    assert.ok(/vet-facilities\.html/.test(html), 'trạng thái rỗng phải có liên kết tới vet-facilities.html');
  });
  await t.test('404 no_active_link không thành lỗi chung', async () => {
    const page = await boot('vet-schedule.html', {
      session: VET,
      handler: (c) => {
        if (c.path === '/vet/facilities') return ok([{ providerId: 'p1', providerName: 'PK A', status: 'active', isPrimary: false }]);
        if (c.path === '/vet/schedule') return fail(404, 'no_active_link', 'Chưa có liên kết đang hoạt động.');
        return null;
      }
    });
    const root = page.el('vetScheduleRoot');
    assert.ok(!/panel-error/.test(root.innerHTML), 'hiện lỗi chung thay vì trạng thái rỗng');
    assert.ok(page.calls.every((c) => c.path !== '/vet/schedule' || c.query.providerId === 'p1'), 'GET lịch phải mang providerId');
  });
});

test('B3d-FE vet-facilities: dòng giải thích bác sĩ độc lập chỉ khi không có cơ sở chính', async (t) => {
  const link = (id, isPrimary) => ({ providerId: id, providerName: `PK ${id}`, status: 'active', isPrimary, requestedAt: '2026-12-01T03:00:00.000Z', decidedAt: '2026-12-02T03:00:00.000Z' });
  await t.test('isPrimary:false -> có dòng giải thích và nút Rời cơ sở', async () => {
    const page = await boot('vet-facilities.html', { session: VET, handler: (c) => (c.path === '/vet/facilities' ? ok([link('a', false), link('b', false)]) : ok([])) });
    const html = page.el('myFacilitiesList').innerHTML;
    assert.match(html, /bác sĩ độc lập/);
    assert.equal((html.match(/data-action="leave-facility"/g) || []).length, 2);
    assert.ok(!/null|undefined/.test(html));
  });
  await t.test('có cơ sở chính -> không có dòng giải thích', async () => {
    const page = await boot('vet-facilities.html', { session: VET, handler: (c) => (c.path === '/vet/facilities' ? ok([link('a', true)]) : ok([])) });
    assert.ok(!/bác sĩ độc lập/.test(page.el('myFacilitiesList').innerHTML));
  });
});

test('B3d-FE dashboard-vet với providerId null: không in "null", nhắc liên kết', async () => {
  const page = await boot('vet-dashboard.html', {
    session: VET,
    handler: (c) => (c.path === '/vet/overview'
      ? ok({ today: '2026-12-05', vet: { name: 'BS Độc Lập' }, facility: null, bookings: { today: {}, upcoming7Days: 0, needsRecord: 0 }, records: { total: 0, last30Days: 0 }, upcoming: [], awaitingClose: 0 })
      : null)
  });
  const html = page.el('vetOverviewContainer').innerHTML;
  assert.ok(html.includes('vet-facilities.html'));
  assert.equal((html.match(/vet-facilities\.html/g) || []).length >= 1, true);
  assert.ok(!/>null<|undefined/.test(html));
  assert.ok(!page.calls.some((c) => JSON.stringify(c.query).includes('"providerId":""')), 'gọi API với providerId rỗng');
  assert.doesNotMatch(page.el('vetDashSubtitle').textContent, /null|undefined/);
});

// ---------- R5 Việc 2: `remember` thống nhất giữa đăng ký và đăng nhập ----------
test('R5 đăng ký: ô "Duy trì đăng nhập" cùng mặc định với đăng nhập, và quyết định nơi lưu phiên', async (t) => {
  await t.test('tĩnh: register.html có ô remember tích sẵn giống login.html', () => {
    const reg = read('pages/register.html');
    const login = read('pages/login.html');
    const box = (html) => /<input[^>]*type="checkbox"[^>]*id="remember"[^>]*>/.exec(html);
    assert.ok(box(reg), 'register.html thiếu ô remember');
    assert.ok(box(login), 'login.html thiếu ô remember');
    assert.equal(/\schecked(\s|>|=)/.test(box(reg)[0]), /\schecked(\s|>|=)/.test(box(login)[0]), 'mặc định checked phải giống nhau');
    const ids = [...reg.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(new Set(ids).size, ids.length, 'id trùng nhau trong register.html');
  });

  const customerRegister = async (remember) => {
    const page = await boot('register.html', {
      setup: formSetup(REG_FIELDS, ['customer', 'provider', 'vet']),
      handler: () => json(201, { success: true, data: { user: { role: 'customer', status: 'active', fullName: 'Khách', email: 'k@example.com' }, token: 'tok-r5' } })
    });
    const form = page.el('registerForm');
    Object.entries({ fullName: 'Khách Hàng', email: 'k@example.com', phone: '0912345678', password: 'matkhau123' }).forEach(([k, v]) => { form[k].value = v; });
    if (remember !== undefined) form.remember.checked = remember;
    await submit(form);
    return { page, call: page.calls.find((c) => c.path === '/auth/register') };
  };

  await t.test('không tích: gửi remember=false và KHÔNG ghi phiên vào localStorage', async () => {
    const { page, call } = await customerRegister(false);
    assert.equal(call.body.remember, false);
    assert.equal(page.store.has('petcare_session'), false);
  });

  await t.test('tích rõ ràng: gửi remember=true và phiên vào localStorage', async () => {
    const { page, call } = await customerRegister(true);
    assert.equal(call.body.remember, true);
    assert.ok(JSON.parse(page.store.get('petcare_session')).token === 'tok-r5');
  });

  await t.test('mã nguồn: không còn mặc định `remember !== false` ở frontend', () => {
    assert.ok(!/remember\s*!==\s*false/.test(read('js/services/auth.service.js')));
    assert.ok(!/remember\s*!==\s*false/.test(read('js/pages/auth.js')));
  });
});
