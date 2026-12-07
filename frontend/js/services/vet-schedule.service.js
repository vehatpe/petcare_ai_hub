(function () {
  'use strict';
  const Api = window.Api;

  /** Lịch làm việc & lịch vắng của bác sĩ (vai trò vet). Chỉ gọi Api.*; Api trả thẳng payload.data. */
  const VetScheduleService = {
    getFacilities() {
      return Api.get('/vet/facilities');
    },
    get(providerId) {
      return Api.get('/vet/schedule', providerId ? { providerId } : undefined);
    },
    /** Lịch hiệu lực + giờ mở cửa ở MỌI cơ sở đang hoạt động (chỉ đọc) để phân màu và hiện giờ trực chéo. */
    getOverview() {
      return Api.get('/vet/schedule/overview');
    },
    update(body) {
      return Api.put('/vet/schedule', body);
    },
    addAbsence(body) {
      return Api.post('/vet/absences', body);
    },
    updateAbsence(id, body) {
      return Api.put(`/vet/absences/${encodeURIComponent(id)}`, body);
    },
    removeAbsence(id) {
      return Api.del(`/vet/absences/${encodeURIComponent(id)}`);
    }
  };

  window.VetScheduleService = VetScheduleService;
})();
