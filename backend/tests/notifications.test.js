"use strict";

/** F6-A Việc 5/6 — API /notifications qua Express thật + DB giả (SQL Server thật do smoke-notifications.js kiểm). */
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { startTestApp } = require("./helpers/harness");

const seed = async (app, userId, n = 1, over = {}) => {
  const ids = [];
  for (let i = 0; i < n; i += 1) {
    const id = crypto.randomUUID();
    ids.push(id);
    await app.models.notifications.insert({
      id,
      userId,
      type: "system.test",
      title: `Thông báo ${i}`,
      body: "Nội dung",
      createdAt: new Date(Date.UTC(2026, 5, 10, 3, 0, 0, i)),
      ...over,
    });
  }
  return ids;
};

test("chưa đăng nhập → 401 cho cả 4 route", async () => {
  const app = await startTestApp();
  try {
    const id = crypto.randomUUID();
    for (const [method, path] of [
      ["GET", "/notifications"],
      ["GET", "/notifications/unread-count"],
      ["POST", `/notifications/${id}/read`],
      ["POST", "/notifications/read-all"],
    ]) {
      const res = await app.call(method, path);
      assert.equal(res.status, 401, `${method} ${path}`);
      assert.equal(res.body.success, false);
    }
    assert.equal(
      (await app.call("GET", "/notifications", { token: "rac.rac.rac" }))
        .status,
      401,
    );
  } finally {
    await app.close();
  }
});

test("mọi vai trò đã đăng nhập đều có hộp thư riêng (customer, vet, provider, admin)", async () => {
  const app = await startTestApp();
  try {
    const who = [
      await app.registerCustomer(),
      await app.loginStaff("vet"),
      await app.loginStaff("provider"),
      await app.loginStaff("admin"),
    ];
    for (const w of who) {
      await seed(app, w.user.id, 2);
      const list = await app.call("GET", "/notifications", { token: w.token });
      assert.equal(list.status, 200, w.user.role);
      assert.equal(list.data.items.length, 2);
      assert.equal(list.data.nextCursor, null);
      const unread = await app.call("GET", "/notifications/unread-count", {
        token: w.token,
      });
      assert.equal(unread.status, 200);
      assert.deepEqual(unread.data, { count: 2 });
    }
  } finally {
    await app.close();
  }
});

test("envelope chuẩn + không cho lưu bộ nhớ đệm + DTO không lộ trường nội bộ", async () => {
  const app = await startTestApp();
  try {
    const a = await app.registerCustomer();
    await seed(app, a.user.id, 1, { dedupeKey: "khoa-noi-bo" });
    const res = await app.call("GET", "/notifications", { token: a.token });
    assert.equal(res.body.success, true);
    assert.equal(typeof res.body.message, "string");
    assert.deepEqual(res.body.meta, { limit: 20, hasMore: false });
    assert.equal(res.headers.get("cache-control"), "no-store");
    const item = res.data.items[0];
    assert.equal(item.userId, undefined);
    assert.equal(item.dedupeKey, undefined);
    assert.deepEqual(Object.keys(item).sort(), [
      "body",
      "createdAt",
      "entityId",
      "entityType",
      "id",
      "isRead",
      "linkUrl",
      "readAt",
      "title",
      "type",
    ]);
    assert.equal(
      (
        await app.call("GET", "/notifications/unread-count", { token: a.token })
      ).headers.get("cache-control"),
      "no-store",
    );
  } finally {
    await app.close();
  }
});

test("phân trang keyset: nextCursor dẫn tới trang kế, duyệt hết không trùng không sót", async () => {
  const app = await startTestApp();
  try {
    const a = await app.registerCustomer();
    const ids = await seed(app, a.user.id, 45);
    const seen = [];
    let before = "";
    let pages = 0;
    do {
      const res = await app.call(
        "GET",
        `/notifications?limit=20${before ? `&before=${before}` : ""}`,
        { token: a.token },
      );
      assert.equal(res.status, 200);
      seen.push(...res.data.items.map((x) => x.id));
      assert.equal(res.body.meta.hasMore, res.data.nextCursor !== null);
      before = res.data.nextCursor || "";
      pages += 1;
    } while (before && pages < 10);
    assert.equal(pages, 3);
    assert.equal(new Set(seen).size, 45);
    assert.deepEqual([...seen].sort(), [...ids].sort());
  } finally {
    await app.close();
  }
});

test("limit: mặc định 20, bị chặn ở 50; sai kiểu → 422", async () => {
  const app = await startTestApp();
  try {
    const a = await app.registerCustomer();
    await seed(app, a.user.id, 60);
    assert.equal(
      (await app.call("GET", "/notifications", { token: a.token })).data.items
        .length,
      20,
    );
    assert.equal(
      (await app.call("GET", "/notifications?limit=50", { token: a.token }))
        .data.items.length,
      50,
    );
    const big = await app.call("GET", "/notifications?limit=9999", {
      token: a.token,
    });
    assert.equal(big.status, 200);
    assert.equal(big.data.items.length, 50);
    assert.equal(big.body.meta.limit, 50);
    for (const bad of ["abc", "0", "-1", "2.5", ""]) {
      if (bad === "") continue; // limit rỗng = dùng mặc định
      const res = await app.call("GET", `/notifications?limit=${bad}`, {
        token: a.token,
      });
      assert.equal(res.status, 422, `limit=${bad}`);
      assert.ok(res.body.errors?.limit || res.body.errors);
    }
    assert.equal(
      (await app.call("GET", "/notifications?limit=", { token: a.token })).data
        .items.length,
      20,
    );
  } finally {
    await app.close();
  }
});

test("unread=1 chỉ trả chưa đọc; unread sai giá trị và before sai → 422", async () => {
  const app = await startTestApp();
  try {
    const a = await app.registerCustomer();
    const ids = await seed(app, a.user.id, 3);
    assert.equal(
      (
        await app.call("POST", `/notifications/${ids[2]}/read`, {
          token: a.token,
        })
      ).status,
      200,
    );
    const unread = await app.call("GET", "/notifications?unread=1", {
      token: a.token,
    });
    assert.equal(unread.data.items.length, 2);
    assert.ok(unread.data.items.every((x) => x.isRead === false));
    assert.equal(
      (await app.call("GET", "/notifications?unread=0", { token: a.token }))
        .data.items.length,
      3,
    );
    assert.equal(
      (await app.call("GET", "/notifications?unread=maybe", { token: a.token }))
        .status,
      422,
    );
    assert.equal(
      (
        await app.call("GET", "/notifications?before=khong-phai-con-tro", {
          token: a.token,
        })
      ).status,
      422,
    );
  } finally {
    await app.close();
  }
});

test("POST /:id/read: đánh dấu đã đọc, trả unreadCount mới, gọi lại vẫn 200", async () => {
  const app = await startTestApp();
  try {
    const a = await app.registerCustomer();
    const [id] = await seed(app, a.user.id, 2);
    const r1 = await app.call("POST", `/notifications/${id}/read`, {
      token: a.token,
    });
    assert.equal(r1.status, 200);
    assert.deepEqual(r1.data, { id, isRead: true, unreadCount: 1 });
    assert.equal(
      (await app.call("POST", `/notifications/${id}/read`, { token: a.token }))
        .status,
      200,
    );
    assert.deepEqual(
      (await app.call("GET", "/notifications/unread-count", { token: a.token }))
        .data,
      { count: 1 },
    );
    const item = (
      await app.call("GET", "/notifications", { token: a.token })
    ).data.items.find((x) => x.id === id);
    assert.equal(item.isRead, true);
    assert.ok(item.readAt);
  } finally {
    await app.close();
  }
});

test("user A không đọc/đánh dấu được thông báo của B → 404 (giống hệt id không tồn tại); thông báo của B giữ nguyên", async () => {
  const app = await startTestApp();
  try {
    const a = await app.registerCustomer();
    const b = await app.registerCustomer();
    const [idB] = await seed(app, b.user.id, 1);
    const cross = await app.call("POST", `/notifications/${idB}/read`, {
      token: a.token,
    });
    const missing = await app.call(
      "POST",
      `/notifications/${crypto.randomUUID()}/read`,
      { token: a.token },
    );
    assert.equal(cross.status, 404);
    assert.equal(missing.status, 404);
    assert.equal(cross.message, missing.message);
    assert.deepEqual(cross.body, missing.body);
    assert.equal(
      (await app.call("GET", "/notifications", { token: a.token })).data.items
        .length,
      0,
    );
    assert.deepEqual(
      (await app.call("GET", "/notifications/unread-count", { token: b.token }))
        .data,
      { count: 1 },
    );
    assert.equal(
      app.testHelpers.state.notifications.find((n) => n.id === idB).isRead,
      false,
    );
  } finally {
    await app.close();
  }
});

test("khác vai trò cũng không đọc chéo: vet không thấy thông báo của customer", async () => {
  const app = await startTestApp();
  try {
    const c = await app.registerCustomer();
    const v = await app.loginStaff("vet");
    const [idC] = await seed(app, c.user.id, 1);
    assert.equal(
      (await app.call("GET", "/notifications", { token: v.token })).data.items
        .length,
      0,
    );
    assert.equal(
      (await app.call("POST", `/notifications/${idC}/read`, { token: v.token }))
        .status,
      404,
    );
  } finally {
    await app.close();
  }
});

test("id sai định dạng → 422", async () => {
  const app = await startTestApp();
  try {
    const a = await app.registerCustomer();
    for (const bad of [
      "abc",
      "123",
      "not-a-guid",
      "3f2a9c1e-6b7d-4e58-9a10",
      "%27%20OR%201=1",
    ]) {
      const res = await app.call("POST", `/notifications/${bad}/read`, {
        token: a.token,
      });
      assert.equal(res.status, 422, bad);
      assert.equal(res.body.code, "validation");
    }
  } finally {
    await app.close();
  }
});

test("POST /read-all chỉ ảnh hưởng chính mình", async () => {
  const app = await startTestApp();
  try {
    const a = await app.registerCustomer();
    const b = await app.registerCustomer();
    await seed(app, a.user.id, 3);
    await seed(app, b.user.id, 2);
    const res = await app.call("POST", "/notifications/read-all", {
      token: a.token,
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.data, { updated: 3, unreadCount: 0 });
    assert.deepEqual(
      (await app.call("GET", "/notifications/unread-count", { token: a.token }))
        .data,
      { count: 0 },
    );
    assert.deepEqual(
      (await app.call("GET", "/notifications/unread-count", { token: b.token }))
        .data,
      { count: 2 },
    );
    assert.deepEqual(
      (await app.call("POST", "/notifications/read-all", { token: a.token }))
        .data,
      { updated: 0, unreadCount: 0 },
    );
  } finally {
    await app.close();
  }
});

test("tài khoản bị khóa không dùng được hộp thư (middleware authenticate hiện có)", async () => {
  const app = await startTestApp();
  try {
    const a = await app.registerCustomer();
    app.testHelpers.state.users.find((u) => u.id === a.user.id).status =
      "disabled";
    assert.equal(
      (await app.call("GET", "/notifications", { token: a.token })).status,
      403,
    );
  } finally {
    await app.close();
  }
});

test("rate limit khóa theo NGƯỜI DÙNG (không theo IP): A hết hạn mức → 429, B cùng IP vẫn dùng được", async () => {
  const app = await startTestApp({ env: { NOTIFICATION_RATE_LIMIT_MAX: "4" } });
  try {
    const a = await app.registerCustomer();
    const b = await app.registerCustomer();
    for (let i = 0; i < 4; i += 1)
      assert.equal(
        (
          await app.call("GET", "/notifications/unread-count", {
            token: a.token,
          })
        ).status,
        200,
      );
    const blocked = await app.call("GET", "/notifications/unread-count", {
      token: a.token,
    });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.code, "rate_limited");
    assert.equal(
      (await app.call("GET", "/notifications", { token: a.token })).status,
      429,
      "cùng một hạn mức cho cả nhóm route",
    );
    for (let i = 0; i < 4; i += 1)
      assert.equal(
        (
          await app.call("GET", "/notifications/unread-count", {
            token: b.token,
          })
        ).status,
        200,
      );
  } finally {
    await app.close();
  }
});

test("mặc định đủ rộng cho 3 tab hỏi số chưa đọc mỗi 30 giây trong 15 phút (3 × 30 = 90 lượt) cộng thao tác đọc", async () => {
  const app = await startTestApp();
  try {
    assert.ok(
      app.config.rateLimit.notificationMax >= 300,
      "hạn mức mặc định phải rộng hơn 3 tab polling",
    );
    const a = await app.registerCustomer();
    const [id] = await seed(app, a.user.id, 1);
    for (let i = 0; i < 90; i += 1)
      assert.equal(
        (
          await app.call("GET", "/notifications/unread-count", {
            token: a.token,
          })
        ).status,
        200,
      );
    assert.equal(
      (await app.call("GET", "/notifications", { token: a.token })).status,
      200,
    );
    assert.equal(
      (await app.call("POST", `/notifications/${id}/read`, { token: a.token }))
        .status,
      200,
    );
  } finally {
    await app.close();
  }
});

test("cấu hình NOTIFICATION_RATE_LIMIT_MAX ngoài khoảng 1–10000 bị từ chối khi nạp config", async () => {
  const { loadConfig } = require("../src/config");
  const base = {
    NODE_ENV: "test",
    JWT_SECRET: "test-secret-test-secret-test-secret-123",
  };
  assert.equal(loadConfig(base).rateLimit.notificationMax, 600);
  assert.equal(
    loadConfig({ ...base, NOTIFICATION_RATE_LIMIT_MAX: "50" }).rateLimit
      .notificationMax,
    50,
  );
  assert.throws(() =>
    loadConfig({ ...base, NOTIFICATION_RATE_LIMIT_MAX: "0" }),
  );
  assert.throws(() =>
    loadConfig({ ...base, NOTIFICATION_RATE_LIMIT_MAX: "99999" }),
  );
});

test("notificationService được dựng sẵn nhưng CHƯA nối vào service nghiệp vụ: không tự phát sinh thông báo nào", async () => {
  const app = await startTestApp();
  try {
    const c = await app.registerCustomer();
    await app.createPet(c.token);
    assert.equal(app.testHelpers.state.notifications.length, 0);
    const rows = await app.call("GET", "/notifications", { token: c.token });
    assert.deepEqual(rows.data.items, []);
  } finally {
    await app.close();
  }
});
