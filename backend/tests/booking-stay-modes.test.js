'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startTestApp } = require('./helpers/harness');
const {
  isHourlyHotel,
  hourlyEndTime,
  hourlyStayFits,
  hasHourlyPetOverlap,
  validateStay,
  validateStayHours
} = require('../src/utils/booking-stay');

const FRONTEND = path.resolve(__dirname, '..', '..', 'frontend');

test('booking-stay utils: phân biệt lưu trú theo giờ và qua đêm', () => {
  assert.equal(isHourlyHotel('hotel', 'giờ'), true);
  assert.equal(isHourlyHotel('hotel', '1 giờ'), true);
  assert.equal(isHourlyHotel('hotel', 'lượt/giờ'), true);
  assert.equal(isHourlyHotel('hotel', 'hour'), true);
  assert.equal(isHourlyHotel('hotel', 'đêm'), false);
  assert.equal(isHourlyHotel('hotel', 'ngày'), false);
  assert.equal(isHourlyHotel('hotel', 'phòng/đêm'), false);
  assert.equal(isHourlyHotel('grooming', 'giờ'), false);

  assert.equal(hourlyEndTime('07:00', 5), '12:00');
  assert.equal(hourlyEndTime('17:00', 5), '22:00');
  assert.equal(hourlyEndTime('17:00', 6), '23:00');
  assert.equal(hourlyEndTime('17:00', 7), null);

  // Capacity 1: [07:00, 12:00) chặn 08:30 và 10:00, cho phép 14:00
  const booked = [{ time: '07:00', stayHours: 5 }];
  assert.equal(hourlyStayFits(booked, '08:30', 2, 1), false);
  assert.equal(hourlyStayFits(booked, '10:00', 3, 1), false);
  assert.equal(hourlyStayFits(booked, '14:00', 5, 1), true);
  // Capacity 2: cho phép thêm 1 bé trong [08:30, 12:30) nhưng bé thứ 3 trùng [10:00, 12:00) bị chặn
  const two = [{ time: '07:00', stayHours: 5 }, { time: '08:30', stayHours: 4 }];
  assert.equal(hourlyStayFits(two, '10:00', 2, 2), false);
  assert.equal(hourlyStayFits(two, '14:00', 2, 2), true);

  // Pet overlap
  assert.equal(hasHourlyPetOverlap([{ time: '07:00', stayHours: 5 }], '10:00', null), true);
  assert.equal(hasHourlyPetOverlap([{ time: '07:00', stayHours: 5 }], '14:00', null), false);
  assert.equal(hasHourlyPetOverlap([{ time: '10:00', stayHours: null }], '07:00', 5), true);
  assert.equal(hasHourlyPetOverlap([{ time: '14:00', stayHours: null }], '07:00', 5), false);

  // Validate separation
  assert.equal(validateStay('hotel', '2026-06-15', null, true, 'giờ'), null);
  assert.throws(() => validateStay('hotel', '2026-06-15', '2026-06-16', true, 'giờ'));
  assert.equal(validateStayHours('hotel', 'giờ', '07:00', 5, true), 5);
  assert.throws(() => validateStayHours('hotel', 'giờ', '17:00', 8, true));
  assert.throws(() => validateStayHours('hotel', 'đêm', '07:00', 5, true));
});

test('API: 2 chế độ lưu trú (theo giờ trong ngày vs qua đêm) hoạt động tách biệt', async (t) => {
  const app = await startTestApp({
    now: '2026-06-10T03:00:00Z',
    env: { BOOKING_REQUIRE_STAY_DATES: 'true' }
  });
  t.after(app.close);
  const { state } = app.testHelpers;
  state.providers.push({ id: 'p-hotel', name: 'Khách sạn BB', area: 'Q1', type: 'hotel', isActive: true, isSample: false });
  state.services.push(
    { id: 'hotel-hour', providerId: 'p-hotel', category: 'hotel', categoryLabel: 'Lưu trú', name: 'Trông bé theo giờ', durationMinutes: 30, slotCapacity: 1, priceVnd: 40000, unit: 'giờ', active: true, isSample: false },
    { id: 'hotel-night', providerId: 'p-hotel', category: 'hotel', categoryLabel: 'Lưu trú', name: 'Lưu trú qua đêm', durationMinutes: 30, slotCapacity: 1, priceVnd: 150000, unit: 'đêm', active: true, isSample: false },
    { id: 'spa-day', providerId: 'p-hotel', category: 'grooming', categoryLabel: 'Spa', name: 'Tắm gội', durationMinutes: 30, slotCapacity: 2, priceVnd: 120000, unit: 'lượt', active: true, isSample: false }
  );

  const customer = await app.registerCustomer();
  const pet1 = await app.createPet(customer.token, { name: 'Mướp' });
  const pet2 = await app.createPet(customer.token, { name: 'Bơ' });
  const day = '2026-06-15';

  // 1. Lưu trú theo giờ: thiếu stayHours -> 422; truyền checkoutDate -> 422; quá 23:59 -> 422
  assert.equal((await app.call('POST', '/bookings', {
    token: customer.token,
    body: { petId: pet1.id, serviceId: 'hotel-hour', date: day, time: '07:00', healthDeclaration: true }
  })).status, 422);

  assert.equal((await app.call('POST', '/bookings', {
    token: customer.token,
    body: { petId: pet1.id, serviceId: 'hotel-hour', date: day, time: '07:00', checkoutDate: '2026-06-16', stayHours: 5, healthDeclaration: true }
  })).status, 422);

  assert.equal((await app.call('POST', '/bookings', {
    token: customer.token,
    body: { petId: pet1.id, serviceId: 'hotel-hour', date: day, time: '17:00', stayHours: 8, healthDeclaration: true }
  })).status, 422);

  // 2. Đặt thành công 5 giờ trong ngày (07:00 -> 12:00), tổng tiền = 40.000 x 5 = 200.000đ
  const created = await app.call('POST', '/bookings', {
    token: customer.token,
    body: { petId: pet1.id, serviceId: 'hotel-hour', date: day, time: '07:00', stayHours: 5, healthDeclaration: true }
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.data.stayHours, 5);
  assert.equal(created.data.checkoutDate, undefined);
  assert.equal(created.data.priceVnd, 200000);

  // 3. Slots API phản ánh công suất chồng lấn theo giờ và vượt quá cuối ngày
  const slots5h = await app.call('GET', `/services/hotel-hour/slots?date=${day}&stayHours=5`);
  assert.equal(slots5h.status, 200);
  const byTime5 = Object.fromEntries(slots5h.data.map((x) => [x.time, x]));
  assert.equal(byTime5['07:00'].available, false);
  assert.equal(byTime5['07:00'].reason, 'full');
  assert.equal(byTime5['08:30'].available, false);
  assert.equal(byTime5['08:30'].reason, 'full');
  assert.equal(byTime5['10:00'].available, false);
  assert.equal(byTime5['10:00'].reason, 'full');
  assert.equal(byTime5['14:00'].available, true);
  assert.equal(byTime5['17:00'].available, true);

  const slots8h = await app.call('GET', `/services/hotel-hour/slots?date=${day}&stayHours=8`);
  const byTime8 = Object.fromEntries(slots8h.data.map((x) => [x.time, x]));
  assert.equal(byTime8['17:00'].available, false);
  assert.equal(byTime8['17:00'].reason, 'stay_overflow');

  // 4. Bé khác đặt chồng khoảng 07:00–12:00 -> 409 full; đặt chiều 14:00 (3 giờ) -> 201 (120.000đ)
  assert.equal((await app.call('POST', '/bookings', {
    token: customer.token,
    body: { petId: pet2.id, serviceId: 'hotel-hour', date: day, time: '10:00', stayHours: 2, healthDeclaration: true }
  })).status, 409);

  const afternoon = await app.call('POST', '/bookings', {
    token: customer.token,
    body: { petId: pet2.id, serviceId: 'hotel-hour', date: day, time: '14:00', stayHours: 3, healthDeclaration: true }
  });
  assert.equal(afternoon.status, 201, JSON.stringify(afternoon.body));
  assert.equal(afternoon.data.priceVnd, 120000);
  assert.equal(afternoon.data.stayHours, 3);

  // 5. Thú đang gửi vẫn đặt được dịch vụ khác TẠI CÙNG cơ sở (10:00 và 14:00)
  assert.equal((await app.call('POST', '/bookings', {
    token: customer.token,
    body: { petId: pet1.id, serviceId: 'spa-day', date: day, time: '10:00', healthDeclaration: true }
  })).status, 201);
  assert.equal((await app.call('POST', '/bookings', {
    token: customer.token,
    body: { petId: pet1.id, serviceId: 'spa-day', date: day, time: '14:00', healthDeclaration: true }
  })).status, 201);

  // 6. Đổi lịch lưu trú theo giờ sang ngày hôm sau với 4 giờ -> tổng tiền cập nhật 160.000đ
  const resch = await app.call('POST', `/bookings/${created.data.id}/reschedule`, {
    token: customer.token,
    body: { serviceId: 'hotel-hour', date: '2026-06-16', time: '08:30', stayHours: 4 }
  });
  assert.equal(resch.status, 200, JSON.stringify(resch.body));
  assert.equal(resch.data.stayHours, 4);
  assert.equal(resch.data.priceVnd, 160000);

  // 7. Lưu trú qua đêm giữ nguyên luật cũ: cấm stayHours, bắt checkoutDate > date, nhân theo số đêm
  assert.equal((await app.call('POST', '/bookings', {
    token: customer.token,
    body: { petId: pet2.id, serviceId: 'hotel-night', date: '2026-06-20', time: '08:30', stayHours: 5, healthDeclaration: true }
  })).status, 422);

  assert.equal((await app.call('POST', '/bookings', {
    token: customer.token,
    body: { petId: pet2.id, serviceId: 'hotel-night', date: '2026-06-20', time: '08:30', checkoutDate: '2026-06-20', healthDeclaration: true }
  })).status, 422);

  const overnight = await app.call('POST', '/bookings', {
    token: customer.token,
    body: { petId: pet2.id, serviceId: 'hotel-night', date: '2026-06-20', time: '08:30', checkoutDate: '2026-06-22', healthDeclaration: true }
  });
  assert.equal(overnight.status, 201, JSON.stringify(overnight.body));
  assert.equal(overnight.data.checkoutDate, '2026-06-22');
  assert.equal(overnight.data.stayHours, undefined);
  assert.equal(overnight.data.priceVnd, 300000);
});

test('Frontend contract: nhãn Khung giờ đến và 2 chế độ lưu trú trong booking.html & booking-flow.js', () => {
  const html = fs.readFileSync(path.join(FRONTEND, 'pages', 'booking.html'), 'utf8');
  const flow = fs.readFileSync(path.join(FRONTEND, 'js', 'pages', 'booking-flow.js'), 'utf8');
  const xfer = fs.readFileSync(path.join(FRONTEND, 'js', 'pages', 'booking-transfer-panel.js'), 'utf8');

  assert.ok(html.includes('id="timeSlotsLegend"'), 'booking.html có id="timeSlotsLegend"');
  assert.ok(html.includes('id="stayHoursWrap"'), 'booking.html có #stayHoursWrap');
  assert.ok(html.includes('id="stayHoursInput"'), 'booking.html có #stayHoursInput');
  assert.ok(html.includes('<option value="5">5 giờ</option>'), 'booking.html có lựa chọn 5 giờ');
  assert.ok(flow.includes("anyHotel ? 'Khung giờ đến' : 'Khung giờ'"), 'booking-flow.js đổi nhãn thành Khung giờ đến cho lưu trú');
  assert.ok(flow.includes('payload.stayHours = Number(state.stayHours)'), 'booking-flow.js gửi stayHours cho lưu trú theo giờ');
  assert.ok(xfer.includes("isAnyStay() ? 'Khung giờ đến mới' : 'Giờ hẹn mới'"), 'booking-transfer-panel.js đổi nhãn thành Khung giờ đến mới cho lưu trú');
});
