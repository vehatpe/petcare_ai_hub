'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestApp } = require('./helpers/harness');

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

function memoryStorage() {
  const files = new Map();
  return {
    files,
    async putPrivate(buffer, { folder, ext }) { const key = `${folder}/${files.size + 1}.${ext}`; files.set(key, buffer); return { key }; },
    async readPrivate(key) { return files.get(key); },
    async removePrivate(key) { files.delete(key); }
  };
}

async function world() {
  const storage = memoryStorage();
  const app = await startTestApp({ storageService: storage });
  const { state } = app.testHelpers;
  const owner = await app.registerCustomer();
  const pet = await app.createPet(owner.token);
  const vet = await app.loginStaff('vet');
  const stranger = await app.loginStaff('vet');
  const id = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001';
  state.bookings.push({
    id, code: 'BK-HS01', ownerId: owner.user.id, petId: pet.id, petName: 'Bơ', vetId: vet.user.id, providerId: 'p-x',
    serviceName: 'Khám', providerName: 'Phòng khám', date: '2026-06-10', time: '08:00', status: 'confirmed', priceVnd: 0
  });
  const call = (method, path, token, body) => app.call(method, `/bookings/${id}/records${path}`, { token, body });
  return { app, storage, state, id, owner, vet, stranger, call };
}

const item = { drugName: 'Amoxicillin', dosage: '1 viên', frequency: '2 lần/ngày', days: 5, quantity: 10, unit: 'viên' };
const lab = { testName: 'Công thức máu', indicator: 'WBC', value: '12.1', unit: 'G/L', refRange: '6-17' };

test('bác sĩ ghi đơn thuốc và xét nghiệm, chủ nuôi xem được', async () => {
  const w = await world();
  try {
    assert.equal((await w.call('PUT', '/prescription', w.vet.token, { items: [item] })).status, 200);
    assert.equal((await w.call('PUT', '/lab-results', w.vet.token, { results: [lab] })).status, 200);
    const seen = await w.call('GET', '', w.owner.token);
    assert.equal(seen.data.prescription[0].drugName, 'Amoxicillin');
    assert.equal(seen.data.labResults[0].indicator, 'WBC');
    assert.equal(seen.data.canEdit, false);
    assert.equal((await w.call('PUT', '/prescription', w.vet.token, { items: [{ ...item, dosage: '' }] })).status, 422);
    assert.equal((await w.call('PUT', '/prescription', w.vet.token, { items: [{ ...item, days: 0 }] })).status, 422);
  } finally { await w.app.close(); }
});

test('người không liên quan không xem hoặc sửa được; lịch cũ bị khóa', async () => {
  const w = await world();
  try {
    assert.equal((await w.call('GET', '', w.stranger.token)).status, 404);
    const other = await w.app.registerCustomer({ email: 'x@hs.test', phone: '0953333333' });
    assert.equal((await w.call('GET', '', other.token)).status, 404);
    assert.equal((await w.call('PUT', '/prescription', w.owner.token, { items: [item] })).status, 403);
    const booking = w.state.bookings.find((b) => b.id === w.id);
    Object.assign(booking, { status: 'completed', date: '2026-06-01' });
    assert.equal((await w.call('PUT', '/prescription', w.vet.token, { items: [item] })).status, 409);
    Object.assign(booking, { status: 'confirmed', date: '2026-06-11' });
    assert.equal((await w.call('PUT', '/prescription', w.vet.token, { items: [item] })).status, 409);
  } finally { await w.app.close(); }
});

test('tải tệp đính kèm, chủ nuôi mở được, xóa thì mất cả tệp', async () => {
  const w = await world();
  try {
    const send = async (buffer, title) => {
      const fd = new FormData();
      fd.append('title', title);
      fd.append('document', new Blob([buffer]), 'phim.pdf');
      return fetch(`${w.app.baseUrl}/bookings/${w.id}/records/attachments`, { method: 'POST', headers: { Authorization: `Bearer ${w.vet.token}` }, body: fd });
    };
    assert.equal((await send(Buffer.from('not a pdf'), 'Sai')).status, 422);
    const res = await send(PDF, 'Phim X-quang');
    assert.equal(res.status, 200);
    const [file] = (await res.json()).data.attachments;
    assert.equal(file.title, 'Phim X-quang');
    assert.equal('key' in file, false);
    const got = await fetch(`${w.app.baseUrl}/bookings/${w.id}/records/attachments/${file.id}`, { headers: { Authorization: `Bearer ${w.owner.token}` } });
    assert.equal(got.status, 200);
    assert.equal(got.headers.get('content-type'), 'application/pdf');
    assert.equal((await w.call('DELETE', `/attachments/${file.id}`, w.vet.token)).status, 200);
    assert.equal(w.storage.files.size, 0);
  } finally { await w.app.close(); }
});

test('lưu lại đơn thuốc không đổi thì không sinh bản cũ, đổi liều thì giữ bản cũ', async () => {
  const w = await world();
  try {
    await w.call('PUT', '/prescription', w.vet.token, { items: [item] });
    // Thứ tự trường như SQL trả về (days trước note)
    w.state.clinical[w.id].prescription = [{ drugName: item.drugName, dosage: item.dosage, frequency: item.frequency, days: 5, quantity: 10, unit: 'viên', route: 'oral', note: null }];
    const same = await w.call('PUT', '/prescription', w.vet.token, { items: [item] });
    assert.equal(same.data.history.length, 0);
    const changed = await w.call('PUT', '/prescription', w.vet.token, { items: [{ ...item, dosage: '2 viên' }] });
    assert.equal(changed.data.history.length, 1);
    assert.equal(changed.data.history[0].rows[0].dosage, '1 viên');
  } finally { await w.app.close(); }
});

test('đơn thuốc bắt buộc số ngày và số lượng; nhận xét không cần chỉ số', async () => {
  const w = await world();
  try {
    for (const bad of [{ days: '' }, { quantity: '' }, { unit: '' }, { route: 'x' }]) {
      assert.equal((await w.call('PUT', '/prescription', w.vet.token, { items: [{ ...item, ...bad }] })).status, 422, JSON.stringify(bad));
    }
    const ok = await w.call('PUT', '/lab-results', w.vet.token, { results: [{ kind: 'comment', testName: 'Soi tai', value: 'Không có ve', flag: 'normal' }] });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.labResults[0].kind, 'comment');
    assert.equal((await w.call('PUT', '/lab-results', w.vet.token, { results: [{ testName: 'Máu', value: '1' }] })).status, 422);
    assert.equal((await w.call('PUT', '/lab-results', w.vet.token, { results: [{ kind: 'comment', testName: 'Soi', value: 'a', flag: 'high' }] })).status, 422);
  } finally { await w.app.close(); }
});
