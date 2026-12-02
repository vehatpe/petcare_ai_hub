'use strict';

const { wrap, ok } = require('../utils/http');

module.exports = ({ reviewService }) => ({
  create: wrap(async (req, res) => {
    const data = await reviewService.createReview(req.user.id, req.params.id, req.body);
    return ok(res, data, 'Gửi đánh giá thành công.', 201);
  }),

  listPublic: wrap(async (req, res) => {
    const { summary, items, meta } = await reviewService.listProviderPublicReviews(req.params.id, req.query);
    return ok(res, { summary, items }, 'Thành công.', 200, meta);
  }),

  listOwn: wrap(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { summary, items, meta } = await reviewService.listOwnProviderReviews(req.user.providerId, req.query);
    return ok(res, { summary, items }, 'Thành công.', 200, meta);
  })
});
