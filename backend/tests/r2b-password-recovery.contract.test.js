'use strict';

/**
 * R2B — Quên mật khẩu (frontend) + nút "Đặt mật khẩu tạm" của admin.
 * Hợp đồng frontend: nạp script THẬT theo <script src> của HTML thật (page-dom), `fetch` trỏ về app thật + DB giả + mailer giả.
 * Không giả AuthService/Api/Dialog/Toast/Panel (QUY TẮC 13e). Phần SQL thật do smoke-password-reset.js kiểm (R2A).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startTestApp } = require('./helpers/harness');
const { openPage, makeEl, FRONTEND } = require('./helpers/page-dom');
const { classesIn, loadAllCss, isDefined, findInlineStyles } = require('./helpers/css-scan');
const { verifyFrontendCsp } = require('../scripts/check-frontend-csp');

const GENERIC = 'Nếu email tồn tại, chúng tôi đã gửi hướng dẫn đặt lại mật khẩu.';
const RATE_LIMITED = 'Bạn thao tác quá nhanh, vui lòng thử lại sau ít phút.';
const NEW_PASSWORD = 'matkhaumoi1';
const read = (rel) => fs.readFileSync(path.join(FRONTEND, rel), 'utf8');
const flush = async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r)); };
const tokenOf = (mail) => (/#token=([A-Za-z0-9_-]+)/.exec(mail.text) || [])[1];
const json = (status, body) => ({ ok: status < 300, status, json: async () => body });

function fakeMailer() {
  const sent = [];
  return { sent, async send(m) { sent.push(m); return { sent: true }; } };
}

async function world(opts = {}) {
  const mailer = fakeMailer();
  const app = await startTestApp({ now: '2026-06-10T03:00:00Z', mailer, ...opts });
  const customer = await app.registerCustomer({ email: 'khach@example.com' });
  return { app, mailer, customer };
}

const open = (w, html, extra = {}) => openPage(w.app, { html, unrefTimers: true, ...extra });

/** Gửi form quên mật khẩu qua trang thật và trả về trang. */
async function submitForgot(w, email) {
  const page = await open(w, 'forgot-password.html');
  page.el('email').value = email;
  page.el('forgotForm').fire('submit');
  await page.settle(200);
  return page;
}

async function submitReset(page, password, confirm = password, waitMs = 250) {
  page.el('newPassword').value = password;
  page.el('confirmPassword').value = confirm;
  page.el('resetForm').fire('submit');
  await page.settle(waitMs);
}

/* ---------- (c)(e) tĩnh: HTML, công khai, CSP, không style="", không res.data ---------- */

test('(c) login có liên kết "Quên mật khẩu?" đặt dưới ô mật khẩu; hai trang mới công khai (không auth-gate/header/data-page-auth)', () => {
  const login = read('pages/login.html');
  const link = login.indexOf('href="forgot-password.html"');
  assert.ok(link > login.indexOf('id="password"'), 'liên kết đứng sau ô mật khẩu');
  assert.ok(link < login.indexOf('id="submitBtn"'), 'liên kết đứng trước nút Đăng nhập');
  assert.match(login, /<a href="forgot-password\.html"[^>]*>Quên mật khẩu\?<\/a>/);

  for (const rel of ['pages/forgot-password.html', 'pages/reset-password.html']) {
    const html = read(rel);
    assert.ok(!/data-page-auth/.test(html), `${rel}: không được có data-page-auth`);
    assert.ok(!/auth-gate\.js|components\/header\.js/.test(html), `${rel}: không nạp auth-gate/header`);
    const srcs = [...html.matchAll(/<script\s+src="([^"]+)"/g)].map((m) => m[1]);
    for (const s of srcs) assert.ok(fs.existsSync(path.resolve(FRONTEND, 'pages', s)), `${rel}: thiếu ${s}`);
    const idx = (suffix) => srcs.findIndex((s) => s.endsWith(suffix));
    assert.ok(idx('utils/format.js') < idx('config/api.config.js'));
    assert.ok(idx('config/api.config.js') < idx('services/auth.service.js'));
    assert.ok(idx('services/auth.service.js') < srcs.findIndex((s) => s.includes('js/pages/')), 'script trang đứng sau service');
  }
  assert.match(read('pages/reset-password.html'), /<meta name="referrer" content="no-referrer">/);
});

test('(e) CSP: không inline script/handler, không style="", mọi lớp CSS mới dùng đều đã có, không res.data', () => {
  const { ok, issues } = verifyFrontendCsp();
  assert.equal(ok, true, issues.join('\n'));
  assert.deepEqual(findInlineStyles(), []);

  const css = loadAllCss();
  const files = ['pages/forgot-password.html', 'pages/reset-password.html', 'pages/login.html', 'js/pages/forgot-password.js',
    'js/pages/reset-password.js', 'js/pages/admin-users.js', 'js/services/auth.service.js'];
  for (const rel of files) {
    const src = read(rel);
    if (rel.endsWith('.html')) {
      assert.ok(!/<script(?![^>]*\ssrc=)[^>]*>/i.test(src), `${rel}: có inline <script>`);
      assert.ok(!/\son[a-z]+\s*=/i.test(src), `${rel}: có inline handler`);
      assert.ok(!/\sstyle\s*=/i.test(src), `${rel}: có style=""`);
    }
    assert.ok(!/res\.data\b|\.data\?\./.test(src), `${rel}: không được dùng res.data`);
    assert.ok(!/console\.(log|error|warn|debug)/.test(src), `${rel}: còn console.*`);
    for (const cls of classesIn(src)) {
      if (cls.startsWith('js-') || cls === 'is-invalid') continue;
      assert.ok(isDefined(css, cls), `${rel}: lớp .${cls} chưa có trong CSS`);
    }
  }
});

/* ---------- (a) forgot-password ---------- */

test('(a) forgot: gửi → đúng thông báo chung của máy chủ + nút "Quay lại đăng nhập"; nút khóa 30 giây (đếm bằng chữ); lần hai bị chặn', async (t) => {
  const w = await world();
  t.after(w.app.close);
  // Chuỗi trên trang phải khớp chính xác thông báo máy chủ đang trả (chống lệch khi R2A đổi chữ).
  const direct = await w.app.call('POST', '/auth/forgot-password', { body: { email: 'khong-co@example.com' } });
  assert.equal(direct.body.message, GENERIC);

  const page = await submitForgot(w, '  KHACH@Example.com ');
  const sent = page.getCalls('POST', '/auth/forgot-password');
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].body, { email: 'khach@example.com' });
  assert.equal(page.el('formDone').hidden, false);
  assert.equal(page.el('formDone').textContent, GENERIC);
  assert.equal(page.el('backToLoginBtn').hidden, false);
  assert.match(read('pages/forgot-password.html'), /id="backToLoginBtn" hidden>Quay lại đăng nhập</, 'ẩn cho tới khi gửi xong');
  assert.equal(page.el('submitBtn').disabled, true, 'nút khóa');
  assert.match(page.el('submitBtn').textContent, /Gửi lại sau 30 giây/, 'đếm ngược bằng chữ, không chỉ màu');

  page.el('forgotForm').fire('submit'); // Enter trong ô nhập khi nút đang khóa
  await page.settle(150);
  assert.equal(page.getCalls('POST', '/auth/forgot-password').length, 1, 'lần hai bị chặn, không gọi API');

  await flush();
  assert.equal(w.mailer.sent.length, 1);
  assert.equal(w.mailer.sent[0].to, 'khach@example.com');
});

test('(a) forgot: email không tồn tại → cùng thông báo, không gửi thư (không lộ email có tài khoản hay không)', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const page = await submitForgot(w, 'khong-ton-tai@example.com');
  assert.equal(page.el('formDone').hidden, false);
  assert.equal(page.el('formDone').textContent, GENERIC);
  assert.equal(page.el('formAlert').hidden, true);
  await flush();
  assert.equal(w.mailer.sent.length, 0);
});

test('(a) forgot: email sai định dạng bị chặn trước khi gọi API', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const page = await submitForgot(w, 'khong-phai-email');
  assert.equal(page.calls.length, 0);
  assert.equal(page.el('email-error').hidden, false);
  assert.match(page.el('email-error').textContent, /Email chưa đúng định dạng/);
  assert.equal(page.el('submitBtn').disabled, false, 'không khóa khi chưa gửi gì');
  page.el('email').value = '';
  page.el('forgotForm').fire('submit');
  await page.settle(80);
  assert.match(page.el('email-error').textContent, /Vui lòng nhập email/);
  assert.equal(page.calls.length, 0);
});

test('(a) forgot: lỗi 429 hiện đúng chữ và cũng khóa nút (bộ giới hạn thật của máy chủ)', async (t) => {
  const w = await world({ env: { AUTH_RATE_LIMIT_MAX: '1' } });
  t.after(w.app.close);
  const first = await submitForgot(w, 'khach@example.com');
  assert.equal(first.el('formDone').textContent, GENERIC);
  const second = await submitForgot(w, 'khach@example.com'); // trang mới, cùng IP → vượt hạn mức
  const calls = second.getCalls('POST', '/auth/forgot-password');
  assert.equal(calls.length, 1);
  assert.equal(second.el('formAlert').hidden, false);
  assert.equal(second.el('formAlert').textContent, RATE_LIMITED);
  assert.equal(second.el('formDone').hidden, true);
  assert.equal(second.el('submitBtn').disabled, true);
  assert.match(second.el('submitBtn').textContent, /30 giây/);
});

test('(a) forgot: lỗi mạng → thông báo ngắn, giữ nguyên ô nhập, không khóa nút; thử lại được', async (t) => {
  const w = await world();
  t.after(w.app.close);
  let down = true;
  const page = await open(w, 'forgot-password.html', {
    fetchOverride: async () => { if (down) throw new Error('offline'); return null; }
  });
  page.el('email').value = 'khach@example.com';
  page.el('forgotForm').fire('submit');
  await page.settle(150);
  assert.equal(page.el('formAlert').hidden, false);
  assert.match(page.el('formAlert').textContent, /Không kết nối được tới máy chủ/);
  assert.equal(page.el('email').value, 'khach@example.com');
  assert.equal(page.el('submitBtn').disabled, false);
  assert.equal(page.el('submitBtn').textContent, 'Gửi hướng dẫn');
  assert.equal(page.el('formDone').hidden, true);

  down = false;
  page.el('forgotForm').fire('submit');
  await page.settle(200);
  assert.equal(page.el('formDone').textContent, GENERIC);
  assert.equal(page.el('formAlert').hidden, true);
});

test('(c) người đã đăng nhập mở trang quên/đặt lại mật khẩu → về trang chủ của vai trò; khách không bị đẩy đi', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const session = { token: w.customer.token, user: w.customer.user };
  const forgotIn = await open(w, 'forgot-password.html', { session });
  assert.deepEqual(forgotIn.navigations, ['customer-dashboard.html']);
  assert.equal(forgotIn.calls.length, 0);

  const resetIn = await open(w, 'reset-password.html', { session, hash: '#token=' + 'A'.repeat(43) });
  assert.deepEqual(resetIn.navigations, ['customer-dashboard.html']);
  assert.equal(resetIn.historyCalls.length, 1, 'token vẫn bị xóa khỏi URL trước khi chuyển hướng');
  assert.equal(resetIn.win.location.hash, '');

  const admin = await w.app.loginStaff('admin');
  const adminPage = await open(w, 'forgot-password.html', { session: { token: admin.token, user: admin.user } });
  assert.deepEqual(adminPage.navigations, ['admin-dashboard.html']);

  const guestForgot = await open(w, 'forgot-password.html');
  const guestReset = await open(w, 'reset-password.html');
  assert.deepEqual(guestForgot.navigations, []);
  assert.deepEqual(guestReset.navigations, []);
});

/* ---------- (b) reset-password ---------- */

test('(b) reset: luồng đầy đủ — token từ thư (#token=) bị xóa khỏi URL, mật khẩu yếu/không khớp bị chặn trước API, thành công → chuyển tới login, phiên cũ bị thu hồi, liên kết dùng lại bị từ chối', async (t) => {
  const w = await world();
  t.after(w.app.close);
  await submitForgot(w, 'khach@example.com');
  await flush();
  assert.equal(w.mailer.sent.length, 1);
  const token = tokenOf(w.mailer.sent[0]);
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);

  const page = await open(w, 'reset-password.html', { hash: `#token=${token}` });
  // token bị xóa khỏi thanh địa chỉ ngay sau khi đọc
  assert.deepEqual(page.historyCalls, ['/pages/reset-password.html']);
  assert.equal(page.win.location.hash, '');
  assert.equal(page.win.location.search, '');
  assert.ok(!page.win.location.href.includes(token));
  assert.equal(page.el('resetFormWrap').hidden, false);
  assert.equal(page.el('resetInvalid').hidden, true);
  assert.ok([...page.store.values()].every((v) => !v.includes(token)), 'token không vào storage');

  // mật khẩu yếu / không khớp bị chặn trước khi gọi API
  await submitReset(page, 'abc12', 'abc12');
  assert.equal(page.el('newPassword-error').hidden, false);
  assert.match(page.el('newPassword-error').textContent, /ít nhất 8 ký tự/);
  await submitReset(page, 'chuxoaso', 'chuxoaso');
  assert.equal(page.el('newPassword-error').hidden, false, 'thiếu chữ số');
  await submitReset(page, NEW_PASSWORD, 'matkhaukhac1');
  assert.equal(page.el('confirmPassword-error').textContent, 'Mật khẩu xác nhận không khớp.');
  assert.equal(page.el('newPassword-error').hidden, true);
  await submitReset(page, NEW_PASSWORD, '');
  assert.match(page.el('confirmPassword-error').textContent, /xác nhận/);
  assert.equal(page.getCalls('POST', '/auth/reset-password').length, 0, 'chưa có yêu cầu nào tới máy chủ');

  // thành công
  await submitReset(page, NEW_PASSWORD, NEW_PASSWORD);
  const posts = page.getCalls('POST', '/auth/reset-password');
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].body, { token, newPassword: NEW_PASSWORD });
  assert.equal(page.el('resetDone').hidden, false);
  assert.equal(page.el('resetFormWrap').hidden, true);
  assert.equal(page.el('newPassword').value, '', 'ô mật khẩu được xóa sau khi xong');
  assert.equal(page.el('confirmPassword').value, '');
  await page.settle(1700);
  assert.equal(page.win.location.href, 'login.html', 'chuyển tới trang đăng nhập');

  // hiệu lực phía máy chủ: mật khẩu mới dùng được, cũ không, phiên cũ bị thu hồi
  const loginNew = await w.app.call('POST', '/auth/login', { body: { identifier: 'khach@example.com', password: NEW_PASSWORD } });
  assert.equal(loginNew.status, 200);
  assert.equal((await w.app.call('POST', '/auth/login', { body: { identifier: 'khach@example.com', password: 'matkhau123' } })).status, 401);
  const stale = await w.app.call('GET', '/auth/me', { token: w.customer.token });
  assert.equal(stale.status, 401);
  assert.equal(stale.body.code, 'token_revoked');

  // dùng lại liên kết → thông báo không hợp lệ + nút xin liên kết mới
  const again = await open(w, 'reset-password.html', { hash: `#token=${token}` });
  await submitReset(again, 'matkhauthuba1');
  assert.equal(again.getCalls('POST', '/auth/reset-password').length, 1);
  assert.equal(again.el('resetInvalid').hidden, false);
  assert.equal(again.el('resetFormWrap').hidden, true);
  assert.equal(again.el('resetDone').hidden, true);
  const html = read('pages/reset-password.html');
  assert.match(html, /<h1>Liên kết không hợp lệ hoặc đã hết hạn<\/h1>/);
  assert.match(html, /<a class="btn btn-primary btn-lg btn-block" href="forgot-password\.html" id="requestNewLinkBtn">Yêu cầu liên kết mới<\/a>/);
});

test('(b) reset: vẫn chấp nhận ?token= và cũng xóa khỏi URL; token lạ (đúng dạng) → thông báo + nút xin lại', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const fake = 'B'.repeat(43);
  const page = await open(w, 'reset-password.html', { search: `?token=${fake}` });
  assert.deepEqual(page.historyCalls, ['/pages/reset-password.html']);
  assert.equal(page.win.location.search, '');
  assert.ok(!page.win.location.href.includes(fake));
  await submitReset(page, NEW_PASSWORD);
  const posts = page.getCalls('POST', '/auth/reset-password');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].body.token, fake);
  assert.equal(page.el('resetInvalid').hidden, false);
  assert.equal(page.el('resetFormWrap').hidden, true);
  assert.equal(page.el('newPassword').value, '');
});

test('(b) reset: thiếu token hoặc token sai dạng → cùng thông báo, KHÔNG gọi API', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const missing = await open(w, 'reset-password.html');
  assert.equal(missing.el('resetInvalid').hidden, false);
  assert.equal(missing.el('resetFormWrap').hidden, true);
  assert.equal(missing.calls.length, 0);
  assert.equal(missing.historyCalls.length, 0, 'không có token thì không đụng tới URL');

  const malformed = await open(w, 'reset-password.html', { hash: '#token=abc!def' });
  assert.equal(malformed.el('resetInvalid').hidden, false);
  assert.equal(malformed.el('resetFormWrap').hidden, true);
  assert.equal(malformed.calls.length, 0);
  assert.equal(malformed.win.location.hash, '', 'token sai dạng cũng bị xóa khỏi URL');
});

test('(b) reset: lỗi mạng/429 giữ nguyên ô nhập và token để thử lại; không rơi vào trạng thái "hết hạn"', async (t) => {
  const w = await world();
  t.after(w.app.close);
  await submitForgot(w, 'khach@example.com');
  await flush();
  const token = tokenOf(w.mailer.sent[0]);
  let mode = 'offline';
  const page = await open(w, 'reset-password.html', {
    hash: `#token=${token}`,
    fetchOverride: async (method, url) => {
      if (!url.includes('/auth/reset-password')) return null;
      if (mode === 'offline') throw new Error('offline');
      if (mode === 'limited') return json(429, { success: false, data: null, code: 'rate_limited', message: 'Bạn thử quá nhiều lần.' });
      return null;
    }
  });
  await submitReset(page, NEW_PASSWORD);
  assert.match(page.el('formAlert').textContent, /Không kết nối được tới máy chủ/);
  assert.equal(page.el('resetFormWrap').hidden, false);
  assert.equal(page.el('newPassword').value, NEW_PASSWORD);

  mode = 'limited';
  await submitReset(page, NEW_PASSWORD);
  assert.equal(page.el('formAlert').textContent, RATE_LIMITED);
  assert.equal(page.el('resetInvalid').hidden, true);

  mode = 'ok';
  await submitReset(page, NEW_PASSWORD);
  assert.equal(page.el('resetDone').hidden, false, 'token vẫn còn dùng được sau các lỗi tạm thời');
});

/* ---------- (d) admin: mật khẩu tạm ---------- */

async function adminWorld() {
  const w = await world();
  const admin = await w.app.loginStaff('admin');
  const otherAdmin = await w.app.loginStaff('admin');
  const disabled = await w.app.registerCustomer({ email: 'bi-khoa@example.com' });
  const off = await w.app.call('POST', `/admin/users/${disabled.user.id}/disable`, { token: admin.token, body: {} });
  assert.equal(off.status, 200);
  const session = { token: admin.token, user: { id: admin.user.id, role: 'admin', fullName: admin.user.fullName } };
  return { ...w, admin, otherAdmin, disabled, session };
}

const cardOf = (html, id) => {
  const found = html.split('<li class="pet-row"').slice(1).find((c) => c.includes(`data-id="${id}"`));
  assert.ok(found, `thẻ người dùng ${id}`);
  return found;
};

/** Bấm nút → xác nhận → trả hộp thoại mật khẩu. */
async function requestTempPassword(page, userId) {
  page.click('userListContainer', 'set-temp-password', { userId });
  const confirmDlg = page.dialogs.filter((d) => !d.removed).pop();
  assert.ok(confirmDlg, 'có hộp thoại xác nhận');
  confirmDlg.fire('click', { target: confirmDlg.querySelector('[data-act="ok"]') });
  await page.settle(800);
  return page.dialogs.filter((d) => !d.removed && d._html.includes('tempPwValue')).pop();
}

test('(d) admin: nút chỉ có cho tài khoản active không phải admin; xác nhận nêu rõ hậu quả; hủy thì không gọi API', async (t) => {
  const w = await adminWorld();
  t.after(w.app.close);
  const page = await open(w, 'admin-users.html', { session: w.session, settleMs: 500 });
  const html = page.el('userListContainer').innerHTML;
  const btn = (id) => cardOf(html, id).includes('data-action="set-temp-password"');
  assert.equal(btn(w.customer.user.id), true, 'khách đang active có nút');
  assert.equal(btn(w.disabled.user.id), false, 'tài khoản bị khóa không có nút');
  assert.equal(btn(w.admin.user.id), false, 'chính admin không có nút');
  assert.equal(btn(w.otherAdmin.user.id), false, 'admin khác không có nút');
  assert.match(cardOf(html, w.customer.user.id), />Đặt mật khẩu tạm</);

  page.click('userListContainer', 'set-temp-password', { userId: w.customer.user.id });
  const dlg = page.dialogs.filter((d) => !d.removed).pop();
  const text = dlg.querySelector('#confirmText').textContent;
  assert.match(text, /đăng xuất khỏi mọi thiết bị/);
  assert.match(text, /phải đổi mật khẩu ở lần đăng nhập kế tiếp/);
  assert.equal(dlg.querySelector('#confirmTitle').textContent, 'Đặt mật khẩu tạm');
  dlg.fire('click', { target: dlg.querySelector('[data-act="cancel"]') });
  await page.settle(500);
  assert.equal(page.getCalls('POST', '/temp-password').length, 0, 'hủy → không gọi API');
  assert.equal(page.dialogs.filter((d) => !d.removed && d._html.includes('tempPwValue')).length, 0);
});

test('(d) admin: mật khẩu tạm chỉ hiện trong hộp thoại, sao chép được, biến mất khi đóng, không nằm trong storage/Toast/danh sách', async (t) => {
  const w = await adminWorld();
  t.after(w.app.close);
  const page = await open(w, 'admin-users.html', { session: w.session, settleMs: 500, clipboard: true });
  const pwDlg = await requestTempPassword(page, w.customer.user.id);
  assert.ok(pwDlg, 'hộp thoại mật khẩu tạm đã mở');
  assert.equal(page.getCalls('POST', '/temp-password').length, 1);
  assert.ok(page.getCalls('POST', '/temp-password')[0].url.endsWith(`/admin/users/${w.customer.user.id}/temp-password`));

  const input = pwDlg.querySelector('#tempPwValue');
  const status = pwDlg.querySelector('#tempPwCopyStatus');
  const pw = input.value;
  assert.equal(pw.length, 12, 'mật khẩu tạm 12 ký tự từ máy chủ');
  assert.match(pwDlg._html, /Chỉ hiển thị một lần; hãy gửi cho người dùng qua kênh an toàn\./);
  assert.match(pwDlg._html, /data-act="copy">Sao chép</);
  assert.equal(pwDlg.open, true);

  // không rò rỉ ra nơi khác
  assert.ok([...page.store.values()].every((v) => !v.includes(pw)), 'không vào localStorage');
  assert.ok(![...page.toastMessages(), ...page.toastTitles()].some((m) => m.includes(pw)), 'không vào Toast');
  assert.ok(!page.el('userListContainer').innerHTML.includes(pw), 'không vào danh sách');
  assert.ok(!pwDlg._html.includes(pw), 'không nằm trong HTML (chỉ ở ô chỉ-đọc)');
  assert.ok(!JSON.stringify(page.calls).includes(pw), 'không gửi đi đâu khác');

  // sao chép bằng navigator.clipboard
  const copyBtn = makeEl('copy');
  copyBtn.setAttribute('data-act', 'copy');
  pwDlg.fire('click', { target: copyBtn });
  await page.settle(60);
  assert.deepEqual(page.clipboardWrites, [pw]);
  assert.match(status.textContent, /Đã sao chép/);

  // bấm ra nền không làm mất mật khẩu
  pwDlg.fire('click', { target: pwDlg });
  assert.equal(pwDlg.open, true);
  assert.equal(input.value, pw);

  // hiệu lực nghiệp vụ phía máy chủ
  const login = await w.app.call('POST', '/auth/login', { body: { identifier: 'khach@example.com', password: pw } });
  assert.equal(login.status, 200);
  assert.equal(login.data.user.mustChangePassword, true, 'phải đổi mật khẩu ở lần đăng nhập kế tiếp');
  assert.equal((await w.app.call('POST', '/auth/login', { body: { identifier: 'khach@example.com', password: 'matkhau123' } })).status, 401);
  assert.equal((await w.app.call('GET', '/auth/me', { token: w.customer.token })).body.code, 'token_revoked', 'đăng xuất mọi nơi');

  // đóng → xóa khỏi DOM và biến
  const closeBtn = makeEl('close');
  closeBtn.setAttribute('data-act', 'close');
  pwDlg.fire('click', { target: closeBtn });
  assert.equal(pwDlg.open, false);
  assert.equal(pwDlg.removed, true, 'gỡ khỏi DOM');
  assert.equal(input.value, '', 'ô mật khẩu được xóa');
  assert.equal(pwDlg.innerHTML, '');
  assert.ok([...page.store.values()].every((v) => !v.includes(pw)));
});

test('(d) admin: không có navigator.clipboard → dự phòng chọn văn bản, hướng dẫn nhấn Ctrl+C; đóng bằng Esc (sự kiện close) cũng xóa mật khẩu', async (t) => {
  const w = await adminWorld();
  t.after(w.app.close);
  const page = await open(w, 'admin-users.html', { session: w.session, settleMs: 500 }); // không có navigator
  const pwDlg = await requestTempPassword(page, w.customer.user.id);
  const input = pwDlg.querySelector('#tempPwValue');
  const status = pwDlg.querySelector('#tempPwCopyStatus');
  assert.equal(input.value.length, 12);
  const copyBtn = makeEl('copy');
  copyBtn.setAttribute('data-act', 'copy');
  pwDlg.fire('click', { target: copyBtn });
  await page.settle(60);
  assert.match(status.textContent, /Ctrl\+C/);
  assert.equal(input.value.length, 12, 'mật khẩu vẫn còn để người dùng chọn/sao chép tay');
  pwDlg.close(); // giống Esc: trình duyệt tự đóng và phát sự kiện close
  assert.equal(input.value, '');
  assert.equal(pwDlg.removed, true);
});

test('(d) admin: tài khoản đã đổi trạng thái (không còn active) → báo lỗi của máy chủ, KHÔNG hiện hộp thoại mật khẩu', async (t) => {
  const w = await adminWorld();
  t.after(w.app.close);
  const page = await open(w, 'admin-users.html', { session: w.session, settleMs: 500 });
  // Máy chủ khóa tài khoản sau khi danh sách đã tải xong.
  assert.equal((await w.app.call('POST', `/admin/users/${w.customer.user.id}/disable`, { token: w.admin.token, body: {} })).status, 200);
  const pwDlg = await requestTempPassword(page, w.customer.user.id);
  assert.equal(pwDlg, undefined);
  assert.equal(page.getCalls('POST', '/temp-password').length, 1);
  assert.ok(page.toastTitles().some((m) => /Không đặt được mật khẩu tạm/.test(m)));
  assert.ok(page.toastMessages().some((m) => /đang hoạt động/.test(m)), 'hiện đúng lời của máy chủ');
});
