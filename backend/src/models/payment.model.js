'use strict';
const crypto = require('node:crypto');
const { T } = require('./db');
const { CHARGES_SQL } = require('./money-sql');

const lc = (v) => (v == null ? v : String(v).toLowerCase());
const iso = (v) => (v == null ? null : new Date(v).toISOString());

/** Sổ cái thanh toán của lịch hẹn. */
module.exports = (db) => ({
  /** Ảnh chụp lịch phục vụ thanh toán; lock = true thì khóa dòng lịch tới hết transaction. */
  async context(bookingId, runner = db, lock = false) {
    const [r] = await runner.query(
      `SELECT b.BookingId, b.BookingCode, b.UserId, b.ProviderId, b.Status, b.PriceVnd, b.DepositVnd,
              CONVERT(CHAR(10), b.BookingDate, 23) AS BookingDate, b.BookingTime, b.CancelledBy, b.CancelledAt, b.ConfirmedAt,
              b.ServiceName, b.ProviderLabel, b.PetName, b.InvoiceIssuedAt, b.DepositForfeitLocked, u.FullName AS CustomerName
       FROM dbo.Bookings b ${lock ? 'WITH (UPDLOCK, ROWLOCK, HOLDLOCK)' : ''}
       LEFT JOIN dbo.Users u ON u.UserId = b.UserId
       WHERE b.BookingId = @id`,
      { id: [T.guid, bookingId] });
    return r ? {
      id: lc(r.BookingId), code: r.BookingCode, ownerId: lc(r.UserId), providerId: r.ProviderId, status: r.Status,
      priceVnd: r.PriceVnd, depositVnd: r.DepositVnd, date: r.BookingDate, time: r.BookingTime,
      cancelledBy: r.CancelledBy || null, cancelledAt: iso(r.CancelledAt), confirmedAt: iso(r.ConfirmedAt),
      serviceName: r.ServiceName, providerName: r.ProviderLabel, petName: r.PetName, customerName: r.CustomerName || null, invoiceIssuedAt: iso(r.InvoiceIssuedAt), forfeitLocked: Boolean(r.DepositForfeitLocked)
    } : null;
  },
  async list(bookingId, runner = db) {
    const rows = await runner.query(
      `SELECT PaymentId, Kind, Method, AmountVnd, CreatedAt, Status, ProviderId, Reference, Note, StatusReason,
              (SELECT pr.Name FROM dbo.Providers pr WHERE pr.ProviderId = Booking_Payments.ProviderId) AS BranchName FROM dbo.Booking_Payments
       WHERE BookingId = @id ORDER BY CreatedAt, PaymentId`,
      { id: [T.guid, bookingId] });
    return rows.map((r) => ({
      id: lc(r.PaymentId), kind: r.Kind, method: r.Method, amountVnd: r.AmountVnd, createdAt: iso(r.CreatedAt),
      status: r.Status, providerId: r.ProviderId || null, branchName: r.BranchName || null, reference: r.Reference || null, note: r.Note || null, statusReason: r.StatusReason || null
    }));
  },
  async listPending(providerId = null, runner = db) {
    const rows = await runner.query(
      `SELECT TOP (100) p.PaymentId, p.BookingId, p.Kind, p.AmountVnd, p.CreatedAt, p.StatusReason, ISNULL(p.ProviderId, b.ProviderId) AS ProviderId,
              b.BookingCode, b.ServiceName, b.PetName
       FROM dbo.Booking_Payments p JOIN dbo.Bookings b ON b.BookingId = p.BookingId
       WHERE p.Status = 'pending' ${providerId ? 'AND ISNULL(p.ProviderId, b.ProviderId) = @providerId' : ''}
       ORDER BY p.CreatedAt`,
      providerId ? { providerId: [T.vstr(50), providerId] } : {});
    return rows.map((r) => ({ paymentId: lc(r.PaymentId), bookingId: lc(r.BookingId), kind: r.Kind, amountVnd: r.AmountVnd,
      createdAt: iso(r.CreatedAt), providerId: r.ProviderId, code: r.BookingCode, serviceName: r.ServiceName, petName: r.PetName,
      disputed: Boolean(r.StatusReason) }));
  },
  async setStatus({ id, status, reason = null, method = null, reference = null, actorUserId, at }, runner = db) {
    await runner.exec(
      `UPDATE dbo.Booking_Payments SET Status = @status, StatusReason = @reason, Method = ISNULL(@method, Method),
              Reference = ISNULL(@reference, Reference), DecidedAt = @at, DecidedByUserId = @actor, CreatedAt = CASE WHEN @status = 'confirmed' THEN @at ELSE CreatedAt END
       WHERE PaymentId = @id`,
      { id: [T.guid, id], status: [T.vstr(10), status], reason: [T.str(300), reason], method: [T.vstr(10), method],
        reference: [T.str(100), reference], actor: [T.guid, actorUserId], at: [T.dt, new Date(at)] });
  },
  async serviceQuote(serviceId, runner = db) {
    const rows = await runner.query('SELECT PriceVnd, DepositPercent FROM dbo.Services WHERE ServiceId = @sid AND IsSample = 0', { sid: [T.vstr(50), serviceId] });
    return rows[0] ? { priceVnd: rows[0].PriceVnd, depositPercent: rows[0].DepositPercent || 0 } : null;
  },
  async listCharges(bookingId, runner = db) {
    const rows = await runner.query(
      `SELECT ChargeId, Category, Description, Quantity, UnitPriceVnd, CreatedAt, VoidedAt, VoidReason, Consent FROM dbo.Booking_Charges
       WHERE BookingId = @id ORDER BY CreatedAt, ChargeId`,
      { id: [T.guid, bookingId] });
    return rows.map((r) => ({ id: lc(r.ChargeId), category: r.Category, description: r.Description, quantity: r.Quantity,
      unitPriceVnd: r.UnitPriceVnd, createdAt: iso(r.CreatedAt), voidedAt: iso(r.VoidedAt), voidReason: r.VoidReason || null, consent: r.Consent || null }));
  },
  async insertCharge(c, runner = db) {
    await runner.exec(
      `INSERT INTO dbo.Booking_Charges (ChargeId, BookingId, Category, Description, Quantity, UnitPriceVnd, CreatedBy, CreatedAt, Consent)
       VALUES (@cid, @bid, @category, @description, @qty, @price, @actor, @at, @consent)`,
      { cid: [T.guid, crypto.randomUUID()], bid: [T.guid, c.bookingId], category: [T.vstr(10), c.category], description: [T.str(150), c.description],
        qty: [T.int, c.quantity], price: [T.int, c.unitPriceVnd], actor: [T.guid, c.actorUserId], at: [T.dt, new Date(c.createdAt)], consent: [T.vstr(10), c.consent || null] });
  },
  async voidCharge(id, reason, at, runner = db) {
    await runner.exec('UPDATE dbo.Booking_Charges SET VoidedAt = @at, VoidReason = @reason WHERE ChargeId = @id AND VoidedAt IS NULL',
      { id: [T.guid, id], reason: [T.str(300), reason], at: [T.dt, new Date(at)] });
  },
  async markInvoiceIssued(bookingId, at, runner = db) {
    await runner.exec('UPDATE dbo.Bookings SET InvoiceIssuedAt = @at WHERE BookingId = @id AND InvoiceIssuedAt IS NULL',
      { id: [T.guid, bookingId], at: [T.dt, new Date(at)] });
  },
  /**
   * Tiền thực thu theo ngày địa phương và phần còn phải thu của lịch đã hoàn tất theo ngày hẹn.
   * providerId null = mọi cơ sở thật.
   */
  async money({ providerId = null, offsetMinutes }, runner = db) {
    const scope = providerId ? 'AND b.ProviderId = @providerId' : 'AND pr.IsSample = 0';
    // Tiền thu tính cho chi nhánh ĐÃ NHẬN, không theo chi nhánh hiện tại của lịch.
    const collectedScope = providerId ? 'AND ISNULL(p.ProviderId, b.ProviderId) = @providerId' : 'AND pr.IsSample = 0';
    const params = providerId ? { providerId: [T.vstr(50), providerId] } : {};
    const collected = await runner.query(
      `SELECT CONVERT(CHAR(10), DATEADD(MINUTE, @offset, p.CreatedAt), 23) AS Day,
              SUM(CASE WHEN p.Kind = 'refund' THEN -CAST(p.AmountVnd AS BIGINT) ELSE CAST(p.AmountVnd AS BIGINT) END) AS Total
       FROM dbo.Booking_Payments p
       JOIN dbo.Bookings b ON b.BookingId = p.BookingId
       JOIN dbo.Providers pr ON pr.ProviderId = ISNULL(p.ProviderId, b.ProviderId)
       WHERE p.Status = 'confirmed' ${collectedScope}
       GROUP BY CONVERT(CHAR(10), DATEADD(MINUTE, @offset, p.CreatedAt), 23)`,
      { ...params, offset: [T.int, offsetMinutes] });
    const outstanding = await runner.query(
      `SELECT CONVERT(CHAR(10), b.BookingDate, 23) AS Day, SUM(CAST(d.Due - ISNULL(x.Paid, 0) AS BIGINT)) AS Total
       FROM dbo.Bookings b
       JOIN dbo.Providers pr ON pr.ProviderId = b.ProviderId
       CROSS APPLY (SELECT b.PriceVnd + ${CHARGES_SQL('b')} AS Due) d
       OUTER APPLY (SELECT SUM(CASE WHEN p.Kind = 'refund' THEN -p.AmountVnd ELSE p.AmountVnd END) AS Paid
                    FROM dbo.Booking_Payments p WHERE p.BookingId = b.BookingId AND p.Status = 'confirmed') x
       WHERE b.Status = 'completed' AND d.Due > ISNULL(x.Paid, 0) ${scope}
       GROUP BY b.BookingDate`,
      params);
    const map = (rows) => rows.map((r) => ({ day: r.Day, total: Number(r.Total) }));
    return { collected: map(collected), outstanding: map(outstanding) };
  },
  async insert(p, runner = db) {
    await runner.exec(
      `INSERT INTO dbo.Booking_Payments (PaymentId, BookingId, Kind, Method, AmountVnd, ActorUserId, CreatedAt, Status, ProviderId, Reference, Note)
       VALUES (@pid, @bid, @kind, @method, @amount, @actor, @at, @status, @provider, @reference, @note)`,
      {
        pid: [T.guid, crypto.randomUUID()], bid: [T.guid, p.bookingId], kind: [T.vstr(10), p.kind], method: [T.vstr(10), p.method],
        amount: [T.int, p.amountVnd], actor: [T.guid, p.actorUserId || null], at: [T.dt, new Date(p.createdAt)],
        status: [T.vstr(10), p.status || 'confirmed'], provider: [T.vstr(50), p.providerId || null],
        reference: [T.str(100), p.reference || null], note: [T.str(300), p.note || null]
      });
  }
});
