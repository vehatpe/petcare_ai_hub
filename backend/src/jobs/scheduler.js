'use strict';
/**
 * R3: bộ lập lịch trong tiến trình (không thư viện ngoài).
 *  - `setTimeout` đệ quy: lần chạy sau CHỈ được đặt khi lần trước đã xong -> không bao giờ chồng lấp.
 *  - Jitter 0..+10% mỗi lần để nhiều instance không đồng loạt chạm DB.
 *  - Mọi lỗi của job đều bị bắt (chỉ log MÃ lỗi, không log nội dung); job lỗi vẫn được đặt lịch lần sau.
 *  - Timer `unref()` để không giữ tiến trình sống; `stop()` hủy timer và chờ lần chạy đang dở (nếu có) kết thúc.
 * Chạy nhiều instance cùng lúc vẫn an toàn nếu bản thân job idempotent (xem `booking.service.expirePending`).
 * Nếu sau này chạy nhiều instance, nên chuyển sang job ngoài (cron/worker riêng) để tránh quét trùng.
 */
const JITTER_RATIO = 0.1;

/** Mã lỗi an toàn để ghi log (không bao giờ ghi message/tham số). */
function safeCode(e) {
  const raw = e && (e.code || e.number || (e.originalError && e.originalError.number) || e.name);
  return String(raw || 'unknown').slice(0, 40);
}

/**
 * @param {{logger?:object, clock?:()=>Date, timers?:{setTimeout?:Function, clearTimeout?:Function}, random?:()=>number}} [deps]
 */
function createScheduler({ logger = null, clock = () => new Date(), timers = {}, random = Math.random } = {}) {
  const setT = timers.setTimeout || setTimeout;
  const clearT = timers.clearTimeout || clearTimeout;
  const jobs = new Map();
  let started = false;

  const delayFor = (ms) => Math.max(1, Math.round(ms * (1 + JITTER_RATIO * random())));

  function arm(job) {
    if (!started) return;
    job.timer = setT(() => { job.inflight = run(job); }, delayFor(job.ms));
    if (job.timer && typeof job.timer.unref === 'function') job.timer.unref();
  }

  async function run(job) {
    job.timer = null;
    if (!started) return;
    job.running = true;
    try {
      const result = await job.fn();
      job.lastRunAt = clock().toISOString();
      job.lastErrorCode = null;
      const counts = {};
      let any = false;
      for (const [k, v] of Object.entries(result && typeof result === 'object' ? result : {})) {
        if (typeof v === 'number' && Number.isFinite(v)) { counts[k] = v; if (v > 0) any = true; }
      }
      if (any) logger?.info?.(`[jobs] ${job.name}`, counts);
    } catch (e) {
      job.lastErrorCode = safeCode(e);
      logger?.warn?.(`[jobs] ${job.name}_failed`, { code: job.lastErrorCode });
    } finally {
      job.running = false;
      job.runs += 1;
      job.inflight = null;
      arm(job); // chỉ đặt lần sau khi lần này đã xong (không chồng lấp); no-op nếu đã stop()
    }
  }

  const api = {
    /** Đăng ký job lặp mỗi `ms` mili-giây. Tên phải duy nhất. Nếu bộ lập lịch đã chạy, job bắt đầu ngay. */
    every(name, ms, fn) {
      if (typeof name !== 'string' || !name) throw new Error('scheduler: tên job không hợp lệ');
      if (!Number.isInteger(ms) || ms < 1) throw new Error('scheduler: chu kỳ phải là số nguyên dương (ms)');
      if (typeof fn !== 'function') throw new Error('scheduler: job phải là hàm');
      if (jobs.has(name)) throw new Error('scheduler: trùng tên job');
      const job = { name, ms, fn, timer: null, inflight: null, running: false, runs: 0, lastRunAt: null, lastErrorCode: null };
      jobs.set(name, job);
      if (started) arm(job);
      return api;
    },
    start() {
      if (started) return api;
      started = true;
      for (const job of jobs.values()) arm(job);
      return api;
    },
    /** Hủy mọi timer và chờ các lần chạy đang dở kết thúc (không bao giờ ném). */
    async stop() {
      started = false;
      const pending = [];
      for (const job of jobs.values()) {
        if (job.timer) { clearT(job.timer); job.timer = null; }
        if (job.inflight) pending.push(job.inflight);
      }
      await Promise.allSettled(pending);
    },
    /** Ảnh chụp trạng thái để chẩn đoán/test: không chứa dữ liệu nghiệp vụ. */
    status() {
      return [...jobs.values()].map((j) => ({ name: j.name, everyMs: j.ms, running: j.running, runs: j.runs, lastRunAt: j.lastRunAt, lastErrorCode: j.lastErrorCode }));
    }
  };
  return api;
}

module.exports = { createScheduler, JITTER_RATIO };
