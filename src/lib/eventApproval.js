import { base44 } from "@/api/base44Client";
import { generateEventTasks, businessDaysUntilEvent, APPROVAL_MIN_BUSINESS_DAYS } from "@/lib/eventTaskGeneration";

export const APPROVAL_TOO_LATE_MSG = `נותרו פחות מ-${APPROVAL_MIN_BUSINESS_DAYS} ימי עסקים לאירוע — אנא אשר מול רונן`;
export const TASKS_FAILED_MSG = "האירוע אושר אך יצירת המשימות נכשלה — נסה לפתוח את עמוד משימות אירועים כדי להשלים";

export function isApprovalTooLate(event) {
  return businessDaysUntilEvent(event?.event_date) < APPROVAL_MIN_BUSINESS_DAYS;
}

// Marks the event approved and generates its tasks. Callers check who may
// approve and when. A task-generation failure doesn't roll back the approval —
// the PerEventTasks page still acts as a safety net for missing rows.
// guestCounts: the counts currently typed in the event form. They are saved
// together with the approval, since approving locks them: a count typed but
// not yet saved used to be lost (the event was approved with the old count).
export async function approveEvent(event, guestCounts = null) {
  const counts = guestCounts ? normalizeGuestCounts(guestCounts) : {};
  await base44.entities.Event.update(event.id, {
    ...counts,
    producer_approved: true,
    status: "in_progress",
  });
  try {
    await generateEventTasks({ ...event, ...counts, producer_approved: true });
    return { tasksFailed: false };
  } catch (taskErr) {
    console.error("Failed to generate event tasks on approval:", taskErr);
    return { tasksFailed: true };
  }
}

// Reopens an approved event (e.g. the producer approved by mistake): it goes
// back to waiting for the producer, so guest counts, serving type and menu
// are editable again. Its pending tasks are removed so no reminders go out
// for an unapproved event; approving again recreates them from the current
// role holders. Tasks already done / reported stay as history.
export async function unapproveEvent(event) {
  const tasks = await base44.entities.TaskAssignment.filter({ event_id: event.id });
  const pending = tasks.filter((t) => ["PENDING", "pending"].includes(t.status));
  await Promise.all(pending.map((t) => base44.entities.TaskAssignment.delete(t.id)));
  await base44.entities.Event.update(event.id, {
    producer_approved: false,
    status: "producer_draft",
  });
  return { removedTasks: pending.length };
}

// Once an event is approved, purchasing/staffing are planned off its guest
// counts and its menu, so for everyone: the guest counts are frozen, and the
// serving type (which decides the whole menu) can no longer change.
export const GUEST_COUNT_FIELDS = ["guest_count", "children_count", "vegan_count", "glatt_count", "reserves", "total_guests"];
export const GUEST_COUNT_LOCKED_MSG = "האירוע אושר — לא ניתן לשנות כמות סועדים";
export const EVENT_TYPE_LOCKED_MSG = "האירוע אושר — לא ניתן לשנות סוג הגשה";

// The guest-count fields of a form, ready to write (children_count is an
// integer column; an untouched field holds '').
export function normalizeGuestCounts(data) {
  const out = {};
  for (const f of GUEST_COUNT_FIELDS) if (data[f] !== undefined) out[f] = data[f];
  if ("children_count" in out) out.children_count = parseInt(out.children_count, 10) || 0;
  return out;
}

// True when the form's guest counts differ from the saved event's.
export function guestCountsChanged(data, event) {
  const norm = (v) => (v === null || v === undefined || v === "" ? 0 : Number.isNaN(Number(v)) ? String(v) : Number(v));
  return GUEST_COUNT_FIELDS
    .filter((f) => f !== "total_guests")
    .some((f) => norm(data[f]) !== norm(event?.[f]));
}

export function isGuestCountLocked(event) {
  return !!event?.producer_approved;
}

// Only Ronen can still change anything on an approved event, guest counts
// and serving type included.
const APPROVED_EVENT_EDITORS = ["ronen@raytlv.co.il"];

export function canEditApprovedEvent(user) {
  return APPROVED_EVENT_EDITORS.includes((user?.email || "").toLowerCase());
}

// Serving and flipped events use different menus (dishes are per event_type),
// so switching the type wipes the event's chosen dishes and their notes.
export async function clearEventMenu(eventId) {
  const [eventDishes, notes] = await Promise.all([
    base44.entities.Events_Dish.filter({ event_id: eventId }),
    base44.entities.EventDishNote.filter({ event_id: eventId }),
  ]);
  await Promise.all([
    ...eventDishes.map((d) => base44.entities.Events_Dish.delete(d.id)),
    ...notes.map((n) => base44.entities.EventDishNote.delete(n.id)),
  ]);
}
