'use strict';
/**
 * DOC-BE (F-9) smoke trên SQL Server THẬT + kho tệp riêng tư local: hồ sơ giấy tờ bác sĩ và cổng xin liên kết.
 * Cách chạy: node backend/scripts/smoke-vet-document.js   (cần migration 021; STORAGE_DRIVER=local)
 * Thoát != 0 khi một bước lỗi, khi dọn dẹp (kể cả tệp thật) lỗi hoặc khi baseline Users/Providers/Services/Bookings lệch.
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const fs = require('node:fs');
const path = require('node:path');
const sql = require('mssql');
const bcrypt = require('bcryptjs');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { loadConfig } = require('../src/config');
const { createSqlModels } = require('../src/models');
const { createApp } = require('../src/app');
const { todayInTz, addDays } = require('../src/utils/time');

const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'ascii');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

async function getCounts(pool) {
  const r = await pool.request().query(`
    SELECT (SELECT COUNT(*) FROM dbo.Users) AS u, (SELECT COUNT(*) FROM dbo.Providers) AS p,
           (SELECT COUNT(*) FROM dbo.Services) AS s, (SELECT COUNT(*) FROM dbo.Bookings) AS b,
           (SELECT COUNT(*) FROM dbo.Vet_Facilities) AS vf, (SELECT COUNT(*) FROM dbo.Vet_Documents) AS vd,
           (SELECT COUNT(*) FROM dbo.AuditLog) AS al`);
  return r.recordset[0];
}

async function run() {
  console.log('=== PETCARE AI HUB DOC-BE VET-DOCUMENT SMOKE (REAL SQL SERVER) ===');
  const config = loadConfig();
  assert.equal(config.storage.driver, 'local', 'smoke này cần STORAGE_DRIVER=local để kiểm tệp trên đĩa');
  const privateDir = config.storage.privateDir;
  const { models, pool: appPool } = await createSqlModels(config.db);
  const app = createApp({ models, config });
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
  async function upload(token, type, buf, filename) {
    const fd = new FormData();
    fd.append('document', new Blob([buf]), filename);
    const res = await fetch(`${baseUrl}/vet/profile/documents/${type}`, { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: fd });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  }
  async function raw(p, token) {
    const res = await fetch(`${baseUrl}${p}`, { headers: { Authorization: `Bearer ${token}` } });
    return { status: res.status, buf: Buffer.from(await res.arrayBuffer()) };
  }
  const refOf = async (vetId, type) => (await q('SELECT FileKey, Mime FROM dbo.Vet_Documents WHERE VetId = @v AND DocType = @t', { v: [sql.UniqueIdentifier, vetId], t: [sql.VarChar(20), type] })).recordset[0];
  const onDisk = (key) => fs.existsSync(path.join(privateDir, key));
  const auditRows = async (action, target) => (await q('SELECT ActorUserId, Action, TargetType, TargetId, Detail FROM dbo.AuditLog WHERE Action = @a AND TargetId = @t', { a: [sql.VarChar(40), action], t: [sql.VarChar(50), target] })).recordset;

  const today = todayInTz(new Date(), config.timezone);
  const day = (n) => addDays(today, n);
  const tag = Date.now();
  const suffix = String(tag).slice(-6);
  const pA = `smoke-vd-a-${tag}`;
  const pB = `smoke-vd-b-${tag}`;
  const providerIds = [pA, pB];
  const pw = 'SmokePass123!';
  const mkU = (k, role, pid, n, lic) => ({ id: crypto.randomUUID(), email: `smoke_vd_${k}_${tag}@example.com`, phone: `0${n}${suffix}`, role, pid, name: `Smoke VD ${k}`, lic: lic || null, exp: lic ? day(500) : null });
  const users = {
    admin: mkU('admin', 'admin', null, 961), provA: mkU('provA', 'provider', pA, 962), provB: mkU('provB', 'provider', pB, 963),
    vet1: mkU('vet1', 'vet', null, 964, `SMKVD1${suffix}`), vet2: mkU('vet2', 'vet', null, 965, `SMKVD2${suffix}`),
    vetFac: mkU('vetFac', 'vet', pA, 966, `SMKVD3${suffix}`), vetOther: mkU('vetOther', 'vet', null, 967, `SMKVD4${suffix}`)
  };
  const seededIds = Object.values(users).map((u) => u.id);
  const tok = {};
  const login = async (email) => (await api('POST', '/auth/login', { body: { identifier: email, password: pw } })).data?.token;
  const keysToClean = new Set();
  const trackKeys = async () => {
    const rows = (await q(`SELECT FileKey FROM dbo.Vet_Documents WHERE VetId IN (${seededIds.map((id) => `'${id}'`).join(',')})`)).recordset;
    rows.forEach((r) => keysToClean.add(r.FileKey));
  };

  try {
    await step('a. Migration 021: bảng + PK + CK_VetDocuments_Type hiệu lực, trùng (VetId, DocType) bị từ chối', async () => {
      assert.equal((await q(`SELECT 1 AS x FROM sys.tables WHERE name = 'Vet_Documents'`)).recordset.length, 1);
      assert.equal((await q(`SELECT 1 AS x FROM sys.check_constraints WHERE name = 'CK_VetDocuments_Type'`)).recordset.length, 1);
      assert.equal((await q(`SELECT 1 AS x FROM sys.foreign_keys WHERE name = 'FK_VetDocuments_Users' AND delete_referential_action = 0`)).recordset.length, 1, 'FK không được cascade');
    });

    const pwHash = bcrypt.hashSync(pw, 10);
    await q(`INSERT INTO dbo.Providers (ProviderId, Name, Type, Area, IsSample, IsActive) VALUES (@a, N'Smoke VD A', 'clinic', N'Q1', 0, 1), (@b, N'Smoke VD B', 'clinic', N'Q2', 0, 1)`,
      { a: [sql.VarChar(50), pA], b: [sql.VarChar(50), pB] });
    for (const u of Object.values(users)) {
      await q(`INSERT INTO dbo.Users (UserId, Email, Phone, PasswordHash, FullName, Role, Status, ProviderId, MustChangePassword, OrgLicenseNo, OrgLicenseExpiresOn)
               VALUES (@id, @e, @ph, @h, @n, @r, 'active', @p, 0, @l, @x)`, {
        id: [sql.UniqueIdentifier, u.id], e: [sql.VarChar(120), u.email], ph: [sql.VarChar(20), u.phone], h: [sql.VarChar(200), pwHash],
        n: [sql.NVarChar(100), u.name], r: [sql.VarChar(20), u.role], p: [sql.VarChar(50), u.pid], l: [sql.VarChar(50), u.lic], x: [sql.Date, u.exp]
      });
    }
    await q(`INSERT INTO dbo.Vet_Facilities (VetId, ProviderId, Status, DecidedAt) VALUES (@v, @p, 'active', SYSUTCDATETIME())`, { v: [sql.UniqueIdentifier, users.vetFac.id], p: [sql.VarChar(50), pA] });
    for (const [k, u] of Object.entries(users)) tok[k] = await login(u.email);
    assert.ok(Object.values(tok).every(Boolean), 'đăng nhập seed thất bại');

    await step('a2. CHECK loại lạ và khóa chính trùng bị SQL Server từ chối', async () => {
      await assert.rejects(() => q(`INSERT INTO dbo.Vet_Documents (VetId, DocType, FileKey, Mime) VALUES (@v, 'cccd', 'x', 'application/pdf')`, { v: [sql.UniqueIdentifier, users.vet1.id] }), /CK_VetDocuments_Type/);
      await q(`INSERT INTO dbo.Vet_Documents (VetId, DocType, FileKey, Mime) VALUES (@v, 'other', 'vet-docs/smoke-dup.pdf', 'application/pdf')`, { v: [sql.UniqueIdentifier, users.vet1.id] });
      await assert.rejects(() => q(`INSERT INTO dbo.Vet_Documents (VetId, DocType, FileKey, Mime) VALUES (@v, 'other', 'vet-docs/smoke-dup2.pdf', 'application/pdf')`, { v: [sql.UniqueIdentifier, users.vet1.id] }), /PK_Vet_Documents/);
      await q('DELETE FROM dbo.Vet_Documents WHERE VetId = @v', { v: [sql.UniqueIdentifier, users.vet1.id] });
    });

    await step('b. Tải PDF/PNG/JPG hợp lệ → 200; .txt, giả đuôi .pdf, nhiều tệp → từ chối; thay tệp xóa tệp cũ; xóa degree 422, xóa other OK', async () => {
      assert.equal((await upload(tok.vet1, 'practice_license', PDF, 'a.pdf')).status, 200);
      assert.equal((await upload(tok.vet1, 'degree', PNG, 'b.png')).status, 200);
      assert.equal((await upload(tok.vet1, 'other', JPG, 'c.jpg')).status, 200);
      await trackKeys();
      assert.equal((await upload(tok.vet1, 'other', Buffer.from('hello text'), 'x.txt')).status, 422);
      assert.equal((await upload(tok.vet1, 'other', Buffer.from('not a pdf at all'), 'fake.pdf')).status, 422);
      assert.equal((await upload(tok.vet1, 'other', Buffer.alloc(5 * 1024 * 1024 + 10, 0x25), 'big.pdf')).status, 413);
      const fd = new FormData();
      fd.append('document', new Blob([PDF]), 'a.pdf');
      fd.append('document', new Blob([PDF]), 'b.pdf');
      const multi = await fetch(`${baseUrl}/vet/profile/documents/other`, { method: 'PUT', headers: { Authorization: `Bearer ${tok.vet1}` }, body: fd });
      assert.ok([413, 422].includes(multi.status), `nhiều tệp: ${multi.status}`);
      const before = await refOf(users.vet1.id, 'degree');
      assert.ok(onDisk(before.FileKey));
      assert.equal((await upload(tok.vet1, 'degree', PDF, 'b2.pdf')).status, 200);
      await trackKeys();
      assert.ok(!onDisk(before.FileKey), 'tệp cũ phải biến khỏi đĩa');
      const del = await api('DELETE', '/vet/profile/documents/degree', { token: tok.vet1 });
      assert.equal(del.status, 422); assert.equal(del.body.code, 'document_required');
      const oth = await refOf(users.vet1.id, 'other');
      assert.equal((await api('DELETE', '/vet/profile/documents/other', { token: tok.vet1 })).status, 200);
      assert.ok(!onDisk(oth.FileKey));
    });

    await step('c. Bác sĩ tải lại đúng nội dung của mình; token bác sĩ khác không dùng được route admin/provider', async () => {
      const own = await raw('/vet/profile/documents/practice_license', tok.vet1);
      assert.equal(own.status, 200); assert.deepEqual(own.buf, PDF);
      assert.equal((await raw(`/admin/users/${users.vet1.id}/vet-documents/degree`, tok.vet2)).status, 403);
      assert.equal((await raw(`/provider/vet-links/${users.vet1.id}/documents/degree`, tok.vet2)).status, 403);
      assert.equal((await raw('/vet/profile/documents/degree', tok.vet2)).status, 404, 'bác sĩ khác chỉ thấy tệp của chính mình (chưa có)');
    });

    await step('d. Cổng: thiếu hồ sơ → 422 profile_incomplete kèm missing đúng; đủ → 201 pending; vet do cơ sở tạo không bị ảnh hưởng', async () => {
      const r1 = await api('POST', '/vet/facilities/requests', { token: tok.vet2, body: { providerId: pB } });
      assert.equal(r1.status, 422); assert.equal(r1.body.code, 'profile_incomplete');
      assert.deepEqual(r1.body.data.missing, ['specialty', 'qualifications', 'experienceYears', 'doc_practice_license', 'doc_degree']);
      assert.equal((await api('PUT', '/auth/me', { token: tok.vet2, body: { specialty: 'Nội', qualifications: 'DVM', experienceYears: 0 } })).status, 200);
      const r2 = await api('POST', '/vet/facilities/requests', { token: tok.vet2, body: { providerId: pB } });
      assert.deepEqual(r2.body.data.missing, ['doc_practice_license', 'doc_degree']);
      assert.equal((await upload(tok.vet2, 'practice_license', PDF, 'l.pdf')).status, 200);
      assert.equal((await upload(tok.vet2, 'degree', PNG, 'd.png')).status, 200);
      await trackKeys();
      const r3 = await api('POST', '/vet/facilities/requests', { token: tok.vet2, body: { providerId: pB } });
      assert.equal(r3.status, 201, JSON.stringify(r3.body));
      const link = (await q('SELECT Status FROM dbo.Vet_Facilities WHERE VetId = @v AND ProviderId = @p', { v: [sql.UniqueIdentifier, users.vet2.id], p: [sql.VarChar(50), pB] })).recordset[0];
      assert.equal(link.Status, 'pending');
      const fac = await api('GET', '/vet/facilities', { token: tok.vetFac });
      assert.equal(fac.status, 200, 'liên kết active hiện có không bị ảnh hưởng');
    });

    await step('e. Admin xem tệp → nội dung đúng + 1 dòng audit vet_doc_viewed chỉ có type', async () => {
      const r = await raw(`/admin/users/${users.vet1.id}/vet-documents/practice_license`, tok.admin);
      assert.equal(r.status, 200); assert.deepEqual(r.buf, PDF);
      assert.equal((await raw(`/admin/users/${users.provA.id}/vet-documents/degree`, tok.admin)).status, 404);
      const rows = (await auditRows('vet_doc_viewed', users.vet1.id)).filter((x) => x.ActorUserId && String(x.ActorUserId).toLowerCase() === users.admin.id);
      assert.equal(rows.length, 1);
      assert.deepEqual(JSON.parse(rows[0].Detail), { type: 'practice_license' });
    });

    await step('f. Cơ sở có liên kết pending xem 3 loại + audit; license_renewal → 404; cơ sở không liên kết/liên kết removed → 404', async () => {
      const p = (ty) => `/provider/vet-links/${users.vet2.id}/documents/${ty}`;
      assert.equal((await raw(p('practice_license'), tok.provB)).status, 200);
      assert.equal((await raw(p('degree'), tok.provB)).status, 200);
      assert.equal((await raw(p('license_renewal'), tok.provB)).status, 404);
      assert.equal((await raw(p('degree'), tok.provA)).status, 404);
      const list = await api('GET', '/provider/vet-links?status=pending', { token: tok.provB });
      const it = (list.data.items || list.data).find((x) => x.vetId === users.vet2.id);
      assert.deepEqual(it.documents.map((d) => d.type).sort(), ['degree', 'practice_license']);
      const viewed = (await auditRows('vet_doc_viewed', users.vet2.id)).filter((x) => String(x.ActorUserId).toLowerCase() === users.provB.id);
      assert.equal(viewed.length, 2, '2 lượt xem thành công; license_renewal và cơ sở khác là 404 nên không audit');
      await q(`UPDATE dbo.Vet_Facilities SET Status = 'removed' WHERE VetId = @v AND ProviderId = @p`, { v: [sql.UniqueIdentifier, users.vet2.id], p: [sql.VarChar(50), pB] });
      assert.equal((await raw(p('degree'), tok.provB)).status, 404);
      const list2 = await api('GET', '/provider/vet-links?status=removed', { token: tok.provB });
      assert.deepEqual((list2.data.items || list2.data).find((x) => x.vetId === users.vet2.id).documents, []);
    });

    await step('g. Gia hạn: thiếu tệp 422; có tệp → OK; admin duyệt thay practice_license, dòng/tệp cũ biến mất; từ chối dọn tệp', async () => {
      const req = (d) => ({ token: tok.vet1, body: { licenseExpiresOn: d } });
      const no = await api('PUT', '/auth/me', req(day(800)));
      assert.equal(no.status, 422); assert.equal(no.body.code, 'renewal_document_required');
      assert.equal((await upload(tok.vet1, 'license_renewal', PNG, 'moi.png')).status, 200);
      await trackKeys();
      assert.equal((await api('PUT', '/auth/me', req(day(800)))).status, 200);
      assert.equal((await api('DELETE', '/vet/profile/documents/license_renewal', { token: tok.vet1 })).status, 409);
      const oldLic = await refOf(users.vet1.id, 'practice_license');
      const renewal = await refOf(users.vet1.id, 'license_renewal');
      // v2.1: đang có yêu cầu chờ → không thay được tệp gia hạn; nội dung tệp đã nộp không đổi
      const swap = await upload(tok.vet1, 'license_renewal', PDF, 'thay-the.pdf');
      assert.equal(swap.status, 409); assert.equal(swap.body.code, 'renewal_pending');
      assert.equal((await refOf(users.vet1.id, 'license_renewal')).FileKey, renewal.FileKey);
      assert.deepEqual(fs.readFileSync(path.join(privateDir, renewal.FileKey)), PNG, 'nội dung tệp gia hạn đã nộp không đổi');
      assert.equal((await api('POST', `/admin/users/${users.vet1.id}/license-renewal/approve`, { token: tok.admin, body: { expiresOn: day(800) } })).status, 200);
      const newLic = await refOf(users.vet1.id, 'practice_license');
      assert.equal(newLic.FileKey, renewal.FileKey);
      assert.equal(await refOf(users.vet1.id, 'license_renewal'), undefined);
      assert.ok(!onDisk(oldLic.FileKey), 'tệp CCHN cũ phải biến khỏi đĩa');
      assert.deepEqual((await raw('/vet/profile/documents/practice_license', tok.vet1)).buf, PNG);
      assert.equal((await upload(tok.vet1, 'license_renewal', PDF, 'm2.pdf')).status, 200);
      await trackKeys();
      const ren2 = await refOf(users.vet1.id, 'license_renewal');
      assert.equal((await api('PUT', '/auth/me', req(day(900)))).status, 200);
      assert.equal((await api('POST', `/admin/users/${users.vet1.id}/license-renewal/reject`, { token: tok.admin })).status, 200);
      assert.equal(await refOf(users.vet1.id, 'license_renewal'), undefined);
      assert.ok(!onDisk(ren2.FileKey), 'tệp gia hạn bị từ chối phải biến khỏi đĩa');
    });

    await step('h. Khóa tài khoản bác sĩ GIỮ tệp', async () => {
      const ref = await refOf(users.vet1.id, 'degree');
      assert.equal((await api('POST', `/admin/users/${users.vet1.id}/disable`, { token: tok.admin })).status, 200);
      assert.ok(await refOf(users.vet1.id, 'degree'));
      assert.ok(onDisk(ref.FileKey));
    });

    await step('i. DTO không có FileKey/đường dẫn/mime nội bộ', async () => {
      const bodies = [
        JSON.stringify((await api('GET', '/auth/me', { token: tok.vet2 })).body),
        JSON.stringify((await api('GET', '/admin/users?role=vet', { token: tok.admin })).body),
        JSON.stringify((await api('GET', '/provider/vet-links', { token: tok.provA })).body)
      ];
      for (const b of bodies) for (const s of ['vet-docs/', 'FileKey', 'fileKey', 'application/pdf']) assert.ok(!b.includes(s), `lộ ${s}`);
    });

    await step('j. Audit hợp lệ độ dài, detail chỉ có type, không chứa tên tệp gốc hay số CCHN', async () => {
      const rows = (await q(`SELECT Action, TargetType, TargetId, Detail FROM dbo.AuditLog WHERE Action IN ('vet_doc_upload','vet_doc_clear','vet_doc_viewed') AND TargetId IN (${seededIds.map((id) => `'${id}'`).join(',')})`)).recordset;
      assert.ok(rows.length >= 5);
      for (const r of rows) {
        assert.ok(r.Action.length <= 40 && r.TargetType.length <= 20 && String(r.TargetId).length <= 50);
        assert.deepEqual(Object.keys(JSON.parse(r.Detail)), ['type']);
        for (const s of ['a.pdf', 'b.png', 'moi.png', 'SMKVD']) assert.ok(!r.Detail.includes(s));
      }
    });
  } finally {
    let cleanupFailed = false;
    try {
      await trackKeys().catch(() => {});
      for (const key of keysToClean) {
        try { fs.unlinkSync(path.join(privateDir, key)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      }
      for (const uid of seededIds) {
        await q('DELETE FROM dbo.Vet_Documents WHERE VetId = @u', { u: [sql.UniqueIdentifier, uid] });
        await q('DELETE FROM dbo.AuditLog WHERE ActorUserId = @u OR TargetId = @t', { u: [sql.UniqueIdentifier, uid], t: [sql.VarChar(50), uid] });
        await q('DELETE FROM dbo.Vet_Facilities WHERE VetId = @u', { u: [sql.UniqueIdentifier, uid] });
      }
      for (const pid of providerIds) await q('DELETE FROM dbo.Vet_Facilities WHERE ProviderId = @p', { p: [sql.VarChar(50), pid] });
      for (const uid of seededIds) await q('UPDATE dbo.Users SET ApprovedBy = NULL WHERE ApprovedBy = @u', { u: [sql.UniqueIdentifier, uid] });
      for (const uid of seededIds) await q('DELETE FROM dbo.Users WHERE UserId = @u', { u: [sql.UniqueIdentifier, uid] });
      for (const pid of providerIds) await q('DELETE FROM dbo.Providers WHERE ProviderId = @p', { p: [sql.VarChar(50), pid] });
      const after = await getCounts(pool);
      if (!['u', 'p', 's', 'b', 'vf', 'vd', 'al'].every((k) => after[k] === baseline[k])) {
        failed++;
        console.error(`[FAIL] Baseline lệch: ${JSON.stringify(baseline)} -> ${JSON.stringify(after)}`);
      } else {
        console.log(`[PASS] Baseline khôi phục: ${JSON.stringify(after)}`);
      }
    } catch (e) {
      cleanupFailed = true;
      console.error('[CLEANUP ERROR]', e.message);
    }
    await pool.close();
    if (appPool && typeof appPool.close === 'function') await appPool.close();
    await new Promise((r) => server.close(r));
    if (failed > 0 || cleanupFailed) process.exitCode = 1;
    else console.log('\n=== VET-DOCUMENT SMOKE: ALL PASSED ===');
  }
}

run().catch((e) => { console.error('Fatal error during vet-document smoke:', e); process.exitCode = 1; });
