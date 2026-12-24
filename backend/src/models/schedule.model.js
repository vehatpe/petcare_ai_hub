'use strict';

const { T, isUniqueViolation, acquireVetLock } = require('./db');
const { conflict } = require('../utils/errors');

function mapDayOff(row, slots = []) {
  return {
    id: Number(row.DayOffId),
    date: row.OffDate,
    mode: row.Mode || 'closed',
    slots,
    reason: row.Reason || null
  };
}

module.exports = (db) => {
  async function listDaysOff(providerId, fromYmd = null, tx = db) {
    const params = { providerId: [T.vstr(50), providerId] };
    let where = 'ProviderId = @providerId';
    if (fromYmd) {
      where += ' AND OffDate >= CAST(@fromYmd AS DATE)';
      params.fromYmd = [T.ymd, fromYmd];
    }
    const rows = await tx.query(
      `SELECT DayOffId, CONVERT(VARCHAR(10), OffDate, 23) AS OffDate, Mode, Reason
       FROM dbo.ProviderDaysOff
       WHERE ${where}
       ORDER BY OffDate ASC;`,
      params
    );
    if (!rows.length) return [];

    const hasCustom = rows.some((r) => r.Mode === 'custom');
    const slotsMap = new Map();
    if (hasCustom) {
      const slotRows = await tx.query(
        `SELECT s.DayOffId, s.SlotTime
         FROM dbo.ProviderDayOffSlots s
         JOIN dbo.ProviderDaysOff d ON d.DayOffId = s.DayOffId
         WHERE d.${where}
         ORDER BY s.DayOffId, s.SlotTime;`,
        params
      );
      for (const sr of slotRows) {
        const id = Number(sr.DayOffId);
        if (!slotsMap.has(id)) slotsMap.set(id, []);
        slotsMap.get(id).push(sr.SlotTime);
      }
    }
    return rows.map((r) => mapDayOff(r, r.Mode === 'custom' ? (slotsMap.get(Number(r.DayOffId)) || []) : []));
  }

  async function getForProvider(providerId, fromYmd = null, tx = db) {
    const provRows = await tx.query(
      'SELECT ScheduleCustom FROM dbo.Providers WHERE ProviderId = @providerId;',
      { providerId: [T.vstr(50), providerId] }
    );
    const custom = Boolean(provRows[0] && provRows[0].ScheduleCustom);
    const weeklyRows = custom
      ? await tx.query(
        'SELECT Weekday, SlotTime FROM dbo.ProviderSchedules WHERE ProviderId = @providerId ORDER BY Weekday, SlotTime;',
        { providerId: [T.vstr(50), providerId] }
      )
      : [];
    const daysOff = await listDaysOff(providerId, fromYmd, tx);
    return { custom, weeklyRows, daysOff };
  }

  /**
   * Đọc theo lô giờ mở cửa hằng tuần của nhiều cơ sở: đúng 2 truy vấn dù có bao nhiêu cơ sở.
   * Trả Map providerId -> { custom, weeklyRows } (cơ sở không tồn tại thì không có trong Map).
   * Chỉ lấy mẫu tuần; ngày nghỉ ngoại lệ không thuộc bản tổng quan nên `todayYmd` chỉ để đồng bộ chữ ký
   * với getForProvider và không dùng.
   */
  async function getForProviders(providerIds, todayYmd = null) {
    void todayYmd;
    const result = new Map();
    const ids = [...new Set((providerIds || []).filter((p) => typeof p === 'string' && p))];
    if (!ids.length) return result;
    const params = {};
    ids.forEach((id, i) => { params[`p${i}`] = [T.vstr(50), id]; });
    const inList = ids.map((_, i) => `@p${i}`).join(', ');
    const provRows = await db.query(
      `SELECT ProviderId, ScheduleCustom FROM dbo.Providers WHERE ProviderId IN (${inList});`,
      params
    );
    for (const r of provRows) {
      result.set(r.ProviderId, { custom: Boolean(r.ScheduleCustom), weeklyRows: [] });
    }
    if (![...result.values()].some((v) => v.custom)) return result;
    const slotRows = await db.query(
      `SELECT ProviderId, Weekday, SlotTime
       FROM dbo.ProviderSchedules
       WHERE ProviderId IN (${inList})
       ORDER BY ProviderId, Weekday, SlotTime;`,
      params
    );
    for (const r of slotRows) {
      const entry = result.get(r.ProviderId);
      if (entry && entry.custom) entry.weeklyRows.push({ Weekday: r.Weekday, SlotTime: r.SlotTime });
    }
    return result;
  }

  async function insertSlots(dayOffId, slots, tx) {
    for (const slot of slots) {
      await tx.exec(
        'INSERT INTO dbo.ProviderDayOffSlots (DayOffId, SlotTime) VALUES (@dayOffId, @slotTime);',
        { dayOffId: [T.int, dayOffId], slotTime: [T.vstr(5), slot] }
      );
    }
  }

  async function addDaysOff(providerId, rows, tx = db) {
    const created = [];
    for (const row of rows) {
      const mode = row.mode === 'custom' ? 'custom' : 'closed';
      const slots = mode === 'custom' && Array.isArray(row.slots) ? row.slots : [];
      try {
        const inserted = await tx.query(
          `INSERT INTO dbo.ProviderDaysOff (ProviderId, OffDate, Mode, Reason)
           OUTPUT INSERTED.DayOffId, CONVERT(VARCHAR(10), INSERTED.OffDate, 23) AS OffDate, INSERTED.Mode, INSERTED.Reason
           VALUES (@providerId, CAST(@offDate AS DATE), @mode, @reason);`,
          {
            providerId: [T.vstr(50), providerId],
            offDate: [T.ymd, row.date],
            mode: [T.vstr(10), mode],
            reason: [T.str(200), row.reason || null]
          }
        );
        const id = Number(inserted[0].DayOffId);
        if (mode === 'custom' && slots.length) {
          await insertSlots(id, slots, tx);
        }
        created.push(mapDayOff(inserted[0], slots));
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw conflict('Ngày ngoại lệ đã được thiết lập.', { date: [row.date] }, 'day_off_exists');
        }
        throw err;
      }
    }
    return created;
  }

  return {
    getForProvider,
    acquireIntegrityLock: (tx) => acquireVetLock(tx, 'schedule-integrity'),
    getForProviders,
    listDaysOff,
    addDaysOff,

    async addDayOff(providerId, row, tx = db) {
      const [item] = await addDaysOff(providerId, [row], tx);
      return item;
    },

    async getDayOffById(providerId, dayOffId, tx = db) {
      const rows = await tx.query(
        `SELECT DayOffId, CONVERT(VARCHAR(10), OffDate, 23) AS OffDate, Mode, Reason
         FROM dbo.ProviderDaysOff
         WHERE DayOffId = @dayOffId AND ProviderId = @providerId;`,
        { dayOffId: [T.int, dayOffId], providerId: [T.vstr(50), providerId] }
      );
      if (!rows.length) return null;
      const r = rows[0];
      let slots = [];
      if (r.Mode === 'custom') {
        const slotRows = await tx.query(
          'SELECT SlotTime FROM dbo.ProviderDayOffSlots WHERE DayOffId = @dayOffId ORDER BY SlotTime;',
          { dayOffId: [T.int, dayOffId] }
        );
        slots = slotRows.map((s) => s.SlotTime);
      }
      return mapDayOff(r, slots);
    },

    async updateDayOff(providerId, dayOffId, { mode, slots = [], reason = null }, tx = db) {
      const normMode = mode === 'custom' ? 'custom' : 'closed';
      const normSlots = normMode === 'custom' && Array.isArray(slots) ? slots : [];
      const rows = await tx.query(
        `UPDATE dbo.ProviderDaysOff
         SET Mode = @mode, Reason = @reason
         OUTPUT INSERTED.DayOffId, CONVERT(VARCHAR(10), INSERTED.OffDate, 23) AS OffDate, INSERTED.Mode, INSERTED.Reason
         WHERE DayOffId = @dayOffId AND ProviderId = @providerId;`,
        {
          dayOffId: [T.int, dayOffId],
          providerId: [T.vstr(50), providerId],
          mode: [T.vstr(10), normMode],
          reason: [T.str(200), reason || null]
        }
      );
      if (!rows.length) return null;
      await tx.exec(
        'DELETE FROM dbo.ProviderDayOffSlots WHERE DayOffId = @dayOffId;',
        { dayOffId: [T.int, dayOffId] }
      );
      if (normMode === 'custom' && normSlots.length) {
        await insertSlots(dayOffId, normSlots, tx);
      }
      return mapDayOff(rows[0], normSlots);
    },

    async replaceWeekly(providerId, { custom, weekly }, tx = db) {
      await tx.exec(
        'UPDATE dbo.Providers SET ScheduleCustom = @custom WHERE ProviderId = @providerId;',
        { custom: [T.bool, custom ? 1 : 0], providerId: [T.vstr(50), providerId] }
      );
      await tx.exec(
        'DELETE FROM dbo.ProviderSchedules WHERE ProviderId = @providerId;',
        { providerId: [T.vstr(50), providerId] }
      );
      if (!custom || !Array.isArray(weekly)) return;
      for (const day of weekly) {
        for (const slot of day.slots) {
          await tx.exec(
            `INSERT INTO dbo.ProviderSchedules (ProviderId, Weekday, SlotTime)
             VALUES (@providerId, @weekday, @slotTime);`,
            {
              providerId: [T.vstr(50), providerId],
              weekday: [T.int, day.weekday],
              slotTime: [T.vstr(5), slot]
            }
          );
        }
      }
    },

    async removeDayOff(providerId, dayOffId, tx = db) {
      const r = await tx.exec(
        'DELETE FROM dbo.ProviderDaysOff WHERE DayOffId = @dayOffId AND ProviderId = @providerId;',
        { dayOffId: [T.int, dayOffId], providerId: [T.vstr(50), providerId] }
      );
      return (r.rowsAffected && r.rowsAffected[0] || 0) > 0;
    },

    async countActiveBookingsOn(providerId, date) {
      const rows = await db.query(
        `SELECT COUNT(*) AS Total FROM dbo.Bookings
         WHERE ProviderId = @providerId AND BookingDate = CAST(@date AS DATE)
           AND Status IN ('pending', 'confirmed');`,
        { providerId: [T.vstr(50), providerId], date: [T.ymd, date] }
      );
      return Number(rows[0] && rows[0].Total || 0);
    },

    async listActiveBookingTimes(providerId, fromYmd, toYmd, tx = db) {
      const rows = await tx.query(
        `SELECT CONVERT(VARCHAR(10), BookingDate, 23) AS BookingDate, BookingTime
         FROM dbo.Bookings
         WHERE ProviderId = @providerId
           AND BookingDate >= CAST(@fromYmd AS DATE)
           AND (@toYmd IS NULL OR BookingDate <= CAST(@toYmd AS DATE))
           AND Status IN ('pending', 'confirmed');`,
        {
          providerId: [T.vstr(50), providerId],
          fromYmd: [T.ymd, fromYmd],
          toYmd: [T.ymd, toYmd]
        }
      );
      return rows.map((r) => ({ date: r.BookingDate, time: r.BookingTime }));
    },

    async countUpcomingDaysOff(providerId, fromYmd) {
      const rows = await db.query(
        `SELECT COUNT(*) AS Total FROM dbo.ProviderDaysOff
         WHERE ProviderId = @providerId AND OffDate >= CAST(@fromYmd AS DATE);`,
        { providerId: [T.vstr(50), providerId], fromYmd: [T.ymd, fromYmd] }
      );
      return Number(rows[0] && rows[0].Total || 0);
    }
  };
};
