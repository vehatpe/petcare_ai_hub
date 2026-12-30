"use strict";

/** F6-A Việc 2 — danh mục loại thông báo + con trỏ phân trang (không cần DB). */
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  NOTIFICATION_TYPES,
  DEFINITIONS,
  TITLE_MAX,
  BODY_MAX,
  build,
  isKnownType,
  isTestOnlyType,
  isSafeLinkUrl,
  clip,
} = require("../src/utils/notification-types");
const {
  encodeCursor,
  decodeCursor,
} = require("../src/utils/notification-cursor");

const BOOKING_ID = "3f2a9c1e-6b7d-4e58-9a10-2c4d5e6f7a8b";
const bookingParams = (audience, extra = {}) => ({
  audience,
  bookingId: BOOKING_ID,
  serviceName: "Khám tổng quát",
  providerName: "Phòng khám A",
  petName: "Bơ",
  whenText: "15/06/2026 09:30",
  ...extra,
});
// 8 loại F6-B có bookingId; `booking.facility_suspended` (R1) gom theo khách nên có bộ tham số riêng bên dưới;
// `booking.expired` (R3) và `booking.reminder` (R4) có tiêu đề/nội dung theo người nhận nên có test riêng ở cuối tệp.
const BOOKING_TYPES = Object.values(NOTIFICATION_TYPES).filter(
  (t) =>
    t.startsWith("booking.") &&
    t !== NOTIFICATION_TYPES.BOOKING_FACILITY_SUSPENDED &&
    t !== NOTIFICATION_TYPES.BOOKING_EXPIRED &&
    t !== NOTIFICATION_TYPES.BOOKING_REMINDER,
);
const sampleParams = {
  [NOTIFICATION_TYPES.SYSTEM_TEST]: {},
  [NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING]: {
    bookingId: BOOKING_ID,
    serviceName: "Khám tổng quát",
    providerName: "Phòng khám A",
    dateText: "15/06/2026",
    timeText: "09:30",
  },
  "vetlink.requested": {
    vetName: "BS Minh",
    providerName: "Phòng khám A",
    vetId: BOOKING_ID,
  },
  "vetlink.approved": { providerName: "Phòng khám A" },
  "vetlink.rejected": { providerName: "Phòng khám A" },
  "vetlink.work_mode_changed": { providerName: "Phòng khám A", workMode: "full_time" },
  "vetlink.removed": {
    audience: "vet",
    providerName: "Phòng khám A",
    vetName: "BS Minh",
    vetId: BOOKING_ID,
  },
  "vet.registered": { kind: "vet", subjectName: "BS Minh" },
  "vetdoc.renewal_submitted": { vetName: "BS Minh", vetId: BOOKING_ID },
  "vetdoc.renewal_approved": { expiresText: "15/06/2030" },
  "vetdoc.renewal_rejected": {},
  "vetdoc.practice_license_replaced": { vetName: "BS Minh", vetId: BOOKING_ID },
  "booking.expired": bookingParams("customer"),
  "transfer.created": bookingParams("provider"),
  "transfer.sent": bookingParams("provider"),
  "transfer.not_received": bookingParams("provider"),
  "transfer.received": bookingParams("provider"),
  "transfer.overdue": bookingParams("provider"),
  "chain.requested": { actorName: "Chi nhánh Quận 3", kind: "join" },
  "chain.approved": { actorName: "Cơ sở chính", kind: "join" },
  "chain.rejected": { actorName: "Cơ sở chính", kind: "leave" },
  "chain.removed": { actorName: "Cơ sở chính" },
  "visit.checked_in": { label: "Tắm · mã BK-1" },
  "visit.overdue": { label: "Tắm · mã BK-1" },
  "visit.overdue_admin": { label: "Tắm · mã BK-1" },
  "visit.unfinished": { label: "Tắm · mã BK-1" },
  "visit.system_cancelled": { label: "Tắm · mã BK-1" },
  "proposal.created": { label: "Tắm · mã BK-1" },
  "proposal.answered": { label: "Tắm · mã BK-1" },
  "vet.swap_unresolved": { label: "Tắm · mã BK-1" },
  "complaint.new": { label: "Tắm · mã BK-1" },
  "payment.disputed": { label: "Tắm · mã BK-1" },
  "visit.marked_no_show": { label: "Tắm · mã BK-1" },
  "complaint.update": { label: "Tắm · mã BK-1" },
  "complaint.closed": { label: "Tắm · mã BK-1" },
  "complaint.escalated": { label: "Tắm · mã BK-1" },
  "charge.added": { label: "Tắm · mã BK-1" },
  "review.replied": { label: "Tắm · mã BK-1" },
  "vet.needed": { label: "Tắm · mã BK-1" },
  "proposal.expired": { label: "Tắm · mã BK-1" },
  "booking.reminder": bookingParams("customer", {
    providerPhone: "0912345678",
  }),
  "booking.facility_suspended": {
    audience: "customer",
    providerId: "pc-1",
    providerName: "Phòng khám A",
    whenList: ["15/06/2026 09:30"],
    moreCount: 0,
  },
  "schedule.absence_affected": {
    audience: "customer",
    absenceId: BOOKING_ID,
    providerName: "Phòng khám A",
    whenList: ["15/06/2026 09:30", "16/06/2026 10:00"],
    moreCount: 2,
  },
  ...Object.fromEntries(
    BOOKING_TYPES.map((t) => [
      t,
      bookingParams(
        "customer",
        t === NOTIFICATION_TYPES.BOOKING_TRANSFERRED
          ? {
              fromProviderName: "Chi nhánh Một",
              toProviderName: "Chi nhánh Hai",
            }
          : {},
      ),
    ]),
  ),
};

test("NOTIFICATION_TYPES và DEFINITIONS bị đóng băng; mỗi loại đều có định nghĩa", () => {
  assert.ok(Object.isFrozen(NOTIFICATION_TYPES));
  assert.ok(Object.isFrozen(DEFINITIONS));
  for (const type of Object.values(NOTIFICATION_TYPES)) {
    assert.ok(isKnownType(type), `thiếu định nghĩa cho ${type}`);
    assert.ok(Array.isArray(DEFINITIONS[type].allowed));
    assert.ok(type.length <= 50, "Type phải vừa VARCHAR(50)");
  }
});

test("2 loại system.* là testOnly; đúng 15 loại booking.* (gồm đổi lịch) và không loại nào là testOnly", () => {
  assert.deepEqual(BOOKING_TYPES.sort(), [
    "booking.cancelled_by_customer",
    "booking.cancelled_by_provider",
    "booking.completed",
    "booking.confirmed",
    "booking.created",
    "booking.invoice_issued",
    "booking.payment_claim_rejected",
    "booking.payment_claimed",
    "booking.payment_due",
    "booking.record_updated",
    "booking.refund_done",
    "booking.rescheduled",
    "booking.transferred",
    "booking.vet_assigned",
    "booking.vet_unassigned",
  ]);
  for (const type of ["system.test", "system.test_booking"])
    assert.equal(isTestOnlyType(type), true);
  for (const type of BOOKING_TYPES)
    assert.equal(isTestOnlyType(type), false, type);
});

test("booking.*: liên kết theo vai trò người nhận, chỉ dùng trang đã có ở frontend", () => {
  const link = (type, audience) =>
    build(
      type,
      bookingParams(
        audience,
        type === "booking.transferred"
          ? { fromProviderName: "A", toProviderName: "B" }
          : {},
      ),
    ).linkUrl;
  for (const type of BOOKING_TYPES) {
    assert.equal(
      link(type, "customer"),
      type === "booking.invoice_issued"
        ? `print.html?type=invoice&booking=${BOOKING_ID}`
        : "customer-dashboard.html#bookingList",
      type,
    );
    // Hai loại này chỉ gửi cho khách.
    if (type === "booking.invoice_issued") continue;
    assert.equal(
      link(type, "provider"),
      type === "booking.created"
        ? "provider-bookings.html?status=pending"
        : "provider-bookings.html",
      type,
    );
    assert.equal(
      link(type, "vet"),
      type === "booking.vet_unassigned"
        ? "vet-bookings.html"
        : `vet-booking.html?id=${BOOKING_ID}`,
      type,
    );
  }
  assert.throws(
    () => build("booking.created", bookingParams("admin")),
    /invalid_param:audience/,
  );
  assert.throws(
    () =>
      build("booking.created", {
        ...bookingParams("vet"),
        audience: undefined,
      }),
    /invalid_param:audience/,
  );
});

test("booking.*: tiêu đề đúng bảng, nội dung chỉ gồm dịch vụ · thú cưng · cơ sở · giờ hẹn; từ chối ghi chú/lý do/SĐT/email", () => {
  const titles = {
    "booking.created": "Có lịch hẹn mới",
    "booking.confirmed": "Lịch hẹn đã được xác nhận",
    "booking.record_updated": "Bác sĩ đã gửi hồ sơ khám",
    "booking.invoice_issued": "Cơ sở đã gửi phiếu thanh toán",
    "booking.payment_due": "Lịch hẹn còn khoản chưa thanh toán",
    "booking.payment_claimed": "Khách báo đã chuyển khoản",
    "booking.payment_claim_rejected": "Cơ sở báo chưa nhận được tiền của bạn",
    "payment.disputed": "Khách khiếu nại khoản chuyển tiền",
    "visit.marked_no_show": "Lịch được ghi nhận khách vắng mặt",
    "booking.refund_done": "Cơ sở đã hoàn tiền cho bạn",
    "transfer.created": "Có phiếu chuyển tiền thu hộ mới",
    "transfer.sent": "Chi nhánh đã chuyển tiền thu hộ",
    "transfer.not_received": "Chi nhánh báo chưa nhận được tiền",
    "transfer.received": "Chi nhánh đã nhận tiền thu hộ",
    "transfer.overdue": "Phiếu chuyển tiền quá 7 ngày chưa đóng",
    "chain.requested": "Có yêu cầu liên kết chi nhánh",
    "chain.approved": "Yêu cầu liên kết chi nhánh đã được duyệt",
    "chain.rejected": "Yêu cầu liên kết chi nhánh bị từ chối",
    "chain.removed": "Liên kết chi nhánh đã được gỡ",
    "visit.checked_in": "Cơ sở đã tiếp nhận thú cưng",
    "visit.overdue": "Lịch quá giờ chưa được xử lý",
    "visit.overdue_admin": "Cơ sở bỏ lịch quá 48 giờ",
    "visit.unfinished": "Lịch đã tiếp nhận chưa hoàn tất",
    "visit.system_cancelled": "Lịch hẹn đã được hệ thống hủy",
    "proposal.created": "Cơ sở đề xuất giờ hẹn mới",
    "proposal.answered": "Khách đã trả lời đề xuất đổi giờ",
    "vet.swap_unresolved": "Bác sĩ xin đổi ca, chưa có người thay",
    "complaint.new": "Có khiếu nại mới",
    "complaint.update": "Khiếu nại đã có phản hồi",
    "complaint.closed": "Khiếu nại đã đóng",
    "complaint.escalated": "Khiếu nại cần quản trị viên quyết định",
    "charge.added": "Cơ sở thêm phí vào lịch hẹn",
    "review.replied": "Cơ sở đã trả lời đánh giá của bạn",
    "vet.needed": "Lịch đổi giờ chưa có bác sĩ",
    "proposal.expired": "Đề xuất đổi giờ đã hết hạn",
    "booking.cancelled_by_customer": "Khách đã hủy lịch hẹn",
    "booking.cancelled_by_provider": "Cơ sở đã hủy lịch hẹn",
    "booking.completed": "Lịch hẹn đã hoàn tất — đánh giá dịch vụ",
    "booking.transferred": "Lịch hẹn được chuyển chi nhánh",
    "booking.rescheduled": "Lịch hẹn được đổi ngày hoặc giờ",
    "booking.vet_assigned": "Bạn được giao một lịch hẹn",
    "booking.vet_unassigned": "Lịch hẹn không còn giao cho bạn",
  };
  for (const type of BOOKING_TYPES) {
    const out = build(type, sampleParams[type]);
    assert.equal(out.title, titles[type]);
    assert.match(
      out.body,
      /Khám tổng quát cho Bơ · Phòng khám A · 15\/06\/2026 09:30$/,
    );
    assert.equal(out.entityType, "booking");
    assert.equal(out.entityId, BOOKING_ID);
    for (const forbidden of [
      "note",
      "notes",
      "cancelReason",
      "reason",
      "phone",
      "email",
      "customerName",
      "healthNotes",
    ]) {
      assert.throws(
        () =>
          build(type, { ...sampleParams[type], [forbidden]: "SECRET-NOTE" }),
        new RegExp(`param_not_allowed:${forbidden}`),
        `${type}/${forbidden}`,
      );
    }
    assert.throws(
      () => build(type, { ...sampleParams[type], whenText: "15/06 <b>" }),
      /invalid_param:whenText/,
    );
  }
  assert.match(
    build("booking.transferred", sampleParams["booking.transferred"]).body,
    /^Từ Chi nhánh Một sang Chi nhánh Hai · /,
  );
  assert.throws(
    () => build("booking.transferred", bookingParams("provider")),
    /invalid_param:fromProviderName/,
  );
  assert.equal(
    build("booking.created", {
      ...sampleParams["booking.created"],
      petName: undefined,
    }).body,
    "Khám tổng quát · Phòng khám A · 15/06/2026 09:30",
  );
});

test("formatWhen: dd/MM/yyyy HH:mm và từ chối đầu vào sai", () => {
  const { formatWhen } = require("../src/utils/notification-types");
  assert.equal(formatWhen("2026-06-15", "09:30"), "15/06/2026 09:30");
  for (const [d, t] of [
    ["2026-6-15", "09:30"],
    ["15/06/2026", "09:30"],
    ["2026-06-15", "9:30"],
    ["2026-06-15", "24:00"],
    [null, "09:30"],
    ["2026-06-15", undefined],
  ]) {
    assert.throws(() => formatWhen(d, t), /invalid_when/);
  }
});

sampleParams['health.vaccine_due']={petId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',petName:'Bông',whenText:'15/06/2026'};
sampleParams['health.followup_due']={...sampleParams['health.vaccine_due']};
test("mọi loại build ra chuỗi không rỗng, không chứa undefined/null, linkUrl hợp lệ", () => {
  for (const type of Object.values(NOTIFICATION_TYPES)) {
    const out = build(type, sampleParams[type]);
    for (const key of ["title", "body"]) {
      assert.equal(typeof out[key], "string", `${type}.${key}`);
      assert.ok(out[key].length > 0, `${type}.${key} rỗng`);
      assert.ok(
        !/undefined|null|NaN|\[object/.test(out[key]),
        `${type}.${key} chứa giá trị rác: ${out[key]}`,
      );
    }
    assert.ok(out.title.length <= TITLE_MAX);
    assert.ok(out.body.length <= BODY_MAX);
    if (out.linkUrl !== null)
      assert.ok(
        isSafeLinkUrl(out.linkUrl),
        `${type}: linkUrl không hợp lệ ${out.linkUrl}`,
      );
    if (out.entityId !== null) assert.ok(out.entityId.length <= 50);
    if (out.entityType !== null) assert.ok(out.entityType.length <= 30);
  }
});

test("system.test_booking dựng liên kết nội bộ và thực thể lịch hẹn", () => {
  const out = build(
    NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING,
    sampleParams[NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING],
  );
  assert.equal(out.linkUrl, `customer-dashboard.html?booking=${BOOKING_ID}`);
  assert.equal(out.entityType, "booking");
  assert.equal(out.entityId, BOOKING_ID);
  assert.match(out.title, /Khám tổng quát/);
});

test("loại lạ bị từ chối", () => {
  assert.throws(() => build("khong.ton.tai", {}), /unknown_type/);
  assert.throws(() => build("constructor", {}), /unknown_type/);
  assert.throws(() => build("__proto__", {}), /unknown_type/);
  assert.equal(isKnownType("toString"), false);
});

test("params chỉ nhận khóa được khai báo: ghi chú, bình luận, SĐT, email, nội dung chat bị từ chối", () => {
  const ok = sampleParams[NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING];
  for (const forbidden of [
    "note",
    "notes",
    "comment",
    "phone",
    "email",
    "content",
    "message",
    "reason",
    "healthNotes",
    "question",
  ]) {
    assert.throws(
      () =>
        build(NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING, {
          ...ok,
          [forbidden]: "x",
        }),
      new RegExp(`param_not_allowed:${forbidden}`),
    );
  }
  assert.throws(
    () => build(NOTIFICATION_TYPES.SYSTEM_TEST, { note: "x" }),
    /param_not_allowed:note/,
  );
});

test("giá trị params sai định dạng bị từ chối thay vì hiện chuỗi rác", () => {
  const ok = sampleParams[NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING];
  assert.throws(
    () =>
      build(NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING, {
        ...ok,
        bookingId: undefined,
      }),
    /invalid_param:bookingId/,
  );
  assert.throws(
    () =>
      build(NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING, {
        ...ok,
        bookingId: "a b",
      }),
    /invalid_param:bookingId/,
  );
  assert.throws(
    () =>
      build(NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING, {
        ...ok,
        bookingId: "../../x",
      }),
    /invalid_param:bookingId/,
  );
  assert.throws(
    () =>
      build(NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING, {
        ...ok,
        serviceName: "   ",
      }),
    /invalid_param:serviceName/,
  );
  assert.throws(
    () =>
      build(NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING, {
        ...ok,
        providerName: null,
      }),
    /invalid_param:providerName/,
  );
  assert.throws(
    () =>
      build(NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING, {
        ...ok,
        dateText: "<script>",
      }),
    /invalid_param:dateText/,
  );
});

test("tên dịch vụ được làm sạch ký tự điều khiển và cắt độ dài; Title ≤ 200, Body ≤ 500", () => {
  const ok = sampleParams[NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING];
  const out = build(NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING, {
    ...ok,
    serviceName: `A\n\tB${"x".repeat(500)}`,
  });
  assert.ok(!/[\n\t]/.test(out.title));
  assert.ok(out.title.length <= TITLE_MAX);
  assert.ok(out.body.length <= BODY_MAX);
});

test("clip không để lại nửa cặp surrogate", () => {
  const s = `${"a".repeat(9)}😀`; // 😀 = 2 đơn vị UTF-16, đơn vị thứ 10 là high surrogate nếu cắt ở 10
  const cut = clip(s, 10);
  assert.equal(cut, "a".repeat(9));
  assert.equal(clip("abc", 10), "abc");
});

test("isSafeLinkUrl: chỉ nhận đường dẫn nội bộ", () => {
  for (const good of [
    "/pages/booking.html",
    "booking.html?id=1",
    "customer-dashboard.html?booking=3f2a#top",
    "/ai-assistant.html?session=abc-123",
  ]) {
    assert.equal(isSafeLinkUrl(good), true, good);
  }
  for (const bad of [
    "",
    null,
    undefined,
    42,
    "http://evil.com",
    "https://evil.com/x.html",
    "//evil.com",
    "//evil.com/x.html",
    "javascript:alert(1)",
    "data:text/html,x",
    "a\\b.html",
    "/a b",
    '/a"b',
    "/a'b",
    "/a<b",
    "plain-text-no-slash",
    "x.html\n",
    `/${"a".repeat(300)}`,
    "ftp://x.html",
  ]) {
    assert.equal(isSafeLinkUrl(bad), false, String(bad));
  }
});

test("danh mục không thể bị thêm hoặc sửa loại từ bên ngoài lúc chạy", () => {
  "use strict";
  assert.throws(() => {
    DEFINITIONS["test.unsafe_link"] = {};
  }, TypeError);
  assert.throws(() => {
    NOTIFICATION_TYPES.EVIL = "evil";
  }, TypeError);
  assert.throws(() => {
    DEFINITIONS[NOTIFICATION_TYPES.SYSTEM_TEST].testOnly = false;
  }, TypeError);
  assert.throws(() => {
    DEFINITIONS[NOTIFICATION_TYPES.SYSTEM_TEST].allowed.push("note");
  }, TypeError);
});

test("con trỏ phân trang: mã hóa/giải mã khứ hồi và từ chối dữ liệu sai", () => {
  const cur = {
    at: "2026-06-10T03:00:00.000Z",
    id: "3f2a9c1e-6b7d-4e58-9a10-2c4d5e6f7a8b",
  };
  const enc = encodeCursor(cur);
  assert.match(enc, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(decodeCursor(enc), cur);
  assert.deepEqual(
    decodeCursor(encodeCursor({ at: cur.at, id: cur.id.toUpperCase() })),
    cur,
  );
  for (const bad of [
    undefined,
    "",
    "abc",
    "!!!",
    "a".repeat(200),
    Buffer.from("x|y").toString("base64url"),
    Buffer.from(`2026-13-45T99:99:99.000Z|${cur.id}`).toString("base64url"),
    Buffer.from(`${cur.at}|not-a-guid`).toString("base64url"),
    Buffer.from(`${cur.at}|${cur.id}|extra`).toString("base64url"),
    Buffer.from(`2026-06-10|${cur.id}`).toString("base64url"),
  ]) {
    assert.equal(decodeCursor(bad), null, String(bad));
  }
});

test('R1 booking.facility_suspended: nêu tên cơ sở + tối đa 3 mốc + "và N lịch khác", KHÔNG nêu lý do, dẫn tới trang lịch của khách', () => {
  const out = build("booking.facility_suspended", {
    audience: "customer",
    providerId: "pc-1",
    providerName: "Phòng khám A",
    whenList: ["15/06/2026 09:30", "16/06/2026 10:00", "17/06/2026 11:00"],
    moreCount: 2,
  });
  assert.equal(out.title, "Cơ sở tạm ngừng hoạt động");
  assert.match(
    out.body,
    /^Phòng khám A đã tạm ngừng hoạt động\. Lịch hẹn của bạn \(15\/06\/2026 09:30, 16\/06\/2026 10:00, 17\/06\/2026 11:00 và 2 lịch khác\)/,
  );
  assert.doesNotMatch(out.body, /lý do/i);
  assert.equal(out.linkUrl, "customer-dashboard.html#bookingList");
  assert.equal(out.entityType, "provider");
  assert.equal(out.entityId, "pc-1");
  assert.throws(
    () =>
      build("booking.facility_suspended", {
        audience: "provider",
        providerName: "A",
        whenList: ["15/06/2026 09:30"],
      }),
    /invalid_param:audience/,
  );
  assert.throws(
    () =>
      build("booking.facility_suspended", {
        audience: "customer",
        providerName: "A",
        whenList: [],
      }),
    /invalid_param:whenList/,
  );
  assert.throws(
    () =>
      build("booking.facility_suspended", {
        audience: "customer",
        providerName: "A",
        whenList: ["15/06/2026 09:30"],
        reason: "x",
      }),
    /param_not_allowed:reason/,
  );
  assert.ok("booking.facility_suspended".length <= 50);
});

test("booking.expired (R3): tiêu đề theo người nhận, liên kết đúng trang, chỉ dữ liệu hệ thống", () => {
  const customer = build("booking.expired", bookingParams("customer"));
  assert.equal(customer.title, "Lịch hẹn đã tự hủy vì cơ sở chưa xác nhận kịp");
  assert.equal(customer.linkUrl, "customer-dashboard.html#bookingList");
  assert.match(
    customer.body,
    /^Khám tổng quát cho Bơ · Phòng khám A · 15\/06\/2026 09:30$/,
  );
  assert.equal(customer.entityType, "booking");
  assert.equal(customer.entityId, BOOKING_ID);

  const provider = build("booking.expired", bookingParams("provider"));
  assert.equal(provider.title, "Lịch chờ xác nhận đã hết hạn");
  assert.equal(provider.linkUrl, "provider-bookings.html");

  assert.equal(isTestOnlyType("booking.expired"), false);
  assert.ok("booking.expired".length <= 50);
  for (const forbidden of [
    "note",
    "notes",
    "cancelReason",
    "reason",
    "phone",
    "email",
    "customerName",
  ]) {
    assert.throws(
      () =>
        build("booking.expired", {
          ...bookingParams("customer"),
          [forbidden]: "SECRET-NOTE",
        }),
      new RegExp(`param_not_allowed:${forbidden}`),
      forbidden,
    );
  }
  assert.throws(
    () => build("booking.expired", bookingParams("admin")),
    /invalid_param:audience/,
  );
});

test("booking.reminder (R4): nội dung theo người nhận, số cơ sở chỉ cho khách và chỉ khi hợp lệ, chỉ dữ liệu hệ thống", () => {
  const customer = build(
    "booking.reminder",
    bookingParams("customer", { providerPhone: "0912345678" }),
  );
  assert.equal(customer.title, "Nhắc lịch hẹn sắp tới");
  assert.equal(
    customer.body,
    "Khám tổng quát cho Bơ · Phòng khám A · 15/06/2026 09:30 · Gọi cơ sở: 0912345678",
  );
  assert.equal(customer.linkUrl, "customer-dashboard.html#bookingList");
  assert.equal(customer.entityType, "booking");
  assert.equal(customer.entityId, BOOKING_ID);
  // Không có số -> không có đoạn "Gọi cơ sở".
  assert.equal(
    build("booking.reminder", bookingParams("customer")).body,
    "Khám tổng quát cho Bơ · Phòng khám A · 15/06/2026 09:30",
  );
  // Số sai định dạng bị bỏ qua (không làm mất thông báo, không lọt vào nội dung).
  for (const bad of [
    "javascript:alert(1)",
    "<b>0912345678</b>",
    "abc",
    "12345",
    "0912 345 678\n9",
    "x".repeat(30),
  ]) {
    const out = build(
      "booking.reminder",
      bookingParams("customer", { providerPhone: bad }),
    );
    assert.ok(!/Gọi cơ sở/.test(out.body), bad);
  }
  // Bác sĩ được gắn: câu riêng, KHÔNG nhận số điện thoại.
  const vet = build("booking.reminder", bookingParams("vet"));
  assert.equal(vet.title, "Bạn có lịch khám sắp tới");
  assert.equal(
    vet.body,
    "Bạn có lịch khám lúc 15/06/2026 09:30 · Khám tổng quát cho Bơ · Phòng khám A",
  );
  assert.equal(vet.linkUrl, `vet-booking.html?id=${BOOKING_ID}`);
  assert.ok(
    !/Gọi cơ sở/.test(
      build(
        "booking.reminder",
        bookingParams("vet", { providerPhone: "0912345678" }),
      ).body,
    ),
  );
  // Cơ sở/quản trị không phải người nhận.
  for (const aud of ["provider", "admin"])
    assert.throws(
      () => build("booking.reminder", bookingParams(aud)),
      /invalid_param:audience/,
    );
  assert.equal(isTestOnlyType("booking.reminder"), false);
  assert.ok("booking.reminder".length <= 50);
  // Khóa lạ vẫn bị từ chối (số điện thoại là ngoại lệ DUY NHẤT của `providerPhone`).
  for (const forbidden of [
    "note",
    "notes",
    "cancelReason",
    "reason",
    "phone",
    "email",
    "customerName",
    "healthNotes",
  ]) {
    assert.throws(
      () =>
        build("booking.reminder", {
          ...bookingParams("customer"),
          [forbidden]: "SECRET-NOTE",
        }),
      new RegExp(`param_not_allowed:${forbidden}`),
      forbidden,
    );
  }
  assert.throws(
    () =>
      build("booking.reminder", {
        ...bookingParams("customer"),
        whenText: "15/06 <b>",
      }),
    /invalid_param:whenText/,
  );
  // Loại khác KHÔNG nhận providerPhone.
  assert.throws(
    () =>
      build(
        "booking.confirmed",
        bookingParams("customer", { providerPhone: "0912345678" }),
      ),
    /param_not_allowed:providerPhone/,
  );
});
