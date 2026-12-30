"use strict";
const crypto = require("node:crypto");
const path = require("node:path");

const { TIME_SLOTS, SLOT_LENGTH_MINUTES } = require("../utils/time-slots");

const WEAK = /change[-_ ]?me|secret|example|password|default/i;

function bool(v, def) {
  if (v === undefined || v === "") return def;
  return /^(1|true|yes)$/i.test(String(v));
}
const int = (v, def) =>
  v === undefined || v === "" || Number.isNaN(Number(v)) ? def : Number(v);

/** Số nguyên dương nghiêm ngặt: bỏ trống → mặc định; sai định dạng/ngoài khoảng → ném lỗi. */
function strictInt(env, name, def, min, max) {
  const raw = env[name];
  if (raw === undefined || String(raw).trim() === "") return def;
  const text = String(raw).trim();
  const n = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(`${name} phải là số nguyên từ ${min} đến ${max}.`);
  }
  return n;
}

function loadConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV || "development";
  let jwtSecret = env.JWT_SECRET || "";
  let jwtSecretEphemeral = false;
  if (nodeEnv === "production") {
    if (jwtSecret.length < 32 || WEAK.test(jwtSecret)) {
      throw new Error(
        "JWT_SECRET phải là chuỗi ngẫu nhiên dài tối thiểu 32 ký tự khi chạy production.",
      );
    }
  } else if (!jwtSecret) {
    jwtSecret = crypto.randomBytes(32).toString("hex");
    jwtSecretEphemeral = true;
  }

  const cancelWindowRaw = env.BOOKING_CANCEL_WINDOW_HOURS;
  const bookingCancelWindowHours = int(cancelWindowRaw, 2);
  if (
    !Number.isInteger(bookingCancelWindowHours) ||
    bookingCancelWindowHours < 0 ||
    bookingCancelWindowHours > 72 ||
    (cancelWindowRaw !== undefined &&
      cancelWindowRaw !== "" &&
      String(bookingCancelWindowHours) !== String(cancelWindowRaw).trim())
  ) {
    throw new Error(
      "BOOKING_CANCEL_WINDOW_HOURS phải là số nguyên từ 0 đến 72.",
    );
  }

  const profileMax = strictInt(env, "PROFILE_RATE_LIMIT_MAX", 20, 1, 1000);
  const notificationMax = strictInt(
    env,
    "NOTIFICATION_RATE_LIMIT_MAX",
    600,
    1,
    10000,
  );
  const profileWindowMs = strictInt(
    env,
    "PROFILE_RATE_LIMIT_WINDOW_MS",
    15 * 60 * 1000,
    1000,
    86400000,
  );

  const storageDriver = String(env.STORAGE_DRIVER || "local")
    .trim()
    .toLowerCase();
  if (storageDriver !== "local" && storageDriver !== "cloudinary") {
    throw new Error(
      'STORAGE_DRIVER chỉ nhận giá trị "local" hoặc "cloudinary".',
    );
  }

  const uploadMaxRaw = env.UPLOAD_MAX_BYTES;
  const uploadMaxBytes = int(uploadMaxRaw, 5242880);
  if (
    !Number.isInteger(uploadMaxBytes) ||
    uploadMaxBytes < 1024 ||
    uploadMaxBytes > 20971520 ||
    (uploadMaxRaw !== undefined &&
      uploadMaxRaw !== "" &&
      String(uploadMaxBytes) !== String(uploadMaxRaw).trim())
  ) {
    throw new Error("UPLOAD_MAX_BYTES phải là số nguyên từ 1024 đến 20971520.");
  }

  const cloudinaryCloudName = String(env.CLOUDINARY_CLOUD_NAME || "").trim();
  const cloudinaryApiKey = String(env.CLOUDINARY_API_KEY || "").trim();
  const cloudinaryApiSecret = String(env.CLOUDINARY_API_SECRET || "").trim();
  if (storageDriver === "cloudinary") {
    const missing = [];
    if (!cloudinaryCloudName) missing.push("CLOUDINARY_CLOUD_NAME");
    if (!cloudinaryApiKey) missing.push("CLOUDINARY_API_KEY");
    if (!cloudinaryApiSecret) missing.push("CLOUDINARY_API_SECRET");
    if (missing.length > 0) {
      throw new Error(
        `Thiếu cấu hình Cloudinary bắt buộc: ${missing.join(", ")}.`,
      );
    }
  }

  const uploadDir = env.UPLOAD_DIR
    ? path.resolve(env.UPLOAD_DIR)
    : path.resolve(__dirname, "../../uploads");
  const privateDir = env.PRIVATE_UPLOAD_DIR
    ? path.resolve(env.PRIVATE_UPLOAD_DIR)
    : path.resolve(__dirname, "../../private-uploads");
  const isInsideOrEqual = (a, b) => {
    const rel = path.relative(b, a);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  };
  if (
    isInsideOrEqual(privateDir, uploadDir) ||
    isInsideOrEqual(uploadDir, privateDir)
  ) {
    throw new Error(
      "PRIVATE_UPLOAD_DIR không được trùng hoặc nằm trong UPLOAD_DIR (và ngược lại).",
    );
  }
  const publicBaseUrl = String(env.PUBLIC_BASE_URL || "")
    .trim()
    .replace(/\/+$/, "");

  const parseBoundedInt = (raw, def, min, max, name) => {
    const val = int(raw, def);
    if (
      !Number.isInteger(val) ||
      val < min ||
      val > max ||
      (raw !== undefined && raw !== "" && String(val) !== String(raw).trim())
    ) {
      throw new Error(`${name} phải là số nguyên từ ${min} đến ${max}.`);
    }
    return val;
  };

  const chat = {
    maxSessions: parseBoundedInt(
      env.CHAT_MAX_SESSIONS,
      50,
      1,
      200,
      "CHAT_MAX_SESSIONS",
    ),
    retentionDays: parseBoundedInt(
      env.CHAT_RETENTION_DAYS,
      180,
      7,
      3650,
      "CHAT_RETENTION_DAYS",
    ),
    historyTurns: parseBoundedInt(
      env.CHAT_HISTORY_TURNS,
      6,
      0,
      10,
      "CHAT_HISTORY_TURNS",
    ),
    historyMaxChars: parseBoundedInt(
      env.CHAT_HISTORY_MAX_CHARS,
      4000,
      500,
      20000,
      "CHAT_HISTORY_MAX_CHARS",
    ),
  };

  // R2A: email giao dịch. Mặc định TẮT (dev/test không cần SMTP). Không bao giờ đưa giá trị bí mật vào thông báo lỗi.
  const mailEnabled = bool(env.MAIL_ENABLED, false);
  const smtpHost = String(env.SMTP_HOST || "").trim();
  const smtpSecure = bool(env.SMTP_SECURE, false);
  const smtpPort = strictInt(
    env,
    "SMTP_PORT",
    smtpSecure ? 465 : 587,
    1,
    65535,
  );
  const mailFrom = String(env.MAIL_FROM || "").trim();
  const appBaseUrl =
    String(env.APP_BASE_URL || "")
      .trim()
      .replace(/\/+$/, "") ||
    (nodeEnv === "production" ? "" : `http://localhost:${int(env.PORT, 3000)}`);
  if (appBaseUrl) {
    let parsed = null;
    try {
      parsed = new URL(appBaseUrl);
    } catch (_) {
      parsed = null;
    }
    if (
      !parsed ||
      !/^https?:$/.test(parsed.protocol) ||
      parsed.search ||
      parsed.hash ||
      parsed.username ||
      parsed.password
    ) {
      throw new Error(
        "APP_BASE_URL phải là địa chỉ http(s) hợp lệ, không kèm tham số hay thông tin đăng nhập.",
      );
    }
    if (
      nodeEnv === "production" &&
      mailEnabled &&
      parsed.protocol !== "https:"
    ) {
      throw new Error(
        "APP_BASE_URL phải dùng https khi chạy production và bật email.",
      );
    }
  }
  if (nodeEnv === "production" && mailEnabled) {
    const missing = [];
    if (!smtpHost) missing.push("SMTP_HOST");
    if (!mailFrom) missing.push("MAIL_FROM");
    if (!appBaseUrl) missing.push("APP_BASE_URL");
    if (missing.length > 0)
      throw new Error(
        `Bật MAIL_ENABLED ở production nhưng thiếu cấu hình: ${missing.join(", ")}.`,
      );
  }
  const mail = {
    enabled: mailEnabled,
    host: smtpHost,
    port: smtpPort,
    secure: smtpSecure,
    user: String(env.SMTP_USER || "").trim(),
    pass: String(env.SMTP_PASS || ""),
    from: mailFrom,
    appBaseUrl,
  };

  // R3: lịch `pending` treo tự hủy. Hằng `graceMinutes` (ân hạn cho lịch đặt gấp) cố định, không đọc từ môi trường.
  const booking = {
    durableNotifications: bool(env.BOOKING_DURABLE_NOTIFICATIONS, true),
    autoAllocate: bool(env.BOOKING_AUTO_ALLOCATE, true),
    // Phải bấm "Khách đã đến" trước khi ghi bệnh án / hoàn tất.
    requireCheckin: bool(env.BOOKING_REQUIRE_CHECKIN, true),
    travelMinutes: strictInt(env, "BOOKING_VET_TRAVEL_MINUTES", 30, 0, 90),
    requireStayDates: bool(env.BOOKING_REQUIRE_STAY_DATES, true),
    protectActivePets: bool(env.BOOKING_PROTECT_ACTIVE_PETS, true),
    pendingTtlHours: strictInt(env, "BOOKING_PENDING_TTL_HOURS", 24, 1, 168),
    minLeadMinutes: strictInt(env, "BOOKING_MIN_LEAD_MINUTES", 120, 0, 1440),
    graceMinutes: 30,
    // Chống giữ chỗ hàng loạt: số lịch `pending` tối đa một khách được giữ cùng lúc.
    maxPendingPerCustomer: strictInt(env, "BOOKING_MAX_PENDING", 10, 1, 500),
    // Số ngày tối đa được đặt trước (tính từ hôm nay).
    maxAdvanceDays: strictInt(env, "BOOKING_MAX_ADVANCE_DAYS", 90, 1, 730),
    // R4: nhắc lịch `confirmed` MỘT lần khi còn <= reminderLeadHours giờ và còn > reminderMinMinutes phút tới giờ hẹn.
    reminderLeadHours: strictInt(
      env,
      "BOOKING_REMINDER_LEAD_HOURS",
      24,
      2,
      168,
    ),
    reminderMinMinutes: strictInt(
      env,
      "BOOKING_REMINDER_MIN_MINUTES",
      60,
      0,
      720,
    ),
    // SLOT-A: ngân sách phút của MỘT khung (mặc định 90, biên 15–90; không vượt khoảng cách nhỏ nhất giữa hai khung liền nhau cùng buổi).
    slotMinutes: strictInt(env, "BOOKING_SLOT_MINUTES", 90, 15, 90),
  };
  const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  let minGap = SLOT_LENGTH_MINUTES;
  for (let i = 1; i < TIME_SLOTS.length; i += 1) {
    const sameHalf =
      toMin(TIME_SLOTS[i]) < 12 * 60 === toMin(TIME_SLOTS[i - 1]) < 12 * 60;
    if (sameHalf)
      minGap = Math.min(
        minGap,
        toMin(TIME_SLOTS[i]) - toMin(TIME_SLOTS[i - 1]),
      );
  }
  if (
    booking.slotMinutes > SLOT_LENGTH_MINUTES ||
    booking.slotMinutes > minGap
  ) {
    throw new Error(
      `BOOKING_SLOT_MINUTES (${booking.slotMinutes}) không được lớn hơn ${Math.min(SLOT_LENGTH_MINUTES, minGap)} phút (khoảng cách giữa hai khung liền nhau).`,
    );
  }
  if (booking.reminderLeadHours * 60 <= booking.reminderMinMinutes) {
    throw new Error(
      "BOOKING_REMINDER_LEAD_HOURS (đổi ra phút) phải lớn hơn BOOKING_REMINDER_MIN_MINUTES.",
    );
  }
  // R3: job nền trong tiến trình. Mặc định BẬT, riêng NODE_ENV=test mặc định TẮT; JOBS_ENABLED=false để tắt hẳn.
  const jobs = {
    enabled: bool(env.JOBS_ENABLED, nodeEnv !== "test"),
    pendingExpiryEveryMs: strictInt(
      env,
      "PENDING_EXPIRY_EVERY_MS",
      5 * 60 * 1000,
      10000,
      3600000,
    ),
    // R4: chu kỳ quét lịch cần nhắc (mặc định 10 phút).
    reminderEveryMs: strictInt(
      env,
      "REMINDER_EVERY_MS",
      10 * 60 * 1000,
      10000,
      3600000,
    ),
  };

  return {
    nodeEnv,
    port: int(env.PORT, 3000),
    timezone: env.APP_TIMEZONE || "Asia/Ho_Chi_Minh",
    vetLicenseExpiringDays: parseBoundedInt(
      env.VET_LICENSE_EXPIRING_DAYS,
      30,
      1,
      365,
      "VET_LICENSE_EXPIRING_DAYS",
    ),
    // Số ngày sau lịch hoàn tất mà bác sĩ còn xem được toàn bộ lịch sử thú cưng.
    vetHistoryDays: parseBoundedInt(
      env.VET_HISTORY_DAYS,
      90,
      1,
      3650,
      "VET_HISTORY_DAYS",
    ),
    vetScheduleNoticeDays: parseBoundedInt(
      env.VET_SCHEDULE_NOTICE_DAYS,
      7,
      1,
      60,
      "VET_SCHEDULE_NOTICE_DAYS",
    ),
    bookingCancelWindowHours,
    booking,
    jobs,
    // Dev convenience: allow VS Code Live Server (5500/5501) when CORS_ORIGIN is not set. Never in production.
    corsOrigin:
      env.CORS_ORIGIN ||
      (nodeEnv === "production"
        ? ""
        : "http://localhost:5500,http://127.0.0.1:5500,http://localhost:5501,http://127.0.0.1:5501"),
    serveFrontend: bool(env.SERVE_FRONTEND, true),
    trustProxy: env.TRUST_PROXY || "",
    jwtSecret,
    jwtSecretEphemeral,
    bcryptCost: int(env.BCRYPT_COST, 10),
    rateLimit: {
      windowMs: int(env.RATE_LIMIT_WINDOW_MS, 15 * 60 * 1000),
      authMax: int(env.AUTH_RATE_LIMIT_MAX, 15),
      meMax: int(env.ME_RATE_LIMIT_MAX, 300),
      aiMax: int(env.AI_RATE_LIMIT_MAX, 20),
      uploadMax: int(env.UPLOAD_RATE_LIMIT_MAX, 30),
      bookingMax: int(env.BOOKING_RATE_LIMIT_MAX, 30),
      notificationMax,
      profileMax,
      profileWindowMs,
    },
    storage: {
      driver: storageDriver,
      uploadDir,
      privateDir,
      uploadMaxBytes,
      publicBaseUrl,
      cloudinary: {
        cloudName: cloudinaryCloudName,
        apiKey: cloudinaryApiKey,
        apiSecret: cloudinaryApiSecret,
      },
    },
    db: {
      server: env.DB_SERVER || "localhost",
      database: env.DB_NAME || "PetCareAIHub",
      user: env.DB_USER || "",
      password: env.DB_PASSWORD || "",
      port: int(env.DB_PORT, 1433),
      encrypt: bool(env.DB_ENCRYPT, true),
      trustServerCertificate: bool(env.DB_TRUST_SERVER_CERT, false),
    },
    gemini: {
      apiKey: env.GEMINI_API_KEY || "",
      model: env.GEMINI_MODEL || "gemini-3.5-flash-lite",
      embedModel: env.GEMINI_EMBED_MODEL || "gemini-embedding-001",
      embedDim: int(env.GEMINI_EMBED_DIM, 768),
      maxOutputTokens: int(env.GEMINI_MAX_OUTPUT_TOKENS, 32768),
      timeoutMs: int(env.GEMINI_TIMEOUT_MS, 90000),
    },
    rag: {
      topK: int(env.RAG_TOP_K, 4),
      minScore: Number(env.RAG_MIN_SCORE || 0.7),
      cacheTtlMs: int(env.RAG_CACHE_TTL_MS, 60000),
      requireApproved: bool(env.RAG_REQUIRE_APPROVED, true),
      // Mặc định chỉ trả lời theo tài liệu đã duyệt. true = cho Gemini trả lời kiến thức chung khi không có tài liệu khớp.
      generalFallback: bool(env.RAG_GENERAL_FALLBACK, false),
    },
    chat,
    mail,
    passwordReset: {
      // Sàn thời gian phản hồi của POST /auth/forgot-password (ms): làm mờ chênh lệch giữa email có/không tồn tại.
      minResponseMs: strictInt(env, "FORGOT_PASSWORD_MIN_MS", 250, 0, 2000),
    },
  };
}

module.exports = { loadConfig };
