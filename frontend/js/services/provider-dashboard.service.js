/**
 * PetCare AI Hub - Provider Dashboard Service
 * GET /provider/overview -> { today, facility, bookings, vets, services, profile }
 * Exposed as window.ProviderDashboardService
 */
(function () {
  'use strict';

  const ProviderDashboardService = {
    overview() {
      return Api.get('/provider/overview');
    },
    revenue(params = {}) {
      const qs = {};
      if (params.period) qs.period = params.period;
      if (params.year) qs.year = params.year;
      if (params.period === 'day' && params.month) qs.month = params.month;
      return Api.get('/provider/revenue', qs);
    }
  };

  window.ProviderDashboardService = ProviderDashboardService;
})();
