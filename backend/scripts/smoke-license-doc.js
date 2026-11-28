'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sql = require('mssql');
const bcrypt = require('bcryptjs');
const { loadConfig } = require('../src/config');
const { createSqlModels } = require('../src/models');
const { createApp } = require('../src/app');

const PDF_MIN = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'ascii');
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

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
  console.log('=== PETCARE AI HUB LICENSE DOC SMOKE TESTS (REAL SQL SERVER 2022) ===');
  const tmpPub = fs.mkdtempSync(path.join(os.tmpdir(), 'petcare-smoke-lic-pub-'));
  const tmpPriv = fs.mkdtempSync(path.join(os.tmpdir(), 'petcare-smoke-lic-priv-'));
  const config = loadConfig({
    ...process.env,
    STORAGE_DRIVER: 'local',
    UPLOAD_DIR: tmpPub,
    PRIVATE_UPLOAD_DIR: tmpPriv
  });

  const { models, pool: appPool } = await createSqlModels(config.db);
  const app = createApp({ models, config });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const baseUrl = `${origin}/api/v1`;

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
  const createdProviderIds = [];
  const suffix = crypto.randomBytes(4).toString('hex');
  const password = 'SmokePass123!';
  const passwordHash = await bcrypt.hash(password, 10);

  let cleanupError = null;

  try {
    // 1. Tạo admin + 2 provider đã duyệt
    const adminId = crypto.randomUUID();
    const prov1UserId = crypto.randomUUID();
    const prov2UserId = crypto.randomUUID();
    const prov1Id = `smoke-lic-1-${suffix}`;
    const prov2Id = `smoke-lic-2-${suffix}`;
    createdUserIds.push(adminId, prov1UserId, prov2UserId);
    createdProviderIds.push(prov1Id, prov2Id);

    for (const [pid, pname] of [[prov1Id, 'Smoke Clinic 1'], [prov2Id, 'Smoke Clinic 2']]) {
      await pool.request()
        .input('id', sql.VarChar(50), pid)
        .input('name', sql.NVarChar(120), pname)
        .query(`INSERT INTO dbo.Providers (ProviderId, Name, Area, Type, IsActive, IsSample) VALUES (@id, @name, N'Quận 1', 'clinic', 1, 0)`);
    }

    const adminEmail = `smoke_lic_admin_${suffix}@test.local`;
    const prov1Email = `smoke_lic_p1_${suffix}@test.local`;
    const prov2Email = `smoke_lic_p2_${suffix}@test.local`;

    await pool.request()
      .input('id', sql.UniqueIdentifier, adminId)
      .input('email', sql.VarChar(150), adminEmail)
      .input('phone', sql.VarChar(20), `0901${suffix.slice(0, 6)}`)
      .input('hash', sql.VarChar(255), passwordHash)
      .query(`INSERT INTO dbo.Users (UserId, Role, Status, FullName, Email, Phone, PasswordHash) VALUES (@id, 'admin', 'active', N'Smoke Admin', @email, @phone, @hash)`);

    for (const [uid, email, pid, ph] of [
      [prov1UserId, prov1Email, prov1Id, `0902${suffix.slice(0, 6)}`],
      [prov2UserId, prov2Email, prov2Id, `0903${suffix.slice(0, 6)}`]
    ]) {
      await pool.request()
        .input('id', sql.UniqueIdentifier, uid)
        .input('email', sql.VarChar(150), email)
        .input('phone', sql.VarChar(20), ph)
        .input('hash', sql.VarChar(255), passwordHash)
        .input('pid', sql.VarChar(50), pid)
        .query(`INSERT INTO dbo.Users (UserId, Role, Status, FullName, Email, Phone, PasswordHash, ProviderId) VALUES (@id, 'provider', 'active', N'Smoke Provider', @email, @phone, @hash, @pid)`);
    }

    const login = async (email) => {
      const r = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: email, password })
      });
      const j = await r.json();
      assertOk(r.status === 200 && j.data?.token, `Login failed for ${email}: ${r.status}`);
      return j.data.token;
    };

    const adminToken = await login(adminEmail);
    const prov1Token = await login(prov1Email);
    const prov2Token = await login(prov2Email);

    // 2. Provider 1 tải PDF
    const fd1 = new FormData();
    fd1.append('document', new Blob([PDF_MIN], { type: 'application/pdf' }), 'lic.pdf');
    let res = await fetch(`${baseUrl}/provider/profile/license-document`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${prov1Token}` },
      body: fd1
    });
    assertOk(res.status === 200, `PUT PDF failed: ${res.status}`);

    const dbRow1 = await pool.request()
      .input('id', sql.VarChar(50), prov1Id)
      .query(`SELECT LicenseDocKey, LicenseDocMime, LicenseDocUpdatedAt FROM dbo.Providers WHERE ProviderId = @id`);
    const { LicenseDocKey: pdfKey, LicenseDocMime: pdfMime, LicenseDocUpdatedAt: pdfAt } = dbRow1.recordset[0];
    assertOk(pdfKey && pdfMime === 'application/pdf' && pdfAt, 'DB missing 3 LicenseDoc columns');
    assertOk(fs.existsSync(path.join(tmpPriv, pdfKey)), 'PDF file not found in privateDir');
    assertOk(!fs.existsSync(path.join(tmpPub, pdfKey)), 'PDF file leaked into uploadDir');

    // 3. GET /uploads/<key> -> 404
    res = await fetch(`${origin}/uploads/${pdfKey}`);
    assertOk(res.status === 404, `Expected 404 for /uploads/${pdfKey}, got ${res.status}`);

    // 4. Provider 1 GET -> đúng byte
    res = await fetch(`${baseUrl}/provider/profile/license-document`, {
      headers: { Authorization: `Bearer ${prov1Token}` }
    });
    assertOk(res.status === 200, `Provider GET failed: ${res.status}`);
    assertOk(Buffer.from(await res.arrayBuffer()).equals(PDF_MIN), 'Provider GET bytes mismatch');

    // 5. Provider 2 GET -> 404 (không đọc được của provider 1)
    res = await fetch(`${baseUrl}/provider/profile/license-document`, {
      headers: { Authorization: `Bearer ${prov2Token}` }
    });
    assertOk(res.status === 404, `Provider 2 GET expected 404, got ${res.status}`);

    // 6. Admin GET -> đúng byte + đúng 1 dòng AuditLog license_doc_viewed
    res = await fetch(`${baseUrl}/admin/providers/${prov1Id}/license-document`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assertOk(res.status === 200, `Admin GET failed: ${res.status}`);
    assertOk(Buffer.from(await res.arrayBuffer()).equals(PDF_MIN), 'Admin GET bytes mismatch');

    const auditCountRes = await pool.request()
      .input('tid', sql.VarChar(100), prov1Id)
      .query(`SELECT COUNT(*) AS cnt FROM dbo.AuditLog WHERE Action = 'license_doc_viewed' AND TargetId = @tid`);
    assertOk(auditCountRes.recordset[0].cnt === 1, `Expected 1 license_doc_viewed audit, got ${auditCountRes.recordset[0].cnt}`);

    // 7. Thay bằng PNG -> tệp PDF cũ biến mất
    const fd2 = new FormData();
    fd2.append('document', new Blob([PNG_1X1], { type: 'image/png' }), 'lic.png');
    res = await fetch(`${baseUrl}/provider/profile/license-document`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${prov1Token}` },
      body: fd2
    });
    assertOk(res.status === 200, `PUT PNG failed: ${res.status}`);
    assertOk(!fs.existsSync(path.join(tmpPriv, pdfKey)), 'Old PDF file was not removed');

    const dbRow2 = await pool.request()
      .input('id', sql.VarChar(50), prov1Id)
      .query(`SELECT LicenseDocKey FROM dbo.Providers WHERE ProviderId = @id`);
    const pngKey = dbRow2.recordset[0].LicenseDocKey;
    assertOk(fs.existsSync(path.join(tmpPriv, pngKey)), 'New PNG file not found');

    // 8. Xóa -> 3 cột NULL, tệp biến mất
    res = await fetch(`${baseUrl}/provider/profile/license-document`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${prov1Token}` }
    });
    assertOk(res.status === 200, `DELETE failed: ${res.status}`);
    assertOk(!fs.existsSync(path.join(tmpPriv, pngKey)), 'PNG file still exists after DELETE');

    const dbRow3 = await pool.request()
      .input('id', sql.VarChar(50), prov1Id)
      .query(`SELECT LicenseDocKey, LicenseDocMime, LicenseDocUpdatedAt FROM dbo.Providers WHERE ProviderId = @id`);
    assertOk(
      dbRow3.recordset[0].LicenseDocKey === null &&
      dbRow3.recordset[0].LicenseDocMime === null &&
      dbRow3.recordset[0].LicenseDocUpdatedAt === null,
      'DB columns not NULL after DELETE'
    );

    // 9. Vi phạm CK_Providers_LicenseDoc_Trio bị SQL từ chối
    let checkRejected = false;
    try {
      await pool.request()
        .input('id', sql.VarChar(50), prov1Id)
        .query(`UPDATE dbo.Providers SET LicenseDocKey = 'licenses/broken.pdf' WHERE ProviderId = @id`);
    } catch {
      checkRejected = true;
    }
    assertOk(checkRejected, 'CK_Providers_LicenseDoc_Trio did not reject partial update');

    console.log('ALL LICENSE DOC SMOKE TESTS PASSED!');
  } finally {
    try {
      for (const uid of createdUserIds) {
        await pool.request().input('uid', sql.UniqueIdentifier, uid).query(`DELETE FROM dbo.AuditLog WHERE ActorUserId = @uid`);
        await pool.request().input('uid', sql.UniqueIdentifier, uid).query(`DELETE FROM dbo.Users WHERE UserId = @uid`);
      }
      for (const pid of createdProviderIds) {
        await pool.request().input('pid', sql.VarChar(50), pid).query(`DELETE FROM dbo.Providers WHERE ProviderId = @pid`);
      }
      const after = await getCounts(pool);
      if (after.u !== baseline.u || after.p !== baseline.p || after.s !== baseline.s || after.b !== baseline.b) {
        throw new Error(`Baseline mismatch: before=${JSON.stringify(baseline)} after=${JSON.stringify(after)}`);
      }
    } catch (err) {
      cleanupError = err;
      console.error('Cleanup error:', err.message);
    }

    fs.rmSync(tmpPub, { recursive: true, force: true });
    fs.rmSync(tmpPriv, { recursive: true, force: true });
    await new Promise((resolve) => server.close(resolve));
    await pool.close();
    await appPool.close();
  }

  if (cleanupError) {
    process.exitCode = 1;
  }
}

run().catch((err) => {
  console.error('Smoke test failed:', err);
  process.exit(1);
});
