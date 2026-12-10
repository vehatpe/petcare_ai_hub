'use strict';
const crypto = require('node:crypto');

// Bỏ ký tự dễ nhầm (0/O, 1/l/I) vì mật khẩu tạm được đọc/gõ lại bằng tay.
const LOWER = 'abcdefghijkmnopqrstuvwxyz';
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const DIGIT = '23456789';
const ALL = LOWER + UPPER + DIGIT;
const pick = (set) => set[crypto.randomInt(set.length)];

/** Mật khẩu tạm ngẫu nhiên (CSPRNG), mặc định 12 ký tự, luôn có chữ thường, chữ hoa và chữ số (đạt `passwordOk`). */
function generateTempPassword(length = 12) {
  const n = Math.max(8, Math.min(32, Number(length) || 12));
  const chars = [pick(LOWER), pick(UPPER), pick(DIGIT)];
  while (chars.length < n) chars.push(pick(ALL));
  for (let i = chars.length - 1; i > 0; i -= 1) { // Fisher–Yates
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

module.exports = { generateTempPassword };
