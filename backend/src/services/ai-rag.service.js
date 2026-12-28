'use strict';
const { aiUnavailable, validation, notFound } = require('../utils/errors');
const { cosineSimilarity } = require('../utils/vector-math');
const { DISCLAIMER, SYSTEM_PROMPT, HYBRID_RAG_SYSTEM_PROMPT, GENERAL_SYSTEM_PROMPT, buildUserPrompt, trimHistory, ungroundedAnswer } = require('../utils/rag-prompts');
const { todayInTz, ageLabel } = require('../utils/time');
const { evaluateVaccinations } = require('../utils/health');
const { isUuid } = require('../utils/validators');

const VAX_STATUS_VI = {
  ok: 'còn hạn',
  'due-soon': 'sắp đến hạn',
  overdue: 'quá hạn',
  recorded: 'đã ghi nhận'
};

const SEX_VI = { male: 'Đực', female: 'Cái' };
const NEUTERED_VI = { yes: 'Đã triệt sản', no: 'Chưa triệt sản' };

// Chỉ ghép câu hỏi cũ vào truy vấn tìm RAG khi câu mới là câu hỏi nối tiếp ngắn/mơ hồ;
// câu hỏi độc lập mới (đổi chủ đề) sẽ tìm RAG theo đúng nội dung của chính nó để không dính nhầm tài liệu cũ.
const FOLLOW_UP_START_RE = /^(còn|thế còn|vậy|vậy thì|thế thì|thế|ngoài ra|thêm nữa|chi tiết|cụ thể|rõ hơn|tiếp theo|sau đó|ý bạn|về vấn đề này|cái đó|điều đó|trường hợp đó|như vậy|như thế|nó|chúng)(?:[\s,?!.]|$)/i;
const FOLLOW_UP_SHORT_RE = /^(nên làm gì|làm sao|làm thế nào|có sao không|có nguy hiểm không|bao lâu|khi nào|tại sao|vì sao|cần lưu ý gì thêm)\??$/i;

function isFollowUpQuestion(message) {
  const s = String(message || '').trim();
  if (!s || s.length > 60) return false;
  return FOLLOW_UP_START_RE.test(s) || FOLLOW_UP_SHORT_RE.test(s);
}

function clipText(value, max = 400) {
  const s = String(value || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

const guard = async (fn) => {
  try { return await fn(); } catch (e) {
    if (e && e.name === 'AppError') throw e;
    throw aiUnavailable('Dịch vụ AI gặp lỗi. Vui lòng thử lại sau.');
  }
};

const { SPECIES_VI } = require('../utils/species');

/** ai = { embed(text, taskType) -> number[], generate({system, user}) -> string } (injectable). */
function createAiRagService({ models, ai, config, clock = () => new Date(), chatService }) {
  let cache = { at: 0, chunks: null };

  async function loadChunks() {
    const now = Date.now();
    if (cache.chunks && now - cache.at < config.rag.cacheTtlMs) return cache.chunks;
    let chunks = await models.knowledge.listChunks();
    chunks = chunks.filter((c) => c.reviewStatus !== 'rejected' && (!config.rag.requireApproved || c.reviewStatus === 'approved'));
    cache = { at: now, chunks };
    return chunks;
  }

  async function petContext(ownerId, petId) {
    if (petId === undefined || petId === null || petId === '') return null;
    if (!isUuid(petId)) throw validation('Mã thú cưng không hợp lệ.', { petId: 'Mã thú cưng không hợp lệ.' });
    const pet = await models.pets.getByOwner(petId.toLowerCase(), ownerId);
    if (!pet) throw notFound('Không tìm thấy hồ sơ thú cưng này.');
    const today = todayInTz(clock(), config.timezone);
    const [weights, temperatures, vaccinations, medicalRes] = await Promise.all([
      models.health && typeof models.health.listWeights === 'function' ? models.health.listWeights(pet.id) : [],
      models.health && typeof models.health.listTemperatures === 'function' ? models.health.listTemperatures(pet.id) : [],
      models.health && typeof models.health.listVaccinations === 'function' ? models.health.listVaccinations(pet.id) : [],
      models.health && typeof models.health.listMedicalRecordsPaginated === 'function'
        ? models.health.listMedicalRecordsPaginated(pet.id, { offset: 0, limit: 5 })
        : (models.health && typeof models.health.listMedicalRecords === 'function'
          ? models.health.listMedicalRecords(pet.id).then((rows) => ({ rows: rows.slice(0, 5), total: rows.length }))
          : { rows: [], total: 0 })
    ]);

    const latestWeight = weights.length ? weights[weights.length - 1] : null;
    const latestKg = latestWeight ? latestWeight.weightKg : pet.weightKg;
    const lines = [
      `Tên: ${pet.name}`,
      `Loài: ${SPECIES_VI[pet.species] || pet.species}`,
      pet.breed ? `Giống: ${pet.breed}` : null,
      SEX_VI[pet.sex] ? `Giới tính: ${SEX_VI[pet.sex]}${NEUTERED_VI[pet.neutered] ? ` (${NEUTERED_VI[pet.neutered]})` : ''}` : null,
      `Tuổi: ${ageLabel(pet.birthDate, today)}`,
      latestKg ? `Cân nặng mới nhất: ${latestKg} kg${latestWeight ? ` (đo ngày ${latestWeight.measuredOn})` : ''}` : null,
      pet.conditions ? `Lưu ý sức khỏe chủ nuôi ghi: ${pet.conditions}` : null
    ];

    if (weights.length > 0) {
      const recentW = weights.slice(-5).map((w) => `${w.measuredOn}: ${w.weightKg} kg (${w.source === 'clinic' ? 'cơ sở ghi' : 'chủ nuôi nhập'})`);
      lines.push(`Lịch sử cân nặng gần đây: ${recentW.join('; ')}`);
    }

    if (temperatures.length > 0) {
      const recentT = temperatures.slice(-3).map((t) => `${t.measuredOn}: ${t.temperatureC} °C`);
      lines.push(`Nhiệt độ gần đây: ${recentT.join('; ')}`);
    }

    if (vaccinations.length > 0) {
      const ev = evaluateVaccinations(vaccinations, today);
      const sum = ev.summary;
      const vaxLines = ev.list.slice(0, 8).map((v) => {
        const st = VAX_STATUS_VI[v.status] || v.status;
        const src = v.source === 'clinic' ? 'cơ sở ghi' : 'chủ nuôi nhập';
        return `- ${v.vaccineName}: tiêm ${v.administeredOn}${v.nextDueOn ? `, hạn nhắc ${v.nextDueOn}` : ''} (${st}, ${src})`;
      });
      lines.push(
        `Tiêm chủng (tổng ${sum.total} loại: ${sum.upToDate} còn hạn, ${sum.dueSoon} sắp đến hạn, ${sum.overdue} quá hạn):\n${vaxLines.join('\n')}`
      );
    } else {
      lines.push('Tiêm chủng: Chưa có mũi tiêm nào được ghi nhận.');
    }

    const recentRecords = Array.isArray(medicalRes && medicalRes.rows) ? medicalRes.rows.slice(0, 5) : [];
    if (recentRecords.length > 0) {
      const mrLines = recentRecords.map((r) => {
        const parts = [
          r.subjective ? `Triệu chứng: ${clipText(r.subjective)}` : null,
          r.objective ? `Khám: ${clipText(r.objective)}` : null,
          r.assessment ? `Đánh giá: ${clipText(r.assessment)}` : null,
          r.plan ? `Xử trí: ${clipText(r.plan)}` : null,
          r.nextVisitDate ? `Tái khám: ${r.nextVisitDate}` : null
        ].filter(Boolean);
        return `- ${r.visitDate}${r.vetName ? ` (${r.vetName})` : ''}: ${parts.join(' | ')}`;
      });
      lines.push(`Bệnh án gần đây (${recentRecords.length} lần khám gần nhất):\n${mrLines.join('\n')}`);
    } else {
      lines.push('Bệnh án gần đây: Chưa có bệnh án nào do bác sĩ ghi.');
    }

    return lines.filter(Boolean).join('\n');
  }

  return {
    invalidateCache() { cache = { at: 0, chunks: null }; },

    async chat(ownerId, input) {
      const message = typeof (input && input.message) === 'string' ? input.message.replace(/\s+/g, ' ').trim() : '';
      if (!message || message.length > 1000) {
        throw validation('Câu hỏi cần từ 1 đến 1000 ký tự.', { message: 'Câu hỏi cần từ 1 đến 1000 ký tự.' });
      }

      let session = null;
      const rawSessionId = input && input.sessionId;
      if (rawSessionId !== undefined && rawSessionId !== null && rawSessionId !== '') {
        if (!isUuid(rawSessionId)) {
          throw validation('Mã cuộc trò chuyện không hợp lệ.', { sessionId: 'Mã cuộc trò chuyện không hợp lệ.' });
        }
        session = await models.chat.getSessionForUser(rawSessionId.toLowerCase(), ownerId);
        if (!session) throw notFound('Không tìm thấy cuộc trò chuyện.');
      }

      const rawPetId = input && input.petId;
      const hasInputPetId = rawPetId !== undefined && rawPetId !== null && rawPetId !== '';
      const effectivePetId = hasInputPetId ? rawPetId : (session ? session.petId : null);
      const context = await petContext(ownerId, effectivePetId);

      const chunks = await loadChunks();
      const hybrid = config.rag.generalFallback === true;
      if (!chunks.length && !hybrid) throw aiUnavailable('Kho tài liệu tham khảo của trợ lý AI chưa có nội dung. Quản trị viên cần nạp tài liệu trước.');

      let history = [];
      let retrievalQuery = message;
      if (session) {
        const [exchanges, prevQuestions] = await Promise.all([
          models.chat.recentExchanges(session.id, config.chat.historyTurns),
          models.chat.recentUserQuestions(session.id, 2)
        ]);
        history = trimHistory(exchanges, {
          maxTurns: config.chat.historyTurns,
          maxChars: config.chat.historyMaxChars,
          answerMaxChars: 600
        });
        if (isFollowUpQuestion(message)) {
          const parts = [...prevQuestions];
          while (parts.length > 0 && `${parts.join('\n')}\n${message}`.length > 1500) {
            parts.shift();
          }
          retrievalQuery = parts.length ? `${parts.join('\n')}\n${message}` : message;
        }
      }

      // Kho trống ở chế độ Hybrid: bỏ qua bước tìm tài liệu, đi thẳng sang trả lời chung.
      const qv = chunks.length ? await guard(() => ai.embed(retrievalQuery, 'RETRIEVAL_QUERY')) : null;
      const ranked = !qv ? [] : chunks
        .map((c) => ({ c, score: cosineSimilarity(qv, c.embedding) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, config.rag.topK);

      let answer;
      if ((!ranked.length || ranked[0].score < config.rag.minScore) && hybrid) {
        // Hybrid tầng 2: không có tài liệu đủ khớp -> Gemini trả lời kiến thức phổ thông, có rào chắn y tế.
        const text = await guard(() => ai.generate({
          system: GENERAL_SYSTEM_PROMPT,
          user: buildUserPrompt({ message, petContext: context, excerpts: [], history })
        }));
        answer = { text, disclaimer: DISCLAIMER, sources: [], grounded: false };
      } else if (!ranked.length || ranked[0].score < config.rag.minScore) {
        answer = { text: ungroundedAnswer(), disclaimer: DISCLAIMER, sources: [], grounded: false };
      } else {
        const used = ranked.filter((r) => r.score >= config.rag.minScore).map((r) => r.c);
        const text = await guard(() => ai.generate({
          system: hybrid ? HYBRID_RAG_SYSTEM_PROMPT : SYSTEM_PROMPT,
          user: buildUserPrompt({ message, petContext: context, excerpts: used, history })
        }));
        const titles = [...new Set(used.map((c) => c.docTitle))];
        answer = { text, disclaimer: DISCLAIMER, sources: titles.map((title) => ({ title })), grounded: true };
      }

      const saved = await chatService.saveExchange(ownerId, {
        sessionId: session ? session.id : null,
        petId: effectivePetId ? String(effectivePetId).toLowerCase() : null,
        question: message,
        answer
      });

      return {
        ...answer,
        sessionId: saved.sessionId,
        sessionTitle: saved.title,
        messageId: saved.messageId
      };
    }
  };
}

module.exports = { createAiRagService };
