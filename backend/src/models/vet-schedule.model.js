'use strict';

const { T, lc, acquireVetLock } = require('./db');
const { HELD_VET_SQL } = require('../utils/vet-availability');
const { weekdayOf } = require('../utils/time');

function mapAbsence(row, slots = []) {
  return {
    id: lc(row.AbsenceId),
    from: row.FromDate,
    to: row.ToDate,
    mode: row.Mode || 'closed',
    slots,
    reason: row.Reason || null
  };
}

module.exports = (db) => {
  async function getForVetFacility(vetId, providerId, tx = db) {
    const facRows = await tx.query(
      `SELECT vf.ScheduleCustom, p.Name AS ProviderName
       FROM dbo.Vet_Facilities vf
       JOIN dbo.Providers p ON p.ProviderId = vf.ProviderId
       WHERE vf.VetId = @vetId AND vf.ProviderId = @providerId AND vf.Status = 'active';`,
      { vetId: [T.guid, vetId], providerId: [T.vstr(50), providerId] }
    );
    if (!facRows.length) return null;
    const custom = Boolean(facRows[0].ScheduleCustom);
    const weeklyRows = custom
      ? await tx.query(
        `SELECT Weekday, SlotTime
         FROM dbo.Vet_Schedules
         WHERE VetId = @vetId AND ProviderId = @providerId
         ORDER BY Weekday, SlotTime;`,
        { vetId: [T.guid, vetId], providerId: [T.vstr(50), providerId] }
      )
      : [];
    return {
      providerId,
      providerName: facRows[0].ProviderName,
      custom,
      weeklyRows
    };
  }

  /**
   * Đọc theo lô lịch của bác sĩ tại nhiều cơ sở (liên kết `active`): đúng 2 truy vấn dù có bao nhiêu cơ sở.
   * Trả Map providerId -> { custom, weeklyRows }; cơ sở không có liên kết active thì không có mặt trong Map.
   * Hàng lịch chỉ được trả cho cơ sở `custom` (giống getForVetFacility).
   */
  async function getForVetFacilities(vetId, providerIds, tx = db) {
    const result = new Map();
    const ids = [...new Set((providerIds || []).filter((p) => typeof p === 'string' && p))];
    if (!ids.length) return result;
    const params = { vetId: [T.guid, vetId] };
    ids.forEach((id, i) => { params[`p${i}`] = [T.vstr(50), id]; });
    const inList = ids.map((_, i) => `@p${i}`).join(', ');
    const facRows = await tx.query(
      `SELECT ProviderId, ScheduleCustom
       FROM dbo.Vet_Facilities
       WHERE VetId = @vetId AND Status = 'active' AND ProviderId IN (${inList});`,
      params
    );
    for (const r of facRows) {
      result.set(r.ProviderId, { custom: Boolean(r.ScheduleCustom), weeklyRows: [] });
    }
    if (![...result.values()].some((v) => v.custom)) return result;
    const slotRows = await tx.query(
      `SELECT ProviderId, Weekday, SlotTime
       FROM dbo.Vet_Schedules
       WHERE VetId = @vetId AND ProviderId IN (${inList})
       ORDER BY ProviderId, Weekday, SlotTime;`,
      params
    );
    for (const r of slotRows) {
      const entry = result.get(r.ProviderId);
      if (entry && entry.custom) entry.weeklyRows.push({ Weekday: r.Weekday, SlotTime: r.SlotTime });
    }
    return result;
  }

  async function saveVetSchedule(vetId, providerId, custom, weekly, tx = db) {
    await tx.exec(
      `UPDATE dbo.Vet_Facilities
       SET ScheduleCustom = @custom
       WHERE VetId = @vetId AND ProviderId = @providerId AND Status = 'active';`,
      {
        vetId: [T.guid, vetId],
        providerId: [T.vstr(50), providerId],
        custom: [T.bit, custom ? 1 : 0]
      }
    );
    await tx.exec(
      `DELETE FROM dbo.Vet_Schedules WHERE VetId = @vetId AND ProviderId = @providerId;`,
      { vetId: [T.guid, vetId], providerId: [T.vstr(50), providerId] }
    );
    if (custom) {
      for (const item of weekly) {
        for (const slot of item.slots) {
          await tx.exec(
            `INSERT INTO dbo.Vet_Schedules (VetId, ProviderId, Weekday, SlotTime)
             VALUES (@vetId, @providerId, @weekday, @slotTime);`,
            {
              vetId: [T.guid, vetId],
              providerId: [T.vstr(50), providerId],
              weekday: [T.tinyint, item.weekday],
              slotTime: [T.vstr(5), slot]
            }
          );
        }
      }
    }
  }

  async function listAbsences(vetId, fromYmd = null, tx = db) {
    const params = { vetId: [T.guid, vetId] };
    let where = 'VetId = @vetId';
    if (fromYmd) {
      where += ' AND ToDate >= CAST(@fromYmd AS DATE)';
      params.fromYmd = [T.ymd, fromYmd];
    }
    const rows = await tx.query(
      `SELECT AbsenceId,
              CONVERT(VARCHAR(10), FromDate, 23) AS FromDate,
              CONVERT(VARCHAR(10), ToDate, 23) AS ToDate,
              Mode, Reason
       FROM dbo.Vet_Absences
       WHERE ${where}
       ORDER BY FromDate ASC, CreatedAt ASC;`,
      params
    );
    if (!rows.length) return [];

    const hasCustom = rows.some((r) => r.Mode === 'custom');
    const slotsMap = new Map();
    if (hasCustom) {
      const slotRows = await tx.query(
        `SELECT s.AbsenceId, s.SlotTime
         FROM dbo.Vet_AbsenceSlots s
         JOIN dbo.Vet_Absences a ON a.AbsenceId = s.AbsenceId
         WHERE a.${where}
         ORDER BY s.AbsenceId, s.SlotTime;`,
        params
      );
      for (const sr of slotRows) {
        if (!slotsMap.has(sr.AbsenceId)) slotsMap.set(sr.AbsenceId, []);
        slotsMap.get(sr.AbsenceId).push(sr.SlotTime);
      }
    }
    return rows.map((r) => mapAbsence(r, r.Mode === 'custom' ? (slotsMap.get(r.AbsenceId) || []) : []));
  }

  /**
   * Khoảng vắng còn hiệu lực từ `fromYmd` (ToDate >= fromYmd) — CHỈ ngày và chế độ, một truy vấn.
   * Cố ý không chọn Reason/khung giờ: dùng cho cơ sở xem lịch bác sĩ (không lộ lý do tự gõ).
   */
  async function listAbsenceRanges(vetId, fromYmd, tx = db) {
    const rows = await tx.query(
      `SELECT CONVERT(VARCHAR(10), FromDate, 23) AS FromDate,
              CONVERT(VARCHAR(10), ToDate, 23) AS ToDate,
              Mode
       FROM dbo.Vet_Absences
       WHERE VetId = @vetId AND ToDate >= CAST(@fromYmd AS DATE)
       ORDER BY FromDate ASC, ToDate ASC, CreatedAt ASC;`,
      { vetId: [T.guid, vetId], fromYmd: [T.ymd, fromYmd] }
    );
    return rows.map((r) => ({ fromDate: r.FromDate, toDate: r.ToDate, mode: r.Mode || 'closed' }));
  }

  async function getAbsenceById(vetId, absenceId, tx = db) {
    const rows = await tx.query(
      `SELECT AbsenceId,
              CONVERT(VARCHAR(10), FromDate, 23) AS FromDate,
              CONVERT(VARCHAR(10), ToDate, 23) AS ToDate,
              Mode, Reason
       FROM dbo.Vet_Absences
       WHERE VetId = @vetId AND AbsenceId = @absenceId;`,
      { vetId: [T.guid, vetId], absenceId: [T.guid, absenceId] }
    );
    if (!rows.length) return null;
    const r = rows[0];
    let slots = [];
    if (r.Mode === 'custom') {
      const slotRows = await tx.query(
        `SELECT SlotTime FROM dbo.Vet_AbsenceSlots WHERE AbsenceId = @absenceId ORDER BY SlotTime;`,
        { absenceId: [T.guid, absenceId] }
      );
      slots = slotRows.map((s) => s.SlotTime);
    }
    return mapAbsence(r, slots);
  }

  async function countAbsences(vetId, tx = db) {
    const rows = await tx.query(
      `SELECT COUNT(*) AS Total FROM dbo.Vet_Absences WHERE VetId = @vetId;`,
      { vetId: [T.guid, vetId] }
    );
    return Number(rows[0]?.Total || 0);
  }

  async function insertAbsenceSlots(absenceId, slots, tx) {
    for (const slot of slots) {
      await tx.exec(
        `INSERT INTO dbo.Vet_AbsenceSlots (AbsenceId, SlotTime) VALUES (@absenceId, @slotTime);`,
        { absenceId: [T.guid, absenceId], slotTime: [T.vstr(5), slot] }
      );
    }
  }

  async function createAbsence(vetId, { absenceId, from, to, mode, slots, reason }, tx = db) {
    await tx.exec(
      `INSERT INTO dbo.Vet_Absences (AbsenceId, VetId, FromDate, ToDate, Mode, Reason)
       VALUES (@absenceId, @vetId, CAST(@from AS DATE), CAST(@to AS DATE), @mode, @reason);`,
      {
        absenceId: [T.guid, absenceId],
        vetId: [T.guid, vetId],
        from: [T.ymd, from],
        to: [T.ymd, to],
        mode: [T.vstr(10), mode],
        reason: [T.str(200), reason || null]
      }
    );
    if (mode === 'custom' && Array.isArray(slots) && slots.length) {
      await insertAbsenceSlots(absenceId, slots, tx);
    }
    return {
      id: absenceId,
      from,
      to,
      mode,
      slots: mode === 'custom' ? [...slots] : [],
      reason: reason || null
    };
  }

  async function updateAbsence(vetId, absenceId, { from, to, mode, slots, reason }, tx = db) {
    const affected = await tx.exec(
      `UPDATE dbo.Vet_Absences
       SET FromDate = CAST(@from AS DATE),
           ToDate = CAST(@to AS DATE),
           Mode = @mode,
           Reason = @reason
       WHERE VetId = @vetId AND AbsenceId = @absenceId;`,
      {
        vetId: [T.guid, vetId],
        absenceId: [T.guid, absenceId],
        from: [T.ymd, from],
        to: [T.ymd, to],
        mode: [T.vstr(10), mode],
        reason: [T.str(200), reason || null]
      }
    );
    if (!affected) return null;
    await tx.exec(
      `DELETE FROM dbo.Vet_AbsenceSlots WHERE AbsenceId = @absenceId;`,
      { absenceId: [T.guid, absenceId] }
    );
    if (mode === 'custom' && Array.isArray(slots) && slots.length) {
      await insertAbsenceSlots(absenceId, slots, tx);
    }
    return {
      id: absenceId,
      from,
      to,
      mode,
      slots: mode === 'custom' ? [...slots] : [],
      reason: reason || null
    };
  }

  async function removeAbsence(vetId, absenceId, tx = db) {
    const rows = await tx.query(
      `DELETE FROM dbo.Vet_Absences OUTPUT DELETED.AbsenceId WHERE VetId = @vetId AND AbsenceId = @absenceId;`,
      { vetId: [T.guid, vetId], absenceId: [T.guid, absenceId] }
    );
    return rows.length > 0;
  }

  async function listAffectedBookingsForSchedule(vetId, providerId, removedSlotsByWeekday, todayYmd, nowTime, limit = 20, tx = db) {
    if (!removedSlotsByWeekday || removedSlotsByWeekday.size === 0) {
      return { total: 0, items: [] };
    }
    const rows = await tx.query(
      `SELECT CONVERT(VARCHAR(10), BookingDate, 23) AS BookingDate, BookingTime, PetName
       FROM dbo.Bookings
       WHERE ${HELD_VET_SQL()} = @vetId
         AND ProviderId = @providerId
         AND Status IN ('pending', 'confirmed')
         AND (
           BookingDate > CAST(@todayYmd AS DATE)
           OR (BookingDate = CAST(@todayYmd AS DATE) AND BookingTime > @nowTime)
         )
       ORDER BY BookingDate ASC, BookingTime ASC;`,
      {
        vetId: [T.guid, vetId],
        providerId: [T.vstr(50), providerId],
        todayYmd: [T.ymd, todayYmd],
        nowTime: [T.vstr(5), nowTime]
      }
    );
    const matched = [];
    for (const r of rows) {
      const wd = weekdayOf(r.BookingDate);
      const removed = removedSlotsByWeekday.get(wd);
      if (removed && removed.has(r.BookingTime)) {
        matched.push({
          date: r.BookingDate,
          time: r.BookingTime,
          petName: r.PetName || null
        });
      }
    }
    return {
      total: matched.length,
      items: matched.slice(0, limit)
    };
  }

  async function countAffectedBookingsForSchedule(vetId, providerId, removedSlotsByWeekday, fromYmd, tx = db) {
    if (!removedSlotsByWeekday || removedSlotsByWeekday.size === 0) return 0;
    const rows = await tx.query(
      `SELECT CONVERT(VARCHAR(10), BookingDate, 23) AS BookingDate, BookingTime
       FROM dbo.Bookings
       WHERE ${HELD_VET_SQL()} = @vetId
         AND ProviderId = @providerId
         AND Status IN ('pending', 'confirmed')
         AND BookingDate >= CAST(@fromYmd AS DATE);`,
      {
        vetId: [T.guid, vetId],
        providerId: [T.vstr(50), providerId],
        fromYmd: [T.ymd, fromYmd]
      }
    );
    let count = 0;
    for (const r of rows) {
      const wd = weekdayOf(r.BookingDate);
      const removed = removedSlotsByWeekday.get(wd);
      if (removed && removed.has(r.BookingTime)) count += 1;
    }
    return count;
  }

  async function countAffectedBookingsForAbsence(vetId, fromYmd, toYmd, mode, slots, tx = db) {
    const rows = await tx.query(
      `SELECT BookingTime
       FROM dbo.Bookings
       WHERE ${HELD_VET_SQL()} = @vetId
         AND Status IN ('pending', 'confirmed')
         AND BookingDate BETWEEN CAST(@fromYmd AS DATE) AND CAST(@toYmd AS DATE);`,
      {
        vetId: [T.guid, vetId],
        fromYmd: [T.ymd, fromYmd],
        toYmd: [T.ymd, toYmd]
      }
    );
    if (mode !== 'custom') return rows.length;
    const slotSet = new Set(slots || []);
    return rows.filter((r) => slotSet.has(r.BookingTime)).length;
  }

  /**
   * Lịch pending/confirmed bị ảnh hưởng bởi một đợt vắng (cùng điều kiện với countAffectedBookingsForAbsence),
   * MỘT truy vấn (có tên cơ sở), sắp xếp theo ngày giờ. Không có ghi chú/tên thú cưng/liên hệ khách.
   */
  async function listAffectedBookingsForAbsence(vetId, fromYmd, toYmd, mode, slots, tx = db) {
    const rows = await tx.query(
      `SELECT b.BookingId, b.UserId, b.ProviderId, p.Name AS ProviderName,
              CONVERT(VARCHAR(10), b.BookingDate, 23) AS BookingDate, b.BookingTime
       FROM dbo.Bookings b
       LEFT JOIN dbo.Providers p ON p.ProviderId = b.ProviderId
       WHERE ${HELD_VET_SQL('b')} = @vetId
         AND b.Status IN ('pending', 'confirmed')
         AND b.BookingDate BETWEEN CAST(@fromYmd AS DATE) AND CAST(@toYmd AS DATE)
       ORDER BY b.BookingDate ASC, b.BookingTime ASC, b.BookingId ASC;`,
      {
        vetId: [T.guid, vetId],
        fromYmd: [T.ymd, fromYmd],
        toYmd: [T.ymd, toYmd]
      }
    );
    const slotSet = new Set(slots || []);
    return rows
      .filter((r) => mode !== 'custom' || slotSet.has(r.BookingTime))
      .map((r) => ({
        bookingId: lc(r.BookingId),
        ownerId: lc(r.UserId),
        providerId: r.ProviderId,
        providerName: r.ProviderName || null,
        date: r.BookingDate,
        time: r.BookingTime
      }));
  }

  async function getVetAvailabilityData(vetId, providerId, date, tx = db) {
    const facRows = await tx.query(
      `SELECT vf.ScheduleCustom
       FROM dbo.Vet_Facilities vf
       JOIN dbo.Users u ON u.UserId = vf.VetId
       WHERE vf.VetId = @vetId
         AND vf.ProviderId = @providerId
         AND vf.Status = 'active'
         AND u.Status = 'active';`,
      { vetId: [T.guid, vetId], providerId: [T.vstr(50), providerId] }
    );
    if (!facRows.length) return null;
    const vetCustom = Boolean(facRows[0].ScheduleCustom);
    const wd = weekdayOf(date);
    let vetWeekSlots = null;
    if (vetCustom) {
      const sRows = await tx.query(
        `SELECT SlotTime
         FROM dbo.Vet_Schedules
         WHERE VetId = @vetId AND ProviderId = @providerId AND Weekday = @weekday;`,
        { vetId: [T.guid, vetId], providerId: [T.vstr(50), providerId], weekday: [T.tinyint, wd] }
      );
      vetWeekSlots = new Set(sRows.map((r) => r.SlotTime));
    }
    const vetAbsences = await listAbsences(vetId, date, tx);
    return { vetCustom, vetWeekSlots, vetAbsences };
  }

  async function listActiveVetsForProvider(providerId, date, tx = db) {
    const vets = await tx.query(
      `SELECT TOP 50 u.UserId AS VetId, u.FullName, vf.ScheduleCustom,
              u.Specialty, u.ExperienceYears, u.Bio, u.AvatarUrl, u.Qualifications
       FROM dbo.Vet_Facilities vf
       JOIN dbo.Users u ON u.UserId = vf.VetId
       WHERE vf.ProviderId = @providerId
         AND vf.Status = 'active'
         AND u.Status = 'active'
         AND u.Role = 'vet'
         AND (u.OrgLicenseExpiresOn IS NULL OR u.OrgLicenseExpiresOn >= CAST(@date AS DATE))
       ORDER BY CASE WHEN u.ProviderId = @providerId THEN 0 ELSE 1 END, u.FullName ASC;`,
      { providerId: [T.vstr(50), providerId], date: [T.ymd, date] }
    );
    if (!vets.length) return [];

    const wd = weekdayOf(date);
    const customVetIds = vets.filter((v) => v.ScheduleCustom).map((v) => v.VetId);
    const weekSlotsByVet = new Map();
    if (customVetIds.length) {
      const schedRows = await tx.query(
        `SELECT vs.VetId, vs.SlotTime
         FROM dbo.Vet_Schedules vs
         JOIN dbo.Vet_Facilities vf ON vf.VetId = vs.VetId AND vf.ProviderId = vs.ProviderId
         WHERE vs.ProviderId = @providerId AND vs.Weekday = @weekday AND vf.Status = 'active' AND vf.ScheduleCustom = 1;`,
        { providerId: [T.vstr(50), providerId], weekday: [T.tinyint, wd] }
      );
      for (const r of schedRows) {
        if (!weekSlotsByVet.has(r.VetId)) weekSlotsByVet.set(r.VetId, new Set());
        weekSlotsByVet.get(r.VetId).add(r.SlotTime);
      }
    }

    const absRows = await tx.query(
      `SELECT a.AbsenceId, a.VetId,
              CONVERT(VARCHAR(10), a.FromDate, 23) AS FromDate,
              CONVERT(VARCHAR(10), a.ToDate, 23) AS ToDate,
              a.Mode
       FROM dbo.Vet_Absences a
       JOIN dbo.Vet_Facilities vf ON vf.VetId = a.VetId
       WHERE vf.ProviderId = @providerId AND vf.Status = 'active'
         AND a.FromDate <= CAST(@date AS DATE) AND a.ToDate >= CAST(@date AS DATE);`,
      { providerId: [T.vstr(50), providerId], date: [T.ymd, date] }
    );
    const absSlotsMap = new Map();
    if (absRows.some((a) => a.Mode === 'custom')) {
      const sr = await tx.query(
        `SELECT s.AbsenceId, s.SlotTime
         FROM dbo.Vet_AbsenceSlots s
         JOIN dbo.Vet_Absences a ON a.AbsenceId = s.AbsenceId
         JOIN dbo.Vet_Facilities vf ON vf.VetId = a.VetId
         WHERE vf.ProviderId = @providerId AND vf.Status = 'active'
           AND a.FromDate <= CAST(@date AS DATE) AND a.ToDate >= CAST(@date AS DATE);`,
        { providerId: [T.vstr(50), providerId], date: [T.ymd, date] }
      );
      for (const r of sr) {
        if (!absSlotsMap.has(r.AbsenceId)) absSlotsMap.set(r.AbsenceId, new Set());
        absSlotsMap.get(r.AbsenceId).add(r.SlotTime);
      }
    }
    const absencesByVet = new Map();
    for (const a of absRows) {
      if (!absencesByVet.has(a.VetId)) absencesByVet.set(a.VetId, []);
      absencesByVet.get(a.VetId).push({
        id: a.AbsenceId,
        from: a.FromDate,
        to: a.ToDate,
        mode: a.Mode,
        slots: a.Mode === 'custom' ? (absSlotsMap.get(a.AbsenceId) || new Set()) : new Set()
      });
    }

    // Hồ sơ bác sĩ (V2-FE): cơ sở đang công tác (active) + số ca đã hoàn tất — 2 tín hiệu khách quan
    // hiện trong modal "Xem hồ sơ" ở bước chọn bác sĩ. Không phải dữ liệu lịch (date), nên gom 1 lần
    // cho cả danh sách thay vì lặp lại theo từng vet.
    const vetIds = vets.map((v) => v.VetId);
    const facRows = await tx.query(
      `SELECT vf.VetId, p.ProviderId, p.Name
       FROM dbo.Vet_Facilities vf
       JOIN dbo.Providers p ON p.ProviderId = vf.ProviderId
       WHERE vf.VetId IN (${vetIds.map((_, i) => `@v${i}`).join(',')}) AND vf.Status = 'active'
       ORDER BY CASE WHEN p.ProviderId = @providerId THEN 0 ELSE 1 END, p.Name ASC;`,
      { providerId: [T.vstr(50), providerId], ...Object.fromEntries(vetIds.map((id, i) => [`v${i}`, [T.guid, id]])) }
    );
    const facilitiesByVet = new Map();
    for (const r of facRows) {
      if (!facilitiesByVet.has(r.VetId)) facilitiesByVet.set(r.VetId, []);
      facilitiesByVet.get(r.VetId).push({ providerId: r.ProviderId, name: r.Name });
    }
    const completedRows = await tx.query(
      `SELECT VetId, COUNT(*) AS Cnt
       FROM dbo.Bookings
       WHERE VetId IN (${vetIds.map((_, i) => `@c${i}`).join(',')}) AND CompletedAt IS NOT NULL
       GROUP BY VetId;`,
      Object.fromEntries(vetIds.map((id, i) => [`c${i}`, [T.guid, id]]))
    );
    const completedByVet = new Map(completedRows.map((r) => [r.VetId, Number(r.Cnt)]));

    return vets.map((v) => ({
      vetId: lc(v.VetId),
      fullName: v.FullName,
      specialty: v.Specialty || null,
      experienceYears: v.ExperienceYears !== undefined && v.ExperienceYears !== null ? Number(v.ExperienceYears) : null,
      bio: v.Bio || null,
      qualifications: v.Qualifications || null,
      avatarUrl: v.AvatarUrl || null,
      facilities: facilitiesByVet.get(v.VetId) || [],
      completedCount: completedByVet.get(v.VetId) || 0,
      vetCustom: Boolean(v.ScheduleCustom),
      vetWeekSlots: v.ScheduleCustom ? (weekSlotsByVet.get(v.VetId) || new Set()) : null,
      vetAbsences: absencesByVet.get(v.VetId) || []
    }));
  }

  return {
    /** R1: khóa bác sĩ dùng chung (db.js) — ĐẦU transaction của mọi thao tác ghi lịch bác sĩ. */
    acquireVetLock: (tx, vetId) => acquireVetLock(tx, vetId),
    getForVetFacility,
    getForVetFacilities,
    saveVetSchedule,
    listAbsences,
    listAbsenceRanges,
    getAbsenceById,
    countAbsences,
    createAbsence,
    updateAbsence,
    removeAbsence,
    countAffectedBookingsForSchedule,
    listAffectedBookingsForSchedule,
    countAffectedBookingsForAbsence,
    listAffectedBookingsForAbsence,
    getVetAvailabilityData,
    listActiveVetsForProvider
  };
};
