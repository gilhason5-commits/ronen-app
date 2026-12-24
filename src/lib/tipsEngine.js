// Tips distribution engine.
// Input: pool amount, active TipRule rows, the month's EventShift rows, and the
// month's floor assignments (EventStaffingPlan).
// Output: each role's share split between the people who held the role, by
// events worked; runner/closing pay per waiter; and what stays in the pool.

import { hoursBetween } from "@/lib/laborCost";
import { defaultClockIn } from "@/lib/clockDefaults";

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

/** Shifts of a month grouped per worker (waiters get runner and closing pay). */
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
 * People per role from the staffing map: Map(roleKey -> [{ name, events, hours, missingHours }]).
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
    if (!people.has(name)) people.set(name, new Map());
    // One entry per event, even if the person fills two slots of the role.
    const byEvent = people.get(name);
    const hours = p.clock_out ? hoursBetween(p.clock_in || defaultClockIn(event), p.clock_out) : null;
    byEvent.set(event.id, byEvent.get(event.id) ?? hours);
  }
  return new Map([...roles].map(([role, people]) => [role, [...people].map(([name, byEvent]) => {
    const hours = [...byEvent.values()];
    return {
      name,
      events: hours.length,
      hours: hours.reduce((sum, h) => sum + (h || 0), 0),
      missingHours: hours.filter((h) => h === null).length,
    };
  }).sort((a, b) => b.events - a.events || a.name.localeCompare(b.name, 'he'))]));
}

/**
 * Compute the full monthly distribution.
 * A role's share is split between its holders by events worked. Waiters get
 * runner and closing pay only, and only from `minShifts` shifts up. Whatever
 * is left stays in the pool (negative when the rules exceed it).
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

  // 3. Split each role's share between the people who held it, by events
  const roleSplits = deductions.filter((d) => d.amount > 0).map((d) => {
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

  const leftInPool = amount - deducted - perOccurrenceTotal;

  for (const w of workers) {
    w.total = w.runnerPay + w.closingPay;
    w.breakdown = {
      shifts: w.shifts,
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
    deductions, deducted, perOccurrenceTotal, leftInPool, roleSplits, workers,
    minShifts, excludedCount: workers.length - eligible.length,
  };
}

export const formatShekel = (n) =>
  `${(Math.round((Number(n) || 0) * 100) / 100).toLocaleString('he-IL', { maximumFractionDigits: 2 })} ₪`;
