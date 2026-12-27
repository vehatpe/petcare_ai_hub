'use strict';
const crypto = require('node:crypto');
const { T } = require('./db');

const lc = (v) => String(v).toLowerCase();
const iso = (v) => (v ? new Date(v).toISOString() : null);
const SELECT = `SELECT t.*, b.BookingCode, b.ServiceName, f.Name AS FromName, o.Name AS ToName
  FROM dbo.Branch_Transfers t
  JOIN dbo.Bookings b ON b.BookingId = t.BookingId
  LEFT JOIN dbo.Providers f ON f.ProviderId = t.FromProviderId
  LEFT JOIN dbo.Providers o ON o.ProviderId = t.ToProviderId`;
const dto = (r) => ({
  id: lc(r.TransferId), bookingId: lc(r.BookingId), code: r.BookingCode, serviceName: r.ServiceName,
  fromProviderId: r.FromProviderId, fromName: r.FromName, toProviderId: r.ToProviderId, toName: r.ToName,
  amountVnd: r.AmountVnd, status: r.Status, method: r.Method || null, reference: r.Reference || null,
  rejectReason: r.RejectReason || null, createdAt: iso(r.CreatedAt), sentAt: iso(r.SentAt), receivedAt: iso(r.ReceivedAt)
});

function createSettlementModel(db) {
  const mine = 'WHERE (t.FromProviderId = @pid OR t.ToProviderId = @pid)';
  return {
    async listByBooking(bookingId, runner = db) {
      return (await runner.query(`${SELECT} WHERE t.BookingId = @id ORDER BY t.CreatedAt`, { id: [T.guid, bookingId] })).map(dto);
    },
    async listByProvider(providerId, runner = db) {
      return (await runner.query(`${SELECT} ${mine} AND t.Status <> 'cancelled' ORDER BY t.CreatedAt DESC`, { pid: [T.vstr(50), providerId] })).map(dto);
    },
    async listOpen(runner = db) {
      return (await runner.query(`${SELECT} WHERE t.Status IN ('pending','sent')`)).map(dto);
    },
    async get(id, runner = db) {
      const rows = await runner.query(`${SELECT} WHERE t.TransferId = @id`, { id: [T.guid, id] });
      return rows[0] ? dto(rows[0]) : null;
    },
    async insert(t, runner = db) {
      const id = crypto.randomUUID();
      await runner.exec(
        `INSERT INTO dbo.Branch_Transfers (TransferId, BookingId, FromProviderId, ToProviderId, AmountVnd, Status, CreatedAt)
         VALUES (@id, @bid, @from, @to, @amount, 'pending', @at)`,
        { id: [T.guid, id], bid: [T.guid, t.bookingId], from: [T.vstr(50), t.fromProviderId], to: [T.vstr(50), t.toProviderId],
          amount: [T.int, t.amountVnd], at: [T.dt, new Date(t.createdAt)] });
      return id;
    },
    async update(t, runner = db) {
      await runner.exec(
        `UPDATE dbo.Branch_Transfers SET AmountVnd = @amount, Status = @status, Method = @method, Reference = @reference,
                RejectReason = @reason, SentAt = @sent, ReceivedAt = @received WHERE TransferId = @id`,
        { id: [T.guid, t.id], amount: [T.int, t.amountVnd], status: [T.vstr(10), t.status], method: [T.vstr(10), t.method],
          reference: [T.str(100), t.reference], reason: [T.str(300), t.rejectReason],
          sent: [T.dt, t.sentAt ? new Date(t.sentAt) : null], received: [T.dt, t.receivedAt ? new Date(t.receivedAt) : null] });
    },
    /** Lịch hoàn tất có tiền do chi nhánh khác thu và có liên quan tới cơ sở này. */
    async syncCandidates(providerId, runner = db) {
      const rows = await runner.query(
        `SELECT DISTINCT b.BookingId FROM dbo.Bookings b JOIN dbo.Booking_Payments p ON p.BookingId = b.BookingId
         WHERE b.Status = 'completed' AND p.ProviderId <> b.ProviderId AND (b.ProviderId = @pid OR p.ProviderId = @pid)`,
        { pid: [T.vstr(50), providerId] });
      return rows.map((r) => lc(r.BookingId));
    },
    /** Lịch đã chuyển đi mà cơ sở này từng thu tiền (mọi trạng thái). */
    async movedCollections(providerId, runner = db) {
      const rows = await runner.query(
        `SELECT b.BookingId, b.BookingCode, b.ServiceName, b.Status, pr.Name AS BranchName,
                SUM(CASE WHEN p.Kind = 'refund' THEN -p.AmountVnd ELSE p.AmountVnd END) AS Held
         FROM dbo.Booking_Payments p
         JOIN dbo.Bookings b ON b.BookingId = p.BookingId
         LEFT JOIN dbo.Providers pr ON pr.ProviderId = b.ProviderId
         WHERE p.ProviderId = @pid AND b.ProviderId <> @pid AND p.Status = 'confirmed'
         GROUP BY b.BookingId, b.BookingCode, b.ServiceName, b.Status, pr.Name`,
        { pid: [T.vstr(50), providerId] });
      return rows.map((r) => ({ bookingId: lc(r.BookingId), code: r.BookingCode, serviceName: r.ServiceName, status: r.Status, branchName: r.BranchName, heldVnd: Number(r.Held) }));
    }
  };
}

module.exports = { createSettlementModel };
