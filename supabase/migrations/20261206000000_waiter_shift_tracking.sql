-- Waiter shift tracking on the employee card: a hand-entered starting count
-- (shifts worked before the system counted them) and the date from which the
-- attendance page's shifts (EventShift) are added on top of it.
alter table "TaskEmployee"
  add column if not exists initial_shift_count integer check (initial_shift_count is null or initial_shift_count >= 0),
  add column if not exists shift_count_start_date date;

NOTIFY pgrst, 'reload schema';
