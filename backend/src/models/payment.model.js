'use strict';
const crypto = require('node:crypto');
const { T } = require('./db');

const lc = (v) => (v == null ? v : String(v).toLowerCase());
const iso = (v) => (v == null ? null : new Date(v).toISOString());

/** Sổ cái thanh toán của lịch hẹn. */
module.exports = (db) => ({
  /** Ảnh chụp lịch phục vụ thanh toán; lock = true thì khóa dòng lịch tới hết transaction. */
  async context(bookingId, runner = db, lock = false) {
    const [r] = await runner.query(
      `SELECT b.BookingId, b.BookingCode, b.UserId, b.ProviderId, b.Status, b.PriceVnd, b.DepositVnd,
              CONVERT(CHAR(10), b.BookingDate, 23) AS BookingDate, b.BookingTime, b.CancelledBy, b.CancelledAt, b.ConfirmedAt,
              b.ServiceName, b.ProviderLabel, b.PetName, u.FullName AS CustomerName
       FROM dbo.Bookings b ${lock ? 'WITH (UPDLOCK, ROWLOCK, HOLDLOCK)' : ''}
       LEFT JOIN dbo.Users u ON u.UserId = b.UserId
       WHERE b.BookingId = @id`,
      { id: [T.guid, bookingId] });
    return r ? {
      id: lc(r.BookingId), code: r.BookingCode, ownerId: lc(r.UserId), providerId: r.ProviderId, status: r.Status,
      priceVnd: r.PriceVnd, depositVnd: r.DepositVnd, date: r.BookingDate, time: r.BookingTime,
      cancelledBy: r.CancelledBy || null, cancelledAt: iso(r.CancelledAt), confirmedAt: iso(r.ConfirmedAt),
      serviceName: r.ServiceName, providerName: r.ProviderLabel, petName: r.PetName, customerName: r.CustomerName || null
    } : null;
  },
  async list(bookingId, runner = db) {
    const rows = await runner.query(
      `SELECT PaymentId, Kind, Method, AmountVnd, CreatedAt FROM dbo.Booking_Payments
       WHERE BookingId = @id ORDER BY CreatedAt, PaymentId`,
      { id: [T.guid, bookingId] });
    return rows.map((r) => ({ id: lc(r.PaymentId), kind: r.Kind, method: r.Method, amountVnd: r.AmountVnd, createdAt: iso(r.CreatedAt) }));
  },
  async insert(p, runner = db) {
    await runner.exec(
      `INSERT INTO dbo.Booking_Payments (PaymentId, BookingId, Kind, Method, AmountVnd, ActorUserId, CreatedAt)
       VALUES (@pid, @bid, @kind, @method, @amount, @actor, @at)`,
      {
        pid: [T.guid, crypto.randomUUID()], bid: [T.guid, p.bookingId], kind: [T.vstr(10), p.kind], method: [T.vstr(10), p.method],
        amount: [T.int, p.amountVnd], actor: [T.guid, p.actorUserId || null], at: [T.dt, new Date(p.createdAt)]
      });
  }
});
