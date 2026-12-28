'use strict';
const crypto = require('node:crypto');
const { T } = require('./db');
const { CHARGES_SQL } = require('./money-sql');

const lc = (v) => (v ? String(v).toLowerCase() : null);
const iso = (v) => (v ? new Date(v).toISOString() : null);
const ymd = (v) => (v ? new Date(v).toISOString().slice(0, 10) : null);

const STATE = `SELECT b.BookingId, b.BookingCode, b.UserId, b.ProviderId, b.ServiceId, b.ServiceName, b.PetId, b.PetName, b.VetId, b.PreferredVetId, b.Status,
  b.BookingDate, b.BookingTime, b.StayCheckoutDate, b.StayHours, b.ConfirmedAt, b.CheckedInAt, b.CheckinRequired, b.Source, b.PriceVnd, b.DepositVnd
  FROM dbo.Bookings b`;
const state = (r) => ({
  id: lc(r.BookingId), code: r.BookingCode, ownerId: lc(r.UserId), providerId: r.ProviderId, serviceId: r.ServiceId, serviceName: r.ServiceName,
  petId: lc(r.PetId), petName: r.PetName, vetId: lc(r.VetId), preferredVetId: lc(r.PreferredVetId), status: r.Status, date: ymd(r.BookingDate), time: r.BookingTime,
  checkoutDate: ymd(r.StayCheckoutDate), stayHours: r.StayHours || null, confirmedAt: iso(r.ConfirmedAt), checkedInAt: iso(r.CheckedInAt),
  checkinRequired: Boolean(r.CheckinRequired), source: r.Source, priceVnd: r.PriceVnd, depositVnd: r.DepositVnd
});
const proposal = (r) => ({ id: lc(r.ProposalId), bookingId: lc(r.BookingId), date: ymd(r.NewDate), time: r.NewTime, reason: r.Reason, status: r.Status, createdAt: iso(r.CreatedAt) });
const complaint = (r) => ({
  id: lc(r.ComplaintId), bookingId: lc(r.BookingId), kind: r.Kind, content: r.Content, status: r.Status, reply: r.Reply || null,
  offerVnd: r.OfferVnd ?? null, repliedAt: iso(r.RepliedAt), resolution: r.Resolution || null, refundVnd: r.RefundVnd ?? null,
  adminNote: r.AdminNote || null, createdAt: iso(r.CreatedAt), code: r.BookingCode, serviceName: r.ServiceName, providerId: r.ProviderId, ownerId: lc(r.UserId)
});
const review = (r) => ({
  id: lc(r.ReviewId), providerId: r.ProviderId, userId: lc(r.UserId), rating: Number(r.Rating), comment: r.Comment || null, createdAt: iso(r.CreatedAt),
  reply: r.Reply || null, hiddenAt: iso(r.HiddenAt), hiddenReason: r.HiddenReason || null, providerName: r.ProviderName
});
const COMPLAINT = 'SELECT c.*, b.BookingCode, b.ServiceName, b.ProviderId, b.UserId FROM dbo.Complaints c JOIN dbo.Bookings b ON b.BookingId = c.BookingId';
const REVIEW = 'SELECT r.*, p.Name AS ProviderName FROM dbo.Reviews r LEFT JOIN dbo.Providers p ON p.ProviderId = r.ProviderId';

function createCareModel(db) {
  const id = (v) => ({ id: [T.guid, v] });
  return {
    async state(bookingId, runner = db) {
      const rows = await runner.query(`${STATE} WHERE b.BookingId = @id`, id(bookingId));
      return rows[0] ? state(rows[0]) : null;
    },
    async setCheckIn({ bookingId, at, by, weightKg, items, note }, runner = db) {
      await runner.exec(
        `UPDATE dbo.Bookings SET CheckedInAt = @at, CheckedInBy = @by, CheckinWeightKg = @w, CheckinItems = @items, CheckinNote = @note WHERE BookingId = @id`,
        { ...id(bookingId), at: [T.dt, at ? new Date(at) : null], by: [T.guid, by], w: [T.dec, weightKg], items: [T.str(500), items], note: [T.str(500), note] });
    },
    /** Lịch đã xác nhận, cần check-in mà chưa check-in, tới ngày hẹn trở về trước. */
    async listUnattended(today) {
      return (await db.query(`${STATE} WHERE b.Status = 'confirmed' AND b.CheckinRequired = 1 AND b.CheckedInAt IS NULL AND b.BookingDate <= CAST(@d AS DATE)`,
        { d: [T.ymd, today] })).map(state);
    },
    async listInProgress() {
      return (await db.query(`${STATE} WHERE b.Status = 'confirmed' AND b.CheckedInAt IS NOT NULL`)).map(state);
    },
    async markCounter(bookingId, tx) {
      await tx.exec("UPDATE dbo.Bookings SET Source = 'counter', DepositVnd = 0 WHERE BookingId = @id", id(bookingId));
    },
    /** Sau khi áp dụng giờ do cơ sở đề xuất: giữ nguyên trạng thái xác nhận. */
    async restoreConfirmation({ bookingId, status, confirmedAt, depositVnd, vetId, preferredVetId }, tx) {
      await tx.exec('UPDATE dbo.Bookings SET Status = @status, ConfirmedAt = @at, DepositVnd = @deposit, VetId = @vet, PreferredVetId = @pref WHERE BookingId = @id',
        { ...id(bookingId), status: [T.vstr(12), status], at: [T.dt, confirmedAt ? new Date(confirmedAt) : null],
          deposit: [T.int, depositVnd], vet: [T.guid, vetId], pref: [T.guid, preferredVetId] });
    },
    async sourceReport(providerId, from, to) {
      const rows = await db.query(
        `SELECT x.Source, COUNT(*) AS N, ISNULL(SUM(CASE WHEN x.Status = 'completed' THEN x.Total ELSE 0 END), 0) AS Revenue
         FROM (SELECT b.Source, b.Status, CAST(b.PriceVnd + ${CHARGES_SQL('b')} AS BIGINT) AS Total FROM dbo.Bookings b
               WHERE b.ProviderId = @pid AND b.Status <> 'cancelled' AND b.BookingDate BETWEEN @from AND @to) x GROUP BY x.Source`,
        { pid: [T.vstr(50), providerId], from: [T.ymd, from], to: [T.ymd, to] });
      return rows.map((r) => ({ source: r.Source, count: r.N, revenueVnd: Number(r.Revenue) }));
    },

    // ---- đề xuất đổi giờ ----
    async insertProposal(p, runner = db) {
      await runner.exec(
        `INSERT INTO dbo.Reschedule_Proposals (ProposalId, BookingId, NewDate, NewTime, Reason, Status, CreatedAt)
         VALUES (@pid, @id, @d, @t, @reason, 'pending', @at)`,
        { ...id(p.bookingId), pid: [T.guid, crypto.randomUUID()], d: [T.ymd, p.date], t: [T.vstr(5), p.time], reason: [T.str(300), p.reason], at: [T.dt, new Date(p.createdAt)] });
    },
    async getProposal(proposalId, runner = db) {
      const rows = await runner.query('SELECT * FROM dbo.Reschedule_Proposals WHERE ProposalId = @id', id(proposalId));
      return rows[0] ? proposal(rows[0]) : null;
    },
    async listProposals(bookingId, runner = db) {
      return (await runner.query('SELECT * FROM dbo.Reschedule_Proposals WHERE BookingId = @id ORDER BY CreatedAt', id(bookingId))).map(proposal);
    },
    async listPendingProposals() {
      return (await db.query("SELECT * FROM dbo.Reschedule_Proposals WHERE Status = 'pending'")).map(proposal);
    },
    async closeProposal({ id: proposalId, status, at }, runner = db) {
      await runner.exec("UPDATE dbo.Reschedule_Proposals SET Status = @status, DecidedAt = @at WHERE ProposalId = @id AND Status = 'pending'",
        { ...id(proposalId), status: [T.vstr(10), status], at: [T.dt, new Date(at)] });
    },

    // ---- khiếu nại ----
    async insertComplaint(c, runner = db) {
      await runner.exec(
        `INSERT INTO dbo.Complaints (ComplaintId, BookingId, Kind, Content, Status, CreatedAt) VALUES (@cid, @id, @kind, @content, 'open', @at)`,
        { ...id(c.bookingId), cid: [T.guid, crypto.randomUUID()], kind: [T.vstr(8), c.kind], content: [T.str(500), c.content], at: [T.dt, new Date(c.createdAt)] });
    },
    async getComplaint(complaintId, runner = db) {
      const rows = await runner.query(`${COMPLAINT} WHERE c.ComplaintId = @id`, id(complaintId));
      return rows[0] ? complaint(rows[0]) : null;
    },
    async listComplaints({ ownerId = null, providerId = null } = {}) {
      const where = ownerId ? 'WHERE b.UserId = @owner' : providerId ? 'WHERE b.ProviderId = @pid' : '';
      const params = ownerId ? { owner: [T.guid, ownerId] } : providerId ? { pid: [T.vstr(50), providerId] } : {};
      return (await db.query(`${COMPLAINT} ${where} ORDER BY c.CreatedAt DESC`, params)).map(complaint);
    },
    async updateComplaint(c, runner = db) {
      await runner.exec(
        `UPDATE dbo.Complaints SET Status = @status, Reply = @reply, OfferVnd = @offer, RepliedAt = @replied,
                Resolution = @res, RefundVnd = @refund, AdminNote = @note, ResolvedAt = @resolved WHERE ComplaintId = @id`,
        { ...id(c.id), status: [T.vstr(10), c.status], reply: [T.str(500), c.reply], offer: [T.int, c.offerVnd],
          replied: [T.dt, c.repliedAt ? new Date(c.repliedAt) : null], res: [T.vstr(8), c.resolution], refund: [T.int, c.refundVnd],
          note: [T.str(500), c.adminNote], resolved: [T.dt, c.resolvedAt ? new Date(c.resolvedAt) : null] });
    },

    // ---- đánh giá ----
    async getReview(reviewId) {
      const rows = await db.query(`${REVIEW} WHERE r.ReviewId = @id`, id(reviewId));
      return rows[0] ? review(rows[0]) : null;
    },
    async listReviews(providerId = null) {
      return (await db.query(`${REVIEW} ${providerId ? 'WHERE r.ProviderId = @pid' : ''} ORDER BY r.CreatedAt DESC`,
        providerId ? { pid: [T.vstr(50), providerId] } : {})).slice(0, 200).map(review);
    },
    async replyReview(reviewId, reply, at) {
      await db.exec('UPDATE dbo.Reviews SET Reply = @reply, RepliedAt = @at WHERE ReviewId = @id AND Reply IS NULL',
        { ...id(reviewId), reply: [T.str(500), reply], at: [T.dt, new Date(at)] });
    },
    async hideReview(reviewId, reason, at) {
      await db.exec('UPDATE dbo.Reviews SET HiddenAt = @at, HiddenReason = @reason WHERE ReviewId = @id',
        { ...id(reviewId), reason: [T.str(300), reason], at: [T.dt, new Date(at)] });
    },

    /** Phút / số chỗ đang được giữ cho đề xuất chờ khách trả lời. */
    async held({ serviceId, date, time, excludeId = null }, runner = db) {
      const [r] = await runner.query(
        `SELECT COUNT(*) AS N, ISNULL(SUM(b.DurationMinutes), 0) AS Minutes FROM dbo.Reschedule_Proposals p
         JOIN dbo.Bookings b ON b.BookingId = p.BookingId
         WHERE p.Status = 'pending' AND b.ServiceId = @svc AND p.NewDate = CAST(@d AS DATE) AND p.NewTime = @t${excludeId ? ' AND p.BookingId <> @self' : ''}`,
        { svc: [T.vstr(50), serviceId], d: [T.ymd, date], t: [T.vstr(5), time], ...(excludeId ? { self: [T.guid, excludeId] } : {}) });
      return { count: r.N, minutes: Number(r.Minutes) || 0 };
    }
  };
}

module.exports = { createCareModel };
