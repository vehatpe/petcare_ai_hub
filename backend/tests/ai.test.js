'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestApp } = require('./helpers/harness');
const { DISCLAIMER } = require('../src/utils/rag-prompts');
const { createGeminiClient } = require('../src/services/gemini-client');

const DISC = 'AI chỉ đóng vai trò tư vấn & sàng lọc ban đầu, không thay thế chẩn đoán lâm sàng của Bác sĩ thú y chuyên môn.';

function fakeAi({ onGenerate } = {}) {
  const calls = { embed: [], generate: [] };
  return {
    calls,
    // vectors: question about "nôn" -> [1,0,0]; about "tiêm" -> [0,1,0]; anything else -> [0,0,1]
    embed: async (text, taskType) => {
      calls.embed.push({ text, taskType });
      if (/nôn/.test(text)) return [1, 0, 0];
      if (/tiêm/.test(text)) return [0, 1, 0];
      return [0, 0, 1];
    },
    generate: async (args) => { calls.generate.push(args); return onGenerate ? onGenerate(args) : 'Câu trả lời dựa trên tài liệu.'; }
  };
}

async function seedChunks(app) {
  await app.models.knowledge.replaceDoc({ docSlug: 'nonm', docTitle: 'Nôn và bỏ ăn', reviewStatus: 'pending-veterinary-review' },
    [{ chunkIndex: 0, content: 'Nôn nhiều lần cần gặp bác sĩ thú y.', embedding: [1, 0, 0] }, { chunkIndex: 1, content: 'Theo dõi nướu.', embedding: [0.9, 0.1, 0] }]);
  await app.models.knowledge.replaceDoc({ docSlug: 'tiem', docTitle: 'Lịch tiêm chủng', reviewStatus: 'pending-veterinary-review' },
    [{ chunkIndex: 0, content: 'Tiêm nhắc hằng năm.', embedding: [0, 1, 0] }]);
}

test('AI chat', async (t) => {
  const ai = fakeAi();
  const app = await startTestApp({ ai });
  t.after(app.close);
  const { call } = app;
  const { token } = await app.registerCustomer();
  await seedChunks(app);

  await t.test('disclaimer constant matches contract text', () => assert.equal(DISCLAIMER, DISC));

  await t.test('grounded answer: sources are real titles, pet context from DB, retrieval before generate', async () => {
    const pet = await app.createPet(token, { name: 'Bơ', breed: 'Corgi', birthDate: '2024-03-10', weightKg: 11.5, conditions: 'dị ứng gà' });
    const r = await call('POST', '/ai/chat', { token, body: { message: 'Bé nôn 2 lần hôm nay', petId: pet.id } });
    assert.equal(r.status, 200);
    assert.equal(r.data.grounded, true);
    assert.equal(r.data.text, 'Câu trả lời dựa trên tài liệu.');
    assert.equal(r.data.disclaimer, DISC);
    assert.deepEqual(r.data.sources, [{ title: 'Nôn và bỏ ăn' }]);
    const prompt = ai.calls.generate.at(-1);
    assert.match(prompt.system, /Chỉ trả lời dựa trên/);
    assert.match(prompt.user, /Nôn nhiều lần cần gặp bác sĩ/);
    assert.match(prompt.user, /Tên: Bơ/);
    assert.match(prompt.user, /Giống: Corgi/);
    assert.match(prompt.user, /Tuổi: 2 tuổi 3 tháng/);
    assert.match(prompt.user, /11\.5 kg/);
    assert.match(prompt.user, /dị ứng gà/);
    assert.equal(ai.calls.embed.at(-1).taskType, 'RETRIEVAL_QUERY');
  });

  await t.test('only chunks above RAG_MIN_SCORE are passed to the model', async () => {
    await call('POST', '/ai/chat', { token, body: { message: 'lịch tiêm cho chó?' } });
    const prompt = ai.calls.generate.at(-1).user;
    assert.match(prompt, /Tiêm nhắc hằng năm/);
    assert.doesNotMatch(prompt, /Nôn nhiều lần/);
  });

  await t.test('below threshold: grounded=false, server template, no sources, generate NOT called', async () => {
    const before = ai.calls.generate.length;
    const r = await call('POST', '/ai/chat', { token, body: { message: 'Nên đặt tên gì cho bé?' } });
    assert.equal(r.status, 200);
    assert.equal(r.data.grounded, false);
    assert.deepEqual(r.data.sources, []);
    assert.equal(r.data.disclaimer, DISC);
    assert.match(r.data.text, /chưa có tài liệu tham khảo phù hợp/);
    assert.match(r.data.text, /bác sĩ thú y/);
    assert.equal(ai.calls.generate.length, before);
  });

  await t.test('validation: empty / too long message, bad petId', async () => {
    assert.equal((await call('POST', '/ai/chat', { token, body: { message: '   ' } })).status, 422);
    assert.equal((await call('POST', '/ai/chat', { token, body: { message: 'a'.repeat(1001) } })).status, 422);
    assert.equal((await call('POST', '/ai/chat', { token, body: { message: 'hi', petId: 'zzz' } })).status, 422);
    assert.equal((await call('POST', '/ai/chat', { body: { message: 'hi' } })).status, 401);
  });

  await t.test('503 ai_unavailable when generate fails (no fake answer, disclaimer-free error envelope)', async () => {
    const bad = await startTestApp({ ai: fakeAi({ onGenerate: () => { throw new Error('boom: secret detail'); } }) });
    try {
      await seedChunks(bad);
      const u = await bad.registerCustomer();
      const r = await bad.call('POST', '/ai/chat', { token: u.token, body: { message: 'nôn' } });
      assert.equal(r.status, 503); assert.equal(r.body.code, 'ai_unavailable'); assert.equal(r.body.success, false);
      assert.equal(JSON.stringify(r.body).includes('secret detail'), false);
    } finally { await bad.close(); }
  });

  await t.test('503 when embedding fails', async () => {
    const bad = await startTestApp({ ai: { embed: async () => { throw new Error('net'); }, generate: async () => 'x' } });
    try {
      await seedChunks(bad);
      const u = await bad.registerCustomer();
      assert.equal((await bad.call('POST', '/ai/chat', { token: u.token, body: { message: 'nôn' } })).status, 503);
    } finally { await bad.close(); }
  });

  await t.test('503 when there are no knowledge chunks (and the model is never called)', async () => {
    const calls = fakeAi();
    const empty = await startTestApp({ ai: calls });
    try {
      const u = await empty.registerCustomer();
      const r = await empty.call('POST', '/ai/chat', { token: u.token, body: { message: 'nôn' } });
      assert.equal(r.status, 503); assert.equal(r.body.code, 'ai_unavailable');
      assert.equal(calls.calls.embed.length + calls.calls.generate.length, 0);
    } finally { await empty.close(); }
  });

  await t.test('rejected chunks are never retrieved; RAG_REQUIRE_APPROVED filters unreviewed', async () => {
    const strict = await startTestApp({ ai: fakeAi(), env: { RAG_REQUIRE_APPROVED: 'true' } });
    try {
      await seedChunks(strict); // all pending-veterinary-review
      const u = await strict.registerCustomer();
      assert.equal((await strict.call('POST', '/ai/chat', { token: u.token, body: { message: 'nôn' } })).status, 503);
      await strict.models.knowledge.replaceDoc({ docSlug: 'ok', docTitle: 'Đã duyệt', reviewStatus: 'approved' }, [{ chunkIndex: 0, content: 'Nội dung', embedding: [1, 0, 0] }]);
      const r = await strict.call('POST', '/ai/chat', { token: u.token, body: { message: 'nôn' } });
      assert.deepEqual(r.data.sources, [{ title: 'Đã duyệt' }]);
    } finally { await strict.close(); }
  });
});

test('Hybrid (RAG_GENERAL_FALLBACK=true): không có tài liệu khớp thì Gemini trả lời chung có rào chắn', async (t) => {
  const ai = fakeAi({ onGenerate: () => 'Trả lời chung.' });
  const app = await startTestApp({ ai, env: { RAG_GENERAL_FALLBACK: 'true' } });
  t.after(app.close);
  const { token } = await app.registerCustomer();
  await seedChunks(app);

  await t.test('có tài liệu khớp: vẫn dùng RAG + nguồn và prompt Hybrid ưu tiên tài liệu đã duyệt', async () => {
    const r = await app.call('POST', '/ai/chat', { token, body: { message: 'Bé nôn' } });
    assert.equal(r.data.grounded, true);
    assert.deepEqual(r.data.sources, [{ title: 'Nôn và bỏ ăn' }]);
    assert.match(ai.calls.generate.at(-1).system, /chỉ trả lời dựa trên/i);
    assert.match(ai.calls.generate.at(-1).system, /kiến thức chăm sóc thú cưng phổ thông/i);
  });

  await t.test('đổi sang câu hỏi độc lập mới trong cùng phiên cũ: không kéo nhầm tài liệu cũ sang RAG', async () => {
    const r1 = await app.call('POST', '/ai/chat', { token, body: { message: 'Bé nôn nhiều từ sáng' } });
    assert.equal(r1.data.grounded, true);
    const sid = r1.data.sessionId;
    const r2 = await app.call('POST', '/ai/chat', {
      token,
      body: { sessionId: sid, message: 'Cách vệ sinh răng miệng và lấy cao răng cho chó' }
    });
    assert.equal(r2.status, 200);
    assert.equal(r2.data.grounded, false);
    assert.deepEqual(r2.data.sources, []);
    assert.equal(ai.calls.embed.at(-1).text, 'Cách vệ sinh răng miệng và lấy cao răng cho chó');
    assert.match(ai.calls.generate.at(-1).system, /Hiện không có tài liệu nội bộ phù hợp/);
  });

  await t.test('dưới ngưỡng: gọi Gemini với prompt chung, grounded=false, không nguồn, giữ disclaimer', async () => {
    const pet = await app.createPet(token, { name: 'Mướp', species: 'cat' });
    const r = await app.call('POST', '/ai/chat', { token, body: { message: 'Nên đặt tên gì cho bé?', petId: pet.id } });
    assert.equal(r.status, 200);
    assert.equal(r.data.grounded, false);
    assert.equal(r.data.text, 'Trả lời chung.');
    assert.deepEqual(r.data.sources, []);
    assert.equal(r.data.disclaimer, DISC);
    const prompt = ai.calls.generate.at(-1);
    assert.match(prompt.system, /Không chẩn đoán khẳng định/);
    assert.match(prompt.system, /Không đưa tên thuốc kê đơn hay liều lượng/);
    assert.doesNotMatch(prompt.user, /ĐOẠN TÀI LIỆU/);
    assert.match(prompt.user, /Tên: Mướp/);
  });

  await t.test('petContext gửi kèm lịch sử cân nặng, nhiệt độ, tiêm chủng và 3 bệnh án gần nhất', async () => {
    const pet = await app.createPet(token, { name: 'Mít', species: 'cat', weightKg: 4.2, conditions: 'hay nôn lông' });
    await app.call('POST', `/pets/${pet.id}/weights`, { token, body: { weightKg: 3.9, measuredOn: '2026-05-01' } });
    app.testHelpers.state.metrics.push({ id: 't-1', petId: pet.id, metricType: 'temperature', temperatureC: 38.6, measuredOn: '2026-06-05', source: 'clinic', createdAt: '2026-06-05T00:00:00Z' });
    await app.call('POST', `/pets/${pet.id}/vaccinations`, { token, body: { vaccineName: 'FVRCP', administeredOn: '2026-05-01', nextDueOn: '2027-05-01' } });
    app.testHelpers.state.records.push(
      { id: 'r1', petId: pet.id, vetId: null, visitDate: '2026-06-05', subjective: 'Hắt hơi nhẹ', objective: 'Nhiệt độ 38.6', assessment: 'Viêm mũi nhẹ', plan: 'Giữ ấm', nextVisitDate: '2026-06-20' },
      { id: 'r2', petId: pet.id, vetId: null, visitDate: '2026-05-10', subjective: 'Khám định kỳ', objective: 'Ổn định', assessment: 'Bình thường', plan: 'Theo dõi', nextVisitDate: null }
    );

    const r = await app.call('POST', '/ai/chat', {
      token,
      body: { message: 'Hãy tóm tắt tình trạng sức khỏe hiện tại của Mít dựa trên cân nặng, tiêm chủng và bệnh án gần đây.', petId: pet.id }
    });
    assert.equal(r.status, 200);
    const userPrompt = ai.calls.generate.at(-1).user;
    assert.match(userPrompt, /Lịch sử cân nặng gần đây:/);
    assert.match(userPrompt, /3\.9 kg/);
    assert.match(userPrompt, /Nhiệt độ gần đây:.*38\.6 °C/);
    assert.match(userPrompt, /Tiêm chủng.*FVRCP/s);
    assert.match(userPrompt, /Bệnh án gần đây.*Viêm mũi nhẹ/s);
    assert.match(userPrompt, /Tái khám: 2026-06-20/);
  });

  await t.test('kho tri thức trống: không embed, vẫn trả lời chung', async () => {
    const empty = fakeAi({ onGenerate: () => 'Trả lời chung.' });
    const e = await startTestApp({ ai: empty, env: { RAG_GENERAL_FALLBACK: 'true' } });
    try {
      const u = await e.registerCustomer();
      const r = await e.call('POST', '/ai/chat', { token: u.token, body: { message: 'nôn' } });
      assert.equal(r.status, 200);
      assert.equal(r.data.grounded, false);
      assert.equal(empty.calls.embed.length, 0);
      assert.equal(empty.calls.generate.length, 1);
    } finally { await e.close(); }
  });
});

test('Gemini REST client: no key -> ai_unavailable; request shape; error mapping', async () => {
  const noKey = createGeminiClient({ apiKey: '', model: 'm', embedModel: 'e', embedDim: 8 });
  await assert.rejects(noKey.embed('x'), (e) => e.status === 503 && e.code === 'ai_unavailable');
  await assert.rejects(noKey.generate({ system: 's', user: 'u' }), (e) => e.status === 503);

  const seen = [];
  const mkFetch = (resp) => async (url, init) => { seen.push({ url, init }); return resp; };
  const okJson = (obj) => ({ ok: true, status: 200, json: async () => obj });
  const c = createGeminiClient({ apiKey: 'K', model: 'gen-model', embedModel: 'emb-model', embedDim: 8 },
    mkFetch(okJson({ embedding: { values: [0.1, 0.2] } })));
  assert.deepEqual(await c.embed('xin chào', 'RETRIEVAL_DOCUMENT'), [0.1, 0.2]);
  assert.match(seen[0].url, /models\/emb-model:embedContent$/);
  assert.equal(seen[0].init.headers['x-goog-api-key'], 'K');
  assert.equal(seen[0].url.includes('K'), false, 'key is a header, never in the URL');
  const body = JSON.parse(seen[0].init.body);
  assert.equal(body.taskType, 'RETRIEVAL_DOCUMENT'); assert.equal(body.outputDimensionality, 8);

  const g = createGeminiClient({ apiKey: 'K', model: 'gen-model', embedModel: 'e' },
    mkFetch(okJson({ candidates: [{ content: { parts: [{ text: 'Xin ' }, { text: 'chào' }] } }] })));
  assert.equal(await g.generate({ system: 'S', user: 'U' }), 'Xin chào');
  assert.match(seen[1].url, /models\/gen-model:generateContent$/);
  assert.equal(JSON.parse(seen[1].init.body).systemInstruction.parts[0].text, 'S');

  const http500 = createGeminiClient({ apiKey: 'K', model: 'm', embedModel: 'e' }, mkFetch({ ok: false, status: 500, json: async () => ({}) }));
  await assert.rejects(http500.generate({ system: 's', user: 'u' }), (e) => e.status === 503);
  const blocked = createGeminiClient({ apiKey: 'K', model: 'm', embedModel: 'e' }, mkFetch(okJson({ candidates: [] })));
  await assert.rejects(blocked.generate({ system: 's', user: 'u' }), (e) => e.status === 503);
  const netDown = createGeminiClient({ apiKey: 'K', model: 'm', embedModel: 'e' }, async () => { throw new Error('ECONNRESET'); });
  await assert.rejects(netDown.embed('x'), (e) => e.status === 503);
});
