'use strict';
const { T } = require('./db');
const { buildMeta } = require('../utils/pagination');

function parseSources(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((s) => s && typeof s.title === 'string')
      .map((s) => ({ title: s.title }));
  } catch (_) {
    return [];
  }
}

function mapSession(row) {
  if (!row) return null;
  return {
    id: String(row.SessionId).toLowerCase(),
    petId: row.PetId ? String(row.PetId).toLowerCase() : null,
    title: row.Title,
    createdAt: row.CreatedAt instanceof Date ? row.CreatedAt.toISOString() : row.CreatedAt,
    updatedAt: row.UpdatedAt instanceof Date ? row.UpdatedAt.toISOString() : row.UpdatedAt
  };
}

function mapSessionSummary(row) {
  return {
    id: String(row.SessionId).toLowerCase(),
    title: row.Title,
    petId: row.PetId ? String(row.PetId).toLowerCase() : null,
    petName: row.PetName || null,
    messageCount: Number(row.MessageCount || 0),
    createdAt: row.CreatedAt instanceof Date ? row.CreatedAt.toISOString() : row.CreatedAt,
    updatedAt: row.UpdatedAt instanceof Date ? row.UpdatedAt.toISOString() : row.UpdatedAt
  };
}

function mapMessage(row) {
  return {
    id: Number(row.MessageId),
    role: row.Role,
    content: row.Content,
    sources: parseSources(row.Sources),
    grounded: row.Grounded === null || row.Grounded === undefined ? null : Boolean(row.Grounded),
    createdAt: row.CreatedAt instanceof Date ? row.CreatedAt.toISOString() : row.CreatedAt
  };
}

module.exports = (db) => ({
  transaction: (work) => db.transaction(work),

  async getSessionForUser(sessionId, userId, runner = db) {
    const rows = await runner.query(
      `SELECT SessionId, PetId, Title, CreatedAt, UpdatedAt
       FROM dbo.ChatSessions
       WHERE SessionId = @sessionId AND UserId = @userId`,
      { sessionId: [T.guid, sessionId], userId: [T.guid, userId] }
    );
    return mapSession(rows[0]);
  },

  async listSessions({ userId, page, limit }) {
    const offset = (page - 1) * limit;
    const countRows = await db.query(
      `SELECT COUNT(*) AS Total FROM dbo.ChatSessions WHERE UserId = @userId`,
      { userId: [T.guid, userId] }
    );
    const total = Number(countRows[0]?.Total || 0);
    const rows = await db.query(
      `SELECT s.SessionId, s.Title, s.PetId, p.Name AS PetName,
              (SELECT COUNT(*) FROM dbo.ChatMessages m WHERE m.SessionId = s.SessionId) AS MessageCount,
              s.CreatedAt, s.UpdatedAt
       FROM dbo.ChatSessions s
       LEFT JOIN dbo.Pets p ON p.PetId = s.PetId
       WHERE s.UserId = @userId
       ORDER BY s.UpdatedAt DESC, s.SessionId ASC
       OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`,
      { userId: [T.guid, userId], offset: [T.int, offset], limit: [T.int, limit] }
    );
    return {
      sessions: rows.map(mapSessionSummary),
      meta: buildMeta({ page, limit, total })
    };
  },

  async listMessages({ sessionId, userId, page, limit }) {
    const offset = (page - 1) * limit;
    const countRows = await db.query(
      `SELECT COUNT(*) AS Total
       FROM dbo.ChatMessages m
       INNER JOIN dbo.ChatSessions s ON s.SessionId = m.SessionId
       WHERE m.SessionId = @sessionId AND s.UserId = @userId`,
      { sessionId: [T.guid, sessionId], userId: [T.guid, userId] }
    );
    const total = Number(countRows[0]?.Total || 0);
    const rows = await db.query(
      `SELECT m.MessageId, m.Role, m.Content, m.Sources, m.Grounded, m.CreatedAt
       FROM dbo.ChatMessages m
       INNER JOIN dbo.ChatSessions s ON s.SessionId = m.SessionId
       WHERE m.SessionId = @sessionId AND s.UserId = @userId
       ORDER BY m.CreatedAt DESC, m.MessageId DESC
       OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`,
      { sessionId: [T.guid, sessionId], userId: [T.guid, userId], offset: [T.int, offset], limit: [T.int, limit] }
    );
    return {
      messages: rows.reverse().map(mapMessage),
      meta: buildMeta({ page, limit, total })
    };
  },

  async recentExchanges(sessionId, limit, runner = db) {
    if (!limit || limit <= 0) return [];
    const rows = await runner.query(
      `WITH Ordered AS (
         SELECT MessageId, Role, Content, Grounded, CreatedAt,
                LAG(Role) OVER (ORDER BY CreatedAt ASC, MessageId ASC) AS PrevRole,
                LAG(Content) OVER (ORDER BY CreatedAt ASC, MessageId ASC) AS PrevContent
         FROM dbo.ChatMessages
         WHERE SessionId = @sessionId
       )
       SELECT TOP (@limit) PrevContent AS Question, Content AS Answer, CreatedAt, MessageId
       FROM Ordered
       WHERE Role = 'assistant' AND Grounded = 1 AND PrevRole = 'user'
       ORDER BY CreatedAt DESC, MessageId DESC`,
      { sessionId: [T.guid, sessionId], limit: [T.int, limit] }
    );
    return rows.reverse().map((r) => ({ question: r.Question, answer: r.Answer }));
  },

  async recentUserQuestions(sessionId, n, runner = db) {
    if (!n || n <= 0) return [];
    const rows = await runner.query(
      `SELECT TOP (@n) Content, CreatedAt, MessageId
       FROM dbo.ChatMessages
       WHERE SessionId = @sessionId AND Role = 'user'
       ORDER BY CreatedAt DESC, MessageId DESC`,
      { sessionId: [T.guid, sessionId], n: [T.int, n] }
    );
    return rows.reverse().map((r) => r.Content);
  },

  async createSession(tx, { id, userId, petId, title, at }) {
    const dt = at instanceof Date ? at : new Date(at);
    await tx.exec(
      `INSERT INTO dbo.ChatSessions (SessionId, UserId, PetId, Title, CreatedAt, UpdatedAt)
       VALUES (@id, @userId, @petId, @title, @at, @at)`,
      {
        id: [T.guid, id],
        userId: [T.guid, userId],
        petId: [T.guid, petId || null],
        title: [T.str(100), title],
        at: [T.dt, dt]
      }
    );
  },

  async insertMessages(tx, sessionId, rows) {
    let assistantMessageId = null;
    for (const row of rows) {
      const dt = row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt);
      const res = await tx.query(
        `INSERT INTO dbo.ChatMessages (SessionId, Role, Content, Sources, Grounded, CreatedAt)
         OUTPUT INSERTED.MessageId
         VALUES (@sessionId, @role, @content, @sources, @grounded, @createdAt)`,
        {
          sessionId: [T.guid, sessionId],
          role: [T.vstr(10), row.role],
          content: [T.max, row.content],
          sources: [T.max, row.sources ?? null],
          grounded: [T.bool, row.grounded === undefined ? null : row.grounded],
          createdAt: [T.dt, dt]
        }
      );
      if (row.role === 'assistant' && res[0]) {
        assistantMessageId = Number(res[0].MessageId);
      }
    }
    return { assistantMessageId };
  },

  async touchSession(tx, sessionId, at) {
    const dt = at instanceof Date ? at : new Date(at);
    await tx.exec(
      `UPDATE dbo.ChatSessions SET UpdatedAt = @at WHERE SessionId = @sessionId`,
      { sessionId: [T.guid, sessionId], at: [T.dt, dt] }
    );
  },

  async pruneForNewSession(tx, { userId, retentionCutoffIso, maxSessions }) {
    const cutoff = retentionCutoffIso instanceof Date ? retentionCutoffIso : new Date(retentionCutoffIso);
    const expiredRes = await tx.exec(
      `DELETE FROM dbo.ChatSessions WHERE UserId = @userId AND UpdatedAt < @cutoff`,
      { userId: [T.guid, userId], cutoff: [T.dt, cutoff] }
    );
    let deleted = Number(expiredRes.rowsAffected?.[0] || 0);

    const countRows = await tx.query(
      `SELECT COUNT(*) AS Total FROM dbo.ChatSessions WHERE UserId = @userId`,
      { userId: [T.guid, userId] }
    );
    const count = Number(countRows[0]?.Total || 0);
    if (count >= maxSessions) {
      const toDelete = count - maxSessions + 1;
      const capRes = await tx.exec(
        `WITH Oldest AS (
           SELECT TOP (@toDelete) SessionId
           FROM dbo.ChatSessions
           WHERE UserId = @userId
           ORDER BY UpdatedAt ASC, SessionId ASC
         )
         DELETE FROM dbo.ChatSessions WHERE SessionId IN (SELECT SessionId FROM Oldest)`,
        { userId: [T.guid, userId], toDelete: [T.int, toDelete] }
      );
      deleted += Number(capRes.rowsAffected?.[0] || 0);
    }
    return deleted;
  },

  async deleteSession(sessionId, userId) {
    const res = await db.exec(
      `DELETE FROM dbo.ChatSessions WHERE SessionId = @sessionId AND UserId = @userId`,
      { sessionId: [T.guid, sessionId], userId: [T.guid, userId] }
    );
    return Number(res.rowsAffected?.[0] || 0) > 0;
  }
});
