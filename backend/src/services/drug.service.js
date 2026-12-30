'use strict';
const { notFound, conflict, validation, forbidden } = require('../utils/errors');

const MAX_DRUGS_PER_PROVIDER = 300;

/** Bảng giá thuốc để quầy tự điền đơn giá khi lấy từ đơn thuốc. */
function createDrugService({ models }) {
  const requireProvider = (user) => { if (user.role !== 'provider' || !user.providerId) throw forbidden(); };
  const clean = (v, max, field, label) => {
    const s = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
    if (!s || s.length > max) throw validation(`Nhập ${label} (tối đa ${max} ký tự).`, { [field]: `Nhập ${label}.` });
    return s;
  };
  const parse = (input) => {
    const priceVnd = Number(input.priceVnd);
    if (!Number.isInteger(priceVnd) || priceVnd < 1 || priceVnd > 100000000) throw validation('Đơn giá không hợp lệ.', { priceVnd: 'Nhập số tiền lớn hơn 0.' });
    return { name: clean(input.name, 150, 'name', 'tên thuốc'), unit: clean(input.unit, 20, 'unit', 'đơn vị'), priceVnd };
  };
  const same = (a, b) => a.name.toLowerCase() === b.name.toLowerCase() && a.unit.toLowerCase() === b.unit.toLowerCase();
  const duplicate = () => conflict('Thuốc với đơn vị này đã có trong bảng giá.', { name: 'Đã có trong bảng giá.' }, 'duplicate_drug');
  const result = async (user) => ({ items: await models.drugs.list(user.providerId) });
  const audit = (user, action, detail) => models.audit.log({ actorUserId: user.id, action, targetType: 'provider', targetId: user.providerId, detail: JSON.stringify(detail) });
  const find = (items, id) => {
    const found = items.find((d) => d.id === String(id).toLowerCase());
    if (!found) throw notFound('Không tìm thấy thuốc này.');
    return found;
  };

  return {
    async list(user) { requireProvider(user); return result(user); },
    async create(user, input = {}) {
      requireProvider(user);
      const drug = parse(input);
      const items = await models.drugs.list(user.providerId);
      if (items.some((d) => same(d, drug))) throw duplicate();
      if (items.length >= MAX_DRUGS_PER_PROVIDER) throw conflict(`Tối đa ${MAX_DRUGS_PER_PROVIDER} thuốc.`, undefined, 'too_many_drugs');
      await models.drugs.insert({ ...drug, providerId: user.providerId });
      await audit(user, 'drug_add', drug);
      return result(user);
    },
    async update(user, id, input = {}) {
      requireProvider(user);
      const drug = parse(input);
      const items = await models.drugs.list(user.providerId);
      const current = find(items, id);
      if (items.some((d) => d.id !== current.id && same(d, drug))) throw duplicate();
      await models.drugs.update({ ...drug, id: current.id, providerId: user.providerId });
      await audit(user, 'drug_update', drug);
      return result(user);
    },
    async remove(user, id) {
      requireProvider(user);
      const current = find(await models.drugs.list(user.providerId), id);
      await models.drugs.deactivate(user.providerId, current.id);
      await audit(user, 'drug_remove', { name: current.name });
      return result(user);
    }
  };
}

module.exports = { createDrugService };
