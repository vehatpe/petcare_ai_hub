'use strict';
const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const { createAuth } = require('./middlewares/auth');
const { notFoundHandler, createErrorHandler } = require('./middlewares/error');
const { createRouter } = require('./routes');
const { createAuthService } = require('./services/auth.service');
const { createCatalogService } = require('./services/catalog.service');
const { createReviewService } = require('./services/review.service');
const { createPetService } = require('./services/pet.service');
const { createHealthService } = require('./services/health.service');
const { createBookingService } = require('./services/booking.service');
const { createDashboardService } = require('./services/dashboard.service');
const { createAiRagService } = require('./services/ai-rag.service');
const { createChatService } = require('./services/chat.service');
const { createAdminService } = require('./services/admin.service');
const { createProviderService } = require('./services/provider.service');
const { createProviderScheduleService } = require('./services/provider-schedule.service');
const { createVetScheduleService } = require('./services/vet-schedule.service');
const { createVetLinkService } = require('./services/vet-link.service');
const { createStorageService } = require('./services/storage.service');
const { createVetDocumentService } = require('./services/vet-document.service');
const { createKnowledgeReviewService } = require('./services/knowledge-review.service');
const { createNotificationService } = require('./services/notification.service');
const { createPaymentService } = require('./services/payment.service');
const { createChainService } = require('./services/chain.service');
const { createCareService } = require('./services/care.service');
const { createClinicalService } = require('./services/clinical.service');
const { createDrugService } = require('./services/drug.service');
const { createMailer } = require('./services/mailer');

/**
 * @param {{models:object, config:object, ai:{embed:Function, generate:Function}, storageService?:object, mailer?:{send:Function}, clock?:()=>Date, logger?:object}} deps
 */
function createApp({ models, config, ai, storageService, mailer, clock = () => new Date(), logger = console }) {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', /^\d+$/.test(config.trustProxy) ? Number(config.trustProxy) : config.trustProxy);

  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        // R5: KHÔNG 'unsafe-inline'. Frontend không còn style=""/<style>/setAttribute('style') (check-frontend-csp.js khóa lại);
        // gán qua CSSOM (el.style.x = ..., style.setProperty) vẫn được phép. Không có thư viện bên thứ ba nhúng style động.
        styleSrc: ["'self'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        imgSrc: ["'self'", 'data:', 'blob:', 'https://images.unsplash.com', 'https://res.cloudinary.com'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"]
      }
    }
  }));
  if (config.corsOrigin) {
    app.use(cors({ origin: config.corsOrigin.split(',').map((s) => s.trim()), methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] }));
  }
  app.use(express.json({ limit: '100kb' }));

  const resolvedStorage = storageService || createStorageService({ config });
  // R2A: cổng gửi email (mặc định tắt → chỉ ghi "mail_skipped"); test truyền bản giả qua tham số `mailer`.
  const resolvedMailer = mailer || createMailer({ config, logger });
  const deps = { models, config, clock, storageService: resolvedStorage, logger, mailer: resolvedMailer };
  // Thông báo trong ứng dụng: dựng TRƯỚC mọi service nghiệp vụ để chúng nhận qua DI (thiếu thì no-op).
  const notificationService = createNotificationService(deps);
  deps.notificationService = notificationService;
  const vetDocumentService = createVetDocumentService(deps);
  deps.vetDocumentService = vetDocumentService;
  const chatService = createChatService(deps);
  const aiRagService = createAiRagService({ ...deps, ai, chatService });
  const paymentService = createPaymentService(deps);
  deps.paymentService = paymentService;
  const chainService = createChainService({ ...deps, settlement: paymentService.settlement });
  deps.chainService = chainService;
  const services = {
    paymentService,
    chainService,
    clinicalService: createClinicalService(deps),
    drugService: createDrugService(deps),
    authService: createAuthService(deps),
    catalogService: createCatalogService(deps),
    petService: createPetService(deps),
    healthService: createHealthService(deps),
    bookingService: createBookingService(deps),
    reviewService: createReviewService(deps),
    dashboardService: createDashboardService(deps),
    chatService,
    aiRagService,
    adminService: createAdminService(deps),
    providerService: createProviderService(deps),
    providerScheduleService: createProviderScheduleService(deps),
    vetScheduleService: createVetScheduleService(deps),
    vetLinkService: createVetLinkService(deps),
    vetDocumentService,
    notificationService,
    storageService: resolvedStorage,
    knowledgeReviewService: createKnowledgeReviewService({ ...deps, aiRagService })
  };
  services.careService = createCareService({ ...deps, paymentService, bookingService: services.bookingService, petService: services.petService });
  const mw = createAuth({ models, config });

  app.use('/api/v1', createRouter({ services, mw, config, models }));
  app.use('/api', notFoundHandler);

  if (config.storage?.driver === 'local' && config.storage?.uploadDir) {
    const setCorp = (req, res, next) => {
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      next();
    };
    app.use('/uploads', setCorp, express.static(config.storage.uploadDir, {
      index: false,
      dotfiles: 'ignore',
      maxAge: '365d',
      immutable: true
    }));
  }

  if (config.serveFrontend) {
    const dir = path.resolve(__dirname, '../../frontend');
    app.use(express.static(dir));
  }
  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));
  app.app_services = services;
  return app;
}

module.exports = { createApp };
