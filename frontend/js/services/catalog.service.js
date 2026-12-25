/**
 * PetCare AI Hub - Service & Provider Catalog (read-only, public)
 * Data comes from /api/v1/providers and /api/v1/services. Rows flagged isSample are
 * illustrative placeholders; pages must show Catalog.sampleNotice(items) when any appear.
 *
 * Exposed as window.Catalog
 */
(function () {
  'use strict';

  const CATEGORY_LABEL = { medical: 'Khám & điều trị', grooming: 'Spa & làm đẹp', hotel: 'Lưu trú' };
  const TYPE_LABEL = { clinic: 'Phòng khám', spa: 'Spa & Grooming', hotel: 'Khách sạn thú cưng' };
  const cache = {};

  function once(key, load) {
    if (!cache[key]) {
      cache[key] = load().catch((err) => { delete cache[key]; throw err; });
    }
    return cache[key];
  }

  const Catalog = {
    CATEGORY_LABEL,
    TYPE_LABEL,

    providers() {
      return once('providers', () => Api.get('/providers', null, { auth: false }));
    },

    /** Tải lại danh sách cơ sở bỏ qua bộ nhớ đệm (dùng khi máy chủ báo cơ sở không còn hợp lệ). */
    refreshProviders() {
      delete cache.providers;
      return Catalog.providers();
    },

    services(params) {
      const key = 'services:' + JSON.stringify(params || {});
      return once(key, () => Api.get('/services', params, { auth: false }));
    },

    async service(id) {
      if (!id) return null;
      try {
        return await Api.get('/services/' + encodeURIComponent(id), null, { auth: false });
      } catch (err) {
        if (err.status === 404) return null;
        throw err;
      }
    },

    /** [{ time, available }] for one service on one day (YYYY-MM-DD). Never cached: availability changes. */
    slots(serviceId, date, checkoutDate = null, stayHours = null) {
      return Api.get('/services/' + encodeURIComponent(serviceId) + '/slots', {
        date,
        ...(checkoutDate ? { checkoutDate } : {}),
        ...(stayHours ? { stayHours } : {})
      }, { auth: false });
    },

    /** { vets: [{ vetId, fullName, slots: [{ time, available, reason }] }] } for one service on one day. Never cached. */
    vets(serviceId, date) {
      return Api.get('/services/' + encodeURIComponent(serviceId) + '/vets', { date }, { auth: false });
    },

    /** Text to show next to a list when it contains illustrative rows; '' otherwise. */
    sampleNotice(items) {
      return (items || []).some((i) => i.isSample)
        ? 'Tên cơ sở, dịch vụ và giá trong bản thử nghiệm là dữ liệu minh họa, chưa phải thông tin thật của cơ sở.'
        : '';
    },

    providerLabel(service) {
      return service.providerArea ? `${service.providerName} (${service.providerArea})` : service.providerName;
    }
  };

  window.Catalog = Catalog;
})();
