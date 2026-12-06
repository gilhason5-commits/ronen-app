-- The replacement-request flow (whatsapp-reply, tasks-scheduler,
-- ceo-escalation) has used this column since the Base44 migration, but it
-- was never created: the one-hour CEO escalation query failed on every run
-- and free-text manager replies found no pending request. Applied by hand on
-- 2026-12-06. Existing rows stay NULL, so no old request escalates.
alter table "EmployeeDailyAvailability"
  add column if not exists manager_replacement_status text
  check (manager_replacement_status in ('PENDING','APPROVED','REJECTED','TIMEOUT'));

NOTIFY pgrst, 'reload schema';
