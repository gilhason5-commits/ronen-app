// Every worker starts one hour before the event; exceptions are edited by hand.
// Without an event time, falls back to the given time.
export function defaultClockIn(event, fallback = "18:30") {
  const m = /^(\d{1,2}):(\d{2})/.exec(event?.event_time || "");
  if (!m) return fallback;
  const mins = (Number(m[1]) * 60 + Number(m[2]) - 60 + 1440) % 1440;
  return `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;
}
