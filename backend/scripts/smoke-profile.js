'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sql = require('mssql');
const { loadConfig } = require('../src/config');
const { createSqlModels } = require('../src/models');
const { createApp } = require('../src/app');

async function getCounts(pool) {
  const r = await pool.request().query(`
    SELECT
      (SELECT COUNT(*) FROM dbo.Users) AS u,
      (SELECT COUNT(*) FROM dbo.Providers) AS p,
      (SELECT COUNT(*) FROM dbo.Services) AS s,
      (SELECT COUNT(*) FROM dbo.Bookings) AS b
  `);
  return r.recordset[0];
}

function assertOk(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function run() {
  console.log('=== PETCARE AI HUB PROFILE (PUT /auth/me) SMOKE TESTS (REAL SQL SERVER 2022) ===');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'petcare-smoke-profile-'));
  const config = loadConfig({ ...process.env, STORAGE_DRIVER: 'local', UPLOAD_DIR: tmpDir });

  const { models, pool: appPool } = await createSqlModels(config.db);
  const app = createApp({ models, config });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

  const pool = await new sql.ConnectionPool({
    server: config.db.server,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    database: config.db.database,
    options: { encrypt: config.db.encrypt, trustServerCertificate: config.db.trustServerCertificate }
  }).connect();

  const baseline = await getCounts(pool);
  const createdUserIds = [];

  const call = async (method, urlPath, { token, body } = {}) => {
    const r = await fetch(baseUrl + urlPath, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const json = await r.json();
    return { status: r.status, body: json, data: json.data };
  };
  const dbUser = async (id) => (await pool.request().input('id', sql.UniqueIdentifier, id)
    .query('SELECT FullName, Phone, TokenVersion FROM dbo.Users WHERE UserId = @id')).recordset[0];

  try {
    const suffix = Date.now().toString().slice(-8);
    // Số điện thoại tính từ thời điểm chạy (không viết cứng) — đúng định dạng 0[3|5|7|8|9]xxxxxxxx
    const phoneOf = (prefix) => `${prefix}${suffix}`;

    const reg = async (n) => {
      const r = await call('POST', '/auth/register', { body: {
        role: 'customer',
        fullName: `Smoke Profile ${n}`,
        email: `smoke_pf_${n}_${suffix}@example.com`,
        phone: `09${n}${suffix.slice(-7)}`,
        password: 'Password123!'
      } });
      assertOk(r.status === 201 && r.data?.token, `Register ${n} failed: ${r.status}`);
      createdUserIds.push(r.data.user.id);
      return r.data;
    };
    const c1 = await reg('1');
    const c2 = await reg('2');
    console.log('1. Registered 2 smoke customers.');

    // 2. Đổi họ tên + SĐT
    const newPhone = phoneOf('08');
    const r2 = await call('PUT', '/auth/me', { token: c1.token, body: { fullName: '  Smoke   Đã Đổi ', phone: newPhone } });
    assertOk(r2.status === 200, `PUT /auth/me failed: ${r2.status}`);
    assertOk(r2.data.user.fullName === 'Smoke Đã Đổi' && r2.data.user.phone === newPhone, 'Response DTO not updated');
    assertOk(!('passwordHash' in r2.data.user) && !('tokenVersion' in r2.data.user) && 'avatarUrl' in r2.data.user, 'DTO leaks or misses fields');
    const row2 = await dbUser(c1.user.id);
    assertOk(row2.FullName === 'Smoke Đã Đổi' && row2.Phone === newPhone, 'SQL FullName/Phone not updated');
    assertOk(row2.TokenVersion === 0, 'TokenVersion must not change');
    console.log('2. Updated fullName/phone, verified in SQL.');

    // 3. Trùng SĐT của khách 2 → 409 và SQL không đổi
    const dup = await call('PUT', '/auth/me', { token: c1.token, body: { fullName: 'Không Được Lưu', phone: c2.user.phone } });
    assertOk(dup.status === 409 && dup.body.code === 'duplicate' && dup.body.errors?.phone, `Expected 409 duplicate, got ${dup.status}`);
    const row3 = await dbUser(c1.user.id);
    assertOk(row3.FullName === 'Smoke Đã Đổi' && row3.Phone === newPhone, 'SQL changed despite 409');
    console.log('3. Duplicate phone rejected (409), SQL unchanged.');

    // 4. Hai yêu cầu đua nhau cùng đổi sang một SĐT chưa dùng → đúng một 200, một 409
    const racePhone = phoneOf('07');
    const [ra, rb] = await Promise.all([
      call('PUT', '/auth/me', { token: c1.token, body: { phone: racePhone } }),
      call('PUT', '/auth/me', { token: c2.token, body: { phone: racePhone } })
    ]);
    const statuses = [ra.status, rb.status].sort();
    assertOk(statuses[0] === 200 && statuses[1] === 409, `Race expected one 200 + one 409, got ${statuses.join(',')}`);
    const cnt = await pool.request().input('p', sql.VarChar(15), racePhone)
      .query('SELECT COUNT(*) AS n FROM dbo.Users WHERE Phone = @p');
    assertOk(cnt.recordset[0].n === 1, `Unique index violated: ${cnt.recordset[0].n} rows share the phone`);
    console.log('4. Race: exactly one 200 and one 409; UX_Users_Phone holds.');

    // 5. Đăng nhập bằng SĐT mới được, bằng SĐT cũ thất bại (khách 1 đã đổi sang newPhone → có thể là racePhone)
    const cur1 = (await dbUser(c1.user.id)).Phone;
    const winner = cur1 === racePhone ? c1 : c2;
    const loser = winner === c1 ? c2 : c1;
    const loginNew = await call('POST', '/auth/login', { body: { identifier: racePhone, password: 'Password123!' } });
    assertOk(loginNew.status === 200 && loginNew.data.user.id === winner.user.id, 'Login with new phone failed');
    const oldPhone = winner === c1 ? newPhone : c2.user.phone;
    const loginOld = await call('POST', '/auth/login', { body: { identifier: oldPhone, password: 'Password123!' } });
    assertOk(loginOld.status === 401, `Login with old phone should fail, got ${loginOld.status}`);
    console.log('5. Login with new phone OK, old phone rejected.');

    // 6. Token cũ vẫn dùng được (không thu hồi)
    const me = await call('GET', '/auth/me', { token: winner.token });
    assertOk(me.status === 200 && me.data.user.phone === racePhone, 'Old token no longer valid / stale data');
    const meLoser = await call('GET', '/auth/me', { token: loser.token });
    assertOk(meLoser.status === 200, 'Loser token no longer valid');
    console.log('6. Existing tokens still valid.');

    // 7. Không đổi → không ghi AuditLog thêm
    const countAudit = async () => (await pool.request().input('uid', sql.UniqueIdentifier, winner.user.id)
      .query("SELECT COUNT(*) AS n FROM dbo.AuditLog WHERE ActorUserId = @uid AND Action = 'profile_updated'")).recordset[0].n;
    const beforeAudit = await countAudit();
    const noop = await call('PUT', '/auth/me', { token: winner.token, body: { phone: `+84${racePhone.slice(1)}` } });
    assertOk(noop.status === 200, `No-op PUT failed: ${noop.status}`);
    assertOk((await countAudit()) === beforeAudit, 'No-op PUT must not write AuditLog');

    // 8. AuditLog hợp lệ, không chứa họ tên/SĐT
    const audits = await pool.request().query(`
      SELECT Action, TargetType, TargetId, Detail FROM dbo.AuditLog
      WHERE Action = 'profile_updated' AND ActorUserId IN ('${c1.user.id}', '${c2.user.id}')`);
    assertOk(audits.recordset.length >= 2, 'Missing profile_updated AuditLog rows');
    for (const row of audits.recordset) {
      assertOk(row.TargetType === 'user', 'Bad TargetType');
      const detail = JSON.parse(row.Detail);
      assertOk(Array.isArray(detail.fields) && detail.fields.every((f) => ['fullName', 'phone'].includes(f)), 'Bad Detail shape');
      assertOk(!row.Detail.includes('Smoke') && !row.Detail.includes(newPhone) && !row.Detail.includes(racePhone), 'AuditLog leaked name/phone');
    }
    console.log('7-8. No-op writes nothing; AuditLog valid and free of personal data.');
  } finally {
    let cleanupFailed = false;
    try {
      for (const uid of createdUserIds) {
        await pool.request().input('uid', sql.UniqueIdentifier, uid).query('DELETE FROM dbo.AuditLog WHERE ActorUserId = @uid');
        await pool.request().input('uid', sql.UniqueIdentifier, uid).query('DELETE FROM dbo.ChatSessions WHERE UserId = @uid');
        await pool.request().input('uid', sql.UniqueIdentifier, uid).query('DELETE FROM dbo.Users WHERE UserId = @uid');
      }
      const after = await getCounts(pool);
      if (after.u !== baseline.u || after.p !== baseline.p || after.s !== baseline.s || after.b !== baseline.b) {
        console.error('BASELINE MISMATCH:', { baseline, after });
        cleanupFailed = true;
      }
    } catch (cleanErr) {
      console.error('CLEANUP ERROR:', cleanErr);
      cleanupFailed = true;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await new Promise((r) => server.close(r));
    await pool.close();
    await appPool.close();
    if (cleanupFailed) process.exit(1);
  }
  console.log('=== PROFILE SMOKE TESTS PASSED ===');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
