import { base44 } from "@/api/base44Client";

// Event tasks are created at approval time from whoever holds each task's
// role (TaskEmployee.role_id), so they are a snapshot. When a role changes
// hands, move the role's pending tasks in upcoming events to the new holder
// (or leave them unassigned when nobody holds it now) — "tasks follow the
// role". A task already handed to someone else by hand, or moved to a
// backup, is left alone: only rows still on the previous holder or on nobody
// move.
export async function syncRoleEventTasks(roleId, fromEmployeeId, toEmployee) {
  if (!roleId) return { moved: 0 };
  const templates = (await base44.entities.TaskTemplate.filter({ task_type: "PER_EVENT" }))
    .filter((t) => t.default_role === roleId || t.escalation_role_id === roleId);
  if (templates.length === 0) return { moved: 0 };

  const rows = await base44.entities.TaskAssignment.filter({ task_template_id: templates.map((t) => t.id) });
  const nowIso = new Date().toISOString();
  const upcoming = rows.filter((r) =>
    r.event_id && ["PENDING", "pending"].includes(r.status) && (r.start_time || "") >= nowIso);
  const ownerOf = new Map(templates.map((t) => [t.id, t]));
  const fromOrNobody = (id) => !id || id === fromEmployeeId;

  let moved = 0;
  await Promise.all(upcoming.map((r) => {
    const t = ownerOf.get(r.task_template_id);
    const patch = {};
    if (t.default_role === roleId && !r.original_assigned_to_id && fromOrNobody(r.assigned_to_id)
        && (r.assigned_to_id || null) !== (toEmployee?.id || null)) {
      Object.assign(patch, {
        assigned_to_id: toEmployee?.id || null,
        assigned_to_name: toEmployee?.full_name || "",
        assigned_to_phone: toEmployee?.phone_e164 || "",
        manager_id: toEmployee?.manager_id || null,
        manager_name: toEmployee?.manager_name || "",
        last_notification_start_sent_at: null,
        last_notification_end_sent_at: null,
        escalation_sent_at: null,
      });
    }
    if (t.escalation_role_id === roleId && fromOrNobody(r.escalation_employee_id)
        && (r.escalation_employee_id || null) !== (toEmployee?.id || null)) {
      Object.assign(patch, {
        escalation_employee_id: toEmployee?.id || null,
        escalation_employee_name: toEmployee?.full_name || "",
        escalation_employee_phone: toEmployee?.phone_e164 || "",
      });
    }
    if (Object.keys(patch).length === 0) return null;
    moved++;
    return base44.entities.TaskAssignment.update(r.id, patch);
  }));
  return { moved };
}

// Takes a role off whoever holds it now (the employee stays, role-less), so
// another employee can be given it. Returns the previous holder, if any.
export async function releaseRole(roleId, employees, exceptId) {
  const holder = (employees || []).find((e) => e.is_active && e.role_id === roleId && e.id !== exceptId);
  if (!holder) return null;
  await base44.entities.TaskEmployee.update(holder.id, { role_id: null, role_name: "" });
  return holder;
}
