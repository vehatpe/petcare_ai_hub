/**
 * PetCare AI Hub - Vet Dashboard Service
 * GET /vet/overview -> { today, vet, facility, bookings, records, upcoming }
 * Exposed as window.VetDashboardService
 */
(function () {
  'use strict';

  const VetDashboardService = {
    overview() {
      return Api.get('/vet/overview');
    }
  };

  window.VetDashboardService = VetDashboardService;
})();
