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
    }
  };

  window.ProviderDashboardService = ProviderDashboardService;
})();
