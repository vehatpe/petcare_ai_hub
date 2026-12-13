"use strict";
/**
 * Dọn dữ liệu rác do các script smoke để lại trên SQL Server.
 * Mặc định CHỈ LIỆT KÊ (dry-run). Truyền `--yes` để thực sự xóa trong transaction.
 * Không chạm tài khoản seed/mẫu (IsSample = 1 hoặc admin mặc định).
 */
require("dotenv").config({
  path: require("path").join(__dirname, "..", ".env"),
});

const sql = require("mssql");
const { loadConfig } = require("../src/config");

const USER_WHERE = `
  (
    Email LIKE '%smoke%'
    OR Email LIKE '%-iv-%'
    OR Email LIKE '%-vl-%'
    OR Email LIKE '%-vs-%'
    OR Email LIKE '%-bt-%'
  )
  AND Email NOT IN ('admin@petcare.vn', 'admin@petcare.local')
`;

const PROVIDER_WHERE = `
  (
    ProviderId LIKE '%smoke%'
    OR Name LIKE N'%Smoke%'
    OR ProviderId LIKE 'PV_IV_%'
    OR ProviderId LIKE 'PV_VL_%'
    OR ProviderId LIKE 'PV_VS_%'
    OR ProviderId LIKE 'PV_BT_%'
  )
  AND ISNULL(IsSample, 0) = 0
`;

async function run() {
  const apply = process.argv.includes("--yes");
  const config = loadConfig();
  const pool = await sql.connect(config.db);

  try {
    const usersRes = await pool.request().query(`
      SELECT UserId, Email, Role, ProviderId, Status
      FROM dbo.Users
      WHERE ${USER_WHERE}
      ORDER BY Email
    `);
    const providersRes = await pool.request().query(`
      SELECT ProviderId, Name, IsActive
      FROM dbo.Providers
      WHERE ${PROVIDER_WHERE}
         OR (ParentProviderId IN (SELECT ProviderId FROM dbo.Providers WHERE ${PROVIDER_WHERE}) AND ISNULL(IsSample, 0) = 0)
      ORDER BY ProviderId
    `);

    const users = usersRes.recordset;
    const providers = providersRes.recordset;

    console.log(
      `Tìm thấy ${users.length} tài khoản smoke và ${providers.length} cơ sở smoke:`,
    );
    for (const u of users) {
      console.log(
        `  [User] ${u.UserId} | ${u.Email} | role=${u.Role} | provider=${u.ProviderId || "NULL"} | status=${u.Status}`,
      );
    }
    for (const p of providers) {
      console.log(
        `  [Provider] ${p.ProviderId} | ${p.Name} | active=${p.IsActive}`,
      );
    }

    if (users.length === 0 && providers.length === 0) {
      console.log("Không có dữ liệu rác cần dọn.");
      return;
    }

    if (!apply) {
      console.log("\nChế độ xem trước (dry-run). Chạy lại với `--yes` để xóa.");
      return;
    }

    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      const q = (text, params = {}) => {
        const req = new sql.Request(tx);
        for (const [k, [t, v]] of Object.entries(params)) req.input(k, t, v);
        return req.query(text);
      };

      const userIds = users.map((u) => u.UserId);
      const providerIds = providers.map((p) => p.ProviderId);

      for (const uid of userIds) {
        await q(
          "DELETE FROM dbo.AuditLog WHERE ActorUserId = @u OR TargetId = @t",
          {
            u: [sql.UniqueIdentifier, uid],
            t: [sql.VarChar(50), uid],
          },
        );
        await q("DELETE FROM dbo.Booking_Transfers WHERE ActorUserId = @u", {
          u: [sql.UniqueIdentifier, uid],
        });
        await q("DELETE FROM dbo.Reviews WHERE UserId = @u", {
          u: [sql.UniqueIdentifier, uid],
        });
        await q(
          "DELETE FROM dbo.Bookings WHERE UserId = @u OR VetId = @u OR PreferredVetId = @u",
          {
            u: [sql.UniqueIdentifier, uid],
          },
        );
        await q("DELETE FROM dbo.Pets WHERE OwnerId = @u", {
          u: [sql.UniqueIdentifier, uid],
        });
        await q("DELETE FROM dbo.ChatSessions WHERE UserId = @u", {
          u: [sql.UniqueIdentifier, uid],
        });
        await q(
          "DELETE FROM dbo.Vet_AbsenceSlots WHERE AbsenceId IN (SELECT AbsenceId FROM dbo.Vet_Absences WHERE VetId = @u)",
          {
            u: [sql.UniqueIdentifier, uid],
          },
        );
        await q("DELETE FROM dbo.Vet_Absences WHERE VetId = @u", {
          u: [sql.UniqueIdentifier, uid],
        });
        await q("DELETE FROM dbo.Vet_Schedules WHERE VetId = @u", {
          u: [sql.UniqueIdentifier, uid],
        });
        await q("DELETE FROM dbo.Notifications WHERE UserId = @u", {
          u: [sql.UniqueIdentifier, uid],
        }); // thông báo (cũng tự CASCADE khi xóa user)
        await q("DELETE FROM dbo.Vet_Documents WHERE VetId = @u", {
          u: [sql.UniqueIdentifier, uid],
        });
        await q("DELETE FROM dbo.Vet_Facilities WHERE VetId = @u", {
          u: [sql.UniqueIdentifier, uid],
        });
        await q(
          "UPDATE dbo.Vet_Facilities SET DecidedBy = NULL WHERE DecidedBy = @u",
          { u: [sql.UniqueIdentifier, uid] },
        );
        await q(
          "IF OBJECT_ID('dbo.KnowledgeChunks', 'U') IS NOT NULL UPDATE dbo.KnowledgeChunks SET ReviewedBy = NULL WHERE ReviewedBy = @u",
          { u: [sql.UniqueIdentifier, uid] },
        );
      }

      for (const pid of providerIds) {
        await q("DELETE FROM dbo.Vet_Schedules WHERE ProviderId = @p", {
          p: [sql.VarChar(50), pid],
        });
        await q("DELETE FROM dbo.Vet_Facilities WHERE ProviderId = @p", {
          p: [sql.VarChar(50), pid],
        });
        await q("DELETE FROM dbo.Bookings WHERE ProviderId = @p", {
          p: [sql.VarChar(50), pid],
        });
        await q("DELETE FROM dbo.Services WHERE ProviderId = @p", {
          p: [sql.VarChar(50), pid],
        });
        await q(
          "UPDATE dbo.Providers SET ParentProviderId = NULL WHERE ParentProviderId = @p",
          { p: [sql.VarChar(50), pid] },
        );
      }
      await q("DELETE FROM dbo.Services WHERE ServiceId LIKE '%smoke%'");

      for (const uid of userIds) {
        await q(
          "UPDATE dbo.Users SET ApprovedBy = NULL WHERE ApprovedBy = @u",
          { u: [sql.UniqueIdentifier, uid] },
        );
      }
      for (const uid of userIds) {
        await q("DELETE FROM dbo.Users WHERE UserId = @u", {
          u: [sql.UniqueIdentifier, uid],
        });
      }
      for (const pid of providerIds) {
        await q("DELETE FROM dbo.Providers WHERE ProviderId = @p", {
          p: [sql.VarChar(50), pid],
        });
      }

      await tx.commit();
      console.log(
        `\nĐã xóa xong ${users.length} tài khoản và ${providers.length} cơ sở smoke.`,
      );
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  } finally {
    await pool.close();
  }
}

run().catch((err) => {
  console.error("[CLEANUP LEFTOVERS ERROR]", err.message);
  process.exitCode = 1;
});
