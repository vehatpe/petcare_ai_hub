'use strict';

/**
 * N7-FE — Contract giao diện cảnh báo báo trước khi bác sĩ lưu lịch làm việc (vet-schedule.html).
 * Nạp script THẬT theo <script src> của HTML thật (không stub Dialog/Fmt/Toast/Api); fetch trỏ về app thật + DB giả.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startTestApp } = require('./helpers/harness');
const { makeToken } = require('./helpers/test-harness');
const { openPage, FRONTEND } = require('./helpers/page-dom');
const { todayInTz, addDays, weekdayOf } = require('../src/utils/time');

const NOW = new Date('2026-06-10T03:00:00.000Z'); // 10:00 giờ VN
const SLOTS = ['07:00', '08:30', '10:00', '14:00', '15:30', '17:00'];
const R = 'vetScheduleRoot';
const XSS = '<img src=x onerror=alert(1)>';
const uid = (n) => `bbbbbbbb-bbbb-4bbb-8bbb-${String(n).padStart(12, '0')}`;

async function setup(t, { vetCount = 1 } = {}) {
  const app = await startTestApp({ now: NOW.toISOString() });
  t.after(() => app.close());
  const { state } = app.testHelpers;
  const today = todayInTz(NOW, app.config.timezone);
  state.providers.push({ id: 'p-n7-1', name: 'Phòng khám N7 Một', area: 'Quận 1', type: 'clinic', isActive: true, isSample: false });
  state.providers.push({ id: 'p-n7-2', name: 'Phòng khám N7 Hai', area: 'Quận 2', type: 'clinic', isActive: true, isSample: false });
  const vets = [];
  for (let i = 1; i <= vetCount; i += 1) {
    const vet = { id: uid(i), role: 'vet', status: 'active', fullName: `BS N7 ${i}`, email: `n7-${i}@fe.test`, phone: `09300000${String(i).padStart(2, '0')}`, providerId: 'p-n7-1' };
    state.users.push(vet);
    state.vetFacilities.push({ vetId: vet.id, providerId: 'p-n7-1', status: 'active', workMode: 'shift', scheduleCustom: false, requestedAt: '2026-05-01T00:00:00.000Z', decidedAt: '2026-05-01T00:00:00.000Z' });
    vets.push(vet);
  }
  const sess = (u) => ({ token: makeToken(u, app.config), user: { id: u.id, role: u.role, fullName: u.fullName, email: u.email } });
  const open = (u, extra = {}) => openPage(app, { html: 'vet-schedule.html', session: sess(u), now: NOW, ...extra });
  const addBooking = (vet, n, date, time, petName, status = 'confirmed') => {
    state.bookings.push({ id: `bk-n7-${n}`, customerId: 'u-cust-n7', providerId: 'p-n7-1', serviceId: 'svc-n7', vetId: vet.id, preferredVetId: null, petName, date, time, status });
  };
  const toggleOff = (page, wd, slot) => page.fire(R, 'change', { dataset: { action: 'toggle-slot', weekday: String(wd), slot }, checked: false });
  const toCustom = (page) => page.fire(R, 'change', { name: 'vetScheduleMode', value: 'custom' });
  const clickOk = (dlg) => dlg.fire('click', { target: dlg.querySelector('[data-act="ok"]') });
  const clickCancel = (dlg) => dlg.fire('click', { target: dlg.querySelector('[data-act="cancel"]') });
  return { app, state, today, vets, open, addBooking, toggleOff, toCustom, clickOk, clickCancel };
}

test('N7-FE (a) tĩnh: ApiError có data; Dialog hỗ trợ items/hideCancel; lớp CSS định nghĩa; không res.data/style=/console.', () => {
  const api = fs.readFileSync(path.join(FRONTEND, 'js', 'config', 'api.config.js'), 'utf8');
  assert.ok(/this\.data\s*=/.test(api), 'ApiError phải giữ payload.data');
  assert.ok(/payload \? payload\.data : null/.test(api), 'request() phải truyền payload.data vào ApiError');
  const dlg = fs.readFileSync(path.join(FRONTEND, 'js', 'components', 'dialog.js'), 'utf8');
  assert.ok(dlg.includes('hideCancel') && dlg.includes('items'));
  for (const f of ['js/pages/vet-schedule.js', 'js/components/dialog.js', 'js/config/api.config.js']) {
    const src = fs.readFileSync(path.join(FRONTEND, f), 'utf8');
    assert.ok(!/res\.data|\.data\?\./.test(src), `${f}: res.data`);
    assert.ok(!/console\./.test(src), `${f}: console.`);
    assert.ok(!/style=/.test(src), `${f}: style=`);
    assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(src), `${f}: inline handler`);
  }
  const css = ['components.css', 'dashboard.css'].map((f) => fs.readFileSync(path.join(FRONTEND, 'css', f), 'utf8')).join('\n');
  for (const cls of ['vnote-list', 'vnote-more', 'vnote-hint', 'vnote-cell-warn', 'vnote-cell-tag']) {
    assert.ok(new RegExp(`\\.${cls}(?![\\w-])`).test(css), `thiếu .${cls}`);
  }
});

test('N7-FE (a) lưu thường (không ảnh hưởng): đúng MỘT PUT, không có confirmAffected', async (t) => {
  const env = await setup(t);
  const page = await env.open(env.vets[0]);
  env.toCustom(page);
  env.toggleOff(page, 1, '19:30'); // không có lịch hẹn nào
  page.click(R, 'save-weekly');
  await page.settle();
  const puts = page.getCalls('PUT', '/vet/schedule');
  assert.equal(puts.length, 1);
  assert.equal('confirmAffected' in puts[0].body, false);
  assert.equal(env.app.testHelpers.state.vetFacilities[0].scheduleCustom, true);
  assert.equal(page.modals().length + page.dialogs.length, 0, 'không mở hộp thoại');
  assert.ok(page.toastMessages().every((m) => !m.includes('bị ảnh hưởng')));
});

test('N7-FE (b) schedule_notice_7_days: hộp thoại một nút liệt kê đúng, không PUT lần hai, lưới giữ nguyên, ô bị khóa được tô', async (t) => {
  const env = await setup(t);
  const d3 = addDays(env.today, 3);
  const wd = weekdayOf(d3);
  env.addBooking(env.vets[0], 1, d3, '07:00', 'Miu');
  const page = await env.open(env.vets[0]);
  env.toCustom(page);
  env.toggleOff(page, wd, '07:00');
  page.click(R, 'save-weekly');
  await page.settle();

  assert.equal(page.getCalls('PUT', '/vet/schedule').length, 1);
  assert.equal(page.dialogs.length, 1);
  const dlg = page.dialogs[0];
  assert.equal(dlg.querySelector('#confirmTitle').textContent, 'Chưa thể tắt các khung giờ này');
  assert.ok(dlg.querySelector('#confirmText').textContent.includes('7 ngày'), 'thông điệp của server');
  const list = dlg.querySelector('#confirmList').innerHTML;
  assert.ok(list.includes(`${d3.slice(8, 10)}/${d3.slice(5, 7)}/${d3.slice(0, 4)}`), list);
  assert.ok(list.includes('07:00') && list.includes('Miu'));
  assert.equal(dlg.querySelector('#confirmMore'), null, 'không có "và còn" khi đủ danh sách');
  assert.ok(dlg.querySelector('#confirmNote').textContent.includes('liên hệ cơ sở'));
  // Helper DOM giả luôn trả về nút Hủy cho querySelector; kiểm HTML thật của hộp thoại.
  assert.ok(!dlg.innerHTML.includes('data-act="cancel"'), 'chỉ một nút');
  assert.ok(dlg.innerHTML.includes('data-act="ok"'));
  assert.equal(dlg.querySelector('[data-act="ok"]').textContent, 'Đã hiểu');

  // Lưới giữ nguyên chỉnh sửa (07:00 của ngày đó vẫn tắt) + ô được tô cảnh báo; chưa lưu gì lên máy chủ.
  const html = page.el(R).innerHTML;
  assert.ok(html.includes('vnote-cell-warn') && html.includes('Có lịch hẹn'));
  assert.ok(html.includes('Có thay đổi chưa lưu'));
  assert.equal(env.app.testHelpers.state.vetFacilities[0].scheduleCustom, false);

  env.clickOk(dlg);
  await page.settle(450);
  assert.equal(page.getCalls('PUT', '/vet/schedule').length, 1, 'không gửi lần hai');
  assert.ok(page.el(R).innerHTML.includes('Có thay đổi chưa lưu'));
});

test('N7-FE (b) rút gọn: > 20 lịch bị khóa → "và còn N lịch khác"', async (t) => {
  const env = await setup(t);
  let n = 0;
  for (let day = 1; day <= 4; day += 1) {
    for (const slot of SLOTS) { n += 1; if (n <= 22) env.addBooking(env.vets[0], n, addDays(env.today, day), slot, `Pet ${n}`); }
  }
  const page = await env.open(env.vets[0]);
  env.toCustom(page);
  for (let wd = 1; wd <= 7; wd += 1) page.click(R, 'clear-row', { weekday: String(wd) });
  page.click(R, 'save-weekly');
  await page.settle();
  const dlg = page.dialogs[0];
  assert.equal((dlg.querySelector('#confirmList').innerHTML.match(/<li>/g) || []).length, 20);
  assert.equal(dlg.querySelector('#confirmMore').textContent, 'và còn 2 lịch khác');
});

test('N7-FE (c) schedule_affected_confirm: xác nhận → PUT lần hai có confirmAffected:true cùng dữ liệu; hủy → không PUT lần hai', async (t) => {
  const env = await setup(t);
  const d12 = addDays(env.today, 12);
  const wd = weekdayOf(d12);
  env.addBooking(env.vets[0], 1, d12, '08:30', 'Bông', 'pending');
  const page = await env.open(env.vets[0]);
  env.toCustom(page);
  env.toggleOff(page, wd, '08:30');

  // Hủy
  page.click(R, 'save-weekly');
  await page.settle();
  assert.equal(page.dialogs.length, 1);
  let dlg = page.dialogs[0];
  assert.equal(dlg.querySelector('[data-act="ok"]').textContent, 'Vẫn lưu lịch');
  assert.equal(dlg.querySelector('[data-act="cancel"]').textContent, 'Quay lại chỉnh');
  assert.ok(dlg.querySelector('#confirmText').textContent.includes('Các lịch này vẫn thuộc về bạn'));
  assert.ok(dlg.querySelector('#confirmList').innerHTML.includes('Bông'));
  env.clickCancel(dlg);
  await page.settle(450);
  assert.equal(page.getCalls('PUT', '/vet/schedule').length, 1, 'hủy → không gửi lần hai');
  assert.ok(page.el(R).innerHTML.includes('Có thay đổi chưa lưu'), 'lưới giữ nguyên');
  assert.equal(env.app.testHelpers.state.vetFacilities[0].scheduleCustom, false);

  // Xác nhận
  page.click(R, 'save-weekly');
  await page.settle();
  dlg = page.dialogs[1];
  env.clickOk(dlg);
  await page.settle(450);
  const puts = page.getCalls('PUT', '/vet/schedule');
  assert.equal(puts.length, 3); // lần 1 (hủy), lần 1 (xác nhận), lần 2 có confirmAffected
  const { confirmAffected, ...rest } = puts[2].body;
  assert.equal(confirmAffected, true);
  assert.deepEqual(rest, puts[1].body, 'cùng dữ liệu với lần gửi đầu');
  assert.equal(env.app.testHelpers.state.vetFacilities[0].scheduleCustom, true);

  // (d) thành công có affectedTotal > 0 → dòng nhắc
  assert.ok(page.toastMessages().some((m) => m.includes('Có 1 lịch hẹn bị ảnh hưởng — cơ sở sẽ được nhắc điều phối lại')), page.toastMessages().join('|'));
  assert.ok(page.el(R).innerHTML.includes('Có 1 lịch hẹn sắp tới'));
});

test('N7-FE (e) lỗi khác giữ nguyên: 422 gắn đúng ô, 404 → tải lại, mạng → thông báo', async (t) => {
  const env = await setup(t);
  // 422 từ máy chủ
  let page = await env.open(env.vets[0], {
    fetchOverride: (method, url) => (method === 'PUT' && url.includes('/vet/schedule')
      ? new Response(JSON.stringify({ success: false, data: null, message: 'Vui lòng kiểm tra lại.', code: 'validation', errors: { 'weekly.0': 'Khung giờ không hợp lệ.' } }), { status: 422, headers: { 'Content-Type': 'application/json' } })
      : null)
  });
  env.toCustom(page);
  env.toggleOff(page, 1, '19:30');
  page.click(R, 'save-weekly');
  await page.settle();
  let html = page.el(R).innerHTML;
  assert.ok(html.includes('Khung giờ không hợp lệ.') && html.includes('Vui lòng kiểm tra lại.'));
  assert.equal(page.dialogs.length, 0);

  // Mạng
  page = await env.open(env.vets[0], {
    fetchOverride: (method, url) => { if (method === 'PUT' && url.includes('/vet/schedule')) throw new TypeError('down'); return null; }
  });
  env.toCustom(page);
  env.toggleOff(page, 1, '19:30');
  page.click(R, 'save-weekly');
  await page.settle();
  html = page.el(R).innerHTML;
  assert.ok(html.includes('Không kết nối được tới máy chủ'));
  assert.ok(html.includes('Có thay đổi chưa lưu'));
  assert.equal(page.dialogs.length, 0);

  // 404 không còn liên kết
  page = await env.open(env.vets[0], {
    fetchOverride: (method, url) => (method === 'PUT' && url.includes('/vet/schedule')
      ? new Response(JSON.stringify({ success: false, data: null, message: 'Liên kết đã bị gỡ.', code: 'not_found' }), { status: 404, headers: { 'Content-Type': 'application/json' } })
      : null)
  });
  env.toCustom(page);
  env.toggleOff(page, 1, '19:30');
  page.click(R, 'save-weekly');
  await page.settle();
  assert.ok(page.getCalls('GET', '/vet/schedule').length >= 2, 'tải lại sau 404');
  assert.ok(page.el(R).innerHTML.includes('Liên kết đã bị gỡ.'));
});

test('N7-FE (f) khóa nút khi đang gửi; đổi cơ sở giữa chừng không bị kết quả cũ ghi đè', async (t) => {
  const env = await setup(t);
  const { state } = env.app.testHelpers;
  // Bác sĩ thứ hai liên kết cả 2 cơ sở để có bộ chọn cơ sở.
  state.vetFacilities.push({ vetId: env.vets[0].id, providerId: 'p-n7-2', status: 'active', workMode: 'shift', scheduleCustom: true, requestedAt: '2026-05-02T00:00:00.000Z', decidedAt: '2026-05-02T00:00:00.000Z' });
  let release;
  const gate = new Promise((r) => { release = r; });
  const page = await env.open(env.vets[0], {
    fetchOverride: async (method, url) => { if (method === 'PUT' && url.includes('/vet/schedule')) await gate; return null; }
  });
  env.toCustom(page);
  env.toggleOff(page, 1, '19:30');
  page.click(R, 'save-weekly');
  assert.ok(/data-action="save-weekly" disabled/.test(page.el(R).innerHTML) || /disabled>Đang lưu/.test(page.el(R).innerHTML), 'nút khóa khi đang gửi');
  page.click(R, 'save-weekly'); // bấm đúp
  // Đổi cơ sở trong lúc chờ
  page.click(R, 'pick-facility', { providerId: 'p-n7-2' });
  await page.settle();
  release();
  await page.settle(450);
  assert.equal(page.getCalls('PUT', '/vet/schedule').length, 1, 'chỉ một PUT dù bấm đúp');
  const html = page.el(R).innerHTML;
  assert.ok(/data-provider-id="p-n7-2"[^>]*aria-pressed="true"/.test(html), 'đang xem cơ sở mới');
  assert.ok(!html.includes('Đang lưu…'), 'trạng thái đang lưu đã gỡ');
  assert.ok(!page.toastMessages().includes('Lịch làm việc hằng tuần đã được cập nhật.'), 'kết quả cũ không hiển thị trên cơ sở mới');
});

test('N7-FE (g) XSS: tên thú cưng độc hại hiển thị thành chữ ở cả hai hộp thoại', async (t) => {
  const env = await setup(t);
  const d3 = addDays(env.today, 3);
  const d12 = addDays(env.today, 12);
  env.addBooking(env.vets[0], 1, d3, '07:00', XSS);
  const page = await env.open(env.vets[0]);
  env.toCustom(page);
  env.toggleOff(page, weekdayOf(d3), '07:00');
  page.click(R, 'save-weekly');
  await page.settle();
  let list = page.dialogs[0].querySelector('#confirmList').innerHTML;
  assert.ok(!list.includes('<img'), list);
  assert.ok(list.includes('&lt;img src=x onerror=alert(1)&gt;'), list);
  env.clickOk(page.dialogs[0]);
  await page.settle(450);

  const env2 = await setup(t);
  env2.addBooking(env2.vets[0], 1, d12, '08:30', XSS, 'pending');
  const page2 = await env2.open(env2.vets[0]);
  env2.toCustom(page2);
  env2.toggleOff(page2, weekdayOf(d12), '08:30');
  page2.click(R, 'save-weekly');
  await page2.settle();
  list = page2.dialogs[0].querySelector('#confirmList').innerHTML;
  assert.ok(!list.includes('<img'), list);
  assert.ok(list.includes('&lt;img src=x onerror=alert(1)&gt;'), list);
});

test('N7-FE (h) tiêu điểm trở về nút Lưu sau khi đóng hộp thoại', async (t) => {
  const env = await setup(t);
  const d3 = addDays(env.today, 3);
  env.addBooking(env.vets[0], 1, d3, '07:00', 'Miu');
  const page = await env.open(env.vets[0]);
  env.toCustom(page);
  env.toggleOff(page, weekdayOf(d3), '07:00');
  const saveBtn = page.el(R).querySelector('[data-action="save-weekly"]');
  let focused = 0;
  saveBtn.focus = () => { focused += 1; };
  page.click(R, 'save-weekly');
  await page.settle();
  assert.equal(focused, 0, 'chưa trả tiêu điểm khi hộp thoại còn mở');
  env.clickOk(page.dialogs[0]);
  await page.settle(450);
  assert.equal(focused, 1);
});
