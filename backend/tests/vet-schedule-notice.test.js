'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestApp, request, makeToken } = require('./helpers/test-harness');
const { loadConfig } = require('../src/config');
const { addDays, weekdayOf } = require('../src/utils/time');
const { TIME_SLOTS } = require('../src/utils/validators');

const PROVIDER_ID = 'prv_hcm_01';
const VET_ID = '33333333-3333-4333-8333-333333333301';

/**
 * Dựng app + seed 1 cơ sở, 1 bác sĩ active có liên kết `active` (lịch mặc định theo cơ sở).
 * Cấu hình đi qua biến môi trường (APP_TIMEZONE, VET_SCHEDULE_NOTICE_DAYS) để đi đúng đường loadConfig.
 */
function setupVetEnv({ clockDate = new Date('2026-06-01T02:00:00Z'), timezone = 'Asia/Ho_Chi_Minh', vetScheduleNoticeDays = 7 } = {}) {
  const { app, state, models, config } = createTestApp({
    clock: () => clockDate,
    env: { APP_TIMEZONE: timezone, VET_SCHEDULE_NOTICE_DAYS: String(vetScheduleNoticeDays) }
  });
  state.providers.push({ id: PROVIDER_ID, name: 'PetCare HCM 01', isActive: true, isSample: false });
  const vet = { id: VET_ID, role: 'vet', providerId: PROVIDER_ID, status: 'active', fullName: 'BS Notice' };
  state.users.push(vet);
  state.vetFacilities.push({
    vetId: VET_ID, providerId: PROVIDER_ID, status: 'active', workMode: 'shift', scheduleCustom: false,
    requestedAt: '2026-05-01T00:00:00.000Z', decidedAt: '2026-05-01T00:00:00.000Z'
  });
  const token = makeToken(vet, config);
  return { app, state, models, vetId: VET_ID, token };
}

/** Gọi PUT /vet/schedule theo chữ ký request(app, method, path, body, token). */
function putSchedule(app, token, body) {
  return request(app, 'PUT', '/api/v1/vet/schedule', body, token);
}

function makeFullCustomWeeklyExcluding(excludeWeekday, excludeSlot) {
  const allSlots = [...TIME_SLOTS];
  const weekly = [];
  for (let wd = 1; wd <= 7; wd += 1) {
    weekly.push({
      weekday: wd,
      slots: wd === excludeWeekday ? allSlots.filter((s) => s !== excludeSlot) : [...allSlots]
    });
  }
  return weekly;
}

test('config: VET_SCHEDULE_NOTICE_DAYS mặc định 7, đổi hợp lệ, ngoài biên báo lỗi', () => {
  const def = loadConfig({ NODE_ENV: 'development' });
  assert.equal(def.vetScheduleNoticeDays, 7);

  const custom = loadConfig({ NODE_ENV: 'development', VET_SCHEDULE_NOTICE_DAYS: '14' });
  assert.equal(custom.vetScheduleNoticeDays, 14);

  for (const bad of ['0', '61', '-1', 'abc', '7.5']) {
    assert.throws(
      () => loadConfig({ NODE_ENV: 'development', VET_SCHEDULE_NOTICE_DAYS: bad }),
      /VET_SCHEDULE_NOTICE_DAYS/
    );
  }
});

test('PUT /vet/schedule: chặn 409 schedule_notice_7_days khi có lịch trong <= N ngày và không lưu DB', async () => {
  const { app, state, token, vetId } = setupVetEnv();
  const targetDate = addDays('2026-06-01', 3);
  const wd = weekdayOf(targetDate);

  state.bookings.push({
    id: 'bk-notice-1',
    customerId: 'u-cust-1',
    providerId: 'prv_hcm_01',
    serviceId: 'svc-1',
    vetId,
    preferredVetId: null,
    petName: 'Miu',
    date: targetDate,
    time: '07:00',
    status: 'confirmed'
  });

  const res = await putSchedule(app, token, { providerId: 'prv_hcm_01', custom: true, weekly: makeFullCustomWeeklyExcluding(wd, '07:00') });

  assert.equal(res.status, 409);
  assert.equal(res.body.code, 'schedule_notice_7_days');
  assert.equal(res.body.data.lockedTotal, 1);
  assert.deepEqual(res.body.data.lockedBookings, [{ date: targetDate, time: '07:00', petName: 'Miu' }]);

  const vf = state.vetFacilities.find((x) => x.vetId === vetId && x.providerId === 'prv_hcm_01');
  assert.equal(vf.scheduleCustom, false);
});

test('PUT /vet/schedule: > N ngày yêu cầu confirmAffected:true, thành công trả số + audit sạch', async () => {
  const { app, state, token, vetId } = setupVetEnv();
  const targetDate = addDays('2026-06-01', 12);
  const wd = weekdayOf(targetDate);

  state.bookings.push({
    id: 'bk-notice-2',
    customerId: 'u-cust-1',
    providerId: 'prv_hcm_01',
    serviceId: 'svc-1',
    vetId: null,
    preferredVetId: vetId,
    petName: 'Bông',
    date: targetDate,
    time: '08:30',
    status: 'pending'
  });

  const body = { providerId: 'prv_hcm_01', custom: true, weekly: makeFullCustomWeeklyExcluding(wd, '08:30') };
  const res409 = await putSchedule(app, token, body);
  assert.equal(res409.status, 409);
  assert.equal(res409.body.code, 'schedule_affected_confirm');
  assert.equal(res409.body.data.affectedTotal, 1);
  assert.deepEqual(res409.body.data.affectedBookings, [{ date: targetDate, time: '08:30', petName: 'Bông' }]);

  const res200 = await putSchedule(app, token, { ...body, confirmAffected: true });
  assert.equal(res200.status, 200);
  assert.equal(res200.body.data.affectedBookings, 1);
  assert.equal(res200.body.data.affectedTotal, 1);

  const audit = state.auditLogs.find((a) => a.action === 'vet_schedule_update');
  assert.ok(audit);
  assert.ok(audit.detail.length <= 500);
  assert.equal(audit.detail.includes('Bông'), false);
  assert.equal(audit.detail.includes(targetDate), false);
  assert.deepEqual(JSON.parse(audit.detail), { providerId: 'prv_hcm_01', affectedCount: 1 });
});

test('PUT /vet/schedule: biên 7/8 ngày và múi giờ APP_TIMEZONE', async () => {
  // 2026-06-01T20:00:00Z -> Asia/Ho_Chi_Minh là 2026-06-02 03:00; America/New_York là 2026-06-01 16:00
  const instant = new Date('2026-06-01T20:00:00Z');
  const bookingDate = '2026-06-09'; // +7 ngày từ 2026-06-02 (VN), +8 ngày từ 2026-06-01 (NY)
  const wd = weekdayOf(bookingDate);

  const vn = setupVetEnv({ clockDate: instant, timezone: 'Asia/Ho_Chi_Minh' });
  vn.state.bookings.push({
    id: 'bk-tz-vn', customerId: 'u-cust-1', providerId: 'prv_hcm_01', serviceId: 'svc-1',
    vetId: vn.vetId, preferredVetId: null, petName: 'Cún', date: bookingDate, time: '10:00', status: 'confirmed'
  });
  const resVn = await putSchedule(vn.app, vn.token, { providerId: 'prv_hcm_01', custom: true, weekly: makeFullCustomWeeklyExcluding(wd, '10:00') });
  assert.equal(resVn.status, 409);
  assert.equal(resVn.body.code, 'schedule_notice_7_days');

  const ny = setupVetEnv({ clockDate: instant, timezone: 'America/New_York' });
  ny.state.bookings.push({
    id: 'bk-tz-ny', customerId: 'u-cust-1', providerId: 'prv_hcm_01', serviceId: 'svc-1',
    vetId: ny.vetId, preferredVetId: null, petName: 'Cún', date: bookingDate, time: '10:00', status: 'confirmed'
  });
  const resNy = await putSchedule(ny.app, ny.token, { providerId: 'prv_hcm_01', custom: true, weekly: makeFullCustomWeeklyExcluding(wd, '10:00') });
  assert.equal(resNy.status, 409);
  assert.equal(resNy.body.code, 'schedule_affected_confirm');
});

test('PUT /vet/schedule: giới hạn 20 dòng + tổng, bỏ qua lịch đã qua giờ/cancelled/cơ sở khác, 422 confirmAffected', async () => {
  // 2026-06-01T03:00:00Z = 10:00 Asia/Ho_Chi_Minh
  const { app, state, token, vetId } = setupVetEnv({ clockDate: new Date('2026-06-01T03:00:00Z') });
  const targetDate = addDays('2026-06-01', 2);
  const wd = weekdayOf(targetDate);

  // Hôm nay đã qua giờ (08:30 < 10:00) & cancelled & cơ sở khác -> không tính
  state.bookings.push(
    { id: 'bk-past', customerId: 'u1', providerId: 'prv_hcm_01', serviceId: 's1', vetId, preferredVetId: null, petName: 'Past', date: '2026-06-01', time: '08:30', status: 'confirmed' },
    { id: 'bk-cancel', customerId: 'u1', providerId: 'prv_hcm_01', serviceId: 's1', vetId, preferredVetId: null, petName: 'Can', date: targetDate, time: '07:00', status: 'cancelled' },
    { id: 'bk-other', customerId: 'u1', providerId: 'prv_other', serviceId: 's1', vetId, preferredVetId: null, petName: 'Oth', date: targetDate, time: '07:00', status: 'confirmed' }
  );

  // 25 lịch hợp lệ trong 7 ngày -> trả tối đa 20 dòng, lockedTotal = 25
  for (let i = 0; i < 25; i += 1) {
    state.bookings.push({
      id: `bk-many-${i}`,
      customerId: 'u1',
      providerId: 'prv_hcm_01',
      serviceId: 's1',
      vetId,
      preferredVetId: null,
      petName: `Pet${i}`,
      date: targetDate,
      time: '07:00',
      status: 'confirmed'
    });
  }

  const res422 = await putSchedule(app, token, { providerId: 'prv_hcm_01', custom: false, confirmAffected: 'yes' });
  assert.equal(res422.status, 422);
  assert.ok(res422.body.errors.confirmAffected);

  const res = await putSchedule(app, token, { providerId: 'prv_hcm_01', custom: true, weekly: makeFullCustomWeeklyExcluding(wd, '07:00') });
  assert.equal(res.status, 409);
  assert.equal(res.body.code, 'schedule_notice_7_days');
  assert.equal(res.body.data.lockedTotal, 25);
  assert.equal(res.body.data.lockedBookings.length, 20);
});

test('PUT /vet/schedule: phát sinh lịch trong 7 ngày giữa 2 lần đọc trong transaction -> ném schedule_notice_7_days', async () => {
  const { app, state, models, token, vetId } = setupVetEnv();
  const targetDate = addDays('2026-06-01', 2);
  const wd = weekdayOf(targetDate);

  const origList = models.vetSchedule.listAffectedBookingsForSchedule;
  let calls = 0;
  models.vetSchedule.listAffectedBookingsForSchedule = async (...args) => {
    calls += 1;
    if (calls === 2) {
      state.bookings.push({
        id: 'bk-race',
        customerId: 'u1',
        providerId: 'prv_hcm_01',
        serviceId: 's1',
        vetId,
        preferredVetId: null,
        petName: 'RacePet',
        date: targetDate,
        time: '07:00',
        status: 'confirmed'
      });
    }
    return origList(...args);
  };

  const res = await putSchedule(app, token, { providerId: 'prv_hcm_01', custom: true, weekly: makeFullCustomWeeklyExcluding(wd, '07:00') });
  assert.equal(res.status, 409);
  assert.equal(res.body.code, 'schedule_notice_7_days');
  assert.equal(calls, 2);

  // Transaction phải rollback: lịch đã ghi ở bước giữa không được còn lại, không có audit.
  const vf = state.vetFacilities.find((x) => x.vetId === vetId && x.providerId === 'prv_hcm_01');
  assert.equal(vf.scheduleCustom, false);
  assert.equal(state.vetSchedules.filter((x) => x.vetId === vetId).length, 0);
  assert.equal(state.auditLogs.some((a) => a.action === 'vet_schedule_update'), false);
});
