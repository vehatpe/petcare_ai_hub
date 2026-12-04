/**
 * PetCare AI Hub - Admin Provider (chuỗi chi nhánh) Service
 * Chỉ gọi Api.*; Api trả thẳng payload.data (danh sách đọc kèm meta qua withMeta).
 * Exposed as window.AdminProviderService
 */
(function () {
  'use strict';
  const Api = window.Api;

  const AdminProviderService = {
    /** GET /admin/providers → { data: { items }, meta } */
    list({ q, chain, page, limit } = {}) {
      const query = {};
      if (q) query.q = q;
      if (chain) query.chain = chain;
      if (page) query.page = page;
      if (limit) query.limit = limit;
      return Api.get('/admin/providers', query, { withMeta: true });
    },
    /** GET /admin/providers/:id/branches → [{providerId,name,isActive}] */
    branches(providerId) {
      return Api.get('/admin/providers/' + encodeURIComponent(providerId) + '/branches');
    },
    /** PATCH /admin/providers/:id/parent; parentProviderId = null để gỡ khỏi chuỗi */
    setParent(providerId, parentProviderId) {
      return Api.patch('/admin/providers/' + encodeURIComponent(providerId) + '/parent', { parentProviderId });
    }
  };

  window.AdminProviderService = AdminProviderService;
})();
