'use strict';

const { T } = require('./db');
const { AppError } = require('../utils/errors');

function mapDayOff(row) {
  return {
    id: Number(row.DayOffId),
    date: row.OffDate,
    reason: row.Reason || null
  };
}

module.exports = (db) => ({
  async getForProvider(providerId, fromYmd = null) {
    const prov = await db.queryOne(
      'SELECT ScheduleCustom FROM dbo.Providers WHERE ProviderId = @providerId;',
      [['providerId', T.vstr(50), providerId]]
    );
    const custom = Boolean(prov && prov.ScheduleCustom);
    const weeklyRows = custom
      ? await db.queryAll(
          'SELECT Weekday, SlotTime FROM dbo.ProviderSchedules WHERE ProviderId = @providerId ORDER BY Weekday, SlotTime;',
          [['providerId', T.vstr(50), providerId]]
        )
      : [];
    const daysOff = fromYmd
      ? await this.listDaysOff(providerId, fromYmd)
      : (await db.queryAll(
          `SELECT DayOffId, CONVERT(VARCHAR(10), OffDate, 23) AS OffDate, Reason
           FROM dbo.ProviderDaysOff WHERE ProviderId = @providerId ORDER BY OffDate ASC;`,
          [['providerId', T.vstr(50), providerId]]
        )).map(mapDayOff);
    return { custom, weeklyRows, daysOff };
  },

  async replaceWeekly(providerId, { custom, weekly }, tx = db) {
    await tx.exec(
      'UPDATE dbo.Providers SET ScheduleCustom = @custom WHERE ProviderId = @providerId;',
      [['custom', T.bit, custom ? 1 : 0], ['providerId', T.vstr(50), providerId]]
    );
    await tx.exec(
      'DELETE FROM dbo.ProviderSchedules WHERE ProviderId = @providerId;',
      [['providerId', T.vstr(50), providerId]]
    );
    if (!custom || !Array.isArray(weekly)) return;
    for (const day of weekly) {
      for (const slot of day.slots) {
        await tx.exec(
          `INSERT INTO dbo.ProviderSchedules (ProviderId, Weekday, SlotTime)
           VALUES (@providerId, @weekday, @slotTime);`,
          [
            ['providerId', T.vstr(50), providerId],
            ['weekday', T.tinyint, day.weekday],
            ['slotTime', T.vstr(5), slot]
          ]
        );
      }
    }
  },

  async listDaysOff(providerId, fromYmd) {
    const rows = await db.queryAll(
      `SELECT DayOffId, CONVERT(VARCHAR(10), OffDate, 23) AS OffDate, Reason
       FROM dbo.ProviderDaysOff
       WHERE ProviderId = @providerId AND OffDate >= @fromYmd
       ORDER BY OffDate ASC;`,
      [['providerId', T.vstr(50), providerId], ['fromYmd', T.ymd, fromYmd]]
    );
    return rows.map(mapDayOff);
  },

  async addDayOff(providerId, { date, reason }, tx = db) {
    try {
      const row = await tx.queryOne(
        `INSERT INTO dbo.ProviderDaysOff (ProviderId, OffDate, Reason)
         OUTPUT INSERTED.DayOffId, CONVERT(VARCHAR(10), INSERTED.OffDate, 23) AS OffDate, INSERTED.Reason
         VALUES (@providerId, @offDate, @reason);`,
        [
          ['providerId', T.vstr(50), providerId],
          ['offDate', T.ymd, date],
          ['reason', T.str(200), reason || null]
        ]
      );
      return mapDayOff(row);
    } catch (err) {
      const code = err && (err.number || err.code);
      if (code === 2627 || code === 2601) {
        throw AppError.conflict('Ngày nghỉ này đã được thiết lập.', { date: 'Ngày nghỉ này đã tồn tại.' }, 'day_off_exists');
      }
      throw err;
    }
  },

  async removeDayOff(providerId, dayOffId, tx = db) {
    const r = await tx.exec(
      'DELETE FROM dbo.ProviderDaysOff WHERE DayOffId = @dayOffId AND ProviderId = @providerId;',
      [['dayOffId', T.int, dayOffId], ['providerId', T.vstr(50), providerId]]
    );
    return (r.rowsAffected?.[0] || 0) > 0;
  },

  async countActiveBookingsOn(providerId, date) {
    const row = await db.queryOne(
      `SELECT COUNT(*) AS Total FROM dbo.Bookings
       WHERE ProviderId = @providerId AND BookingDate = @date AND Status IN ('pending', 'confirmed');`,
      [['providerId', T.vstr(50), providerId], ['date', T.ymd, date]]
    );
    return Number(row?.Total || 0);
  },

  async countUpcomingDaysOff(providerId, fromYmd) {
    const row = await db.queryOne(
      `SELECT COUNT(*) AS Total FROM dbo.ProviderDaysOff
       WHERE ProviderId = @providerId AND OffDate >= @fromYmd;`,
      [['providerId', T.vstr(50), providerId], ['fromYmd', T.ymd, fromYmd]]
    );
    return Number(row?.Total || 0);
  }
});
