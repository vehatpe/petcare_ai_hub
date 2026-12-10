'use strict';
const { T } = require('./db');

/**
 * R2A — Yêu cầu đặt lại mật khẩu (bảng dbo.Password_Resets). CHỈ lưu SHA-256 của token (TokenHash, CHAR(64) -> VARCHAR).
 * Mọi hàm nhận `tx` (transaction đã mở) và mọi giá trị đi qua tham số có kiểu. Giờ lấy từ `now` do service truyền
 * vào (đồng hồ inject được), không dùng SYSUTCDATETIME() để test và SQL thật cùng một hành vi.
 */
module.exports = () => ({
  /**
   * Phát hành một yêu cầu mới cho user: khóa dòng user (tuần tự hóa các yêu cầu cùng user), đếm số yêu cầu trong 1 giờ qua,
   * nếu chưa chạm trần thì vô hiệu hóa mọi token chưa dùng trước đó rồi chèn dòng mới. Trả { issued }.
   */
  async issue(tx, { userId, tokenHash, expiresAt, now, requestIpHash, maxPerHour }) {
    const locked = await tx.query(
      'SELECT UserId FROM dbo.Users WITH (UPDLOCK, HOLDLOCK) WHERE UserId = @userId',
      { userId: [T.guid, userId] }
    );
    if (!locked.length) return { issued: false };

    const [row] = await tx.query(
      `SELECT COUNT(*) AS n FROM dbo.Password_Resets
       WHERE UserId = @userId AND CreatedAt > DATEADD(HOUR, -1, @now)`,
      { userId: [T.guid, userId], now: [T.dt, now] }
    );
    if (Number(row?.n || 0) >= maxPerHour) return { issued: false };

    await tx.exec(
      'UPDATE dbo.Password_Resets SET UsedAt = @now WHERE UserId = @userId AND UsedAt IS NULL',
      { userId: [T.guid, userId], now: [T.dt, now] }
    );
    // Giữ bảng gọn: bỏ yêu cầu đã hết hạn quá 7 ngày của chính user này (không ảnh hưởng bộ đếm 1 giờ).
    await tx.exec(
      'DELETE FROM dbo.Password_Resets WHERE UserId = @userId AND ExpiresAt < DATEADD(DAY, -7, @now)',
      { userId: [T.guid, userId], now: [T.dt, now] }
    );
    await tx.exec(
      `INSERT INTO dbo.Password_Resets (UserId, TokenHash, ExpiresAt, CreatedAt, RequestIpHash)
       VALUES (@userId, @tokenHash, @expiresAt, @now, @ipHash)`,
      {
        userId: [T.guid, userId],
        tokenHash: [T.vstr(64), tokenHash],
        expiresAt: [T.dt, expiresAt],
        now: [T.dt, now],
        ipHash: [T.vstr(64), requestIpHash || null]
      }
    );
    return { issued: true };
  },

  /**
   * Dùng token: MỘT câu UPDATE có điều kiện (UsedAt IS NULL và chưa hết hạn) nên hai yêu cầu song song chỉ có một
   * câu trúng dòng. Trả { userId } nếu thành công, null nếu token sai/hết hạn/đã dùng.
   */
  async consume(tx, { tokenHash, now }) {
    const rows = await tx.query(
      `UPDATE dbo.Password_Resets SET UsedAt = @now
       OUTPUT inserted.UserId
       WHERE TokenHash = @tokenHash AND UsedAt IS NULL AND ExpiresAt > @now`,
      { tokenHash: [T.vstr(64), tokenHash], now: [T.dt, now] }
    );
    return rows.length ? { userId: String(rows[0].UserId).toLowerCase() } : null;
  },

  /** Vô hiệu hóa mọi token chưa dùng của user (vd. admin vừa đặt mật khẩu tạm). */
  async invalidateOpenForUser(tx, userId, now) {
    await tx.exec(
      'UPDATE dbo.Password_Resets SET UsedAt = @now WHERE UserId = @userId AND UsedAt IS NULL',
      { userId: [T.guid, userId], now: [T.dt, now] }
    );
  }
});
