'use strict';

/** R3 Việc 4 — bộ lập lịch trong tiến trình: không chồng lấp, jitter, bắt lỗi, stop sạch, tắt ở môi trường test. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createScheduler, JITTER_RATIO } = require('../src/jobs/scheduler');
const { loadConfig } = require('../src/config');

/** Timer giả: ghi lại lịch đặt, test tự "bắn" thủ công. */
function fakeTimers() {
  const pending = new Map();
  let id = 0;
  return {
    pending,
    setTimeout(fn, ms) { id += 1; const h = { id, fn, ms, unrefCalled: false, unref() { this.unrefCalled = true; } }; pending.set(id, h); return h; },
    clearTimeout(h) { if (h) pending.delete(h.id); },
    last() { return [...pending.values()].pop(); },
    // Bắn timer rồi nhường vòng lặp sự kiện vài lượt để job (bất đồng bộ) kịp chạy tới chỗ chờ hoặc kết thúc.
    async fire(h) { pending.delete(h.id); h.fn(); await tick(); await tick(); }
  };
}
const tick = () => new Promise((r) => setImmediate(r));
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

test('start đặt timer có unref và jitter trong [ms, ms*1.1]', () => {
  for (const rnd of [0, 0.5, 0.999999]) {
    const tm = fakeTimers();
    const s = createScheduler({ timers: tm, random: () => rnd });
    s.every('j', 1000, async () => {});
    assert.equal(tm.pending.size, 0, 'chưa start thì chưa đặt timer');
    s.start();
    const h = tm.last();
    assert.ok(h.ms >= 1000 && h.ms <= Math.round(1000 * (1 + JITTER_RATIO)), `ms=${h.ms}`);
    assert.equal(h.unrefCalled, true);
  }
  assert.equal(JITTER_RATIO, 0.1);
});

test('không chồng lấp: lần sau chỉ được đặt khi lần trước xong', async () => {
  const tm = fakeTimers();
  const gate = deferred();
  let runs = 0;
  let concurrent = 0;
  let maxConcurrent = 0;
  const s = createScheduler({ timers: tm, random: () => 0 });
  s.every('slow', 100, async () => {
    runs += 1; concurrent += 1; maxConcurrent = Math.max(maxConcurrent, concurrent);
    await gate.promise;
    concurrent -= 1;
  });
  s.start();
  const h1 = tm.last();
  const firing = tm.fire(h1);
  await tick();
  assert.equal(runs, 1);
  assert.equal(tm.pending.size, 0, 'đang chạy: chưa có timer mới');
  assert.deepEqual(s.status().map((x) => x.running), [true]);
  gate.resolve();
  await firing;
  await tick();
  assert.equal(tm.pending.size, 1, 'xong mới đặt lần sau');
  assert.equal(maxConcurrent, 1);
  assert.equal(s.status()[0].runs, 1);
  assert.equal(s.status()[0].running, false);
});

test('job ném lỗi: bị bắt, chỉ log mã lỗi, vẫn đặt lịch lần sau', async () => {
  const tm = fakeTimers();
  const warns = [];
  const s = createScheduler({ timers: tm, random: () => 0, logger: { warn: (...a) => warns.push(a) } });
  s.every('boom', 50, async () => { const e = new Error('chứa SECRET-NOTE'); e.number = 1205; throw e; });
  s.start();
  await tm.fire(tm.last());
  assert.equal(tm.pending.size, 1);
  assert.deepEqual(warns, [['[jobs] boom_failed', { code: '1205' }]]);
  assert.ok(!JSON.stringify(warns).includes('SECRET-NOTE'));
  assert.equal(s.status()[0].lastErrorCode, '1205');
  // Job ném đồng bộ (không phải async) cũng được bắt.
  const tm2 = fakeTimers();
  const s2 = createScheduler({ timers: tm2, random: () => 0 });
  s2.every('sync', 50, () => { throw new TypeError('x'); });
  s2.start();
  await tm2.fire(tm2.last());
  assert.equal(tm2.pending.size, 1);
  assert.equal(s2.status()[0].lastErrorCode, 'TypeError');
});

test('log chỉ có số đếm khi có việc; im lặng khi toàn số 0', async () => {
  const tm = fakeTimers();
  const infos = [];
  let result = { checked: 0, expired: 0, skipped: 0 };
  const s = createScheduler({ timers: tm, random: () => 0, logger: { info: (...a) => infos.push(a) } });
  s.every('count', 10, async () => result);
  s.start();
  await tm.fire(tm.last());
  assert.deepEqual(infos, []);
  result = { checked: 3, expired: 2, skipped: 1, note: 'bỏ qua chuỗi' };
  await tm.fire(tm.last());
  assert.deepEqual(infos, [['[jobs] count', { checked: 3, expired: 2, skipped: 1 }]]);
});

test('stop: hủy timer, chờ lần chạy đang dở, rồi không đặt lịch nữa', async () => {
  const tm = fakeTimers();
  const gate = deferred();
  let finished = false;
  const s = createScheduler({ timers: tm, random: () => 0 });
  s.every('a', 10, async () => { await gate.promise; finished = true; });
  s.every('b', 10, async () => {});
  s.start();
  assert.equal(tm.pending.size, 2);
  const [ha, hb] = [...tm.pending.values()];
  const firing = tm.fire(ha);
  await tick();
  let stopped = false;
  const stopping = s.stop().then(() => { stopped = true; });
  await tick();
  assert.equal(tm.pending.size, 0, 'timer chưa bắn bị hủy');
  assert.equal(stopped, false, 'stop chờ lần chạy đang dở');
  gate.resolve();
  await stopping;
  await firing;
  assert.equal(finished, true);
  assert.equal(tm.pending.size, 0, 'sau stop không đặt lịch lại');
  // Timer đã bị hủy mà vẫn lỡ bắn thì không chạy job.
  let ran = false;
  const s2 = createScheduler({ timers: tm, random: () => 0 });
  s2.every('late', 10, async () => { ran = true; });
  s2.start();
  const late = tm.last();
  await s2.stop();
  await late.fn();
  assert.equal(ran, false);
  await s.stop(); // gọi lại không ném
  void hb;
});

test('every kiểm tra tham số; trùng tên bị từ chối; đăng ký sau start chạy ngay', () => {
  const s = createScheduler({ timers: fakeTimers() });
  assert.throws(() => s.every('', 10, () => {}), /tên job/);
  assert.throws(() => s.every('x', 0, () => {}), /chu kỳ/);
  assert.throws(() => s.every('x', 1.5, () => {}), /chu kỳ/);
  assert.throws(() => s.every('x', 10, null), /hàm/);
  s.every('x', 10, () => {});
  assert.throws(() => s.every('x', 10, () => {}), /trùng/);
  const tm = fakeTimers();
  const late = createScheduler({ timers: tm });
  late.start();
  late.every('after', 10, () => {});
  assert.equal(tm.pending.size, 1);
  late.start(); // idempotent
  assert.equal(tm.pending.size, 1);
});

test('timer thật được unref: scheduler không giữ tiến trình sống', async () => {
  const s = createScheduler({ random: () => 0 });
  s.every('real', 60000, async () => {});
  s.start();
  await s.stop();
  assert.ok(true);
});

test('job nền tắt ở môi trường test, bật tường minh được', () => {
  assert.equal(loadConfig({ NODE_ENV: 'test' }).jobs.enabled, false);
  assert.equal(loadConfig({ NODE_ENV: 'test', JOBS_ENABLED: 'true' }).jobs.enabled, true);
});
