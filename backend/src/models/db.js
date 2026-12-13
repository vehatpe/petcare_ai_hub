'use strict';
// Thin helper over an mssql ConnectionPool. All values go through parameters - never string concatenation.
const sql = require('mssql');

const T = {
  guid: sql.UniqueIdentifier,
  str: (n) => sql.NVarChar(n),
  vstr: (n) => sql.VarChar(n),
  max: sql.NVarChar(sql.MAX),
  int: sql.Int,
  dec: sql.Decimal(7, 3),
  bool: sql.Bit,
  bit: sql.Bit,
  tinyint: sql.TinyInt,
  ymd: sql.VarChar(10), // dates travel as 'YYYY-MM-DD' strings; SQL does CAST(@x AS DATE)
  dt: sql.DateTime2(3)
};

function bind(request, params) {
  for (const [name, [type, value]] of Object.entries(params || {})) request.input(name, type, value === undefined ? null : value);
  return request;
}

/** runner = pool or transaction; returns { query(sql, params) -> recordset[] , exec -> full result } */
function runner(source) {
  const make = () => (source.request ? source.request() : new sql.Request(source));
  return {
    async query(text, params) {
      const r = await bind(make(), params).query(text);
      return r.recordset || [];
    },
    async exec(text, params) {
      return bind(make(), params).query(text);
    }
  };
}

/**
 * R1: khóa ứng dụng theo bác sĩ (`vet:<vetId>`), Exclusive, giữ tới hết transaction (@LockOwner='Transaction').
 * PHẢI gọi ở ĐẦU transaction, TRƯỚC mọi UPDLOCK trên Bookings (thứ tự khóa nhất quán: bác sĩ -> Bookings).
 * Trả true khi có khóa (mã >= 0); false khi hết hạn 5 giây/bị hủy/deadlock (mã < 0) -> service trả 409 busy_retry.
 */
const VET_LOCK_TIMEOUT_MS = 5000;
async function acquireVetLock(tx, vetId) {
  const rows = await tx.query(
    `DECLARE @res INT;
     EXEC @res = sp_getapplock @Resource = @resource, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = ${VET_LOCK_TIMEOUT_MS};
     SELECT @res AS LockResult;`,
    { resource: [T.str(255), `vet:${String(vetId).toLowerCase()}`] }
  );
  return Number(rows[0]?.LockResult ?? -1) >= 0;
}

const isDeadlock = (e) => !!(e && (e.number === 1205 || e.originalError?.number === 1205));

function createDb(pool) {
  return {
    ...runner(pool),
    async transaction(work) {
      const maxRetries = 2;
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const tx = new sql.Transaction(pool);
        await tx.begin();
        try {
          const result = await work(runner(tx));
          await tx.commit();
          return result;
        } catch (e) {
          try { await tx.rollback(); } catch (_) { /* already rolled back */ }
          if (isDeadlock(e) && attempt < maxRetries) {
            const delayMs = (attempt + 1) * 50 + Math.floor(Math.random() * 25);
            await new Promise((resolve) => setTimeout(resolve, delayMs));
            continue;
          }
          throw e;
        }
      }
    }
  };
}

const lc = (v) => (v === null || v === undefined ? v : String(v).toLowerCase());
const iso = (d) => (d instanceof Date ? d.toISOString() : d);
const isUniqueViolation = (e) => e && (e.number === 2601 || e.number === 2627);

module.exports = { sql, T, createDb, lc, iso, isUniqueViolation, isDeadlock, acquireVetLock, VET_LOCK_TIMEOUT_MS };
