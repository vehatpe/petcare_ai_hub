'use strict';

/**
 * R5 Việc 3 — admin xem lịch hẹn (chỉ đọc): GET /admin/bookings và GET /admin/bookings/:id.
 * DB giả KHÔNG thay thế smoke trên SQL Server thật (backend/scripts/smoke-admin-bookings.js).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startTestApp } = require('./helpers/harness');

const SECRET_NOTE = 'GHI-CHU-TU-DO-BI-MAT';
const SECRET_HEALTH = 'SUC-KHOE-BI-MAT';
const SECRET_REASON = 'LY-DO-KHACH-GO-TAY';
const CUSTOMER_EMAIL = 'khach.rieng.tu@example.com';
const CUSTOMER_PHONE = '0987654321';

const ITEM_KEYS = ['cancelReason', 'cancelledAt', 'cancelledBy', 'code', 'completedAt', 'confirmedAt', 'createdAt', 'customerName', 'date', 'id', 'noShowAt',
  'petName', 'priceVnd', 'provider', 'serviceName', 'status', 'time', 'transferCount', 'vet'];

async function setup(t) {
  const app = await startTestApp();
  t.after(app.close);
  const admin = await app.loginStaff('admin');
  const vet = await app.loginStaff('vet');
  const provider = await app.loginStaff('provider');
  const customer = await app.registerCustomer({ fullName: 'Khách Riêng Tư', email: CUSTOMER_EMAIL, phone: CUSTOMER_PHONE });
  const state = app.testHelpers.state;
  let n = 0;
  const add = (over = {}) => {
    n += 1;
    const b = {
      id: crypto.randomUUID(), code: `BK-${String(n).padStart(8, '0')}`, ownerId: customer.user.id, petId: crypto.randomUUID(),
      serviceId: 'medical-general', serviceName: 'Khám tổng quát', providerId: 'clinic-a', providerName: 'Phòng khám A (Quận 1)',
      petName: 'Bơ', priceVnd: 250000, date: '2026-06-12', time: '09:00', notes: SECRET_NOTE,
      healthDeclaration: true, healthNotes: SECRET_HEALTH, status: 'pending', vetId: null,
      cancelledBy: null, cancelReason: null, createdAt: '2026-06-10T03:00:00.000Z', ...over
    };
    state.bookings.push(b);
    return b;
  };
  return { app, admin, vet, provider, customer, state, add };
}

test('R5 admin bookings: phân quyền', async (t) => {
  const { app, admin, vet, provider, customer, add } = await setup(t);
  const b = add();
  const { call } = app;

  await t.test('không đăng nhập → 401', async () => {
    assert.equal((await call('GET', '/admin/bookings')).status, 401);
    assert.equal((await call('GET', `/admin/bookings/${b.id}`)).status, 401);
  });

  await t.test('customer / provider / vet → 403 (cả danh sách lẫn chi tiết), không có dữ liệu trong thân', async () => {
    for (const who of [customer, provider, vet]) {
      const list = await call('GET', '/admin/bookings', { token: who.token });
      const detail = await call('GET', `/admin/bookings/${b.id}`, { token: who.token });
      assert.equal(list.status, 403);
      assert.equal(detail.status, 403);
      assert.ok(!JSON.stringify(list.body).includes(b.code));
      assert.ok(!JSON.stringify(detail.body).includes(b.code));
    }
  });

  await t.test('admin → 200 và Cache-Control: no-store', async () => {
    const list = await call('GET', '/admin/bookings', { token: admin.token });
    assert.equal(list.status, 200);
    assert.equal(list.headers.get('cache-control'), 'no-store');
    const detail = await call('GET', `/admin/bookings/${b.id}`, { token: admin.token });
    assert.equal(detail.status, 200);
    assert.equal(detail.headers.get('cache-control'), 'no-store');
  });

  await t.test('không có route ghi: POST/PUT/PATCH/DELETE → 404', async () => {
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const r = await call(m, `/admin/bookings/${b.id}`, { token: admin.token, body: {} });
      assert.equal(r.status, 404, m);
    }
  });
});

test('R5 admin bookings: không lộ trường cấm', async (t) => {
  const { app, admin, vet, add } = await setup(t);
  const sys = add({ status: 'cancelled', cancelledBy: 'system', cancelReason: 'Lịch chờ xác nhận quá hạn nên hệ thống đã tự hủy.', cancelledAt: '2026-06-11T03:00:00.000Z', vetId: vet.user.id });
  const cust = add({ status: 'cancelled', cancelledBy: 'customer', cancelReason: SECRET_REASON, cancelledAt: '2026-06-11T04:00:00.000Z' });
  const prov = add({ status: 'cancelled', cancelledBy: 'provider', cancelReason: SECRET_REASON, cancelledAt: '2026-06-11T05:00:00.000Z' });
  const { call } = app;

  const list = await call('GET', '/admin/bookings', { token: admin.token });
  const details = await Promise.all([sys, cust, prov].map((b) => call('GET', `/admin/bookings/${b.id}`, { token: admin.token })));

  await t.test('danh sách và chi tiết: đúng tập khóa, không email/SĐT/ghi chú/lý do tự gõ', () => {
    const raw = JSON.stringify([list.body, ...details.map((d) => d.body)]);
    for (const secret of [CUSTOMER_EMAIL, CUSTOMER_PHONE, SECRET_NOTE, SECRET_HEALTH, SECRET_REASON]) {
      assert.ok(!raw.includes(secret), `lộ: ${secret}`);
    }
    for (const key of ['"email"', '"phone"', '"notes"', '"healthNotes"', '"healthDeclaration"', '"ownerId"', '"userId"']) {
      assert.ok(!raw.includes(key), `lộ khóa ${key}`);
    }
    for (const item of list.data.items) assert.deepEqual(Object.keys(item).sort(), ITEM_KEYS);
    for (const d of details) assert.deepEqual(Object.keys(d.data.booking).sort(), ITEM_KEYS);
  });

  await t.test('có tên khách, cơ sở, dịch vụ, bác sĩ, thú cưng', () => {
    const d = details[0].data.booking;
    assert.equal(d.customerName, 'Khách Riêng Tư');
    assert.equal(d.provider.id, 'clinic-a');
    assert.equal(d.provider.name, 'Phòng khám A');
    assert.equal(d.provider.isActive, true);
    assert.equal(d.serviceName, 'Khám tổng quát');
    assert.equal(d.petName, 'Bơ');
    assert.deepEqual(d.vet, { id: vet.user.id, name: 'Bác sĩ Test' });
    assert.equal(details[1].data.booking.vet, null);
  });

  await t.test('lý do hủy chỉ có khi HỆ THỐNG hủy; khách/cơ sở hủy → người hủy có, lý do null', () => {
    assert.equal(details[0].data.booking.cancelledBy, 'system');
    assert.match(details[0].data.booking.cancelReason, /tự hủy/);
    assert.equal(details[1].data.booking.cancelledBy, 'customer');
    assert.equal(details[1].data.booking.cancelReason, null);
    assert.equal(details[2].data.booking.cancelledBy, 'provider');
    assert.equal(details[2].data.booking.cancelReason, null);
  });
});

test('R5 admin bookings: phân trang, limit bị chặn, không trùng/không sót', async (t) => {
  const { app, admin, add } = await setup(t);
  const { call } = app;
  const ids = [];
  // 55 lịch; nhiều lịch trùng ngày+giờ để thứ tự phải dựa vào id (tie-break) mới ổn định.
  for (let i = 0; i < 55; i += 1) ids.push(add({ date: i < 30 ? '2026-06-12' : `2026-06-${String(13 + (i % 10)).padStart(2, '0')}`, time: i % 2 ? '09:00' : '10:00' }).id);

  await t.test('mặc định 20 dòng; limit=1000 bị chặn ở 50; limit=0/page=0/chữ → 422', async () => {
    const def = await call('GET', '/admin/bookings', { token: admin.token });
    assert.equal(def.data.items.length, 20);
    assert.equal(def.body.meta.limit, 20);
    assert.equal(def.body.meta.total, 55);
    assert.equal(def.body.meta.totalPages, 3);
    const big = await call('GET', '/admin/bookings?limit=1000', { token: admin.token });
    assert.equal(big.status, 200);
    assert.equal(big.body.meta.limit, 50);
    assert.equal(big.data.items.length, 50);
    for (const qs of ['limit=0', 'page=0', 'page=abc', 'limit=-3', 'limit=1.5']) {
      assert.equal((await call('GET', `/admin/bookings?${qs}`, { token: admin.token })).status, 422, qs);
    }
  });

  await t.test('duyệt hết các trang: đủ 55 id, không trùng, đúng thứ tự (ngày↓, giờ↓, id↑)', async () => {
    const seen = [];
    for (let page = 1; page <= 6; page += 1) {
      const r = await call('GET', `/admin/bookings?limit=10&page=${page}`, { token: admin.token });
      assert.equal(r.status, 200);
      seen.push(...r.data.items.map((x) => x.id));
    }
    assert.equal(seen.length, 55);
    assert.equal(new Set(seen).size, 55, 'có lịch bị trùng giữa các trang');
    assert.deepEqual([...seen].sort(), [...ids].sort(), 'có lịch bị sót');
    const state = app.testHelpers.state.bookings;
    const expected = [...state].sort((a, b) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time) || a.id.localeCompare(b.id)).map((b) => b.id);
    assert.deepEqual(seen, expected);
  });

  await t.test('trang vượt quá: danh sách rỗng nhưng total đúng', async () => {
    const r = await call('GET', '/admin/bookings?limit=10&page=99', { token: admin.token });
    assert.equal(r.data.items.length, 0);
    assert.equal(r.body.meta.total, 55);
  });
});

test('R5 admin bookings: bộ lọc', async (t) => {
  const { app, admin, add } = await setup(t);
  const { call } = app;
  add({ code: 'BK-AAAA1111', status: 'pending', date: '2026-06-10' });
  add({ code: 'BK-BBBB2222', status: 'confirmed', date: '2026-06-12' });
  add({ code: 'BK-CCCC3333', status: 'completed', date: '2026-06-15', providerId: 'spa-a', providerName: 'Spa A (Thảo Điền)', serviceId: 'spa-combo', serviceName: 'Combo spa' });
  add({ code: 'BK-DDDD4444', status: 'cancelled', cancelledBy: 'customer', cancelledAt: '2026-06-11T00:00:00.000Z', date: '2026-06-20', providerId: 'spa-a', providerName: 'Spa A (Thảo Điền)', serviceId: 'spa-combo', serviceName: 'Combo spa' });
  const codes = async (qs) => (await call('GET', `/admin/bookings${qs}`, { token: admin.token })).data.items.map((x) => x.code).sort();

  await t.test('theo trạng thái', async () => {
    assert.deepEqual(await codes('?status=confirmed'), ['BK-BBBB2222']);
    assert.deepEqual(await codes('?status=cancelled'), ['BK-DDDD4444']);
    assert.equal((await codes('')).length, 4);
  });
  await t.test('theo cơ sở', async () => {
    assert.deepEqual(await codes('?providerId=spa-a'), ['BK-CCCC3333', 'BK-DDDD4444']);
  });
  await t.test('theo khoảng ngày (gồm cả hai đầu)', async () => {
    assert.deepEqual(await codes('?from=2026-06-12&to=2026-06-15'), ['BK-BBBB2222', 'BK-CCCC3333']);
    assert.deepEqual(await codes('?from=2026-06-16'), ['BK-DDDD4444']);
    assert.deepEqual(await codes('?to=2026-06-10'), ['BK-AAAA1111']);
  });
  await t.test('kết hợp nhiều bộ lọc', async () => {
    assert.deepEqual(await codes('?providerId=spa-a&status=completed&from=2026-06-01&to=2026-06-30'), ['BK-CCCC3333']);
    assert.deepEqual(await codes('?providerId=clinic-a&status=completed'), []);
  });
  await t.test('q chỉ khớp mã lịch / tên cơ sở / tên dịch vụ (không phân biệt hoa thường)', async () => {
    assert.deepEqual(await codes('?q=bbbb2222'), ['BK-BBBB2222']);
    assert.deepEqual(await codes('?q=spa'), ['BK-CCCC3333', 'BK-DDDD4444']);
    assert.deepEqual(await codes(`?q=${encodeURIComponent('Khám tổng')}`), ['BK-AAAA1111', 'BK-BBBB2222']);
    assert.deepEqual(await codes(`?q=${encodeURIComponent('Phòng khám A')}`), ['BK-AAAA1111', 'BK-BBBB2222']);
  });
  await t.test('q KHÔNG tìm theo tên khách, ghi chú, sức khỏe, email, SĐT, tên thú cưng', async () => {
    for (const term of ['Riêng Tư', SECRET_NOTE, SECRET_HEALTH, CUSTOMER_EMAIL, CUSTOMER_PHONE, 'Bơ']) {
      assert.deepEqual(await codes(`?q=${encodeURIComponent(term)}`), [], term);
    }
  });
  await t.test('giá trị không hợp lệ → 422 có lỗi theo trường', async () => {
    const cases = [['status=bogus', 'status'], ['providerId=Bad_Id', 'providerId'], ['from=2026-13-40', 'from'], ['to=hom-nay', 'to'],
      ['from=2026-06-20&to=2026-06-10', 'to'], [`q=${'x'.repeat(101)}`, 'q'], ['status=a&status=b', 'status']];
    for (const [qs, field] of cases) {
      const r = await call('GET', `/admin/bookings?${qs}`, { token: admin.token });
      assert.equal(r.status, 422, qs);
      assert.ok(r.body.errors && r.body.errors[field], `${qs} → thiếu lỗi ${field}`);
    }
  });
  await t.test('giá trị rỗng được bỏ qua (như không lọc)', async () => {
    assert.equal((await codes('?status=&providerId=&from=&to=&q=')).length, 4);
  });
});

test('R5 admin bookings: chi tiết ghi AuditLog, không N+1', async (t) => {
  const { app, admin, state, add } = await setup(t);
  const { call } = app;
  const b = add();
  const audits = () => state.auditLogs.filter((a) => a.action === 'admin_booking_view');

  await t.test('xem danh sách KHÔNG ghi nhật ký; đúng 1 truy vấn dữ liệu cho cả trang', async () => {
    app.testHelpers.resetCallCounts();
    for (let i = 0; i < 25; i += 1) add();
    const r = await call('GET', '/admin/bookings?limit=50', { token: admin.token });
    assert.equal(r.data.items.length, 26);
    assert.equal(audits().length, 0);
    assert.equal(app.testHelpers.callCounts['bookings.listForAdmin'], 1);
    assert.equal(app.testHelpers.callCounts['bookings.getForAdmin'] || 0, 0);
  });

  await t.test('mỗi lần xem chi tiết ghi 1 dòng: id admin + id lịch, detail = null (không nội dung)', async () => {
    assert.equal((await call('GET', `/admin/bookings/${b.id}`, { token: admin.token })).status, 200);
    assert.equal((await call('GET', `/admin/bookings/${b.id}`, { token: admin.token })).status, 200);
    const rows = audits();
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.equal(row.actorUserId, admin.user.id);
      assert.equal(row.targetType, 'booking');
      assert.equal(row.targetId, b.id);
      assert.equal(row.detail, null);
    }
    assert.ok(!JSON.stringify(rows).includes(SECRET_NOTE));
  });

  await t.test('không tồn tại / id sai định dạng → 404 và KHÔNG ghi nhật ký', async () => {
    const before = audits().length;
    assert.equal((await call('GET', `/admin/bookings/${crypto.randomUUID()}`, { token: admin.token })).status, 404);
    assert.equal((await call('GET', '/admin/bookings/khong-phai-uuid', { token: admin.token })).status, 404);
    assert.equal(audits().length, before);
  });

  await t.test('ghi nhật ký lỗi → không trả chi tiết (không có lượt xem nào thiếu dấu vết)', async () => {
    const original = app.models.audit.log;
    app.models.audit.log = async () => { throw new Error('audit down'); };
    try {
      const r = await call('GET', `/admin/bookings/${b.id}`, { token: admin.token });
      assert.equal(r.status, 500);
      assert.ok(!JSON.stringify(r.body).includes(b.code));
    } finally {
      app.models.audit.log = original;
    }
  });
});
