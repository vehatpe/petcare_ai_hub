'use strict';
/**
 * F6-D — Chuông thông báo trên header (giao diện cho cả 4 vai trò).
 * Nạp script THẬT (format.js, api.config.js, auth.service.js, notification.service.js, header.js) trên DOM có cấu trúc
 * (helpers/mini-dom.js). `fetch` của trang nối tới Express thật + DB giả (harness), nên DTO và route là của backend thật.
 * Chỉ có hai thứ được điều khiển: đồng hồ polling (hẹn giờ giả) và — ở vài ca — phản hồi mạng (để tạo lỗi 429/500,
 * giữ phản hồi, hoặc dữ liệu `linkUrl` mà CHECK của DB không cho lưu). Không giả service/Api/header.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { startTestApp } = require('./helpers/harness');
const { openHeaderPage, HEADER_SCRIPTS, FRONTEND } = require('./helpers/mini-dom');

const SERVICE = 'js/services/notification.service.js';
const SCRIPTS = HEADER_SCRIPTS.flatMap((s) => (s.endsWith('components/header.js') ? [SERVICE, s] : [s]));
const API_PREFIX = '/api/v1';

/* ---------- tiện ích ---------- */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(cond, what, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return;
    await sleep(5);
  }
  assert.fail(`quá hạn chờ: ${what}`);
}

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();

/** Hẹn giờ giả: không chạy gì cho tới khi test gọi fire(). */
function makeTimers() {
  let seq = 0;
  const queue = new Map();
  return {
    setTimeout(fn, ms) { seq += 1; queue.set(seq, { fn, ms }); return seq; },
    clearTimeout(id) { queue.delete(id); },
    pendingPolls: () => [...queue.values()].filter((t) => t.ms >= 60000).map((t) => t.ms),
    fire() {
      const entry = [...queue.entries()].find(([, t]) => t.ms >= 60000);
      assert.ok(entry, 'không có hẹn giờ polling nào đang chờ');
      queue.delete(entry[0]);
      entry[1].fn();
    }
  };
}

const isCountPath = (p) => p.startsWith(`${API_PREFIX}/notifications/unread-count`);
const isListPath = (p) => /^\/api\/v1\/notifications(\?|$)/.test(p);
const isReadPath = (p) => /^\/api\/v1\/notifications\/[^/]+\/read$/.test(p);
const isReadAllPath = (p) => p === `${API_PREFIX}/notifications/read-all`;
const isCount = (c) => c.method === 'GET' && isCountPath(c.path);
const isList = (c) => c.method === 'GET' && isListPath(c.path);
const isRead = (c) => c.method === 'POST' && isReadPath(c.path);
const isReadAll = (c) => c.method === 'POST' && isReadAllPath(c.path);
const isNotifCall = (c) => c.path.startsWith(`${API_PREFIX}/notifications`);

const sess = (who) => ({ token: who.token, user: who.user });

/** Seed thông báo qua model thật (đi qua kiểm tra CHECK của DB giả). Trả về danh sách id, mới nhất trước. */
async function seed(app, userId, n = 1, over = {}) {
  const ids = [];
  const base = Date.now() - 60 * 1000;
  for (let i = 0; i < n; i += 1) {
    const id = crypto.randomUUID();
    ids.push(id);
    await app.models.notifications.insert({
      id, userId, type: 'system.test', title: `Thông báo ${i}`, body: 'Nội dung',
      createdAt: new Date(base - i * 1000), ...over
    });
  }
  return ids;
}

/** Mở một trang giả có header + service thật; `override(method, pathAndQuery, init)` có thể trả Response thay mạng thật. */
function openBell({ app, session, file = 'customer-dashboard.html', override, timers = makeTimers(), scripts = SCRIPTS }) {
  const origin = new URL(app.baseUrl).origin;
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const full = String(url).startsWith('/') ? origin + url : String(url);
    const pathAndQuery = full.slice(origin.length);
    calls.push({ method, path: pathAndQuery, auth: (init.headers && init.headers.Authorization) || '' });
    if (override) {
      const res = await override(method, pathAndQuery, init);
      if (res) return res;
    }
    return fetch(full, init);
  };
  const page = openHeaderPage({
    file, session, scripts, fetchImpl, timers: { setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout }
  });
  return { page, calls, timers };
}

const trigger = (page) => page.$('#notifTrigger');
const panel = (page) => page.$('#notifPanel');
const badge = (page) => page.$('#notifBadge');
const items = (page) => page.$$('#notifPanel .notif-item');
const badgeText = (page) => { const b = badge(page); return b && !b.hidden ? b.textContent : null; };
const service = (page) => page.win.NotificationService;
const dispatchVisibility = (page) => { for (const fn of page.docListeners.get('visibilitychange') || []) fn({ type: 'visibilitychange' }); };

async function openPanel(page) {
  page.click(trigger(page));
  assert.equal(panel(page).hidden, false, 'bảng phải mở');
}

function navShape(page) {
  return page.$('.main-nav').children.map((el) => (el.tagName === 'A'
    ? { link: el.textContent, href: el.getAttribute('href') }
    : { group: el.querySelector('button').textContent, items: el.querySelectorAll('a').map((a) => [a.textContent, a.getAttribute('href')]) }));
}

async function withApp(fn) {
  const app = await startTestApp();
  try { await fn(app); } finally { await app.close(); }
}

/* ---------- Tầng API ---------- */
test('Api.notifications: đúng 4 hàm, đúng đường dẫn/phương thức/query, mã hóa id', async () => {
  await withApp(async (app) => {
    const { page, calls } = openBell({
      app, session: null, file: 'booking.html',
      override: async () => json(200, { success: true, data: { items: [], nextCursor: null } })
    });
    const N = page.win.Api.notifications;
    assert.deepEqual(Object.keys(N).sort(), ['list', 'markAllRead', 'markRead', 'unreadCount']);
    await N.list({ limit: 5, before: 'abc', unread: true });
    await N.list();
    await N.unreadCount();
    await N.markRead('x y/1');
    await N.markAllRead();
    assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), [
      `GET ${API_PREFIX}/notifications?limit=5&before=abc&unread=1`,
      `GET ${API_PREFIX}/notifications`,
      `GET ${API_PREFIX}/notifications/unread-count`,
      `POST ${API_PREFIX}/notifications/x%20y%2F1/read`,
      `POST ${API_PREFIX}/notifications/read-all`
    ]);
  });
});

test('NotificationService: thời gian tương đối và kiểm tra đường dẫn nội bộ', () => {
  const svc = openHeaderPage({ file: 'booking.html', session: null, scripts: SCRIPTS }).win.NotificationService;
  const now = Date.UTC(2026, 11, 9, 5, 0, 0);
  const ago = (ms) => new Date(now - ms).toISOString();
  const MIN = 60 * 1000;
  const DAY = 24 * 60 * MIN;
  assert.equal(svc.formatRelative(ago(30 * 1000), now), 'Vừa xong');
  assert.equal(svc.formatRelative(ago(5 * MIN + 10 * 1000), now), '5 phút trước');
  assert.equal(svc.formatRelative(ago(3 * 60 * MIN), now), '3 giờ trước');
  assert.equal(svc.formatRelative(ago(2 * DAY), now), '2 ngày trước');
  assert.equal(svc.formatRelative(ago(7 * DAY), now), '7 ngày trước');
  const old = ago(8 * DAY);
  const d = new Date(old);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  assert.equal(svc.formatRelative(old, now), `${dd}/${mm}/${d.getFullYear()}`, 'quá 7 ngày hiện dd/MM/yyyy');
  assert.equal(svc.formatRelative(new Date(now + 5 * MIN).toISOString(), now), 'Vừa xong', 'giờ ở tương lai không âm');
  assert.equal(svc.formatRelative('không phải ngày', now), '');
  assert.equal(svc.formatRelative(null, now), '');

  for (const ok of ['customer-dashboard.html?booking=abc', 'provider-bookings.html', '/pages/a.html', 'a.html#x']) {
    assert.equal(svc.isInternalLink(ok), true, ok);
  }
  for (const bad of ['https://evil.test/', 'HTTP://evil.test', '//evil.test', '/\\evil.test', 'javascript:alert(1)', 'JaVaScRiPt:alert(1)',
    ' javascript:alert(1)', 'data:text/html,x', 'a.html?next=http://evil.test', 'a\nb.html', '', null, undefined, 42]) {
    assert.equal(svc.isInternalLink(bad), false, String(bad));
  }
});

/* ---------- (a) khách ---------- */
test('(a) chưa đăng nhập: không có chuông, không gọi API, không chạy polling', async () => {
  await withApp(async (app) => {
    const { page, calls, timers } = openBell({ app, session: null, file: 'booking.html' });
    await sleep(40);
    assert.equal(page.$('#notifTrigger'), null);
    assert.equal(page.$('.notif'), null);
    assert.equal(calls.length, 0, 'khách vãng lai không gọi API nào');
    assert.equal(service(page).isRunning(), false);
    assert.equal(timers.pendingPolls().length, 0);
  });
});

/* ---------- (b) 4 vai trò ---------- */
test('(b) mỗi vai trò đăng nhập đều có chuông; gọi unread-count đúng một lần; không đổi bố cục các mục hiện có', async () => {
  await withApp(async (app) => {
    const who = {
      customer: await app.registerCustomer(),
      provider: await app.loginStaff('provider'),
      vet: await app.loginStaff('vet'),
      admin: await app.loginStaff('admin')
    };
    for (const [role, user] of Object.entries(who)) {
      const { page, calls, timers } = openBell({ app, session: sess(user), file: 'account.html' });
      await waitFor(() => calls.filter(isCount).length === 1, `${role}: unread-count`);
      await waitFor(() => timers.pendingPolls().length === 1, `${role}: hẹn giờ polling`);
      await sleep(60);
      assert.equal(calls.filter(isCount).length, 1, `${role}: chỉ một lần đếm khi khởi động`);
      assert.equal(calls.filter(isList).length, 0, `${role}: mở trang không tải danh sách`);
      assert.equal(calls.filter((c) => isRead(c) || isReadAll(c)).length, 0, `${role}: không tự đánh dấu đã đọc`);
      assert.equal(calls.filter(isCount)[0].auth, `Bearer ${user.token}`);

      const bell = trigger(page);
      assert.ok(bell, `${role}: có chuông`);
      assert.equal(bell.tagName, 'BUTTON');
      assert.equal(bell.getAttribute('type'), 'button');
      assert.equal(bell.getAttribute('aria-haspopup'), 'true');
      assert.equal(bell.getAttribute('aria-expanded'), 'false');
      assert.equal(bell.getAttribute('aria-controls'), 'notifPanel');
      assert.equal(bell.getAttribute('aria-label'), 'Thông báo, 0 chưa đọc');
      assert.equal(panel(page).hidden, true, `${role}: bảng mặc định ẩn`);
      assert.equal(badge(page).hidden, true);
      assert.equal(timers.pendingPolls().length, 1, `${role}: đúng một hẹn giờ polling`);

      // Cùng phiên nhưng KHÔNG có script service: header y hệt, chỉ thiếu chuông.
      const plain = openHeaderPage({ file: 'account.html', session: sess(user), scripts: HEADER_SCRIPTS });
      assert.equal(plain.$('.notif'), null);
      assert.equal(JSON.stringify(navShape(page)), JSON.stringify(navShape(plain)), `${role}: menu chính không đổi`);
      const sig = (p, skipBell) => p.$('[data-auth-slot="header"]').children
        .filter((el) => !(skipBell && el.classList.contains('notif'))).map((el) => `${el.tagName}.${el.className}`);
      assert.deepEqual(sig(page, true), sig(plain, false), `${role}: các mục trong khu tài khoản không đổi`);
      assert.deepEqual(sig(page, false).filter((s) => s === 'DIV.notif').length, 1, `${role}: đúng một chuông`);
      assert.ok(page.$('#mobileMenuToggle'), `${role}: nút menu di động còn nguyên`);
      assert.ok(page.$('#accountTrigger'), `${role}: menu tài khoản còn nguyên`);
    }
  });
});

test('thiếu script service (tải lỗi): header vẫn hiển thị bình thường, không chuông, không ném lỗi', async () => {
  await withApp(async (app) => {
    const user = await app.registerCustomer();
    const page = openHeaderPage({ file: 'account.html', session: sess(user), scripts: HEADER_SCRIPTS });
    assert.equal(typeof page.win.NotificationService, 'undefined');
    assert.equal(page.$('.notif'), null);
    assert.ok(page.$('#accountTrigger'), 'menu tài khoản vẫn có');
    assert.ok(page.$$('.main-nav a').length > 0, 'menu chính vẫn có');
  });
});

test('tài khoản đang bắt buộc đổi mật khẩu: không chuông, không gọi API thông báo', async () => {
  await withApp(async (app) => {
    const user = await app.registerCustomer();
    const forced = { ...user.user, mustChangePassword: true };
    const { page, calls, timers } = openBell({
      app, session: { token: user.token, user: forced }, file: 'change-password.html',
      override: async (m, p) => (p === `${API_PREFIX}/auth/me` ? json(200, { success: true, data: { user: forced } }) : undefined)
    });
    await sleep(60);
    assert.equal(page.$('.notif'), null);
    assert.equal(calls.filter(isNotifCall).length, 0);
    assert.equal(timers.pendingPolls().length, 0);
  });
});

/* ---------- (c) huy hiệu ---------- */
test('(c) huy hiệu: 0 ẩn; 5 hiện "5"; 99 hiện "99"; 100 và 150 hiện "99+"; nhãn truy cập luôn có số thật', async () => {
  await withApp(async (app) => {
    const cases = [[0, null], [5, '5'], [99, '99'], [100, '99+'], [150, '99+']];
    for (const [n, shown] of cases) {
      const user = await app.registerCustomer();
      if (n) await seed(app, user.user.id, n);
      const { page } = openBell({ app, session: sess(user) });
      if (n) await waitFor(() => badgeText(page) !== null, `huy hiệu ${n}`);
      else await sleep(80);
      assert.equal(badgeText(page), shown, `n=${n}`);
      assert.equal(badge(page).hidden, n === 0);
      assert.equal(trigger(page).getAttribute('aria-label'), `Thông báo, ${n} chưa đọc`);
      assert.equal(badge(page).getAttribute('aria-hidden'), 'true', 'số trên huy hiệu không đọc trùng với nhãn nút');
    }
  });
});

/* ---------- (d) bấm mục ---------- */
test('(d) bấm mục chưa đọc: gọi markRead, CHỜ xong rồi mới điều hướng tới đúng url(); mở bảng không tự đánh dấu', async () => {
  await withApp(async (app) => {
    const user = await app.registerCustomer();
    const [id] = await seed(app, user.user.id, 1, { title: 'Lịch hẹn mới', linkUrl: 'customer-dashboard.html?booking=abc123' });
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const { page, calls } = openBell({
      app, session: sess(user),
      override: async (m, p) => { if (m === 'POST' && isReadPath(p)) await gate; return undefined; }
    });
    await waitFor(() => badgeText(page) === '1', 'huy hiệu 1');
    const before = page.win.location.href;

    await openPanel(page);
    await waitFor(() => items(page).length === 1, 'có 1 mục');
    assert.equal(trigger(page).getAttribute('aria-expanded'), 'true');
    assert.equal(calls.filter((c) => isRead(c) || isReadAll(c)).length, 0, 'mở bảng không đánh dấu đã đọc');
    const row = items(page)[0];
    assert.equal(row.tagName, 'BUTTON');
    assert.equal(row.getAttribute('type'), 'button');
    assert.ok(row.classList.contains('notif-item--unread'), 'mục chưa đọc có lớp nhấn mạnh');
    assert.match(row.textContent, /Chưa đọc/, 'chưa đọc không chỉ truyền đạt bằng màu');
    assert.match(row.textContent, /Lịch hẹn mới/);

    page.click(row);
    await waitFor(() => calls.filter(isRead).length === 1, 'đã gửi markRead');
    assert.equal(calls.filter(isRead)[0].path, `${API_PREFIX}/notifications/${id}/read`);
    await sleep(40);
    assert.equal(page.win.location.href, before, 'chưa điều hướng khi markRead còn đang chạy');
    assert.equal(badgeText(page), null, 'giao diện cập nhật lạc quan: huy hiệu về 0 ngay');

    release();
    await waitFor(() => page.win.location.href !== before, 'điều hướng');
    assert.equal(page.win.location.href, 'customer-dashboard.html?booking=abc123');
    assert.equal(panel(page).hidden, true, 'bảng đóng khi rời trang');
    const count = await app.call('GET', '/notifications/unread-count', { token: user.token });
    assert.deepEqual(count.data, { count: 0 }, 'máy chủ đã ghi nhận đã đọc');
  });
});

test('(d) linkUrl ngoài hệ thống (https://, //, javascript:, data:, ...) KHÔNG điều hướng; chỉ đánh dấu đã đọc', async () => {
  await withApp(async (app) => {
    const user = await app.registerCustomer();
    const EVIL = ['https://evil.test/', '//evil.test', 'javascript:alert(1)', 'HTTP://evil.test', 'data:text/html,x', '/\\evil.test'];
    const list = EVIL.map((linkUrl, i) => ({
      id: `00000000-0000-4000-8000-00000000000${i}`, type: 'system.test', title: `Mục ${i}`, body: null, linkUrl,
      isRead: false, createdAt: iso(i * 1000), entityType: null, entityId: null
    }));
    const { page, calls } = openBell({
      app, session: sess(user),
      override: async (m, p) => {
        if (m === 'GET' && isListPath(p)) return json(200, { success: true, message: 'ok', data: { items: list, nextCursor: null }, meta: { limit: 20, hasMore: false } });
        if (m === 'POST' && isReadPath(p)) return json(200, { success: true, message: 'ok', data: { id: p.split('/')[4], isRead: true, unreadCount: 0 } });
        return undefined;
      }
    });
    const start = page.win.location.href;
    await openPanel(page);
    await waitFor(() => items(page).length === EVIL.length, 'đủ mục');
    for (const entry of list) {
      const row = items(page).find((el) => el.getAttribute('data-notif-id') === entry.id);
      page.click(row);
      await waitFor(() => calls.filter(isRead).some((c) => c.path.includes(entry.id)), `markRead ${entry.linkUrl}`);
      await sleep(15);
      assert.equal(page.win.location.href, start, `không được điều hướng tới ${entry.linkUrl}`);
    }
    assert.equal(calls.filter(isRead).length, EVIL.length, 'mỗi mục vẫn được đánh dấu đã đọc');
    assert.equal(panel(page).hidden, false, 'không điều hướng thì bảng vẫn mở');
  });
});

test('(d) đường dẫn nội bộ bắt đầu bằng "/" được giữ nguyên; mục đã đọc có link điều hướng ngay, không gọi markRead', async () => {
  await withApp(async (app) => {
    const user = await app.registerCustomer();
    const [id] = await seed(app, user.user.id, 1, { title: 'Đã xem', linkUrl: '/pages/provider-bookings.html' });
    await app.call('POST', `/notifications/${id}/read`, { token: user.token });
    const { page, calls } = openBell({ app, session: sess(user) });
    await sleep(40);
    const before = page.win.location.href;
    await openPanel(page);
    await waitFor(() => items(page).length === 1, 'có mục');
    assert.ok(!items(page)[0].classList.contains('notif-item--unread'));
    page.click(items(page)[0]);
    await waitFor(() => page.win.location.href !== before, 'điều hướng');
    assert.equal(page.win.location.href, '/pages/provider-bookings.html');
    assert.equal(calls.filter(isRead).length, 0, 'đã đọc thì không gọi markRead nữa');
  });
});

test('(d) markRead lỗi: hoàn tác (huy hiệu và mục trở lại chưa đọc), vẫn điều hướng theo ý người dùng', async () => {
  await withApp(async (app) => {
    const user = await app.registerCustomer();
    await seed(app, user.user.id, 1, { title: 'Sẽ lỗi', linkUrl: 'provider-bookings.html' });
    const { page } = openBell({
      app, session: sess(user),
      override: async (m, p) => (m === 'POST' && isReadPath(p) ? json(500, { success: false, code: 'server_error', message: 'Lỗi máy chủ.' }) : undefined)
    });
    await waitFor(() => badgeText(page) === '1', 'huy hiệu 1');
    const before = page.win.location.href;
    await openPanel(page);
    await waitFor(() => items(page).length === 1, 'có mục');
    page.click(items(page)[0]);
    await waitFor(() => page.win.location.href !== before, 'điều hướng');
    const st = service(page).getState();
    assert.equal(st.count, 1, 'hoàn tác số chưa đọc');
    assert.equal(st.items[0].isRead, false, 'hoàn tác trạng thái mục');
    assert.equal(badgeText(page), '1');
    assert.match(panel(page).innerHTML, /Không cập nhật được thông báo/, 'báo lỗi bằng văn bản trong bảng (không alert)');
  });
});

/* ---------- (e) đánh dấu tất cả ---------- */
test('(e) "Đánh dấu tất cả đã đọc": gọi đúng một lần, đếm về 0, nút ẩn, tiêu điểm không rơi mất', async () => {
  await withApp(async (app) => {
    const user = await app.registerCustomer();
    await seed(app, user.user.id, 3);
    const { page, calls } = openBell({ app, session: sess(user) });
    await waitFor(() => badgeText(page) === '3', 'huy hiệu 3');
    await openPanel(page);
    await waitFor(() => items(page).length === 3, 'có 3 mục');
    const markAll = () => page.$('#notifPanel [data-notif-action="markall"]');
    assert.equal(markAll().hidden, false, 'còn chưa đọc thì hiện nút');
    markAll().focus();

    page.click(markAll());
    await waitFor(() => calls.filter(isReadAll).length === 1, 'gọi read-all');
    await waitFor(() => badgeText(page) === null, 'huy hiệu về 0');
    await sleep(40);
    assert.equal(calls.filter(isReadAll).length, 1, 'chỉ một lần');
    assert.equal(trigger(page).getAttribute('aria-label'), 'Thông báo, 0 chưa đọc');
    assert.equal(page.$$('#notifPanel .notif-item--unread').length, 0);
    assert.equal(markAll().hidden, true, 'hết chưa đọc thì ẩn nút');
    assert.equal(page.doc.activeElement.id, 'notifPanelTitle', 'tiêu điểm chuyển về tiêu đề bảng');
    const count = await app.call('GET', '/notifications/unread-count', { token: user.token });
    assert.deepEqual(count.data, { count: 0 });
  });
});

/* ---------- (f) trống / đang tải / lỗi / xem thêm ---------- */
test('(f) danh sách trống: nói thật "Chưa có thông báo nào", không mẫu giả, không nút "Đánh dấu tất cả"', async () => {
  await withApp(async (app) => {
    const user = await app.registerCustomer();
    const { page } = openBell({ app, session: sess(user) });
    await openPanel(page);
    await waitFor(() => page.$$('#notifPanel .notif-empty').length === 1, 'trạng thái trống');
    assert.match(panel(page).textContent, /Chưa có thông báo nào/);
    assert.equal(items(page).length, 0);
    assert.equal(page.$$('#notifPanel .notif-skeleton').length, 0);
    assert.equal(page.$('#notifPanel [data-notif-action="markall"]').hidden, true);
  });
});

test('(f) đang tải: khung xương nhẹ có aria-busy; xong thì thay bằng danh sách', async () => {
  await withApp(async (app) => {
    const user = await app.registerCustomer();
    await seed(app, user.user.id, 2);
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const { page } = openBell({
      app, session: sess(user),
      override: async (m, p) => { if (m === 'GET' && isListPath(p)) await gate; return undefined; }
    });
    await openPanel(page);
    await waitFor(() => page.$$('#notifPanel .notif-skeleton').length === 3, 'khung xương');
    assert.equal(page.$('#notifPanel .notif-body').getAttribute('aria-busy'), 'true');
    assert.equal(page.$$('#notifPanel .notif-empty').length, 0, 'đang tải không được hiện "trống"');
    release();
    await waitFor(() => items(page).length === 2, 'danh sách');
    assert.equal(page.$$('#notifPanel .notif-skeleton').length, 0);
    assert.equal(page.$('#notifPanel .notif-body').getAttribute('aria-busy'), 'false');
  });
});

test('(f) lỗi tải: thông báo ngắn + nút "Thử lại"; bấm thử lại tải lại và hiện danh sách', async () => {
  await withApp(async (app) => {
    const user = await app.registerCustomer();
    await seed(app, user.user.id, 1, { title: 'Sau khi thử lại' });
    let fail = true;
    const { page, calls } = openBell({
      app, session: sess(user),
      override: async (m, p) => (fail && m === 'GET' && isListPath(p) ? json(500, { success: false, code: 'server_error', message: 'Máy chủ đang bận.' }) : undefined)
    });
    await openPanel(page);
    await waitFor(() => page.$$('#notifPanel .notif-error').length === 1, 'trạng thái lỗi');
    const retry = page.$('#notifPanel [data-notif-action="retry"]');
    assert.ok(retry);
    assert.equal(retry.textContent, 'Thử lại');
    assert.equal(retry.tagName, 'BUTTON');
    assert.match(panel(page).textContent, /Máy chủ đang bận\./);
    assert.equal(page.$$('#notifPanel .notif-empty').length, 0, 'lỗi không được hiện như "trống"');

    fail = false;
    page.click(retry);
    await waitFor(() => items(page).length === 1, 'danh sách sau khi thử lại');
    assert.equal(calls.filter(isList).length, 2);
    assert.equal(page.$$('#notifPanel .notif-error').length, 0);
    assert.match(items(page)[0].textContent, /Sau khi thử lại/);
  });
});

test('danh sách: 20 mục đầu, "Xem thêm" nạp trang kế bằng con trỏ keyset `before`, không trùng mục; thời gian tương đối', async () => {
  await withApp(async (app) => {
    const user = await app.registerCustomer();
    await seed(app, user.user.id, 25);
    const { page, calls } = openBell({ app, session: sess(user) });
    await openPanel(page);
    await waitFor(() => items(page).length === 20, '20 mục đầu');
    const firstList = calls.filter(isList)[0];
    assert.match(firstList.path, /limit=20/);
    assert.doesNotMatch(firstList.path, /before=/);
    const more = page.$('#notifPanel [data-notif-action="more"]');
    assert.ok(more, 'có nút Xem thêm');
    assert.equal(more.textContent, 'Xem thêm');
    page.click(more);
    await waitFor(() => items(page).length === 25, '25 mục');
    assert.match(calls.filter(isList)[1].path, /before=/);
    assert.equal(page.$$('#notifPanel [data-notif-action="more"]').length, 0, 'hết trang thì ẩn Xem thêm');
    const ids = items(page).map((el) => el.getAttribute('data-notif-id'));
    assert.equal(new Set(ids).size, 25, 'không trùng mục');
    assert.ok(page.$$('#notifPanel time').length >= 1);
  });
});

test('thời gian tương đối trong bảng: "5 phút trước"; quá 7 ngày hiện dd/MM/yyyy', async () => {
  await withApp(async (app) => {
    const user = await app.registerCustomer();
    await seed(app, user.user.id, 1, { title: 'Mới', createdAt: new Date(Date.now() - 5 * 60 * 1000 - 10 * 1000) });
    await seed(app, user.user.id, 1, { title: 'Cũ', createdAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000) });
    const { page } = openBell({ app, session: sess(user) });
    await openPanel(page);
    await waitFor(() => items(page).length === 2, '2 mục');
    const byTitle = (t) => items(page).find((el) => el.textContent.includes(t));
    assert.match(byTitle('Mới').textContent, /5 phút trước/);
    const old = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    const expected = `${String(old.getDate()).padStart(2, '0')}/${String(old.getMonth() + 1).padStart(2, '0')}/${old.getFullYear()}`;
    assert.match(byTitle('Cũ').textContent, new RegExp(expected.replace(/\//g, '\\/')));
  });
});

/* ---------- (g) đóng bảng, tiêu điểm ---------- */
test('(g) Esc đóng và trả tiêu điểm về nút; bấm ra ngoài / bấm lại nút / Tab ra ngoài đều đóng; Tab trong bảng không đóng', async () => {
  await withApp(async (app) => {
    const user = await app.registerCustomer();
    await seed(app, user.user.id, 2);
    const { page, calls } = openBell({ app, session: sess(user) });
    await waitFor(() => badgeText(page) === '2', 'huy hiệu');
    const closed = () => panel(page).hidden === true && trigger(page).getAttribute('aria-expanded') === 'false';

    // Esc khi đang đóng: không làm gì
    assert.equal(page.key(trigger(page), 'Escape').defaultPrevented, false);

    await openPanel(page);
    await waitFor(() => items(page).length === 2, 'có mục');
    items(page)[0].focus();
    const esc = page.key(items(page)[0], 'Escape');
    assert.ok(esc.defaultPrevented);
    assert.ok(closed(), 'Esc đóng bảng');
    assert.equal(page.doc.activeElement, trigger(page), 'Esc trả tiêu điểm về nút');

    await openPanel(page);
    page.click(page.$('#outside'));
    assert.ok(closed(), 'bấm ra ngoài đóng');

    await openPanel(page);
    page.click(trigger(page));
    assert.ok(closed(), 'bấm lại nút đóng');

    await openPanel(page);
    await waitFor(() => items(page).length === 2, 'có mục');
    page.fire(items(page)[0], 'focusout', { relatedTarget: items(page)[1] });
    assert.equal(panel(page).hidden, false, 'Tab giữa các mục trong bảng không đóng (không bẫy tiêu điểm)');
    page.fire(items(page)[1], 'focusout', { relatedTarget: page.$('#outside') });
    assert.ok(closed(), 'tiêu điểm rời bảng thì đóng');

    assert.equal(calls.filter((c) => isRead(c) || isReadAll(c)).length, 0, 'mở/đóng bảng không đánh dấu đã đọc');
  });
});

/* ---------- (h) đổi tài khoản / đăng xuất ---------- */
test('(h) đổi sang tài khoản khác: xóa sạch trạng thái cũ, bỏ phản hồi đang bay, chỉ còn một hẹn giờ polling của người mới', async () => {
  await withApp(async (app) => {
    const A = await app.registerCustomer();
    const B = await app.registerCustomer();
    await seed(app, A.user.id, 3, { title: 'Riêng của người A' });
    await seed(app, B.user.id, 1, { title: 'Riêng của người B' });
    let hold = null;
    const timers = makeTimers();
    const { page, calls } = openBell({
      app, session: sess(A), timers,
      override: async (m, p, init) => {
        if (hold && m === 'GET' && isListPath(p) && init.headers.Authorization === `Bearer ${A.token}`) await hold;
        return undefined;
      }
    });
    await waitFor(() => badgeText(page) === '3', 'huy hiệu của A');
    let release;
    hold = new Promise((resolve) => { release = resolve; });
    await openPanel(page);
    await waitFor(() => calls.some(isList), 'danh sách của A đang bay');

    page.win.Api.session.set(sess(B), true);
    await waitFor(() => badgeText(page) === '1', 'huy hiệu của B');
    await waitFor(() => timers.pendingPolls().length === 1, 'một hẹn giờ');
    assert.equal(panel(page).hidden, true, 'bảng đóng khi đổi tài khoản');
    assert.equal(trigger(page).getAttribute('aria-expanded'), 'false');
    assert.equal(service(page).getState().items.length, 0, 'danh sách cũ bị xóa');
    assert.doesNotMatch(panel(page).innerHTML, /Riêng của người A/);
    assert.equal(calls.filter(isCount).slice(-1)[0].auth, `Bearer ${B.token}`, 'đếm lại bằng thẻ của người mới');

    release(); // phản hồi trễ của người trước đến sau khi đã đổi tài khoản
    await sleep(80);
    assert.equal(service(page).getState().items.length, 0, 'phản hồi của người trước bị bỏ');
    assert.doesNotMatch(panel(page).innerHTML, /Riêng của người A/);
    assert.equal(badgeText(page), '1');
    assert.deepEqual(timers.pendingPolls(), [60000]);
  });
});

test('(h) đăng xuất: bỏ chuông, dừng polling, xóa trạng thái, không còn gọi API', async () => {
  await withApp(async (app) => {
    const user = await app.registerCustomer();
    await seed(app, user.user.id, 2);
    const timers = makeTimers();
    const { page, calls } = openBell({ app, session: sess(user), timers });
    await waitFor(() => badgeText(page) === '2' && timers.pendingPolls().length === 1, 'đang chạy');
    const callsBefore = calls.length;

    page.win.Api.session.clear();
    await sleep(40);
    assert.equal(page.$('#notifTrigger'), null);
    assert.equal(service(page).isRunning(), false);
    assert.equal(service(page).getState().count, 0);
    assert.equal(timers.pendingPolls().length, 0, 'hẹn giờ đã hủy');
    assert.equal(calls.length, callsBefore, 'không có cuộc gọi mới sau khi đăng xuất');
  });
});

/* ---------- (i) polling ---------- */
test('(i) polling: 60 giây/lần; 429 giãn 120 → 300 giây rồi giữ; thành công về 60; tab ẩn thì không gọi; hiện lại thì đếm ngay', async () => {
  await withApp(async (app) => {
    const user = await app.registerCustomer();
    let tooMany = false;
    const timers = makeTimers();
    const { page, calls } = openBell({
      app, session: sess(user), timers,
      override: async (m, p) => (tooMany && isCountPath(p) ? json(429, { success: false, code: 'rate_limited', message: 'Quá nhiều yêu cầu.' }) : undefined)
    });
    const counts = () => calls.filter(isCount).length;
    const polls = () => JSON.stringify(timers.pendingPolls());
    await waitFor(() => counts() === 1 && timers.pendingPolls().length === 1, 'đếm lần đầu');
    assert.equal(polls(), '[60000]');

    timers.fire();
    await waitFor(() => counts() === 2 && timers.pendingPolls().length === 1, 'chu kỳ 2');
    assert.equal(polls(), '[60000]', 'thành công giữ 60 giây');

    tooMany = true;
    timers.fire();
    await waitFor(() => counts() === 3 && timers.pendingPolls().length === 1, 'lỗi 429 lần 1');
    assert.equal(polls(), '[120000]');
    timers.fire();
    await waitFor(() => counts() === 4 && timers.pendingPolls().length === 1, 'lỗi 429 lần 2');
    assert.equal(polls(), '[300000]');
    timers.fire();
    await waitFor(() => counts() === 5 && timers.pendingPolls().length === 1, 'lỗi 429 lần 3');
    assert.equal(polls(), '[300000]', 'tối đa 300 giây');

    tooMany = false;
    timers.fire();
    await waitFor(() => counts() === 6 && timers.pendingPolls().length === 1, 'thành công trở lại');
    assert.equal(polls(), '[60000]', 'thành công thì về 60 giây');

    // Tab ẩn: hủy hẹn giờ, không gọi gì thêm.
    page.doc.visibilityState = 'hidden';
    dispatchVisibility(page);
    assert.equal(timers.pendingPolls().length, 0, 'tab ẩn: không còn hẹn giờ');
    await sleep(60);
    assert.equal(counts(), 6, 'tab ẩn: không gọi API');

    // Hiện lại: đếm ngay rồi hẹn giờ tiếp.
    page.doc.visibilityState = 'visible';
    dispatchVisibility(page);
    await waitFor(() => counts() === 7 && timers.pendingPolls().length === 1, 'hiện lại: đếm ngay');
    assert.equal(polls(), '[60000]');
  });
});

test('(i) lỗi đếm không làm hỏng giao diện: huy hiệu giữ giá trị cũ, không ném lỗi', async () => {
  await withApp(async (app) => {
    const user = await app.registerCustomer();
    await seed(app, user.user.id, 4);
    let down = false;
    const timers = makeTimers();
    const { page } = openBell({
      app, session: sess(user), timers,
      override: async (m, p) => { if (down && isCountPath(p)) throw new TypeError('offline'); return undefined; }
    });
    await waitFor(() => badgeText(page) === '4' && timers.pendingPolls().length === 1, 'huy hiệu 4');
    down = true;
    timers.fire();
    await waitFor(() => JSON.stringify(timers.pendingPolls()) === '[120000]', 'giãn khi mất mạng');
    assert.equal(badgeText(page), '4', 'mất mạng không xóa số đã biết');
  });
});

/* ---------- (j) XSS ---------- */
test('(j) chuỗi từ API chỉ hiện dạng chữ: <img onerror>, <script>, id chứa dấu nháy không tạo phần tử/thuộc tính mới', async () => {
  await withApp(async (app) => {
    const user = await app.registerCustomer();
    const evilTitle = '<img src=x onerror=alert(1)>';
    const evilBody = '<script>alert(1)</script>';
    await seed(app, user.user.id, 1, { title: evilTitle, body: evilBody });
    const sneaky = {
      id: 'x" onmouseover="alert(1)', type: 'system.test', title: 'Id lạ', body: null, linkUrl: null,
      isRead: false, createdAt: iso(1000), entityType: null, entityId: null
    };
    const { page } = openBell({
      app, session: sess(user),
      override: async (m, p) => {
        if (m !== 'GET' || !isListPath(p)) return undefined;
        const real = await (await fetch(new URL(app.baseUrl).origin + p, { headers: { Authorization: `Bearer ${user.token}` } })).json();
        real.data.items.push(sneaky);
        return json(200, real);
      }
    });
    await openPanel(page);
    await waitFor(() => items(page).length === 2, 'hai mục');
    assert.equal(page.$$('#notifPanel img').length, 0, 'không có phần tử <img> nào được tạo');
    assert.equal(page.$$('#notifPanel script').length, 0, 'không có phần tử <script> nào được tạo');
    assert.equal(page.$$('[onmouseover]').length, 0, 'id lạ không chèn được thuộc tính');
    assert.equal(page.$$('[onerror]').length, 0);
    const titleEl = page.$$('#notifPanel .notif-item-title').find((el) => el.textContent.includes('onerror'));
    assert.ok(titleEl);
    assert.ok(titleEl.textContent.includes(evilTitle), 'hiện nguyên văn dạng chữ');
    assert.ok(panel(page).innerHTML.includes('&lt;img'), 'mã nguồn bảng chứa dạng đã thoát');
    assert.ok(!panel(page).innerHTML.includes('<img'));
    assert.ok(panel(page).innerHTML.includes('&lt;script&gt;'));
    assert.ok(panel(page).innerHTML.includes('data-notif-id="x&quot; onmouseover=&quot;alert(1)"'));
  });
});

/* ---------- (k) 26 trang ---------- */
test('(k) mọi trang dùng header.js (26 trang) có script notification.service.js đứng TRƯỚC header.js, SAU format.js và api.config.js', () => {
  const pagesDir = path.join(FRONTEND, 'pages');
  const files = [path.join(FRONTEND, 'index.html'), ...fs.readdirSync(pagesDir).filter((f) => f.endsWith('.html')).map((f) => path.join(pagesDir, f))];
  let withHeader = 0;
  for (const file of files) {
    const rel = path.relative(FRONTEND, file);
    const srcs = [...fs.readFileSync(file, 'utf8').matchAll(/<script\s+src="([^"]+)"/g)].map((m) => m[1]);
    const at = (suffix) => srcs.findIndex((s) => s.endsWith(suffix));
    const header = at('js/components/header.js');
    const svc = at('js/services/notification.service.js');
    if (header === -1) {
      assert.equal(svc, -1, `${rel}: không có header thì không cần service`);
      continue;
    }
    withHeader += 1;
    assert.notEqual(svc, -1, `${rel}: thiếu notification.service.js`);
    assert.equal(srcs.filter((s) => s.endsWith('notification.service.js')).length, 1, `${rel}: service chỉ được nạp một lần`);
    assert.ok(svc < header, `${rel}: service phải đứng trước header.js`);
    assert.ok(at('js/utils/format.js') !== -1 && at('js/utils/format.js') < svc, `${rel}: format.js phải đứng trước service`);
    assert.ok(at('js/config/api.config.js') !== -1 && at('js/config/api.config.js') < svc, `${rel}: api.config.js phải đứng trước service`);
    assert.equal(srcs[svc].replace('services/notification.service.js', ''), srcs[header].replace('components/header.js', ''), `${rel}: cùng tiền tố đường dẫn`);
  }
  assert.ok(withHeader >= 26, `chỉ thấy ${withHeader} trang dùng header.js (mong đợi ≥ 26)`);
});

/* ---------- CSS: tương phản, di động, chuyển động ---------- */
test('CSS chuông: chỉ dùng biến có sẵn; tương phản chữ ≥ 4,5:1; vùng bấm di động ≥ 44px; chuyển động ≤ 160ms và tôn trọng reduced-motion', () => {
  const cssDir = path.join(FRONTEND, 'css');
  const style = fs.readFileSync(path.join(cssDir, 'style.css'), 'utf8');
  const comp = fs.readFileSync(path.join(cssDir, 'components.css'), 'utf8');
  const luminance = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a, b) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const root = (name) => {
    const m = new RegExp(`${name}\\s*:\\s*(#[0-9A-Fa-f]{6})`).exec(style);
    assert.ok(m, `thiếu ${name} trong style.css`);
    return m[1].toUpperCase();
  };
  const rule = (selector) => {
    const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = new RegExp(`(?:^|\\n)${esc}\\s*\\{([^}]*)\\}`).exec(comp);
    assert.ok(m, `thiếu quy tắc ${selector} trong components.css`);
    return m[1];
  };
  const uses = (block, prop, value) => assert.ok(new RegExp(`${prop}\\s*:\\s*var\\(${value}\\)`).test(block), `${prop} phải là var(${value})`);

  // Cặp chữ/nền thật, đọc từ quy tắc rồi tính từ giá trị :root.
  uses(rule('.notif-badge'), 'background', '--color-danger-text');
  uses(rule('.notif-badge'), 'color', '--text-inverse');
  uses(rule('.notif-item-title'), 'color', '--text-primary');
  uses(rule('.notif-item-body'), 'color', '--text-secondary');
  uses(rule('.notif-time'), 'color', '--text-muted');
  uses(rule('.notif-item--unread'), 'background', '--color-hero-lime-soft');
  uses(rule('.notif-panel'), 'background', '--color-surface-white');
  uses(rule('.notif-notice'), 'background', '--color-danger-bg');
  uses(rule('.notif-notice'), 'color', '--color-danger-text');

  const white = root('--color-surface-white');
  const unreadBg = root('--color-hero-lime-soft');
  const hoverBg = root('--color-surface-soft-mint');
  const pairs = [
    ['badge', root('--text-inverse'), root('--color-danger-text')],
    ['tiêu đề/nền bảng', root('--text-primary'), white],
    ['tiêu đề/chưa đọc', root('--text-primary'), unreadBg],
    ['nội dung/nền bảng', root('--text-secondary'), white],
    ['nội dung/chưa đọc', root('--text-secondary'), unreadBg],
    ['nội dung/hover', root('--text-secondary'), hoverBg],
    ['thời gian/nền bảng', root('--text-muted'), white],
    ['thời gian/chưa đọc', root('--text-muted'), unreadBg],
    ['thời gian/hover', root('--text-muted'), hoverBg],
    ['lỗi/nền lỗi', root('--color-danger-text'), root('--color-danger-bg')],
    ['lỗi/nền bảng', root('--color-danger-text'), white]
  ];
  for (const [name, fg, bg] of pairs) assert.ok(ratio(fg, bg) >= 4.5, `${name}: ${ratio(fg, bg).toFixed(2)}:1 < 4,5:1`);

  // Không màu mới: khối notif-* không chứa hex rời.
  const start = comp.indexOf('Notification bell (F6-D)');
  const end = comp.indexOf('.drawer-close {');
  assert.ok(start > -1 && end > start);
  const section = comp.slice(start, end);
  assert.ok(!/#[0-9A-Fa-f]{3,6}\b/.test(section.replace(/\/\*[\s\S]*?\*\//g, '')), 'khối notif-* không được có màu hex rời');

  // Di động ≤ 640px: panel trong khung nhìn, vùng bấm ≥ 44px.
  const mobile = /@media \(max-width: 640px\)\s*\{([\s\S]*?)\n\}\n/.exec(section);
  assert.ok(mobile, 'thiếu @media (max-width: 640px) cho chuông');
  assert.match(mobile[1], /\.notif-bell\s*\{[^}]*width:\s*44px;[^}]*height:\s*44px/);
  assert.match(mobile[1], /\.notif-panel\s*\{[^}]*left:[^}]*right:[^}]*width:\s*auto/);
  assert.match(mobile[1], /min-height:\s*44px/);
  assert.match(rule('.notif-item'), /min-height:\s*44px/);

  // Chuyển động ≤ 160ms + reduced-motion.
  const anim = /animation:\s*notifIn\s+(\d+)ms/.exec(rule('.notif-panel'));
  assert.ok(anim && Number(anim[1]) <= 160, 'animation của bảng phải ≤ 160ms');
  assert.match(section, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.notif-panel\s*\{\s*animation:\s*none;/);
  assert.ok(!/infinite/.test(section), 'không có chuyển động lặp vô hạn (khung xương tĩnh)');
});

test('header.js: không style="", không alert(), không innerHTML với dữ liệu thô trong phần chuông; mọi chuỗi API qua Fmt.esc', () => {
  const src = fs.readFileSync(path.join(FRONTEND, 'js', 'components', 'header.js'), 'utf8');
  const bell = src.slice(src.indexOf('Notification bell (F6-D)'), src.indexOf('Logout (header + drawer)'));
  assert.ok(bell.length > 1000);
  assert.ok(!/style\s*=/.test(bell), 'không style=');
  assert.ok(!/\balert\s*\(/.test(bell), 'không alert()');
  assert.ok(!/console\./.test(bell), 'không console.*');
  for (const call of ['esc(item.title)', 'esc(item.body)', 'esc(item.id)', 'esc(item.createdAt)', 'esc(message)', 'esc(st.actionError)', 'esc(bellLabel(st.count))']) {
    assert.ok(bell.includes(call) || src.includes(call), `thiếu ${call}: chuỗi từ API/trạng thái phải qua Fmt.esc`);
  }
  assert.ok(/const esc = Fmt\.esc;/.test(src), 'esc phải là Fmt.esc');
  const svc = fs.readFileSync(path.join(FRONTEND, 'js', 'services', 'notification.service.js'), 'utf8');
  assert.ok(!/console\./.test(svc) && !/new\s+(WebSocket|EventSource)/.test(svc), 'service: không console, không WebSocket/SSE');
  assert.ok(!/res\.data|\.data\?\./.test(svc + bell), 'Api.* trả thẳng payload.data');
});
