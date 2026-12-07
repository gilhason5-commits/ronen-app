// Tips distribution engine.
// Input: pool amount, active TipRule rows, and the month's EventShift rows.
// Output: role deductions + per-waiter allocation by actual shifts.

// A waiter needs at least this many shifts in the month to get tips. Stored
// in the AppSetting row TIP_MIN_SHIFTS_KEY and edited in the tip rules
// settings; 0 turns the rule off.
export const DEFAULT_MIN_SHIFTS = 7;
export const TIP_MIN_SHIFTS_KEY = 'tips:min_shifts';
export const MAX_MIN_SHIFTS = 100;

/** The stored setting as a whole number 0..MAX_MIN_SHIFTS; anything else falls back to the default. */
export function parseMinShifts(value) {
  if (value === null || value === undefined || String(value).trim() === '') return DEFAULT_MIN_SHIFTS;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= MAX_MIN_SHIFTS ? n : DEFAULT_MIN_SHIFTS;
}

/** Highest total first; ties by more shifts, then by name. */
export function byTotalDesc(a, b) {
  return (Number(b.total) || 0) - (Number(a.total) || 0)
    || (Number(b.shifts) || 0) - (Number(a.shifts) || 0)
    || (a.worker_name || '').localeCompare(b.worker_name || '', 'he');
}

/** Shifts of a month grouped per worker (waiters only participate in the remainder). */
export function summarizeWorkers(shifts) {
  const map = new Map();
  for (const s of shifts) {
    const key = s.worker_id || `name:${s.worker_name}`;
    if (!map.has(key)) {
      map.set(key, {
        key,
        worker_name: s.worker_name,
        agency_name: s.agency_name || '',
        shifts: 0,
        runners: 0,
        closings: 0,
      });
    }
    const w = map.get(key);
    w.shifts += 1;
    if (s.is_runner) w.runners += 1;
    if (s.is_closing) w.closings += 1;
  }
  return [...map.values()].sort((a, b) => b.shifts - a.shifts);
}

/**
 * Compute the full monthly distribution.
 * Waiters under `minShifts` shifts get nothing (no shift share, no runner or
 * closing pay); their shifts leave the split, so the remainder goes to the
 * eligible waiters.
 * Returns { deductions, perOccurrenceTotal, remainder, perShift, workers, minShifts, excludedCount }
 */
export function computeTipAllocation(poolAmount, tipRules, shifts, { minShifts = 0 } = {}) {
  const amount = Number(poolAmount) || 0;
  const active = tipRules.filter((r) => r.is_active);
  const workers = summarizeWorkers(shifts);
  for (const w of workers) w.eligible = w.shifts >= minShifts;
  const eligible = workers.filter((w) => w.eligible);

  // 1. Role deductions from the pool (percent + fixed)
  const deductions = [];
  let deducted = 0;
  for (const r of active) {
    if (r.rule_type === 'PERCENT') {
      const v = (amount * Number(r.value)) / 100;
      deductions.push({ role_name: r.role_name, type: 'PERCENT', label: `${r.value}%`, amount: v });
      deducted += v;
    } else if (r.rule_type === 'FIXED' && Number(r.value) > 0) {
      // Fixed amount per person × how many people hold the role (default 1).
      const qty = Number(r.quantity) > 0 ? Number(r.quantity) : 1;
      const v = Number(r.value) * qty;
      deductions.push({ role_name: r.role_name, type: 'FIXED', label: qty === 1 ? 'פיקס' : `פיקס ${qty} × ${Number(r.value).toLocaleString()} ₪`, amount: v });
      deducted += v;
    }
  }

  // 2. Per-occurrence additions (runner/closing) from recorded attendance
  const runnerRule = active.find((r) => r.rule_type === 'PER_RUNNER');
  const closingRule = active.find((r) => r.rule_type === 'PER_CLOSING');
  const runnerValue = Number(runnerRule?.value) || 0;
  const closingValue = Number(closingRule?.value) || 0;
  let perOccurrenceTotal = 0;
  for (const w of workers) {
    w.runnerPay = w.eligible ? w.runners * runnerValue : 0;
    w.closingPay = w.eligible ? w.closings * closingValue : 0;
    perOccurrenceTotal += w.runnerPay + w.closingPay;
  }

  // 3. Remainder split between eligible waiters by actual shifts
  const remainder = Math.max(0, amount - deducted - perOccurrenceTotal);
  const totalShifts = eligible.reduce((s, w) => s + w.shifts, 0);
  const perShift = totalShifts > 0 ? remainder / totalShifts : 0;

  for (const w of workers) {
    w.shiftPay = w.eligible ? w.shifts * perShift : 0;
    w.total = w.shiftPay + w.runnerPay + w.closingPay;
    w.breakdown = {
      shifts: w.shifts,
      per_shift: perShift,
      shift_pay: w.shiftPay,
      runners: w.runners,
      runner_pay: w.runnerPay,
      closings: w.closings,
      closing_pay: w.closingPay,
      eligible: w.eligible,
      min_shifts: minShifts,
    };
  }
  workers.sort(byTotalDesc);

  return {
    deductions, deducted, perOccurrenceTotal, remainder, perShift, totalShifts, workers,
    minShifts, excludedCount: workers.length - eligible.length,
  };
}

export const formatShekel = (n) =>
  `${(Math.round((Number(n) || 0) * 100) / 100).toLocaleString('he-IL', { maximumFractionDigits: 2 })} ₪`;
