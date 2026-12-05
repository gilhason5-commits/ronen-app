// Staffing standards engine ("ספר התקנים")
// Computes required staffing per event from editable StaffingRule rows,
// and diffs the plan against the requirements to produce red flags.

import { calculateStaffingGuestCount } from "./dinerCount";

export const FORMAT_LABELS = {
  serving: 'הגשה',
  flipped: 'הפוכה',
  connected: 'מחוברת',
  party: 'מסיבה',
  tasting: 'טעימות',
};

export const FORMAT_OPTIONS = Object.entries(FORMAT_LABELS).map(([value, label]) => ({ value, label }));

// Agency display order (קירה, עמי, איגור) is independent from the fill
// priority order used by computeAgencySplit (which stays עמי → איגור →
// קירה-as-overflow) — reordering display must never change who absorbs
// the remainder. Shared by the staffing map and the day-of attendance page
// so both list agencies in the same order.
export const AGENCY_DISPLAY_ORDER = ['קירה', 'עמי', 'איגור'];
export function orderAgenciesForDisplay(agencies) {
  const known = AGENCY_DISPLAY_ORDER.map((name) => agencies.find((a) => a.name === name)).filter(Boolean);
  const rest = agencies.filter((a) => !AGENCY_DISPLAY_ORDER.includes(a.name));
  return [...known, ...rest];
}

// Waiters are regular TaskEmployee rows in this department, each linked to
// the staffing agency that supplies them (agency_id/agency_name).
export const WAITERS_DEPARTMENT = 'מלצרים';

export function isWaiterEmployee(employee) {
  return employee?.department_name === WAITERS_DEPARTMENT;
}

/** Hours between two "HH:MM" strings; a clock-out before clock-in wraps past midnight. */
export function shiftHours(clockIn, clockOut) {
  if (!clockIn || !clockOut) return null;
  const [ih, im] = clockIn.split(':').map(Number);
  const [oh, om] = clockOut.split(':').map(Number);
  if ([ih, im, oh, om].some((n) => Number.isNaN(n))) return null;
  let minutes = (oh * 60 + om) - (ih * 60 + im);
  if (minutes < 0) minutes += 24 * 60;
  return Math.round((minutes / 60) * 100) / 100;
}

/**
 * Shift pay fields seeded from the employee card: hourly (or hourly+global)
 * → hourly rate × clocked hours; global only → a flat per-event rate.
 */
export function payFromEmployee(employee) {
  if (!employee?.pay_type) return {};
  if ((employee.pay_type === 'hourly' || employee.pay_type === 'both') && employee.hourly_rate != null) {
    return { pay_type: 'hourly', hourly_rate: employee.hourly_rate };
  }
  if (employee.pay_type === 'global' && employee.global_rate != null) {
    return { pay_type: 'daily', daily_rate: employee.global_rate };
  }
  return {};
}

function inRange(rule, guests) {
  if (rule.min_guests != null && guests < rule.min_guests) return false;
  if (rule.max_guests != null && guests > rule.max_guests) return false;
  return true;
}

// Staffing formulas key off the confirmed headcount (guest_count + children
// + vegan + glatt) — everyone actually expected and needing service — but
// NOT reserves, which are unconfirmed extra seats nobody should be staffed
// for in advance. This is deliberately narrower than the stored
// total_guests field, which bakes reserves in. Falls back to total_guests/
// guest_count only for older records missing the granular fields.
function guestsOf(event) {
  if (event.guest_count != null) {
    return calculateStaffingGuestCount(event.guest_count, event.children_count, event.vegan_count, event.glatt_count);
  }
  return Number(event.total_guests) || 0;
}

// Roles that count as "managers" for the flipped-format waiter formula
function countedManagers(requiredRoles, excludeRoles) {
  return requiredRoles
    .filter((r) => !excludeRoles.includes(r.role_name))
    .reduce((sum, r) => sum + r.count, 0);
}

// A required-role rule limited to some formats (event_formats) applies only
// to events of those formats; no formats selected = every format.
function matchesFormats(rule, event) {
  if (!rule.event_formats?.length) return true;
  return rule.event_formats.includes(event.staffing_format || 'serving');
}

/**
 * Required roles (managers side) for an event: active REQUIRED_ROLE rules
 * whose guest range matches. Returns [{role_name, count, arrival_offset_minutes, explanation}]
 */
export function computeRequiredRoles(event, rules) {
  const guests = guestsOf(event);
  return rules
    .filter((r) => r.is_active && r.rule_type === 'REQUIRED_ROLE' && inRange(r, guests) && matchesFormats(r, event))
    .map((r) => ({
      role_name: r.role_name,
      count: r.quantity || 1,
      arrival_offset_minutes: r.arrival_offset_minutes,
      explanation: r.explanation,
    }));
}

// Small-event additions on a waiter formula: params.tiers = [{under, add}].
// Only the tightest matching tier applies (under 100 → +3 replaces the +2 of
// under 150), so tiers never add up.
export function waiterTierBonus(params, guests) {
  const tiers = (params?.tiers || [])
    .filter((t) => t && t.under != null && t.add != null)
    .sort((a, b) => a.under - b.under);
  return tiers.find((t) => guests < t.under)?.add || 0;
}

/**
 * Waiter count for an event by its staffing format.
 */
export function computeWaiters(event, rules, requiredRoles) {
  const guests = guestsOf(event);
  const format = event.staffing_format || 'serving';
  const rule = rules.find(
    (r) => r.is_active && r.rule_type === 'WAITER_FORMULA' && r.event_format === format
  );
  if (!rule) return { count: Math.ceil(guests / 10), rule: null };

  const p = rule.params || {};
  let count;
  switch (p.formula) {
    case 'ratio':
      count = Math.ceil(guests / (p.ratio || 10)) + waiterTierBonus(p, guests);
      break;
    case 'ratio_plus':
      count = Math.ceil(guests / (p.ratio || 10)) + (p.plus || 0) + waiterTierBonus(p, guests);
      break;
    case 'flipped': {
      const managers = countedManagers(requiredRoles, p.exclude_roles || []);
      count = Math.max(0, Math.ceil(guests / (p.ratio || 10)) - managers);
      break;
    }
    case 'tables': {
      const tables = Number(event.tables_count) || Math.ceil(guests / 10);
      count = tables * (p.per_tables || 1);
      break;
    }
    default:
      count = Math.ceil(guests / 10);
  }
  return { count, rule };
}

/**
 * Ops/cleaning crew: OPS rules matched by range, plus SPECIAL_DAY additions.
 * events: all events that month (needed for "event tomorrow" conditions).
 */
// שף/סו-שף are permanent kitchen staff, not part of the per-event variable
// headcount this function computes from guest count — they stay listed in
// the standards book (ספר התקנים) for reference but must never feed into
// per-event ops totals, shortfall checks, or anything downstream of here.
const OPS_EXCLUDED_ROLES = ['שף', 'סו-שף'];

export function computeOps(event, rules, allEvents = []) {
  const guests = guestsOf(event);
  const byRole = new Map();
  for (const r of rules) {
    if (!r.is_active || r.rule_type !== 'OPS' || !inRange(r, guests)) continue;
    if (OPS_EXCLUDED_ROLES.includes(r.role_name)) continue;
    // Later (higher min) matching rule for the same role wins
    const prev = byRole.get(r.role_name);
    if (!prev || (r.min_guests || 0) >= (prev.min_guests || 0)) byRole.set(r.role_name, r);
  }
  const ops = [...byRole.values()].map((r) => ({
    role_name: r.role_name,
    count: r.quantity || 1,
    explanation: r.explanation,
    // Fixed working hours, when the standard sets them (e.g. 19:00–24:00)
    start_time: r.params?.start_time || null,
    end_time: r.params?.end_time || null,
  }));

  // Special-day additions
  const day = event.event_date ? new Date(`${event.event_date}T00:00:00`).getDay() : null;
  const extras = [];
  for (const r of rules) {
    if (!r.is_active || r.rule_type !== 'SPECIAL_DAY') continue;
    const p = r.params || {};
    if (p.day != null && day !== p.day) continue;
    if (p.formats && !p.formats.includes(event.staffing_format)) continue;
    if (p.condition === 'event_next_day') {
      const next = new Date(`${event.event_date}T00:00:00`);
      next.setDate(next.getDate() + 1);
      const nextStr = next.toISOString().slice(0, 10);
      if (!allEvents.some((e) => e.event_date === nextStr && e.id !== event.id)) continue;
    }
    extras.push({ role_name: r.role_name, count: r.quantity || 0, explanation: r.explanation, special: true, arrival_offset_minutes: r.arrival_offset_minutes });
  }
  return { ops, extras };
}

/**
 * Split waiters between agencies: fill by sort_order up to each agency cap.
 */
export function computeAgencySplit(waiterCount, agencies) {
  const active = agencies.filter((a) => a.is_active).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
  let remaining = waiterCount;
  const split = [];
  for (const agency of active) {
    const cap = agency.max_waiters_per_event ?? remaining;
    const take = Math.min(cap, remaining);
    split.push({ agency_id: agency.id, agency_name: agency.name, planned_count: take });
    remaining -= take;
  }
  if (remaining > 0 && split.length) split[split.length - 1].planned_count += remaining;
  return split;
}

/** Arrival schedule: role → arrival time string, derived from event_time + offsets. */
export function computeArrivalSchedule(event, requiredRoles, waitersRule) {
  if (!event.event_time) return [];
  const [h, m] = String(event.event_time).split(':').map(Number);
  if (Number.isNaN(h)) return [];
  const base = h * 60 + (m || 0);
  const fmt = (mins) => {
    const t = ((mins % 1440) + 1440) % 1440;
    return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  };
  const rows = requiredRoles
    .filter((r) => r.arrival_offset_minutes != null)
    .map((r) => ({ role_name: r.role_name, arrival: fmt(base + r.arrival_offset_minutes), offset: r.arrival_offset_minutes }));
  if (waitersRule?.arrival_offset_minutes != null) {
    rows.push({ role_name: 'מלצרים', arrival: fmt(base + waitersRule.arrival_offset_minutes), offset: waitersRule.arrival_offset_minutes });
  }
  return rows.sort((a, b) => a.offset - b.offset);
}

/**
 * Full computation for one event.
 */
export function computeStaffing(event, rules, agencies, allEvents = []) {
  const requiredRoles = computeRequiredRoles(event, rules);
  const { count: waiterCount, rule: waitersRule } = computeWaiters(event, rules, requiredRoles);
  const { ops, extras } = computeOps(event, rules, allEvents);
  const split = computeAgencySplit(waiterCount, agencies);
  const arrivals = computeArrivalSchedule(event, requiredRoles, waitersRule);
  const briefTime = arrivals.find((a) => a.role_name === 'מלצרים')?.arrival || null;
  return { requiredRoles, waiterCount, waitersRule, ops, extras, split, arrivals, briefTime };
}

/**
 * Red flags: diff between requirements and the current plan/splits.
 * planRows: EventStaffingPlan rows of the event; splitRows: EventAgencySplit rows.
 */
export function computeFlags(event, staffing, planRows, splitRows) {
  const flags = [];
  const guests = guestsOf(event);

  for (const req of staffing.requiredRoles) {
    const assigned = planRows.filter((p) => p.role_name === req.role_name && (p.assigned_name || p.assigned_employee_id));
    if (assigned.length < req.count) {
      flags.push({
        severity: 'red',
        role_name: req.role_name,
        message: `חסר ${req.role_name}: ${req.explanation || `נדרש לפי התקן (${guests} סועדים)`}`,
      });
    }
  }

  // Stale assignments — the role (or this slot of it) is no longer required
  // but someone is still assigned and may still think they're coming. Red
  // until the office tells them and marks the cell "טופל".
  const requiredCount = new Map(staffing.requiredRoles.map((r) => [r.role_name, r.count]));
  for (const p of planRows) {
    if ((p.assigned_name || p.assigned_employee_id) && (p.slot || 1) > (requiredCount.get(p.role_name) || 0)) {
      flags.push({
        severity: 'red',
        role_name: p.role_name,
        message: `${p.role_name} הוסר מהתקן (${guests} סועדים) — ${p.assigned_name || 'העובד'} עדיין משובץ: לעדכן אותו ולסמן "טופל"`,
      });
    }
  }

  const plannedWaiters = splitRows.reduce((s, r) => s + (Number(r.planned_count) || 0), 0);
  if (splitRows.length > 0 && plannedWaiters !== staffing.waiterCount) {
    const diff = plannedWaiters - staffing.waiterCount;
    flags.push({
      severity: diff > 0 ? 'yellow' : 'red',
      role_name: 'מלצרים',
      message: diff > 0
        ? `עודף ${diff} מלצרים מול התקן (מתוכנן ${plannedWaiters}, נדרש ${staffing.waiterCount})`
        : `חסרים ${-diff} מלצרים מול התקן (מתוכנן ${plannedWaiters}, נדרש ${staffing.waiterCount})`,
    });
  }

  return flags;
}
