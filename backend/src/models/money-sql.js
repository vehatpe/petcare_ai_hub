'use strict';
/** Biểu thức SQL dùng chung cho tiền của một lịch (alias = bí danh bảng Bookings). */
const CHARGES_SQL = (a = 'b') => `ISNULL((SELECT SUM(CASE WHEN ch.Category = 'discount' THEN -1 ELSE 1 END * CAST(ch.Quantity AS BIGINT) * ch.UnitPriceVnd)
  FROM dbo.Booking_Charges ch WHERE ch.BookingId = ${a}.BookingId AND ch.VoidedAt IS NULL), 0)`;
const PAID_SQL = (a = 'b') => `ISNULL((SELECT SUM(CASE WHEN py.Kind = 'refund' THEN -py.AmountVnd ELSE py.AmountVnd END)
  FROM dbo.Booking_Payments py WHERE py.BookingId = ${a}.BookingId AND py.Status = 'confirmed'), 0)`;
const PENDING_SQL = (a = 'b', refund = false) => `EXISTS (SELECT 1 FROM dbo.Booking_Payments pw WHERE pw.BookingId = ${a}.BookingId
  AND pw.Status = 'pending' AND pw.Kind ${refund ? '=' : '<>'} 'refund')`;
module.exports = { CHARGES_SQL, PAID_SQL, PENDING_SQL };
