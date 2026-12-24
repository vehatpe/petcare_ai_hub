'use strict';
const { isValidYmd, addDays } = require('./time');
const {validation} = require('./errors');

function nightsBetween(start, end) {
  if (!isValidYmd(start) || !isValidYmd(end)) return null;
  const n = (Date.parse(end+'T00:00:00Z') - Date.parse(start+'T00:00:00Z')) / 86400000;
  return Number.isInteger(n) && n >= 1 && n <= 30 ? n : null;
}
function validateStay(category, date, checkoutDate, required) {
  if (category !== 'hotel') {
    if (checkoutDate !== undefined && checkoutDate !== null && checkoutDate !== '') throw validation('Ngày trả chỉ dùng cho dịch vụ lưu trú.', {checkoutDate:'Không áp dụng.'});
    return null;
  }
  if (!required && (checkoutDate === undefined || checkoutDate === null || checkoutDate === '')) return null;
  if (!nightsBetween(date, checkoutDate)) throw validation('Ngày trả phải sau ngày nhận từ 1 đến 30 đêm.', {checkoutDate:'Chọn ngày trả hợp lệ (1–30 đêm).'});
  return checkoutDate;
}
/** Capacity is per night, not per arrival slot. Legacy hotel booking = one night. */
function stayFits(rows, date, checkoutDate, capacity) {
  const n = nightsBetween(date, checkoutDate);
  if (!n || !Number.isInteger(capacity) || capacity <= 0) return false;
  for (let i=0;i<n;i++) {
    const day=addDays(date,i);
    const count=rows.filter(r=>r.date<=day && (r.checkoutDate || addDays(r.date,1))>day).length;
    if (count>=capacity) return false;
  }
  return true;
}
module.exports={nightsBetween, validateStay, stayFits};
