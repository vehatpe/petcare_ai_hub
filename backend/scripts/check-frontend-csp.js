'use strict';
const fs = require('node:fs');
const path = require('node:path');

const frontendDir = path.resolve(__dirname, '../../frontend');

/** R5: quét MỌI trang HTML của frontend (index.html + pages/*.html), không dùng danh sách cứng dễ bị sót khi thêm trang. */
function listHtmlFiles() {
  const out = ['index.html'];
  const pagesDir = path.join(frontendDir, 'pages');
  if (fs.existsSync(pagesDir)) {
    for (const f of fs.readdirSync(pagesDir).sort()) {
      if (f.endsWith('.html')) out.push(`pages/${f}`);
    }
  }
  return out;
}
const htmlFiles = listHtmlFiles();

// R5: `style-src` KHÔNG còn 'unsafe-inline' → trình duyệt chặn thuộc tính style="", thẻ <style> và setAttribute('style').
// Gán qua CSSOM (el.style.width = ..., el.style.setProperty(...)) VẪN được phép, nên không bị cấm ở đây.
// Thẻ mở có thuộc tính style (cả thẻ nằm trong chuỗi mẫu JS, kể cả thẻ trải nhiều dòng trong HTML).
const STYLE_ATTR_IN_TAG = /<[a-zA-Z][^<>]*?\sstyle\s*=/i;
// Chuỗi HTML bị cắt dòng/ghép: ` style="` / ` style='` / ` style=\"` ngay trong mã JS.
const STYLE_ATTR_IN_STRING = /\sstyle=[\\"'`]/i;
const STYLE_TAG = /<style[\s>]/i;
const SET_ATTRIBUTE_STYLE = /setAttribute\(\s*['"`]style['"`]/i;
const CSS_TEXT = /\bcssText\b/;
const CREATE_STYLE_ELEMENT = /createElement\(\s*['"`]style['"`]\s*\)/i;
const EXTERNAL_STYLESHEET = /<link\b[^>]*\brel\s*=\s*["']stylesheet["'][^>]*>/gi;
const STYLESHEET_ALLOWED_HOST = /^https:\/\/fonts\.googleapis\.com\//;

function stripHtmlComments(html) {
  return html.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
}

function getAllJsFiles(dir) {
  let results = [];
  const list = fs.readdirSync(dir);
  for (const file of list) {
    const fullPath = path.join(dir, file);
    const stat = fs.statSync(fullPath);
    if (stat && stat.isDirectory()) {
      results = results.concat(getAllJsFiles(fullPath));
    } else if (file.endsWith('.js')) {
      results.push(fullPath);
    }
  }
  return results;
}

function verifyFrontendCsp() {
  const issues = [];

  // 1. Verify HTML files
  for (const rel of htmlFiles) {
    const p = path.join(frontendDir, rel);
    if (!fs.existsSync(p)) {
      issues.push(`[MISSING HTML] ${rel}`);
      continue;
    }
    const html = fs.readFileSync(p, 'utf8');

    // Inline <script> without src
    const inlineScriptMatch = html.match(/<script(?![^>]*src=)[\s\S]*?>[\s\S]*?<\/script>/gi);
    if (inlineScriptMatch) {
      issues.push(`[INLINE SCRIPT in HTML] ${rel}: ${inlineScriptMatch.join(', ')}`);
    }

    // Inline event handlers on...=
    const inlineHandlers = html.match(/\son[a-z]+\s*=\s*['"][^'"]*['"]/gi);
    if (inlineHandlers) {
      issues.push(`[INLINE HANDLER in HTML] ${rel}: ${inlineHandlers.join(', ')}`);
    }

    // javascript: pseudo-protocols
    const jsHrefs = html.match(/href\s*=\s*['"]javascript:/gi);
    if (jsHrefs) {
      issues.push(`[JAVASCRIPT PSEUDO-PROTOCOL in HTML] ${rel}: ${jsHrefs.join(', ')}`);
    }

    // R5: không style="", không <style> trong HTML (comment HTML được bỏ qua)
    const htmlNoComments = stripHtmlComments(html);
    if (STYLE_ATTR_IN_TAG.test(htmlNoComments)) {
      issues.push(`[INLINE STYLE ATTRIBUTE in HTML] ${rel}: thuộc tính style="" bị CSP style-src chặn, hãy dùng lớp CSS`);
    }
    if (STYLE_TAG.test(htmlNoComments)) {
      issues.push(`[STYLE TAG in HTML] ${rel}: thẻ <style> bị CSP style-src chặn, hãy đưa vào tệp CSS`);
    }
    for (const m of htmlNoComments.matchAll(EXTERNAL_STYLESHEET)) {
      const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(m[0]);
      if (href && /^(https?:)?\/\//i.test(href[1]) && !STYLESHEET_ALLOWED_HOST.test(href[1])) {
        issues.push(`[EXTERNAL STYLESHEET in HTML] ${rel} -> "${href[1]}" (style-src chỉ cho 'self' và https://fonts.googleapis.com)`);
      }
    }

    // Script refs exist
    const srcMatches = [...html.matchAll(/<script[^>]+src=['"]([^'"]+)['"]/gi)];
    for (const m of srcMatches) {
      const scriptSrc = m[1];
      if (scriptSrc.startsWith('http')) continue;
      const baseDir = path.dirname(p);
      const resolvedScript = scriptSrc.startsWith('/')
        ? path.join(frontendDir, scriptSrc.slice(1))
        : path.resolve(baseDir, scriptSrc);
      if (!fs.existsSync(resolvedScript)) {
        issues.push(`[BROKEN SCRIPT REF in HTML] ${rel} -> "${scriptSrc}"`);
      }
    }
  }

  // 2. Verify all JS files in frontend/js/**/*.js
  const jsDir = path.join(frontendDir, 'js');
  const jsFiles = getAllJsFiles(jsDir);

  const inlineHandlerRegex = /\son[a-z]+\s*=\s*["']/i;
  const jsPseudoProtocolRegex = /javascript:/i;

  for (const jsPath of jsFiles) {
    const rel = path.relative(frontendDir, jsPath).replace(/\\/g, '/');
    const content = fs.readFileSync(jsPath, 'utf8');

    const lines = content.split('\n');
    lines.forEach((line, idx) => {
      if (inlineHandlerRegex.test(line)) {
        issues.push(`[INLINE HANDLER in JS string] ${rel}:${idx + 1} -> ${line.trim()}`);
      }
      if (jsPseudoProtocolRegex.test(line)) {
        issues.push(`[JAVASCRIPT PSEUDO-PROTOCOL in JS string] ${rel}:${idx + 1} -> ${line.trim()}`);
      }
      // R5: kiểm style nội tuyến (CSP style-src không còn 'unsafe-inline')
      if (STYLE_ATTR_IN_TAG.test(line) || STYLE_ATTR_IN_STRING.test(line)) {
        issues.push(`[INLINE STYLE ATTRIBUTE in JS string] ${rel}:${idx + 1} -> ${line.trim()}`);
      }
      if (STYLE_TAG.test(line)) issues.push(`[STYLE TAG in JS string] ${rel}:${idx + 1} -> ${line.trim()}`);
      if (SET_ATTRIBUTE_STYLE.test(line)) issues.push(`[setAttribute('style') in JS] ${rel}:${idx + 1} -> ${line.trim()}`);
      if (CSS_TEXT.test(line)) issues.push(`[cssText in JS] ${rel}:${idx + 1} -> ${line.trim()}`);
      if (CREATE_STYLE_ELEMENT.test(line)) issues.push(`[createElement('style') in JS] ${rel}:${idx + 1} -> ${line.trim()}`);
    });
  }

  return { ok: issues.length === 0, issues };
}

if (require.main === module) {
  console.log('=== VERIFYING FRONTEND CSP COMPLIANCE (NO INLINE SCRIPT / HANDLER / STYLE) ===');
  const { ok, issues } = verifyFrontendCsp();
  if (!ok) {
    console.error('\nVerification failed! Issues found:');
    issues.forEach((iss) => console.error(' - ' + iss));
    process.exit(1);
  }
  console.log(`\nAll ${htmlFiles.length} HTML pages and all frontend JS files comply with CSP (script-src 'self', style-src without 'unsafe-inline'): no inline script, handler, style attribute or <style> tag.`);
}

module.exports = { verifyFrontendCsp, htmlFiles, listHtmlFiles, getAllJsFiles, STYLE_ATTR_IN_TAG, STYLE_ATTR_IN_STRING };
