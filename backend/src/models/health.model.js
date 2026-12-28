'use strict';
const { T, lc, iso, isUniqueViolation } = require('./db');
const { conflict } = require('../utils/errors');

const mapVacc = (r) => ({
  id: lc(r.VaccinationId), petId: lc(r.PetId), vaccineName: r.VaccineName, administeredOn: r.AdministeredOn,
  nextDueOn: r.NextDueOn || null, providerName: r.ProviderName, batchNo: r.BatchNo, source: r.Source, createdAt: iso(r.CreatedAt)
});
const VACC_COLS = `v.VaccinationId, v.PetId, v.VaccineName, CONVERT(CHAR(10), v.AdministeredOn, 23) AS AdministeredOn,
  CONVERT(CHAR(10), v.NextDueOn, 23) AS NextDueOn, v.ProviderName, v.BatchNo, v.Source, v.CreatedAt`;

module.exports = (db) => ({
  async listWeights(petId) {
    const rows = await db.query(
      `SELECT MetricId, Value, CONVERT(CHAR(10), MeasuredOn, 23) AS MeasuredOn, Source FROM dbo.Health_Metrics
       WHERE PetId = @petId AND MetricType = 'weight' ORDER BY MeasuredOn, CreatedAt`, { petId: [T.guid, petId] });
    return rows.map((r) => ({ id: lc(r.MetricId), weightKg: Number(r.Value), measuredOn: r.MeasuredOn, source: r.Source || 'owner' }));
  },
  async addWeight(w, executor = db) {
    await executor.query(
      `INSERT INTO dbo.Health_Metrics (MetricId, PetId, MetricType, Value, MeasuredOn, BookingId, Source)
       VALUES (@id, @petId, 'weight', @v, CAST(@on AS DATE), @bookingId, @source)`,
      {
        id: [T.guid, w.id], petId: [T.guid, w.petId], v: [T.dec, w.weightKg], on: [T.ymd, w.measuredOn],
        bookingId: [T.guid, w.bookingId || null], source: [T.vstr(6), w.source || 'owner']
      });
    return { id: w.id, weightKg: w.weightKg, measuredOn: w.measuredOn };
  },
  async listTemperatures(petId) {
    const rows = await db.query(
      `SELECT MetricId, Value, CONVERT(CHAR(10), MeasuredOn, 23) AS MeasuredOn, Source FROM dbo.Health_Metrics
       WHERE PetId = @petId AND MetricType = 'temperature' ORDER BY MeasuredOn, CreatedAt`, { petId: [T.guid, petId] });
    return rows.map((r) => ({ id: lc(r.MetricId), temperatureC: Number(r.Value), measuredOn: r.MeasuredOn, source: r.Source || 'clinic' }));
  },
  async addTemperature(t, executor = db) {
    await executor.query(
      `INSERT INTO dbo.Health_Metrics (MetricId, PetId, MetricType, Value, MeasuredOn, BookingId, Source)
       VALUES (@id, @petId, 'temperature', @v, CAST(@on AS DATE), @bookingId, @source)`,
      {
        id: [T.guid, t.id], petId: [T.guid, t.petId], v: [T.dec, t.temperatureC], on: [T.ymd, t.measuredOn],
        bookingId: [T.guid, t.bookingId || null], source: [T.vstr(6), t.source || 'clinic']
      });
    return { id: t.id, temperatureC: t.temperatureC, measuredOn: t.measuredOn };
  },
  async getWeight(petId, id) {
    const r = (await db.query(
      `SELECT MetricId, Value, CONVERT(CHAR(10), MeasuredOn, 23) AS MeasuredOn, Source, BookingId
       FROM dbo.Health_Metrics
       WHERE MetricId = @id AND PetId = @petId AND MetricType = 'weight'`,
      { id: [T.guid, id], petId: [T.guid, petId] }
    ))[0];
    return r ? { id: lc(r.MetricId), weightKg: Number(r.Value), measuredOn: r.MeasuredOn, source: r.Source || 'owner', bookingId: lc(r.BookingId) || null } : null;
  },
  async deleteWeight(petId, id) {
    const r = await db.exec(`DELETE FROM dbo.Health_Metrics WHERE MetricId = @id AND PetId = @petId AND MetricType = 'weight' AND Source = 'owner'`,
      { id: [T.guid, id], petId: [T.guid, petId] });
    return r.rowsAffected[0] > 0;
  },

  async listVaccinations(petId) {
    return (await db.query(`SELECT ${VACC_COLS} FROM dbo.Vaccinations v WHERE v.PetId = @petId ORDER BY v.AdministeredOn DESC, v.CreatedAt DESC`,
      { petId: [T.guid, petId] })).map(mapVacc);
  },
  async listVaccinationsForOwner(ownerId) {
    return (await db.query(
      `SELECT ${VACC_COLS} FROM dbo.Vaccinations v JOIN dbo.Pets p ON p.PetId = v.PetId WHERE p.OwnerId = @owner`,
      { owner: [T.guid, ownerId] })).map(mapVacc);
  },
  async getVaccination(petId, id) {
    const r = (await db.query(`SELECT ${VACC_COLS} FROM dbo.Vaccinations v WHERE v.VaccinationId = @id AND v.PetId = @petId`,
      { id: [T.guid, id], petId: [T.guid, petId] }))[0];
    return r ? mapVacc(r) : null;
  },
  async addVaccination(v, executor = db) {
    try { await executor.query(
      `INSERT INTO dbo.Vaccinations (VaccinationId, PetId, VaccineName, AdministeredOn, NextDueOn, ProviderName, BatchNo, Source, BookingId)
       VALUES (@id, @petId, @name, CAST(@on AS DATE), CAST(@due AS DATE), @provider, @batch, @source, @bookingId)`,
      {
        id: [T.guid, v.id], petId: [T.guid, v.petId], name: [T.str(80), v.vaccineName], on: [T.ymd, v.administeredOn],
        due: [T.ymd, v.nextDueOn], provider: [T.str(120), v.providerName], batch: [T.str(40), v.batchNo], source: [T.vstr(6), v.source], bookingId:[T.guid,v.bookingId||null]
      });
    } catch(e) {if (isUniqueViolation(e)) throw conflict('Mũi tiêm này đã được ghi cho lịch hẹn.',{},'already_recorded');throw e;}
    return v;
  },
  async deleteVaccination(petId, id) {
    const r = await db.exec(`DELETE FROM dbo.Vaccinations WHERE VaccinationId = @id AND PetId = @petId`, { id: [T.guid, id], petId: [T.guid, petId] });
    return r.rowsAffected[0] > 0;
  },

  /** Both SOAP, clinic doses, and clinic vitals are clinical records; no reassignment/cancel/transfer after any. */
  async hasClinicalRecord(bookingId, tx = db) {
    const rows=await tx.query(`SELECT TOP(1) BookingId FROM dbo.Medical_Records WHERE BookingId=@id
      UNION ALL SELECT TOP(1) BookingId FROM dbo.Vaccinations WHERE BookingId=@id
      UNION ALL SELECT TOP(1) BookingId FROM dbo.Health_Metrics WHERE BookingId=@id`,{id:[T.guid,bookingId]});
    return rows.length>0;
  },
  /** Latest dose per pet/vaccine and latest visit per pet. Only active owners, upcoming seven days.
      DedupeKey lookup means a failed delivery can be tried again on the next sweep. */
  async listDueHealthReminders({today,through,limit=200}) {
    const rows=await db.query(`
      WITH V AS (
        SELECT v.VaccinationId AS Id, v.PetId, v.NextDueOn AS DueOn,
          ROW_NUMBER() OVER(PARTITION BY v.PetId, LOWER(LTRIM(RTRIM(v.VaccineName))) ORDER BY CASE WHEN v.Source = 'clinic' THEN 0 ELSE 1 END,v.AdministeredOn DESC,v.CreatedAt DESC,v.VaccinationId DESC) rn
        FROM dbo.Vaccinations v
      ), M AS (
        SELECT r.RecordId AS Id,r.PetId,r.NextVisitDate AS DueOn,
          ROW_NUMBER() OVER(PARTITION BY r.PetId ORDER BY r.VisitDate DESC,r.CreatedAt DESC,r.RecordId DESC) rn
        FROM dbo.Medical_Records r
      ), D AS (
        SELECT Id, PetId, DueOn, 'vaccine' Kind FROM V WHERE rn=1
        UNION ALL SELECT Id,PetId,DueOn,'followup' Kind FROM M WHERE rn=1
      )
      SELECT TOP (@limit) d.Id,d.PetId,d.Kind,p.Name AS PetName,p.OwnerId,CONVERT(CHAR(10),d.DueOn,23) AS DueOn
      FROM D JOIN dbo.Pets p ON p.PetId=d.PetId JOIN dbo.Users u ON u.UserId=p.OwnerId AND u.Status='active'
      WHERE d.DueOn BETWEEN CAST(@today AS DATE) AND CAST(@through AS DATE)
      AND NOT EXISTS (SELECT 1 FROM dbo.Notifications n WHERE n.UserId=p.OwnerId
        AND n.DedupeKey=CONCAT('health:',d.Kind,':',LOWER(CONVERT(VARCHAR(36),d.Id)),':',CONVERT(CHAR(10),d.DueOn,23)))
      ORDER BY d.DueOn,d.Id`, {today:[T.ymd,today],through:[T.ymd,through],limit:[T.int,limit]});
    return rows.map(r=>({id:lc(r.Id),petId:lc(r.PetId),kind:r.Kind,petName:r.PetName,ownerId:lc(r.OwnerId),date:r.DueOn}));
  },
  async listMedicalRecords(petId) {
    const rows = await db.query(
      `SELECT r.RecordId, r.BookingId, CONVERT(CHAR(10), r.VisitDate, 23) AS VisitDate, u.FullName AS VetName,
              r.Subjective, r.Objective, r.Assessment, r.PlanText,
              CONVERT(CHAR(10), r.NextVisitDate, 23) AS NextVisitDate
       FROM dbo.Medical_Records r LEFT JOIN dbo.Users u ON u.UserId = r.VetId
       WHERE r.PetId = @petId ORDER BY r.VisitDate DESC, r.CreatedAt DESC`, { petId: [T.guid, petId] });
    return rows.map((r) => ({
      id: lc(r.RecordId), visitDate: r.VisitDate, vetName: r.VetName || null,
      subjective: r.Subjective, objective: r.Objective, assessment: r.Assessment, plan: r.PlanText,
      nextVisitDate: r.NextVisitDate || null, bookingId: lc(r.BookingId) || null
    }));
  },
  async listMedicalRecordsPaginated(petId, { offset = 0, limit = 10 } = {}) {
    const [countRow] = await db.query(
      `SELECT COUNT(*) AS total FROM dbo.Medical_Records WHERE PetId = @petId`,
      { petId: [T.guid, petId] }
    );
    const rows = await db.query(
      `SELECT r.RecordId, r.BookingId, CONVERT(CHAR(10), r.VisitDate, 23) AS VisitDate, u.FullName AS VetName,
              r.Subjective, r.Objective, r.Assessment, r.PlanText,
              CONVERT(CHAR(10), r.NextVisitDate, 23) AS NextVisitDate
       FROM dbo.Medical_Records r LEFT JOIN dbo.Users u ON u.UserId = r.VetId
       WHERE r.PetId = @petId
       ORDER BY r.VisitDate DESC, r.CreatedAt DESC, r.RecordId DESC
       OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`,
      { petId: [T.guid, petId], offset: [T.int, offset], limit: [T.int, limit] }
    );
    return {
      rows: rows.map((r) => ({
        id: lc(r.RecordId), visitDate: r.VisitDate, vetName: r.VetName || null,
        subjective: r.Subjective, objective: r.Objective, assessment: r.Assessment, plan: r.PlanText,
        nextVisitDate: r.NextVisitDate || null, bookingId: lc(r.BookingId) || null
      })),
      total: Number(countRow?.total) || 0
    };
  },
  async getMedicalRecordByBooking(bookingId, executor = db) {
    const r = (await executor.query(
      `SELECT r.RecordId, CONVERT(CHAR(10), r.VisitDate, 23) AS VisitDate, u.FullName AS VetName,
              r.Subjective, r.Objective, r.Assessment, r.PlanText,
              CONVERT(CHAR(10), r.NextVisitDate, 23) AS NextVisitDate
       FROM dbo.Medical_Records r LEFT JOIN dbo.Users u ON u.UserId = r.VetId
       WHERE r.BookingId = @bookingId`, { bookingId: [T.guid, bookingId] }))[0];
    return r ? {
      id: lc(r.RecordId), visitDate: r.VisitDate, vetName: r.VetName || null,
      subjective: r.Subjective, objective: r.Objective, assessment: r.Assessment, plan: r.PlanText,
      nextVisitDate: r.NextVisitDate || null
    } : null;
  },
  async listAddenda(recordIds) {
    if (!recordIds.length) return [];
    const params = {};
    recordIds.forEach((id, i) => { params['r' + i] = [T.guid, id]; });
    const rows = await db.query(
      `SELECT a.RecordId, a.Reason, a.Content, u.FullName AS VetName, CONVERT(VARCHAR(19), a.CreatedAt, 126) + 'Z' AS CreatedAt
       FROM dbo.Medical_Record_Addenda a LEFT JOIN dbo.Users u ON u.UserId = a.VetId
       WHERE a.RecordId IN (${Object.keys(params).map((k) => '@' + k).join(',')})
       ORDER BY a.CreatedAt, a.AddendumId`, params);
    return rows.map((r) => ({ recordId: lc(r.RecordId), reason: r.Reason, content: r.Content, vetName: r.VetName || null, createdAt: r.CreatedAt }));
  },
  async addAddendum(a, executor = db) {
    await executor.query(
      `INSERT INTO dbo.Medical_Record_Addenda (AddendumId, RecordId, VetId, Reason, Content, CreatedAt)
       VALUES (@id, @record, @vet, @reason, @content, SYSUTCDATETIME())`,
      { id: [T.guid, a.id], record: [T.guid, a.recordId], vet: [T.guid, a.vetId], reason: [T.str(300), a.reason], content: [T.str(2000), a.content] });
  },
  async addMedicalRecord(m, executor = db) {
    try {
      await executor.query(
        `INSERT INTO dbo.Medical_Records (RecordId, PetId, BookingId, VetId, VisitDate, Subjective, Objective, Assessment, PlanText, NextVisitDate)
         VALUES (@id, @petId, @bookingId, @vetId, CAST(@visit AS DATE), @s, @o, @a, @p, CAST(@next AS DATE))`,
        {
          id: [T.guid, m.id], petId: [T.guid, m.petId], bookingId: [T.guid, m.bookingId], vetId: [T.guid, m.vetId],
          visit: [T.ymd, m.visitDate], s: [T.str(2000), m.subjective], o: [T.str(2000), m.objective],
          a: [T.str(2000), m.assessment], p: [T.str(2000), m.plan],
          next: [T.ymd, m.nextVisitDate || null]
        });
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('Lịch hẹn này đã có bệnh án.', {}, 'already_recorded');
      throw err;
    }
    const vet = (await executor.query(`SELECT FullName FROM dbo.Users WHERE UserId = @id`, { id: [T.guid, m.vetId] }))[0];
    return {
      id: m.id, visitDate: m.visitDate, vetName: vet ? vet.FullName : null,
      subjective: m.subjective, objective: m.objective, assessment: m.assessment, plan: m.plan,
      nextVisitDate: m.nextVisitDate || null
    };
  },

  /** Tái khám sắp tới của các thú cưng thuộc `ownerId` (date >= today, tăng dần). Chỉ dữ liệu của chính chủ. */
  async listNextVisitsByOwner(ownerId, { today, limit = 5 }) {
    const rows = await db.query(
      `SELECT TOP (@limit) r.RecordId, r.PetId, p.Name AS PetName, CONVERT(CHAR(10), r.NextVisitDate, 23) AS NextVisitDate
       FROM dbo.Medical_Records r
       JOIN dbo.Pets p ON p.PetId = r.PetId
       WHERE p.OwnerId = @owner AND r.NextVisitDate IS NOT NULL AND r.NextVisitDate >= CAST(@today AS DATE)
       ORDER BY r.NextVisitDate ASC, r.CreatedAt ASC, r.RecordId ASC`,
      { owner: [T.guid, ownerId], today: [T.ymd, today], limit: [T.int, limit] }
    );
    return rows.map((r) => ({ petId: lc(r.PetId), petName: r.PetName, date: r.NextVisitDate, recordId: lc(r.RecordId) }));
  }
});
