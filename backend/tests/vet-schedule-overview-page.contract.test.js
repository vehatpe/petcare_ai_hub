'use strict';

/**
 * F-8 — Contract giao diện lịch làm việc phân màu theo cơ sở (vet-schedule.html).
 * Nạp script THẬT theo <script src> của HTML thật (không stub Dialog/Fmt/Toast/Api); fetch trỏ về app thật + DB giả.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startTestApp } = require('./helpers/harness');
const { makeToken } = require('./helpers/test-harness');
const { openPage, FRONTEND } = require('./helpers/page-dom');

const NOW = new Date('2026-06-10T03:00:00.000Z');
const R = 'vetScheduleRoot';
const XSS = '<img src=x onerror=alert(1)>';
const uid = (n) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const T0 = '2026-05-01T00:00:00.000Z';
const T1 = '2026-05-02T00:00:00.000Z';

async function setup(t, { nameB = 'CS Beta', activeB = true, customA = false, customB = true } = {}) {
  const app = await startTestApp({ now: NOW.toISOString() });
  t.after(() => app.close());
  const { state } = app.testHelpers;
  const prov = (id, name, extra = {}) => ({ id, name, area: 'Quận 1', type: 'clinic', isActive: true, isSample: false, ...extra });
  state.providers.push(prov('f8fe-a', 'CS Alpha'), prov('f8fe-b', nameB, { isActive: activeB }));
  const vet = { id: uid(1), role: 'vet', status: 'active', fullName: 'BS F8', email: 'f8fe@fe.test', phone: '0960000001', providerId: null };
  state.users.push(vet);
  state.vetFacilities.push(
    { vetId: vet.id, providerId: 'f8fe-a', status: 'active', scheduleCustom: customA, requestedAt: T0, decidedAt: T0 },
    { vetId: vet.id, providerId: 'f8fe-b', status: 'active', scheduleCustom: customB, requestedAt: T0, decidedAt: T1 }
  );
  // Tại B (nếu custom) bác sĩ chỉ trực thứ Hai 07:00.
  if (customB) state.vetSchedules.push({ vetId: vet.id, providerId: 'f8fe-b', weekday: 1, slotTime: '07:00' });
  const sess = { token: makeToken(vet, app.config), user: { id: vet.id, role: 'vet', fullName: vet.fullName, email: vet.email } };
  const open = (extra = {}) => openPage(app, { html: 'vet-schedule.html', session: sess, now: NOW, ...extra });
  return { app, state, vet, open };
}

const overviewCalls = (page) => page.getCalls('GET', '/vet/schedule/overview');

test('F-8 FE (a) tĩnh: select #vsFacility còn nguyên; không style=/console./res.data/inline handler', () => {
  const html = fs.readFileSync(path.join(FRONTEND, 'pages', 'vet-schedule.html'), 'utf8');
  assert.ok(!/style=/.test(html));
  const js = fs.readFileSync(path.join(FRONTEND, 'js', 'pages', 'vet-schedule.js'), 'utf8');
  assert.ok(js.includes('id="vsFacility"'));
  for (const f of ['js/pages/vet-schedule.js', 'js/services/vet-schedule.service.js']) {
    const src = fs.readFileSync(path.join(FRONTEND, f), 'utf8');
    assert.ok(!/res\.data|\.data\?\./.test(src), `${f}: res.data`);
    assert.ok(!/console\./.test(src), `${f}: console.`);
    assert.ok(!/style=/.test(src), `${f}: style=`);
    assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(src), `${f}: inline handler`);
    assert.ok(!/localStorage|sessionStorage/.test(src), `${f}: không dùng storage`);
  }
});

test('F-8 FE (b) 2 cơ sở: tải song song, legend + chấm màu đúng thứ tự overview, select giữ nguyên', async (t) => {
  const env = await setup(t);
  const page = await env.open();
  assert.equal(overviewCalls(page).length, 1);
  const html = page.el(R).innerHTML;
  assert.ok(!html.includes('id="vsFacility"'), 'dải pill thay combobox khi đã có tổng quan');
  assert.ok(html.includes('fac-legend'));
  const a = html.indexOf('data-provider-id="f8fe-a"');
  const b = html.indexOf('data-provider-id="f8fe-b"');
  assert.ok(a > 0 && b > a, 'legend theo thứ tự overview (DecidedAt)');
  assert.ok(html.includes('fac-theme-0') && html.includes('fac-theme-1'));
  assert.ok(/data-provider-id="f8fe-a"[^>]*aria-pressed="true"/.test(html));
  assert.ok(/data-provider-id="f8fe-b"[^>]*aria-pressed="false"/.test(html));
  assert.ok(html.includes('aria-label="Màu của CS Alpha"'));
});

test('F-8 FE (b) 1 cơ sở: không gọi overview, không legend, giữ giao diện cũ', async (t) => {
  const env = await setup(t, { activeB: false });
  const page = await env.open();
  assert.equal(overviewCalls(page).length, 0);
  const html = page.el(R).innerHTML;
  assert.ok(!html.includes('fac-legend') && !html.includes('id="vsFacility"'));
  assert.ok(html.includes('CS Alpha') && !html.includes('CS Beta'), 'cơ sở isActive:false bị ẩn');
});

test('F-8 FE (b) pill gọi cùng handler như select: GET /vet/schedule?providerId= và đổi cơ sở', async (t) => {
  const env = await setup(t);
  const page = await env.open();
  page.click(R, 'pick-facility', { providerId: 'f8fe-b' });
  await page.settle();
  assert.ok(page.getCalls('GET', '/vet/schedule?providerId=f8fe-b').length >= 1);
  const html = page.el(R).innerHTML;
  assert.ok(/data-provider-id="f8fe-b"[^>]*aria-pressed="true"/.test(html));
  assert.ok(/data-provider-id="f8fe-b"[^>]*aria-pressed="true"/.test(html));
  // Màu gắn theo providerId, không đổi khi đổi cơ sở đang chọn.
  assert.ok(/fac-pill fac-theme-1"[^>]*data-provider-id="f8fe-b"/.test(html));
});

test('F-8 FE (c) ô: Mở + "Trùng:", "Trực ở", "Nghỉ", không chặn thao tác; dòng nhắc cập nhật khi sửa lưới', async (t) => {
  const env = await setup(t);
  const page = await env.open();
  let html = page.el(R).innerHTML;
  // Theo lịch cơ sở A (mở đủ), B trực thứ Hai 07:00 → 1 ô trùng.
  assert.ok(html.includes('Trùng: CS Beta'));
  assert.ok(html.includes('Còn 1 khung giờ trùng với cơ sở khác'), 'dữ liệu cũ trùng: báo phải tắt mới lưu được');
  assert.ok(html.includes('>Mở<'));

  page.fire(R, 'change', { name: 'vetScheduleMode', value: 'custom' });
  page.click(R, 'clear-row', { weekday: '1' });
  html = page.el(R).innerHTML;
  assert.ok(html.includes('title="Trực ở CS Beta"') && />\s*CS Beta<\/span>/.test(html), 'ô tắt mà cơ sở khác trực: chấm màu + tên ngắn, tên đầy đủ ở title');
  assert.ok(!html.includes('>Trực ở'), 'nhãn ô không còn tiền tố "Trực ở"');
  assert.ok(html.includes('>Nghỉ<'));
  assert.ok(!html.includes('khung giờ trùng với cơ sở khác'), 'N = 0 thì ẩn dòng nhắc');

  // Bật lại ô mà cơ sở khác đang trực → bị chặn: giữ nguyên trạng thái cũ + toast nêu tên cơ sở.
  const before = page.el(R).innerHTML;
  page.fire(R, 'change', { dataset: { action: 'toggle-slot', weekday: '1', slot: '07:00' }, checked: true });
  html = page.el(R).innerHTML;
  assert.ok(page.toastMessages().includes('Đã trực tại CS Beta — hãy tắt bên đó trước khi chọn ở đây.'));
  assert.ok(!html.includes('Trùng: CS Beta') && !html.includes('Còn 1 khung giờ trùng'), 'không bật được ô bị giữ');
  assert.equal(html.includes('Đang trực'), before.includes('Đang trực'));
});

test('F-8 FE (c) nhiều cơ sở cùng trực → "Trực ở N cơ sở", title liệt kê tên', async (t) => {
  const env = await setup(t);
  env.state.providers.push({ id: 'f8fe-c', name: 'CS Gamma', area: 'Q', type: 'clinic', isActive: true, isSample: false });
  env.state.vetFacilities.push({ vetId: env.vet.id, providerId: 'f8fe-c', status: 'active', scheduleCustom: true, requestedAt: T0, decidedAt: '2026-05-03T00:00:00.000Z' });
  env.state.vetSchedules.push({ vetId: env.vet.id, providerId: 'f8fe-c', weekday: 1, slotTime: '07:00' });
  const page = await env.open();
  page.fire(R, 'change', { name: 'vetScheduleMode', value: 'custom' });
  page.click(R, 'clear-row', { weekday: '1' });
  const html = page.el(R).innerHTML;
  assert.ok(/>\s*2 cơ sở<\/span>/.test(html));
  assert.ok(html.includes('title="Trực ở CS Beta, CS Gamma"'));
});

test('F-8 FE (c) cơ sở đóng → trung tính "Cơ sở đóng"', async (t) => {
  const env = await setup(t, { customB: false });
  env.state.providers.find((p) => p.id === 'f8fe-a').scheduleCustom = true;
  env.state.providerSchedules.push({ providerId: 'f8fe-a', weekday: 1, slotTime: '07:00' });
  // B theo lịch cơ sở nhưng B mở đủ → mọi ô còn lại của A bị B phủ; kiểm riêng ô A đóng mà B không trực không tồn tại,
  // nên đóng B một phần:
  env.state.providers.find((p) => p.id === 'f8fe-b').scheduleCustom = true;
  env.state.providerSchedules.push({ providerId: 'f8fe-b', weekday: 1, slotTime: '07:00' });
  const page = await env.open();
  const html = page.el(R).innerHTML;
  assert.ok(html.includes('Cơ sở đóng'));
});

test('F-8 FE (d) banner: chỉ khi ≥ 2 cơ sở theo lịch cơ sở và có ô trùng; đóng được; không hiện khi 1 cơ sở là lịch riêng', async (t) => {
  const mixed = await setup(t); // A theo cơ sở, B lịch riêng → chưa đủ 2 cơ sở theo lịch cơ sở
  const p1 = await mixed.open();
  assert.ok(!p1.el(R).innerHTML.includes('Bạn đang chạy theo lịch của nhiều cơ sở'));

  const both = await setup(t, { customB: false });
  const p2 = await both.open();
  assert.ok(p2.el(R).innerHTML.includes('Bạn đang chạy theo lịch của nhiều cơ sở'));
  p2.click(R, 'dismiss-hint');
  assert.ok(!p2.el(R).innerHTML.includes('Bạn đang chạy theo lịch của nhiều cơ sở'));
});

test('F-8 FE (e) lỗi overview không làm hỏng trang: thông báo nhẹ, lưới kiểu cũ', async (t) => {
  const env = await setup(t);
  const page = await env.open({
    fetchOverride: (method, url) => { if (url.includes('/vet/schedule/overview')) throw new TypeError('down'); return null; }
  });
  const html = page.el(R).innerHTML;
  assert.ok(html.includes('Lịch làm việc hằng tuần'));
  assert.ok(html.includes('Chưa tải được lịch ở các cơ sở khác'));
  assert.ok(!html.includes('fac-legend') && !html.includes('Trùng:') && !html.includes('khung giờ trùng'));
  assert.ok(html.includes('id="vsFacility"'));
});

test('F-8 FE (f) lưu lịch thành công → đúng 1 PUT và tải lại overview', async (t) => {
  const env = await setup(t);
  const page = await env.open();
  assert.equal(overviewCalls(page).length, 1);
  page.fire(R, 'change', { name: 'vetScheduleMode', value: 'custom' });
  // dữ liệu cũ đang trùng thứ Hai 07:00 → phải tắt ô trùng thì mới lưu được
  page.fire(R, 'change', { dataset: { action: 'toggle-slot', weekday: '1', slot: '07:00' }, checked: false });
  page.fire(R, 'change', { dataset: { action: 'toggle-slot', weekday: '2', slot: '19:30' }, checked: false });
  page.click(R, 'save-weekly');
  await page.settle();
  assert.equal(page.getCalls('PUT', '/vet/schedule').length, 1);
  assert.equal(overviewCalls(page).length, 2);
  assert.ok(page.el(R).innerHTML.includes('Đã đồng bộ với máy chủ'));
});

test('F-8 FE (g) XSS ở tên cơ sở: không lọt thẻ thô vào tên, title, aria-label', async (t) => {
  const env = await setup(t, { nameB: XSS });
  const page = await env.open();
  page.fire(R, 'change', { name: 'vetScheduleMode', value: 'custom' });
  page.click(R, 'clear-row', { weekday: '1' });
  const html = page.el(R).innerHTML;
  assert.ok(!html.includes('<img'), 'không được có thẻ img thô');
  assert.ok(html.includes('&lt;img'));
});
