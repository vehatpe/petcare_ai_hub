(function () {
  'use strict';
  const Api = window.Api;

  /** Liên kết bác sĩ–cơ sở, phía bác sĩ (vai trò vet). Chỉ gọi Api.*; Api trả thẳng payload.data. */
  const VetLinkService = {
    list() {
      return Api.get('/vet/facilities');
    },
    request(providerId) {
      return Api.post('/vet/facilities/requests', { providerId });
    },
    leave(providerId) {
      return Api.post(`/vet/facilities/${encodeURIComponent(providerId)}/leave`);
    }
  };

  /** Liên kết bác sĩ–cơ sở, phía cơ sở (vai trò provider). list() trả { data, meta }. */
  const ProviderVetLinkService = {
    list({ status, page, limit } = {}) {
      const query = {};
      if (status) query.status = status;
      if (page) query.page = page;
      if (limit) query.limit = limit;
      return Api.get('/provider/vet-links', query, { withMeta: true });
    },
    /** Giờ làm của bác sĩ CHỈ tại cơ sở của người gọi (chỉ đọc). Liên kết không còn active → 404. */
    schedule(vetId) {
      return Api.get(`/provider/vet-links/${encodeURIComponent(vetId)}/schedule`);
    },
    approve(vetId) {
      return Api.post(`/provider/vet-links/${encodeURIComponent(vetId)}/approve`);
    },
    reject(vetId) {
      return Api.post(`/provider/vet-links/${encodeURIComponent(vetId)}/reject`);
    },
    remove(vetId) {
      return Api.post(`/provider/vet-links/${encodeURIComponent(vetId)}/remove`);
    }
  };

  window.VetLinkService = VetLinkService;
  window.ProviderVetLinkService = ProviderVetLinkService;
})();
