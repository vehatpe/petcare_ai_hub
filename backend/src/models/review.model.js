'use strict';

const { T } = require('./db');

function mapReview(r) {
  if (!r) return null;
  return {
    id: r.ReviewId,
    bookingId: r.BookingId,
    userId: r.UserId,
    providerId: r.ProviderId,
    rating: Number(r.Rating),
    comment: r.Comment ?? null,
    createdAt: r.CreatedAt instanceof Date ? r.CreatedAt.toISOString() : r.CreatedAt
  };
}

module.exports = (db) => ({
  async create({ id, bookingId, userId, providerId, rating, comment }, executor = db) {
    const [row] = await executor.query(
      `INSERT INTO dbo.Reviews (ReviewId, BookingId, UserId, ProviderId, Rating, Comment)
       OUTPUT INSERTED.ReviewId, INSERTED.BookingId, INSERTED.UserId, INSERTED.ProviderId,
              INSERTED.Rating, INSERTED.Comment, INSERTED.CreatedAt
       VALUES (@id, @bookingId, @userId, @providerId, @rating, @comment)`,
      {
        id: [T.guid, id],
        bookingId: [T.guid, bookingId],
        userId: [T.guid, userId],
        providerId: [T.vstr(50), providerId],
        rating: [T.int, rating],
        comment: [T.str(500), comment ?? null]
      }
    );
    return mapReview(row);
  },

  async getByBooking(bookingId) {
    const [row] = await db.query(
      `SELECT ReviewId, BookingId, UserId, ProviderId, Rating, Comment, CreatedAt
       FROM dbo.Reviews
       WHERE BookingId = @bookingId`,
      { bookingId: [T.guid, bookingId] }
    );
    return mapReview(row);
  },

  async findActiveProvider(providerId) {
    const [row] = await db.query(
      `SELECT ProviderId, IsSample
       FROM dbo.Providers
       WHERE ProviderId = @providerId AND IsActive = 1`,
      { providerId: [T.vstr(50), providerId] }
    );
    return row ? { id: row.ProviderId, isSample: !!row.IsSample } : null;
  },

  async listByProvider(providerId, { offset = 0, limit = 20, includeBookingInfo = false } = {}) {
    const [sumRow] = await db.query(
      `SELECT COUNT(*) AS count,
              CASE WHEN COUNT(*) = 0 THEN NULL
                   ELSE ROUND(AVG(CAST(Rating AS FLOAT)), 1)
              END AS avg
       FROM dbo.Reviews
       WHERE ProviderId = @providerId AND HiddenAt IS NULL`,
      { providerId: [T.vstr(50), providerId] }
    );
    const total = Number(sumRow?.count) || 0;
    const avg = total === 0 || sumRow?.avg == null ? null : Number(sumRow.avg);

    const extraCols = includeBookingInfo ? ', b.BookingCode, b.ServiceName' : '';
    const extraJoin = includeBookingInfo ? 'JOIN dbo.Bookings b ON b.BookingId = r.BookingId' : '';
    const rows = await db.query(
      `SELECT r.ReviewId, r.Rating, r.Comment, r.CreatedAt, r.Reply, u.FullName AS ReviewerFullName${extraCols}
       FROM dbo.Reviews r
       JOIN dbo.Users u ON u.UserId = r.UserId
       ${extraJoin}
       WHERE r.ProviderId = @providerId AND r.HiddenAt IS NULL
       ORDER BY r.CreatedAt DESC, r.ReviewId DESC
       OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`,
      {
        providerId: [T.vstr(50), providerId],
        offset: [T.int, offset],
        limit: [T.int, limit]
      }
    );

    const items = rows.map((r) => {
      const base = {
        id: r.ReviewId,
        rating: Number(r.Rating),
        reply: r.Reply || null,
        comment: r.Comment ?? null,
        reviewerFullName: r.ReviewerFullName,
        createdAt: r.CreatedAt instanceof Date ? r.CreatedAt.toISOString() : r.CreatedAt
      };
      if (includeBookingInfo) {
        base.bookingCode = r.BookingCode;
        base.serviceName = r.ServiceName;
      }
      return base;
    });

    return { summary: { avg, count: total }, items, total };
  }
});
