'use strict';

const { T, isUniqueViolation } = require('./db');
const { conflict } = require('../utils/errors');

function mapDayOff(row) {
  return {
    id: Number(row.DayOffId),
    date: row.OffDate,
    reason: row.Reason || null
  };
}

const DAYS_OFF_SELECT = `SELECT DayOffId, CONVERT(VARCHAR(10), OffDate, 23) AS OffDate, Reason
  FROM dbo.ProviderDaysOff`;

module.exports = (db) => {
  async function listDaysOff(providerId, fromYmd) {
    const rows = await db.query(
      `${DAYS_OFF_SELECT}
       WHERE ProviderId = @providerId AND OffDate >= CAST(@fromYmd AS DATE)
       ORDER BY OffDate ASC;`,
      { providerId: [T.vstr(50), providerId], fromYmd: [T.ymd, fromYmd] }
    );
    return rows.map(mapDayOff);
  }

  async function getForProvider(providerId, fromYmd = null) {
    const provRows = await db.query(
      'SELECT ScheduleCustom FROM dbo.Providers WHERE ProviderId = @providerId;',
      { providerId: [T.vstr(50), providerId] }
    );
    const custom = Boolean(provRows[0] && provRows[0].ScheduleCustom);
    const weeklyRows = custom
      ? await db.query(
        'SELECT Weekday, SlotTime FROM dbo.ProviderSchedules WHERE ProviderId = @providerId ORDER BY Weekday, SlotTime;',
        { providerId: [T.vstr(50), providerId] }
      )
      : [];
    const daysOff = fromYmd
      ? await listDaysOff(providerId, fromYmd)
      : (await db.query(
        `${DAYS_OFF_SELECT} WHERE ProviderId = @providerId ORDER BY OffDate ASC;`,
        { providerId: [T.vstr(50), providerId] }
      )).map(mapDayOff);
    return { custom, weeklyRows, daysOff };
  }

  return {
    getForProvider,
    listDaysOff,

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

    async addDayOff(providerId, { date, reason }, tx = db) {
      try {
        const rows = await tx.query(
          `INSERT INTO dbo.ProviderDaysOff (ProviderId, OffDate, Reason)
           OUTPUT INSERTED.DayOffId, CONVERT(VARCHAR(10), INSERTED.OffDate, 23) AS OffDate, INSERTED.Reason
           VALUES (@providerId, CAST(@offDate AS DATE), @reason);`,
          {
            providerId: [T.vstr(50), providerId],
            offDate: [T.ymd, date],
            reason: [T.str(200), reason || null]
          }
        );
        return mapDayOff(rows[0]);
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw conflict('Ngày nghỉ này đã được thiết lập.', { date: 'Ngày nghỉ này đã tồn tại.' }, 'day_off_exists');
        }
        throw err;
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
