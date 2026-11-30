'use strict';
const crypto = require('node:crypto');

/**
 * Tính revision SHA-256 (hex) từ tiêu đề tài liệu và danh sách chunk.
 * Dùng chung giữa model, service, và test.
 *
 * @param {string} docTitle - Tiêu đề tài liệu
 * @param {Array<{chunkIndex: number, content: string}>} chunks - Danh sách chunk, sắp xếp theo chunkIndex
 * @returns {string} SHA-256 hex 64 ký tự
 */
function computeRevision(docTitle, chunks) {
  const sorted = [...chunks].sort((a, b) => a.chunkIndex - b.chunkIndex);
  const parts = [String(docTitle || ''), ...sorted.map((c) => String(c.content || ''))];
  const text = parts.join('\n---\n');
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

module.exports = { computeRevision };
