'use strict';
const rateLimit = require('express-rate-limit');

function createRateLimiters(config) {
  const handler = (req, res) => res.status(429).json({
    success: false,
    data: null,
    code: 'rate_limited',
    message: 'Bạn thử quá nhiều lần. Vui lòng đợi vài phút rồi thử lại.'
  });

  // 1. Auth limiter (register & login): keyed by IP + normalized identifier
  const authLimiter = rateLimit({
    windowMs: config.rateLimit.windowMs,
    max: config.rateLimit.authMax,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => {
      const id = String(req.body?.identifier || req.body?.email || req.body?.phone || '').trim().toLowerCase();
      return `${req.ip}_${id}`;
    },
    handler
  });

  // 2. Me limiter (/auth/me): much broader limit
  const meLimiter = rateLimit({
    windowMs: config.rateLimit.windowMs,
    max: config.rateLimit.meMax,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.ip,
    handler
  });

  // 3. AI limiter (/ai/chat): keyed by authenticated user ID (placed after authenticate)
  const aiLimiter = rateLimit({
    windowMs: config.rateLimit.windowMs,
    max: config.rateLimit.aiMax,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.user?.id || req.ip,
    handler
  });

  // 4. Password change limiter (/auth/change-password): keyed by user ID (or IP) to prevent password brute force
  const changePasswordLimiter = rateLimit({
    windowMs: config.rateLimit.windowMs,
    max: config.rateLimit.authMax,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.user?.id || req.ip,
    handler
  });

  // 5. Upload limiter: keyed by authenticated user ID (placed after authenticate)
  const uploadLimiter = rateLimit({
    windowMs: config.rateLimit.windowMs,
    max: config.rateLimit.uploadMax,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.user?.id || req.ip,
    handler
  });

  // 6. Profile write limiter (PUT /auth/me): keyed by authenticated user ID, own window/max
  const profileLimiter = rateLimit({
    windowMs: config.rateLimit.profileWindowMs,
    max: config.rateLimit.profileMax,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.user?.id || req.ip,
    handler
  });

  // 7. Document view limiter (3 route XEM giấy tờ bác sĩ): keyed by user ID (placed after authenticate), max = meMax
  const documentViewLimiter = rateLimit({
    windowMs: config.rateLimit.windowMs,
    max: config.rateLimit.meMax,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.user?.id || req.ip,
    handler
  });

  // 8. Notification limiter (4 route /notifications*): keyed by user ID (placed after authenticate), own max.
  // Không dùng meLimiter vì nó khóa theo IP (nhiều người sau cùng một NAT sẽ chia chung hạn mức) và chỉ 300/15 phút.
  // Mặc định 600/15 phút/người: một tab hỏi số chưa đọc mỗi 30 giây ≈ 30 lượt/15 phút, nên 3 tab ≈ 90 lượt, còn dư cho thao tác đọc.
  const notificationLimiter = rateLimit({
    windowMs: config.rateLimit.windowMs,
    max: config.rateLimit.notificationMax,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.user?.id || req.ip,
    handler
  });

  // 9. Quên mật khẩu (R2A): HAI limiter RIÊNG (mỗi limiter có kho đếm riêng, không dùng chung với login/register), cùng nhóm auth
  // (windowMs, authMax). Khóa theo IP: gửi email là thao tác tốn kém và không cần biết email để chặn lạm dụng; trần theo email
  // (3 yêu cầu/giờ) do service đếm theo bảng. Không khóa theo email trong body để kẻ xấu không "đốt" hạn mức của người khác.
  const forgotPasswordLimiter = rateLimit({
    windowMs: config.rateLimit.windowMs,
    max: config.rateLimit.authMax,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.ip,
    handler
  });
  const resetPasswordLimiter = rateLimit({
    windowMs: config.rateLimit.windowMs,
    max: config.rateLimit.authMax,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.ip,
    handler
  });

  // Tạo lịch hẹn: khóa theo user ID.
  const bookingLimiter = rateLimit({
    windowMs: config.rateLimit.windowMs,
    max: config.rateLimit.bookingMax || 30,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.user?.id || req.ip,
    handler
  });

  return { bookingLimiter, authLimiter, meLimiter, aiLimiter, changePasswordLimiter, uploadLimiter, profileLimiter, documentViewLimiter, notificationLimiter, forgotPasswordLimiter, resetPasswordLimiter };
}

module.exports = { createRateLimiters };
