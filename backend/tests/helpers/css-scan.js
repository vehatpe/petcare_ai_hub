'use strict';
/**
 * Quét tĩnh lớp CSS: lớp dùng trong frontend/js/**\/*.js và frontend/**\/*.html (class="...", classList.*, className=)
 * so với selector trong frontend/css/*.css; và các thuộc tính style="..." còn sót.
 */
const fs = require('node:fs');
const path = require('node:path');

const FRONTEND = path.resolve(__dirname, '..', '..', '..', 'frontend');

function walk(dir, exts, out = []) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) walk(full, exts, out);
    else if (exts.some((e) => name.endsWith(e))) out.push(full);
  }
  return out;
}

const VALID = /^[A-Za-z][A-Za-z0-9_-]*$/;

function addTokens(set, text) {
  for (const token of text.split(/\s+/)) {
    if (!token || token.endsWith('-')) continue; // tiền tố ghép động (badge-${x}): không kiểm được
    if (!VALID.test(token)) continue;
    set.add(token);
  }
}

/** Trả về Set tên lớp tĩnh trong một đoạn mã JS/HTML. */
function classesIn(source) {
  const set = new Set();
  for (const m of source.matchAll(/\bclass="([^"]*)"/g)) {
    const attr = m[1];
    addTokens(set, attr.replace(/\$\{[^}]*\}/g, ' '));
    // lớp là chuỗi chữ trong biểu thức ${cond ? 'a' : 'b'}
    for (const expr of attr.matchAll(/\$\{([^}]*)\}/g)) {
      // chỉ lấy chuỗi là KẾT QUẢ của biểu thức (sau ? : && ||), không lấy vế so sánh (=== 'single')
      for (const lit of expr[1].matchAll(/(?:\?|:|&&|\|\|)\s*'([^']*)'/g)) addTokens(set, lit[1]);
    }
  }
  for (const m of source.matchAll(/classList\.(?:add|remove|toggle|contains)\(([^)]*)\)/g)) {
    for (const lit of m[1].matchAll(/'([^']*)'/g)) addTokens(set, lit[1]);
  }
  for (const m of source.matchAll(/\.className\s*=\s*'([^']*)'/g)) addTokens(set, m[1]);
  return set;
}

function loadAllCss() {
  return fs.readdirSync(path.join(FRONTEND, 'css')).filter((f) => f.endsWith('.css'))
    .map((f) => fs.readFileSync(path.join(FRONTEND, 'css', f), 'utf8')).join('\n');
}

function isDefined(css, cls) {
  const escaped = cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\.${escaped}(?![a-zA-Z0-9_-])`).test(css);
}

/** Lớp dùng nhưng chưa định nghĩa. exceptions: Set tên lớp được miễn (có lý do ở nơi gọi). */
function findUndefinedClasses(exceptions = new Set()) {
  const css = loadAllCss();
  const files = [...walk(path.join(FRONTEND, 'js'), ['.js']), ...walk(FRONTEND, ['.html'])];
  const missing = [];
  for (const file of files) {
    for (const cls of classesIn(fs.readFileSync(file, 'utf8'))) {
      if (cls.startsWith('js-') || cls.startsWith('data-') || exceptions.has(cls)) continue;
      if (!isDefined(css, cls)) missing.push(`${path.relative(FRONTEND, file)}: .${cls}`);
    }
  }
  return missing;
}

/** Số lần xuất hiện của style="..." theo tệp (HTML + JS). */
function findInlineStyles(allowed = {}) {
  const hits = [];
  const files = [...walk(path.join(FRONTEND, 'js'), ['.js']), ...walk(FRONTEND, ['.html'])];
  for (const file of files) {
    const rel = path.relative(FRONTEND, file).split(path.sep).join('/');
    const count = (fs.readFileSync(file, 'utf8').match(/\sstyle\s*=\s*["'`$]/g) || []).length;
    if (count > (allowed[rel] || 0)) hits.push(`${rel}: ${count}`);
  }
  return hits;
}

module.exports = { classesIn, loadAllCss, isDefined, findUndefinedClasses, findInlineStyles, walk, FRONTEND };
