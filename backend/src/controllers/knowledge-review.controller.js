'use strict';
const { wrap, ok } = require('../utils/http');

module.exports = ({ knowledgeReviewService, adminService }) => ({
  listDocs: wrap(async (req, res) => {
    const { docs, meta } = await knowledgeReviewService.listDocs(req.query);
    res.setHeader('Cache-Control', 'no-store');
    ok(res, { docs }, 'Lấy danh sách tài liệu tri thức thành công.', 200, meta);
  }),

  getDoc: wrap(async (req, res) => {
    const doc = await knowledgeReviewService.getDoc(req.params.slug);
    res.setHeader('Cache-Control', 'no-store');
    ok(res, doc, 'Lấy chi tiết tài liệu tri thức thành công.');
  }),

  approve: wrap(async (req, res) => {
    const data = await knowledgeReviewService.review(req.user.id, req.params.slug, 'approved', req.body || {});
    ok(res, data, 'Duyệt tài liệu tri thức thành công.');
  }),

  reject: wrap(async (req, res) => {
    const data = await knowledgeReviewService.review(req.user.id, req.params.slug, 'rejected', req.body || {});
    ok(res, data, 'Từ chối tài liệu tri thức thành công.');
  }),

  overview: wrap(async (req, res) => {
    const data = await adminService.overview();
    res.setHeader('Cache-Control', 'no-store');
    ok(res, data, 'Lấy tổng quan hệ thống thành công.');
  })
});
