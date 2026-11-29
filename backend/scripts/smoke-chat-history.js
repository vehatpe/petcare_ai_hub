'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const sql = require('mssql');
const { loadConfig } = require('../src/config');
const { createSqlModels } = require('../src/models');
const { createApp } = require('../src/app');

async function getCounts(pool) {
  const r = await pool.request().query(`
    SELECT
      (SELECT COUNT(*) FROM dbo.Users) AS u,
      (SELECT COUNT(*) FROM dbo.Providers) AS p,
      (SELECT COUNT(*) FROM dbo.Services) AS s,
      (SELECT COUNT(*) FROM dbo.Bookings) AS b,
      (SELECT COUNT(*) FROM dbo.ChatSessions) AS cs,
      (SELECT COUNT(*) FROM dbo.Knowledge_Chunks) AS kc
  `);
  return r.recordset[0];
}

function assertOk(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function run() {
  console.log('=== PETCARE AI HUB CHAT HISTORY SMOKE TESTS (REAL SQL SERVER 2022) ===');
  const config = loadConfig({
    ...process.env,
    RAG_REQUIRE_APPROVED: 'false',
    RAG_CACHE_TTL_MS: '0',
    RAG_MIN_SCORE: '0.6',
    CHAT_MAX_SESSIONS: '3',
    CHAT_RETENTION_DAYS: '7'
  });

  const { models, pool: appPool } = await createSqlModels(config.db);
  const pool = await new sql.ConnectionPool({
    server: config.db.server,
    database: config.db.database,
    user: config.db.user,
    password: config.db.password,
    port: config.db.port,
    options: { encrypt: config.db.encrypt, trustServerCertificate: config.db.trustServerCertificate }
  }).connect();

  // Cô lập kho tri thức cho smoke
  const origListChunks = models.knowledge.listChunks.bind(models.knowledge);
  models.knowledge.listChunks = async () => {
    const all = await origListChunks();
    return all.filter((c) => String(c.docSlug || '').startsWith('smoke-chat-'));
  };

  let failGenerate = false;
  const aiCalls = { embed: [], generate: [] };
  const fakeAi = {
    embed: async (text, taskType) => {
      aiCalls.embed.push({ text, taskType });
      if (/nôn/.test(text)) return [1, 0, 0];
      return [0, 1, 0];
    },
    generate: async (args) => {
      aiCalls.generate.push(args);
      if (failGenerate) throw new Error('Simulated Gemini failure');
      return 'Câu trả lời smoke dựa trên tài liệu.';
    }
  };

  const app = createApp({ models, config, ai: fakeAi });
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

  async function req(method, path, { token, body } = {}) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (_) {}
    return { status: res.status, body: json };
  }

  const baseline = await getCounts(pool);
  const createdUserIds = [];
  let petId = null;

  try {
    await models.knowledge.replaceDoc(
      { docSlug: 'smoke-chat-non', docTitle: 'Smoke Nôn và bỏ ăn', reviewStatus: 'approved' },
      [{ chunkIndex: 0, content: 'Nôn nhiều lần cần gặp bác sĩ thú y.', embedding: [1, 0, 0] }]
    );

    const suffix = Date.now();
    const reg1 = await req('POST', '/auth/register', {
      body: { role: 'customer', fullName: 'Smoke Chat 1', email: `smoke_chat1_${suffix}@test.local`, phone: `09${String(suffix).slice(-8)}`, password: 'Password123!' }
    });
    assertOk(reg1.status === 201, `Register 1 failed: ${reg1.status}`);
    createdUserIds.push(reg1.body.data.user.id);
    const t1 = reg1.body.data.token;

    const reg2 = await req('POST', '/auth/register', {
      body: { role: 'customer', fullName: 'Smoke Chat 2', email: `smoke_chat2_${suffix}@test.local`, phone: `08${String(suffix).slice(-8)}`, password: 'Password123!' }
    });
    assertOk(reg2.status === 201, `Register 2 failed: ${reg2.status}`);
    createdUserIds.push(reg2.body.data.user.id);
    const t2 = reg2.body.data.token;

    const petRes = await req('POST', '/pets', { token: t1, body: { name: 'Smoke Miu', species: 'cat', sex: 'female', birthDate: '2024-01-15' } });
    assertOk(petRes.status === 201, `Create pet failed: ${petRes.status}`);
    petId = petRes.body.data.id;

    // 2 lượt cùng phiên
    const c1 = await req('POST', '/ai/chat', { token: t1, body: { message: 'Bé nôn 2 lần?', petId } });
    assertOk(c1.status === 200 && c1.body.data.sessionId, 'Turn 1 failed');
    const sid = c1.body.data.sessionId;

    const c2 = await req('POST', '/ai/chat', { token: t1, body: { sessionId: sid, message: 'còn nên làm gì?' } });
    assertOk(c2.status === 200 && c2.body.data.sessionId === sid, 'Turn 2 failed');
    assertOk(aiCalls.embed[1].text.includes('Bé nôn 2 lần?') && aiCalls.embed[1].text.includes('còn nên làm gì?'), 'Retrieval query not combined');
    assertOk(aiCalls.generate[1].user.includes('<lich_su>'), 'Missing <lich_su> in turn 2');

    const msgRows = await pool.request()
      .input('sid', sql.UniqueIdentifier, sid)
      .query('SELECT MessageId, Role FROM dbo.ChatMessages WHERE SessionId = @sid ORDER BY MessageId ASC');
    assertOk(msgRows.recordset.length === 4, `Expected 4 messages in SQL, got ${msgRows.recordset.length}`);
    assertOk(msgRows.recordset[0].Role === 'user' && msgRows.recordset[1].Role === 'assistant', 'Message order mismatch');

    const list1 = await req('GET', '/ai/sessions', { token: t1 });
    assertOk(list1.status === 200 && list1.body.data.length === 1, 'GET /ai/sessions mismatch');
    const msgs1 = await req('GET', `/ai/sessions/${sid}/messages`, { token: t1 });
    assertOk(msgs1.status === 200 && msgs1.body.data.length === 4, 'GET messages mismatch');

    // Cô lập giữa 2 user
    assertOk((await req('GET', `/ai/sessions/${sid}/messages`, { token: t2 })).status === 404, 'User 2 GET should be 404');
    assertOk((await req('DELETE', `/ai/sessions/${sid}`, { token: t2 })).status === 404, 'User 2 DELETE should be 404');
    assertOk((await req('POST', '/ai/chat', { token: t2, body: { sessionId: sid, message: 'Hỏi ké' } })).status === 404, 'User 2 POST should be 404');

    // Lỗi generate -> 503 và không tạo hàng mới
    failGenerate = true;
    const errRes = await req('POST', '/ai/chat', { token: t1, body: { message: 'Bé nôn tiếp?' } });
    assertOk(errRes.status === 503, `Expected 503 on generate failure, got ${errRes.status}`);
    failGenerate = false;

    // Vượt trần 3 phiên
    const s2 = (await req('POST', '/ai/chat', { token: t1, body: { message: 'Phiên 2 nôn' } })).body.data.sessionId;
    const s3 = (await req('POST', '/ai/chat', { token: t1, body: { message: 'Phiên 3 nôn' } })).body.data.sessionId;
    const s4 = (await req('POST', '/ai/chat', { token: t1, body: { message: 'Phiên 4 nôn' } })).body.data.sessionId;
    const afterCap = await req('GET', '/ai/sessions', { token: t1 });
    assertOk(afterCap.body.data.length === 3, `Expected 3 sessions after cap, got ${afterCap.body.data.length}`);
    assertOk(!afterCap.body.data.some((x) => x.id === sid), 'Oldest session should be pruned');

    // Quá hạn 10 ngày -> bị xóa khi tạo phiên mới
    await pool.request()
      .input('sid', sql.UniqueIdentifier, s2)
      .query('UPDATE dbo.ChatSessions SET UpdatedAt = DATEADD(day, -10, SYSUTCDATETIME()) WHERE SessionId = @sid');
    const s5 = (await req('POST', '/ai/chat', { token: t1, body: { message: 'Phiên 5 nôn', petId } })).body.data.sessionId;
    const afterExpire = await req('GET', '/ai/sessions', { token: t1 });
    assertOk(!afterExpire.body.data.some((x) => x.id === s2), 'Expired session should be pruned');
    assertOk(afterExpire.body.data.some((x) => x.id === s5), 'New session s5 should exist');

    // Xóa thú cưng -> PetId thành NULL, phiên vẫn đọc được
    assertOk((await req('DELETE', `/pets/${petId}`, { token: t1 })).status === 200, 'Delete pet failed');
    petId = null;
    const petCheck = await pool.request()
      .input('sid', sql.UniqueIdentifier, s5)
      .query('SELECT PetId FROM dbo.ChatSessions WHERE SessionId = @sid');
    assertOk(petCheck.recordset[0].PetId === null, 'PetId should be NULL after pet delete');

    // Xóa phiên -> cascade xóa tin nhắn
    assertOk((await req('DELETE', `/ai/sessions/${s3}`, { token: t1 })).status === 200, 'Delete session failed');
    const msgLeft = await pool.request()
      .input('sid', sql.UniqueIdentifier, s3)
      .query('SELECT COUNT(*) AS c FROM dbo.ChatMessages WHERE SessionId = @sid');
    assertOk(msgLeft.recordset[0].c === 0, 'Cascade delete messages failed');

    // CHECK constraints
    let checkRoleFailed = false;
    try {
      await pool.request()
        .input('sid', sql.UniqueIdentifier, s4)
        .query(`INSERT INTO dbo.ChatMessages (SessionId, Role, Content, Grounded) VALUES (@sid, 'x', N'test', 1)`);
    } catch (_) { checkRoleFailed = true; }
    assertOk(checkRoleFailed, 'CK_ChatMessages_Role did not reject Role=x');

    let checkShapeFailed = false;
    try {
      await pool.request()
        .input('sid', sql.UniqueIdentifier, s4)
        .query(`INSERT INTO dbo.ChatMessages (SessionId, Role, Content, Grounded) VALUES (@sid, 'assistant', N'test', NULL)`);
    } catch (_) { checkShapeFailed = true; }
    assertOk(checkShapeFailed, 'CK_ChatMessages_Shape did not reject assistant with Grounded=NULL');

    console.log('All chat history SQL Server smoke checks passed.');
  } finally {
    let cleanupFailed = false;
    try {
      for (const uid of createdUserIds) {
        await pool.request().input('uid', sql.UniqueIdentifier, uid).query('DELETE FROM dbo.ChatSessions WHERE UserId = @uid');
        await pool.request().input('uid', sql.UniqueIdentifier, uid).query('DELETE FROM dbo.AuditLog WHERE ActorUserId = @uid');
      }
      if (petId) {
        await pool.request().input('id', sql.UniqueIdentifier, petId).query('DELETE FROM dbo.Pets WHERE PetId = @id');
      }
      await pool.request().query(`DELETE FROM dbo.Knowledge_Chunks WHERE DocSlug LIKE 'smoke-chat-%'`);
      for (const uid of createdUserIds) {
        await pool.request().input('uid', sql.UniqueIdentifier, uid).query('DELETE FROM dbo.Users WHERE UserId = @uid');
      }
      const after = await getCounts(pool);
      if (
        after.u !== baseline.u ||
        after.p !== baseline.p ||
        after.s !== baseline.s ||
        after.b !== baseline.b ||
        after.cs !== baseline.cs ||
        after.kc !== baseline.kc
      ) {
        console.error('BASELINE MISMATCH:', { baseline, after });
        cleanupFailed = true;
      }
    } catch (cleanErr) {
      console.error('CLEANUP ERROR:', cleanErr);
      cleanupFailed = true;
    }

    await new Promise((r) => server.close(r));
    await pool.close();
    await appPool.close();
    if (cleanupFailed) process.exit(1);
  }
  console.log('=== CHAT HISTORY SMOKE TESTS PASSED ===');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
