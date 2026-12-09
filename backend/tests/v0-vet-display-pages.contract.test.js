'use strict';

/**
 * V0 — Contract giao diện (script THẬT theo <script src> của HTML thật; fetch → app thật + DB giả; QUY TẮC 11, 13e):
 *   - vet-dashboard.html: tiêu đề phụ/banner theo `facilities`, `pendingLinkCount`, cơ sở bị khóa, không in null/undefined;
 *   - provider-vet-links.html: tab mặc định, số chờ duyệt ở mọi tab, thẻ thống nhất, hộp thoại "Xem giờ làm";
 *   - admin-users.html: số CCHN + khu vực của bác sĩ.
 * Chạy trên DB giả; SQL Server thật do smoke-vet-links.js / smoke-independent-vet.js chứng minh (chủ dự án chạy).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startTestApp } = require('./helpers/harness');
const { makeToken } = require('./helpers/test-harness');
const { openPage, makeEl, FRONTEND } = require('./helpers/page-dom');
const { todayInTz, addDays } = require('../src/utils/time');

const NOW = new Date('2026-06-10T03:00:00.000Z');
const uid = (n) => `eeeeeeee-eeee-4eee-8eee-${String(n).padStart(12, '0')}`;
const TS = (d) => `2026-05-${String(d).padStart(2, '0')}T12:00:00.000Z`;
const XSS = '<img src=x onerror=alert(1)>';
const XSS_ESCAPED = '&lt;img src=x onerror=alert(1)&gt;';

async function setup() {
  const app = await startTestApp({ now: NOW.toISOString() });
  const { state } = app.testHelpers;
  const today = todayInTz(NOW, app.config.timezone);
  let n = 0;
  const prov = (id, name, extra = {}) => {
    state.providers.push({ id, name, area: 'Quận 1', type: 'clinic', isActive: true, isSample: false, ...extra });
  };
  const user = (role, extra = {}) => {
    n += 1;
    const u = { id: uid(n), role, status: 'active', fullName: `ND ${n}`, email: `v0p${n}@v0.test`, phone: `09710000${String(n).padStart(2, '0')}`, providerId: null, ...extra };
    state.users.push(u);
    return u;
  };
  const link = (vet, facId, status, day = 1) => state.vetFacilities.push({
    vetId: vet.id, providerId: facId, status, requestedAt: TS(1), decidedAt: status === 'pending' ? null : TS(day), scheduleCustom: false
  });
  const tok = (u) => makeToken(u, app.config);
  const sess = (u) => ({ token: tok(u), user: { id: u.id, role: u.role, fullName: u.fullName, email: u.email } });
  const open = (html, u, extra = {}) => openPage(app, { html, session: sess(u), now: NOW, ...extra });
  return { app, state, today, prov, user, link, tok, sess, open };
}

// ---------- tĩnh ----------
test('V0 tĩnh: mã nguồn thay đổi không res.data / console. / style= / inline handler', () => {
  for (const f of ['js/pages/provider-vet-links.js', 'js/pages/dashboard-vet.js', 'js/pages/admin-users.js', 'js/services/vet-link.service.js']) {
    const src = fs.readFileSync(path.join(FRONTEND, f), 'utf8');
    assert.ok(!/res\.data|\.data\?\./.test(src), `${f}: res.data`);
    assert.ok(!/console\./.test(src), `${f}: console.`);
    assert.ok(!/style=/.test(src), `${f}: style=`);
    assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(src), `${f}: inline handler`);
  }
});

// ---------- dashboard-vet ----------
test('V0 dashboard-vet: facilities 0 / 1 / 2 / >2, pending, khóa, không in null/undefined', async (t) => {
  const { app, prov, user, link, open } = await setup();
  t.after(() => app.close());
  ['f-a', 'f-b', 'f-c', 'f-d'].forEach((id) => prov(id, `Cơ sở ${id.slice(-1).toUpperCase()}`));
  const everything = (page) => `${page.el('vetDashSubtitle').innerHTML}\n${page.el('vetOverviewContainer').innerHTML}\n${page.el('vetLockBanner').innerHTML}`;

  await t.test('0 liên kết: "Chưa liên kết cơ sở nào" + banner nhắc, không còn câu "chưa có cơ sở chính"', async () => {
    const v = user('vet', { fullName: 'BS Chưa Liên Kết' });
    const page = await open('vet-dashboard.html', v);
    assert.equal(page.el('vetDashSubtitle').textContent, 'BS Chưa Liên Kết · Chưa liên kết cơ sở nào');
    const html = page.el('vetOverviewContainer').innerHTML;
    assert.ok(html.includes('Bạn chưa có cơ sở nào đang hoạt động.') && html.includes('href="vet-facilities.html"') && html.includes('Gửi yêu cầu liên kết'));
    assert.ok(!html.includes('chưa có cơ sở chính'));
    assert.ok(!/>null<|undefined|\bnull\b/.test(everything(page)));
  });

  await t.test('1 liên kết (bác sĩ độc lập, facility=null): hiện tên cơ sở, KHÔNG có banner "chưa liên kết"', async () => {
    const v = user('vet', { fullName: 'BS Độc Lập 1' });
    link(v, 'f-a', 'active');
    const page = await open('vet-dashboard.html', v);
    assert.equal(page.el('vetDashSubtitle').textContent, 'BS Độc Lập 1 · Làm việc tại Cơ sở A');
    const html = page.el('vetOverviewContainer').innerHTML;
    assert.ok(!html.includes('Bạn chưa có cơ sở nào đang hoạt động.'));
    assert.ok(!html.includes('Chưa gắn cơ sở') && !everything(page).includes('Chưa liên kết cơ sở nào'));
    assert.equal(page.el('vetLockBanner').hidden, true);
  });

  await t.test('2 liên kết: liệt kê đủ 2 tên, không rút gọn', async () => {
    const v = user('vet', { fullName: 'BS Hai Nơi' });
    link(v, 'f-a', 'active', 1);
    link(v, 'f-b', 'active', 2);
    const page = await open('vet-dashboard.html', v);
    assert.equal(page.el('vetDashSubtitle').textContent, 'BS Hai Nơi · Làm việc tại Cơ sở A, Cơ sở B');
    assert.ok(!page.el('vetDashSubtitle').textContent.includes('+'));
  });

  await t.test('>2 liên kết: rút gọn "+N", có title và danh sách đầy đủ', async () => {
    const v = user('vet', { fullName: 'BS Ba Nơi' });
    link(v, 'f-a', 'active', 1);
    link(v, 'f-b', 'active', 2);
    link(v, 'f-c', 'active', 3);
    link(v, 'f-d', 'active', 4);
    const page = await open('vet-dashboard.html', v);
    assert.equal(page.el('vetDashSubtitle').textContent, 'BS Ba Nơi · Làm việc tại Cơ sở A, Cơ sở B +2');
    assert.equal(page.el('vetDashSubtitle').getAttribute('title'), 'Cơ sở A, Cơ sở B, Cơ sở C, Cơ sở D');
    const html = page.el('vetOverviewContainer').innerHTML;
    for (const n of ['Cơ sở A', 'Cơ sở B', 'Cơ sở C', 'Cơ sở D']) assert.ok(html.includes(`<li>${n}</li>`), n);
  });

  await t.test('yêu cầu đang chờ: hiện "Có N yêu cầu liên kết đang chờ cơ sở duyệt"; 0 thì không hiện', async () => {
    const v = user('vet');
    link(v, 'f-a', 'active');
    link(v, 'f-b', 'pending');
    link(v, 'f-c', 'pending');
    link(v, 'f-d', 'rejected');
    const page = await open('vet-dashboard.html', v);
    assert.ok(page.el('vetOverviewContainer').innerHTML.includes('Có 2 yêu cầu liên kết đang chờ cơ sở duyệt'));
    const v2 = user('vet');
    link(v2, 'f-a', 'active');
    const page2 = await open('vet-dashboard.html', v2);
    assert.ok(!page2.el('vetOverviewContainer').innerHTML.includes('yêu cầu liên kết đang chờ'));
  });

  await t.test('chỉ có yêu cầu chờ (chưa active): vẫn nhắc "chưa có cơ sở nào đang hoạt động" + số yêu cầu chờ', async () => {
    const v = user('vet');
    link(v, 'f-a', 'pending');
    const page = await open('vet-dashboard.html', v);
    const html = page.el('vetOverviewContainer').innerHTML;
    assert.ok(html.includes('Bạn chưa có cơ sở nào đang hoạt động.'));
    assert.ok(html.includes('Có 1 yêu cầu liên kết đang chờ cơ sở duyệt'));
  });

  await t.test('cơ sở bị khóa (theo facilities[].isActive): banner khóa nêu tên cơ sở', async () => {
    prov('f-lock', 'Cơ sở Bị Khóa', { isActive: false });
    const v = user('vet');
    link(v, 'f-a', 'active', 1);
    link(v, 'f-lock', 'active', 2);
    const page = await open('vet-dashboard.html', v);
    assert.equal(page.el('vetLockBanner').hidden, false);
    assert.ok(page.el('vetLockBanner').innerHTML.includes('Cơ sở Bị Khóa'));
  });

  await t.test('XSS ở tên cơ sở bị escape (tiêu đề phụ là textContent, danh sách qua Fmt.esc)', async () => {
    prov('f-x1', XSS); prov('f-x2', 'Cơ sở X2'); prov('f-x3', 'Cơ sở X3');
    const v = user('vet');
    link(v, 'f-x1', 'active', 1); link(v, 'f-x2', 'active', 2); link(v, 'f-x3', 'active', 3);
    const page = await open('vet-dashboard.html', v);
    const html = page.el('vetOverviewContainer').innerHTML;
    assert.ok(html.includes(XSS_ESCAPED), html.slice(0, 300));
    assert.ok(!html.includes('<img'));
  });
});

// ---------- provider-vet-links ----------
test('V0 provider-vet-links: tab mặc định, số chờ duyệt, thẻ thống nhất, giờ làm', async (t) => {
  const { app, state, today, prov, user, link, open } = await setup();
  t.after(() => app.close());
  let fseq = 0;
  const mkFac = (name) => {
    fseq += 1;
    const id = `v0-fac-${fseq}`;
    prov(id, name);
    return { id, owner: user('provider', { providerId: id, fullName: `Chủ ${name}` }) };
  };
  const mkVet = (name, over = {}) => user('vet', { fullName: name, ...over });
  const LIST = 'vlinkList';
  const ROOT = 'providerVetLinksRoot';
  const listCalls = (page) => page.getCalls('GET', '/provider/vet-links?');
  const rowOf = (html, vetId) => {
    const start = html.indexOf(`<li class="vfac-card" data-vet-id="${vetId}">`);
    assert.ok(start >= 0, `không có dòng ${vetId}`);
    return html.slice(start, html.indexOf('</li>', start));
  };
  const tabsOf = (page) => page.el('vlinkTabs').innerHTML;
  const labelsOf = (html) => [...html.matchAll(/data-status="([a-z]+)">([^<]+)</g)].map((m) => [m[1], m[2]]);

  await t.test('mặc định tab "Đang làm việc" đứng đầu; số chờ duyệt lấy bằng status=pending&limit=1', async () => {
    const fac = mkFac('Cơ sở Mặc Định');
    const a = mkVet('BS Đang Làm'); link(a, fac.id, 'active');
    for (let i = 1; i <= 3; i += 1) link(mkVet(`BS Chờ ${i}`), fac.id, 'pending');
    const page = await open('provider-vet-links.html', fac.owner, { search: '' });
    const calls = listCalls(page);
    assert.equal(calls.length, 2, calls.map((c) => c.url).join('\n'));
    assert.ok(calls.some((c) => c.url.includes('status=active') && c.url.includes('limit=20')));
    const cnt = calls.find((c) => c.url.includes('status=pending'));
    assert.ok(cnt && cnt.url.includes('limit=1') && cnt.url.includes('page=1'), 'đếm bằng limit=1');
    assert.deepEqual(labelsOf(tabsOf(page)), [
      ['active', 'Đang làm việc'], ['pending', 'Chờ duyệt (3)'], ['rejected', 'Từ chối'], ['removed', 'Đã gỡ']
    ]);
    assert.ok(/aria-selected="true" data-action="set-status" data-status="active"/.test(tabsOf(page)));
    assert.ok(page.el(LIST).innerHTML.includes('BS Đang Làm') && !page.el(LIST).innerHTML.includes('BS Chờ 1'));
  });

  await t.test('số chờ duyệt đúng ở MỌI tab và nổi bật (vlink-tab-attention) khi > 0 ở tab khác', async () => {
    const fac = mkFac('Cơ sở Nổi Bật');
    link(mkVet('BS Chờ Duy Nhất'), fac.id, 'pending');
    const page = await open('provider-vet-links.html', fac.owner, { search: '' });
    for (const s of ['rejected', 'removed', 'active']) {
      if (s !== 'active') { page.click(ROOT, 'set-status', { status: s }); await page.settle(); }
      assert.ok(tabsOf(page).includes('Chờ duyệt (1)'), `tab ${s}`);
      assert.ok(/vlink-tab-attention[^>]*data-status="pending"/.test(tabsOf(page)), `nổi bật ở tab ${s}`);
    }
    page.click(ROOT, 'set-status', { status: 'pending' });
    await page.settle();
    assert.ok(!tabsOf(page).includes('vlink-tab-attention'), 'đang ở tab Chờ duyệt thì không cần nhấn thêm');
    assert.ok(tabsOf(page).includes('Chờ duyệt (1)'));
  });

  await t.test('0 yêu cầu chờ: nhãn "Chờ duyệt (0)", không nổi bật', async () => {
    const fac = mkFac('Cơ sở Không Chờ');
    const page = await open('provider-vet-links.html', fac.owner, { search: '' });
    assert.ok(tabsOf(page).includes('Chờ duyệt (0)'));
    assert.ok(!tabsOf(page).includes('vlink-tab-attention'));
    assert.ok(page.el(LIST).innerHTML.includes('Chưa có bác sĩ nào liên kết đang làm việc.'));
  });

  await t.test('duyệt ở tab Chờ duyệt → số đếm giảm và đúng ngay khi sang tab khác', async () => {
    const fac = mkFac('Cơ sở Duyệt Đếm');
    const v1 = mkVet('BS Một'); const v2 = mkVet('BS Hai');
    link(v1, fac.id, 'pending'); link(v2, fac.id, 'pending');
    const page = await open('provider-vet-links.html', fac.owner, { search: '?status=pending' });
    assert.ok(tabsOf(page).includes('Chờ duyệt (2)'));
    page.click(ROOT, 'approve-link', { vetId: v1.id });
    await page.settle();
    assert.ok(tabsOf(page).includes('Chờ duyệt (1)'));
    page.click(ROOT, 'set-status', { status: 'active' });
    await page.settle();
    assert.ok(tabsOf(page).includes('Chờ duyệt (1)'));
    assert.ok(page.el(LIST).innerHTML.includes('BS Một'));
  });

  await t.test('?status=pending mở thẳng tab đó (không gọi đếm thừa); giá trị lạ → tab mặc định', async () => {
    const fac = mkFac('Cơ sở URL');
    link(mkVet('BS Chờ URL'), fac.id, 'pending');
    const p1 = await open('provider-vet-links.html', fac.owner, { search: '?status=pending' });
    assert.equal(listCalls(p1).length, 1);
    assert.ok(listCalls(p1)[0].url.includes('status=pending') && listCalls(p1)[0].url.includes('limit=20'));
    assert.ok(p1.el(LIST).innerHTML.includes('BS Chờ URL'));
    const p2 = await open('provider-vet-links.html', fac.owner, { search: '?status=bogus' });
    assert.ok(listCalls(p2).some((c) => c.url.includes('status=active')));
    assert.ok(!listCalls(p2).some((c) => c.url.includes('status=bogus')));
    const p3 = await open('provider-vet-links.html', fac.owner, { search: '?status=rejected' });
    assert.ok(listCalls(p3)[0].url.includes('status=rejected'));
  });

  await t.test('thẻ thống nhất: CCHN + khu vực ở mọi dòng; "Chưa cung cấp" khi rỗng; huy hiệu cơ sở chính CHỈ khi isPrimary', async () => {
    const fac = mkFac('Cơ sở Thẻ');
    const created = mkVet('BS Do Cơ Sở Tạo', { providerId: fac.id }); // không có CCHN/khu vực
    const indep = mkVet('BS Độc Lập', { orgLicenseNo: 'HN-777/2021', orgArea: 'Quận 7', email: 'indep@card.test', phone: '0977000111' });
    link(created, fac.id, 'active', 1);
    link(indep, fac.id, 'active', 2);
    const page = await open('provider-vet-links.html', fac.owner, { search: '' });
    const html = page.el(LIST).innerHTML;
    const rc = rowOf(html, created.id);
    const ri = rowOf(html, indep.id);
    for (const r of [rc, ri]) {
      assert.ok(r.includes('<strong>Số CCHN:</strong>') && r.includes('<strong>Khu vực:</strong>'));
      assert.ok(r.includes('data-action="view-schedule"') && r.includes('Xem giờ làm'));
    }
    assert.ok(rc.includes('Chưa cung cấp'));
    assert.ok(rc.includes('Cơ sở chính của bác sĩ') && rc.includes('không gỡ liên kết ở đây'));
    assert.ok(!rc.includes('data-action="remove-link"'));
    assert.ok(ri.includes('HN-777/2021') && ri.includes('Quận 7'));
    assert.ok(!ri.includes('Cơ sở chính của bác sĩ'), 'bác sĩ độc lập không có huy hiệu cơ sở chính');
    assert.ok(ri.includes('data-action="remove-link"'));
    // Email/SĐT chỉ ở dòng active
    assert.ok(ri.includes('indep@card.test') && ri.includes('0977000111'));
  });

  await t.test('email/SĐT KHÔNG hiện ở pending/rejected/removed (kể cả bác sĩ có đủ liên hệ); không có nút "Xem giờ làm" ngoài tab Đang làm việc', async () => {
    const fac = mkFac('Cơ sở Liên Hệ');
    const mk = (name, status) => {
      const v = mkVet(name, { orgLicenseNo: `CC-${name}`, orgArea: 'Quận 9', email: `${name.replace(/\s/g, '')}@leak.test`, phone: `0966${name.length}00000` });
      link(v, fac.id, status);
      return v;
    };
    const vs = { pending: mk('Chờ X', 'pending'), rejected: mk('Từ Chối X', 'rejected'), removed: mk('Gỡ X', 'removed') };
    const page = await open('provider-vet-links.html', fac.owner, { search: '' });
    for (const [s, v] of Object.entries(vs)) {
      page.click(ROOT, 'set-status', { status: s });
      await page.settle();
      const html = page.el(LIST).innerHTML;
      const row = rowOf(html, v.id);
      assert.ok(row.includes(`CC-`) && row.includes('Quận 9'), `CCHN/khu vực ở ${s}`);
      assert.ok(!html.includes('leak.test') && !html.includes(v.phone), `liên hệ lộ ở ${s}`);
      assert.ok(!html.includes('view-schedule'), `không có Xem giờ làm ở ${s}`);
    }
  });

  await t.test('XSS ở tên và số CCHN hiển thị thành chữ', async () => {
    const fac = mkFac('Cơ sở XSS Thẻ');
    const v = mkVet(XSS, { orgLicenseNo: XSS, orgArea: XSS });
    link(v, fac.id, 'pending');
    const page = await open('provider-vet-links.html', fac.owner, { search: '?status=pending' });
    const html = page.el(LIST).innerHTML;
    assert.ok(html.includes(XSS_ESCAPED));
    assert.ok(!html.includes('<img'));
  });

  // ----- Xem giờ làm -----
  const clickSchedule = async (page, vetId, opener) => {
    const btn = opener || makeEl('btn-view-schedule');
    btn.dataset = { action: 'view-schedule', vetId };
    page.el(ROOT).fire('click', { target: btn });
    await page.settle();
    return btn;
  };
  const dlgOf = (page) => page.dialogs[page.dialogs.length - 1];
  const closeDialog = async (page, dlg) => {
    dlg.fire('click', { target: { getAttribute: (k) => (k === 'data-act' ? 'cancel' : null) } });
    await page.settle(450);
  };

  await t.test('"Xem giờ làm": theo lịch cơ sở / lịch riêng; tiêu đề ghi rõ chỉ tại cơ sở; lịch vắng chỉ khoảng ngày + chế độ', async () => {
    const fac = mkFac('Cơ sở Giờ Làm');
    const v = mkVet('BS Giờ Làm');
    link(v, fac.id, 'active');
    const SECRET = 'Lý do riêng tư không được lộ';
    state.vetAbsences.push(
      { id: uid(801), vetId: v.id, from: addDays(today, 2), to: addDays(today, 4), mode: 'closed', slots: [], reason: SECRET },
      { id: uid(802), vetId: v.id, from: addDays(today, 7), to: addDays(today, 7), mode: 'custom', slots: ['09:30'], reason: SECRET }
    );
    const page = await open('provider-vet-links.html', fac.owner, { search: '' });
    const opener = await clickSchedule(page, v.id);
    assert.equal(page.getCalls('GET', `/provider/vet-links/${v.id}/schedule`).length, 1);
    let dlg = dlgOf(page);
    assert.ok(dlg.open);
    let html = dlg.innerHTML;
    assert.ok(html.includes('Giờ làm của BS Giờ Làm'));
    assert.ok(html.includes('Chỉ hiển thị giờ làm tại cơ sở của bạn.'));
    assert.ok(html.includes('Theo lịch của cơ sở') && !html.includes('Lịch riêng của bác sĩ'));
    for (const label of ['Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy', 'Chủ Nhật']) assert.ok(html.includes(label), label);
    assert.ok(html.includes('08:30') && html.includes('19:30'));
    assert.ok(html.includes('Nghỉ cả ngày') && html.includes('Vắng một số khung giờ'));
    assert.ok(!html.includes(SECRET), 'không lộ lý do vắng');
    await closeDialog(page, dlg);
    assert.equal(dlg.open, false);
    assert.equal(dlg.removed, true);

    // chuyển sang lịch riêng
    state.vetFacilities.find((x) => x.vetId === v.id).scheduleCustom = true;
    state.vetSchedules.push({ vetId: v.id, providerId: fac.id, weekday: 1, slotTime: '10:30' });
    await clickSchedule(page, v.id, opener);
    dlg = dlgOf(page);
    html = dlg.innerHTML;
    assert.ok(html.includes('Lịch riêng của bác sĩ') && !html.includes('Theo lịch của cơ sở'));
    assert.ok(html.includes('10:30') && !html.includes('19:30'));
    assert.ok(html.includes('Nghỉ'), 'ngày không có khung giờ ghi "Nghỉ"');
    await closeDialog(page, dlg);
  });

  await t.test('"Xem giờ làm" khi không có lịch vắng: trạng thái trống, không bịa', async () => {
    const fac = mkFac('Cơ sở Không Vắng');
    const v = mkVet('BS Không Vắng');
    link(v, fac.id, 'active');
    const page = await open('provider-vet-links.html', fac.owner, { search: '' });
    await clickSchedule(page, v.id);
    assert.ok(dlgOf(page).innerHTML.includes('Không có lịch vắng sắp tới.'));
    await closeDialog(page, dlgOf(page));
  });

  await t.test('"Xem giờ làm" → 404 (liên kết đã gỡ sau khi mở trang): "Liên kết không còn hoạt động."', async () => {
    const fac = mkFac('Cơ sở 404');
    const v = mkVet('BS 404');
    link(v, fac.id, 'active');
    const page = await open('provider-vet-links.html', fac.owner, { search: '' });
    state.vetFacilities.find((x) => x.vetId === v.id).status = 'removed';
    await clickSchedule(page, v.id);
    assert.ok(dlgOf(page).innerHTML.includes('Liên kết không còn hoạt động.'));
    assert.ok(!dlgOf(page).innerHTML.includes('Thứ Hai'));
    await closeDialog(page, dlgOf(page));
  });

  await t.test('"Xem giờ làm" lỗi mạng → nút "Thử lại" hoạt động; phiên không bị xóa', async () => {
    const fac = mkFac('Cơ sở Mạng Giờ');
    const v = mkVet('BS Mạng Giờ');
    link(v, fac.id, 'active');
    let fail = true;
    const page = await open('provider-vet-links.html', fac.owner, {
      search: '',
      fetchOverride: (method, url) => { if (fail && url.includes('/schedule')) { throw new TypeError('network down'); } return null; }
    });
    await clickSchedule(page, v.id);
    const dlg = dlgOf(page);
    assert.ok(dlg.innerHTML.includes('data-act="retry"') && dlg.innerHTML.includes('Thử lại'));
    assert.ok(page.store.get('petcare_session'), 'phiên phải còn');
    fail = false;
    dlg.fire('click', { target: { getAttribute: (k) => (k === 'data-act' ? 'retry' : null) } });
    await page.settle();
    assert.ok(dlg.innerHTML.includes('Thứ Hai') && !dlg.innerHTML.includes('data-act="retry"'));
    await closeDialog(page, dlg);
  });

  await t.test('token chống kết quả muộn: đóng hộp thoại trước khi phản hồi về → không vẽ lại; tiêu điểm trả về nút', async () => {
    const fac = mkFac('Cơ sở Muộn');
    const v = mkVet('BS Muộn');
    link(v, fac.id, 'active');
    const page = await open('provider-vet-links.html', fac.owner, {
      search: '',
      fetchOverride: async (method, url) => { if (url.includes('/schedule')) await new Promise((r) => setTimeout(r, 400)); return null; }
    });
    let focused = 0;
    const opener = makeEl('btn-opener');
    opener.focus = () => { focused += 1; };
    opener.isConnected = true;
    opener.dataset = { action: 'view-schedule', vetId: v.id };
    page.el(ROOT).fire('click', { target: opener });
    await page.settle(30);
    const dlg = dlgOf(page);
    assert.ok(dlg.innerHTML.includes('Đang tải giờ làm'));
    // Đóng NGAY khi phản hồi (trễ 400ms) chưa về; chụp snapshot trước khi phản hồi đến.
    dlg.fire('click', { target: { getAttribute: (k) => (k === 'data-act' ? 'cancel' : null) } });
    const snapshot = dlg.innerHTML;
    assert.ok(snapshot.includes('Đang tải giờ làm'));
    await page.settle(1000); // đủ cho: animation fallback 320ms + phản hồi muộn ~400ms
    assert.equal(dlg.open, false);
    assert.ok(page.getCalls('GET', `/provider/vet-links/${v.id}/schedule`).length === 1, 'phản hồi đã được gửi/nhận');
    assert.equal(dlg.innerHTML, snapshot, 'kết quả muộn không được vẽ vào hộp thoại đã đóng');
    assert.ok(!dlg.innerHTML.includes('Thứ Hai'));
    assert.ok(focused >= 1, 'trả tiêu điểm về nút mở');
  });

  await t.test('XSS ở tên bác sĩ trong tiêu đề hộp thoại', async () => {
    const fac = mkFac('Cơ sở XSS Giờ');
    const v = mkVet(XSS);
    link(v, fac.id, 'active');
    const page = await open('provider-vet-links.html', fac.owner, { search: '' });
    await clickSchedule(page, v.id);
    const html = dlgOf(page).innerHTML;
    assert.ok(html.includes(XSS_ESCAPED) && !html.includes('<img'));
    await closeDialog(page, dlgOf(page));
  });
});

// ---------- admin-users ----------
test('V0 admin-users: bác sĩ hiện số CCHN + khu vực ở mọi trạng thái; trống → "Chưa cung cấp"; XSS an toàn', async (t) => {
  const { app, prov, user, link, open } = await setup();
  t.after(() => app.close());
  prov('f-a', 'Cơ sở A');
  const admin = user('admin', { fullName: 'Quản Trị' });
  const vAct = user('vet', { fullName: 'BS Active', orgLicenseNo: 'HN-1/2020', orgArea: 'Quận 3' });
  const vPen = user('vet', { fullName: 'BS Pending', status: 'pending', orgLicenseNo: 'HN-2/2021', orgArea: 'Quận 5' });
  const vEmpty = user('vet', { fullName: 'BS Chưa Có', providerId: 'f-a' });
  const vXss = user('vet', { fullName: 'BS XSS', orgLicenseNo: XSS, orgArea: XSS });
  link(vAct, 'f-a', 'active');
  const page = await open('admin-users.html', admin);
  const html = page.el('userListContainer').innerHTML;
  const card = (name) => {
    const i = html.indexOf(name);
    assert.ok(i >= 0, `không thấy ${name} trong danh sách`);
    return html.slice(i, i + 1600);
  };
  const a = card('BS Active');
  assert.ok(a.includes('Số CCHN:') && a.includes('HN-1/2020') && a.includes('Quận 3'));
  const p = card('BS Pending');
  assert.ok(p.includes('HN-2/2021') && p.includes('Quận 5'));
  const e = card('BS Chưa Có');
  assert.ok(e.includes('Số CCHN:') && e.includes('Chưa cung cấp'));
  assert.ok(html.includes(XSS_ESCAPED) && !html.includes('<img'));
  assert.ok(vEmpty && vXss);
});
