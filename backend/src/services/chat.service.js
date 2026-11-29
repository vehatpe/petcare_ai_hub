'use strict';
const crypto = require('node:crypto');
const { notFound } = require('../utils/errors');
const { parsePagination } = require('../utils/pagination');
const { isUuid } = require('../utils/validators');
const { DISCLAIMER } = require('../utils/rag-prompts');

function makeTitle(question) {
  const normalized = String(question || '').replace(/\s+/g, ' ').trim();
  if (normalized.length <= 60) return normalized;
  return `${normalized.slice(0, 59)}…`;
}

function createChatService({ models, config, clock = () => new Date() }) {
  return {
    makeTitle,

    async listSessions(userId, query = {}) {
      const { page, limit } = parsePagination(query, { defaultLimit: 20, maxLimit: 50 });
      return models.chat.listSessions({ userId, page, limit });
    },

    async listMessages(userId, sessionId, query = {}) {
      if (!isUuid(sessionId)) throw notFound('Không tìm thấy cuộc trò chuyện.');
      const normalizedId = sessionId.toLowerCase();
      const session = await models.chat.getSessionForUser(normalizedId, userId);
      if (!session) throw notFound('Không tìm thấy cuộc trò chuyện.');
      const { page, limit } = parsePagination(query, { defaultLimit: 20, maxLimit: 50 });
      const result = await models.chat.listMessages({ sessionId: normalizedId, userId, page, limit });
      result.messages = result.messages.map((msg) => {
        if (msg.role === 'assistant') return { ...msg, disclaimer: DISCLAIMER };
        return msg;
      });
      return result;
    },

    async deleteSession(userId, sessionId) {
      if (!isUuid(sessionId)) throw notFound('Không tìm thấy cuộc trò chuyện.');
      const deleted = await models.chat.deleteSession(sessionId.toLowerCase(), userId);
      if (!deleted) throw notFound('Không tìm thấy cuộc trò chuyện.');
      return { deleted: true };
    },

    async saveExchange(userId, { sessionId, petId, question, answer }) {
      const now = clock();
      const userAt = now instanceof Date ? now : new Date(now);
      const assistantAt = new Date(userAt.getTime() + 1);
      const isNew = !sessionId;
      const targetSessionId = isNew ? crypto.randomUUID().toLowerCase() : sessionId.toLowerCase();
      const title = isNew ? makeTitle(question) : null;
      const retentionCutoffIso = new Date(userAt.getTime() - config.chat.retentionDays * 24 * 60 * 60 * 1000);
      const sourcesJson = JSON.stringify(Array.isArray(answer.sources) ? answer.sources : []);

      const result = await models.chat.transaction(async (tx) => {
        let resolvedTitle = title;
        if (isNew) {
          await models.chat.pruneForNewSession(tx, {
            userId,
            retentionCutoffIso,
            maxSessions: config.chat.maxSessions
          });
          await models.chat.createSession(tx, {
            id: targetSessionId,
            userId,
            petId: petId || null,
            title: resolvedTitle,
            at: userAt
          });
        } else {
          const existing = await models.chat.getSessionForUser(targetSessionId, userId, tx);
          if (!existing) throw notFound('Không tìm thấy cuộc trò chuyện.');
          resolvedTitle = existing.title;
        }

        const { assistantMessageId } = await models.chat.insertMessages(tx, targetSessionId, [
          {
            role: 'user',
            content: question,
            sources: null,
            grounded: null,
            createdAt: userAt
          },
          {
            role: 'assistant',
            content: answer.text,
            sources: sourcesJson,
            grounded: Boolean(answer.grounded),
            createdAt: assistantAt
          }
        ]);

        if (!isNew) {
          await models.chat.touchSession(tx, targetSessionId, assistantAt);
        }

        return {
          sessionId: targetSessionId,
          title: resolvedTitle,
          messageId: assistantMessageId
        };
      });

      return result;
    }
  };
}

module.exports = { createChatService, makeTitle };
