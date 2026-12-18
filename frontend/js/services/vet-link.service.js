(function () {
  'use strict';
  const Api = window.Api;

  /** Liên kết bác sĩ–cơ sở, phía bác sĩ (vai trò vet). Chỉ gọi Api.*; Api trả thẳng payload.data. */
  const VetLinkService = {
    list() {
      return Api.get('/vet/facilities');
    },
    /** workMode: 'shift' (mặc định) | 'full_time'. */
    request(providerId, workMode) {
      return Api.post('/vet/facilities/requests', workMode ? { providerId, workMode } : { providerId });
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
    /** workMode tùy chọn: bỏ trống thì server lấy nguyện vọng của bác sĩ. */
    approve(vetId, workMode) {
      return Api.post(`/provider/vet-links/${encodeURIComponent(vetId)}/approve`, workMode ? { workMode } : undefined);
    },
    /** Đổi hình thức làm việc của liên kết đang hoạt động. */
    changeWorkMode(vetId, workMode) {
      return Api.patch(`/provider/vet-links/${encodeURIComponent(vetId)}/work-mode`, { workMode });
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
