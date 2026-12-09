'use strict';

/**
 * B3a — Contract trang provider-vet-links.html (cơ sở: duyệt / từ chối / gỡ liên kết bác sĩ).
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
const uid = (n) => `cccccccc-cccc-4ccc-8ccc-${String(n).padStart(12, '0')}`;
const XSS = '<img src=x onerror=alert(1)>';
const XSS_ESCAPED = '&lt;img src=x onerror=alert(1)&gt;';
const TS = '2026-05-01T12:00:00.000Z';

// ---------- (a) tĩnh ----------
test('B3a (a) tĩnh: provider-vet-links.html — script đúng thứ tự, không res.data/style=/console./inline handler, nav tĩnh', () => {
  const html = fs.readFileSync(path.join(FRONTEND, 'pages', 'provider-vet-links.html'), 'utf8');
  const srcs = [...html.matchAll(/<script\s+src="([^"]+)"/g)].map((m) => m[1]);
  for (const s of srcs) assert.ok(fs.existsSync(path.resolve(FRONTEND, 'pages', s)), `thiếu ${s}`);
  const idx = (n) => srcs.findIndex((s) => s.endsWith(n));
  const page = idx('provider-vet-links.js');
  assert.ok(page > 0);
  for (const n of ['format.js', 'toast.js', 'panel.js', 'pager.js', 'dialog.js', 'api.config.js', 'auth.service.js', 'vet-link.service.js']) {
    assert.ok(idx(n) >= 0, `thiếu ${n}`);
    assert.ok(idx(n) < page, `${n} phải đứng trước provider-vet-links.js`);
  }
  assert.ok(idx('api.config.js') < idx('vet-link.service.js'));
  assert.ok(html.includes('data-page-auth="provider"'));
  assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(html), 'inline handler');
  assert.ok(!/style=/.test(html), 'style=');
  for (const f of ['js/pages/provider-vet-links.js']) {
    const src = fs.readFileSync(path.join(FRONTEND, f), 'utf8');
    assert.ok(!/res\.data|\.data\?\./.test(src), `${f}: res.data`);
    assert.ok(!/console\./.test(src), `${f}: console.`);
    assert.ok(!/style=/.test(src), `${f}: style=`);
    assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(src), `${f}: inline handler`);
  }
  for (const f of ['provider-bookings', 'provider-dashboard', 'provider-profile', 'provider-reviews', 'provider-schedule', 'provider-services']) {
    assert.ok(fs.readFileSync(path.join(FRONTEND, 'pages', `${f}.html`), 'utf8').includes('href="provider-vet-links.html"'), `${f}.html thiếu nav Liên kết bác sĩ`);
  }
});

test('B3a provider-vet-links page contract (e,f,g)', async (t) => {
  const app = await startTestApp({ now: NOW.toISOString() });
  t.after(() => app.close());
  const { state } = app.testHelpers;
  const today = todayInTz(NOW, app.config.timezone);

  let pseq = 0;
  let useq = 0;
  const mkFac = (name) => {
    pseq += 1;
    const id = `p-pl-${pseq}`;
    state.providers.push({ id, name, area: 'Quận 1', type: 'clinic', isActive: true, isSample: false });
    useq += 1;
    const user = { id: uid(useq), role: 'provider', status: 'active', fullName: `Chủ ${name}`, email: `owner${useq}@b3a.test`, phone: `09500000${String(useq).padStart(2, '0')}`, providerId: id };
    state.users.push(user);
    return { id, user };
  };
  const mkVet = (fullName, providerId = null) => {
    useq += 1;
    const user = {
      id: uid(useq), role: 'vet', status: 'active', fullName,
      email: `secret-${useq}@leak.test`, phone: `0933${String(useq).padStart(6, '0')}`, providerId
    };
    state.users.push(user);
    return user;
  };
  const link = (vet, fac, status) => state.vetFacilities.push({
    vetId: vet.id, providerId: fac.id, status, requestedAt: TS, decidedAt: status === 'pending' ? null : TS
  });
  const tok = (u) => makeToken(u, app.config);
  const sess = (u) => ({ token: tok(u), user: { id: u.id, role: u.role, fullName: u.fullName, email: u.email } });
  // V0: tab mặc định là "Đang làm việc"; các test B3a kiểm luồng tab "Chờ duyệt" mở thẳng bằng ?status=pending.
  const open = (u, extra = {}) => openPage(app, { html: 'provider-vet-links.html', session: sess(u), now: NOW, search: '?status=pending', ...extra });

  const ROOT = 'providerVetLinksRoot';
  const LIST = 'vlinkList';
  const count = (html, needle) => html.split(needle).length - 1;
  const rowOf = (html, vetId) => {
    const start = html.indexOf(`<li class="vfac-card" data-vet-id="${vetId}">`);
    assert.ok(start >= 0, `không có dòng ${vetId}`);
    return html.slice(start, html.indexOf('</li>', start));
  };
  const everything = (page) => ['vlinkTabs', LIST, 'vlinkPager', 'vlinkNotice'].map((id) => page.el(id).innerHTML).join('\n');
  const listCalls = (page) => page.getCalls('GET', '/provider/vet-links');

  // ---------- (e) tab mặc định, phân trang, lùi trang ----------
  await t.test('(e) mặc định tab "Chờ duyệt" gửi status=pending; phân trang theo meta; lùi trang khi trang rỗng', async () => {
    const fac = mkFac('Cơ sở Phân Trang');
    const vets = [];
    for (let i = 1; i <= 22; i += 1) {
      const v = mkVet(`BS Chờ ${String(i).padStart(2, '0')}`);
      link(v, fac, 'pending');
      vets.push(v);
    }
    const page = await open(fac.user);
    const first = listCalls(page);
    assert.equal(first.length, 1);
    assert.ok(first[0].url.includes('status=pending'), first[0].url);
    assert.ok(first[0].url.includes('limit=20'));
    let html = page.el(LIST).innerHTML;
    assert.equal(count(html, '<li class="vfac-card"'), 20);
    assert.ok(html.includes('BS Chờ 01') && !html.includes('BS Chờ 21'));
    const tabs = page.el('vlinkTabs').innerHTML;
    assert.ok(tabs.includes('Chờ duyệt (22)'), tabs);
    assert.ok(/aria-selected="true" data-action="set-status" data-status="pending"/.test(tabs), 'tab Chờ duyệt đang chọn');
    assert.ok(page.el('vlinkPager').innerHTML.includes('Trang 1 / 2'));

    page.click('vlinkPager', 'page-next', { page: '2' });
    await page.settle();
    assert.ok(listCalls(page).pop().url.includes('page=2'));
    html = page.el(LIST).innerHTML;
    assert.equal(count(html, '<li class="vfac-card"'), 2);
    assert.ok(html.includes('BS Chờ 21') && html.includes('BS Chờ 22'));
    assert.ok(page.el('vlinkPager').innerHTML.includes('Trang 2 / 2'));

    // duyệt dòng 21 → trang 2 còn 1 dòng
    page.click(ROOT, 'approve-link', { vetId: vets[20].id });
    await page.settle();
    assert.equal(page.getCalls('POST', `/provider/vet-links/${vets[20].id}/approve`).length, 1);
    assert.ok(listCalls(page).pop().url.includes('page=2'), 'giữ nguyên trang hiện tại sau thao tác');
    assert.equal(count(page.el(LIST).innerHTML, '<li class="vfac-card"'), 1);

    // duyệt dòng 22 → trang 2 rỗng → lùi về trang 1
    page.click(ROOT, 'approve-link', { vetId: vets[21].id });
    await page.settle();
    const urls = listCalls(page).map((c) => c.url);
    const tail = urls.slice(-2);
    assert.ok(tail[0].includes('page=2') && tail[1].includes('page=1'), tail.join('\n'));
    html = page.el(LIST).innerHTML;
    assert.equal(count(html, '<li class="vfac-card"'), 20);
    assert.equal(page.el('vlinkPager').innerHTML, '', 'còn 1 trang thì không hiện phân trang');
    assert.ok(page.el('vlinkTabs').innerHTML.includes('Chờ duyệt (20)'));
  });

  // ---------- (e) duyệt ----------
  await t.test('(e) duyệt → ĐÚNG MỘT POST …/approve (yêu cầu dựng bằng luồng B1); dòng chuyển sang "Đang làm việc"', async () => {
    const fac = mkFac('Cơ sở Duyệt');
    const vet = mkVet('BS Xin Liên Kết');
    app.testHelpers.completeVetProfile(vet.id); // cổng hồ sơ DOC-BE
    const req = await app.call('POST', '/vet/facilities/requests', { token: tok(vet), body: { providerId: fac.id } });
    assert.equal(req.status, 201);
    const page = await open(fac.user);
    let html = page.el(LIST).innerHTML;
    const row = rowOf(html, vet.id);
    assert.ok(row.includes('BS Xin Liên Kết') && row.includes('Chờ duyệt'));
    assert.ok(row.includes('data-action="approve-link"') && row.includes('Duyệt') && row.includes('Từ chối'));

    page.click(ROOT, 'approve-link', { vetId: vet.id });
    page.click(ROOT, 'approve-link', { vetId: vet.id }); // bấm đúp
    await page.settle();
    assert.equal(page.getCalls('POST', `/provider/vet-links/${vet.id}/approve`).length, 1);
    assert.ok(page.toastTitles().includes('Đã duyệt'));
    assert.ok(page.el(LIST).innerHTML.includes('Không có yêu cầu nào đang chờ duyệt.'));

    page.click(ROOT, 'set-status', { status: 'active' });
    await page.settle();
    assert.ok(listCalls(page).pop().url.includes('status=active'));
    html = page.el(LIST).innerHTML;
    const active = rowOf(html, vet.id);
    assert.ok(active.includes('Đang làm việc') && active.includes('Gỡ liên kết'));
    assert.ok(page.el('vlinkTabs').innerHTML.includes('Chờ duyệt'), 'tab vẫn còn');
  });

  // ---------- (e) từ chối ----------
  await t.test('(e) từ chối qua Dialog.confirm thật: hủy → 0 lệnh; đồng ý → ĐÚNG MỘT POST …/reject', async () => {
    const fac = mkFac('Cơ sở Từ chối');
    const vet = mkVet('BS Bị Từ Chối');
    link(vet, fac, 'pending');
    const page = await open(fac.user);
    page.click(ROOT, 'reject-link', { vetId: vet.id });
    await page.settle();
    assert.equal(page.dialogs.length, 1);
    const dlg = page.dialogs[0];
    assert.equal(dlg.querySelector('#confirmTitle').textContent, 'Từ chối yêu cầu liên kết');
    assert.ok(dlg.querySelector('#confirmText').textContent.includes('BS Bị Từ Chối'));
    assert.equal(dlg.querySelector('[data-act="ok"]').textContent, 'Từ chối');
    assert.equal(dlg.querySelector('[data-act="cancel"]').textContent, 'Giữ lại');
    dlg.fire('click', { target: dlg.querySelector('[data-act="cancel"]') });
    await page.settle(450);
    assert.equal(page.getCalls('POST', '/reject').length, 0);

    page.click(ROOT, 'reject-link', { vetId: vet.id });
    await page.settle();
    const dlg2 = page.dialogs[1];
    dlg2.fire('click', { target: dlg2.querySelector('[data-act="ok"]') });
    await page.settle(450);
    assert.equal(page.getCalls('POST', `/provider/vet-links/${vet.id}/reject`).length, 1);
    assert.ok(page.toastTitles().includes('Đã từ chối'));

    page.click(ROOT, 'set-status', { status: 'rejected' });
    await page.settle();
    assert.ok(listCalls(page).pop().url.includes('status=rejected'));
    const row = rowOf(page.el(LIST).innerHTML, vet.id);
    assert.ok(row.includes('Đã từ chối'));
    assert.ok(!row.includes('<button'), 'dòng đã từ chối không có nút');
  });

  // ---------- (e) gỡ ----------
  await t.test('(e) gỡ liên kết: Dialog.confirm; cơ sở chính của bác sĩ không có nút gỡ; 409 has_active_bookings hiện thông điệp + tải lại', async () => {
    const fac = mkFac('Cơ sở Gỡ');
    const primary = mkVet('BS Của Cơ Sở', fac.id);
    const free = mkVet('BS Có Thể Gỡ');
    const busy = mkVet('BS Còn Lịch Hẹn');
    link(primary, fac, 'active');
    link(free, fac, 'active');
    link(busy, fac, 'active');
    state.bookings.push({ id: 'bk-pl-1', providerId: fac.id, vetId: busy.id, status: 'confirmed', date: addDays(today, 2), time: '09:30' });

    const page = await open(fac.user);
    page.click(ROOT, 'set-status', { status: 'active' });
    await page.settle();
    let html = page.el(LIST).innerHTML;
    assert.equal(count(html, '<li class="vfac-card"'), 3);
    const prow = rowOf(html, primary.id);
    assert.ok(prow.includes('Cơ sở chính của bác sĩ'));
    assert.ok(prow.includes('Bác sĩ của cơ sở (cơ sở chính của bác sĩ) — không gỡ liên kết ở đây.'));
    assert.ok(!prow.includes('provider-vets.html'), 'H1: trang Quản lý bác sĩ đã bỏ, không còn liên kết chết');
    assert.ok(!prow.includes('data-action="remove-link"'), 'cơ sở chính của bác sĩ không có nút gỡ (V0: có thêm nút "Xem giờ làm")');
    assert.equal(count(html, 'data-action="remove-link"'), 2);

    // gỡ bác sĩ tự do: hủy → 0 lệnh; đồng ý → 1 lệnh
    page.click(ROOT, 'remove-link', { vetId: free.id });
    await page.settle();
    const dlg = page.dialogs[0];
    assert.equal(dlg.querySelector('#confirmTitle').textContent, 'Gỡ liên kết bác sĩ');
    assert.equal(dlg.querySelector('[data-act="ok"]').textContent, 'Gỡ liên kết');
    dlg.fire('click', { target: dlg.querySelector('[data-act="cancel"]') });
    await page.settle(450);
    assert.equal(page.getCalls('POST', '/remove').length, 0);
    page.click(ROOT, 'remove-link', { vetId: free.id });
    await page.settle();
    const dlg2 = page.dialogs[1];
    dlg2.fire('click', { target: dlg2.querySelector('[data-act="ok"]') });
    await page.settle(450);
    assert.equal(page.getCalls('POST', `/provider/vet-links/${free.id}/remove`).length, 1);
    assert.ok(page.toastTitles().includes('Đã gỡ'));
    html = page.el(LIST).innerHTML;
    assert.equal(count(html, '<li class="vfac-card"'), 2);
    assert.ok(!html.includes('BS Có Thể Gỡ'));

    // gỡ bác sĩ còn lịch hẹn: 409 has_active_bookings
    const before = listCalls(page).length;
    page.click(ROOT, 'remove-link', { vetId: busy.id });
    await page.settle();
    const dlg3 = page.dialogs[2];
    dlg3.fire('click', { target: dlg3.querySelector('[data-act="ok"]') });
    await page.settle(450);
    const replay = await app.call('POST', `/provider/vet-links/${busy.id}/remove`, { token: tok(fac.user), body: {} });
    assert.equal(replay.status, 409);
    assert.equal(replay.body.code, 'has_active_bookings');
    const notice = page.el('vlinkNotice').innerHTML;
    assert.ok(notice.includes(replay.message), notice);
    assert.equal(page.getCalls('POST', `/provider/vet-links/${busy.id}/remove`).length, 1);
    assert.equal(listCalls(page).length, before + 1, 'danh sách tải lại');
    assert.ok(page.el(LIST).innerHTML.includes('BS Còn Lịch Hẹn'), 'vẫn còn liên kết');

    page.click(ROOT, 'set-status', { status: 'removed' });
    await page.settle();
    assert.ok(rowOf(page.el(LIST).innerHTML, free.id).includes('Đã gỡ'));
  });

  await t.test('(e) 409 invalid_transition (trạng thái đã đổi): hiện thông điệp server và tải lại', async () => {
    const fac = mkFac('Cơ sở Đã Đổi');
    const vet = mkVet('BS Đã Được Duyệt Nơi Khác');
    link(vet, fac, 'pending');
    const page = await open(fac.user);
    const done = await app.call('POST', `/provider/vet-links/${vet.id}/approve`, { token: tok(fac.user), body: {} });
    assert.equal(done.status, 200);
    page.click(ROOT, 'approve-link', { vetId: vet.id });
    await page.settle();
    const replay = await app.call('POST', `/provider/vet-links/${vet.id}/approve`, { token: tok(fac.user), body: {} });
    assert.equal(replay.status, 409);
    assert.equal(replay.body.code, 'invalid_transition');
    assert.ok(page.el('vlinkNotice').innerHTML.includes(replay.message));
    assert.equal(listCalls(page).length, 2);
    assert.ok(page.el(LIST).innerHTML.includes('Không có yêu cầu nào đang chờ duyệt.'));
  });

  // ---------- (e) cô lập + không lộ SĐT/email ----------
  await t.test('(e) cô lập: cơ sở thứ hai không thấy yêu cầu của cơ sở khác; không có SĐT/email nào trong HTML', async () => {
    const facA = mkFac('Cơ sở Sáu');
    const facB = mkFac('Cơ sở Bảy');
    const vetA = mkVet('BS Thuộc Sáu');
    const vetB = mkVet('BS Thuộc Bảy');
    link(vetA, facA, 'pending');
    link(vetB, facB, 'pending');
    const pageB = await open(facB.user);
    const html = everything(pageB);
    assert.ok(html.includes('BS Thuộc Bảy'));
    assert.ok(!html.includes('BS Thuộc Sáu'), 'không thấy yêu cầu của cơ sở khác');
    const cross = await app.call('POST', `/provider/vet-links/${vetA.id}/approve`, { token: tok(facB.user), body: {} });
    assert.equal(cross.status, 404, 'tài nguyên của cơ sở khác luôn là 404');

    for (const status of ['active', 'rejected', 'removed', 'pending']) {
      pageB.click(ROOT, 'set-status', { status });
      await pageB.settle();
      const all = everything(pageB);
      assert.ok(!all.includes('leak.test'), `email lộ ở tab ${status}`);
      assert.ok(!all.includes(vetB.phone) && !all.includes('0933'), `SĐT lộ ở tab ${status}`);
      assert.ok(!all.includes(vetB.email));
    }
  });

  // ---------- (f) trạng thái ----------
  await t.test('(f) lỗi mạng → "Thử lại" hoạt động, không xóa phiên', async () => {
    const fac = mkFac('Cơ sở Mạng');
    const vet = mkVet('BS Mạng');
    link(vet, fac, 'pending');
    let failed = false;
    const page = await open(fac.user, {
      fetchOverride: () => { if (!failed) { failed = true; throw new TypeError('network down'); } return null; }
    });
    const list = page.el(LIST);
    assert.ok(list.innerHTML.includes('data-panel-retry'));
    assert.ok(page.store.get('petcare_session'), 'phiên phải còn');
    list.querySelector('[data-panel-retry]').fire('click');
    await page.settle();
    assert.ok(list.innerHTML.includes('BS Mạng'));
  });

  await t.test('(f) trống ở từng tab; vai trò sai → 0 lệnh gọi API', async () => {
    const fac = mkFac('Cơ sở Trống');
    const page = await open(fac.user);
    assert.ok(page.el(LIST).innerHTML.includes('Không có yêu cầu nào đang chờ duyệt.'));
    const expected = {
      active: 'Chưa có bác sĩ nào liên kết đang làm việc.',
      rejected: 'Chưa có yêu cầu nào bị từ chối.',
      removed: 'Chưa có liên kết nào bị gỡ.'
    };
    for (const [status, text] of Object.entries(expected)) {
      page.click(ROOT, 'set-status', { status });
      await page.settle();
      assert.ok(page.el(LIST).innerHTML.includes(text), status);
    }

    const cust = await app.registerCustomer();
    const p1 = await openPage(app, { html: 'provider-vet-links.html', session: { token: cust.token, user: cust.user }, now: NOW });
    assert.equal(p1.calls.length, 0);
    const vet = mkVet('BS Sai Vai Trò');
    const p2 = await open(vet);
    assert.equal(p2.calls.length, 0);
    const admin = { id: uid(990), role: 'admin', status: 'active', fullName: 'Quản trị', email: 'adm@b3a.test', phone: '0950009999', providerId: null };
    state.users.push(admin);
    const p3 = await open(admin);
    assert.equal(p3.calls.length, 0);
    const p4 = await openPage(app, { html: 'provider-vet-links.html', session: null, now: NOW });
    assert.equal(p4.calls.length, 0);
  });

  // ---------- (g) XSS ----------
  await t.test('(g) vetName chứa <img onerror> hiển thị thành chữ', async () => {
    const fac = mkFac('Cơ sở XSS');
    const vet = mkVet(XSS);
    link(vet, fac, 'pending');
    const page = await open(fac.user);
    const html = page.el(LIST).innerHTML;
    assert.ok(html.includes(XSS_ESCAPED), html.slice(0, 400));
    assert.ok(!html.includes('<img'), 'không được có thẻ img thật');
  });
});
