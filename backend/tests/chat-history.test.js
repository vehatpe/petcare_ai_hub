'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestApp } = require('./helpers/harness');
const { loadConfig } = require('../src/config');
const { DISCLAIMER, SYSTEM_PROMPT, buildUserPrompt, trimHistory } = require('../src/utils/rag-prompts');

function createFakeAi({ onEmbed, onGenerate } = {}) {
  const calls = { embed: [], generate: [] };
  return {
    calls,
    embed: async (text, taskType) => {
      calls.embed.push({ text, taskType });
      if (onEmbed) return onEmbed(text, taskType);
      if (/nôn/.test(text)) return [1, 0, 0];
      if (/tiêm/.test(text)) return [0, 1, 0];
      return [0, 0, 1];
    },
    generate: async (args) => {
      calls.generate.push(args);
      if (onGenerate) return onGenerate(args);
      return 'Câu trả lời dựa trên tài liệu.';
    }
  };
}

async function seedKnowledge(app) {
  await app.models.knowledge.replaceDoc(
    { docSlug: 'non-mua', docTitle: 'Nôn và bỏ ăn', reviewStatus: 'approved' },
    [{ chunkIndex: 0, content: 'Nôn nhiều lần cần gặp bác sĩ thú y.', embedding: [1, 0, 0] }]
  );
  await app.models.knowledge.replaceDoc(
    { docSlug: 'tiem-chung', docTitle: 'Lịch tiêm chủng', reviewStatus: 'approved' },
    [{ chunkIndex: 0, content: 'Tiêm nhắc hằng năm.', embedding: [0, 1, 0] }]
  );
}

test('trimHistory: giới hạn số cặp, cắt câu trả lời > 600 ký tự, bỏ cặp cũ khi vượt maxChars', () => {
  const eight = Array.from({ length: 8 }, (_, i) => ({
    question: `Q${i + 1}`,
    answer: `A${i + 1}`
  }));
  const trimmed6 = trimHistory(eight, { maxTurns: 6, maxChars: 4000, answerMaxChars: 600 });
  assert.equal(trimmed6.length, 6);
  assert.equal(trimmed6[0].question, 'Q3');
  assert.equal(trimmed6[5].question, 'Q8');

  const longAns = [{ question: 'Hỏi', answer: 'x'.repeat(700) }];
  const cut = trimHistory(longAns, { maxTurns: 6, maxChars: 4000, answerMaxChars: 600 });
  assert.equal(cut[0].answer.length, 600);

  const overChars = [
    { question: 'Q1', answer: 'a'.repeat(30) },
    { question: 'Q2', answer: 'b'.repeat(30) },
    { question: 'Q3', answer: 'c'.repeat(20) }
  ];
  const capped = trimHistory(overChars, { maxTurns: 6, maxChars: 50, answerMaxChars: 600 });
  assert.equal(capped.length, 1);
  assert.equal(capped[0].question, 'Q3');

  assert.deepEqual(trimHistory(eight, { maxTurns: 0, maxChars: 4000 }), []);
});

test('buildUserPrompt: giữ nguyên khi không có history và chèn <lich_su> khi có history', () => {
  const excerpts = [{ docTitle: 'Tài liệu A', content: 'Nội dung A' }];
  const withoutHistory = buildUserPrompt({ message: 'Hỏi?', petContext: null, excerpts });
  assert.equal(withoutHistory, 'ĐOẠN TÀI LIỆU:\n[1] (Tài liệu A)\nNội dung A\n\n<cau_hoi>\nHỏi?\n</cau_hoi>');

  const withHistory = buildUserPrompt({
    message: 'Hỏi tiếp?',
    petContext: 'Tên: Miu',
    excerpts,
    history: [{ question: 'Hỏi 1', answer: 'Đáp 1' }]
  });
  assert.ok(withHistory.includes('<lich_su>\nNgười dùng: Hỏi 1\nTrợ lý: Đáp 1\n</lich_su>'));
  assert.ok(withHistory.indexOf('<lich_su>') < withHistory.indexOf('<ho_so_thu_cung>'));
  assert.ok(SYSTEM_PROMPT.includes('<lich_su>'));
});

test('chat history: tạo phiên mới, nối tiếp truy hồi + <lich_su>, và giữ hành vi cũ khi không có sessionId', async () => {
  const ai = createFakeAi({
    onGenerate: () => 'A'.repeat(650)
  });
  let nowMs = Date.UTC(2026, 5, 1, 10, 0, 0);
  const app = await startTestApp({ ai, clock: () => new Date((nowMs += 1000)) });
  try {
    await seedKnowledge(app);
    const { token } = await app.registerAndLogin({ email: 'c1@test.local' });

    const longQuestion = 'Bé mèo nhà mình   bị nôn hai lần từ sáng nay, không biết có sao không ạ?';
    const r1 = await app.req('POST', '/ai/chat', { token, body: { message: longQuestion } });
    assert.equal(r1.status, 200);
    assert.ok(r1.body.data.sessionId);
    assert.ok(r1.body.data.messageId);
    assert.equal(r1.body.data.sessionTitle.length, 60);
    assert.ok(r1.body.data.sessionTitle.endsWith('…'));
    assert.equal(r1.body.data.disclaimer, DISCLAIMER);
    assert.equal(r1.body.data.grounded, true);
    assert.equal(ai.calls.embed[0].text, longQuestion.replace(/\s+/g, ' ').trim());

    const sid = r1.body.data.sessionId;
    const r2 = await app.req('POST', '/ai/chat', { token, body: { sessionId: sid, message: 'còn nên làm gì?' } });
    assert.equal(r2.status, 200);
    assert.equal(r2.body.data.sessionId, sid);
    assert.ok(ai.calls.embed[1].text.includes('bị nôn hai lần'));
    assert.ok(ai.calls.embed[1].text.includes('còn nên làm gì?'));
    assert.ok(ai.calls.generate[1].user.includes('<lich_su>'));
    assert.ok(ai.calls.generate[1].user.includes('A'.repeat(600)));
    assert.ok(!ai.calls.generate[1].user.includes('A'.repeat(601)));

    const listRes = await app.req('GET', '/ai/sessions', { token });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.data.length, 1);
    assert.equal(listRes.body.data[0].messageCount, 4);

    const msgRes = await app.req('GET', `/ai/sessions/${sid}/messages`, { token });
    assert.equal(msgRes.status, 200);
    assert.equal(msgRes.body.data.length, 4);
    assert.equal(msgRes.body.data[0].role, 'user');
    assert.equal(msgRes.body.data[1].role, 'assistant');
    assert.equal(msgRes.body.data[1].grounded, true);
    assert.ok(!msgRes.body.data[1].content.includes(DISCLAIMER));
    // Việc 0 S27: listMessages thêm disclaimer cho tin assistant, không có ở tin user
    assert.equal(msgRes.body.data[1].disclaimer, DISCLAIMER);
    assert.equal(msgRes.body.data[0].disclaimer, undefined);

    // Phiên mới không kèm sessionId -> embed chỉ nhận đúng câu hỏi mới
    const rNew = await app.req('POST', '/ai/chat', { token, body: { message: 'Hỏi riêng lẻ' } });
    assert.equal(rNew.status, 200);
    assert.notEqual(rNew.body.data.sessionId, sid);
    assert.equal(ai.calls.embed[2].text, 'Hỏi riêng lẻ');

    // Không ghi nội dung chat vào AuditLog
    const auditDump = JSON.stringify(app.models._state.auditLogs);
    assert.ok(!auditDump.includes('bị nôn hai lần'));
    assert.ok(!auditDump.includes('còn nên làm gì?'));
  } finally {
    await app.close();
  }
});

test('chat history: lỗi AI trả 503 không tạo phiên; lỗi lưu rollback không để phiên mồ côi', async () => {
  let failEmbed = true;
  const ai = createFakeAi({
    onEmbed: async () => {
      if (failEmbed) throw new Error('Gemini down');
      return [1, 0, 0];
    }
  });
  const app = await startTestApp({ ai });
  try {
    await seedKnowledge(app);
    const { token } = await app.registerAndLogin({ email: 'err@test.local' });

    const rErr = await app.req('POST', '/ai/chat', { token, body: { message: 'Bé nôn?' } });
    assert.equal(rErr.status, 503);
    assert.equal(app.models._state.chatSessions.length, 0);
    assert.equal(app.models._state.chatMessages.length, 0);

    failEmbed = false;
    const origInsert = app.models.chat.insertMessages;
    app.models.chat.insertMessages = async () => { throw new Error('DB write failed'); };
    const rDbErr = await app.req('POST', '/ai/chat', { token, body: { message: 'Bé nôn?' } });
    assert.equal(rDbErr.status, 500);
    assert.equal(app.models._state.chatSessions.length, 0);
    assert.equal(app.models._state.chatMessages.length, 0);
    app.models.chat.insertMessages = origInsert;
  } finally {
    await app.close();
  }
});

test('chat history: grounded=false vẫn lưu nhưng không đưa vào lịch sử gửi AI lượt sau', async () => {
  const ai = createFakeAi();
  const app = await startTestApp({ ai });
  try {
    await seedKnowledge(app);
    const { token } = await app.registerAndLogin({ email: 'ungrounded@test.local' });

    const r1 = await app.req('POST', '/ai/chat', { token, body: { message: 'Cá vàng bơi ngửa?' } });
    assert.equal(r1.status, 200);
    assert.equal(r1.body.data.grounded, false);
    const sid = r1.body.data.sessionId;

    const r2 = await app.req('POST', '/ai/chat', { token, body: { sessionId: sid, message: 'Bé nôn?' } });
    assert.equal(r2.status, 200);
    assert.equal(r2.body.data.grounded, true);
    assert.ok(!ai.calls.generate[0].user.includes('<lich_su>'));
  } finally {
    await app.close();
  }
});

test('chat history: phân quyền 401/403/404/422 và cô lập giữa các user', async () => {
  const ai = createFakeAi();
  const app = await startTestApp({ ai });
  try {
    await seedKnowledge(app);
    const uA = await app.registerAndLogin({ email: 'a@test.local' });
    const uB = await app.registerAndLogin({ email: 'b@test.local' });
    const vet = await app.registerAndLogin({ email: 'vet@test.local', role: 'vet' });

    const rA = await app.req('POST', '/ai/chat', { token: uA.token, body: { message: 'Bé nôn?' } });
    assert.equal(rA.status, 200);
    const sidA = rA.body.data.sessionId;

    const embedCountBefore = ai.calls.embed.length;
    assert.equal((await app.req('GET', '/ai/sessions')).status, 401);
    assert.equal((await app.req('GET', '/ai/sessions', { token: vet.token })).status, 403);
    assert.equal((await app.req('GET', `/ai/sessions/${sidA}/messages`, { token: uB.token })).status, 404);
    assert.equal((await app.req('DELETE', `/ai/sessions/${sidA}`, { token: uB.token })).status, 404);
    assert.equal((await app.req('POST', '/ai/chat', { token: uB.token, body: { sessionId: sidA, message: 'Hỏi ké' } })).status, 404);
    assert.equal(ai.calls.embed.length, embedCountBefore);

    const listB = await app.req('GET', '/ai/sessions', { token: uB.token });
    assert.equal(listB.status, 200);
    assert.equal(listB.body.data.length, 0);

    assert.equal((await app.req('GET', '/ai/sessions/not-a-uuid/messages', { token: uA.token })).status, 404);
    assert.equal((await app.req('POST', '/ai/chat', { token: uA.token, body: { sessionId: 'not-a-uuid', message: 'Hỏi' } })).status, 422);
  } finally {
    await app.close();
  }
});

test('chat history: phân trang phiên & tin nhắn (trang 1 = mới nhất, cũ->mới trong trang)', async () => {
  let nowMs = Date.UTC(2026, 5, 1, 10, 0, 0);
  const ai = createFakeAi();
  const app = await startTestApp({ ai, clock: () => new Date((nowMs += 1000)) });
  try {
    await seedKnowledge(app);
    const { token } = await app.registerAndLogin({ email: 'page@test.local' });

    const s1 = (await app.req('POST', '/ai/chat', { token, body: { message: 'Phiên 1 - nôn' } })).body.data.sessionId;
    await app.req('POST', '/ai/chat', { token, body: { message: 'Phiên 2 - nôn' } });
    await app.req('POST', '/ai/chat', { token, body: { message: 'Phiên 3 - nôn' } });

    const p1 = await app.req('GET', '/ai/sessions?page=1&limit=2', { token });
    assert.equal(p1.status, 200);
    assert.equal(p1.body.data.length, 2);
    assert.equal(p1.body.meta.total, 3);
    assert.equal(p1.body.meta.totalPages, 2);

    await app.req('POST', '/ai/chat', { token, body: { sessionId: s1, message: 'Lượt 2 - nôn' } });
    const m1 = await app.req('GET', `/ai/sessions/${s1}/messages?page=1&limit=2`, { token });
    assert.equal(m1.status, 200);
    assert.equal(m1.body.data.length, 2);
    assert.equal(m1.body.data[0].role, 'user');
    assert.equal(m1.body.data[0].content, 'Lượt 2 - nôn');
    assert.equal(m1.body.data[1].role, 'assistant');

    const m2 = await app.req('GET', `/ai/sessions/${s1}/messages?page=2&limit=2`, { token });
    assert.equal(m2.status, 200);
    assert.equal(m2.body.data[0].content, 'Phiên 1 - nôn');

    assert.equal((await app.req('GET', '/ai/sessions?page=0', { token })).status, 422);
  } finally {
    await app.close();
  }
});

test('chat history: trần số phiên, thời hạn lưu, xóa phiên và xóa thú cưng', async () => {
  let nowMs = Date.UTC(2026, 5, 1, 10, 0, 0);
  const ai = createFakeAi();
  const app = await startTestApp({
    ai,
    clock: () => new Date((nowMs += 1000)),
    config: { chat: { maxSessions: 3, retentionDays: 7, historyTurns: 6, historyMaxChars: 4000 } }
  });
  try {
    await seedKnowledge(app);
    const { token } = await app.registerAndLogin({ email: 'prune@test.local' });
    const petRes = await app.req('POST', '/pets', { token, body: app.validPet({ name: 'Bông' }) });
    const petId = petRes.body.data.id;

    const s1 = (await app.req('POST', '/ai/chat', { token, body: { message: 'P1 nôn', petId } })).body.data.sessionId;
    const s2 = (await app.req('POST', '/ai/chat', { token, body: { message: 'P2 nôn' } })).body.data.sessionId;
    const s3 = (await app.req('POST', '/ai/chat', { token, body: { message: 'P3 nôn' } })).body.data.sessionId;
    const s4 = (await app.req('POST', '/ai/chat', { token, body: { message: 'P4 nôn' } })).body.data.sessionId;

    const listAfterCap = await app.req('GET', '/ai/sessions', { token });
    assert.equal(listAfterCap.body.data.length, 3);
    assert.ok(!listAfterCap.body.data.some((x) => x.id === s1));
    assert.ok(listAfterCap.body.data.some((x) => x.id === s4));

    // Chỉnh s2 quá hạn 10 ngày -> tạo s5 sẽ dọn s2
    const s2Row = app.models._state.chatSessions.find((x) => x.id === s2);
    s2Row.updatedAt = new Date(nowMs - 10 * 24 * 60 * 60 * 1000).toISOString();
    const s5 = (await app.req('POST', '/ai/chat', { token, body: { message: 'P5 nôn', petId } })).body.data.sessionId;

    const listAfterExpire = await app.req('GET', '/ai/sessions', { token });
    assert.ok(!listAfterExpire.body.data.some((x) => x.id === s2));
    assert.ok(listAfterExpire.body.data.some((x) => x.id === s3));
    assert.ok(listAfterExpire.body.data.some((x) => x.id === s5));

    // Xóa thú cưng -> phiên s5 vẫn còn, petId/petName thành null
    assert.equal((await app.req('DELETE', `/pets/${petId}`, { token })).status, 200);
    const listAfterPetDel = await app.req('GET', '/ai/sessions', { token });
    const s5Item = listAfterPetDel.body.data.find((x) => x.id === s5);
    assert.equal(s5Item.petId, null);
    assert.equal(s5Item.petName, null);

    // Xóa phiên s3 -> 200, GET/DELETE lại -> 404
    const delRes = await app.req('DELETE', `/ai/sessions/${s3}`, { token });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.body.data.deleted, true);
    assert.equal((await app.req('GET', `/ai/sessions/${s3}/messages`, { token })).status, 404);
    assert.equal((await app.req('DELETE', `/ai/sessions/${s3}`, { token })).status, 404);
  } finally {
    await app.close();
  }
});

test('config chat: báo lỗi khi CHAT_MAX_SESSIONS hoặc CHAT_HISTORY_TURNS ngoài biên', () => {
  assert.throws(() => loadConfig({ CHAT_MAX_SESSIONS: '0' }), /CHAT_MAX_SESSIONS/);
  assert.throws(() => loadConfig({ CHAT_HISTORY_TURNS: '11' }), /CHAT_HISTORY_TURNS/);
});
