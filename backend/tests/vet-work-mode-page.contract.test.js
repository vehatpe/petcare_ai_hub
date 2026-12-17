'use strict';

/**
 * Contract giao diện cho hình thức làm việc bác sĩ (migration 030):
 * vet-facilities (chọn hình thức khi xin), provider-vet-links (huy hiệu/duyệt/đổi), vet-schedule (lưới tổng hợp + khóa chế độ).
 * Nạp script THẬT theo HTML thật; fetch trỏ về app thật + DB giả.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startTestApp } = require('./helpers/harness');
const { makeToken } = require('./helpers/test-harness');
const { openPage, FRONTEND } = require('./helpers/page-dom');

const NOW = new Date('2026-06-10T03:00:00.000Z');
const uid = (n) => `bbbbbbbb-bbbb-4bbb-8bbb-${String(n).padStart(12, '0')}`;

test('WM-FE (a) tĩnh: service, HTML và script có đủ điểm nối hình thức làm việc', () => {
  const svc = fs.readFileSync(path.join(FRONTEND, 'js/services/vet-link.service.js'), 'utf8');
  assert.ok(/request\(providerId, workMode\)/.test(svc));
  assert.ok(/changeWorkMode\(vetId, workMode\)/.test(svc) && /Api\.patch\(.*work-mode/.test(svc));
  const html = fs.readFileSync(path.join(FRONTEND, 'pages/vet-facilities.html'), 'utf8');
  assert.ok(html.includes('id="vfacWorkMode"'));
  for (const f of ['js/pages/vet-facilities.js', 'js/pages/provider-vet-links.js', 'js/pages/vet-schedule.js']) {
    const src = fs.readFileSync(path.join(FRONTEND, f), 'utf8');
    assert.ok(!/console\./.test(src), `${f}: console.`);
    assert.ok(!/style=/.test(src), `${f}: style=`);
    assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(src), `${f}: inline handler`);
  }
  const sched = fs.readFileSync(path.join(FRONTEND, 'js/pages/vet-schedule.js'), 'utf8');
  assert.ok(!/Lịch tổng hợp tuần của tôi|renderSummaryGrid/.test(sched), 'đã bỏ bảng tổng hợp ①/②');
  assert.ok(/renderClashBanner/.test(sched));
  assert.equal((sched.match(/getOverview\(/g) || []).length, 1, 'dải pill dùng lại overview, không gọi thêm API');
});

test('WM-FE (b-d) trang vet-schedule / vet-facilities / provider-vet-links', async (t) => {
  const app = await startTestApp({ now: NOW.toISOString() });
  t.after(() => app.close());
  const { state } = app.testHelpers;
  const mkProvider = (id, name) => ({ id, name, area: 'Quận 1', type: 'clinic', isActive: true, isSample: false });
  state.providers.push(mkProvider('p-wm-a', 'Phòng khám Alpha'), mkProvider('p-wm-b', 'Phòng khám Beta'));
  const mkUser = (n, role, extra = {}) => ({ id: uid(n), role, status: 'active', fullName: `Người dùng ${n}`, email: `wm${n}@wm.test`, phone: `09300000${String(n).padStart(2, '0')}`, providerId: null, ...extra });
  const provA = mkUser(1, 'provider', { providerId: 'p-wm-a' });
  const provB = mkUser(2, 'provider', { providerId: 'p-wm-b' });
  const vet = mkUser(3, 'vet', { providerId: 'p-wm-a', fullName: 'BS Hai Nơi' });
  state.users.push(provA, provB, vet);
  const tok = (u) => makeToken(u, app.config);
  const sess = (u) => ({ token: tok(u), user: { id: u.id, role: u.role, fullName: u.fullName, email: u.email } });
  app.testHelpers.completeVetProfile(vet.id);

  // A: toàn thời gian (cơ sở nhà); B: theo ca, chọn thứ 2 15:30 (cơ sở A mở riêng chỉ thứ 3 07:00 nên không trùng).
  state.providers.find((p) => p.id === 'p-wm-a').scheduleCustom = true;
  state.providerSchedules.push({ providerId: 'p-wm-a', weekday: 3, slotTime: '07:00' });
  state.vetFacilities.push({ vetId: vet.id, providerId: 'p-wm-a', status: 'active', workMode: 'full_time', requestedWorkMode: 'full_time', scheduleCustom: false, requestedAt: '2026-05-01T00:00:00.000Z', decidedAt: '2026-05-01T00:00:00.000Z' });
  const req = await app.call('POST', '/vet/facilities/requests', { token: tok(vet), body: { providerId: 'p-wm-b', workMode: 'shift' } });
  assert.equal(req.status, 201);
  assert.equal((await app.call('POST', `/provider/vet-links/${vet.id}/approve`, { token: tok(provB), body: {} })).status, 200);
  const put = await app.call('PUT', '/vet/schedule', { token: tok(vet), body: { providerId: 'p-wm-b', custom: true, weekly: [{ weekday: 1, slots: ['15:30'] }] } });
  assert.equal(put.status, 200);

  await t.test('(b) vet-schedule: dải pill tóm tắt + chọn cơ sở (không combobox, không bảng ①/②); nhất quán thì ẩn toggle', async () => {
    const page = await openPage(app, { html: 'vet-schedule.html', session: sess(vet), now: NOW });
    const html = page.el('vetScheduleRoot').innerHTML;
    assert.ok(!html.includes('Lịch tổng hợp tuần của tôi') && !html.includes('vsum-table') && !/[①②]/.test(html));
    assert.ok(!html.includes('id="vsFacility"'), 'bỏ combobox trùng với hàng pill');
    const strip = html.slice(html.indexOf('class="fac-legend"'), html.indexOf('</div>', html.indexOf('class="fac-legend"')));
    // A: 1 khung (thứ 4 07:00), B: 1 khung (thứ 2 15:30) → Trống 42 − 2 = 40
    assert.ok(/Phòng khám Alpha<\/span><span class="fac-pill-count">: 1 khung/.test(strip));
    assert.ok(/Phòng khám Beta<\/span><span class="fac-pill-count">: 1 khung/.test(strip));
    assert.ok(!strip.includes('Trống'), 'đã gỡ pill Trống');
    assert.ok(/data-provider-id="p-wm-a"[^>]*aria-pressed="true"/.test(strip), 'cơ sở mặc định (cơ sở chính) đang chọn');
    assert.ok(!html.includes('id="vsSummaryClash"'), 'không trùng → không có banner');
    assert.equal(page.getCalls('GET', '/vet/schedule/overview').length, 1);
    // A (full_time, custom=false) nhất quán: không còn cụm nút chế độ
    assert.ok(html.includes('Toàn thời gian'));
    assert.ok(!html.includes('name="vetScheduleMode"'));
    assert.ok(html.includes('Liên hệ cơ sở nếu muốn đổi sang làm theo ca.'));
    // bấm pill B (shift, custom=true) → cũng ẩn, chú thích theo ca
    page.click('vetScheduleRoot', 'pick-facility', { providerId: 'p-wm-b' });
    await page.settle();
    const h2 = page.el('vetScheduleRoot').innerHTML;
    assert.ok(/data-provider-id="p-wm-b"[^>]*aria-pressed="true"/.test(h2));
    assert.ok(h2.includes('Bạn làm theo ca. Liên hệ cơ sở nếu muốn đổi sang toàn thời gian.'));
    assert.ok(!h2.includes('name="vetScheduleMode"'));
  });

  await t.test('(b) dữ liệu cũ bị lệch (full_time đang có lịch riêng) → vẫn hiện toggle', async () => {
    const link = state.vetFacilities.find((x) => x.vetId === vet.id && x.providerId === 'p-wm-a');
    link.scheduleCustom = true;
    try {
      const page = await openPage(app, { html: 'vet-schedule.html', session: sess(vet), now: NOW });
      const html = page.el('vetScheduleRoot').innerHTML;
      assert.ok(html.includes('name="vetScheduleMode"'), 'lệch → giữ toggle');
      assert.ok(!html.includes('Liên hệ cơ sở nếu muốn đổi'));
    } finally {
      link.scheduleCustom = false;
    }
  });

  await t.test('(b) Tóm tắt tuần 7 ô ngang: đủ 5 quy tắc hiển thị; tên dài cắt ellipsis (title đủ); banner trùng', async () => {
    const LONG = 'Phòng khám Thú y Quốc tế PetCare Cầu Giấy Chi nhánh số Một';
    state.providers.push(mkProvider('p-wm-c', LONG));
    const provC = mkUser(4, 'provider', { providerId: 'p-wm-c' });
    const vet2 = mkUser(5, 'vet', { providerId: null, fullName: 'BS Hai Ca' });
    state.users.push(provC, vet2);
    app.testHelpers.completeVetProfile(vet2.id);
    for (const [pid, prov] of [['p-wm-a', provA], ['p-wm-c', provC]]) {
      assert.equal((await app.call('POST', '/vet/facilities/requests', { token: tok(vet2), body: { providerId: pid } })).status, 201);
      assert.equal((await app.call('POST', `/provider/vet-links/${vet2.id}/approve`, { token: tok(prov), body: {} })).status, 200);
    }
    // A mở riêng thêm thứ 2 15:30, thứ 3 08:30 + 10:00. C mở cả tuần (mặc định).
    state.providerSchedules.push({ providerId: 'p-wm-a', weekday: 1, slotTime: '15:30' }, { providerId: 'p-wm-a', weekday: 2, slotTime: '08:30' }, { providerId: 'p-wm-a', weekday: 2, slotTime: '10:00' });
    // Dữ liệu ghi thẳng (API không còn cho tạo trùng): T2 sáng C 3/3; T2 chiều C+A trùng 15:30;
    // T3 sáng C 07:00 + A 08:30,10:00 (chia 2 cơ sở, không trùng); T5 chiều C 14:00 (một phần); T6 không trực.
    const rows = (pid, list) => list.forEach(([weekday, slotTime]) => state.vetSchedules.push({ vetId: vet2.id, providerId: pid, weekday, slotTime }));
    rows('p-wm-c', [[1, '07:00'], [1, '08:30'], [1, '10:00'], [1, '15:30'], [2, '07:00'], [4, '14:00']]);
    rows('p-wm-a', [[1, '15:30'], [2, '08:30'], [2, '10:00']]);

    const page = await openPage(app, { html: 'vet-schedule.html', session: sess(vet2), now: NOW });
    let html = page.el('vetScheduleRoot').innerHTML;
    const strip = html.slice(html.indexOf('id="vsWeekStrip"'), html.indexOf('</section>', html.indexOf('id="vsWeekStrip"')));
    assert.ok(!html.includes('vsum-table') && !/[①②]/.test(html), 'không còn bảng ①/② hay lưới 7×6 tổng hợp');
    assert.equal([...strip.matchAll(/class="vweek-day"/g)].length, 7);
    assert.deepEqual([...strip.matchAll(/class="vweek-dayname"[^>]*>([^<]+)</g)].map((m) => m[1]), ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN']);
    const period = (wd, label) => {
      const day = strip.split('class="vweek-day"')[wd];
      const k = day.indexOf(`aria-label="${['Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy', 'Chủ nhật'][wd - 1]} ${label}"`);
      return day.slice(k, day.indexOf('</div></div>', k));
    };
    const shortLong = `${LONG.slice(0, 13)}…`;
    // 1) trực trọn 1 cơ sở: một chip tên ngắn (dòng riêng) + "3/3" (dòng riêng); đủ tên+giờ ở title
    const mon = period(1, 'sáng');
    assert.ok(mon.includes(`>${shortLong}<`) && mon.includes('>3/3<') && mon.includes(`title="${LONG} · 07:00, 08:30, 10:00"`));
    assert.ok(!mon.includes('còn'));
    // 5) trùng chéo cơ sở: chip cảnh báo "▲ Trùng: 15:30" (+ còn 2 trống)
    const monPm = period(1, 'chiều');
    assert.ok(monPm.includes('vweek-chip-warn') && monPm.includes('▲ Trùng: 15:30'));
    assert.ok(monPm.includes('còn 2 trống'));
    // 2) chia 2 cơ sở trong 1 buổi, không trùng: 2 chip, mỗi chip đúng giờ của cơ sở đó
    const tue = period(2, 'sáng');
    assert.ok(tue.includes(`>${shortLong}<`) && tue.includes('>07:00<'));
    assert.ok(tue.includes('>Phòng khám Al…<') && tue.includes('>08:30, 10:00<') && tue.includes('title="Phòng khám Alpha · 08:30, 10:00"'), 'tên ngắn + giờ (dòng riêng); đủ tên ở title');
    assert.equal([...tue.matchAll(/class="vweek-chip /g)].length, 2, 'hai chip cạnh nhau');
    assert.ok(!tue.includes('vweek-chip-warn') && !tue.includes('còn'));
    // 3) một phần 1 cơ sở: chip + nhãn mờ số khung còn trống
    const thuPm = period(4, 'chiều');
    assert.ok(thuPm.includes(`>${shortLong}<`) && thuPm.includes('>14:00<') && thuPm.includes('còn 2 trống'));
    // 4) cả buổi không trực
    assert.ok(period(5, 'sáng').includes('— Nghỉ') && period(5, 'chiều').includes('— Nghỉ'));
    // tên dài: chỉ cắt ellipsis bằng CSS, đủ tên ở title; pill + banner
    const css = fs.readFileSync(path.join(FRONTEND, 'css', 'dashboard.css'), 'utf8');
    assert.ok(/\.vweek-name\s*\{[^}]*text-overflow:\s*ellipsis/.test(css) && /\.fac-pill-name\s*\{[^}]*text-overflow:\s*ellipsis/.test(css));
    assert.ok(html.includes(`title="${LONG}: 6 khung"`));
    const banner = html.slice(html.indexOf('id="vsSummaryClash"'), html.indexOf('</p>', html.indexOf('id="vsSummaryClash"')));
    assert.ok(banner.includes('Có 1 khung giờ đang trùng') && banner.includes('Thứ Hai 15:30'), banner);
    assert.ok(!html.includes('Trống:'), 'không còn pill Trống');
  });

  await t.test('(b) khóa ô/nút theo buổi khi cơ sở khác đã trực; Lưu lịch bị khóa khi còn trùng; chuyển pill không xóa trắng', async () => {
    const vet2 = state.users.find((u) => u.fullName === 'BS Hai Ca');
    const page = await openPage(app, { html: 'vet-schedule.html', session: sess(vet2), now: NOW });
    const R = 'vetScheduleRoot';
    // xem cơ sở C (lịch riêng, có dữ liệu trùng thứ 2 15:30 với A)
    page.click(R, 'pick-facility', { providerId: 'p-wm-c' });
    assert.ok(page.el(R).innerHTML.includes('is-switching'), 'đang chuyển: giữ bảng cũ (mờ), không xóa trắng');
    assert.ok(!page.el(R).innerHTML.includes('Đang tải lịch làm việc'), 'không phủ loading toàn trang');
    await page.settle();
    let html = page.el(R).innerHTML;
    assert.ok(!html.includes('is-switching'));
    assert.ok(/data-provider-id="p-wm-c"[^>]*aria-pressed="true"/.test(html));
    assert.equal(page.getCalls('GET', '/vet/schedule/overview').length, 1, 'chuyển pill dùng overview có sẵn');
    // còn khung trùng (T2 15:30) → Lưu lịch khóa dù bản nháp đã đổi
    page.fire(R, 'change', { dataset: { action: 'toggle-slot', weekday: '7', slot: '07:00' }, checked: true });
    html = page.el(R).innerHTML;
    assert.ok(html.includes('Còn 1 khung giờ trùng với cơ sở khác'));
    assert.ok(/data-action="save-weekly" disabled/.test(html), 'Lưu lịch bị khóa khi còn trùng');
    // bật ô mà A đang giữ (thứ 3 08:30) → giữ nguyên + toast tên cơ sở
    page.fire(R, 'change', { dataset: { action: 'toggle-slot', weekday: '2', slot: '08:30' }, checked: true });
    const msg = 'Đã trực tại Phòng khám Alpha — hãy tắt bên đó trước khi chọn ở đây.';
    assert.ok(page.toastMessages().includes(msg));
    // nút Cả ngày / Sáng thứ 3 đụng khung của A → dừng toàn bộ, trạng thái cũ
    const beforeRow = page.el(R).innerHTML;
    page.click(R, 'select-row', { weekday: '2' });
    page.click(R, 'select-morning', { weekday: '2' });
    assert.equal(page.toastMessages().filter((m) => m === msg).length, 3);
    assert.equal(page.el(R).innerHTML, beforeRow, 'trạng thái giữ nguyên');
    // buổi chiều thứ 3 không bị cơ sở nào giữ → chọn được
    page.click(R, 'select-afternoon', { weekday: '2' });
    assert.notEqual(page.el(R).innerHTML, beforeRow);
    // tắt ô trùng cũ (T2 15:30) → hết cảnh báo, Lưu lịch mở khóa
    page.fire(R, 'change', { dataset: { action: 'toggle-slot', weekday: '1', slot: '15:30' }, checked: false });
    html = page.el(R).innerHTML;
    assert.ok(!html.includes('Còn 1 khung giờ trùng'));
    assert.ok(!/data-action="save-weekly" disabled/.test(html));
  });

  await t.test('(c) vet-facilities: bác sĩ đã full_time → tùy chọn toàn thời gian bị vô hiệu + giải thích', async () => {
    const page = await openPage(app, { html: 'vet-facilities.html', session: sess(vet), now: NOW });
    const html = page.el('vfacWorkMode').innerHTML;
    assert.ok(html.includes('value="shift"') && html.includes('value="full_time"'));
    assert.ok(/value="full_time"[^>]*disabled/.test(html));
    assert.ok(html.includes('id="vfacFullTimeNote"'));
    const list = page.el('myFacilitiesList').innerHTML;
    assert.ok(list.includes('Toàn thời gian') && list.includes('Theo ca'));
  });

  await t.test('(d) provider-vet-links: huy hiệu + nút đổi hình thức; 409 trùng lịch hiện danh sách ô vướng', async () => {
    const page = await openPage(app, { html: 'provider-vet-links.html', session: sess(provB), now: NOW });
    await page.settle();
    const html = page.el('vlinkList').innerHTML;
    assert.ok(html.includes('Theo ca'));
    assert.ok(html.includes('data-action="change-work-mode"') && html.includes('data-work-mode="full_time"'));
    // API: A đã có full_time → B bị chặn 409 full_time_conflict (UI hiện lỗi qua thông báo)
    const res = await app.call('PATCH', `/provider/vet-links/${vet.id}/work-mode`, { token: tok(provB), body: { workMode: 'full_time' } });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'full_time_conflict');
  });
});
