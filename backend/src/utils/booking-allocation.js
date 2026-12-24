'use strict';
const { TIME_SLOTS } = require('./time-slots');
const { remaining } = require('./slot-budget');

const hm = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/**
 * Equivalent minutes already consumed in a vet lane. An appointment in another
 * facility consumes the entire same slot; earlier/later slots must leave a
 * travel buffer. Same-facility legacy overlapping slots are also protected.
 * Rows must represent active bookings only, grouped by date, time, facility.
 */
function laneUsed(rows, providerId, time, slotMinutes = 90, travelMinutes = 30) {
  const start = hm(time);
  let used = 0;
  let cap = slotMinutes;
  for (const r of rows) {
    const delta = hm(r.time) - start;
    const same = providerId === null || r.providerId === providerId;
    const gap = same ? 0 : travelMinutes;
    const dur = Number(r.minutes) || 0;
    if (delta === 0) {
      if (!same) return Infinity;
      used += dur;
    } else if (delta < 0 && delta + dur + gap > 0) {
      return Infinity;
    } else if (delta > 0) {
      cap = Math.min(cap, delta - gap);
    }
  }
  return cap <= 0 ? Infinity : used + slotMinutes - cap;
}

/** Fit legacy unassigned whole appointments into remaining lanes.
 * Best-fit decreasing is intentionally conservative: never promises a fragmented
 * pool that cannot actually fit; may reject a rare arrangement requiring reshuffle.
 */
function poolFits(lefts, durations) {
  const bins = lefts.slice();
  for (const d of durations.slice().sort((a, b) => b - a)) {
    if (!Number.isFinite(d) || d <= 0) return false;
    let i = -1;
    for (let j = 0; j < bins.length; j++) {
      if (bins[j] >= d && (i < 0 || bins[j] < bins[i])) i = j;
    }
    if (i < 0) return false;
    bins[i] -= d;
  }
  return true;
}

/** Best-fit, deterministic allocation, preserving room for legacy unassigned bookings. */
function chooseVet(pool, duration, slotMinutes, preferredVetId = null) {
  const candidates = (pool?.eligible || []).map(v => ({
    vetId: v.vetId, left: remaining({ usedMinutes: v.usedMinutes, budgetMinutes: slotMinutes })
  })).sort((a, b) => a.left - b.left || String(a.vetId).localeCompare(String(b.vetId)));
  const backlog = pool?.unassignedDurations || [];
  for (const candidate of candidates) {
    if (preferredVetId && candidate.vetId.toLowerCase() !== preferredVetId.toLowerCase()) continue;
    if (candidate.left < duration) continue;
    if (poolFits(candidates.map(v => v.left - (v === candidate ? duration : 0)), backlog)) return candidate.vetId;
  }
  return null;
}

function vetUsageByTime(rows, providerId, slotMinutes, travelMinutes) {
  return Object.fromEntries([...new Set([...TIME_SLOTS, ...rows.map(r => r.time)])].map(t => [t, laneUsed(rows, providerId, t, slotMinutes, travelMinutes)]));
}
module.exports = { laneUsed, poolFits, chooseVet, vetUsageByTime };
