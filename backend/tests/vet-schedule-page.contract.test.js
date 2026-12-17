'use strict';

/**
 * B2-FE — Contract trang vet-schedule.html (+ nav bác sĩ).
 * Nạp script THẬT theo <script src> của HTML thật; fetch trỏ về app thật + DB giả (QUY TẮC 11, 13e).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startTestApp } = require('./helpers/harness');
const { makeToken } = require('./helpers/test-harness');
const { openPage, FRONTEND } = require('./helpers/page-dom');
const { todayInTz, addDays, weekdayOf } = require('../src/utils/time');

const NOW = new Date('2026-06-10T03:00:00.000Z'); // 10:00 giờ VN, thứ Tư
const uid = (n) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;

// ---------- (a) tĩnh ----------
test('B2-FE (a) tĩnh: script tồn tại + đúng thứ tự, không res.data/style=/console./inline handler', () => {
  const html = fs.readFileSync(path.join(FRONTEND, 'pages', 'vet-schedule.html'), 'utf8');
  const srcs = [...html.matchAll(/<script\s+src="([^"]+)"/g)].map((m) => m[1]);
  for (const s of srcs) assert.ok(fs.existsSync(path.resolve(FRONTEND, 'pages', s)), `thiếu ${s}`);
  const idx = (n) => srcs.findIndex((s) => s.endsWith(n));
  for (const n of ['format.js', 'toast.js', 'dialog.js', 'panel.js', 'api.config.js', 'auth.service.js', 'vet-schedule.service.js']) {
    assert.ok(idx(n) >= 0, `thiếu ${n}`);
    assert.ok(idx(n) < idx('vet-schedule.js'), `${n} phải đứng trước vet-schedule.js`);
  }
  assert.ok(idx('api.config.js') < idx('vet-schedule.service.js'));
  assert.ok(idx('vet-schedule.service.js') < idx('vet-schedule.js'));
  assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(html), 'inline handler');
  assert.ok(!/style=/.test(html), 'style=');
  for (const f of ['js/pages/vet-schedule.js', 'js/services/vet-schedule.service.js', 'js/pages/booking-flow.js', 'js/pages/provider-bookings.js', 'js/pages/dashboard-customer.js']) {
    const src = fs.readFileSync(path.join(FRONTEND, f), 'utf8');
    assert.ok(!/res\.data|\.data\?\./.test(src), `${f}: res.data`);
    assert.ok(!/console\./.test(src), `${f}: console.`);
    assert.ok(!/style=/.test(src), `${f}: style=`);
    assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(src), `${f}: inline handler`);
  }
  for (const f of ['vet-dashboard.html', 'vet-bookings.html', 'vet-booking.html']) {
    assert.ok(fs.readFileSync(path.join(FRONTEND, 'pages', f), 'utf8').includes('href="vet-schedule.html"'), `${f} thiếu nav`);
  }
});

test('B2-FE vet-schedule page contract (b,c,d)', async (t) => {
  const app = await startTestApp({ now: NOW.toISOString() });
  t.after(() => app.close());
  const { state } = app.testHelpers;
  const today = todayInTz(NOW, app.config.timezone);
  const d1 = addDays(today, 3);
  const wd1 = weekdayOf(d1);

  const mkProvider = (id, name) => ({ id, name, area: 'Quận 1', type: 'clinic', isActive: true, isSample: false });
  state.providers.push(mkProvider('p-vp-1', 'Phòng khám Một'), mkProvider('p-vp-2', 'Phòng khám Hai'), mkProvider('p-vp-3', 'Phòng khám Ba'));
  state.services.push({ id: 's-vp-1', providerId: 'p-vp-1', category: 'medical', categoryLabel: 'Khám & điều trị', name: 'Khám Một', priceVnd: 100000, unit: 'lượt', slotCapacity: 3, isSample: false, active: true });
  const mkUser = (n, role, extra = {}) => ({
    id: uid(n), role, status: 'active', fullName: `Người dùng ${n}`, email: `vp${n}@b2fe.test`, phone: `09200000${String(n).padStart(2, '0')}`, providerId: null, ...extra
  });
  const prov1 = mkUser(1, 'provider', { providerId: 'p-vp-1' });
  const prov2 = mkUser(2, 'provider', { providerId: 'p-vp-2' });
  const prov3 = mkUser(3, 'provider', { providerId: 'p-vp-3' });
  const vetSolo = mkUser(4, 'vet', { providerId: 'p-vp-1', fullName: 'BS Solo' });
  const vetMulti = mkUser(5, 'vet', { providerId: 'p-vp-1', fullName: 'BS Multi' });
  const vetFac3 = mkUser(6, 'vet', { providerId: 'p-vp-3', fullName: 'BS Ba' });
  const vetNone = mkUser(7, 'vet', { providerId: null, fullName: 'BS Chưa liên kết' });
  const vetAbs = mkUser(8, 'vet', { providerId: 'p-vp-1', fullName: 'BS Vắng' });
  state.users.push(prov1, prov2, prov3, vetSolo, vetMulti, vetFac3, vetNone, vetAbs);
  const tok = (u) => makeToken(u, app.config);
  const sess = (u) => !u ? null : ({ token: tok(u), user: { id: u.id, role: u.role, fullName: u.fullName, email: u.email } });
  const link = (vetId, providerId) => state.vetFacilities.push({ vetId, providerId, status: 'active', workMode: 'shift', requestedAt: '2026-05-01T00:00:00.000Z', decidedAt: '2026-05-01T00:00:00.000Z' });
  link(vetSolo.id, 'p-vp-1'); link(vetMulti.id, 'p-vp-1'); link(vetFac3.id, 'p-vp-3'); link(vetAbs.id, 'p-vp-1');

  // Liên kết cơ sở thứ hai bằng luồng B1: bác sĩ gửi yêu cầu, cơ sở duyệt.
  app.testHelpers.completeVetProfile(vetMulti.id); // cổng hồ sơ DOC-BE
  const reqRes = await app.call('POST', '/vet/facilities/requests', { token: tok(vetMulti), body: { providerId: 'p-vp-2' } });
  assert.ok([200, 201].includes(reqRes.status), `request link: ${reqRes.status}`);
  const apv = await app.call('POST', `/provider/vet-links/${vetMulti.id}/approve`, { token: tok(prov2), body: {} });
  assert.equal(apv.status, 200);

  // Lịch cơ sở 3: chỉ mở 07:00 vào thứ d1 (để có "Cơ sở đóng" và conflicts).
  const facPut = await app.call('PUT', '/provider/schedule', { token: tok(prov3), body: { custom: true, weekly: [{ weekday: wd1, slots: ['07:00'] }] } });
  assert.equal(facPut.status, 200);

  const open = (u, extra = {}) => openPage(app, { html: 'vet-schedule.html', session: sess(u), now: NOW, ...extra });

  await t.test('(b) 1 cơ sở: không có bộ chọn; custom:false hiện lịch cơ sở chỉ-đọc; ghi chú cố định', async () => {
    const page = await open(vetSolo);
    const html = page.el('vetScheduleRoot').innerHTML;
    assert.ok(html.includes('Phòng khám Một'));
    assert.ok(!html.includes('id="vsFacility"'));
    assert.ok(html.includes('Thay đổi chỉ áp dụng cho lịch đặt mới; lịch đã đặt không bị hủy tự động.'));
    assert.ok(html.includes('Lịch vắng áp dụng cho mọi cơ sở'));
    assert.ok(!html.includes('data-action="toggle-slot"'), 'chế độ theo cơ sở phải chỉ-đọc');
    assert.ok(html.includes('Theo lịch của cơ sở') && html.includes('Lịch riêng của tôi'));
    assert.equal(page.getCalls('GET', '/vet/schedule').length, 1);
    assert.ok(page.getCalls('GET', '/vet/schedule')[0].url.includes('providerId=p-vp-1'));
  });

  await t.test('(b) ≥2 cơ sở: có bộ chọn; đổi cơ sở gọi đúng GET /vet/schedule?providerId=', async () => {
    const page = await open(vetMulti);
    let html = page.el('vetScheduleRoot').innerHTML;
    // Có tổng quan: dải pill (tóm tắt + chọn cơ sở) thay combobox.
    assert.ok(!html.includes('id="vsFacility"'));
    assert.ok(html.includes('fac-legend') && html.includes('Phòng khám Hai'));
    page.click('vetScheduleRoot', 'pick-facility', { providerId: 'p-vp-2' });
    await page.settle();
    const urls = page.getCalls('GET', '/vet/schedule').map((c) => c.url);
    assert.ok(urls.some((u) => u.includes('providerId=p-vp-2')), urls.join('\n'));
    html = page.el('vetScheduleRoot').innerHTML;
    assert.ok(/data-provider-id="p-vp-2"[^>]*aria-pressed="true"/.test(html));
  });

  await t.test('(b) ≥2 cơ sở: dải pill tóm tắt (chấm màu + tên + số khung), không còn bảng tổng hợp/combobox; dữ liệu lệch vẫn giữ toggle', async () => {
    const page = await open(vetMulti);
    const html = page.el('vetScheduleRoot').innerHTML;
    assert.ok(!html.includes('Lịch tổng hợp tuần của tôi') && !html.includes('vsum-table'), 'đã bỏ bảng tổng hợp');
    assert.ok(!html.includes('id="vsFacility"'));
    const strip = html.slice(html.indexOf('class="fac-legend"'), html.indexOf('</div>', html.indexOf('class="fac-legend"')));
    assert.ok(/Phòng khám Một[^<]*<\/span><span class="fac-pill-count">: \d+ khung/.test(strip));
    assert.ok(/Phòng khám Hai[^<]*<\/span><span class="fac-pill-count">: \d+ khung/.test(strip));
    assert.ok(!strip.includes('Trống'), 'đã gỡ pill Trống');
    assert.equal(page.getCalls('GET', '/vet/schedule/overview').length, 1, 'dùng lại overview, không gọi thêm');
    assert.ok(html.includes('name="vetScheduleMode"'), 'shift nhưng đang theo giờ cơ sở (dữ liệu cũ lệch) → giữ toggle');
    const solo = await open(vetSolo);
    assert.ok(!solo.el('vetScheduleRoot').innerHTML.includes('fac-legend'), '1 cơ sở: không có dải pill');
  });

  await t.test('(b) bảng lịch tuần: bố cục cố định + cột Thao tác lưới 2x2 (Sáng/Chiều/Cả ngày/Bỏ hết)', async () => {
    const page = await open(vetFac3);
    page.fire('vetScheduleRoot', 'change', { name: 'vetScheduleMode', value: 'custom' });
    const html = page.el('vetScheduleRoot').innerHTML;
    assert.ok(html.includes('sched-table sched-table-weekly'));
    const one = html.slice(html.indexOf('<div class="sched-row-actions">'), html.indexOf('</div>', html.indexOf('<div class="sched-row-actions">')));
    assert.deepEqual([...one.matchAll(/>(Sáng|Chiều|Cả ngày|Bỏ hết)<\/button>/g)].map((m) => m[1]), ['Sáng', 'Chiều', 'Cả ngày', 'Bỏ hết']);
    const css = fs.readFileSync(path.join(FRONTEND, 'css', 'dashboard.css'), 'utf8');
    assert.ok(/\.sched-table-weekly\s*\{[^}]*table-layout:\s*fixed;[^}]*width:\s*100%/.test(css), 'table-layout: fixed; width: 100%');
    assert.ok(/\.sched-row-actions\s*\{[^}]*grid-template-columns:\s*repeat\(2,/.test(css), 'lưới 2 cột');
  });

  await t.test('(b) bật lịch riêng → lưới chỉnh được; Chọn hết/Bỏ hết/Áp dụng tất cả chỉ tính khung cơ sở đang MỞ; không thể tick khung cơ sở đóng; lưu đúng MỘT PUT', async () => {
    const page = await open(vetFac3);
    const R = 'vetScheduleRoot';
    let html = page.el(R).innerHTML;
    assert.ok(html.includes('Cơ sở mở 1/6 khung'));
    assert.ok(html.includes('Cơ sở đóng'));
    assert.ok(page.el(R).innerHTML.includes('disabled'), 'Lưu lịch vô hiệu khi chưa đổi');
    page.fire(R, 'change', { name: 'vetScheduleMode', value: 'custom' });
    html = page.el(R).innerHTML;
    assert.ok(html.includes('data-action="toggle-slot"'));
    assert.ok(html.includes('Có thay đổi chưa lưu'));

    // Bỏ hết / Chọn hết một ngày: "Chọn hết" chỉ bật đúng khung cơ sở đang mở (ngày wd1 chỉ mở 1/6)
    page.click(R, 'clear-row', { weekday: String(wd1) });
    assert.ok(page.el(R).innerHTML.includes('Làm 0/6 khung'));
    page.click(R, 'select-row', { weekday: String(wd1) });
    assert.ok(page.el(R).innerHTML.includes('Làm 1/6 khung'), '"Chọn hết" không được bật khung cơ sở đóng');

    // Tick trực tiếp một khung cơ sở đã đóng (14:00): ô bị disabled, event lọt qua cũng không có tác dụng
    page.fire(R, 'change', { dataset: { action: 'toggle-slot', weekday: String(wd1), slot: '14:00' }, checked: true });
    assert.ok(page.el(R).innerHTML.includes('Làm 1/6 khung'), 'không tick thêm được khung cơ sở đóng');
    // Tắt một khung đang bật (07:00) thì vẫn làm được bình thường, kể cả khi khung đó đang "cơ sở đóng"
    page.fire(R, 'change', { dataset: { action: 'toggle-slot', weekday: String(wd1), slot: '07:00' }, checked: false });
    assert.ok(page.el(R).innerHTML.includes('Làm 0/6 khung'), 'vẫn tắt được khung đã bật dù cơ sở đã đổi sang đóng');
    page.fire(R, 'change', { dataset: { action: 'toggle-slot', weekday: String(wd1), slot: '07:00' }, checked: true });
    assert.ok(page.el(R).innerHTML.includes('Làm 1/6 khung'));

    // Áp dụng cho tất cả: nguồn = ngày wd1 (07:00); các ngày khác cơ sở đóng toàn bộ → vẫn 0/6
    page.fire(R, 'change', { id: 'vsCopySource', value: String(wd1) });
    page.click(R, 'apply-all');
    assert.equal((page.el(R).innerHTML.match(/Làm 1\/6 khung/g) || []).length, 1, 'chỉ ngày wd1 có khung mở nên giữ 1/6');
    assert.equal((page.el(R).innerHTML.match(/Làm 0\/6 khung/g) || []).length, 6, '6 ngày còn lại cơ sở đóng hết nên vẫn 0/6');

    page.click(R, 'save-weekly');
    page.click(R, 'save-weekly'); // chống bấm đúp
    await page.settle();
    const puts = page.getCalls('PUT', '/vet/schedule');
    assert.equal(puts.length, 1);
    assert.equal(puts[0].body.providerId, 'p-vp-3');
    assert.equal(puts[0].body.custom, true);
    assert.equal(puts[0].body.weekly.length, 7);
    assert.deepEqual(puts[0].body.weekly.find((w) => w.weekday === wd1).slots, ['07:00']);
    puts[0].body.weekly.filter((w) => w.weekday !== wd1).forEach((w) => assert.equal(w.slots.length, 0));
    html = page.el(R).innerHTML;
    assert.ok(!html.includes('Các khung này cơ sở đang đóng nên khách chưa đặt được'), 'không còn tạo được xung đột kiểu cũ vì UI đã chặn từ đầu');
    assert.ok(html.includes('Đã đồng bộ với máy chủ'));

    // Quay về theo cơ sở: lưu gửi custom:false
    page.fire(R, 'change', { name: 'vetScheduleMode', value: 'facility' });
    page.click(R, 'save-weekly');
    await page.settle();
    const puts2 = page.getCalls('PUT', '/vet/schedule');
    assert.equal(puts2.length, 2);
    assert.deepEqual(puts2[1].body, { providerId: 'p-vp-3', custom: false });
  });

  await t.test('(c) lịch vắng: thêm đóng cả ngày / theo khung, sửa, xóa (hộp xác nhận thật), bộ đếm, 422', async () => {
    const page = await open(vetAbs);
    const R = 'vetScheduleRoot';
    page.click(R, 'toggle-add-form');
    assert.ok(page.el(R).innerHTML.includes('0/200'));

    // Đóng cả ngày, một ngày
    page.fire(R, 'change', { id: 'abDate', value: d1 });
    page.click(R, 'submit-absence');
    await page.settle();
    let posts = page.getCalls('POST', '/vet/absences');
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0].body, { mode: 'closed', from: d1, to: d1 });
    let html = page.el(R).innerHTML;
    assert.ok(html.includes('Đóng cả ngày'));

    // Theo khung, khoảng ngày, có lý do
    const d5 = addDays(today, 10);
    const d6 = addDays(today, 11);
    page.click(R, 'toggle-add-form');
    page.fire(R, 'change', { name: 'abScope', value: 'range' });
    page.fire(R, 'change', { id: 'abFrom', value: d5 });
    page.fire(R, 'change', { id: 'abTo', value: d6 });
    page.fire(R, 'change', { name: 'abMode', value: 'custom' });
    page.fire(R, 'change', { dataset: { action: 'toggle-add-slot', slot: '14:00' }, checked: true });
    page.fire(R, 'input', { id: 'abReason', value: 'Đi học' });
    assert.equal(page.el('abReasonCount').textContent, '6/200');
    page.click(R, 'submit-absence');
    await page.settle();
    posts = page.getCalls('POST', '/vet/absences');
    assert.equal(posts.length, 2);
    assert.deepEqual(posts[1].body, { mode: 'custom', from: d5, to: d6, slots: ['14:00'], reason: 'Đi học' });
    html = page.el(R).innerHTML;
    assert.ok(html.includes('Vắng 1 khung') && html.includes('Đi học'));

    // Sửa
    const list = await app.call('GET', '/vet/schedule?providerId=p-vp-1', { token: tok(vetAbs) });
    const second = list.data.absences.find((a) => a.from === d5);
    page.click(R, 'edit-absence', { id: String(second.id) });
    page.fire(R, 'input', { id: 'editAbReason', value: 'Đổi lý do' });
    page.fire(R, 'change', { dataset: { action: 'toggle-edit-slot', slot: '15:30' }, checked: true });
    page.click(R, 'save-edit-absence', { id: String(second.id) });
    await page.settle();
    const puts = page.getCalls('PUT', '/vet/absences/');
    assert.equal(puts.length, 1);
    assert.deepEqual(puts[0].body, { mode: 'custom', from: d5, to: d6, slots: ['14:00', '15:30'], reason: 'Đổi lý do' });
    assert.ok(page.el(R).innerHTML.includes('Đổi lý do'));

    // Xóa: hủy hộp → 0 lệnh; đồng ý → 1 lệnh
    page.click(R, 'delete-absence', { id: String(second.id), range: 'x' });
    await page.settle();
    assert.equal(page.dialogs.length, 1);
    const dlg = page.dialogs[0];
    assert.equal(dlg.querySelector('#confirmTitle').textContent, 'Xóa lịch vắng');
    assert.equal(dlg.querySelector('[data-act="ok"]').textContent, 'Xóa');
    assert.equal(dlg.querySelector('[data-act="cancel"]').textContent, 'Hủy');
    dlg.fire('click', { target: dlg.querySelector('[data-act="cancel"]') });
    await page.settle(450);
    assert.equal(page.getCalls('DELETE', '/vet/absences/').length, 0);
    page.click(R, 'delete-absence', { id: String(second.id), range: 'x' });
    await page.settle();
    const dlg2 = page.dialogs[1];
    dlg2.fire('click', { target: dlg2.querySelector('[data-act="ok"]') });
    await page.settle(450);
    assert.equal(page.getCalls('DELETE', '/vet/absences/').length, 1);

    // 422: quá khứ gắn đúng ô, giữ dữ liệu
    const past = addDays(today, -2);
    page.click(R, 'toggle-add-form');
    page.fire(R, 'change', { id: 'abDate', value: past });
    page.click(R, 'submit-absence');
    await page.settle();
    html = page.el(R).innerHTML;
    assert.ok(html.includes('form-error'));
    assert.ok(html.includes(`value="${past}"`), 'giữ dữ liệu đã nhập');

    // Vượt giới hạn: thông điệp do server trả
    page.fire(R, 'change', { name: 'abScope', value: 'range' });
    page.fire(R, 'change', { id: 'abFrom', value: addDays(today, 20) });
    page.fire(R, 'change', { id: 'abTo', value: addDays(today, 90) });
    page.click(R, 'submit-absence');
    await page.settle();
    html = page.el(R).innerHTML;
    assert.ok(/tối đa 60/i.test(html), html.slice(0, 400));
  });

  await t.test('(c) affectedBookings > 0 hiện cảnh báo bằng số thật (lịch giữ chỗ bác sĩ dựng qua app)', async () => {
    const cust = await app.registerCustomer();
    const pet = await app.createPet(cust.token);
    const dAff = addDays(today, 5);
    const book = await app.call('POST', '/bookings', {
      token: cust.token,
      body: { petId: pet.id, serviceId: 's-vp-1', date: dAff, time: '07:00', preferredVetId: vetAbs.id }
    });
    assert.equal(book.status, 201, JSON.stringify(book.body));
    const page = await open(vetAbs);
    const R = 'vetScheduleRoot';
    page.click(R, 'toggle-add-form');
    page.fire(R, 'change', { id: 'abDate', value: dAff });
    page.click(R, 'submit-absence');
    await page.settle();
    const html = page.el(R).innerHTML;
    assert.ok(html.includes('Có 1 lịch hẹn sắp tới của bạn rơi vào khoảng này'), html.slice(0, 600));
    assert.ok(html.includes('Hệ thống không tự hủy hoặc đổi lịch'));
  });

  await t.test('(d) lỗi mạng → Thử lại hoạt động, không xóa phiên', async () => {
    let failed = false;
    const page = await open(vetSolo, {
      fetchOverride: () => { if (!failed) { failed = true; throw new TypeError('network down'); } return null; }
    });
    const root = page.el('vetScheduleRoot');
    assert.ok(root.innerHTML.includes('data-panel-retry'));
    assert.ok(page.store.get('petcare_session'), 'phiên phải còn');
    root.querySelector('[data-panel-retry]').fire('click');
    await page.settle();
    assert.ok(root.innerHTML.includes('Lịch làm việc hằng tuần'));
  });

  await t.test('(d) không liên kết active → trạng thái trống; người không phải bác sĩ → 0 lệnh gọi API', async () => {
    const empty = await open(vetNone);
    assert.ok(empty.el('vetScheduleRoot').innerHTML.includes('Bạn chưa liên kết với cơ sở nào đang hoạt động'));

    const cust = await app.registerCustomer();
    const p1 = await open(null, { session: { token: cust.token, user: cust.user } });
    assert.equal(p1.calls.length, 0);
    const p2 = await open(prov1);
    assert.equal(p2.calls.length, 0);
  });
});
