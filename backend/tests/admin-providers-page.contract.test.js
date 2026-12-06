'use strict';

/**
 * B3b — Contract trang admin-providers.html (admin gán / đổi / gỡ chuỗi chi nhánh).
 * Nạp script THẬT theo <script src> của HTML thật; fetch trỏ về app thật + DB giả (QUY TẮC 11, 13e):
 * không giả Dialog/Panel/Fmt/Toast/Api. Khẳng định bằng nội dung hiển thị và số lệnh gọi.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startTestApp } = require('./helpers/harness');
const { openPage, FRONTEND } = require('./helpers/page-dom');

const NOW = new Date('2026-06-10T03:00:00.000Z');
const XSS = '<img src=x onerror=alert(1)>';
const XSS_ESCAPED = '&lt;img src=x onerror=alert(1)&gt;';
const LIST = 'chainList';
const ROOT = 'chainRoot';

// ---------- (a) tĩnh ----------
test('B3b (a) tĩnh: admin-providers.html — script đúng thứ tự, CSS có định nghĩa, không res.data/style=/console./inline handler, nav chỉ ở admin', () => {
  const html = fs.readFileSync(path.join(FRONTEND, 'pages', 'admin-providers.html'), 'utf8');
  const srcs = [...html.matchAll(/<script\s+src="([^"]+)"/g)].map((m) => m[1]);
  for (const s of srcs) assert.ok(fs.existsSync(path.resolve(FRONTEND, 'pages', s)), `thiếu ${s}`);
  const idx = (n) => srcs.findIndex((s) => s.endsWith(n));
  const page = idx('admin-providers.js');
  assert.ok(page > 0);
  for (const n of ['format.js', 'toast.js', 'panel.js', 'pager.js', 'dialog.js', 'api.config.js', 'auth.service.js', 'admin-provider.service.js']) {
    assert.ok(idx(n) >= 0, `thiếu ${n}`);
    assert.ok(idx(n) < page, `${n} phải đứng trước admin-providers.js`);
  }
  assert.ok(idx('api.config.js') < idx('admin-provider.service.js'));
  assert.ok(html.includes('data-page-auth="admin"'));
  assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(html), 'inline handler trong HTML');
  assert.ok(!/style=/.test(html), 'style= trong HTML');

  for (const f of ['js/pages/admin-providers.js', 'js/services/admin-provider.service.js']) {
    const src = fs.readFileSync(path.join(FRONTEND, f), 'utf8');
    assert.ok(!/res\.data|\.data\?\./.test(src), `${f}: res.data`);
    assert.ok(!/console\./.test(src), `${f}: console.`);
    assert.ok(!/style=/.test(src), `${f}: style=`);
    assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(src), `${f}: inline handler`);
  }

  // mọi lớp CSS tiền tố chain- dùng trong JS/HTML đều có định nghĩa
  const css = fs.readdirSync(path.join(FRONTEND, 'css')).filter((f) => f.endsWith('.css'))
    .map((f) => fs.readFileSync(path.join(FRONTEND, 'css', f), 'utf8')).join('\n');
  const used = new Set();
  for (const f of [path.join(FRONTEND, 'js/pages/admin-providers.js'), path.join(FRONTEND, 'pages/admin-providers.html')]) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/class="([^"]+)"/g)) {
      for (const tok of m[1].replace(/\$\{[^}]+\}/g, ' ').split(/\s+/)) if (tok.startsWith('chain-')) used.add(tok);
    }
  }
  assert.ok(used.size > 5);
  for (const cls of used) assert.ok(new RegExp(`\\.${cls}(?![a-zA-Z0-9_-])`).test(css), `thiếu CSS .${cls}`);

  // nav: chỉ admin
  const header = fs.readFileSync(path.join(FRONTEND, 'js/components/header.js'), 'utf8');
  // H1: menu chính, ngăn kéo và chân trang dựng từ MỘT nguồn (NAV_BY_ROLE) nên chỉ còn đúng một dòng khai báo,
  // và nó phải nằm trong mục của vai trò admin.
  const lines = header.split('\n').filter((l) => l.includes('admin-providers.html'));
  assert.equal(lines.length, 1, 'một nguồn duy nhất trong NAV_BY_ROLE');
  const adminBlock = header.slice(header.indexOf('    admin: ['), header.indexOf('  };', header.indexOf('    admin: [')));
  assert.ok(adminBlock.includes('admin-providers.html'), 'admin-providers.html thuộc mục admin của NAV_BY_ROLE');
  for (const role of ['customer', 'provider', 'vet']) {
    const start = header.indexOf(`    ${role}: [`);
    assert.ok(start !== -1 && !header.slice(start, header.indexOf('\n    ],', start)).includes('admin-providers.html'), `${role} không có admin-providers`);
  }
  for (const f of ['admin-dashboard', 'admin-partners', 'admin-users']) {
    assert.ok(fs.readFileSync(path.join(FRONTEND, 'pages', `${f}.html`), 'utf8').includes('href="admin-providers.html"'), `${f}.html thiếu nav`);
  }
  for (const f of fs.readdirSync(path.join(FRONTEND, 'pages')).filter((x) => x.endsWith('.html') && !x.startsWith('admin-'))) {
    assert.ok(!fs.readFileSync(path.join(FRONTEND, 'pages', f), 'utf8').includes('admin-providers.html'), `${f} không được có nav chuỗi`);
  }
});

test('B3b admin-providers page contract (b–h)', async (t) => {
  const app = await startTestApp({ now: NOW.toISOString() });
  t.after(() => app.close());
  const { state } = app.testHelpers;
  const admin = await app.registerAndLogin({ role: 'admin' });
  const adminSession = { token: admin.token, user: { id: admin.user.id, role: 'admin', fullName: admin.user.fullName, email: admin.user.email } };

  const reset = (rows = []) => {
    state.providers.length = 0;
    for (const r of rows) state.providers.push({ area: 'Quận 1', isActive: true, isSample: false, ...r });
  };
  const open = (extra = {}) => openPage(app, { html: 'admin-providers.html', session: adminSession, now: NOW, ...extra });
  const listCalls = (page) => page.getCalls('GET', '/admin/providers?');
  const rowOf = (html, id) => {
    const start = html.indexOf(`<li class="chain-row" data-provider-id="${id}">`);
    assert.ok(start >= 0, `không có dòng ${id}`);
    const next = html.indexOf('<li class="chain-row"', start + 10);
    return html.slice(start, next < 0 ? html.length : next);
  };
  const count = (html, needle) => html.split(needle).length - 1;
  const patchApp = (id, parentProviderId) => app.call('PATCH', `/admin/providers/${id}/parent`, { token: admin.token, body: { parentProviderId } });
  const dialogOf = (page, n = 0) => page.dialogs[n];
  const pressDialog = (page, n, act) => { const d = dialogOf(page, n); d.fire('click', { target: d.querySelector(`[data-act="${act}"]`) }); };
  const pick = (page, value) => page.fire(ROOT, 'change', { dataset: { action: 'pick-parent' }, value });

  const chainRows = () => [
    { id: 'r1', name: 'Chuỗi Một' },
    { id: 'b1', name: 'Nhánh Một', parentProviderId: 'r1' },
    { id: 'b2', name: 'Nhánh Hai', parentProviderId: 'r1', isActive: false },
    { id: 's1', name: 'Độc Lập Một' },
    { id: 's2', name: 'Độc Lập Hai' },
    { id: 'sm', name: 'Mẫu', isSample: true }
  ];

  // ---------- (b) danh sách + nhãn chữ ----------
  await t.test('(b) nhãn chữ; cơ sở mẫu và cơ sở có chi nhánh không có nút gán; Xem chi nhánh gọi đúng GET …/branches', async () => {
    reset(chainRows());
    const page = await open();
    assert.equal(listCalls(page).length, 1);
    assert.ok(listCalls(page)[0].url.includes('limit=20'));
    const html = page.el(LIST).innerHTML;
    assert.equal(count(html, '<li class="chain-row"'), 6);

    const r1 = rowOf(html, 'r1');
    assert.ok(r1.includes('Chuỗi — 2 chi nhánh'), r1);
    assert.ok(r1.includes('Đang hoạt động'));
    assert.ok(!r1.includes('assign-chain') && !r1.includes('change-chain') && !r1.includes('remove-from-chain'));
    assert.ok(r1.includes('data-action="toggle-branches"') && r1.includes('Xem chi nhánh'));

    const b1 = rowOf(html, 'b1');
    assert.ok(b1.includes('Chi nhánh của Chuỗi Một'), b1);
    assert.ok(b1.includes('Gỡ khỏi chuỗi') && b1.includes('Đổi chuỗi'));
    assert.ok(!b1.includes('assign-chain'));
    assert.ok(rowOf(html, 'b2').includes('Tạm khóa'));

    const s1 = rowOf(html, 's1');
    assert.ok(s1.includes('Độc lập') && s1.includes('Gán vào chuỗi'));
    assert.ok(!s1.includes('toggle-branches'));

    const sm = rowOf(html, 'sm');
    assert.ok(sm.includes('Cơ sở mẫu'));
    assert.ok(sm.includes('Cơ sở mẫu không tham gia chuỗi'));
    assert.ok(!sm.includes('assign-chain') && !sm.includes('change-chain'));

    page.click(ROOT, 'toggle-branches', { providerId: 'r1' });
    await page.settle();
    const calls = page.getCalls('GET', '/admin/providers/r1/branches');
    assert.equal(calls.length, 1);
    const open1 = rowOf(page.el(LIST).innerHTML, 'r1');
    assert.ok(open1.includes('Nhánh Một') && open1.includes('Nhánh Hai'));
    assert.ok(open1.includes('Tạm khóa') && open1.includes('Ẩn chi nhánh'));
    assert.equal(count(open1, 'data-action="remove-branch"'), 2);

    page.click(ROOT, 'toggle-branches', { providerId: 'r1' });
    await page.settle(50);
    assert.ok(!rowOf(page.el(LIST).innerHTML, 'r1').includes('chain-branches'), 'thu gọn');
    assert.equal(page.getCalls('GET', '/admin/providers/r1/branches').length, 1);
  });

  // ---------- (c) gán ----------
  await t.test('(c) gán: chọn cha → ĐÚNG MỘT PATCH {parentProviderId}; Toast; tải lại GIỮ bộ lọc; options loại chính nó/cơ sở mẫu', async () => {
    reset(chainRows());
    const page = await open();
    page.el('chainFilter').value = 'standalone';
    page.el('chainFilter').fire('change');
    await page.settle();
    assert.ok(listCalls(page).pop().url.includes('chain=standalone'));

    page.click(ROOT, 'assign-chain', { providerId: 's1' });
    await page.settle();
    const optCall = listCalls(page).pop();
    assert.ok(optCall.url.includes('chain=root') && optCall.url.includes('limit=50'), optCall.url);
    const html = page.el(LIST).innerHTML;
    assert.ok(html.includes('chain-editor'));
    assert.ok(html.includes('<option value="r1"') && html.includes('<option value="s2"'));
    assert.ok(!html.includes('<option value="s1"'), 'loại chính nó');
    assert.ok(!html.includes('<option value="sm"'), 'loại cơ sở mẫu');
    assert.ok(!html.includes('<option value="b1"'), 'chi nhánh không phải ứng viên cha');

    // chưa chọn → không gọi API
    page.click(ROOT, 'save-parent');
    await page.settle(50);
    assert.equal(page.getCalls('PATCH').length, 0);
    assert.ok(page.el(LIST).innerHTML.includes('Vui lòng chọn cơ sở chuỗi cha'));

    pick(page, 'r1');
    page.click(ROOT, 'save-parent');
    page.click(ROOT, 'save-parent'); // bấm đúp
    await page.settle();
    const patches = page.getCalls('PATCH', '/admin/providers/s1/parent');
    assert.equal(patches.length, 1);
    assert.deepEqual(patches[0].body, { parentProviderId: 'r1' });
    assert.ok(page.toastTitles().includes('Đã cập nhật chuỗi'));
    const after = listCalls(page).pop().url;
    assert.ok(after.includes('chain=standalone'), `giữ bộ lọc: ${after}`);
    const html2 = page.el(LIST).innerHTML;
    assert.ok(!html2.includes('Độc Lập Một'), 's1 đã là chi nhánh nên rời bộ lọc Độc lập');
    assert.ok(!html2.includes('chain-editor'), 'đóng hàng soạn thảo');
    assert.equal(state.providers.find((p) => p.id === 's1').parentProviderId, 'r1');
  });

  await t.test('(c2) Đổi chuỗi: options loại cha hiện tại; PATCH body cha mới', async () => {
    reset(chainRows());
    const page = await open();
    page.click(ROOT, 'change-chain', { providerId: 'b1' });
    await page.settle();
    const html = page.el(LIST).innerHTML;
    assert.ok(html.includes('<option value="s1"') && html.includes('<option value="s2"'));
    assert.ok(!html.includes('<option value="r1"'), 'loại cha hiện tại');
    assert.ok(!html.includes('<option value="b1"'));
    pick(page, 's2');
    page.click(ROOT, 'save-parent');
    await page.settle();
    const patches = page.getCalls('PATCH', '/admin/providers/b1/parent');
    assert.equal(patches.length, 1);
    assert.deepEqual(patches[0].body, { parentProviderId: 's2' });
    assert.equal(state.providers.find((p) => p.id === 'b1').parentProviderId, 's2');
  });

  await t.test('(c3) Hủy hàng soạn thảo: 0 lệnh PATCH', async () => {
    reset(chainRows());
    const page = await open();
    page.click(ROOT, 'assign-chain', { providerId: 's1' });
    await page.settle();
    assert.ok(page.el(LIST).innerHTML.includes('chain-editor'));
    page.click(ROOT, 'cancel-edit');
    await page.settle(50);
    assert.ok(!page.el(LIST).innerHTML.includes('chain-editor'));
    assert.equal(page.getCalls('PATCH').length, 0);
  });

  // ---------- (d) gỡ ----------
  await t.test('(d) gỡ: hộp xác nhận thật (hủy → 0 lệnh gọi) → PATCH {parentProviderId:null}', async () => {
    reset(chainRows());
    const page = await open();
    page.click(ROOT, 'remove-from-chain', { providerId: 'b1' });
    await page.settle(50);
    assert.equal(page.dialogs.length, 1);
    assert.ok(dialogOf(page, 0)._subs.get('#confirmText').textContent.includes('Nhánh Một'));
    assert.equal(dialogOf(page, 0)._subs.get('[data-act="ok"]').textContent, 'Gỡ khỏi chuỗi');
    pressDialog(page, 0, 'cancel');
    await page.settle(450);
    assert.equal(page.getCalls('PATCH').length, 0, 'hủy hộp → không gọi API');

    page.click(ROOT, 'remove-from-chain', { providerId: 'b1' });
    await page.settle(50);
    assert.equal(page.dialogs.length, 2);
    pressDialog(page, 1, 'ok');
    await page.settle(450);
    const patches = page.getCalls('PATCH', '/admin/providers/b1/parent');
    assert.equal(patches.length, 1);
    assert.deepEqual(patches[0].body, { parentProviderId: null });
    assert.ok(page.toastTitles().includes('Đã gỡ khỏi chuỗi'));
    assert.equal(state.providers.find((p) => p.id === 'b1').parentProviderId || null, null);
    assert.ok(rowOf(page.el(LIST).innerHTML, 'b1').includes('Độc lập'));
  });

  await t.test('(d2) gỡ từng chi nhánh trong danh sách mở rộng, danh sách chi nhánh tải lại', async () => {
    reset(chainRows());
    const page = await open();
    page.click(ROOT, 'toggle-branches', { providerId: 'r1' });
    await page.settle();
    page.click(ROOT, 'remove-branch', { providerId: 'b2', parentId: 'r1' });
    await page.settle(50);
    assert.equal(page.dialogs.length, 1);
    pressDialog(page, 0, 'ok');
    await page.settle(450);
    const patches = page.getCalls('PATCH', '/admin/providers/b2/parent');
    assert.equal(patches.length, 1);
    assert.deepEqual(patches[0].body, { parentProviderId: null });
    const r1 = rowOf(page.el(LIST).innerHTML, 'r1');
    assert.ok(r1.includes('Chuỗi — 1 chi nhánh'), r1);
    assert.ok(r1.includes('Nhánh Một') && !r1.includes('Nhánh Hai'), 'danh sách chi nhánh tải lại');
  });

  // ---------- (e) lỗi server ----------
  await t.test('(e) 409 chain_depth: hiện thông điệp server, không đóng hàng soạn thảo', async () => {
    reset(chainRows());
    const page = await open();
    page.click(ROOT, 'assign-chain', { providerId: 's1' });
    await page.settle();
    pick(page, 's2');
    assert.equal((await patchApp('s2', 'r1')).status, 200); // s2 thành chi nhánh sau khi trang đã nạp
    page.click(ROOT, 'save-parent');
    await page.settle();
    assert.equal(page.getCalls('PATCH', '/admin/providers/s1/parent').length, 1);
    const html = page.el(LIST).innerHTML;
    assert.ok(html.includes('Chuỗi chi nhánh chỉ hỗ trợ tối đa 2 cấp.'), html);
    assert.ok(html.includes('chain-editor'), 'giữ hàng soạn thảo');
    assert.equal(state.providers.find((p) => p.id === 's1').parentProviderId || null, null);
  });

  await t.test('(e2) 409 chain_has_branches', async () => {
    reset(chainRows());
    const page = await open();
    page.click(ROOT, 'assign-chain', { providerId: 's1' });
    await page.settle();
    pick(page, 'r1');
    assert.equal((await patchApp('s2', 's1')).status, 200); // s1 có chi nhánh sau khi trang đã nạp
    page.click(ROOT, 'save-parent');
    await page.settle();
    const html = page.el(LIST).innerHTML;
    assert.ok(html.includes('Cơ sở đang có chi nhánh con, không thể trở thành chi nhánh của cơ sở khác.'), html);
    assert.ok(html.includes('chain-editor'));
  });

  await t.test('(e3) 409 sample_provider', async () => {
    reset(chainRows());
    const page = await open();
    page.click(ROOT, 'assign-chain', { providerId: 's1' });
    await page.settle();
    pick(page, 'r1');
    state.providers.find((p) => p.id === 'r1').isSample = true;
    page.click(ROOT, 'save-parent');
    await page.settle();
    const html = page.el(LIST).innerHTML;
    assert.ok(html.includes('Cơ sở mẫu không tham gia chuỗi chi nhánh.'), html);
    assert.ok(html.includes('chain-editor'));
  });

  await t.test('(e4) 422 errors.parentProviderId gắn vào ô chọn, không đóng hàng soạn thảo', async () => {
    reset(chainRows());
    const page = await open();
    page.click(ROOT, 'assign-chain', { providerId: 's1' });
    await page.settle();
    pick(page, 's2');
    state.providers.splice(state.providers.findIndex((p) => p.id === 's2'), 1); // cha biến mất
    page.click(ROOT, 'save-parent');
    await page.settle();
    const html = page.el(LIST).innerHTML;
    assert.ok(/class="chain-field-error"[^>]*>Cơ sở cha không tồn tại\./.test(html), html);
    assert.ok(html.includes('aria-invalid="true"'));
    assert.ok(html.includes('chain-editor'));
  });

  await t.test('(e5) 404 (cơ sở không còn): Toast thông điệp + tải lại danh sách', async () => {
    reset(chainRows());
    const page = await open();
    page.click(ROOT, 'assign-chain', { providerId: 's1' });
    await page.settle();
    pick(page, 'r1');
    state.providers.splice(state.providers.findIndex((p) => p.id === 's1'), 1);
    const before = listCalls(page).length;
    page.click(ROOT, 'save-parent');
    await page.settle();
    assert.ok(page.toastMessages().includes('Không tìm thấy cơ sở.') || page.toastTitles().includes('Không tìm thấy cơ sở.'));
    assert.equal(listCalls(page).length, before + 1, 'tải lại danh sách');
    const html = page.el(LIST).innerHTML;
    assert.ok(!html.includes('Độc Lập Một') && !html.includes('chain-editor'));
  });

  // ---------- (f) bộ lọc, tìm kiếm, phân trang ----------
  await t.test('(f) q và chain gửi đúng query; về trang 1', async () => {
    reset(chainRows());
    const page = await open();
    page.el('chainSearch').value = '  Một ';
    page.el('chainSearch').fire('input');
    await page.settle(450);
    let url = listCalls(page).pop().url;
    assert.ok(url.includes('q=M%E1%BB%99t'), url);
    assert.ok(url.includes('page=1'));
    page.el('chainFilter').value = 'branch';
    page.el('chainFilter').fire('change');
    await page.settle();
    url = listCalls(page).pop().url;
    assert.ok(url.includes('chain=branch') && url.includes('q='), url);
    const html = page.el(LIST).innerHTML;
    assert.equal(count(html, '<li class="chain-row"'), 1);
    assert.ok(html.includes('Nhánh Một'));
  });

  await t.test('(f2) phân trang theo meta; lùi trang khi trang rỗng', async () => {
    const rows = [];
    for (let i = 1; i <= 21; i += 1) rows.push({ id: `cs-${String(i).padStart(2, '0')}`, name: `Cơ sở ${String(i).padStart(2, '0')}` });
    reset(rows);
    const page = await open();
    page.el('chainFilter').value = 'standalone';
    page.el('chainFilter').fire('change');
    await page.settle();
    assert.equal(count(page.el(LIST).innerHTML, '<li class="chain-row"'), 20);
    assert.ok(page.el('chainPager').innerHTML.includes('Trang 1 / 2'));
    page.click('chainPager', 'page-next', { page: '2' });
    await page.settle();
    assert.ok(listCalls(page).pop().url.includes('page=2'));
    assert.equal(count(page.el(LIST).innerHTML, '<li class="chain-row"'), 1);

    page.click(ROOT, 'assign-chain', { providerId: 'cs-21' });
    await page.settle();
    pick(page, 'cs-01');
    page.click(ROOT, 'save-parent');
    await page.settle();
    const urls = listCalls(page).map((c) => c.url);
    const tail = urls.slice(-2);
    assert.ok(tail[0].includes('page=2') && tail[1].includes('page=1'), tail.join('\n'));
    assert.equal(count(page.el(LIST).innerHTML, '<li class="chain-row"'), 19);
    assert.equal(page.el('chainPager').innerHTML, '');
    assert.equal(page.el('chainTotal').textContent, '19');
  });

  await t.test('(f3) nhiều hơn một trang cha → ô lọc trong hàng soạn thảo gọi lại API qua q', async () => {
    const rows = [];
    for (let i = 1; i <= 55; i += 1) rows.push({ id: `cs-${String(i).padStart(2, '0')}`, name: `Cơ sở ${String(i).padStart(2, '0')}` });
    reset(rows);
    const page = await open();
    page.click(ROOT, 'assign-chain', { providerId: 'cs-01' });
    await page.settle();
    assert.ok(page.el(LIST).innerHTML.includes('id="chainEditorSearch"'));
    assert.equal(count(page.el(LIST).innerHTML, '<option value="cs-'), 49, '50 dòng trừ chính nó');
    page.fire(ROOT, 'input', { dataset: { action: 'editor-search' }, value: 'cs-07' });
    await page.settle(450);
    const last = listCalls(page).pop().url;
    assert.ok(last.includes('chain=root') && last.includes('q=cs-07'), last);
    assert.ok(page.el(LIST).innerHTML.includes('<option value="cs-07"'));
  });

  // ---------- (g) lỗi mạng / trống / vai trò sai ----------
  await t.test('(g) lỗi mạng → "Thử lại" rồi tải được; trống; vai trò sai → 0 lệnh gọi API', async () => {
    reset(chainRows());
    let fail = true;
    const page = await open({
      fetchOverride: async (method, url) => {
        if (fail && url.includes('/admin/providers')) throw new TypeError('network down');
        return null;
      }
    });
    assert.ok(page.el(LIST).innerHTML.includes('data-panel-retry'));
    assert.ok(page.el(LIST).innerHTML.includes('Thử lại'));
    fail = false;
    page.el(LIST).querySelector('[data-panel-retry]').fire('click');
    await page.settle();
    assert.equal(count(page.el(LIST).innerHTML, '<li class="chain-row"'), 6);

    reset([]);
    const empty = await open();
    assert.ok(empty.el(LIST).innerHTML.includes('Chưa có cơ sở nào'));
    empty.el('chainSearch').value = 'khong-co';
    empty.el('chainSearch').fire('input');
    await empty.settle(450);
    assert.ok(empty.el(LIST).innerHTML.includes('Không tìm thấy cơ sở'));
    assert.ok(empty.el(LIST).innerHTML.includes('clear-filters'));

    for (const role of ['provider', 'vet', 'customer']) {
      const wrong = await openPage(app, { html: 'admin-providers.html', session: { token: 'x', user: { id: 'u', role, fullName: 'X', email: 'x@x.vn' } }, now: NOW });
      assert.equal(wrong.calls.length, 0, `${role}: không được gọi API`);
    }
    const guest = await openPage(app, { html: 'admin-providers.html', session: null, now: NOW });
    assert.equal(guest.calls.length, 0);
  });

  // ---------- (h) XSS ----------
  await t.test('(h) XSS: tên cơ sở hiện thành chữ ở danh sách, <option> và danh sách chi nhánh', async () => {
    reset([
      { id: 'r1', name: XSS },
      { id: 'b1', name: `${XSS} nhánh`, parentProviderId: 'r1' },
      { id: 's1', name: 'Độc lập' }
    ]);
    const page = await open();
    let html = page.el(LIST).innerHTML;
    assert.ok(html.includes(XSS_ESCAPED), 'danh sách');
    assert.ok(!html.includes('<img src=x'), 'không có thẻ img thô');
    assert.ok(rowOf(html, 'b1').includes(`Chi nhánh của ${XSS_ESCAPED}`));

    page.click(ROOT, 'assign-chain', { providerId: 's1' });
    await page.settle();
    html = page.el(LIST).innerHTML;
    assert.ok(html.includes(`<option value="r1">${XSS_ESCAPED}`), 'option');
    assert.ok(!html.includes('<img src=x'));

    page.click(ROOT, 'cancel-edit');
    page.click(ROOT, 'toggle-branches', { providerId: 'r1' });
    await page.settle();
    html = page.el(LIST).innerHTML;
    assert.ok(rowOf(html, 'r1').includes(`${XSS_ESCAPED} nhánh`), 'danh sách chi nhánh');
    assert.ok(!html.includes('<img src=x'));
  });
});
