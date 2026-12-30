'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const sql = require('mssql');
const bcrypt = require('bcryptjs');
const crypto = require('node:crypto');
const { loadConfig } = require('../src/config');
const db = require('../src/models/db');
const { createSqlModels } = require('../src/models');
const { createApp } = require('../src/app');
const { nowInTz } = require('../src/utils/time');

function addDaysYmd(ymd, days) {
  const d = new Date(`${ymd}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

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

async function run() {
  console.log('=== PETCARE AI HUB BOOKINGS SMOKE TESTS (REAL SQL SERVER 2022) ===');
  const config = loadConfig();
  const { models, pool: appPool } = await createSqlModels(config.db);
  const app = createApp({ models, config });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;

  const pool = await new sql.ConnectionPool({
    server: config.db.server,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    database: config.db.database,
    options: { encrypt: config.db.encrypt, trustServerCertificate: config.db.trustServerCertificate }
  }).connect();

  const baseline = await getCounts(pool);
  console.log(`Baseline counts - Users: ${baseline.u}, Providers: ${baseline.p}, Services: ${baseline.s}, Bookings: ${baseline.b}`);

  let passed = 0;
  let failed = 0;
  function record(name, ok, detail = '') {
    if (ok) {
      passed++;
      console.log(`[PASS] ${name}${detail ? ' - ' + detail : ''}`);
    } else {
      failed++;
      console.error(`[FAIL] ${name}${detail ? ' - ' + detail : ''}`);
    }
  }

  async function api(method, path, { token, body } = {}) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, body: json, data: json.data };
  }

  const tag = Date.now();
  const provAId = `smoke-bk-a-${tag}`;
  const provBId = `smoke-bk-b-${tag}`;
  const provAUserId = crypto.randomUUID();
  const provBUserId = crypto.randomUUID();
  const vetAUserId = crypto.randomUUID();
  const vetA2UserId = crypto.randomUUID();
  const vetBUserId = crypto.randomUUID();
  const custEmail = `smoke_bk_cust_${tag}@example.com`;
  const provAEmail = `smoke_bk_pa_${tag}@example.com`;
  const provBEmail = `smoke_bk_pb_${tag}@example.com`;
  const vetAEmail = `smoke_bk_va_${tag}@example.com`;
  const vetA2Email = `smoke_bk_va2_${tag}@example.com`;
  const vetBEmail = `smoke_bk_vb_${tag}@example.com`;
  const createdUserIds = [provAUserId, provBUserId, vetAUserId, vetA2UserId, vetBUserId];
  let custUserId = null;

  try {
    const pwHash = bcrypt.hashSync('SmokePass123!', 10);

    // Seed Providers A & B and their staff users
    await pool.request()
      .input('pa', sql.VarChar(50), provAId)
      .input('pb', sql.VarChar(50), provBId)
      .query(`
        INSERT INTO dbo.Providers (ProviderId, Name, Type, Area, IsSample, IsActive)
        VALUES (@pa, N'Smoke Clinic A', 'clinic', N'Q1', 0, 1),
               (@pb, N'Smoke Clinic B', 'clinic', N'Q3', 0, 1);
      `);

    for (const u of [
      { id: provAUserId, email: provAEmail, phone: `0971${String(tag).slice(-6)}`, role: 'provider', pid: provAId, name: 'Smoke Prov A' },
      { id: provBUserId, email: provBEmail, phone: `0972${String(tag).slice(-6)}`, role: 'provider', pid: provBId, name: 'Smoke Prov B' },
      { id: vetAUserId, email: vetAEmail, phone: `0973${String(tag).slice(-6)}`, role: 'vet', pid: provAId, name: 'Smoke Vet A' },
      { id: vetA2UserId, email: vetA2Email, phone: `0975${String(tag).slice(-6)}`, role: 'vet', pid: provAId, name: 'Smoke Vet A2' },
      { id: vetBUserId, email: vetBEmail, phone: `0976${String(tag).slice(-6)}`, role: 'vet', pid: provBId, name: 'Smoke Vet B' }
    ]) {
      await pool.request()
        .input('id', sql.UniqueIdentifier, u.id)
        .input('email', sql.VarChar(120), u.email)
        .input('phone', sql.VarChar(20), u.phone)
        .input('hash', sql.VarChar(200), pwHash)
        .input('name', sql.NVarChar(100), u.name)
        .input('role', sql.VarChar(20), u.role)
        .input('pid', sql.VarChar(50), u.pid)
        .query(`
          INSERT INTO dbo.Users (UserId, Email, Phone, PasswordHash, FullName, Role, Status, ProviderId, MustChangePassword)
          VALUES (@id, @email, @phone, @hash, @name, @role, 'active', @pid, 0);
        `);
      if (u.role === 'vet') {
        // Từ B2, assignVet yêu cầu liên kết active trong Vet_Facilities.
        await pool.request()
          .input('vid', sql.UniqueIdentifier, u.id)
          .input('pid', sql.VarChar(50), u.pid)
          .query(`
            INSERT INTO dbo.Vet_Facilities (VetId, ProviderId, Status, DecidedAt)
            VALUES (@vid, @pid, 'active', SYSUTCDATETIME());
          `);
      }
    }

    const loginPA = await api('POST', '/auth/login', { body: { identifier: provAEmail, password: 'SmokePass123!' } });
    const loginPB = await api('POST', '/auth/login', { body: { identifier: provBEmail, password: 'SmokePass123!' } });
    const tokenPA = loginPA.data.token;
    const tokenPB = loginPB.data.token;

    // Seed Service A directly
    const svcId = `smoke-svc-${tag}`;
    await pool.request()
      .input('id', sql.VarChar(50), svcId)
      .input('pid', sql.VarChar(50), provAId)
      .query(`
        INSERT INTO dbo.Services (ServiceId, ProviderId, Category, CategoryLabel, Name, PriceVnd, Unit, SlotCapacity, DurationMinutes, IsActive)
        VALUES (@id, @pid, 'medical', N'Khám & điều trị', N'Khám Smoke Gốc', 200000, N'lần', 3, 90, 1);
      `);
    record('1. Provider A service seeded', true, `id=${svcId}`);

    // Seed Customer & login
    custUserId = crypto.randomUUID();
    createdUserIds.push(custUserId);
    await pool.request()
      .input('id', sql.UniqueIdentifier, custUserId)
      .input('email', sql.VarChar(120), custEmail)
      .input('phone', sql.VarChar(20), `0974${String(tag).slice(-6)}`)
      .input('hash', sql.VarChar(200), pwHash)
      .query(`
        INSERT INTO dbo.Users (UserId, Email, Phone, PasswordHash, FullName, Role, Status, MustChangePassword)
        VALUES (@id, @email, @phone, @hash, N'Smoke Customer', 'customer', 'active', 0);
      `);
    const loginCust = await api('POST', '/auth/login', { body: { identifier: custEmail, password: 'SmokePass123!' } });
    const tokenCust = loginCust.data.token;

    const petRes = await api('POST', '/pets', {
      token: tokenCust,
      body: { name: 'SmokePet', species: 'dog', sex: 'male', birthDate: '2024-01-01' }
    });
    const petId = petRes.data.id;

    // Compute tomorrow in config.timezone (no hardcoded dates)
    const todayYmd = nowInTz(new Date(), config.timezone).date;
    const tomorrowYmd = addDaysYmd(todayYmd, 1);

    // 2. Customer creates 3 bookings: bk1 (complete flow), bk2 (cancel flow), bk3 (race confirm)
    const bk1 = (await api('POST', '/bookings', { token: tokenCust, body: { petId, serviceId: svcId, date: tomorrowYmd, time: '07:00' } })).data;
    const bk2 = (await api('POST', '/bookings', { token: tokenCust, body: { petId, serviceId: svcId, date: tomorrowYmd, time: '10:00' } })).data;
    const bk3 = (await api('POST', '/bookings', { token: tokenCust, body: { petId, serviceId: svcId, date: tomorrowYmd, time: '14:00' } })).data;
    record('2. Customer created 3 bookings', Boolean(bk1?.id && bk2?.id && bk3?.id));

    // 3. Snapshot test: Provider updates service price/name -> existing booking keeps old snapshot
    await api('PUT', `/provider/services/${svcId}`, {
      token: tokenPA,
      body: { name: 'Khám Smoke Mới', category: 'medical', priceVnd: 500000, slotCapacity: 3 }
    });
    const listPA = await api('GET', `/provider/bookings?date=${tomorrowYmd}`, { token: tokenPA });
    const bk1Item = listPA.data.items.find((x) => x.id === bk1.id);
    record(
      '3. Snapshot preserved after service update',
      bk1Item && bk1Item.serviceName === 'Khám Smoke Gốc' && bk1Item.priceVnd === 200000,
      `serviceName=${bk1Item?.serviceName}, price=${bk1Item?.priceVnd}`
    );

    // 4. Provider B cannot access Provider A booking -> 404
    const crossRes = await api('PATCH', `/bookings/${bk1.id}/confirm`, { token: tokenPB });
    record('4. Cross-provider confirm returns 404', crossRes.status === 404, `status=${crossRes.status}`);

    // 5. Provider A confirms bk1 & assigns Vet A
    const confRes = await api('PATCH', `/bookings/${bk1.id}/confirm`, { token: tokenPA });
    const vetRes = await api('PATCH', `/bookings/${bk1.id}/vet`, { token: tokenPA, body: { vetId: vetAUserId } });
    record('5. Confirm + Assign Vet', confRes.status === 200 && vetRes.status === 200 && vetRes.data.vet?.id === vetAUserId);

    // 6. Move bk1 date to yesterday via SQL to test complete
    const yesterdayYmd = addDaysYmd(todayYmd, -1);
    await pool.request()
      .input('id', sql.UniqueIdentifier, bk1.id)
      .input('d', sql.VarChar(10), yesterdayYmd)
      .query(`UPDATE dbo.Bookings SET BookingDate = CAST(@d AS DATE) WHERE BookingId = @id`);
    // Lịch khám chỉ hoàn tất được khi đã có bệnh án (tiêm chủng không thay được).
    const step6Vet = (await api('POST', '/auth/login', { body: { identifier: vetAEmail, password: 'SmokePass123!' } })).data.token;
    const step6Mr = await api('POST', `/vet/bookings/${bk1.id}/medical-record`, {
      token: step6Vet, body: { subjective: 'Smoke 6', objective: 'o', assessment: 'a', plan: 'p' }
    });
    const compRes = await api('PATCH', `/bookings/${bk1.id}/complete`, { token: tokenPA });
    record('6. Complete past-slot booking', compRes.status === 200 && compRes.data.status === 'completed',
      `record=${step6Mr.status} ${step6Mr.body.code || ''}, complete=${compRes.status} ${compRes.body.code || ''}`);
    // Trả bk1 về trạng thái chưa có bệnh án để bước 15 kiểm lại 201 rồi 409.
    await pool.request()
      .input('id', sql.UniqueIdentifier, bk1.id)
      .query('DELETE FROM dbo.Medical_Records WHERE BookingId = @id');

    // 7. Provider A cancels bk2 with reason -> Customer sees it
    const cancelRes = await api('PATCH', `/bookings/${bk2.id}/cancel`, { token: tokenPA, body: { reason: 'Cơ sở bảo trì' } });
    const custList = await api('GET', '/bookings', { token: tokenCust });
    const bk2Cust = (custList.data.items || custList.data).find((x) => x.id === bk2.id);
    record(
      '7. Provider cancel + Customer sees reason',
      cancelRes.status === 200 && bk2Cust?.cancelledBy === 'provider' && bk2Cust?.cancelReason === 'Cơ sở bảo trì'
    );

    // 8. Parallel confirm race on bk3: one 200, one 409 invalid_transition
    const [r1, r2] = await Promise.all([
      api('PATCH', `/bookings/${bk3.id}/confirm`, { token: tokenPA }),
      api('PATCH', `/bookings/${bk3.id}/confirm`, { token: tokenPA })
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    const errRes = r1.status === 409 ? r1 : r2;
    record('8. Parallel confirm race (200 + 409 invalid_transition)', statuses[0] === 200 && statuses[1] === 409 && errRes.body.code === 'invalid_transition');

    // 9. too_early: complete future-slot confirmed bk3 -> 409 too_early
    const earlyRes = await api('PATCH', `/bookings/${bk3.id}/complete`, { token: tokenPA });
    record('9. Complete future slot returns 409 too_early', earlyRes.status === 409 && earlyRes.body.code === 'too_early');

    // 10. no-show on past-slot confirmed bk3
    await pool.request()
      .input('id', sql.UniqueIdentifier, bk3.id)
      .input('d', sql.VarChar(10), yesterdayYmd)
      .query(`UPDATE dbo.Bookings SET BookingDate = CAST(@d AS DATE) WHERE BookingId = @id`);
    const noShowRes = await api('PATCH', `/bookings/${bk3.id}/no-show`, { token: tokenPA });
    record('10. No-show past-slot booking', noShowRes.status === 200 && noShowRes.data.status === 'no_show');

    // 11. Assign Vet of another facility -> 422; already_recorded -> 409
    const bk4 = (await api('POST', '/bookings', { token: tokenCust, body: { petId, serviceId: svcId, date: tomorrowYmd, time: '15:30' } })).data;
    const otherVetRes = await api('PATCH', `/bookings/${bk4.id}/vet`, { token: tokenPA, body: { vetId: vetBUserId } });
    record('11a. Assign vet from other facility -> 422', otherVetRes.status === 422);

    await api('PATCH', `/bookings/${bk4.id}/vet`, { token: tokenPA, body: { vetId: vetAUserId } });
    const mrId = crypto.randomUUID();
    await pool.request()
      .input('mrId', sql.UniqueIdentifier, mrId)
      .input('petId', sql.UniqueIdentifier, petId)
      .input('bkId', sql.UniqueIdentifier, bk4.id)
      .input('vetId', sql.UniqueIdentifier, vetAUserId)
      .input('d', sql.VarChar(10), tomorrowYmd)
      .query(`
        INSERT INTO dbo.Medical_Records (RecordId, PetId, BookingId, VetId, VisitDate, Subjective, Objective, Assessment, PlanText)
        VALUES (@mrId, @petId, @bkId, @vetId, CAST(@d AS DATE), N'Smoke check', N'Smoke obj', N'Smoke assess', N'Smoke plan');
      `);
    const alreadyRecRes = await api('PATCH', `/bookings/${bk4.id}/vet`, { token: tokenPA, body: { vetId: vetA2UserId } });
    record('11b. Change vet after medical record -> 409 already_recorded', alreadyRecRes.status === 409 && alreadyRecRes.body.code === 'already_recorded');

    // 12. slot_passed: confirm past-slot pending bk4 -> 409 slot_passed
    await pool.request()
      .input('id', sql.UniqueIdentifier, bk4.id)
      .input('d', sql.VarChar(10), yesterdayYmd)
      .query(`UPDATE dbo.Bookings SET BookingDate = CAST(@d AS DATE) WHERE BookingId = @id`);
    const slotPassedRes = await api('PATCH', `/bookings/${bk4.id}/confirm`, { token: tokenPA });
    record('12. Confirm past slot -> 409 slot_passed', slotPassedRes.status === 409 && slotPassedRes.body.code === 'slot_passed');

    // 13. facility_inactive: Providers.IsActive=0 -> confirm -> 409 facility_inactive, then restore IsActive=1
    await pool.request().input('pa', sql.VarChar(50), provAId).query('UPDATE dbo.Providers SET IsActive = 0 WHERE ProviderId = @pa');
    const inactiveRes = await api('PATCH', `/bookings/${bk4.id}/confirm`, { token: tokenPA });
    await pool.request().input('pa', sql.VarChar(50), provAId).query('UPDATE dbo.Providers SET IsActive = 1 WHERE ProviderId = @pa');
    record('13. Facility IsActive=0 -> 409 facility_inactive', inactiveRes.status === 409 && inactiveRes.body.code === 'facility_inactive');

    // 15. Vet API: list, detail (no photo), medical-record (201 then 409), cross-vet 404, vaccination (201), customer reads back,
    //     concurrent medical-record (Promise.all -> 201 + 409), pending -> 409 invalid_transition, SQL AuditLog check
    // Đưa bk1 về ngày quá khứ để ghi bệnh án/tiêm chủng không bị chặn too_early
    await pool.request()
      .input('b1', sql.UniqueIdentifier, bk1.id)
      .query('UPDATE dbo.Bookings SET BookingDate = CONVERT(DATE, DATEADD(DAY, -2, SYSUTCDATETIME())) WHERE BookingId = @b1;');
    const tokenVetA = (await api('POST', '/auth/login', { body: { identifier: vetAEmail, password: 'SmokePass123!' } })).data.token;
    const tokenVetB = (await api('POST', '/auth/login', { body: { identifier: vetBEmail, password: 'SmokePass123!' } })).data.token;
    const vetListRes = await api('GET', '/vet/bookings', { token: tokenVetA });
    const vetDetailRes = await api('GET', `/vet/bookings/${bk1.id}`, { token: tokenVetA });
    const vetMr1 = await api('POST', `/vet/bookings/${bk1.id}/medical-record`, {
      token: tokenVetA,
      body: { subjective: 'Ho nhẹ', objective: 'Thân nhiệt 38.5', assessment: 'Ổn định', plan: 'Theo dõi thêm' }
    });
    const vetMr2 = await api('POST', `/vet/bookings/${bk1.id}/medical-record`, {
      token: tokenVetA,
      body: { subjective: 'Lần 2', objective: 'o', assessment: 'a', plan: 'p' }
    });
    const vetMrOther = await api('POST', `/vet/bookings/${bk1.id}/medical-record`, {
      token: tokenVetB,
      body: { subjective: 'Khác', objective: 'o', assessment: 'a', plan: 'p' }
    });
    const vetVaccRes = await api('POST', `/vet/bookings/${bk1.id}/vaccinations`, {
      token: tokenVetA,
      body: { vaccineName: 'Rabies Smoke', administeredOn: todayYmd }
    });
    const custHealthRes = await api('GET', `/health-records?petId=${petId}`, { token: tokenCust });

    // (a) Concurrent medical-record on a fresh confirmed booking
    const bkConc = (await api('POST', '/bookings', {
      token: tokenCust,
      body: { petId, serviceId: svcId, date: tomorrowYmd, time: '14:00' }
    })).data;
    await api('PATCH', `/bookings/${bkConc.id}/confirm`, { token: tokenPA });
    await api('PATCH', `/bookings/${bkConc.id}/vet`, { token: tokenPA, body: { vetId: vetAUserId } });
    await pool.request()
      .input('b2', sql.UniqueIdentifier, bkConc.id)
      .query('UPDATE dbo.Bookings SET BookingDate = CONVERT(DATE, DATEADD(DAY, -2, SYSUTCDATETIME())) WHERE BookingId = @b2;');
    const [conc1, conc2] = await Promise.all([
      api('POST', `/vet/bookings/${bkConc.id}/medical-record`, {
        token: tokenVetA,
        body: { subjective: 'Song song 1', objective: 'o', assessment: 'a', plan: 'p' }
      }),
      api('POST', `/vet/bookings/${bkConc.id}/medical-record`, {
        token: tokenVetA,
        body: { subjective: 'Song song 2', objective: 'o', assessment: 'a', plan: 'p' }
      })
    ]);
    const concStatuses = [conc1.status, conc2.status].sort((a, b) => a - b);
    const concConflict = conc1.status === 409 ? conc1 : conc2;

    // (b) Pending booking -> 409 invalid_transition for both medical-record and vaccinations
    const bkPend = (await api('POST', '/bookings', {
      token: tokenCust,
      body: { petId, serviceId: svcId, date: tomorrowYmd, time: '15:30' }
    })).data;
    await api('PATCH', `/bookings/${bkPend.id}/vet`, { token: tokenPA, body: { vetId: vetAUserId } });
    const pendMr = await api('POST', `/vet/bookings/${bkPend.id}/medical-record`, {
      token: tokenVetA,
      body: { subjective: 's', objective: 'o', assessment: 'a', plan: 'p' }
    });
    const pendVacc = await api('POST', `/vet/bookings/${bkPend.id}/vaccinations`, {
      token: tokenVetA,
      body: { vaccineName: 'Rabies Pending', administeredOn: todayYmd }
    });

    // (c) SQL AuditLog check: exactly 1 health_record_viewed for vetAUserId
    const auditViewRes = await pool.request()
      .input('uid', sql.UniqueIdentifier, vetAUserId)
      .query("SELECT COUNT(*) AS cnt FROM dbo.AuditLog WHERE ActorUserId = @uid AND Action = 'health_record_viewed'");
    const auditViewCount = auditViewRes.recordset[0].cnt;

    const vetApiOk = vetListRes.status === 200
      && vetDetailRes.status === 200 && vetDetailRes.data.pet && vetDetailRes.data.pet.photo === undefined
      && vetMr1.status === 201
      && vetMr2.status === 409 && vetMr2.body.code === 'already_recorded'
      && vetMrOther.status === 404
      && vetVaccRes.status === 201 && vetVaccRes.data.source === 'clinic'
      && custHealthRes.status === 200
      && custHealthRes.data.medicalRecords.length >= 1
      && custHealthRes.data.vaccinations.some((v) => v.vaccineName === 'Rabies Smoke')
      && concStatuses[0] === 201 && concStatuses[1] === 409 && concConflict.body.code === 'already_recorded'
      && pendMr.status === 409 && pendMr.body.code === 'invalid_transition'
      && pendVacc.status === 409 && pendVacc.body.code === 'invalid_transition'
      && auditViewCount === 1;
    record('15. Vet API (list, detail, MR 201/409, concurrent, pending 409, SQL AuditLog)', vetApiOk);

    // 16. D1 Pagination check on GET /bookings, /provider/bookings, /vet/bookings
    const cPage = await api('GET', '/bookings?page=1&limit=2', { token: tokenCust });
    const pPage = await api('GET', '/provider/bookings?page=1&limit=2', { token: tokenPA });
    const vPage = await api('GET', '/vet/bookings?page=1&limit=2', { token: tokenVetA });
    const d1Ok = cPage.status === 200 && cPage.body?.meta?.limit === 2 && Array.isArray(cPage.body?.data?.items)
      && pPage.status === 200 && pPage.body?.meta?.limit === 2 && Array.isArray(pPage.body?.data?.items)
      && vPage.status === 200 && vPage.body?.meta?.limit === 2 && Array.isArray(vPage.body?.data?.items);
    record('16. D1 pagination on /bookings, /provider/bookings, /vet/bookings', d1Ok);

    // 17. R1: khóa cơ sở không để lịch confirmed kẹt + dấu hiệu "chưa có bác sĩ" + thông báo (SQL thật)
    const adminUserId = crypto.randomUUID();
    createdUserIds.push(adminUserId);
    const adminEmail = `smoke_bk_admin_${tag}@example.com`;
    await pool.request()
      .input('id', sql.UniqueIdentifier, adminUserId)
      .input('email', sql.VarChar(120), adminEmail)
      .input('phone', sql.VarChar(20), `0977${String(tag).slice(-6)}`)
      .input('hash', sql.VarChar(200), pwHash)
      .query(`
        INSERT INTO dbo.Users (UserId, Email, Phone, PasswordHash, FullName, Role, Status, MustChangePassword)
        VALUES (@id, @email, @phone, @hash, N'Smoke Admin', 'admin', 'active', 0);
      `);
    const tokenAdmin = (await api('POST', '/auth/login', { body: { identifier: adminEmail, password: 'SmokePass123!' } })).data.token;

    // 15:30 đang bị `bkPend` (tạo ở bước "(b) Pending booking" phía trên) giữ cho CÙNG petId và chưa từng được
    // hủy/dời đi, nên petId không thể đặt lại đúng giờ đó (UX_Bookings_Pet_Slot sẽ từ chối hợp lệ với pet_clash).
    // Dùng 07:00: đã được giải phóng từ bước 6 (bk1 bị dời về ngày hôm qua để test complete).
    const fl1 = (await api('POST', '/bookings', { token: tokenCust, body: { petId, serviceId: svcId, date: tomorrowYmd, time: '07:00' } })).data;
    const fl2 = (await api('POST', '/bookings', { token: tokenCust, body: { petId, serviceId: svcId, date: tomorrowYmd, time: '17:00' } })).data;
    const fl3 = (await api('POST', '/bookings', { token: tokenCust, body: { petId, serviceId: svcId, date: tomorrowYmd, time: '14:00' } })).data;
    const cf1 = await api('PATCH', `/bookings/${fl1.id}/confirm`, { token: tokenPA });
    const cf2 = await api('PATCH', `/bookings/${fl2.id}/confirm`, { token: tokenPA });
    // Đưa 2 lịch đã xác nhận về "sát giờ hẹn" (hôm nay, giờ hiện tại) để kích hoạt cửa sổ hủy.
    // Cùng một petId nên không được đặt cùng giờ cho cả hai booking (đụng UX_Bookings_Pet_Slot);
    // lệch nhau vài phút để vẫn "sát giờ hẹn" nhưng không trùng slot.
    function addMinutesToTime(hm, minutes) {
      const [h, m] = hm.split(':').map(Number);
      const total = (h * 60 + m + minutes + 24 * 60) % (24 * 60);
      return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
    }
    const nowParts = nowInTz(new Date(), config.timezone);
    const nearSlots = [
      { id: fl1.id, date: nowParts.date, time: nowParts.time },
      { id: fl2.id, date: nowParts.date, time: addMinutesToTime(nowParts.time, 1) }
    ];
    for (const slot of nearSlots) {
      await pool.request()
        .input('id', sql.UniqueIdentifier, slot.id)
        .input('d', sql.VarChar(10), slot.date)
        .input('t', sql.VarChar(5), slot.time)
        .query('UPDATE dbo.Bookings SET BookingDate = CAST(@d AS DATE), BookingTime = @t WHERE BookingId = @id');
    }
    // Việc 4: confirmed + dịch vụ y tế + chưa có bác sĩ => awaitingVet (truy vấn SQL thật + bộ lọc + summary)
    const awaitList = await api('GET', '/provider/bookings?awaitingVet=1&limit=50', { token: tokenPA });
    const awaitIds = ((awaitList.data && awaitList.data.items) || []).map((x) => x.id);
    const awaitOk = cf1.status === 200 && cf2.status === 200 && awaitList.status === 200
      && awaitIds.includes(fl1.id) && awaitIds.includes(fl2.id) && !awaitIds.includes(fl3.id)
      && ((awaitList.data.items.find((x) => x.id === fl1.id) || {}).awaitingVet === true)
      && Number(awaitList.data.summary && awaitList.data.summary.awaitingVet) >= 2;
    record('17a. R1 awaitingVet: DTO, bộ lọc awaitingVet=1, summary (SQL thật)', awaitOk);
    const badFilter = await api('GET', '/provider/bookings?awaitingVet=2', { token: tokenPA });
    record('17b. awaitingVet=2 -> 422', badFilter.status === 422);

    // ===== R3: lịch pending quá hạn xác nhận tự hủy (SQL thật: migration 024, UPDLOCK/READPAST, chạy đua) =====
    // Đặt TRƯỚC bước khóa cơ sở (17d) để tài khoản cơ sở A còn xác nhận được.
    const r3Service = app.app_services.bookingService;
    const r3Date = addDaysYmd(todayYmd, 3);
    const r3Book = async (time) => (await api('POST', '/bookings', { token: tokenCust, body: { petId, serviceId: svcId, date: r3Date, time } })).data;
    const r3Backdate = (id, hours) => pool.request()
      .input('id', sql.UniqueIdentifier, id)
      .input('h', sql.Int, hours)
      .query('UPDATE dbo.Bookings SET CreatedAt = DATEADD(HOUR, -@h, SYSUTCDATETIME()) WHERE BookingId = @id');
    const r3Row = async (id) => (await pool.request().input('id', sql.UniqueIdentifier, id)
      .query('SELECT Status, CancelledBy, CancelReason, CancelledAt FROM dbo.Bookings WHERE BookingId = @id')).recordset[0];

    const ck = (await pool.request().query(
      "SELECT definition FROM sys.check_constraints WHERE name = 'CK_Bookings_Cancel_Pair' AND parent_object_id = OBJECT_ID('dbo.Bookings')"
    )).recordset[0];
    const ix = (await pool.request().query(
      "SELECT has_filter FROM sys.indexes WHERE name = 'IX_Bookings_Pending_Expiry' AND object_id = OBJECT_ID('dbo.Bookings')"
    )).recordset[0];
    record('18a. R3 migration 024: CK_Bookings_Cancel_Pair cho phép system + có chỉ mục lọc IX_Bookings_Pending_Expiry',
      Boolean(ck && /system/.test(ck.definition) && ix && ix.has_filter === true),
      `constraint=${ck ? (/system/.test(ck.definition) ? 'có system' : 'THIẾU system') : 'không có'}; index=${ix ? 'có' : 'không có'}. Nếu thiếu: chạy lại node backend/scripts/migrate.js --seed (migration 024)`);

    const e1 = await r3Book('07:00'); // quá 24h -> bị hủy
    const e2 = await r3Book('08:30'); // quá 24h nhưng đã confirmed -> giữ nguyên
    const e3 = await r3Book('10:00'); // mới tạo -> giữ nguyên
    const e4 = await r3Book('14:00'); // quá 24h -> hủy, sau đó đặt lại đúng khung giờ
    record('18b. R3: tạo 4 lịch pending', Boolean(e1 && e2 && e3 && e4 && e1.id && e2.id && e3.id && e4.id));
    await r3Backdate(e1.id, 25);
    await r3Backdate(e4.id, 25);
    // Xác nhận khi còn hạn rồi mới lùi ngày: lịch quá hạn không được xác nhận (409 booking_expired).
    const e2c = await api('PATCH', `/bookings/${e2.id}/confirm`, { token: tokenPA });
    await r3Backdate(e2.id, 48);

    const expRes1 = await r3Service.expirePending();
    const x1 = await r3Row(e1.id);
    const x2 = await r3Row(e2.id);
    const x3 = await r3Row(e3.id);
    const x4 = await r3Row(e4.id);
    record('18c. R3 expirePending: hủy lịch pending quá 24h (CancelledBy=system, lý do cố định, CancelledAt có giá trị)',
      x1.Status === 'cancelled' && x1.CancelledBy === 'system' && x1.CancelReason === 'Quá hạn xác nhận' && x1.CancelledAt !== null
      && x4.Status === 'cancelled' && x4.CancelledBy === 'system' && expRes1.expired >= 2, JSON.stringify(expRes1));
    record('18d. R3: lịch đã confirmed và lịch mới tạo không bị hủy',
      e2c.status === 200 && x2.Status === 'confirmed' && x2.CancelledBy === null && x3.Status === 'pending');

    const reBook = await api('POST', '/bookings', { token: tokenCust, body: { petId, serviceId: svcId, date: r3Date, time: '07:00' } });
    record('18e. R3: slot được giải phóng - đặt lại đúng khung giờ của lịch đã tự hủy -> 201', reBook.status === 201, `status=${reBook.status}`);

    const notiE1 = (await pool.request().input('u', sql.UniqueIdentifier, custUserId).input('k', sql.VarChar(120), `booking:${e1.id}:expired`)
      .query("SELECT COUNT(*) AS n FROM dbo.Notifications WHERE UserId = @u AND Type = 'booking.expired' AND DedupeKey = @k")).recordset[0].n;
    const notiProv = (await pool.request().input('u', sql.UniqueIdentifier, provAUserId).input('k', sql.VarChar(120), `booking:${e1.id}:expired`)
      .query("SELECT COUNT(*) AS n FROM dbo.Notifications WHERE UserId = @u AND Type = 'booking.expired' AND DedupeKey = @k")).recordset[0].n;
    record('18f. R3: thông báo booking.expired đúng 1 bản cho khách và cho cơ sở (dedupeKey)', notiE1 === 1 && notiProv === 1, `customer=${notiE1} provider=${notiProv}`);
    const again = await r3Service.expirePending();
    record('18g. R3: quét lại không hủy/phát thêm lịch đã xử lý', again.expired === 0);

    // Chạy đua: lịch pending quá hạn, xác nhận và expirePending cùng lúc -> đúng một bên thắng.
    const race = await r3Book('15:30');
    await r3Backdate(race.id, 30);
    const [raceConfirm, raceExpire] = await Promise.all([
      api('PATCH', `/bookings/${race.id}/confirm`, { token: tokenPA }),
      r3Service.expirePending()
    ]);
    const raceRow = await r3Row(race.id);
    const raceOk = (raceConfirm.status === 200 && raceRow.Status === 'confirmed' && raceRow.CancelledBy === null)
      || (raceConfirm.status === 409 && raceRow.Status === 'cancelled' && raceRow.CancelledBy === 'system' && raceExpire.expired >= 1);
    record('18h. R3: chạy song song confirm và expirePending -> hợp lệ duy nhất một trong hai', raceOk,
      `confirm=${raceConfirm.status} status=${raceRow.Status} expired=${raceExpire.expired}`);

    // ===== R4: nhắc lịch trước giờ hẹn + số điện thoại cơ sở (SQL thật: migration 025, khóa READPAST, chạy song song) =====
    const r4Col = (await pool.request().query(
      "SELECT COL_LENGTH('dbo.Bookings', 'ReminderSentAt') AS len"
    )).recordset[0];
    const r4Ix = (await pool.request().query(
      "SELECT has_filter, filter_definition FROM sys.indexes WHERE name = 'IX_Bookings_Reminder_Due' AND object_id = OBJECT_ID('dbo.Bookings')"
    )).recordset[0];
    record('19a. R4 migration 025: cột Bookings.ReminderSentAt + chỉ mục lọc IX_Bookings_Reminder_Due',
      Boolean(r4Col && r4Col.len !== null && r4Ix && r4Ix.has_filter === true && /ReminderSentAt/.test(r4Ix.filter_definition || '')),
      `column=${r4Col && r4Col.len !== null ? 'có' : 'không có'}; index=${r4Ix ? 'có' : 'không có'}. Nếu thiếu: chạy lại node backend/scripts/migrate.js --seed (migration 025)`);

    const r4List = await api('GET', '/bookings?scope=all', { token: tokenCust });
    const r4Items = (r4List.data && r4List.data.items) || r4List.data || [];
    record('19b. R4: DTO lịch của khách có provider.phone (khóa luôn có; giá trị là số công khai của cơ sở hoặc null)',
      r4List.status === 200 && r4Items.length > 0 && r4Items.every((x) => x.provider && 'phone' in x.provider));

    // Đặt (ngày, giờ) hẹn của lịch ở thời điểm "bây giờ + N phút" theo giờ dự án để rơi đúng/ngoài cửa sổ nhắc.
    const r4Move = (id, minutes) => {
      const t = nowInTz(new Date(Date.now() + minutes * 60000), config.timezone);
      return pool.request().input('id', sql.UniqueIdentifier, id).input('d', sql.Date, t.date).input('t', sql.VarChar(5), t.time)
        .query('UPDATE dbo.Bookings SET BookingDate = @d, BookingTime = @t WHERE BookingId = @id');
    };
    const r4Row = async (id) => (await pool.request().input('id', sql.UniqueIdentifier, id)
      .query('SELECT Status, ReminderSentAt FROM dbo.Bookings WHERE BookingId = @id')).recordset[0];
    // Giờ đặt phải thuộc TIME_SLOTS của validators (07:00, 08:30, 10:00, 14:00, ...); dùng ngày riêng để không đụng lịch của R3.
    const r4Date = addDaysYmd(todayYmd, 6);
    const r4Statuses = [];
    const r4Book = async (time) => {
      const res = await api('POST', '/bookings', { token: tokenCust, body: { petId, serviceId: svcId, date: r4Date, time } });
      r4Statuses.push(res.status);
      return res.data;
    };
    const rm1 = await r4Book('07:00'); // sau khi dời: còn ~5 giờ, confirmed -> nhắc
    const rm2 = await r4Book('08:30'); // còn ~30 giờ -> chưa nhắc
    const rm3 = await r4Book('10:00'); // còn ~30 phút -> không nhắc
    const rm4 = await r4Book('14:00'); // còn ~7 giờ nhưng còn pending -> không nhắc
    const r4Created = [rm1, rm2, rm3, rm4].every((x) => x && x.id);
    record('19c. R4: tạo 4 lịch', r4Created, `status=${r4Statuses.join(',')}`);
    if (!r4Created) throw new Error('R4: không tạo được lịch thử nghiệm (xem status ở 19c)');
    for (const b of [rm1, rm2, rm3]) await api('PATCH', `/bookings/${b.id}/confirm`, { token: tokenPA });
    await r4Move(rm1.id, 300);
    await r4Move(rm2.id, 30 * 60);
    await r4Move(rm3.id, 30);
    await r4Move(rm4.id, 420);

    // Chạy SONG SONG hai lần quét: mỗi lịch đúng một thông báo (cờ ReminderSentAt chiếm trong transaction).
    const [sweepA, sweepB] = await Promise.all([r3Service.sendDueReminders(), r3Service.sendDueReminders()]);
    const q1 = await r4Row(rm1.id);
    const q2 = await r4Row(rm2.id);
    const q3 = await r4Row(rm3.id);
    const q4 = await r4Row(rm4.id);
    record('19d. R4 sendDueReminders: chỉ lịch confirmed còn 1-24 giờ được đánh dấu nhắc',
      q1.ReminderSentAt !== null && q2.ReminderSentAt === null && q3.ReminderSentAt === null && q4.ReminderSentAt === null && q4.Status === 'pending',
      JSON.stringify({ sweepA, sweepB }));
    const r4Noti = async (id) => (await pool.request().input('u', sql.UniqueIdentifier, custUserId).input('k', sql.VarChar(120), `booking:${id}:reminder:0`)
      .query("SELECT COUNT(*) AS n FROM dbo.Notifications WHERE UserId = @u AND Type = 'booking.reminder' AND DedupeKey = @k")).recordset[0].n;
    const nRm1 = await r4Noti(rm1.id);
    const nOthers = (await r4Noti(rm2.id)) + (await r4Noti(rm3.id)) + (await r4Noti(rm4.id));
    record('19e. R4: chạy song song hai lần quét -> đúng 1 thông báo booking.reminder cho lịch đến hạn, 0 cho lịch khác', nRm1 === 1 && nOthers === 0, `rm1=${nRm1} khác=${nOthers}`);
    const sweepC = await r3Service.sendDueReminders();
    record('19f. R4: quét lại không nhắc thêm lịch đã nhắc (vẫn 1 thông báo)', (await r4Noti(rm1.id)) === 1, JSON.stringify(sweepC));

    // Cơ sở còn hoạt động: lịch confirmed sát giờ không hủy được.
    const cancelActive = await api('PATCH', `/bookings/${fl1.id}/cancel`, { token: tokenCust, body: {} });
    record('17c. Cơ sở hoạt động: hủy lịch confirmed sát giờ -> 409 cancel_window', cancelActive.status === 409 && cancelActive.body.code === 'cancel_window');
    record('17c2. R4: 409 cancel_window kèm data.providerPhone (khóa luôn có)',
      cancelActive.status === 409 && cancelActive.body.data !== null && typeof cancelActive.body.data === 'object' && 'providerPhone' in cancelActive.body.data);

    // Admin khóa tài khoản cơ sở -> Provider.IsActive = 0 + 1 thông báo / khách.
    const lockRes = await api('POST', `/admin/users/${provAUserId}/disable`, { token: tokenAdmin });
    const notiRows = (await pool.request().input('u', sql.UniqueIdentifier, custUserId)
      .query("SELECT Type, DedupeKey, Title, Body, LinkUrl FROM dbo.Notifications WHERE UserId = @u AND Type = 'booking.facility_suspended'")).recordset;
    const notiOk = lockRes.status === 200 && notiRows.length === 1
      && notiRows[0].DedupeKey.startsWith(`facility_suspended:${provAId}:`)
      && String(notiRows[0].LinkUrl).includes('customer-dashboard.html');
    record('17d. Khóa cơ sở -> đúng 1 thông báo booking.facility_suspended cho khách (SQL thật)', notiOk, `rows=${notiRows.length}`);

    // Cơ sở đã khóa: hủy lịch confirmed sát giờ được, CancelledBy=customer, lý do mặc định.
    const cancelLocked = await api('PATCH', `/bookings/${fl1.id}/cancel`, { token: tokenCust, body: {} });
    const cancelRow = (await pool.request().input('id', sql.UniqueIdentifier, fl1.id)
      .query('SELECT Status, CancelledBy, CancelReason FROM dbo.Bookings WHERE BookingId = @id')).recordset[0];
    record('17e. Cơ sở khóa: hủy lịch confirmed sát giờ -> 200, CancelledBy=system (hoàn đủ), lý do mặc định',
      cancelLocked.status === 200 && cancelRow.Status === 'cancelled' && cancelRow.CancelledBy === 'system' && !!cancelRow.CancelReason);
    const cancelPend = await api('PATCH', `/bookings/${fl3.id}/cancel`, { token: tokenCust, body: { reason: 'Đổi kế hoạch' } });
    record('17f. Cơ sở khóa: hủy lịch pending -> 200, giữ lý do khách nhập', cancelPend.status === 200);
  } finally {
    let cleanupFailed = false;
    try {
      for (const uid of createdUserIds) {
        await pool.request().input('uid', sql.UniqueIdentifier, uid).query('DELETE FROM dbo.AuditLog WHERE ActorUserId = @uid');
      }
      for (const uid of createdUserIds) {
        await pool.request().input('uid', sql.UniqueIdentifier, uid).query('DELETE FROM dbo.Notifications WHERE UserId = @uid');
      }
      if (custUserId) {
        await pool.request().input('vid', sql.UniqueIdentifier, vetAUserId).query('DELETE FROM dbo.Medical_Records WHERE VetId = @vid');
        await pool.request().input('uid', sql.UniqueIdentifier, custUserId).query(`
          DELETE v FROM dbo.Vaccinations v JOIN dbo.Pets p ON p.PetId = v.PetId WHERE p.OwnerId = @uid;
          DELETE FROM dbo.Bookings WHERE UserId = @uid;
          DELETE FROM dbo.Pets WHERE OwnerId = @uid;
        `);
      }
      await pool.request().input('pa', sql.VarChar(50), provAId).input('pb', sql.VarChar(50), provBId).query(`
        DELETE FROM dbo.Services WHERE ProviderId IN (@pa, @pb);
        DELETE FROM dbo.Vet_Facilities WHERE ProviderId IN (@pa, @pb);
        DELETE FROM dbo.Users WHERE ProviderId IN (@pa, @pb);
      `);
      if (custUserId) {
        await pool.request().input('uid', sql.UniqueIdentifier, custUserId).query('DELETE FROM dbo.Users WHERE UserId = @uid');
      }
      await pool.request().query(`DELETE FROM dbo.Users WHERE Email LIKE 'smoke_bk_admin_${tag}@%'`);
      await pool.request().input('pa', sql.VarChar(50), provAId).input('pb', sql.VarChar(50), provBId).query(`
        DELETE FROM dbo.Providers WHERE ProviderId IN (@pa, @pb);
      `);
      const after = await getCounts(pool);
      const baselineOk = after.u === baseline.u && after.p === baseline.p && after.s === baseline.s && after.b === baseline.b;
      record('14. Baseline counts restored', baselineOk, `U:${after.u}/${baseline.u} P:${after.p}/${baseline.p} S:${after.s}/${baseline.s} B:${after.b}/${baseline.b}`);
      console.log('[CLEANUP] Removed smoke-bookings test data.');
    } catch (e) {
      cleanupFailed = true;
      console.error('[CLEANUP ERROR]', e.message);
    }
    await pool.close();
    if (appPool && typeof appPool.close === 'function') await appPool.close();
    server.close();
    if (failed > 0 || cleanupFailed) {
      process.exitCode = 1;
    }
  }

  console.log(`\n=== BOOKINGS SMOKE SUMMARY: ${passed}/${passed + failed} PASSED ===`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});