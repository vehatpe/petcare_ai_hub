'use strict';
/**
 * R2A smoke trên SQL Server THẬT: migration 023 + quên/đặt lại mật khẩu + mật khẩu tạm của admin.
 * Cách chạy: node backend/scripts/smoke-password-reset.js   (cần migration 023: node backend/scripts/migrate.js --seed)
 * Dùng mailer GIẢ để bắt token (không gửi thư thật). Thoát != 0 khi một bước lỗi, khi dọn dẹp lỗi hoặc khi
 * baseline Users/Providers/Services/Bookings/Password_Resets/AuditLog lệch.
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const sql = require('mssql');
const bcrypt = require('bcryptjs');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { loadConfig } = require('../src/config');
const { createSqlModels } = require('../src/models');
const { createApp } = require('../src/app');

async function getCounts(pool) {
  const r = await pool.request().query(`
    SELECT (SELECT COUNT(*) FROM dbo.Users) AS u, (SELECT COUNT(*) FROM dbo.Providers) AS p,
           (SELECT COUNT(*) FROM dbo.Services) AS s, (SELECT COUNT(*) FROM dbo.Bookings) AS b,
           (SELECT COUNT(*) FROM dbo.Password_Resets) AS pr, (SELECT COUNT(*) FROM dbo.AuditLog) AS al`);
  return r.recordset[0];
}

async function run() {
  console.log('=== PETCARE AI HUB R2A PASSWORD RESET SMOKE (REAL SQL SERVER) ===');
  const config = loadConfig();
  assert.notEqual(config.nodeEnv, 'production', 'smoke tạo tài khoản thử, không chạy với NODE_ENV=production');
  config.passwordReset.minResponseMs = 0;
  const { models } = await createSqlModels(config.db);
  const sent = [];
  const mailer = { async send(m) { sent.push(m); return { sent: true }; } };
  const app = createApp({ models, config, mailer });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
  const pool = await new sql.ConnectionPool({
    server: config.db.server, port: config.db.port, user: config.db.user, password: config.db.password, database: config.db.database,
    options: { encrypt: config.db.encrypt, trustServerCertificate: config.db.trustServerCertificate }
  }).connect();
  const q = (text, inputs) => {
    const r = pool.request();
    for (const [k, [t, v]] of Object.entries(inputs || {})) r.input(k, t, v);
    return r.query(text);
  };
  const baseline = await getCounts(pool);
  console.log(`Baseline: ${JSON.stringify(baseline)}`);

  let failed = 0;
  async function step(name, fn) {
    try {
      const detail = await fn();
      console.log(`[PASS] ${name}${detail ? ' - ' + detail : ''}`);
    } catch (e) {
      failed++;
      console.error(`[FAIL] ${name} - ${e.message}`);
    }
  }
  async function api(method, p, { token, body } = {}) {
    const res = await fetch(`${baseUrl}${p}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, body: json, data: json.data };
  }
  const tag = crypto.randomBytes(4).toString('hex');
  const email = `smoke_pr_${tag}@example.com`;
  const adminEmail = `smoke_pr_admin_${tag}@example.com`;
  const created = [];
  const flush = () => new Promise((r) => setTimeout(r, 50));
  const tokenOf = (m) => (/#token=([A-Za-z0-9_-]+)/.exec(m.text) || [])[1];

  try {
    let userId;
    let adminId;
    await step('a. migration 023: bảng + chỉ mục unique TokenHash + chỉ mục (UserId, CreatedAt)', async () => {
      const r = await q(`SELECT i.name, i.is_unique FROM sys.indexes i WHERE i.object_id = OBJECT_ID('dbo.Password_Resets') AND i.name IN ('UX_Password_Resets_TokenHash','IX_Password_Resets_User')`);
      assert.equal(r.recordset.length, 2);
      assert.equal(r.recordset.find((x) => x.name === 'UX_Password_Resets_TokenHash').is_unique, true);
      const fk = await q(`SELECT delete_referential_action_desc AS d FROM sys.foreign_keys WHERE name = 'FK_Password_Resets_Users'`);
      assert.equal(fk.recordset[0].d, 'CASCADE');
    });

    await step('b. tạo tài khoản thử + admin thử', async () => {
      const reg = await api('POST', '/auth/register', { body: { role: 'customer', fullName: 'Smoke Reset', email, phone: `09${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, password: 'matkhau123' } });
      assert.equal(reg.status, 201, JSON.stringify(reg.body));
      userId = reg.data.user.id;
      created.push(userId);
      adminId = crypto.randomUUID();
      await models.users.create({ id: adminId, role: 'admin', status: 'active', fullName: 'Smoke Admin', email: adminEmail, phone: `08${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, passwordHash: await bcrypt.hash('AdminPass123', config.bcryptCost), createdAt: new Date().toISOString() });
      created.push(adminId);
    });

    let token1;
    await step('c. forgot-password: email có/không tồn tại cùng phản hồi; chỉ lưu SHA-256 của token', async () => {
      const a = await api('POST', '/auth/forgot-password', { body: { email } });
      const b = await api('POST', '/auth/forgot-password', { body: { email: `khong_${tag}@example.com` } });
      assert.equal(a.status, 200);
      assert.deepEqual(a.body, b.body);
      await flush();
      assert.equal(sent.length, 1);
      token1 = tokenOf(sent[0]);
      assert.match(token1, /^[A-Za-z0-9_-]{43}$/);
      const hash = crypto.createHash('sha256').update(token1, 'utf8').digest('hex');
      const rows = (await q('SELECT TokenHash, UsedAt, ExpiresAt, CreatedAt FROM dbo.Password_Resets WHERE UserId = @u', { u: [sql.UniqueIdentifier, userId] })).recordset;
      assert.equal(rows.length, 1);
      assert.equal(rows[0].TokenHash, hash);
      assert.equal(rows[0].UsedAt, null);
      assert.equal(rows[0].ExpiresAt - rows[0].CreatedAt, 30 * 60 * 1000);
    });

    await step('d. yêu cầu thứ hai vô hiệu hóa token đầu; trần 3 yêu cầu/giờ', async () => {
      await api('POST', '/auth/forgot-password', { body: { email } });
      await api('POST', '/auth/forgot-password', { body: { email } });
      await api('POST', '/auth/forgot-password', { body: { email } });
      await flush();
      assert.equal(sent.length, 3, 'yêu cầu thứ 4 không được gửi');
      const old = await api('POST', '/auth/reset-password', { body: { token: token1, newPassword: 'MatKhauMoi99' } });
      assert.equal(old.status, 400);
      const open = (await q('SELECT COUNT(*) AS n FROM dbo.Password_Resets WHERE UserId = @u AND UsedAt IS NULL', { u: [sql.UniqueIdentifier, userId] })).recordset[0].n;
      assert.equal(open, 1);
    });

    await step('e. reset thành công; dùng lại → 400; phiên cũ bị thu hồi; đăng nhập mật khẩu mới', async () => {
      const oldSession = (await api('POST', '/auth/login', { body: { identifier: email, password: 'matkhau123' } })).data.token;
      const token = tokenOf(sent[2]);
      const ok = await api('POST', '/auth/reset-password', { body: { token, newPassword: 'MatKhauMoi99' } });
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      assert.equal((await api('POST', '/auth/reset-password', { body: { token, newPassword: 'KhacNua12345' } })).status, 400);
      const stale = await api('GET', '/auth/me', { token: oldSession });
      assert.equal(stale.status, 401);
      assert.equal((await api('POST', '/auth/login', { body: { identifier: email, password: 'MatKhauMoi99' } })).status, 200);
      const al = (await q(`SELECT COUNT(*) AS n FROM dbo.AuditLog WHERE Action = 'password_reset' AND TargetId = @t`, { t: [sql.VarChar(50), userId] })).recordset[0].n;
      assert.equal(al, 1);
    });

    await step('f. hết hạn → 400; hai reset song song cùng token → đúng một thành công', async () => {
      await q(`UPDATE dbo.Password_Resets SET CreatedAt = DATEADD(HOUR, -2, SYSUTCDATETIME()), ExpiresAt = DATEADD(HOUR, -2, ExpiresAt), UsedAt = COALESCE(UsedAt, SYSUTCDATETIME()) WHERE UserId = @u`, { u: [sql.UniqueIdentifier, userId] });
      sent.length = 0;
      await api('POST', '/auth/forgot-password', { body: { email } });
      await flush();
      const token = tokenOf(sent[0]);
      await q(`UPDATE dbo.Password_Resets SET ExpiresAt = DATEADD(MINUTE, -1, SYSUTCDATETIME()) WHERE UserId = @u AND UsedAt IS NULL`, { u: [sql.UniqueIdentifier, userId] });
      assert.equal((await api('POST', '/auth/reset-password', { body: { token, newPassword: 'MatKhauMoi77' } })).status, 400, 'hết hạn');
      await q(`UPDATE dbo.Password_Resets SET CreatedAt = DATEADD(HOUR, -2, SYSUTCDATETIME()) WHERE UserId = @u`, { u: [sql.UniqueIdentifier, userId] });
      await api('POST', '/auth/forgot-password', { body: { email } });
      await flush();
      const token2 = tokenOf(sent[1]);
      const [x, y] = await Promise.all([
        api('POST', '/auth/reset-password', { body: { token: token2, newPassword: 'SongSongAA11' } }),
        api('POST', '/auth/reset-password', { body: { token: token2, newPassword: 'SongSongBB22' } })
      ]);
      assert.deepEqual([x.status, y.status].sort(), [200, 400]);
    });

    await step('g. admin đặt mật khẩu tạm: đăng nhập được, bắt đổi mật khẩu, audit không có mật khẩu', async () => {
      const admin = await api('POST', '/auth/login', { body: { identifier: adminEmail, password: 'AdminPass123' } });
      assert.equal(admin.status, 200);
      const r = await api('POST', `/admin/users/${userId}/temp-password`, { token: admin.data.token });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const temp = r.data.temporaryPassword;
      const login = await api('POST', '/auth/login', { body: { identifier: email, password: temp } });
      assert.equal(login.status, 200);
      assert.equal(login.data.user.mustChangePassword, true);
      const detail = (await q(`SELECT Detail FROM dbo.AuditLog WHERE Action = 'temp_password_set' AND TargetId = @t`, { t: [sql.VarChar(50), userId] })).recordset;
      assert.equal(detail.length, 1);
      assert.ok(!String(detail[0].Detail || '').includes(temp));
      assert.equal((await api('POST', `/admin/users/${adminId}/temp-password`, { token: admin.data.token })).status, 403);
    });
  } finally {
    try {
      const ids = created.map((id) => `'${id}'`).join(',');
      if (created.length) {
        // AuditLog có FK -> Users: xóa dòng audit TRƯỚC khi xóa user thử (Password_Resets xóa theo CASCADE).
        await q(`DELETE FROM dbo.AuditLog WHERE ActorUserId IN (${ids}) OR TargetId IN (${ids})`);
        await q(`DELETE FROM dbo.Users WHERE UserId IN (${ids})`);
      }
    } catch (e) {
      failed++;
      console.error(`[FAIL] dọn dẹp - ${e.message}`);
    }
  }
  const after = await getCounts(pool);
  if (JSON.stringify(after) !== JSON.stringify(baseline)) {
    failed++;
    console.error(`[FAIL] baseline lệch: trước ${JSON.stringify(baseline)} sau ${JSON.stringify(after)}`);
  }
  server.close();
  await pool.close();
  console.log(failed ? `\n${failed} bước LỖI` : '\nTất cả bước đạt, baseline nguyên vẹn.');
  process.exit(failed ? 1 : 0);
}

run().catch((e) => { console.error('Smoke lỗi:', e.message); process.exit(1); });
