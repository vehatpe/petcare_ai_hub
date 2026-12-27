'use strict';
const crypto = require('node:crypto');
const { T } = require('./db');
const { CHARGES_SQL } = require('./money-sql');

const lc = (v) => String(v).toLowerCase();
const iso = (v) => (v ? new Date(v).toISOString() : null);
const SELECT = `SELECT r.*, c.Name AS ChildName, p.Name AS ParentName FROM dbo.Chain_Requests r
  LEFT JOIN dbo.Providers c ON c.ProviderId = r.ChildProviderId
  LEFT JOIN dbo.Providers p ON p.ProviderId = r.ParentProviderId`;
const dto = (r) => ({
  id: lc(r.RequestId), childProviderId: r.ChildProviderId, childName: r.ChildName, parentProviderId: r.ParentProviderId,
  parentName: r.ParentName, kind: r.Kind || 'join', status: r.Status, reason: r.Reason || null, createdAt: iso(r.CreatedAt), decidedAt: iso(r.DecidedAt)
});

function createChainModel(db) {
  return {
    /** Khóa dòng cơ sở trong transaction để hai lệnh duyệt không chồng nhau. */
    async lockProvider(providerId, tx) {
      await tx.query('SELECT ProviderId FROM dbo.Providers WITH (UPDLOCK, HOLDLOCK) WHERE ProviderId = @id', { id: [T.vstr(50), providerId] });
    },
    async listParentCandidates(exceptId) {
      const rows = await db.query(
        `SELECT ProviderId, Name, Area FROM dbo.Providers
         WHERE IsSample = 0 AND IsActive = 1 AND ParentProviderId IS NULL AND ProviderId <> @id ORDER BY Name`,
        { id: [T.vstr(50), exceptId] });
      return rows.map((r) => ({ providerId: r.ProviderId, name: r.Name, area: r.Area }));
    },
    async listRequests(providerId, runner = db) {
      return (await runner.query(`${SELECT} WHERE r.ChildProviderId = @id OR r.ParentProviderId = @id ORDER BY r.CreatedAt DESC`,
        { id: [T.vstr(50), providerId] })).map(dto);
    },
    async getRequest(id, runner = db) {
      const rows = await runner.query(`${SELECT} WHERE r.RequestId = @id`, { id: [T.guid, id] });
      return rows[0] ? dto(rows[0]) : null;
    },
    async insertRequest({ childProviderId, parentProviderId, kind = 'join', createdAt }, runner = db) {
      await runner.exec(
        `INSERT INTO dbo.Chain_Requests (RequestId, ChildProviderId, ParentProviderId, Kind, Status, CreatedAt)
         VALUES (@rid, @child, @parent, @kind, 'pending', @at)`,
        { rid: [T.guid, crypto.randomUUID()], child: [T.vstr(50), childProviderId], parent: [T.vstr(50), parentProviderId], kind: [T.vstr(5), kind], at: [T.dt, new Date(createdAt)] });
    },
    async closeRequest({ id, status, reason = null, at }, runner = db) {
      await runner.exec("UPDATE dbo.Chain_Requests SET Status = @status, Reason = @reason, DecidedAt = @at WHERE RequestId = @id AND Status = 'pending'",
        { id: [T.guid, id], status: [T.vstr(10), status], reason: [T.str(300), reason], at: [T.dt, new Date(at)] });
    },
    async listPendingLeaves() {
      return (await db.query(`${SELECT} WHERE r.Kind = 'leave' AND r.Status = 'pending' ORDER BY r.CreatedAt`)).map(dto);
    },
    /** Lịch đang hoạt động đã từng chuyển chi nhánh qua / tới cơ sở này. */
    async countActiveTransferred(providerId, runner = db) {
      const [r] = await runner.query(
        `SELECT COUNT(*) AS N FROM dbo.Bookings b WHERE b.Status IN ('pending','confirmed') AND EXISTS (
           SELECT 1 FROM dbo.Booking_Transfers t WHERE t.BookingId = b.BookingId AND t.FromProviderId <> t.ToProviderId
             AND (t.FromProviderId = @id OR t.ToProviderId = @id))`,
        { id: [T.vstr(50), providerId] });
      return r.N;
    },
    /** Doanh thu dịch vụ (lịch hoàn tất, theo ngày hẹn) của một chi nhánh. */
    async serviceRevenue(providerId, from, to) {
      const [r] = await db.query(
        `SELECT ISNULL(SUM(x.Total), 0) AS Total FROM dbo.Bookings b
         CROSS APPLY (SELECT CAST(b.PriceVnd + ${CHARGES_SQL('b')} AS BIGINT) AS Total) x
         WHERE b.ProviderId = @id AND b.Status = 'completed' AND b.BookingDate BETWEEN @from AND @to`,
        { id: [T.vstr(50), providerId], from: [T.vstr(10), from], to: [T.vstr(10), to] });
      return Number(r.Total);
    }
  };
}

module.exports = { createChainModel };
