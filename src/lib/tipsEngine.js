// Tips distribution engine.
// Input: pool amount, active TipRule rows, the month's EventShift rows, and the
// month's floor assignments (EventStaffingPlan).
// Output: each role's share split between the people who held the role, by
// events worked; the remainder split between all waiters by hours worked; and
// runner/closing pay for waiters with enough shifts.

import { shiftHours } from "@/lib/laborCost";

// A waiter needs at least this many shifts in the month to get runner and
// closing pay (tips by hours are paid regardless). Stored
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

/** Shifts of a month grouped per worker (hours from the attendance clock). */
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
        hours: 0,
        missingHours: 0,
        runners: 0,
        closings: 0,
      });
    }
    const w = map.get(key);
    w.shifts += 1;
    const h = shiftHours(s);
    w.hours += h;
    if (!(h > 0)) w.missingHours += 1;
    if (s.is_runner) w.runners += 1;
    if (s.is_closing) w.closings += 1;
  }
  return [...map.values()].sort((a, b) => b.shifts - a.shifts);
}

// The staffing map and the tip rules name some hall roles differently.
// Keys are normalized (see roleKey); values are the name both sides share.
const ROLE_ALIASES = {
  'מנהל מזונונים': 'מנהל מזנונים',
  'מזנונים': 'מנהל מזנונים',
  'מנהל מרפסות': 'מנהל מרפסת',
  'תאורנים': 'תאורן',
};

/** Role name for matching: trimmed, without a slot number ("פלור 2" is "פלור"). */
export function roleKey(name) {
  const base = String(name || '').trim().replace(/\s+/g, ' ').replace(/ \d+$/, '');
  return ROLE_ALIASES[base] || base;
}

/**
 * People per role from the staffing map: Map(roleKey -> [{ name, events }]).
 * Only events up to `today` count. Grouped by the name saved on the
 * assignment, since employee rows get renamed and reused for new people.
 */
export function summarizeRoleHolders(plans, events, today) {
  const eventById = new Map(events.map((e) => [e.id, e]));
  const roles = new Map();
  for (const p of plans) {
    const event = eventById.get(p.event_id);
    const name = (p.assigned_name || '').trim().replace(/\s+/g, ' ');
    if (!event || !name || (event.event_date || '') > today) continue;
    const role = roleKey(p.role_name);
    if (!roles.has(role)) roles.set(role, new Map());
    const people = roles.get(role);
    if (!people.has(name)) people.set(name, new Set());
    // One entry per event, even if the person fills two slots of the role.
    people.get(name).add(event.id);
  }
  return new Map([...roles].map(([role, people]) => [role, [...people]
    .map(([name, eventIds]) => ({ name, events: eventIds.size }))
    .sort((a, b) => b.events - a.events || a.name.localeCompare(b.name, 'he'))]));
}

/**
 * Compute the full monthly distribution.
 * A role's share is split between its holders by events worked. The remainder
 * after the rules and additions is split between all waiters by hours worked.
 * Runner and closing pay needs `minShifts` shifts; what a waiter under that
 * would have got stays in the remainder. `balance` is negative when the rules
 * exceed the pool.
 */
export function computeTipAllocation(poolAmount, tipRules, shifts, { minShifts = 0, roleHolders = new Map() } = {}) {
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
      deductions.push({ role_name: r.role_name, type: 'PERCENT', value: Number(r.value), label: `${r.value}%`, amount: v });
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

  // 3. Split each role's share between the people who held it, by events
  // (percent roles are listed before the pool amount is entered too)
  const roleSplits = deductions.filter((d) => d.amount > 0 || d.value > 0).map((d) => {
    const people = roleHolders.get(roleKey(d.role_name)) || [];
    const totalEvents = people.reduce((sum, p) => sum + p.events, 0);
    return {
      role_name: d.role_name.trim(),
      label: d.label,
      amount: d.amount,
      totalEvents,
      people: people.map((p) => ({ ...p, total: (d.amount * p.events) / totalEvents })),
    };
  });

  // 4. Remainder split between all waiters by hours worked
  const balance = amount - deducted - perOccurrenceTotal;
  const remainder = Math.max(0, balance);
  const totalHours = workers.reduce((sum, w) => sum + w.hours, 0);
  const perHour = totalHours > 0 ? remainder / totalHours : 0;

  for (const w of workers) {
    w.hourPay = w.hours * perHour;
    w.total = w.hourPay + w.runnerPay + w.closingPay;
    w.breakdown = {
      shifts: w.shifts,
      hours: w.hours,
      missing_hours: w.missingHours,
      per_hour: perHour,
      hour_pay: w.hourPay,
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
    deductions, deducted, perOccurrenceTotal, balance, remainder, totalHours, perHour, roleSplits, workers,
    minShifts, excludedCount: workers.length - eligible.length,
  };
}

export const formatShekel = (n) =>
  `${(Math.round((Number(n) || 0) * 100) / 100).toLocaleString('he-IL', { maximumFractionDigits: 2 })} ₪`;
