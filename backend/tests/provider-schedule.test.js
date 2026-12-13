'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestApp } = require('./helpers/harness');
const { TIME_SLOTS } = require('../src/utils/validators');
const { todayInTz, addDays, weekdayOf } = require('../src/utils/time');

async function setupEnv(clockFn) {
  const app = await startTestApp(clockFn ? { clock: clockFn } : {});
  const admin = await app.loginStaff('admin');

  const mkProvider = async (n) => {
    const email = `sched-p${n}@clinic.vn`;
    const reg = await app.call('POST', '/auth/register', {
      body: {
        role: 'provider', fullName: `Chủ ${n}`, email, phone: `09150000${n}0`, password: 'Password123!',
        orgName: `Cơ sở ${n}`, orgType: 'clinic', orgArea: 'Quận 1, TP.HCM', licenseNo: `GP-S${n}`, taxCode: `031234567${n}`
      }
    });
    assert.equal(reg.status, 201);
    assert.equal((await app.call('POST', `/admin/users/${reg.data.user.id}/approve`, { token: admin.token })).status, 200);
    const login = await app.call('POST', '/auth/login', { body: { identifier: email, password: 'Password123!' } });
    const token = login.data.token;
    const providerId = login.data.user.providerId;
    const svc = await app.call('POST', '/provider/services', {
      token,
      body: { name: `Khám ${n}`, category: 'medical', priceVnd: 150000, unit: 'lượt khám', slotCapacity: 1, durationMinutes: 90 }
    });
    assert.equal(svc.status, 201);
    return { token, userId: login.data.user.id, providerId, serviceId: svc.data.id };
  };

  const pA = await mkProvider(1);
  const pB = await mkProvider(2);

  const cEmail = 'sched-cust@pet.vn';
  await app.call('POST', '/auth/register', {
    body: { role: 'customer', fullName: 'Khách', email: cEmail, phone: '0915999000', password: 'Password123!' }
  });
  const cLogin = await app.call('POST', '/auth/login', { body: { identifier: cEmail, password: 'Password123!' } });
  const petRes = await app.call('POST', '/pets', {
    token: cLogin.data.token,
    body: app.validPet({ name: 'Milo' })
  });
  assert.equal(petRes.status, 201);

  return { app, admin, pA, pB, customer: { token: cLogin.data.token, petId: petRes.data.id } };
}

function nextWeekdayDate(fromYmd, targetWd) {
  for (let i = 1; i <= 14; i += 1) {
    const d = addDays(fromYmd, i);
    if (weekdayOf(d) === targetWd) return d;
  }
  throw new Error('Could not find target weekday');
}

test('Provider schedule & days off', async (t) => {
  await t.test('(a) mặc định chưa tùy chỉnh: GET trả đủ 7 ngày toàn khung, slots() mở hết', async () => {
    const { app, pA } = await setupEnv();
    try {
      const res = await app.call('GET', '/provider/schedule', { token: pA.token });
      assert.equal(res.status, 200);
      assert.equal(res.data.custom, false);
      assert.equal(res.data.weekly.length, 7);
      assert.deepEqual(res.data.weekly[0].slots, TIME_SLOTS);
      assert.deepEqual(res.data.daysOff, []);

      const tomorrow = addDays(todayInTz(app.clock.current, app.config.timezone), 1);
      const slotsRes = await app.call('GET', `/services/${pA.serviceId}/slots?date=${tomorrow}`);
      assert.equal(slotsRes.status, 200);
      assert.ok(slotsRes.data.every((s) => s.available === true && s.reason === null));
    } finally {
      await app.close();
    }
  });

  await t.test('(b) PUT custom: đóng chiều thứ Bảy -> slots closed, POST /bookings 409 slot_closed, khung sáng 201', async () => {
    const { app, pA, customer } = await setupEnv();
    try {
      const today = todayInTz(app.clock.current, app.config.timezone);
      const sat = nextWeekdayDate(today, 6);
      const morning = ['07:00', '08:30', '10:00'];

      const putRes = await app.call('PUT', '/provider/schedule', {
        token: pA.token,
        body: {
          custom: true,
          weekly: [
            { weekday: 1, slots: TIME_SLOTS },
            { weekday: 6, slots: morning }
          ]
        }
      });
      assert.equal(putRes.status, 200);
      assert.equal(putRes.data.custom, true);

      const slotsRes = await app.call('GET', `/services/${pA.serviceId}/slots?date=${sat}`);
      assert.equal(slotsRes.status, 200);
      const slot14 = slotsRes.data.find((s) => s.time === '14:00');
      assert.equal(slot14.available, false);
      assert.equal(slot14.reason, 'closed');

      const badBk = await app.call('POST', '/bookings', {
        token: customer.token,
        body: { petId: customer.petId, serviceId: pA.serviceId, date: sat, time: '14:00' }
      });
      assert.equal(badBk.status, 409);
      assert.equal(badBk.body.code, 'slot_closed');
      assert.ok(badBk.body.errors?.time);

      const okBk = await app.call('POST', '/bookings', {
        token: customer.token,
        body: { petId: customer.petId, serviceId: pA.serviceId, date: sat, time: '07:00' }
      });
      assert.equal(okBk.status, 201);
    } finally {
      await app.close();
    }
  });

  await t.test('(c) thứ không có dòng trong custom = đóng cả ngày', async () => {
    const { app, pA } = await setupEnv();
    try {
      const today = todayInTz(app.clock.current, app.config.timezone);
      const sun = nextWeekdayDate(today, 7);
      await app.call('PUT', '/provider/schedule', {
        token: pA.token,
        body: { custom: true, weekly: [{ weekday: 1, slots: ['07:00'] }] }
      });
      const slotsRes = await app.call('GET', `/services/${pA.serviceId}/slots?date=${sun}`);
      assert.equal(slotsRes.status, 200);
      assert.ok(slotsRes.data.every((s) => s.available === false && s.reason === 'closed'));
    } finally {
      await app.close();
    }
  });

  await t.test('(d) custom=true với tất cả slots rỗng (đóng cửa hoàn toàn)', async () => {
    const { app, pA } = await setupEnv();
    try {
      const putRes = await app.call('PUT', '/provider/schedule', {
        token: pA.token,
        body: { custom: true, weekly: [] }
      });
      assert.equal(putRes.status, 200);
      assert.ok(putRes.data.weekly.every((d) => d.slots.length === 0));
    } finally {
      await app.close();
    }
  });

  await t.test('(e) ngày nghỉ: reason day_off, đặt lịch 409; xóa ngày nghỉ thì mở lại', async () => {
    const { app, pA, customer } = await setupEnv();
    try {
      const today = todayInTz(app.clock.current, app.config.timezone);
      const offDate = addDays(today, 2);
      const addRes = await app.call('POST', '/provider/days-off', {
        token: pA.token,
        body: { date: offDate, reason: 'Bảo trì' }
      });
      assert.equal(addRes.status, 201);
      const dayOffId = addRes.data.dayOff.id;

      const slots1 = await app.call('GET', `/services/${pA.serviceId}/slots?date=${offDate}`);
      assert.ok(slots1.data.every((s) => s.available === false && s.reason === 'day_off'));

      const bk1 = await app.call('POST', '/bookings', {
        token: customer.token,
        body: { petId: customer.petId, serviceId: pA.serviceId, date: offDate, time: '07:00' }
      });
      assert.equal(bk1.status, 409);
      assert.equal(bk1.body.code, 'slot_closed');

      const delRes = await app.call('DELETE', `/provider/days-off/${dayOffId}`, { token: pA.token });
      assert.equal(delRes.status, 200);

      const slots2 = await app.call('GET', `/services/${pA.serviceId}/slots?date=${offDate}`);
      assert.ok(slots2.data.every((s) => s.available === true && s.reason === null));
    } finally {
      await app.close();
    }
  });

  await t.test('(f) affectedBookings đếm đúng pending+confirmed, bỏ cancelled; lịch đã có KHÔNG bị đổi trạng thái', async () => {
    const { app, pA, customer } = await setupEnv();
    try {
      const today = todayInTz(app.clock.current, app.config.timezone);
      const targetDate = addDays(today, 3);
      const b1 = await app.call('POST', '/bookings', {
        token: customer.token,
        body: { petId: customer.petId, serviceId: pA.serviceId, date: targetDate, time: '07:00' }
      });
      const b2 = await app.call('POST', '/bookings', {
        token: customer.token,
        body: { petId: customer.petId, serviceId: pA.serviceId, date: targetDate, time: '08:30' }
      });
      const b3 = await app.call('POST', '/bookings', {
        token: customer.token,
        body: { petId: customer.petId, serviceId: pA.serviceId, date: targetDate, time: '10:00' }
      });
      assert.equal(b1.status, 201);
      assert.equal(b2.status, 201);
      assert.equal(b3.status, 201);

      await app.call('PATCH', `/bookings/${b2.data.id}/confirm`, { token: pA.token });
      await app.call('PATCH', `/bookings/${b3.data.id}/cancel`, { token: customer.token, body: { reason: 'Đổi ý' } });

      const addRes = await app.call('POST', '/provider/days-off', {
        token: pA.token,
        body: { date: targetDate, reason: 'Nghỉ lễ' }
      });
      assert.equal(addRes.status, 201);
      assert.equal(addRes.data.affectedBookings, 2);

      const listRes = await app.call('GET', '/provider/bookings', { token: pA.token });
      assert.equal(listRes.status, 200);
      const rows = Array.isArray(listRes.data) ? listRes.data : listRes.data.items;
      const statuses = new Map(rows.map((x) => [x.id, x.status]));
      assert.equal(statuses.get(b1.data.id), 'pending');
      assert.equal(statuses.get(b2.data.id), 'confirmed');
      assert.equal(statuses.get(b3.data.id), 'cancelled');
    } finally {
      await app.close();
    }
  });

  await t.test('(g) validate: weekday lạ/trùng, slot lạ/trùng, ngày quá khứ, quá 365 ngày, reason 201, trùng ngày 409, vượt giới hạn 409', async () => {
    const { app, pA } = await setupEnv();
    try {
      const today = todayInTz(app.clock.current, app.config.timezone);

      const badWd = await app.call('PUT', '/provider/schedule', {
        token: pA.token,
        body: { custom: true, weekly: [{ weekday: 8, slots: ['07:00'] }] }
      });
      assert.equal(badWd.status, 422);

      const dupWd = await app.call('PUT', '/provider/schedule', {
        token: pA.token,
        body: { custom: true, weekly: [{ weekday: 1, slots: ['07:00'] }, { weekday: 1, slots: ['08:30'] }] }
      });
      assert.equal(dupWd.status, 422);

      const badSlot = await app.call('PUT', '/provider/schedule', {
        token: pA.token,
        body: { custom: true, weekly: [{ weekday: 1, slots: ['99:99'] }] }
      });
      assert.equal(badSlot.status, 422);

      const dupSlot = await app.call('PUT', '/provider/schedule', {
        token: pA.token,
        body: { custom: true, weekly: [{ weekday: 1, slots: ['07:00', '07:00'] }] }
      });
      assert.equal(dupSlot.status, 422);

      const pastRes = await app.call('POST', '/provider/days-off', {
        token: pA.token,
        body: { date: addDays(today, -1) }
      });
      assert.equal(pastRes.status, 422);

      const farRes = await app.call('POST', '/provider/days-off', {
        token: pA.token,
        body: { date: addDays(today, 366) }
      });
      assert.equal(farRes.status, 422);

      const longReason = await app.call('POST', '/provider/days-off', {
        token: pA.token,
        body: { date: addDays(today, 1), reason: 'a'.repeat(201) }
      });
      assert.equal(longReason.status, 422);

      const d1 = addDays(today, 5);
      assert.equal((await app.call('POST', '/provider/days-off', { token: pA.token, body: { date: d1 } })).status, 201);
      const dupDay = await app.call('POST', '/provider/days-off', { token: pA.token, body: { date: d1 } });
      assert.equal(dupDay.status, 409);

      for (let i = 10; i < 209; i += 1) {
        const r = await app.call('POST', '/provider/days-off', { token: pA.token, body: { date: addDays(today, i) } });
        assert.equal(r.status, 201);
      }
      const overLimit = await app.call('POST', '/provider/days-off', { token: pA.token, body: { date: addDays(today, 220) } });
      assert.equal(overLimit.status, 409);
      assert.equal(overLimit.body.code, 'limit_reached');
    } finally {
      await app.close();
    }
  });

  await t.test('(h) cô lập: provider A không xóa được ngày nghỉ của B (404), lịch của A không ảnh hưởng B', async () => {
    const { app, pA, pB } = await setupEnv();
    try {
      const today = todayInTz(app.clock.current, app.config.timezone);
      const d = addDays(today, 4);
      const bOff = await app.call('POST', '/provider/days-off', { token: pB.token, body: { date: d } });
      assert.equal(bOff.status, 201);

      const delByA = await app.call('DELETE', `/provider/days-off/${bOff.data.dayOff.id}`, { token: pA.token });
      assert.equal(delByA.status, 404);

      await app.call('PUT', '/provider/schedule', { token: pA.token, body: { custom: true, weekly: [] } });
      const slotsB = await app.call('GET', `/services/${pB.serviceId}/slots?date=${addDays(today, 1)}`);
      assert.ok(slotsB.data.every((s) => s.available === true));
    } finally {
      await app.close();
    }
  });

  await t.test('(i) phân quyền: customer/admin -> 403, chưa đăng nhập -> 401, cơ sở bị khóa -> facility_inactive', async () => {
    const { app, admin, pA, customer } = await setupEnv();
    try {
      assert.equal((await app.call('GET', '/provider/schedule')).status, 401);
      assert.equal((await app.call('GET', '/provider/schedule', { token: customer.token })).status, 403);
      assert.equal((await app.call('GET', '/provider/schedule', { token: admin.token })).status, 403);

      // Vet mới tạo (mustChangePassword=true) -> 403 must_change_password; sau khi đổi mật khẩu vẫn 403 (không có quyền provider).
      const vetCreated = await app.call('POST', '/provider/vets', {
        token: pA.token,
        body: { fullName: 'BS Lịch', email: 'vet-sched@test.local', phone: '0909888777' }
      });
      assert.equal(vetCreated.status, 201);
      const vetPendingLogin = await app.call('POST', '/auth/login', {
        body: { identifier: 'vet-sched@test.local', password: vetCreated.data.tempPassword }
      });
      assert.equal(vetPendingLogin.status, 200);
      const vetPendingToken = vetPendingLogin.data.token;
      for (const [method, urlPath, body] of [
        ['GET', '/provider/schedule'],
        ['PUT', '/provider/schedule', { custom: false }],
        ['POST', '/provider/days-off', { date: addDays(todayInTz(app.clock.current, app.config.timezone), 2) }],
        ['DELETE', '/provider/days-off/nonexistent-id']
      ]) {
        const r = await app.call(method, urlPath, { token: vetPendingToken, body });
        assert.equal(r.status, 403);
        assert.equal(r.body.code, 'must_change_password');
      }

      const vetChg = await app.call('POST', '/auth/change-password', {
        token: vetPendingToken,
        body: { currentPassword: vetCreated.data.tempPassword, newPassword: 'VetNewPassword1!' }
      });
      assert.equal(vetChg.status, 200);
      const vetLogin = await app.call('POST', '/auth/login', {
        body: { identifier: 'vet-sched@test.local', password: 'VetNewPassword1!' }
      });
      assert.equal(vetLogin.status, 200);
      const vetToken = vetLogin.data.token;
      for (const [method, urlPath, body] of [
        ['GET', '/provider/schedule'],
        ['PUT', '/provider/schedule', { custom: false }],
        ['POST', '/provider/days-off', { date: addDays(todayInTz(app.clock.current, app.config.timezone), 2) }],
        ['DELETE', '/provider/days-off/nonexistent-id']
      ]) {
        const r = await app.call(method, urlPath, { token: vetToken, body });
        assert.equal(r.status, 403);
      }

      // Khóa cơ sở nhưng giữ tài khoản active để request vượt qua authenticate và chạm cổng cơ sở.
      app.testHelpers.state.providers.find((p) => p.id === pA.providerId).isActive = false;
      const lockedPut = await app.call('PUT', '/provider/schedule', { token: pA.token, body: { custom: false } });
      assert.equal(lockedPut.status, 403);
      assert.equal(lockedPut.body.code, 'facility_inactive');
      const lockedDay = await app.call('POST', '/provider/days-off', { token: pA.token, body: { date: addDays(todayInTz(app.clock.current, app.config.timezone), 2) } });
      assert.equal(lockedDay.status, 403);
      assert.equal(lockedDay.body.code, 'facility_inactive');

      // Tài khoản bị admin khóa thì bị chặn ngay ở bước xác thực (mã 'disabled'), không tới cổng cơ sở.
      const adminCtl = await app.call('POST', `/admin/users/${pA.userId}/disable`, { token: admin.token });
      assert.equal(adminCtl.status, 200);
      assert.equal((await app.call('GET', '/provider/schedule', { token: pA.token })).status, 403);
    } finally {
      await app.close();
    }
  });

  await t.test('(j) ngày theo APP_TIMEZONE ở biên (date >= hôm nay của múi giờ cấu hình)', async () => {
    // 2026-12-07T18:00:00Z = 2026-12-08T01:00:00+07:00 in Asia/Ho_Chi_Minh
    const { app, pA } = await setupEnv(() => new Date('2026-12-07T18:00:00.000Z'));
    try {
      const resOld = await app.call('POST', '/provider/days-off', {
        token: pA.token,
        body: { date: '2026-12-07' }
      });
      assert.equal(resOld.status, 422);

      const resToday = await app.call('POST', '/provider/days-off', {
        token: pA.token,
        body: { date: '2026-12-08' }
      });
      assert.equal(resToday.status, 201);
    } finally {
      await app.close();
    }
  });

  await t.test('(k) reason của slots() đúng thứ tự ưu tiên day_off > closed > past > full', async () => {
    const { app, pA, customer } = await setupEnv(() => new Date('2026-12-07T03:00:00.000Z')); // 10:00+07:00
    try {
      const today = '2026-12-07'; // Monday (weekday 1)
      await app.call('POST', '/bookings', {
        token: customer.token,
        body: { petId: customer.petId, serviceId: pA.serviceId, date: today, time: '14:00' }
      });
      await app.call('PUT', '/provider/schedule', {
        token: pA.token,
        body: { custom: true, weekly: [{ weekday: 1, slots: ['07:00', '14:00', '15:30'] }] }
      });

      const slots1 = await app.call('GET', `/services/${pA.serviceId}/slots?date=${today}`);
      const byTime1 = new Map(slots1.data.map((s) => [s.time, s]));
      assert.equal(byTime1.get('07:00').reason, 'past');
      assert.equal(byTime1.get('14:00').reason, 'full');
      assert.equal(byTime1.get('17:00').reason, 'closed');
      assert.equal(byTime1.get('15:30').reason, null);

      await app.call('POST', '/provider/days-off', {
        token: pA.token,
        body: { date: today, reason: 'Đóng đột xuất' }
      });
      const slots2 = await app.call('GET', `/services/${pA.serviceId}/slots?date=${today}`);
      assert.ok(slots2.data.every((s) => s.reason === 'day_off'));
    } finally {
      await app.close();
    }
  });

  await t.test('(l) audit: có schedule_updated/day_off_added/day_off_removed, Detail là chuỗi, không chứa reason tự do', async () => {
    const { app, pA } = await setupEnv();
    try {
      const today = todayInTz(app.clock.current, app.config.timezone);
      const d = addDays(today, 2);
      await app.call('PUT', '/provider/schedule', { token: pA.token, body: { custom: false } });
      const off = await app.call('POST', '/provider/days-off', {
        token: pA.token,
        body: { date: d, reason: 'SECRET_FREE_TEXT_REASON' }
      });
      await app.call('DELETE', `/provider/days-off/${off.data.dayOff.id}`, { token: pA.token });

      const logs = app.testHelpers.state.auditLogs;
      const actions = logs.map((l) => l.action);
      assert.ok(actions.includes('schedule_updated'));
      assert.ok(actions.includes('day_off_added'));
      assert.ok(actions.includes('day_off_removed'));
      for (const l of logs) {
        if (l.detail !== null) assert.equal(typeof l.detail, 'string');
        assert.ok(!String(l.detail || '').includes('SECRET_FREE_TEXT_REASON'));
      }
    } finally {
      await app.close();
    }
  });
});
