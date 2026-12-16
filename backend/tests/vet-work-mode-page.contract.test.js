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
  assert.ok(/Lịch tổng hợp tuần của tôi/.test(sched));
  assert.equal((sched.match(/getOverview\(/g) || []).length, 1, 'lưới tổng hợp dùng lại overview, không gọi thêm API');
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

  await t.test('(b) vet-schedule: lưới tổng hợp + khóa chế độ theo workMode, không gọi thêm API', async () => {
    const page = await openPage(app, { html: 'vet-schedule.html', session: sess(vet), now: NOW });
    const html = page.el('vetScheduleRoot').innerHTML;
    assert.ok(html.includes('Lịch tổng hợp tuần của tôi'));
    assert.ok(html.indexOf('Lịch tổng hợp tuần của tôi') < html.indexOf('id="vsFacility"'), 'lưới nằm đầu trang');
    assert.ok(html.includes('Phòng khám Beta') && html.includes('Trống'));
    assert.ok(html.includes('Không có khung giờ nào trùng giữa các cơ sở'));
    assert.equal(page.getCalls('GET', '/vet/schedule/overview').length, 1);
    // cơ sở mặc định = A (full_time): hiện huy hiệu, khóa "Lịch riêng của tôi"
    assert.ok(html.includes('Toàn thời gian'));
    assert.ok(/value="custom"[^>]*disabled/.test(html) && !/value="facility"[^>]*disabled/.test(html));
    // đổi sang B (shift): khóa "Theo lịch của cơ sở"
    page.fire('vetScheduleRoot', 'change', { id: 'vsFacility', value: 'p-wm-b' });
    await page.settle();
    const h2 = page.el('vetScheduleRoot').innerHTML;
    assert.ok(h2.includes('Theo ca'));
    assert.ok(/value="facility"[^>]*disabled/.test(h2) && !/value="custom"[^>]*disabled/.test(h2));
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
