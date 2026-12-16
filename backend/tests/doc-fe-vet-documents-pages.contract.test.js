'use strict';

/**
 * DOC-FE v2 — giao diện hồ sơ giấy tờ của bác sĩ (Giai đoạn F-9).
 * Nạp script THẬT theo <script src> của HTML thật; fetch trỏ về app thật + DB giả; KHÔNG stub Dialog/Fmt/Toast/Api
 * (QUY TẮC 11, 13e). `harness.baseUrl` đã gồm /api/v1.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startTestApp } = require('./helpers/harness');
const { createFakeStorageService } = require('./helpers/fake-storage');
const { openPage, FRONTEND } = require('./helpers/page-dom');

const NOW = new Date('2026-06-10T03:00:00.000Z');
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'ascii');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const XSS = '<img src=x onerror=alert(1)>';
const XSS_ESCAPED = '&lt;img src=x onerror=alert(1)&gt;';
const SRC = (f) => fs.readFileSync(path.join(FRONTEND, f), 'utf8');

const file = (buf, name, type) => new File([buf], name, { type });
const pdfFile = (name = 'ban-goc-bi-mat.pdf') => file(PDF, name, 'application/pdf');
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function setup() {
  const storage = createFakeStorageService();
  const app = await startTestApp({ now: NOW.toISOString(), storageService: storage });
  const { state } = app.testHelpers;
  state.providers.push({ id: 'f-a', name: 'Cơ sở A', area: 'Q1', type: 'clinic', isActive: true, isSample: false });
  const sess = (s) => ({ token: s.token, user: s.user });
  const open = (html, s, extra = {}) => openPage(app, { html, session: sess(s), now: NOW, withOpen: true, ...extra });
  const putDoc = async (s, type, buf = PDF, name = 'x.pdf') => {
    const fd = new FormData();
    fd.append('document', new Blob([buf]), name);
    const res = await fetch(`${app.baseUrl}/vet/profile/documents/${type}`, { method: 'PUT', headers: { Authorization: `Bearer ${s.token}` }, body: fd });
    return res.status;
  };
  return { app, state, storage, open, putDoc, h: app.testHelpers };
}

// ---------- (a) tĩnh + dịch vụ ----------
test('DOC-FE (a) tĩnh: script đúng thứ tự ở 4 trang; mã mới không có console./style=/res.data/inline handler/fetch trực tiếp', () => {
  for (const [page, js] of [['account.html', 'account-vet.js'], ['vet-facilities.html', 'vet-facilities.js'], ['admin-users.html', 'admin-users.js'], ['provider-vet-links.html', 'provider-vet-links.js']]) {
    const html = SRC(`pages/${page}`);
    const srcs = [...html.matchAll(/<script\s+src="([^"]+)"/g)].map((m) => m[1]);
    const idx = (n) => srcs.findIndex((s) => s.endsWith(n));
    assert.ok(idx('vet-document.service.js') > idx('api.config.js') && idx('api.config.js') >= 0, `${page}: dịch vụ phải đứng sau api.config.js`);
    assert.ok(idx('vet-document.service.js') < idx(js), `${page}: dịch vụ phải đứng trước ${js}`);
  }
  for (const f of ['js/services/vet-document.service.js', 'js/pages/account-vet.js', 'js/pages/vet-facilities.js', 'js/pages/admin-users.js', 'js/pages/provider-vet-links.js']) {
    const src = SRC(f);
    assert.ok(!/console\./.test(src), `${f}: console.`);
    assert.ok(!/style=/.test(src), `${f}: style=`);
    assert.ok(!/res\.data|\.data\?\./.test(src), `${f}: res.data`);
    assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(src), `${f}: inline handler`);
    assert.ok(!/blob:|createObjectURL/.test(src), `${f}: không tự tạo blob URL ngoài Api.openBlob`);
  }
  assert.ok(!/\bfetch\s*\(/.test(SRC('js/services/vet-document.service.js')), 'dịch vụ chỉ gọi Api.*');
  assert.ok(!/style=/.test(SRC('pages/account.html')));
  assert.ok(SRC('pages/account.html').includes('id="vetDocsCard"'));
});

test('DOC-FE (a) VetDocumentService: nhãn, validateFile (đuôi + MIME + 5 MB), describeFile không lộ tên tệp, đường dẫn Api', async () => {
  const calls = [];
  const ctx = {
    FormData,
    Api: {
      upload: (p, f, o) => { calls.push(['upload', p, o, [...f.entries()].map(([k]) => k)]); return Promise.resolve({}); },
      download: (p) => { calls.push(['download', p]); return Promise.resolve(null); },
      del: (p) => { calls.push(['del', p]); return Promise.resolve({}); }
    }
  };
  ctx.window = ctx;
  vm.runInNewContext(SRC('js/services/vet-document.service.js'), ctx);
  const S = ctx.VetDocumentService;
  assert.equal(S.labelOf('practice_license'), 'Chứng chỉ hành nghề (CCHN)');
  assert.equal(S.labelOf('degree'), 'Bằng chuyên môn');
  assert.equal(S.labelOf('other'), 'Giấy tờ khác');
  assert.equal(S.labelOf('license_renewal'), 'Tệp CCHN gia hạn');
  assert.equal(S.missingLabel('doc_degree'), 'Tệp bằng chuyên môn');

  const f = (name, type, size) => ({ name, type, size });
  assert.equal(S.validateFile(f('a.pdf', 'application/pdf', 1000)), null);
  assert.equal(S.validateFile(f('a.PNG', 'image/png', 1000)), null);
  assert.equal(S.validateFile(f('a.jpg', 'image/jpeg', 1000)), null);
  assert.equal(S.validateFile(f('a.jpeg', 'image/jpeg', 1000)), null);
  assert.equal(S.validateFile(f('a.pdf', 'application/pdf', 5 * 1024 * 1024)), null, 'đúng 5 MB hợp lệ');
  assert.equal(S.validateFile(f('a.pdf', 'application/pdf', 5 * 1024 * 1024 + 1)), 'Tệp vượt quá giới hạn 5 MB.');
  assert.equal(S.validateFile(f('a.exe', 'application/octet-stream', 10)), 'Chỉ chấp nhận tệp PDF, PNG hoặc JPG.');
  assert.equal(S.validateFile(f('a.pdf', 'text/plain', 10)), 'Chỉ chấp nhận tệp PDF, PNG hoặc JPG.');
  assert.equal(S.validateFile(f('a.png', 'application/pdf', 10)), 'Chỉ chấp nhận tệp PDF, PNG hoặc JPG.', 'đuôi không khớp MIME');
  assert.equal(S.validateFile(f('a.pdf', 'application/pdf', 0)), 'Tệp rỗng hoặc không đọc được.');
  assert.equal(S.validateFile(null), 'Vui lòng chọn một tệp.');
  assert.ok(!S.describeFile(f('ho-so-mat.pdf', 'application/pdf', 1536)).includes('ho-so-mat'));

  await S.upload('degree', PDF.length ? new Blob([PDF]) : null);
  await S.view('other');
  await S.remove('other');
  await S.adminView('v 1', 'license_renewal');
  await S.facilityView('v1', 'degree');
  assert.deepEqual(calls[0].slice(0, 2), ['upload', '/vet/profile/documents/degree']);
  assert.equal(calls[0][2].method, 'PUT');
  assert.deepEqual(calls[0][3], ['document']);
  assert.deepEqual(calls.slice(1).map((c) => c[1]), [
    '/vet/profile/documents/other', '/vet/profile/documents/other',
    '/admin/users/v%201/vet-documents/license_renewal', '/provider/vet-links/v1/documents/degree'
  ]);
});

// ---------- (a/b) trang tài khoản: thẻ hồ sơ giấy tờ ----------
test('DOC-FE bác sĩ: thẻ hồ sơ hai trạng thái, nhãn thiếu, không nút Xóa ở loại bắt buộc', async (t) => {
  const ctx = await setup();
  t.after(() => ctx.app.close());
  const vet = await ctx.app.loginStaff('vet');
  let page = await ctx.open('account.html', vet);
  assert.equal(page.el('vetDocsCard').hidden, false);
  const status = page.el('vetDocsStatus').textContent;
  assert.ok(status.includes('Hồ sơ chưa đầy đủ'));
  for (const label of ['Chuyên khoa', 'Bằng cấp &amp; chứng chỉ đào tạo', 'Số năm kinh nghiệm', 'Tệp chứng chỉ hành nghề (CCHN)', 'Tệp bằng chuyên môn']) {
    assert.ok(status.includes(label), `thiếu nhãn ${label}`);
  }
  // UI v3: thẻ "Hồ sơ giấy tờ" nay nằm TRƯỚC thẻ "Hồ sơ chuyên môn" trên trang; anchor vẫn trỏ đúng id, chỉ đổi hướng cuộn (xuống dưới thay vì lên trên).
  assert.ok(page.el('vetDocsStatus').innerHTML.includes('href="#vetProfileCard"'), 'trường chuyên môn trỏ về biểu mẫu (nay nằm phía dưới)');
  const rows = page.el('vetDocsBody').innerHTML;
  assert.equal(rows.split('class="vdoc-row"').length - 1, 3);
  assert.ok(rows.includes('Chưa tải tệp'));
  assert.ok(rows.includes('Bắt buộc') && rows.includes('Tùy chọn'));
  assert.ok(!rows.includes('data-action="doc-delete"'));
  assert.ok(!rows.includes('data-action="doc-view"'), 'chưa có tệp thì chưa có nút Xem');
  assert.ok(rows.includes('accept="application/pdf,image/png,image/jpeg"'));

  ctx.h.completeVetProfile(vet.user.id);
  page = await ctx.open('account.html', vet);
  assert.ok(page.el('vetDocsStatus').textContent.includes('Hồ sơ đã đủ để gửi yêu cầu liên kết'));
  const full = page.el('vetDocsBody').innerHTML;
  assert.ok(full.includes('Đã tải ngày'));
  assert.equal(full.split('Chỉ thay thế, không xóa.').length - 1, 2, 'ghi chú ở hai hàng bắt buộc');
  assert.ok(!full.includes('data-action="doc-delete"'), 'hàng bắt buộc không có nút Xóa');
  assert.ok(page.el('vetDocsCard').hidden === false);

  const customer = await ctx.app.registerAndLogin({});
  const cp = await ctx.open('account.html', customer);
  assert.equal(cp.el('vetDocsCard').hidden, true, 'khách không thấy thẻ giấy tờ bác sĩ');
});

test('DOC-FE bác sĩ: kiểm client (đuôi/MIME/5 MB) không gửi; tải lên đúng :type, multipart trường `document`; không lộ tên tệp gốc', async (t) => {
  const ctx = await setup();
  t.after(() => ctx.app.close());
  const vet = await ctx.app.loginStaff('vet');
  const page = await ctx.open('account.html', vet);
  const pick = (type, f) => page.fire('vetDocsCard', 'change', { id: `vdocInput-${type}`, dataset: { docInput: type }, files: [f], value: 'C:\\fakepath\\x' });
  const puts = () => page.getCalls('PUT', '/vet/profile/documents/');

  pick('degree', file(Buffer.from('MZ'), 'virus.exe', 'application/octet-stream'));
  await page.settle();
  assert.equal(puts().length, 0);
  assert.ok(page.el('vetDocsBody').innerHTML.includes('Chỉ chấp nhận tệp PDF, PNG hoặc JPG.'));
  assert.ok(page.el('vetDocsBody').innerHTML.includes('role="alert"'));
  assert.ok(/aria-describedby="vdocMeta-degree vdocErr-degree"/.test(page.el('vetDocsBody').innerHTML), 'lỗi gắn aria-describedby');

  pick('degree', file(Buffer.alloc(5 * 1024 * 1024 + 1), 'to.pdf', 'application/pdf'));
  await page.settle();
  assert.equal(puts().length, 0);
  assert.ok(page.el('vetDocsBody').innerHTML.includes('Tệp vượt quá giới hạn 5 MB.'));

  pick('degree', pdfFile());
  await page.settle(400);
  assert.equal(puts().length, 1);
  assert.ok(puts()[0].url.endsWith('/vet/profile/documents/degree'));
  assert.deepEqual(puts()[0].form.map((p) => [p.name, p.isFile]), [['document', true]]);
  assert.equal(ctx.storage.privateFiles.size, 1);
  const html = page.el('vetDocsBody').innerHTML;
  assert.ok(!html.includes('ban-goc-bi-mat'), 'không hiện lại tên tệp gốc');
  assert.ok(!html.includes('vet-docs/'), 'không lộ khóa/đường dẫn');
  assert.ok(!html.includes('vdocErr-degree'), 'lỗi cũ đã được xóa');
  assert.ok(page.el('vetDocsStatus').textContent.includes('Tệp bằng chuyên môn') === false, 'đã có bằng thì hết thiếu bằng');
  assert.ok(page.el('vetDocsStatus').textContent.includes('Tệp chứng chỉ hành nghề (CCHN)'), 'vẫn thiếu CCHN');
  assert.ok(page.getCalls('GET', '/auth/me').length >= 2, 'tải lại hồ sơ sau khi tải lên');
});

test('DOC-FE bác sĩ: chống gửi đúp; lỗi 413/422/403/409/429 hiển thị bằng chữ và thoát được trạng thái chờ', async (t) => {
  const ctx = await setup();
  t.after(() => ctx.app.close());
  const vet = await ctx.app.loginStaff('vet');
  let mode = null;
  const page = await ctx.open('account.html', vet, {
    fetchOverride: async (method, url) => {
      if (method === 'PUT' && url.includes('/vet/profile/documents/other') && mode) {
        return json(mode.status, { success: false, code: mode.code, message: mode.message });
      }
      return null;
    }
  });
  const pick = (type) => page.fire('vetDocsCard', 'change', { id: `vdocInput-${type}`, dataset: { docInput: type }, files: [pdfFile()], value: '' });
  const puts = () => page.getCalls('PUT', '/vet/profile/documents/degree');

  pick('degree'); pick('degree'); pick('degree');
  await page.settle(400);
  assert.equal(puts().length, 1, 'gửi nhiều lần liên tiếp chỉ tạo một yêu cầu');

  const cases = [
    [413, 'file_too_large', 'server nói gì cũng được', 'Tệp vượt quá giới hạn 5 MB.'],
    [422, 'validation', 'Nội dung tệp không phải PDF/PNG/JPG hợp lệ.', 'Nội dung tệp không phải PDF/PNG/JPG hợp lệ.'],
    [403, 'forbidden', 'Tài khoản bác sĩ chưa được kích hoạt hoặc đang bị khóa.', 'Tài khoản bác sĩ chưa được kích hoạt hoặc đang bị khóa.'],
    [409, 'renewal_pending', 'Đang có yêu cầu gia hạn chờ duyệt nên không thể thay tệp gia hạn.', 'Đang có yêu cầu gia hạn chờ duyệt nên không thể thay tệp gia hạn.'],
    [429, 'rate_limited', 'x', 'Bạn thao tác quá nhanh.']
  ];
  for (const [status, code, message, expected] of cases) {
    mode = { status, code, message };
    pick('other');
    await page.settle(300);
    const html = page.el('vetDocsBody').innerHTML;
    assert.ok(html.includes(expected), `${status}: thiếu "${expected}"`);
    assert.ok(!html.includes('is-loading') && !/data-action="doc-pick"[^>]*disabled/.test(html), `${status}: nút phải mở khóa lại`);
  }
  // XSS: thông điệp server không chạy thành HTML
  mode = { status: 422, code: 'validation', message: XSS };
  pick('other');
  await page.settle(300);
  const x = page.el('vetDocsBody').innerHTML;
  assert.ok(x.includes(XSS_ESCAPED) && !x.includes(XSS));
});

test('DOC-FE bác sĩ: thay tệp có xác nhận (hủy → 0 PUT); xóa chỉ ở `other` và có xác nhận', async (t) => {
  const ctx = await setup();
  t.after(() => ctx.app.close());
  const vet = await ctx.app.loginStaff('vet');
  assert.equal(await ctx.putDoc(vet, 'degree'), 200);
  assert.equal(await ctx.putDoc(vet, 'other'), 200);
  const page = await ctx.open('account.html', vet);
  const pick = (type) => page.fire('vetDocsCard', 'change', { id: `vdocInput-${type}`, dataset: { docInput: type }, files: [pdfFile()], value: '' });

  pick('degree');
  await page.settle();
  assert.equal(page.dialogs.length, 1);
  const dlg = page.dialogs[0];
  assert.equal(dlg.querySelector('#confirmTitle').textContent, 'Thay Bằng chuyên môn');
  assert.equal(dlg.querySelector('#confirmText').textContent, 'Cơ sở đã liên kết hoặc đang xét yêu cầu của bạn sẽ thấy tệp mới.');
  dlg.fire('click', { target: dlg.querySelector('[data-act="cancel"]') });
  await page.settle(450);
  assert.equal(page.getCalls('PUT', '/documents/degree').length, 0);

  pick('degree');
  await page.settle();
  const dlg2 = page.dialogs[1];
  dlg2.fire('click', { target: dlg2.querySelector('[data-act="ok"]') });
  await page.settle(500);
  assert.equal(page.getCalls('PUT', '/documents/degree').length, 1);

  const html = page.el('vetDocsBody').innerHTML;
  assert.equal(html.split('data-action="doc-delete"').length - 1, 1, 'chỉ một nút Xóa');
  assert.ok(/data-action="doc-delete"[^>]*data-doc-type="other"/.test(html));

  page.click('vetDocsCard', 'doc-delete', { docType: 'degree' });
  await page.settle();
  assert.equal(page.dialogs.length, 2, 'loại bắt buộc: không mở hộp xóa');
  assert.equal(page.getCalls('DELETE').length, 0);

  page.click('vetDocsCard', 'doc-delete', { docType: 'other' });
  await page.settle();
  const del = page.dialogs[2];
  assert.equal(del.querySelector('#confirmTitle').textContent, 'Xóa Giấy tờ khác');
  del.fire('click', { target: del.querySelector('[data-act="cancel"]') });
  await page.settle(450);
  assert.equal(page.getCalls('DELETE').length, 0);
  page.click('vetDocsCard', 'doc-delete', { docType: 'other' });
  await page.settle();
  const del2 = page.dialogs[3];
  del2.fire('click', { target: del2.querySelector('[data-act="ok"]') });
  await page.settle(500);
  assert.equal(page.getCalls('DELETE', '/vet/profile/documents/other').length, 1);
  assert.ok(!page.el('vetDocsBody').innerHTML.includes('data-action="doc-delete"'));
});

test('DOC-FE bác sĩ: xem tệp mở tab TRƯỚC rồi tải blob; 404 đóng tab và báo lỗi', async (t) => {
  const ctx = await setup();
  t.after(() => ctx.app.close());
  const vet = await ctx.app.loginStaff('vet');
  assert.equal(await ctx.putDoc(vet, 'degree', PNG, 'a.png'), 200);
  ctx.h.completeVetProfile(vet.user.id, { types: ['practice_license'] }); // CCHN chỉ là dòng giả: không có tệp thật
  const page = await ctx.open('account.html', vet);

  page.click('vetDocsCard', 'doc-view', { docType: 'degree' });
  await page.settle(300);
  assert.equal(page.openedTabs.length, 1);
  assert.ok(page.openedTabs[0].location.href.startsWith('blob:'), 'blob URL do Api.openBlob tạo');
  assert.equal(page.getCalls('GET', '/vet/profile/documents/degree').length, 1);

  page.click('vetDocsCard', 'doc-view', { docType: 'practice_license' });
  await page.settle(300);
  assert.equal(page.openedTabs.length, 2);
  assert.equal(page.openedTabs[1].closed, true, '404 → đóng tab đã mở');
  assert.ok(page.el('vetDocsBody').innerHTML.includes('Không tìm thấy tệp. Vui lòng tải lên lại.'));
});

// ---------- (b) gia hạn CCHN ----------
async function renewalSetup(t, { types = ['practice_license', 'degree'] } = {}) {
  const ctx = await setup();
  t.after(() => ctx.app.close());
  const vet = await ctx.app.loginStaff('vet');
  const u = ctx.state.users.find((x) => x.id === vet.user.id);
  u.orgLicenseExpiresOn = '2026-12-31';
  ctx.h.completeVetProfile(vet.user.id, { types });
  return { ...ctx, vet, u };
}
const submitRenewal = async (page, date, f) => {
  if (f) { page.el('vetProfRenewalFile').files = [f]; page.el('vetProfRenewalFile').fire('change'); }
  page.el('vetProfLicenseExpires').value = date;
  page.el('vetProfileForm').fire('submit');
  await page.settle(500);
};

test('DOC-FE gia hạn: thiếu tệp → chặn ở client; có tệp → tải license_renewal TRƯỚC rồi PUT /auth/me; sau đó khóa thay/xóa', async (t) => {
  const c = await renewalSetup(t);
  const page = await c.open('account.html', c.vet);
  assert.ok(page.el('vetRenewalState').textContent.includes('Chọn tệp CCHN mới'));

  await submitRenewal(page, '2028-01-01');
  assert.equal(page.calls.filter((x) => x.method === 'PUT').length, 0, 'không gửi gì khi thiếu tệp');
  assert.ok(page.el('vetProfRenewalFile-error').textContent.includes('Vui lòng chọn tệp CCHN mới'));

  await submitRenewal(page, '2028-01-01', pdfFile());
  const order = page.calls.filter((x) => x.method === 'PUT').map((x) => x.url.replace(/^.*\/api\/v1/, ''));
  assert.deepEqual(order, ['/vet/profile/documents/license_renewal', '/auth/me'], 'tải tệp trước, PUT /auth/me sau');
  const putMe = page.calls.find((x) => x.method === 'PUT' && x.url.endsWith('/auth/me'));
  assert.deepEqual(putMe.body, { licenseExpiresOn: '2028-01-01' });
  assert.ok(!JSON.stringify(putMe.body).includes('ban-goc'));
  assert.ok(page.el('vetProfPendingNote').textContent.includes('Đang chờ quản trị viên xác nhận'));
  assert.equal(page.el('vetProfRenewalFile').disabled, true, 'đang chờ duyệt: khóa chọn tệp');
  assert.equal(page.el('vetRenewalClearBtn').hidden, true, 'đang chờ duyệt: không có nút xóa tệp gia hạn');
  assert.ok(page.el('vetRenewalState').textContent.includes('Đang chờ quản trị viên xác nhận'));

  // server vẫn chặn: thay tệp gia hạn khi đang chờ → 409 renewal_pending
  const fd = new FormData();
  fd.append('document', new Blob([PNG]), 'b.png');
  const res = await fetch(`${c.app.baseUrl}/vet/profile/documents/license_renewal`, { method: 'PUT', headers: { Authorization: `Bearer ${c.vet.token}` }, body: fd });
  assert.equal(res.status, 409);
});

test('DOC-FE gia hạn: bước PUT lỗi vẫn GIỮ tệp đã tải (không tải lại khi gửi lại)', async (t) => {
  const c = await renewalSetup(t);
  let failOnce = true;
  const page = await c.open('account.html', c.vet, {
    fetchOverride: async (method, url) => {
      if (failOnce && method === 'PUT' && url.endsWith('/auth/me')) {
        failOnce = false;
        return json(422, { success: false, code: 'validation', message: 'Vui lòng kiểm tra lại các trường được đánh dấu.', errors: { licenseExpiresOn: 'Ngày hết hạn mới phải sau ngày hết hạn hiện tại.' } });
      }
      return null;
    }
  });
  await submitRenewal(page, '2026-11-01', pdfFile());
  assert.equal(page.getCalls('PUT', '/documents/license_renewal').length, 1);
  assert.equal(c.storage.privateFiles.size, 1, 'tệp gia hạn còn trên máy chủ (hai dòng còn lại là fixture giả)');
  assert.ok(page.el('vetRenewalState').textContent.includes('Đã tải tệp gia hạn; vui lòng sửa ngày rồi gửi lại.'));
  assert.ok(page.el('vetProfLicenseExpires-error').textContent.includes('Ngày hết hạn mới phải sau ngày hết hạn hiện tại.'));
  assert.equal(page.getCalls('PUT', '/auth/me').length, 1);

  page.el('vetProfLicenseExpires').value = '2028-01-01';
  page.el('vetProfileForm').fire('submit');
  await page.settle(500);
  assert.equal(page.getCalls('PUT', '/documents/license_renewal').length, 1, 'không tải lại tệp');
  assert.equal(page.getCalls('PUT', '/auth/me').length, 2);
  assert.ok(page.el('vetProfPendingNote').textContent.includes('Đang chờ quản trị viên xác nhận'));
});

test('DOC-FE gia hạn: tệp mồ côi → thông báo + nút Xóa tệp gia hạn (có xác nhận); renewal_document_required của server → thông điệp rõ', async (t) => {
  const c = await renewalSetup(t, { types: ['practice_license', 'degree', 'license_renewal'] });
  const page = await c.open('account.html', c.vet, {
    fetchOverride: async (method, url) => {
      if (method === 'PUT' && url.endsWith('/auth/me')) {
        return json(422, { success: false, code: 'renewal_document_required', message: 'Vui lòng tải tệp CCHN mới trước khi xin gia hạn.', errors: { licenseExpiresOn: 'Vui lòng tải tệp CCHN mới trước khi xin gia hạn.' } });
      }
      return null;
    }
  });
  assert.ok(page.el('vetRenewalState').textContent.includes('Đã tải tệp gia hạn nhưng chưa gửi yêu cầu'));
  assert.equal(page.el('vetRenewalClearBtn').hidden, false);

  await submitRenewal(page, '2028-01-01');
  assert.equal(page.getCalls('PUT', '/documents/license_renewal').length, 0, 'đã có tệp mồ côi: gửi tiếp không tải lại');
  assert.ok(page.el('vetProfRenewalFile-error').textContent.includes('Vui lòng tải tệp CCHN mới trước khi xin gia hạn.'));
  assert.equal(page.el('vetProfLicenseExpires-error').textContent, '', 'thông điệp nằm ở khối tệp, không lặp ở ô ngày');

  page.el('vetRenewalClearBtn').fire('click');
  await page.settle();
  const dlg = page.dialogs[0];
  assert.equal(dlg.querySelector('#confirmTitle').textContent, 'Xóa tệp gia hạn');
  dlg.fire('click', { target: dlg.querySelector('[data-act="cancel"]') });
  await page.settle(450);
  assert.equal(page.getCalls('DELETE').length, 0);
  page.el('vetRenewalClearBtn').fire('click');
  await page.settle();
  const dlg2 = page.dialogs[1];
  dlg2.fire('click', { target: dlg2.querySelector('[data-act="ok"]') });
  await page.settle(500);
  assert.equal(page.getCalls('DELETE', '/vet/profile/documents/license_renewal').length, 1);
  assert.equal(page.el('vetRenewalClearBtn').hidden, true);
  assert.ok(page.el('vetRenewalState').textContent.includes('Chọn tệp CCHN mới'));
});

test('DOC-FE gia hạn: tệp chọn sai định dạng bị chặn ở client; chọn tệp mà không nhập ngày không gửi gì', async (t) => {
  const c = await renewalSetup(t);
  const page = await c.open('account.html', c.vet);
  page.el('vetProfRenewalFile').files = [file(Buffer.from('MZ'), 'x.exe', 'application/octet-stream')];
  page.el('vetProfRenewalFile').fire('change');
  assert.ok(page.el('vetProfRenewalFile-error').textContent.includes('Chỉ chấp nhận tệp PDF, PNG hoặc JPG.'));

  page.el('vetProfRenewalFile').files = [pdfFile()];
  page.el('vetProfRenewalFile').fire('change');
  assert.equal(page.el('vetProfRenewalFile-error').hidden, true);
  assert.ok(page.el('vetRenewalState').textContent.includes('Đã chọn tệp CCHN mới (PDF'));
  assert.ok(!page.el('vetRenewalState').textContent.includes('ban-goc-bi-mat'));
  page.el('vetProfileForm').fire('submit');
  await page.settle(300);
  assert.equal(page.calls.filter((x) => x.method === 'PUT').length, 0);
  assert.ok(page.el('vetProfLicenseExpires-error').textContent.includes('Nhập ngày hết hạn mới'));
});

// ---------- (c) cổng xin liên kết ----------
test('DOC-FE vet-facilities: khóa nút khi hồ sơ thiếu (kèm lý do + liên kết); mở khi đủ; 422 profile_incomplete từ server vẫn hiện nhắc', async (t) => {
  const ctx = await setup();
  t.after(() => ctx.app.close());
  const { state } = ctx;
  state.providers.push({ id: 'p-d1', name: 'Phòng khám D1', area: 'Q2', type: 'clinic', isActive: true, isSample: false });
  state.providers.push({ id: 'p-d2', name: 'Phòng khám D2', area: 'Q3', type: 'clinic', isActive: true, isSample: false });
  const vet = await ctx.app.loginStaff('vet');
  state.vetFacilities.push({ vetId: vet.user.id, providerId: 'p-d2', status: 'rejected', requestedAt: '2026-05-01T12:00:00.000Z', decidedAt: '2026-05-02T12:00:00.000Z' });

  let page = await ctx.open('vet-facilities.html', vet);
  const notice = page.el('vfacProfileNotice').innerHTML;
  assert.ok(notice.includes('Hồ sơ chưa đầy đủ'));
  assert.ok(notice.includes('Tệp bằng chuyên môn') && notice.includes('Chuyên khoa'));
  assert.ok(notice.includes('href="account.html#vetDocsCard"') && notice.includes('Bổ sung hồ sơ'));
  const results = page.el('facilityResults').innerHTML;
  assert.ok(results.includes('data-action="request-link"'));
  assert.ok(!/data-action="request-link"[^>]*>/.test(results.replace(/data-action="request-link"[^>]* disabled>/g, '')), 'mọi nút Gửi yêu cầu đều khóa');
  assert.ok(/data-action="resend-request"[^>]* disabled>/.test(page.el('myFacilitiesList').innerHTML), 'Gửi lại yêu cầu cũng khóa');

  ctx.h.completeVetProfile(vet.user.id);
  page = await ctx.open('vet-facilities.html', vet);
  assert.equal(page.el('vfacProfileNotice').innerHTML, '');
  assert.ok(!/data-action="request-link"[^>]* disabled>/.test(page.el('facilityResults').innerHTML));
  assert.ok(!/data-action="resend-request"[^>]* disabled>/.test(page.el('myFacilitiesList').innerHTML));

  // server là nguồn cuối: hồ sơ bị rút bớt tệp sau khi trang đã mở → 422 profile_incomplete + data.missing
  state.vetDocuments = state.vetDocuments.filter((d) => !(d.vetId === vet.user.id && d.type === 'degree'));
  page.click('vetFacilitiesRoot', 'request-link', { providerId: 'p-d1' });
  await page.settle(500);
  assert.equal(page.getCalls('POST', '/vet/facilities/requests').length, 1);
  const n2 = page.el('vfacProfileNotice').innerHTML;
  assert.ok(n2.includes('Hồ sơ chưa đầy đủ') && n2.includes('Tệp bằng chuyên môn'));
  assert.ok(!/data-action="request-link"[^>]*[^d]>/.test(page.el('facilityResults').innerHTML.replace(/ disabled>/g, '#>')) || page.el('facilityResults').innerHTML.includes(' disabled>'));
  assert.ok(/data-action="request-link"[^>]* disabled>/.test(page.el('facilityResults').innerHTML), 'nút thoát trạng thái chờ và bị khóa vì hồ sơ thiếu');
});

// ---------- (d) admin ----------
test('DOC-FE admin: nút xem theo `documents`, nhãn thiếu, tệp gia hạn cạnh duyệt/từ chối, ghi chú yêu cầu cũ, 404', async (t) => {
  const ctx = await setup();
  t.after(() => ctx.app.close());
  const admin = await ctx.app.loginStaff('admin');
  const vA = await ctx.app.loginStaff('vet');
  const vB = await ctx.app.loginStaff('vet');
  const vC = await ctx.app.loginStaff('vet');
  for (const v of [vA, vB, vC]) {
    const u = ctx.state.users.find((x) => x.id === v.user.id);
    u.fullName = `BS ${v.user.id.slice(0, 4)}`;
  }
  ctx.state.users.find((x) => x.id === vB.user.id).fullName = `BS ${XSS}`;
  assert.equal(await ctx.putDoc(vA, 'practice_license', PNG, 'a.png'), 200);
  assert.equal(await ctx.putDoc(vA, 'degree', PDF), 200);
  assert.equal(await ctx.putDoc(vA, 'license_renewal', PDF), 200);
  ctx.state.users.find((x) => x.id === vA.user.id).pendingLicenseExpiresOn = '2028-01-01';
  ctx.h.completeVetProfile(vB.user.id, { types: ['practice_license'] }); // dòng giả, không có tệp thật
  ctx.state.users.find((x) => x.id === vC.user.id).pendingLicenseExpiresOn = '2028-02-02'; // yêu cầu cũ, không có tệp

  const page = await ctx.open('admin-users.html', admin);
  const html = page.el('userListContainer').innerHTML;
  const card = (id) => { const i = html.indexOf(id); return html.slice(Math.max(0, html.lastIndexOf('<li', i)), html.indexOf('</li>', i)); };
  const a = card(vA.user.id);
  assert.ok(a.includes('Xem CCHN') && a.includes('Xem bằng chuyên môn'));
  assert.ok(!a.includes('Xem giấy tờ khác'));
  assert.ok(a.includes('data-doc-type="license_renewal"') && a.includes('Xem tệp CCHN gia hạn'));
  assert.ok(a.indexOf('approve-renewal') < a.indexOf('Xem tệp CCHN gia hạn') || a.indexOf('reject-renewal') < a.indexOf('Xem tệp CCHN gia hạn'), 'nút xem nằm cạnh duyệt/từ chối');
  const b = card(vB.user.id);
  assert.ok(b.includes('Xem CCHN') && b.includes('Chưa có bằng'));
  assert.ok(!b.includes(XSS) && b.includes(XSS_ESCAPED.slice(0, 20)), 'tên bác sĩ được escape');
  const cc = card(vC.user.id);
  assert.ok(cc.includes('Chưa có CCHN') && cc.includes('Chưa có bằng'));
  assert.ok(cc.includes('Yêu cầu tạo trước khi bắt buộc kèm tệp'));
  assert.ok(!cc.includes('Xem tệp CCHN gia hạn'));
  assert.ok(!html.includes('admin-providers'), 'không lộ khóa tệp');

  page.click('userListContainer', 'view-vet-doc', { userId: vA.user.id, docType: 'license_renewal' });
  await page.settle(300);
  assert.equal(page.getCalls('GET', `/admin/users/${vA.user.id}/vet-documents/license_renewal`).length, 1);
  assert.ok(page.openedTabs[0].location.href.startsWith('blob:'));

  page.click('userListContainer', 'view-vet-doc', { userId: vB.user.id, docType: 'practice_license' });
  await page.settle(300);
  assert.equal(page.openedTabs[1].closed, true);
  assert.ok(page.toastTitles().includes('Bác sĩ chưa tải tệp hoặc tệp không còn.'));
});

// ---------- (e) cơ sở ----------
test('DOC-FE cơ sở: nút xem đúng 3 loại theo trạng thái liên kết, nhãn đủ/thiếu, "cập nhật sau khi duyệt", 404', async (t) => {
  const ctx = await setup();
  t.after(() => ctx.app.close());
  const prov = await ctx.app.loginStaff('provider');
  ctx.state.users.find((u) => u.id === prov.user.id).providerId = 'f-a';
  const vA = await ctx.app.loginStaff('vet');
  const vB = await ctx.app.loginStaff('vet');
  const vC = await ctx.app.loginStaff('vet');
  const link = (v, status, extra = {}) => ctx.state.vetFacilities.push({ vetId: v.user.id, providerId: 'f-a', status, requestedAt: '2026-05-01T00:00:00.000Z', decidedAt: status === 'pending' ? null : '2026-05-10T00:00:00.000Z', ...extra });
  link(vA, 'active');
  link(vB, 'active');
  link(vC, 'rejected');
  ctx.state.users.find((u) => u.id === vB.user.id).fullName = XSS;
  assert.equal(await ctx.putDoc(vA, 'practice_license', PNG, 'a.png'), 200);
  assert.equal(await ctx.putDoc(vA, 'degree', PDF), 200);
  assert.equal(await ctx.putDoc(vA, 'other', PDF), 200);
  assert.equal(await ctx.putDoc(vA, 'license_renewal', PDF), 200);
  ctx.h.completeVetProfile(vC.user.id);
  assert.equal(await ctx.putDoc(vB, 'practice_license', PNG, 'b.png'), 200);
  const rows = ctx.state.vetDocuments;
  rows.find((d) => d.vetId === vA.user.id && d.type === 'practice_license').updatedAt = '2026-05-01T00:00:00.000Z'; // trước khi duyệt
  rows.find((d) => d.vetId === vA.user.id && d.type === 'degree').updatedAt = '2026-06-01T00:00:00.000Z'; // sau khi duyệt
  rows.find((d) => d.vetId === vA.user.id && d.type === 'other').updatedAt = '2026-05-02T00:00:00.000Z'; // trước khi duyệt

  const page = await ctx.open('provider-vet-links.html', prov);
  const html = page.el('vlinkList').innerHTML;
  const card = (id) => { const i = html.indexOf(`<li class="vfac-card" data-vet-id="${id}">`); assert.ok(i >= 0, 'không có thẻ'); const n = html.indexOf('<li class="vfac-card"', i + 10); return html.slice(i, n < 0 ? html.length : n); };
  const a = card(vA.user.id);
  assert.ok(a.includes('Đủ giấy tờ bắt buộc'));
  assert.equal(a.split('data-action="view-vet-doc"').length - 1, 3);
  assert.ok(a.includes('Xem CCHN') && a.includes('Xem bằng chuyên môn') && a.includes('Xem giấy tờ khác'));
  assert.ok(!a.includes('license_renewal') && !a.includes('Tệp CCHN gia hạn'), 'cơ sở không thấy tệp gia hạn');
  assert.ok(a.includes('Cập nhật 01/06/2026') && a.includes('Cập nhật 01/05/2026'));
  assert.equal(a.split('Cập nhật sau khi duyệt liên kết').length - 1, 1, 'chỉ tệp cập nhật muộn hơn decidedAt mới có nhãn');
  const b = card(vB.user.id);
  assert.ok(b.includes('Thiếu: Bằng chuyên môn'));
  assert.ok(!b.includes(XSS) && b.includes('&lt;img'), 'tên bác sĩ được escape');

  const rej = await ctx.open('provider-vet-links.html', prov, { search: '?status=rejected' });
  assert.ok(!rej.el('vlinkList').innerHTML.includes('view-vet-doc'), 'hàng từ chối không có nút xem giấy tờ');

  page.click('providerVetLinksRoot', 'view-vet-doc', { vetId: vA.user.id, docType: 'degree' });
  await page.settle(300);
  assert.equal(page.getCalls('GET', `/provider/vet-links/${vA.user.id}/documents/degree`).length, 1);
  assert.ok(page.openedTabs[0].location.href.startsWith('blob:'));

  // liên kết bị gỡ sau khi trang đã mở → 404 giống nhau
  ctx.state.vetFacilities.find((l) => l.vetId === vA.user.id).status = 'removed';
  page.click('providerVetLinksRoot', 'view-vet-doc', { vetId: vA.user.id, docType: 'degree' });
  await page.settle(300);
  assert.equal(page.openedTabs[1].closed, true);
  assert.ok(page.el('vlinkNotice').textContent.includes('Không còn quyền hoặc tệp không còn.'));
});
