'use strict';
/**
 * Hình thức làm việc của bác sĩ (full_time / shift) + chống trùng lịch (migration 030).
 * Chạy trên DB GIẢ (fake-models): đây là kiểm thử logic nghiệp vụ; SQL thật của migration 030/model do CI SQL Server kiểm.
 */
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createTestApp, request, makeToken } = require('./helpers/test-harness');

const VET = '33333333-3333-4333-8333-333333333301';
const PROV = { a: '22222222-2222-4222-8222-222222222a01', b: '22222222-2222-4222-8222-222222222b01', c: '22222222-2222-4222-8222-222222222c01' };

function setup() {
  const fixedNow = new Date('2026-12-03T05:00:00.000Z');
  const env = createTestApp({ clock: () => fixedNow });
  const { state, config, testHelpers, app } = env;
  state.providers.push(
    { id: 'p-a', name: 'Clinic A', isActive: true, isSample: false },
    { id: 'p-b', name: 'Clinic B', isActive: true, isSample: false },
    { id: 'p-c', name: 'Clinic C', isActive: true, isSample: false }
  );
  const pa = { id: PROV.a, role: 'provider', providerId: 'p-a', status: 'active', fullName: 'PA' };
  const pb = { id: PROV.b, role: 'provider', providerId: 'p-b', status: 'active', fullName: 'PB' };
  const pc = { id: PROV.c, role: 'provider', providerId: 'p-c', status: 'active', fullName: 'PC' };
  const vet = { id: VET, role: 'vet', providerId: null, status: 'active', fullName: 'BS Độc Lập' };
  state.users.push(pa, pb, pc, vet);
  testHelpers.completeVetProfile(vet.id);
  const tok = { a: makeToken(pa, config), b: makeToken(pb, config), c: makeToken(pc, config), v: makeToken(vet, config) };
  const api = (method, path, body, token) => request(app, method, `/api/v1${path}`, body, token);
  const ask = (pid, workMode) => api('POST', '/vet/facilities/requests', workMode === undefined ? { providerId: pid } : { providerId: pid, workMode }, tok.v);
  const approve = (who, body = {}) => api('POST', `/provider/vet-links/${VET}/approve`, body, tok[who]);
  const switchMode = (who, workMode) => api('PATCH', `/provider/vet-links/${VET}/work-mode`, { workMode }, tok[who]);
  const putSchedule = (pid, custom, weekly) => api('PUT', '/vet/schedule', custom ? { providerId: pid, custom, weekly } : { providerId: pid, custom }, tok.v);
  const link = (pid) => state.vetFacilities.find((x) => x.vetId === VET && x.providerId === pid);
  const home = () => state.users.find((u) => u.id === VET).providerId;
  return { ...env, vet, tok, api, ask, approve, switchMode, putSchedule, link, home, state };
}

describe('Hình thức làm việc bác sĩ (full_time / shift)', () => {
  it('xin liên kết: mặc định shift, nhận full_time, từ chối giá trị lạ', async () => {
    const e = setup();
    assert.equal((await e.ask('p-a', 'part_time')).status, 422);
    assert.equal((await e.ask('p-a')).status, 201);
    assert.equal(e.link('p-a').requestedWorkMode, 'shift');
    assert.equal((await e.ask('p-b', 'full_time')).status, 201);
    assert.equal(e.link('p-b').requestedWorkMode, 'full_time');
    assert.equal(e.link('p-b').workMode, null, 'chưa duyệt thì chưa có hình thức đã chốt');
  });

  it('chặn xin full_time thứ hai khi đang có full_time (pending hoặc active) ở cơ sở khác', async () => {
    const e = setup();
    assert.equal((await e.ask('p-a', 'full_time')).status, 201);
    const second = await e.ask('p-b', 'full_time');
    assert.equal(second.status, 409);
    assert.equal(second.body.code, 'full_time_conflict');
    assert.equal(e.link('p-b'), undefined, 'không tạo bản ghi khi bị chặn');
    // shift vẫn được xin ở cơ sở khác
    assert.equal((await e.ask('p-b', 'shift')).status, 201);
    // từ chối request full_time → giải phóng
    assert.equal((await e.api('POST', `/provider/vet-links/${VET}/reject`, {}, e.tok.a)).status, 200);
    assert.equal(e.link('p-a').workMode, null);
    assert.equal((await e.ask('p-c', 'full_time')).status, 201);
  });

  it('duyệt: full_time -> theo giờ cơ sở + Users.ProviderId = cơ sở; shift -> lịch riêng, không có cơ sở nhà', async () => {
    const e = setup();
    await e.ask('p-a', 'full_time');
    await e.ask('p-b', 'shift');
    const okA = await e.approve('a');
    assert.equal(okA.status, 200);
    assert.equal(okA.body.data.workMode, 'full_time');
    assert.equal(e.link('p-a').scheduleCustom, false);
    assert.equal(e.home(), 'p-a');

    const okB = await e.approve('b');
    assert.equal(okB.status, 200);
    assert.equal(okB.body.data.workMode, 'shift');
    assert.equal(e.link('p-b').scheduleCustom, true);
    assert.equal(e.state.vetSchedules.filter((r) => r.providerId === 'p-b').length, 0, 'chưa có khung nào cho tới khi bác sĩ chọn');
    assert.equal(e.home(), 'p-a', 'duyệt shift không đụng cơ sở nhà');
    const audit = e.state.auditLogs.find((x) => x.action === 'vet_link_approve' && JSON.parse(x.detail).providerId === 'p-b');
    assert.equal(JSON.parse(audit.detail).workMode, 'shift');
  });

  it('cơ sở có thể duyệt khác nguyện vọng; workMode sai → 422 và không đổi trạng thái', async () => {
    const e = setup();
    await e.ask('p-a', 'shift');
    assert.equal((await e.approve('a', { workMode: 'weird' })).status, 422);
    assert.equal(e.link('p-a').status, 'pending');
    const ok = await e.approve('a', { workMode: 'full_time' });
    assert.equal(ok.status, 200);
    assert.equal(e.link('p-a').workMode, 'full_time');
    assert.equal(e.home(), 'p-a');
  });

  it('duyệt full_time bị chặn 409 khi đã có full_time ở cơ sở khác', async () => {
    const e = setup();
    await e.ask('p-a', 'full_time');
    await e.approve('a');
    await e.ask('p-b', 'shift');
    const res = await e.approve('b', { workMode: 'full_time' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'full_time_conflict');
    assert.equal(e.link('p-b').status, 'pending');
  });

  it('duyệt full_time bị chặn khi giờ mở cửa giao với khung shift ở cơ sở khác; hết trùng thì duyệt được', async () => {
    const e = setup();
    await e.ask('p-b', 'shift');
    await e.approve('b');
    assert.equal((await e.putSchedule('p-b', true, [{ weekday: 1, slots: ['07:00'] }])).status, 200);
    await e.ask('p-a', 'full_time');
    const blocked = await e.approve('a');
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, 'full_time_overlap_shift');
    assert.deepEqual(blocked.body.data.conflicts.map((c) => [c.providerId, c.weekday, c.time]), [['p-b', 1, '07:00']]);
    assert.equal(blocked.body.data.conflicts[0].label, 'Thứ Hai');
    assert.equal(e.link('p-a').status, 'pending', 'không đổi gì khi bị chặn');
    assert.equal(e.home(), null);

    assert.equal((await e.putSchedule('p-b', true, [{ weekday: 1, slots: [] }])).status, 200);
    assert.equal((await e.approve('a')).status, 200);
    assert.equal(e.home(), 'p-a');
  });

  it('PATCH work-mode shift → full_time: xóa khung riêng, theo giờ cơ sở, đồng bộ Users.ProviderId, audit + thông báo', async () => {
    const e = setup();
    await e.ask('p-a', 'shift');
    await e.approve('a');
    assert.equal((await e.putSchedule('p-a', true, [{ weekday: 2, slots: ['07:00', '10:00'] }])).status, 200);
    const res = await e.switchMode('a', 'full_time');
    assert.equal(res.status, 200);
    assert.equal(res.body.data.workMode, 'full_time');
    assert.equal(e.link('p-a').scheduleCustom, false);
    assert.equal(e.state.vetSchedules.filter((r) => r.providerId === 'p-a').length, 0);
    assert.equal(e.home(), 'p-a');
    const audit = e.state.auditLogs.find((x) => x.action === 'vet_link_work_mode');
    assert.deepEqual(JSON.parse(audit.detail), { providerId: 'p-a', from: 'shift', to: 'full_time' });
    const note = e.state.notifications.find((n) => n.userId === VET && n.type === 'vetlink.work_mode_changed');
    assert.ok(note, 'bác sĩ được báo');
    assert.match(note.body, /toàn thời gian/);
    // full_time là cơ sở chính → không được rời
    const leave = await e.api('POST', '/vet/facilities/p-a/leave', {}, e.tok.v);
    assert.equal(leave.status, 409);
    assert.equal(leave.body.code, 'primary_link');
  });

  it('PATCH work-mode full_time → shift: chép giờ mở cửa cơ sở, Users.ProviderId = NULL, rồi rời cơ sở được', async () => {
    const e = setup();
    // cơ sở A mở riêng: thứ 3 07:00 và 08:30
    const a = e.state.providers.find((p) => p.id === 'p-a');
    a.scheduleCustom = true;
    e.state.providerSchedules.push({ providerId: 'p-a', weekday: 3, slotTime: '07:00' }, { providerId: 'p-a', weekday: 3, slotTime: '08:30' });
    await e.ask('p-a', 'full_time');
    await e.approve('a');
    assert.equal(e.home(), 'p-a');
    const res = await e.switchMode('a', 'shift');
    assert.equal(res.status, 200);
    assert.equal(e.link('p-a').workMode, 'shift');
    assert.equal(e.link('p-a').scheduleCustom, true);
    assert.equal(e.home(), null);
    assert.deepEqual(
      e.state.vetSchedules.filter((r) => r.providerId === 'p-a').map((r) => `${r.weekday}|${r.slotTime}`).sort(),
      ['3|07:00', '3|08:30']
    );
    // lịch hiệu lực không đổi: đúng giờ mở cửa cũ
    const ov = await e.api('GET', '/vet/schedule/overview', null, e.tok.v);
    const mon = ov.body.data.facilities[0].weekly.find((d) => d.weekday === 3);
    assert.deepEqual(mon.slots, ['07:00', '08:30']);
    assert.equal(ov.body.data.facilities[0].workMode, 'shift');
    // không còn là cơ sở chính → được rời
    assert.equal((await e.api('POST', '/vet/facilities/p-a/leave', {}, e.tok.v)).status, 200);
    assert.equal(e.link('p-a').workMode, null, 'rời cơ sở thì không còn hình thức đã chốt');
  });

  it('PATCH full_time → shift giữ nguyên khung riêng đã có (không ghi đè)', async () => {
    const e = setup();
    await e.ask('p-a', 'full_time');
    await e.approve('a');
    // dữ liệu cũ lệch: full_time nhưng đã có lịch riêng
    e.link('p-a').scheduleCustom = true;
    e.state.vetSchedules.push({ vetId: VET, providerId: 'p-a', weekday: 1, slotTime: '14:00' });
    assert.equal((await e.switchMode('a', 'shift')).status, 200);
    assert.deepEqual(e.state.vetSchedules.filter((r) => r.providerId === 'p-a').map((r) => r.slotTime), ['14:00']);
  });

  it('PATCH shift → full_time bị chặn: trùng khung shift ở nơi khác / đã có full_time khác / không đổi / sai phạm vi', async () => {
    const e = setup();
    await e.ask('p-a', 'full_time');
    await e.approve('a');
    await e.ask('p-b', 'shift');
    await e.approve('b');
    const other = await e.switchMode('b', 'full_time');
    assert.equal(other.status, 409);
    assert.equal(other.body.code, 'full_time_conflict');
    assert.equal(e.link('p-b').workMode, 'shift');
    assert.equal(e.home(), 'p-a');

    // hạ A xuống shift rồi để B có khung trùng giờ A
    assert.equal((await e.switchMode('a', 'shift')).status, 200);
    // sau khi hạ xuống shift, A mang bản chép giờ cơ sở (cả tuần): thu hẹp còn thứ 5 10:00 để chỉ có đúng một ô trùng
    assert.equal((await e.putSchedule('p-a', true, [{ weekday: 4, slots: ['10:00'] }])).status, 200);
    assert.equal((await e.putSchedule('p-b', true, [{ weekday: 4, slots: ['14:00'] }])).status, 200);
    const overlap = await e.switchMode('b', 'full_time');
    assert.equal(overlap.status, 409);
    assert.equal(overlap.body.code, 'full_time_overlap_shift');
    assert.deepEqual(overlap.body.data.conflicts.map((c) => [c.providerId, c.weekday, c.time]), [['p-a', 4, '10:00']]);
    assert.equal(e.link('p-b').workMode, 'shift');
    assert.equal(e.link('p-b').scheduleCustom, true);

    const same = await e.switchMode('b', 'shift');
    assert.equal(same.status, 409);
    assert.equal(same.body.code, 'work_mode_unchanged');
    assert.equal((await e.switchMode('b', 'nope')).status, 422);
    // cơ sở khác (C) không có liên kết với bác sĩ này → 404; bác sĩ không được dùng route của cơ sở → 403
    assert.equal((await e.switchMode('c', 'full_time')).status, 404);
    assert.equal((await e.api('PATCH', `/provider/vet-links/${VET}/work-mode`, { workMode: 'shift' }, e.tok.v)).status, 403);
  });

  it('PUT /vet/schedule: khung shift không được trùng giờ cơ sở full_time (409 schedule_overlap kèm tên cơ sở); lệch giờ thì lưu được', async () => {
    const e = setup();
    await e.ask('p-a', 'full_time');
    await e.approve('a');
    await e.ask('p-b', 'shift');
    await e.approve('b');
    const blocked = await e.putSchedule('p-b', true, [{ weekday: 1, slots: ['07:00'] }]);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, 'schedule_overlap');
    assert.deepEqual(blocked.body.data.conflicts.map((c) => [c.providerId, c.providerName, c.weekday, c.time]), [['p-a', 'Clinic A', 1, '07:00']]);
    assert.equal(e.state.vetSchedules.filter((r) => r.providerId === 'p-b').length, 0, 'không lưu khi bị chặn');

    // A chỉ mở thứ 2 (weekday 2) 07:00 → thứ 2 (weekday 1) 07:00 ở B không còn trùng
    const a = e.state.providers.find((p) => p.id === 'p-a');
    a.scheduleCustom = true;
    e.state.providerSchedules.push({ providerId: 'p-a', weekday: 2, slotTime: '07:00' });
    assert.equal((await e.putSchedule('p-b', true, [{ weekday: 1, slots: ['07:00'] }])).status, 200);
    const still = await e.putSchedule('p-b', true, [{ weekday: 2, slots: ['07:00'] }]);
    assert.equal(still.status, 409);
    assert.equal(still.body.code, 'schedule_overlap');
  });

  it('PUT /vet/schedule: full_time không được bật lịch riêng; shift không được tắt lịch riêng', async () => {
    const e = setup();
    await e.ask('p-a', 'full_time');
    await e.approve('a');
    const ft = await e.putSchedule('p-a', true, [{ weekday: 1, slots: ['07:00'] }]);
    assert.equal(ft.status, 409);
    assert.equal(ft.body.code, 'work_mode_locked');
    assert.equal((await e.putSchedule('p-a', false)).status, 200, 'full_time đặt custom=false vẫn hợp lệ');
    await e.ask('p-b', 'shift');
    await e.approve('b');
    const sh = await e.putSchedule('p-b', false);
    assert.equal(sh.status, 409);
    assert.equal(sh.body.code, 'work_mode_locked');
  });

  it('bác sĩ do cơ sở tạo trực tiếp (insertActive) là full_time theo giờ cơ sở', async () => {
    const e = setup();
    await e.models.vetFacilities.insertActive(VET, 'p-c', PROV.c);
    assert.equal(e.link('p-c').workMode, 'full_time');
    assert.equal(e.link('p-c').scheduleCustom, false);
  });

  it('gỡ liên kết shift (provider remove) xóa hình thức đã chốt', async () => {
    const e = setup();
    await e.ask('p-b', 'shift');
    await e.approve('b');
    assert.equal(e.link('p-b').workMode, 'shift');
    assert.equal((await e.api('POST', `/provider/vet-links/${VET}/remove`, {}, e.tok.b)).status, 200);
    assert.equal(e.link('p-b').workMode, null);
  });

  it('danh sách liên kết của bác sĩ và của cơ sở trả workMode / requestedWorkMode', async () => {
    const e = setup();
    await e.ask('p-a', 'full_time');
    const pending = await e.api('GET', '/provider/vet-links?status=pending', null, e.tok.a);
    assert.equal(pending.body.data[0].requestedWorkMode, 'full_time');
    assert.equal(pending.body.data[0].workMode, null);
    await e.approve('a');
    const mine = await e.api('GET', '/vet/facilities', null, e.tok.v);
    assert.equal(mine.body.data[0].workMode, 'full_time');
    assert.equal(mine.body.data[0].isPrimary, true);
  });
  it('PUT /vet/schedule: chặn cứng cả shift ↔ shift (hai chiều); hết trùng thì lưu được', async () => {
    const e = setup();
    await e.ask('p-a', 'shift');
    await e.approve('a');
    await e.ask('p-b', 'shift');
    await e.approve('b');
    assert.equal((await e.putSchedule('p-a', true, [{ weekday: 1, slots: ['07:00', '08:30'] }])).status, 200);
    // B chọn trùng 08:30 thứ Hai → 409 kèm tên cơ sở kia, không lưu gì
    const blocked = await e.putSchedule('p-b', true, [{ weekday: 1, slots: ['08:30', '10:00'] }]);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, 'schedule_overlap');
    assert.deepEqual(blocked.body.data.conflicts.map((c) => [c.providerId, c.providerName, c.weekday, c.label, c.time]), [['p-a', 'Clinic A', 1, 'Thứ Hai', '08:30']]);
    assert.equal(blocked.body.data.conflictTotal, 1);
    assert.equal(e.state.vetSchedules.filter((r) => r.providerId === 'p-b').length, 0);
    // khung không giao thì lưu được
    assert.equal((await e.putSchedule('p-b', true, [{ weekday: 1, slots: ['10:00'] }])).status, 200);
    // chiều ngược lại: A không được lấn sang khung B đang giữ
    const back = await e.putSchedule('p-a', true, [{ weekday: 1, slots: ['07:00', '10:00'] }]);
    assert.equal(back.status, 409);
    assert.deepEqual(back.body.data.conflicts.map((c) => [c.providerName, c.time]), [['Clinic B', '10:00']]);
    // tắt bên kia trước rồi chọn ở đây
    assert.equal((await e.putSchedule('p-b', true, [{ weekday: 1, slots: [] }])).status, 200);
    assert.equal((await e.putSchedule('p-a', true, [{ weekday: 1, slots: ['07:00', '10:00'] }])).status, 200);
  });

  it('PUT /vet/schedule: dữ liệu cũ đã trùng — chỉ lưu được khi bản mới hết trùng (gỡ dần ở cơ sở đang sửa)', async () => {
    const e = setup();
    await e.ask('p-a', 'shift');
    await e.approve('a');
    await e.ask('p-b', 'shift');
    await e.approve('b');
    // dựng dữ liệu cũ trùng bằng cách ghi thẳng (API không còn tạo được)
    e.state.vetSchedules.push(
      { vetId: VET, providerId: 'p-a', weekday: 2, slotTime: '07:00' }, { vetId: VET, providerId: 'p-a', weekday: 2, slotTime: '08:30' },
      { vetId: VET, providerId: 'p-b', weekday: 2, slotTime: '07:00' }
    );
    const still = await e.putSchedule('p-b', true, [{ weekday: 2, slots: ['07:00'] }]);
    assert.equal(still.status, 409, 'giữ nguyên khung trùng vẫn bị chặn');
    assert.equal((await e.putSchedule('p-b', true, [{ weekday: 2, slots: ['10:00'] }])).status, 200, 'bỏ khung trùng thì lưu được');
  });
});

describe('Giai đoạn 1: toàn vẹn lịch đa cơ sở', () => {
  const monday = '2026-12-07';
  function hours(e, who, slots) {
    return e.api('PUT', '/provider/schedule', { custom: true, weekly: [{ weekday: 1, slots }] }, e.tok[who]);
  }
  async function twoSites(e) {
    assert.equal((await hours(e, 'a', ['07:00'])).status, 200);
    assert.equal((await e.ask('p-a', 'full_time')).status, 201);
    assert.equal((await e.approve('a')).status, 200);
    assert.equal((await e.ask('p-b', 'shift')).status, 201);
    assert.equal((await e.approve('b')).status, 200);
    assert.equal((await e.putSchedule('p-b', true, [{ weekday: 1, slots: ['14:00'] }])).status, 200);
  }
  it('cơ sở không được mở thêm giờ khiến bác sĩ trùng ca tại nơi khác', async () => {
    const e = setup();
    await twoSites(e);
    const r = await hours(e, 'a', ['07:00', '14:00']);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'schedule_overlap');
    assert.equal(e.state.providerSchedules.some(x => x.providerId === 'p-a' && x.slotTime === '14:00'), false);
    assert.equal((await hours(e, 'a', ['07:00', '08:30'])).status, 200);
  });
  it('ngoại lệ mở ngày cụ thể không được tạo trùng ca', async () => {
    const e = setup();
    await twoSites(e);
    const r = await e.api('POST', '/provider/days-off', { date: monday, mode: 'custom', slots: ['14:00'] }, e.tok.a);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'schedule_overlap');
    assert.equal(e.state.providerDaysOff.length, 0);
  });
  it('duyệt full_time phải kiểm tra ngày ngoại lệ kể cả khi mẫu tuần không trùng', async () => {
    const e = setup();
    assert.equal((await hours(e, 'a', ['07:00'])).status, 200);
    assert.equal((await e.api('POST', '/provider/days-off', { date: monday, mode: 'custom', slots: ['14:00'] }, e.tok.a)).status, 201);
    await e.ask('p-b', 'shift');
    await e.approve('b');
    assert.equal((await e.putSchedule('p-b', true, [{ weekday: 1, slots: ['14:00'] }])).status, 200);
    await e.ask('p-a', 'full_time');
    const r = await e.approve('a');
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'full_time_overlap_shift');
    assert.equal(r.body.data.conflicts[0].date, monday);
    assert.equal(e.link('p-a').status, 'pending');
  });
  it('không đóng khung tuần khi đã có lịch hẹn; hủy xong mới được đóng', async () => {
    const e = setup();
    await twoSites(e);
    const b = { id: 'pending-1', providerId: 'p-a', status: 'pending', date: monday, time: '07:00' };
    e.state.bookings.push(b);
    const r = await hours(e, 'a', []);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'schedule_affected_bookings');
    assert.equal(r.body.data.affectedTotal, 1);
    e.state.bookings.find(x => x.id === b.id).status = 'cancelled';
    assert.equal((await hours(e, 'a', [])).status, 200);
  });
  it('không rời/gỡ liên kết khi còn giữ lịch theo bác sĩ được đề nghị hoặc lịch cũ chưa xử lý', async () => {
    const e = setup();
    await twoSites(e);
    const b = { id: 'pending-2', providerId: 'p-b', status: 'pending', preferredVetId: VET, date: monday, time: '14:00' };
    e.state.bookings.push(b);
    const leave = () => e.api('POST', '/vet/facilities/p-b/leave', {}, e.tok.v);
    const remove = () => e.api('POST', `/provider/vet-links/${VET}/remove`, {}, e.tok.b);
    assert.equal((await leave()).body.code, 'has_active_bookings');
    assert.equal((await remove()).body.code, 'has_active_bookings');
    Object.assign(e.state.bookings.find(x => x.id === b.id), { status: 'confirmed', date: '2026-12-01', vetId: VET });
    assert.equal((await remove()).body.code, 'has_active_bookings');
    e.state.bookings.find(x => x.id === b.id).status = 'cancelled';
    assert.equal((await remove()).status, 200);
  });
});
