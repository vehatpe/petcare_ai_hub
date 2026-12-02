'use strict';

const { ok } = require('../utils/http');

module.exports = ({ reviewService }) => ({
  async create(req, res) {
    const data = await reviewService.createReview(req.user.sub, req.params.id, req.body);
    return ok(res, data, 'Gửi đánh giá thành công.', 201);
  },

  async listPublic(req, res) {
    const { summary, items, meta } = await reviewService.listProviderPublicReviews(req.params.id, req.query);
    return ok(res, { summary, items }, undefined, 200, meta);
  },

  async listOwn(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    const { summary, items, meta } = await reviewService.listOwnProviderReviews(req.user.providerId, req.query);
    return ok(res, { summary, items }, undefined, 200, meta);
  }
});
