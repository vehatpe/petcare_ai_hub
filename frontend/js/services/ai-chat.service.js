/**
 * PetCare AI Hub - AI assistant client
 * Sends the question to /api/v1/ai/chat (RAG over the knowledge base + Gemini on the server).
 * There is no offline or simulated answer: when the service is unavailable the caller gets an
 * ApiError (code "ai_unavailable") whose message explains why.
 *
 * Exposed as window.AIChatService
 */
(function () {
  'use strict';

  window.AIChatService = {
    /**
     * Send a message, optionally continuing an existing session.
     * Resolves to { text, disclaimer, sources:[{title}], grounded, sessionId, sessionTitle, messageId }.
     */
    ask(message, petId, sessionId) {
      return Api.post('/ai/chat', {
        message,
        petId: petId || undefined,
        sessionId: sessionId || undefined
      });
    },

    /** List sessions (with pagination). Returns { data:[...], meta }. */
    listSessions({ page = 1, limit = 20 } = {}) {
      return Api.get('/ai/sessions', { page, limit }, { withMeta: true });
    },

    /** List messages for a session (with pagination). Returns { data:[...], meta }. */
    getMessages(sessionId, { page = 1, limit = 30 } = {}) {
      return Api.get(`/ai/sessions/${sessionId}/messages`, { page, limit }, { withMeta: true });
    },

    /** Delete a session. */
    removeSession(sessionId) {
      return Api.del(`/ai/sessions/${sessionId}`);
    },

    /**
     * HTML for one answer bubble. The model text is escaped first (Fmt.richText), the medical
     * disclaimer is always shown (from server if provided, fallback otherwise), and an answer
     * without knowledge-base support says so.
     */
    answerHtml(res) {
      const esc = Fmt.esc;
      const sources = (res.sources || []).map((x) => esc(x.title)).filter(Boolean);
      const disclaimer = res.disclaimer || 'Thông tin chỉ mang tính tham khảo, không thay thế chẩn đoán của bác sĩ thú y.';
      return `
        <div class="ai-answer">${Fmt.richText(res.text || '')}</div>
        ${res.grounded
          ? (sources.length ? `<p class="ai-source-list"><strong>Nguồn tham khảo:</strong> ${sources.join('; ')}</p>` : '')
          : '<p class="ai-source-list"><strong>Lưu ý:</strong> Câu trả lời này không dựa trên tài liệu nào trong cơ sở kiến thức của hệ thống.</p>'}
        <div class="ai-source-note"><strong>Cảnh báo an toàn y tế:</strong> ${esc(disclaimer)}</div>`;
    },

    /**
     * Build one complete bubble (user or assistant) from a saved message object.
     * user → textContent; assistant → answerHtml.
     */
    messageHtml(msg) {
      if (msg.role === 'user') {
        const el = document.createElement('div');
        el.className = 'chat-bubble chat-bubble-user';
        el.textContent = msg.content;
        return el;
      }
      const el = document.createElement('div');
      el.className = 'chat-bubble chat-bubble-bot';
      el.innerHTML = this.answerHtml({
        text: msg.content,
        sources: msg.sources,
        grounded: msg.grounded,
        disclaimer: msg.disclaimer
      });
      return el;
    },

    /** Plain-language message for a failed ask(). */
    errorMessage(err) {
      if (err && err.code === 'ai_unavailable') return 'Trợ lý AI hiện chưa hoạt động (dịch vụ AI chưa sẵn sàng). Bạn vẫn có thể đặt lịch với bác sĩ thú y.';
      if (err && err.status === 429) return 'Bạn gửi hơi nhanh. Vui lòng chờ một chút rồi thử lại.';
      if (err && err.code === 'network') return 'Không kết nối được tới máy chủ. Kiểm tra mạng rồi thử lại.';
      return (err && err.message) || 'Chưa nhận được phản hồi. Vui lòng thử lại.';
    }
  };
})();
