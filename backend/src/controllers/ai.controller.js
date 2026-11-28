'use strict';
const { wrap, ok } = require('../utils/http');

module.exports = ({ aiRagService, chatService }) => ({
  chat: wrap(async (req, res) => ok(res, await aiRagService.chat(req.user.id, req.body || {}))),
  listSessions: wrap(async (req, res) => {
    const { sessions, meta } = await chatService.listSessions(req.user.id, req.query || {});
    return ok(res, sessions, 'Thành công', 200, meta);
  }),
  listMessages: wrap(async (req, res) => {
    const { messages, meta } = await chatService.listMessages(req.user.id, req.params.id, req.query || {});
    return ok(res, messages, 'Thành công', 200, meta);
  }),
  deleteSession: wrap(async (req, res) => ok(res, await chatService.deleteSession(req.user.id, req.params.id)))
});
