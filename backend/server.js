'use strict';
require('dotenv').config();
const { loadConfig } = require('./src/config');
const { createApp } = require('./src/app');
const { createSqlModels } = require('./src/models');
const { createGeminiClient } = require('./src/services/gemini-client');
const { createScheduler } = require('./src/jobs/scheduler');

async function main() {
  const config = loadConfig(); // throws in production without a strong JWT_SECRET
  if (config.jwtSecretEphemeral) console.warn('[config] JWT_SECRET chưa đặt: dùng khóa tạm thời, token sẽ mất hiệu lực khi khởi động lại.');
  if (!config.gemini.apiKey) console.warn('[config] GEMINI_API_KEY chưa đặt: /ai/chat sẽ trả 503 ai_unavailable.');

  const { models, pool } = await createSqlModels(config.db);
  const ai = createGeminiClient(config.gemini);
  const app = createApp({ models, config, ai });
  const server = app.listen(config.port, () => console.log(`PetCare AI Hub API: http://localhost:${config.port}/api/v1`));

  // R3/R4: job nền trong tiến trình (tự hủy lịch pending quá hạn; nhắc lịch sắp tới). Tắt bằng JOBS_ENABLED=false; mặc định tắt khi NODE_ENV=test.
  const scheduler = createScheduler({ logger: console });
  if (config.jobs.enabled) {
    scheduler.every('expirePending', config.jobs.pendingExpiryEveryMs, () => app.app_services.bookingService.expirePending());
    // R4: nhắc lịch `confirmed` sắp tới giờ hẹn (mỗi lịch một lần; an toàn khi nhiều instance nhờ cờ ReminderSentAt).
    scheduler.every('sendReminders', config.jobs.reminderEveryMs, () => app.app_services.bookingService.sendDueReminders());
    scheduler.every('healthReminders', config.jobs.reminderEveryMs, () => app.app_services.healthService.sendHealthReminders());
    // Phiếu chuyển tiền thu hộ quá 7 ngày chưa đóng: nhắc (mỗi phiếu một lần).
    scheduler.every('overdueTransfers', config.jobs.reminderEveryMs, () => app.app_services.chainService.remindOverdue());
    // Lịch quá giờ (nhắc 2/24/48 giờ, hủy ở 72 giờ), đề xuất hết hạn, khiếu nại quá 3 ngày.
    scheduler.every('careOverdue', config.jobs.pendingExpiryEveryMs, () => app.app_services.careService.runOverdue());
    scheduler.start();
  }

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await scheduler.stop(); // chờ lần quét đang dở xong rồi mới đóng pool
    server.close(() => pool.close().finally(() => process.exit(0)));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((e) => { console.error('Không khởi động được máy chủ:', e.message); process.exit(1); });
