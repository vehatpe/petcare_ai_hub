'use strict';

/**
 * R5 Việc 2 — `remember` thống nhất: đăng ký và đăng nhập cùng mặc định KHÔNG ghi nhớ (token 1 ngày),
 * chỉ ghi nhớ (30 ngày) khi gửi remember = true rõ ràng.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { startTestApp } = require('./helpers/harness');

const DAY = 24 * 60 * 60;
const lifetime = (token) => {
  const p = jwt.decode(token);
  return p.exp - p.iat;
};
const base = { role: 'customer', fullName: 'Nguyễn Văn R', password: 'matkhau123' };

test('R5: thời hạn token đăng ký và đăng nhập thống nhất theo `remember`', async (t) => {
  const app = await startTestApp();
  t.after(app.close);
  const { call } = app;
  let n = 0;
  const reg = async (extra = {}) => {
    n += 1;
    const email = `r5-${n}@example.com`;
    const phone = `09120000${String(n).padStart(2, '0')}`;
    const r = await call('POST', '/auth/register', { body: { ...base, email, phone, ...extra } });
    assert.equal(r.status, 201);
    return { r, email };
  };

  await t.test('đăng ký không gửi remember → 1 ngày (trước đây là 30 ngày)', async () => {
    const { r } = await reg();
    assert.equal(lifetime(r.data.token), DAY);
  });

  await t.test('đăng ký remember=false → 1 ngày; remember=true → 30 ngày', async () => {
    assert.equal(lifetime((await reg({ remember: false })).r.data.token), DAY);
    assert.equal(lifetime((await reg({ remember: true })).r.data.token), 30 * DAY);
  });

  await t.test('đăng nhập cùng quy tắc: mặc định/false → 1 ngày, true → 30 ngày', async () => {
    const { email } = await reg();
    const login = (extra) => call('POST', '/auth/login', { body: { identifier: email, password: 'matkhau123', ...extra } });
    assert.equal(lifetime((await login({})).data.token), DAY);
    assert.equal(lifetime((await login({ remember: false })).data.token), DAY);
    assert.equal(lifetime((await login({ remember: true })).data.token), 30 * DAY);
  });

  await t.test('cùng đầu vào → đăng ký và đăng nhập cho cùng thời hạn (không còn lệch mặc định)', async () => {
    for (const extra of [{}, { remember: false }, { remember: true }]) {
      const { r, email } = await reg(extra);
      const l = await call('POST', '/auth/login', { body: { identifier: email, password: 'matkhau123', ...extra } });
      assert.equal(lifetime(r.data.token), lifetime(l.data.token), `remember=${JSON.stringify(extra.remember)}`);
    }
  });

  await t.test('đối tác (pending) vẫn không có token dù remember=true', async () => {
    n += 1;
    const r = await call('POST', '/auth/register', {
      body: { ...base, role: 'provider', email: `r5p-${n}@example.com`, phone: `09130000${String(n).padStart(2, '0')}`, orgName: 'PK R5', orgType: 'clinic', orgArea: 'Quận 1', remember: true }
    });
    assert.equal(r.status, 201);
    assert.equal(r.data.token, null);
  });
});
