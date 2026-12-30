'use strict';
const crypto = require('node:crypto');
const { T } = require('./db');

const map = (r) => ({ id: String(r.DrugId).toLowerCase(), name: r.Name, unit: r.Unit, priceVnd: r.PriceVnd });

/** Bảng giá thuốc của từng cơ sở. Không xóa cứng. */
module.exports = (db) => ({
  async list(providerId, runner = db) {
    return (await runner.query(
      'SELECT DrugId, Name, Unit, PriceVnd FROM dbo.Provider_Drugs WHERE ProviderId = @pid AND IsActive = 1 ORDER BY Name, Unit',
      { pid: [T.vstr(50), providerId] })).map(map);
  },
  async insert(d, runner = db) {
    const id = crypto.randomUUID();
    await runner.exec('INSERT INTO dbo.Provider_Drugs (DrugId, ProviderId, Name, Unit, PriceVnd) VALUES (@id, @pid, @name, @unit, @price)',
      { id: [T.guid, id], pid: [T.vstr(50), d.providerId], name: [T.str(150), d.name], unit: [T.str(20), d.unit], price: [T.int, d.priceVnd] });
    return id;
  },
  async update(d, runner = db) {
    await runner.exec('UPDATE dbo.Provider_Drugs SET Name = @name, Unit = @unit, PriceVnd = @price WHERE DrugId = @id AND ProviderId = @pid',
      { id: [T.guid, d.id], pid: [T.vstr(50), d.providerId], name: [T.str(150), d.name], unit: [T.str(20), d.unit], price: [T.int, d.priceVnd] });
  },
  async deactivate(providerId, id, runner = db) {
    await runner.exec('UPDATE dbo.Provider_Drugs SET IsActive = 0 WHERE DrugId = @id AND ProviderId = @pid',
      { id: [T.guid, id], pid: [T.vstr(50), providerId] });
  }
});
