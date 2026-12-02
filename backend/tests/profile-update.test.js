'use strict';

/**
 * S30 — PUT /auth/me (đổi họ tên và SĐT của chính mình). Chạy trên DB GIẢ (fake-models);
 * unique index UX_Users_Phone và việc đua nhau chỉ được kiểm chứng bởi scripts/smoke-profile.js trên SQL Server thật.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestApp } = require('./helpers/harness');
const { validateProfileUpdate, validateRegister } = require('../src/utils/validators');
const { loadConfig } = require('../src/config');

const FIELD_LOCKED = 'Trường này không thể thay đổi tại đây.';
const PHONE_MSG = 'Số điện thoại Việt Nam gồm 10 số, ví dụ: 0912 345 678.';

/* ── Validator ─────────────────────────────────────────────────────────────── */
test('validateProfileUpdate: chuẩn hóa họ tên và SĐT', () => {
  const r = validateProfileUpdate({ fullName: '  Nguyễn   Văn  A ', phone: '+84912345678' });
  assert.deepEqual(r.errors, {});
  assert.deepEqual(r.value, { fullName: 'Nguyễn Văn A', phone: '0912345678' });

  for (const raw of ['0912 345 678', '84912345678', '0912.345.678', '(0912) 345-678']) {
    assert.equal(validateProfileUpdate({ phone: raw }).value.phone, '0912345678', raw);
  }
});

test('validateProfileUpdate: cập nhật từng phần, trường vắng mặt không nằm trong value', () => {
  assert.deepEqual(validateProfileUpdate({ fullName: 'Lê Hoa' }).value, { fullName: 'Lê Hoa' });
  assert.deepEqual(validateProfileUpdate({ phone: '0912345678' }).value, { phone: '0912345678' });
});

test('validateProfileUpdate: biên họ tên 2/100 ký tự, cùng thông điệp với đăng ký', () => {
  assert.equal(validateProfileUpdate({ fullName: 'An' }).errors.fullName, undefined);
  assert.equal(validateProfileUpdate({ fullName: 'a'.repeat(100) }).errors.fullName, undefined);
  const short = validateProfileUpdate({ fullName: 'A' }).errors.fullName;
  const long = validateProfileUpdate({ fullName: 'a'.repeat(101) }).errors.fullName;
  const reg = (fullName) => validateRegister({ role: 'customer', fullName, email: 'a@b.vn', phone: '0912345678', password: 'matkhau123' }).errors.fullName;
  assert.equal(short, reg('A'));
  assert.equal(long, reg('a'.repeat(101)));
  // khoảng trắng thừa được gộp TRƯỚC khi đếm
  assert.equal(validateProfileUpdate({ fullName: ` ${'a'.repeat(100)} ` }).errors.fullName, undefined);
});

test('validateProfileUpdate: SĐT sai định dạng, cùng thông điệp với đăng ký', () => {
  for (const bad of ['12345', '0212345678', 'abc', '091234567', '09123456789']) {
    assert.equal(validateProfileUpdate({ phone: bad }).errors.phone, PHONE_MSG, bad);
  }
  assert.equal(
    validateRegister({ role: 'customer', fullName: 'An', email: 'a@b.vn', phone: '123', password: 'matkhau123' }).errors.phone,
    PHONE_MSG
  );
});

test('validateProfileUpdate: trường lạ, body rỗng, null/rỗng/sai kiểu đều là lỗi', () => {
  const unknown = validateProfileUpdate({ fullName: 'Lê Hoa', email: 'x@y.vn', role: 'admin' });
  assert.equal(unknown.errors.email, FIELD_LOCKED);
  assert.equal(unknown.errors.role, FIELD_LOCKED);
  assert.equal(unknown.errors.body, undefined);

  for (const empty of [{}, null, undefined, [], 'abc']) {
    assert.equal(validateProfileUpdate(empty).errors.body, 'Không có thông tin nào để cập nhật.');
  }
  assert.ok(validateProfileUpdate({ fullName: null }).errors.fullName);
  assert.ok(validateProfileUpdate({ fullName: '   ' }).errors.fullName);
  assert.ok(validateProfileUpdate({ fullName: 123 }).errors.fullName);
  assert.ok(validateProfileUpdate({ phone: null }).errors.phone);
  assert.ok(validateProfileUpdate({ phone: '' }).errors.phone);
  assert.ok(validateProfileUpdate({ phone: 912345678 }).errors.phone);

  const proto = validateProfileUpdate(JSON.parse('{"__proto__":{"x":1}}'));
  assert.equal(Object.keys(proto.errors).length, 1, 'khóa "__proto__" không được bị nuốt im lặng');
});

/* ── API ───────────────────────────────────────────────────────────────────── */
test('PUT /auth/me: xác thực, bốn vai trò, phạm vi trường, 422', async (t) => {
  const app = await startTestApp();
  t.after(app.close);
  const put = (token, body, raw) => app.call('PUT', '/auth/me', { token, body, raw });

  assert.equal((await put(undefined, { fullName: 'Lê Hoa' })).status, 401);

  await t.test('mỗi vai trò đổi được tên của chính mình', async () => {
    const actors = [await app.registerCustomer(), await app.loginStaff('provider'), await app.loginStaff('vet'), await app.loginStaff('admin')];
    for (const [i, actor] of actors.entries()) {
      const r = await put(actor.token, { fullName: `Người Dùng ${i}` });
      assert.equal(r.status, 200, `vai trò #${i}`);
      assert.equal(r.data.user.id, actor.user.id);
      assert.equal(r.data.user.fullName, `Người Dùng ${i}`);
      const me = await app.call('GET', '/auth/me', { token: actor.token });
      assert.equal(me.data.user.fullName, `Người Dùng ${i}`);
    }
  });

  await t.test('422: trường lạ, body rỗng, null, quá ngắn/dài, SĐT sai; errors đúng khóa', async () => {
    const { token, user } = await app.registerCustomer();
    const before = (await app.call('GET', '/auth/me', { token })).data.user;

    const cases = [
      [{ email: 'moi@example.com' }, 'email'],
      [{ role: 'admin' }, 'role'],
      [{ status: 'active' }, 'status'],
      [{ providerId: 'clinic-a' }, 'providerId'],
      [{}, 'body'],
      [{ fullName: null }, 'fullName'],
      [{ phone: null }, 'phone'],
      [{ fullName: '' }, 'fullName'],
      [{ fullName: 'A' }, 'fullName'],
      [{ fullName: 'a'.repeat(101) }, 'fullName'],
      [{ phone: '12345' }, 'phone']
    ];
    for (const [body, key] of cases) {
      const r = await put(token, body);
      assert.equal(r.status, 422, JSON.stringify(body));
      assert.ok(r.body.errors && r.body.errors[key], `errors.${key} cho ${JSON.stringify(body)}`);
    }
    assert.equal((await put(token, {})).message, 'Không có thông tin nào để cập nhật.');
    assert.equal((await put(token, undefined, '[]')).status, 422);
    assert.equal((await put(token, undefined, '{"__proto__":{"x":1}}')).status, 422);

    // Một trường lạ làm hỏng cả yêu cầu: trường hợp lệ đi kèm KHÔNG được lưu một phần
    const mixed = await put(token, { fullName: 'Tên Mới Hợp Lệ', email: 'moi@example.com' });
    assert.equal(mixed.status, 422);
    const after = (await app.call('GET', '/auth/me', { token })).data.user;
    assert.equal(after.fullName, before.fullName);
    assert.equal(after.email, user.email);
  });

  await t.test('chuẩn hóa: tên gộp khoảng trắng, +84912345678 → 0912345678', async () => {
    const { token } = await app.registerCustomer();
    const r = await put(token, { fullName: '  Nguyễn   Văn  A ', phone: '+84912345678' });
    assert.equal(r.status, 200);
    assert.equal(r.data.user.fullName, 'Nguyễn Văn A');
    assert.equal(r.data.user.phone, '0912345678');
  });
});

test('PUT /auth/me: không đổi thì không UPDATE và không AuditLog', async (t) => {
  const app = await startTestApp();
  t.after(app.close);
  const { token, user } = await app.registerCustomer();
  const put = (body) => app.call('PUT', '/auth/me', { token, body });

  const same = await put({ fullName: `  ${user.fullName.replace(' ', '   ')} `, phone: user.phone });
  assert.equal(same.status, 200);
  assert.equal(same.data.user.fullName, user.fullName);
  assert.equal(app.testHelpers.profileWriteCount(), 0, 'UPDATE không được chạy');
  assert.equal((await app.testHelpers.queryAuditLogs({ action: 'profile_updated' })).length, 0);

  // cùng số nhưng viết dạng khác → vẫn là "không đổi"
  const alt = await put({ phone: '+84' + user.phone.slice(1) });
  assert.equal(alt.status, 200);
  assert.equal(alt.data.user.phone, user.phone);
  assert.equal(app.testHelpers.profileWriteCount(), 0);
  assert.equal((await app.testHelpers.queryAuditLogs({ action: 'profile_updated' })).length, 0);

  // có đổi → đúng 1 UPDATE, 1 dòng audit
  assert.equal((await put({ fullName: 'Tên Hoàn Toàn Mới' })).status, 200);
  assert.equal(app.testHelpers.profileWriteCount(), 1);
  assert.equal((await app.testHelpers.queryAuditLogs({ action: 'profile_updated' })).length, 1);
});

test('PUT /auth/me: trùng SĐT → 409 duplicate, không trùng với chính mình', async (t) => {
  const app = await startTestApp();
  t.after(app.close);
  const c1 = await app.registerCustomer();
  const c2 = await app.registerCustomer();

  const dup = await app.call('PUT', '/auth/me', { token: c1.token, body: { fullName: 'Tên Đổi Kèm', phone: c2.user.phone } });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.code, 'duplicate');
  assert.ok(dup.body.errors.phone);

  // cùng thông điệp như đăng ký
  const reg = await app.call('POST', '/auth/register', { body: {
    role: 'customer', fullName: 'Người Khác', email: 'khac@example.com', phone: c2.user.phone, password: 'matkhau123' } });
  assert.equal(reg.status, 409);
  assert.equal(dup.body.message, reg.body.message);
  assert.equal(dup.body.errors.phone, reg.body.errors.phone);

  // rollback: tên đi kèm cũng không đổi
  const me1 = (await app.call('GET', '/auth/me', { token: c1.token })).data.user;
  assert.equal(me1.fullName, c1.user.fullName);
  assert.equal(me1.phone, c1.user.phone);
  assert.equal((await app.testHelpers.queryAuditLogs({ action: 'profile_updated' })).length, 0);

  // viết lại SĐT của CHÍNH MÌNH bằng dạng khác → 200
  const self = await app.call('PUT', '/auth/me', { token: c1.token, body: { phone: '+84' + c1.user.phone.slice(1) } });
  assert.equal(self.status, 200);
});

test('PUT /auth/me: phản hồi, token không bị thu hồi, đăng nhập bằng SĐT mới', async (t) => {
  const app = await startTestApp();
  t.after(app.close);
  const { token, user } = await app.registerCustomer();

  const r = await app.call('PUT', '/auth/me', { token, body: { fullName: 'Trần Thị Bích', phone: '0987 654 321' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.token, undefined, 'không cấp token mới');

  const dto = r.data.user;
  assert.ok('avatarUrl' in dto);
  for (const k of ['passwordHash', 'tokenVersion', 'avatarPublicId']) assert.ok(!(k in dto), `không lộ ${k}`);
  assert.equal(dto.email, user.email, 'email không đổi');
  assert.equal(dto.role, 'customer');

  // CÙNG hình dạng với GET /auth/me
  const me = await app.call('GET', '/auth/me', { token });
  assert.equal(me.status, 200, 'token cũ vẫn dùng được');
  assert.notEqual(me.body.code, 'token_revoked');
  assert.deepEqual(Object.keys(dto).sort(), Object.keys(me.data.user).sort());
  assert.equal(me.data.user.fullName, 'Trần Thị Bích');
  assert.equal(me.data.user.phone, '0987654321');

  const loginNew = await app.call('POST', '/auth/login', { body: { identifier: '0987654321', password: 'matkhau123' } });
  assert.equal(loginNew.status, 200);
  const loginOld = await app.call('POST', '/auth/login', { body: { identifier: user.phone, password: 'matkhau123' } });
  assert.equal(loginOld.status, 401);
});

test('PUT /auth/me: AuditLog đúng quy ước, không chứa họ tên/SĐT; lỗi audit → rollback', async (t) => {
  const app = await startTestApp();
  t.after(app.close);
  const { token, user } = await app.registerCustomer();

  const r = await app.call('PUT', '/auth/me', { token, body: { fullName: 'Họ Tên Rất Riêng Tư', phone: '0933 445 566' } });
  assert.equal(r.status, 200);

  const logs = await app.testHelpers.queryAuditLogs({ action: 'profile_updated' });
  assert.equal(logs.length, 1);
  assert.equal(logs[0].targetType, 'user');
  assert.equal(logs[0].targetId, user.id);
  assert.equal(logs[0].actorUserId, user.id);
  assert.equal(typeof logs[0].detail, 'string');
  assert.deepEqual(JSON.parse(logs[0].detail), { fields: ['fullName', 'phone'] });

  const everything = JSON.stringify(await app.testHelpers.queryAuditLogs());
  for (const secret of ['Họ Tên Rất Riêng Tư', '0933445566', '0933 445 566', user.fullName, user.phone]) {
    assert.ok(!everything.includes(secret), `AuditLog không được chứa "${secret}"`);
  }

  // chỉ đổi tên → detail chỉ liệt kê fullName
  await app.call('PUT', '/auth/me', { token, body: { fullName: 'Tên Khác Nữa' } });
  const logs2 = await app.testHelpers.queryAuditLogs({ action: 'profile_updated' });
  assert.deepEqual(JSON.parse(logs2[1].detail), { fields: ['fullName'] });

  // logAudit ném lỗi → rollback toàn bộ
  const original = app.models.audit.log;
  app.models.audit.log = async () => { throw new Error('audit down'); };
  try {
    const fail = await app.call('PUT', '/auth/me', { token, body: { fullName: 'Không Được Lưu', phone: '0977 111 222' } });
    assert.equal(fail.status, 500);
  } finally {
    app.models.audit.log = original;
  }
  const me = (await app.call('GET', '/auth/me', { token })).data.user;
  assert.equal(me.fullName, 'Tên Khác Nữa');
  assert.equal(me.phone, '0933445566');
});

test('PUT /auth/me: provider không đổi tên/loại hình cơ sở; vet mustChangePassword bị cổng hiện có chặn', async (t) => {
  const app = await startTestApp();
  t.after(app.close);

  const provider = await app.loginStaff('provider');
  const row = app.testHelpers.state.users.find((u) => u.id === provider.user.id);
  row.orgName = 'Phòng khám Thú y Bình An';
  row.orgType = 'clinic';
  row.orgArea = 'Quận 3';
  const r = await app.call('PUT', '/auth/me', { token: provider.token, body: { fullName: 'Người Đại Diện Mới' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.fullName, 'Người Đại Diện Mới');
  assert.equal(r.data.user.orgName, 'Phòng khám Thú y Bình An');
  assert.equal(r.data.user.orgType, 'clinic');
  const stored = app.testHelpers.state.users.find((u) => u.id === provider.user.id);
  assert.equal(stored.orgName, 'Phòng khám Thú y Bình An');
  const lockedOrg = await app.call('PUT', '/auth/me', { token: provider.token, body: { orgName: 'Tên khác' } });
  assert.equal(lockedOrg.status, 422);
  assert.equal(lockedOrg.body.errors.orgName, FIELD_LOCKED);

  // Hành vi theo cổng hiện có (KHÔNG nới cổng): chỉ GET /auth/me và POST /auth/change-password đi qua
  const vet = await app.loginStaff('vet');
  app.testHelpers.state.users.find((u) => u.id === vet.user.id).mustChangePassword = true;
  const blocked = await app.call('PUT', '/auth/me', { token: vet.token, body: { fullName: 'Bác Sĩ Mới' } });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.code, 'must_change_password');
  assert.notEqual(app.testHelpers.state.users.find((u) => u.id === vet.user.id).fullName, 'Bác Sĩ Mới');
});

test('PUT /auth/me: rate limit riêng theo user; cấu hình sai bị loadConfig từ chối', async (t) => {
  const app = await startTestApp({ env: { PROFILE_RATE_LIMIT_MAX: '2' } });
  t.after(app.close);
  const a = await app.registerCustomer();
  const b = await app.registerCustomer();
  const put = (token, name) => app.call('PUT', '/auth/me', { token, body: { fullName: name } });

  assert.equal((await put(a.token, 'Tên Một')).status, 200);
  assert.equal((await put(a.token, 'Tên Hai')).status, 200);
  const limited = await put(a.token, 'Tên Ba');
  assert.equal(limited.status, 429);
  assert.equal(limited.body.code, 'rate_limited');
  assert.equal((await put(b.token, 'Người Khác')).status, 200, 'user khác không bị ảnh hưởng');
  // limiter của login/register/me không bị dùng chung
  assert.equal((await app.call('GET', '/auth/me', { token: a.token })).status, 200);

  assert.equal(loadConfig({ NODE_ENV: 'test' }).rateLimit.profileMax, 20);
  assert.equal(loadConfig({ NODE_ENV: 'test' }).rateLimit.profileWindowMs, 900000);
  for (const bad of ['abc', '0', '-1', '1.5', '1001', '2 0']) {
    assert.throws(() => loadConfig({ NODE_ENV: 'test', PROFILE_RATE_LIMIT_MAX: bad }), /PROFILE_RATE_LIMIT_MAX/, bad);
  }
  for (const bad of ['abc', '999', '86400001', '1e3']) {
    assert.throws(() => loadConfig({ NODE_ENV: 'test', PROFILE_RATE_LIMIT_WINDOW_MS: bad }), /PROFILE_RATE_LIMIT_WINDOW_MS/, bad);
  }
});

test('PUT /auth/me không làm hỏng PUT /auth/me/avatar (thứ tự route)', async (t) => {
  const app = await startTestApp();
  t.after(app.close);
  const { token } = await app.registerCustomer();
  // không gửi file → vẫn là lỗi của route avatar (không phải 422 "không có thông tin" của /auth/me)
  const r = await fetch(`${app.baseUrl}/auth/me/avatar`, { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: new FormData() });
  const body = await r.json();
  assert.notEqual(body.message, 'Không có thông tin nào để cập nhật.');
  assert.ok(r.status >= 400 && r.status < 500);
});
