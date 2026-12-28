'use strict';

const crypto = require('node:crypto');
const { validation, notFound, conflict } = require('../utils/errors');
const { todayInTz } = require('../utils/time');
const { parsePagination, buildMeta } = require('../utils/pagination');
const { maskReviewerName, isWithinReviewWindow } = require('../utils/reviews');
const { isUniqueViolation } = require('../models/db');

function validateReviewInput(input) {
  const errors = {};
  const rawRating = input?.rating;
  const rating = typeof rawRating === 'number' ? rawRating : Number.NaN;
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    errors.rating = 'Số sao đánh giá phải là số nguyên từ 1 đến 5.';
  }

  let comment = null;
  if (input?.comment !== undefined && input?.comment !== null) {
    if (typeof input.comment !== 'string') {
      errors.comment = 'Nội dung đánh giá không hợp lệ.';
    } else {
      const trimmed = input.comment.trim();
      if (trimmed.length > 500) {
        errors.comment = 'Nội dung đánh giá tối đa 500 ký tự.';
      } else {
        comment = trimmed.length > 0 ? trimmed : null;
      }
    }
  }

  return { errors, value: { rating, comment } };
}

function createReviewService({ models, config, clock = () => new Date() }) {
  return {
    async createReview(ownerId, bookingId, input = {}) {
      const { errors, value } = validateReviewInput(input);
      if (Object.keys(errors).length) {
        throw validation('Vui lòng kiểm tra lại thông tin đánh giá.', errors);
      }

      const booking = await models.bookings.getByOwner(bookingId, ownerId);
      if (!booking) {
        throw notFound('Không tìm thấy lịch hẹn.');
      }
      if (!booking.providerId || booking.providerIsSample) {
        throw conflict('Cơ sở mẫu không nhận đánh giá.', null, 'not_reviewable');
      }
      if (booking.status !== 'completed') {
        throw conflict('Chỉ có thể đánh giá lịch hẹn đã hoàn tất.', null, 'not_completed');
      }

      const today = todayInTz(clock(), config.timezone);
      if (!isWithinReviewWindow(booking.checkoutDate || booking.date, today)) {
        throw conflict('Đã quá thời hạn 30 ngày để đánh giá lịch hẹn này.', null, 'review_window_closed');
      }

      const existing = await models.reviews.getByBooking(bookingId);
      if (existing) {
        throw conflict('Lịch hẹn này đã được đánh giá.', null, 'already_reviewed');
      }

      const reviewId = crypto.randomUUID();
      let created;
      try {
        created = await models.transaction(async (tx) => {
          const rev = await models.reviews.create({
            id: reviewId,
            bookingId,
            userId: ownerId,
            providerId: booking.providerId,
            rating: value.rating,
            comment: value.comment
          }, tx);
          await models.audit.log({
            actorUserId: ownerId,
            action: 'review_created',
            targetType: 'Review',
            targetId: reviewId,
            detail: JSON.stringify({ rating: value.rating })
          }, tx);
          return rev;
        });
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw conflict('Lịch hẹn này đã được đánh giá.', null, 'already_reviewed');
        }
        throw err;
      }

      return {
        review: {
          id: created.id,
          bookingId: created.bookingId,
          rating: created.rating,
          comment: created.comment,
          createdAt: created.createdAt
        }
      };
    },

    async listProviderPublicReviews(providerId, query = {}) {
      const prov = await models.reviews.findActiveProvider(String(providerId));
      if (!prov) {
        throw notFound('Không tìm thấy cơ sở dịch vụ.');
      }
      const { page, limit, offset } = parsePagination(query);
      if (prov.isSample) {
        return {
          summary: { avg: null, count: 0 },
          items: [],
          meta: buildMeta({ page, limit, total: 0 })
        };
      }
      const { summary, items, total } = await models.reviews.listByProvider(prov.id, {
        offset,
        limit,
        includeBookingInfo: false
      });
      return {
        summary,
        items: items.map((it) => ({
          id: it.id,
          rating: it.rating,
          comment: it.comment,
          reviewerName: maskReviewerName(it.reviewerFullName),
          createdAt: it.createdAt
        })),
        meta: buildMeta({ page, limit, total })
      };
    },

    async listOwnProviderReviews(providerId, query = {}) {
      const { page, limit, offset } = parsePagination(query);
      const { summary, items, total } = await models.reviews.listByProvider(providerId, {
        offset,
        limit,
        includeBookingInfo: true
      });
      return {
        summary,
        items: items.map((it) => ({
          id: it.id,
          rating: it.rating,
          comment: it.comment,
          reviewerName: maskReviewerName(it.reviewerFullName),
          bookingCode: it.bookingCode,
          serviceName: it.serviceName,
          createdAt: it.createdAt
        })),
        meta: buildMeta({ page, limit, total })
      };
    }
  };
}

module.exports = { createReviewService };
