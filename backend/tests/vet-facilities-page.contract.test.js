'use strict';

/**
 * B3a — Contract trang vet-facilities.html (bác sĩ: xem liên kết, gửi yêu cầu, rời cơ sở).
 * Nạp script THẬT theo <script src> của HTML thật; fetch trỏ về app thật + DB giả (QUY TẮC 11, 13e).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startTestApp } = require('./helpers/harness');
const { makeToken } = require('./helpers/test-harness');
const { openPage, FRONTEND } = require('./helpers/page-dom');
const { todayInTz, addDays } = require('../src/utils/time');

const NOW = new Date('2026-06-10T03:00:00.000Z');
const uid = (n) => `bbbbbbbb-bbbb-4bbb-8bbb-${String(n).padStart(12, '0')}`;
const XSS = '<img src=x onerror=alert(1)>';
const XSS_ESCAPED = '&lt;img src=x onerror=alert(1)&gt;';
const TS = '2026-05-01T12:00:00.000Z';

// ---------- (a) tĩnh ----------
test('B3a (a) tĩnh: vet-facilities.html — script đúng thứ tự, không res.data/style=/console./inline handler', () => {
  const html = fs.readFileSync(path.join(FRONTEND, 'pages', 'vet-facilities.html'), 'utf8');
  const srcs = [...html.matchAll(/<script\s+src="([^"]+)"/g)].map((m) => m[1]);
  for (const s of srcs) assert.ok(fs.existsSync(path.resolve(FRONTEND, 'pages', s)), `thiếu ${s}`);
  const idx = (n) => srcs.findIndex((s) => s.endsWith(n));
  const page = idx('vet-facilities.js');
  assert.ok(page > 0);
  for (const n of ['format.js', 'toast.js', 'dialog.js', 'panel.js', 'api.config.js', 'auth.service.js', 'catalog.service.js', 'vet-link.service.js']) {
    assert.ok(idx(n) >= 0, `thiếu ${n}`);
    assert.ok(idx(n) < page, `${n} phải đứng trước vet-facilities.js`);
  }
  assert.ok(idx('api.config.js') < idx('catalog.service.js'));
  assert.ok(idx('api.config.js') < idx('vet-link.service.js'));
  assert.ok(html.includes('data-page-auth="vet"'));
  assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(html), 'inline handler');
  assert.ok(!/style=/.test(html), 'style=');
  for (const f of ['js/pages/vet-facilities.js', 'js/services/vet-link.service.js']) {
    const src = fs.readFileSync(path.join(FRONTEND, f), 'utf8');
    assert.ok(!/res\.data|\.data\?\./.test(src), `${f}: res.data`);
    assert.ok(!/console\./.test(src), `${f}: console.`);
    assert.ok(!/style=/.test(src), `${f}: style=`);
    assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(src), `${f}: inline handler`);
  }
  for (const f of ['vet-dashboard.html', 'vet-bookings.html', 'vet-booking.html', 'vet-schedule.html']) {
    assert.ok(fs.readFileSync(path.join(FRONTEND, 'pages', f), 'utf8').includes('href="vet-facilities.html"'), `${f} thiếu nav Cơ sở liên kết`);
  }
});

test('B3a vet-facilities page contract (b,c,d,f,g)', async (t) => {
  const app = await startTestApp({ now: NOW.toISOString() });
  t.after(() => app.close());
  const { state } = app.testHelpers;
  const today = todayInTz(NOW, app.config.timezone);

  const mkProvider = (id, name, area = 'Quận 1', extra = {}) => ({ id, name, area, type: 'clinic', isActive: true, isSample: false, ...extra });
  state.providers.push(
    mkProvider('p-vf-1', 'Phòng khám Một', 'Quận 1'),
    mkProvider('p-vf-2', 'Phòng khám Hai', 'Quận 2'),
    mkProvider('p-vf-3', 'Phòng khám Ba', 'Quận 3'),
    mkProvider('p-vf-4', XSS, 'Quận 4'),
    mkProvider('p-vf-5', 'Phòng khám Năm', 'Quận 5'),
    mkProvider('p-vf-s', 'Cơ sở Minh Họa', 'Quận 9', { isSample: true })
  );
  for (let i = 1; i <= 25; i += 1) {
    const n = String(i).padStart(2, '0');
    state.providers.push(mkProvider(`p-vf-f${n}`, `Chi nhánh ${n}`, 'Quận 7'));
  }

  let seq = 0;
  const mkVet = (name, providerId = 'p-vf-1') => {
    seq += 1;
    const u = { id: uid(seq), role: 'vet', status: 'active', fullName: name, email: `vf${seq}@b3a.test`, phone: `09400000${String(seq).padStart(2, '0')}`, providerId };
    state.users.push(u);
    app.testHelpers.completeVetProfile(u.id); // cổng hồ sơ DOC-BE: bác sĩ đủ hồ sơ mới được xin liên kết
    return u;
  };
  const tok = (u) => makeToken(u, app.config);
  const sess = (u) => ({ token: tok(u), user: { id: u.id, role: u.role, fullName: u.fullName, email: u.email } });
  const link = (u, providerId, status, extra = {}) => state.vetFacilities.push({
    vetId: u.id, providerId, status, requestedAt: TS, decidedAt: status === 'pending' ? null : TS, ...extra
  });
  const withPrimary = (u) => link(u, 'p-vf-1', 'active');

  const open = (u, extra = {}) => openPage(app, { html: 'vet-facilities.html', session: sess(u), now: NOW, ...extra });
  const LIST = 'myFacilitiesList';
  const RES = 'facilityResults';
  const ROOT = 'vetFacilitiesRoot';
  const card = (html, id) => {
    const start = html.indexOf(`<li class="vfac-card" data-provider-id="${id}">`);
    assert.ok(start >= 0, `không có thẻ ${id}`);
    return html.slice(start, html.indexOf('</li>', start));
  };
  const count = (html, needle) => html.split(needle).length - 1;

  // ---------- (b) danh sách ----------
  await t.test('(b) thẻ đúng nhóm + huy hiệu chữ; cơ sở chính không có nút Rời; pending không nút; rejected/removed có Gửi lại', async () => {
    const vet = mkVet('BS Danh sách');
    withPrimary(vet);
    link(vet, 'p-vf-2', 'pending');
    link(vet, 'p-vf-3', 'rejected');
    link(vet, 'p-vf-5', 'removed');
    const page = await open(vet);
    const html = page.el(LIST).innerHTML;

    const a = html.indexOf('Đang làm việc (1)');
    const b = html.indexOf('Chờ cơ sở duyệt (1)');
    const c = html.indexOf('Đã kết thúc hoặc bị từ chối (2)');
    assert.ok(a >= 0 && b > a && c > b, 'thứ tự nhóm: đang hoạt động → chờ duyệt → còn lại');

    const primary = card(html, 'p-vf-1');
    assert.ok(primary.includes('Phòng khám Một') && primary.includes('Đang làm việc') && primary.includes('Cơ sở chính'));
    assert.ok(primary.includes('Cơ sở chính do cơ sở của bạn quản lý'));
    assert.ok(!primary.includes('<button'), 'cơ sở chính không có nút');
    assert.equal(count(html, 'data-action="leave-facility"'), 0);
    assert.ok(primary.includes('Gửi yêu cầu: 01/05/2026'));

    const pending = card(html, 'p-vf-2');
    assert.ok(pending.includes('Chờ cơ sở duyệt') && pending.includes('Đang chờ cơ sở duyệt'));
    assert.ok(!pending.includes('<button'), 'pending không có nút');

    const rejected = card(html, 'p-vf-3');
    assert.ok(rejected.includes('Bị từ chối') && rejected.includes('data-action="resend-request"') && rejected.includes('Gửi lại yêu cầu'));
    const removed = card(html, 'p-vf-5');
    assert.ok(removed.includes('Đã rời/Đã gỡ') && removed.includes('data-action="resend-request"'));

    assert.equal(page.getCalls('GET', '/vet/facilities').length, 1);
    assert.equal(page.getCalls('GET', '/providers').length, 1);
  });

  await t.test('(b) cơ sở active không phải chính có nút "Rời cơ sở"', async () => {
    const vet = mkVet('BS Hai cơ sở');
    withPrimary(vet);
    link(vet, 'p-vf-2', 'active');
    const page = await open(vet);
    const html = page.el(LIST).innerHTML;
    assert.equal(count(html, 'data-action="leave-facility"'), 1);
    assert.ok(card(html, 'p-vf-2').includes('Rời cơ sở'));
    assert.ok(!card(html, 'p-vf-1').includes('<button'));
  });

  // ---------- (c) gửi yêu cầu ----------
  await t.test('(c) tìm cơ sở (bỏ dấu, lọc trên client, không thêm lệnh gọi), giới hạn 20, ẩn cơ sở đã liên kết và cơ sở mẫu', async () => {
    const vet = mkVet('BS Tìm kiếm');
    withPrimary(vet);
    link(vet, 'p-vf-3', 'pending');
    const page = await open(vet);
    let html = page.el(RES).innerHTML;
    // 5 thường + 25 chi nhánh = 30; trừ p-vf-1 (active) và p-vf-3 (pending) = 28
    assert.ok(html.includes('Hiển thị 20/28 cơ sở. Nhập tên hoặc khu vực để thu hẹp.'), html.slice(0, 300));
    assert.equal(count(html, 'data-action="request-link"'), 20);
    assert.ok(!html.includes('Phòng khám Một'), 'cơ sở active bị ẩn');
    assert.ok(!html.includes('Phòng khám Ba'), 'cơ sở pending bị ẩn');
    assert.ok(!html.includes('Cơ sở Minh Họa'), 'cơ sở mẫu không gửi yêu cầu được');

    page.fire('facilitySearch', 'input', { value: 'quan 2' });
    html = page.el(RES).innerHTML;
    assert.ok(html.includes('Phòng khám Hai'));
    assert.ok(!html.includes('Phòng khám Năm'));
    assert.equal(count(html, 'data-action="request-link"'), 1);

    page.fire('facilitySearch', 'input', { value: 'minh hoa' });
    assert.ok(page.el(RES).innerHTML.includes('Không tìm thấy cơ sở phù hợp'));
    assert.equal(page.getCalls('GET', '/providers').length, 1, 'lọc hoàn toàn trên client');
  });

  await t.test('(c) bấm gửi → ĐÚNG MỘT POST body {providerId}; chống bấm đúp; thẻ mới ở "Chờ cơ sở duyệt"; cơ sở biến khỏi kết quả', async () => {
    const vet = mkVet('BS Gửi yêu cầu');
    withPrimary(vet);
    const page = await open(vet);
    page.fire('facilitySearch', 'input', { value: 'phong kham hai' });
    page.click(ROOT, 'request-link', { providerId: 'p-vf-2' });
    page.click(ROOT, 'request-link', { providerId: 'p-vf-2' }); // bấm đúp
    await page.settle();
    const posts = page.getCalls('POST', '/vet/facilities/requests');
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0].body, { providerId: 'p-vf-2', workMode: 'shift' });
    assert.ok(page.toastTitles().includes('Đã gửi yêu cầu'));
    assert.equal(page.el('vfacNotice').innerHTML, '');
    const html = page.el(LIST).innerHTML;
    assert.ok(html.indexOf('Chờ cơ sở duyệt (1)') >= 0);
    assert.ok(card(html, 'p-vf-2').includes('Đang chờ cơ sở duyệt'));
    assert.ok(page.el(RES).innerHTML.includes('Không tìm thấy cơ sở phù hợp'), 'cơ sở vừa gửi không còn trong kết quả');
    assert.equal(page.getCalls('GET', '/vet/facilities').length, 2, 'danh sách tải lại sau khi gửi');
  });

  await t.test('(c) gửi lặp: 409 link_pending hiện thông điệp server rồi tải lại danh sách', async () => {
    const vet = mkVet('BS Gửi lặp');
    withPrimary(vet);
    const page = await open(vet);
    const first = await app.call('POST', '/vet/facilities/requests', { token: tok(vet), body: { providerId: 'p-vf-3' } });
    assert.equal(first.status, 201);
    page.click(ROOT, 'request-link', { providerId: 'p-vf-3' });
    await page.settle();
    const replay = await app.call('POST', '/vet/facilities/requests', { token: tok(vet), body: { providerId: 'p-vf-3' } });
    assert.equal(replay.status, 409);
    assert.equal(replay.body.code, 'link_pending');
    const notice = page.el('vfacNotice').innerHTML;
    assert.ok(notice.includes(replay.message), notice);
    assert.ok(notice.includes('role="alert"'));
    assert.equal(page.getCalls('GET', '/vet/facilities').length, 2);
    assert.ok(card(page.el(LIST).innerHTML, 'p-vf-3').includes('Chờ cơ sở duyệt'));
  });

  await t.test('(c) 409 too_many_requests hiện thông điệp server', async () => {
    const vet = mkVet('BS Quá nhiều');
    withPrimary(vet);
    for (let i = 1; i <= 10; i += 1) {
      const r = await app.call('POST', '/vet/facilities/requests', { token: tok(vet), body: { providerId: `p-vf-f${String(i).padStart(2, '0')}` } });
      assert.equal(r.status, 201);
    }
    const page = await open(vet);
    page.click(ROOT, 'request-link', { providerId: 'p-vf-f11' });
    await page.settle();
    const replay = await app.call('POST', '/vet/facilities/requests', { token: tok(vet), body: { providerId: 'p-vf-f11' } });
    assert.equal(replay.status, 409);
    assert.equal(replay.body.code, 'too_many_requests');
    assert.ok(page.el('vfacNotice').innerHTML.includes(replay.message));
    assert.equal(page.getCalls('POST', '/vet/facilities/requests').length, 1);
  });

  await t.test('(c) 404 (cơ sở không còn hợp lệ): hiện thông điệp server và tải lại danh sách cơ sở', async () => {
    const vet = mkVet('BS Cơ sở biến mất');
    withPrimary(vet);
    const page = await open(vet);
    page.fire('facilitySearch', 'input', { value: 'phong kham nam' });
    assert.ok(page.el(RES).innerHTML.includes('Phòng khám Năm'));
    const prov = state.providers.find((p) => p.id === 'p-vf-5');
    prov.active = false;
    try {
      page.click(ROOT, 'request-link', { providerId: 'p-vf-5' });
      await page.settle();
    } finally {
      prov.active = true;
    }
    const replay = await app.call('POST', '/vet/facilities/requests', { token: tok(vet), body: { providerId: 'p-vf-5' } });
    assert.equal(replay.status, 201, 'sau khi cơ sở hoạt động lại thì gửi được (đối chứng)');
    assert.ok(page.el('vfacNotice').innerHTML.includes('Không tìm thấy cơ sở hợp lệ.'));
    assert.equal(page.getCalls('GET', '/providers').length, 2, 'danh sách cơ sở tải lại');
    assert.equal(page.getCalls('GET', '/vet/facilities').length, 2);
  });

  await t.test('(c) bị từ chối/đã gỡ → "Gửi lại yêu cầu" gửi đúng một POST và thẻ chuyển sang chờ duyệt', async () => {
    const vet = mkVet('BS Gửi lại');
    withPrimary(vet);
    link(vet, 'p-vf-3', 'rejected');
    const page = await open(vet);
    page.click(ROOT, 'resend-request', { providerId: 'p-vf-3' });
    await page.settle();
    const posts = page.getCalls('POST', '/vet/facilities/requests');
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0].body, { providerId: 'p-vf-3', workMode: 'shift' });
    const html = page.el(LIST).innerHTML;
    assert.ok(card(html, 'p-vf-3').includes('Chờ cơ sở duyệt'));
    assert.equal(count(html, 'data-action="resend-request"'), 0);
  });

  // ---------- (d) rời cơ sở ----------
  await t.test('(d) rời cơ sở: hủy hộp → 0 lệnh; đồng ý → ĐÚNG MỘT POST …/leave và thẻ chuyển trạng thái', async () => {
    const vet = mkVet('BS Rời');
    withPrimary(vet);
    link(vet, 'p-vf-2', 'active');
    const page = await open(vet);
    page.click(ROOT, 'leave-facility', { providerId: 'p-vf-2' });
    await page.settle();
    assert.equal(page.dialogs.length, 1);
    const dlg = page.dialogs[0];
    assert.equal(dlg.querySelector('#confirmTitle').textContent, 'Rời cơ sở');
    assert.ok(dlg.querySelector('#confirmText').textContent.includes('Phòng khám Hai'));
    assert.ok(dlg.querySelector('#confirmText').textContent.includes('lịch hẹn sắp tới'));
    assert.equal(dlg.querySelector('[data-act="ok"]').textContent, 'Rời cơ sở');
    assert.equal(dlg.querySelector('[data-act="cancel"]').textContent, 'Giữ lại');
    dlg.fire('click', { target: dlg.querySelector('[data-act="cancel"]') });
    await page.settle(450);
    assert.equal(page.getCalls('POST', '/leave').length, 0);

    page.click(ROOT, 'leave-facility', { providerId: 'p-vf-2' });
    await page.settle();
    const dlg2 = page.dialogs[1];
    dlg2.fire('click', { target: dlg2.querySelector('[data-act="ok"]') });
    await page.settle(450);
    const posts = page.getCalls('POST', '/vet/facilities/p-vf-2/leave');
    assert.equal(posts.length, 1);
    assert.ok(page.toastTitles().includes('Đã rời cơ sở'));
    const html = page.el(LIST).innerHTML;
    assert.ok(card(html, 'p-vf-2').includes('Đã rời/Đã gỡ'));
    assert.ok(card(html, 'p-vf-2').includes('Gửi lại yêu cầu'));
    assert.equal(page.getCalls('GET', '/vet/facilities').length, 2);
  });

  await t.test('(d) 409 has_active_bookings (lịch tương lai gán bác sĩ): hiện thông điệp server và tải lại danh sách', async () => {
    const vet = mkVet('BS Còn lịch');
    withPrimary(vet);
    link(vet, 'p-vf-3', 'active');
    state.bookings.push({ id: 'bk-vf-1', providerId: 'p-vf-3', vetId: vet.id, status: 'confirmed', date: addDays(today, 2), time: '08:30' });
    const page = await open(vet);
    page.click(ROOT, 'leave-facility', { providerId: 'p-vf-3' });
    await page.settle();
    const dlg = page.dialogs[0];
    dlg.fire('click', { target: dlg.querySelector('[data-act="ok"]') });
    await page.settle(450);
    const replay = await app.call('POST', '/vet/facilities/p-vf-3/leave', { token: tok(vet) });
    assert.equal(replay.status, 409);
    assert.equal(replay.body.code, 'has_active_bookings');
    const notice = page.el('vfacNotice').innerHTML;
    assert.ok(notice.includes(replay.message), notice);
    assert.equal(page.getCalls('POST', '/vet/facilities/p-vf-3/leave').length, 1);
    assert.equal(page.getCalls('GET', '/vet/facilities').length, 2, 'danh sách tải lại');
    assert.ok(card(page.el(LIST).innerHTML, 'p-vf-3').includes('Đang làm việc'), 'vẫn đang làm việc');
  });

  // ---------- (f) trạng thái ----------
  await t.test('(f) lỗi mạng → "Thử lại" hoạt động, không xóa phiên', async () => {
    const vet = mkVet('BS Mạng');
    withPrimary(vet);
    let failed = false;
    const page = await open(vet, {
      fetchOverride: () => { if (!failed) { failed = true; throw new TypeError('network down'); } return null; }
    });
    const list = page.el(LIST);
    assert.ok(list.innerHTML.includes('data-panel-retry'));
    assert.ok(page.store.get('petcare_session'), 'phiên phải còn');
    list.querySelector('[data-panel-retry]').fire('click');
    await page.settle();
    assert.ok(list.innerHTML.includes('Phòng khám Một'));
    assert.ok(!list.innerHTML.includes('data-panel-retry'));
  });

  await t.test('(f) trống: chưa có liên kết nào; vai trò sai → 0 lệnh gọi API', async () => {
    const vet = mkVet('BS Trống', null);
    const page = await open(vet);
    assert.ok(page.el(LIST).innerHTML.includes('Bạn chưa liên kết với cơ sở nào'));

    const cust = await app.registerCustomer();
    const p1 = await openPage(app, { html: 'vet-facilities.html', session: { token: cust.token, user: cust.user }, now: NOW });
    assert.equal(p1.calls.length, 0);
    const prov = { id: uid(900), role: 'provider', status: 'active', fullName: 'Cơ sở', email: 'pf@b3a.test', phone: '0940000999', providerId: 'p-vf-1' };
    state.users.push(prov);
    const p2 = await openPage(app, { html: 'vet-facilities.html', session: sess(prov), now: NOW });
    assert.equal(p2.calls.length, 0);
    const p3 = await openPage(app, { html: 'vet-facilities.html', session: null, now: NOW });
    assert.equal(p3.calls.length, 0);
  });

  await t.test('(f) vet-schedule: trạng thái trống có liên kết tới vet-facilities.html', async () => {
    const vet = mkVet('BS Chưa liên kết', null);
    const page = await openPage(app, { html: 'vet-schedule.html', session: sess(vet), now: NOW });
    const html = page.el('vetScheduleRoot').innerHTML;
    assert.ok(html.includes('Bạn chưa liên kết với cơ sở nào đang hoạt động'));
    assert.ok(html.includes('href="vet-facilities.html"'));
  });

  // ---------- (g) XSS ----------
  await t.test('(g) providerName chứa <img onerror> hiển thị thành chữ ở thẻ và ở kết quả tìm', async () => {
    const vet = mkVet('BS XSS');
    withPrimary(vet);
    link(vet, 'p-vf-4', 'pending');
    const other = mkVet('BS XSS hai');
    withPrimary(other);
    const page = await open(vet);
    let html = page.el(LIST).innerHTML;
    assert.ok(html.includes(XSS_ESCAPED), html.slice(0, 400));
    assert.ok(!html.includes('<img'), 'không được có thẻ img thật');

    const page2 = await open(other);
    page2.fire('facilitySearch', 'input', { value: 'quan 4' });
    html = page2.el(RES).innerHTML;
    assert.ok(html.includes(XSS_ESCAPED), html.slice(0, 400));
    assert.ok(!html.includes('<img'));
  });
});
