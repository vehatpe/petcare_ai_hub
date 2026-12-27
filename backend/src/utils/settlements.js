'use strict';
/** Phép tính phiếu chuyển tiền thu hộ: hàm thuần, không đụng CSDL. */

const heldBy = (payments, providerId) => payments.filter((p) => p.providerId === providerId).reduce((n, p) => {
  if (p.kind === 'refund') return p.status === 'pending' || !p.status || p.status === 'confirmed' ? n - p.amountVnd : n;
  return !p.status || p.status === 'confirmed' ? n + p.amountVnd : n;
}, 0);

/**
 * Các phiếu "chờ chuyển" cần có cho một lịch.
 * Phần chi nhánh làm dịch vụ còn thiếu được chia lần lượt cho các bên thu hộ (bên thu trước đứng trước),
 * nên tổng các phiếu không bao giờ vượt phần thiếu. Phiếu đã gửi/đã nhận được giữ nguyên; lệch thì điều chỉnh.
 */
function plannedTransfers({ status, performerId, totalVnd, payments, transfers }) {
  if (status !== 'completed') return [];
  const collectors = [...new Set([
    ...payments.map((p) => p.providerId),
    ...transfers.filter((t) => t.status !== 'cancelled').flatMap((t) => [t.fromProviderId, t.toProviderId])
  ])].filter((id) => id && id !== performerId);
  let need = Math.max(0, totalVnd - Math.max(0, heldBy(payments, performerId)));
  const moved = (from, to) => transfers
    .filter((t) => (t.status === 'sent' || t.status === 'received') && t.fromProviderId === from && t.toProviderId === to)
    .reduce((n, t) => n + t.amountVnd, 0);
  const plan = [];
  for (const id of collectors) {
    const target = Math.min(Math.max(0, heldBy(payments, id)), need);
    need -= target;
    const diff = target - (moved(id, performerId) - moved(performerId, id));
    if (diff > 0) plan.push({ fromProviderId: id, toProviderId: performerId, amountVnd: diff });
    if (diff < 0) plan.push({ fromProviderId: performerId, toProviderId: id, amountVnd: -diff });
  }
  return plan;
}

module.exports = { plannedTransfers, heldBy };
