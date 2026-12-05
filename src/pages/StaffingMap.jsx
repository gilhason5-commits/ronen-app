import React, { useMemo, useState, useEffect, useCallback, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { ChevronLeft, ChevronRight, ChevronDown, Map as MapIcon, AlertTriangle, Clock, UtensilsCrossed, FileDown, Users, Save, Loader2, Check, Wrench } from "lucide-react";
import { toast } from "sonner";
import {
  computeStaffing,
  computeFlags,
  computeOps,
  FORMAT_LABELS,
  FORMAT_OPTIONS,
  orderAgenciesForDisplay,
} from "@/lib/staffingEngine";
import { exportConstraintsPdf, exportSupplierOrdersPdf, exportFloorReportPdf } from "@/lib/staffingPdf";
import { getStaffColor } from "@/lib/staffColors";
import { getStationColor, monthDates, toDateStr, formatTimeDigits, rosterDefaultHours, staffingGuestsOf } from "@/lib/kitchenSchedule";
import { fetchKitchenShifts, saveKitchenShift, fetchEventsInRange, fetchDayNotes, saveDayNote, deleteKitchenShiftsForDay } from "@/lib/kitchenShifts";

// A single shared reference for "no rows" so a missing lookup key never
// hands a memoized row component a freshly-allocated (and thus always
// "changed") empty array.
const EMPTY_ARRAY = [];


const monthKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
const DAY_NAMES = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
const MONTH_ABBR = ["ינו׳", "פבר׳", "מרץ", "אפר׳", "מאי", "יוני", "יולי", "אוג׳", "ספט׳", "אוק׳", "נוב׳", "דצמ׳"];

// Fixed display order for the flat table's role columns — matches the paper
// sheet Ronen's team reads. Roles that exist in the rule book but aren't in
// this list (e.g. future additions) just fall in at the end, still visible.
const ROLE_DISPLAY_ORDER = [
  "מנהל אירוע",
  "פלור 1",
  "פלור 2",
  "מלצרית משפחה",
  "מנהל מרפסת",
  "מנהל מזונונים",
  "ניהול כניסה",
  "מארחת",
  "סומלייה",
  "תאורנים",
];
function orderRoleColumns(roleColumns) {
  const known = ROLE_DISPLAY_ORDER.filter((r) => roleColumns.includes(r));
  const rest = roleColumns.filter((r) => !ROLE_DISPLAY_ORDER.includes(r));
  return [...known, ...rest];
}

// One column per role in the rule book (ordered by sort_order), stable across
// every row — a role a given event doesn't need just renders as a disabled
// "—" cell instead of a red gap.
function useRoleColumns(rules) {
  return useMemo(() => {
    const order = new Map();
    rules
      .filter((r) => r.is_active && r.rule_type === "REQUIRED_ROLE")
      .forEach((r) => {
        if (!order.has(r.role_name)) order.set(r.role_name, r.sort_order ?? 0);
      });
    return [...order.entries()].sort((a, b) => a[1] - b[1]).map(([name]) => name);
  }, [rules]);
}

// The role columns are too narrow to fit a full "First Last" name — showing
// the full string just clips mid-surname into illegible fragments. First
// name alone is enough to identify who's assigned on the floor sheet.
const firstName = (fullName) => (fullName || "").trim().split(/\s+/)[0] || "";

// First name alone is ambiguous when several active employees share it (e.g.
// a few "נועם"s) — then add the surname initial, or the whole rest of the name
// if two of them share that initial too.
const shortNameCache = new WeakMap();
function shortName(fullName, employees) {
  const name = (fullName || "").trim();
  const first = firstName(name);
  if (!employees) return first;
  let byFirst = shortNameCache.get(employees);
  if (!byFirst) {
    byFirst = new Map();
    for (const e of employees) {
      if (!e.is_active) continue;
      const n = (e.full_name || "").trim();
      const f = firstName(n);
      if (!f) continue;
      if (!byFirst.has(f)) byFirst.set(f, new Set());
      byFirst.get(f).add(n);
    }
    shortNameCache.set(employees, byFirst);
  }
  const namesake = [...(byFirst.get(first) || [])].filter((n) => n !== name);
  if (namesake.length === 0) return first;
  const rest = (n) => n.slice(firstName(n).length).trim().replace(/[()]/g, "");
  const initial = (n) => rest(n).charAt(0);
  if (!rest(name)) return first;
  const clash = namesake.some((n) => initial(n) === initial(name));
  return clash ? `${first} ${rest(name)}` : `${first} ${initial(name)}׳`;
}

// Searchable replacement for the native <select>: the staff list is long, so
// the floor manager types part of a name instead of scrolling for it. The
// option list only mounts while the popover is open (Radix unmounts closed
// content), which also keeps the monthly table lighter than a <select> per cell.
function StaffPicker({ value, label, title, onSelect, employees, className, style }) {
  const [open, setOpen] = useState(false);
  const options = useMemo(
    () => employees
      .filter((e) => e.is_active)
      .sort((a, b) => (a.full_name || "").localeCompare(b.full_name || "", "he")),
    [employees]
  );
  const pick = (id) => {
    setOpen(false);
    if (id !== value) onSelect(id);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          role="combobox"
          aria-expanded={open}
          title={title}
          style={style}
          className={`w-full max-w-full h-8 text-[11px] border-0 px-1 text-center truncate focus:outline-none focus:ring-2 focus:ring-inset focus:ring-emerald-500 ${className}`}
        >
          {label}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-56 p-0" align="start" dir="rtl">
        <Command>
          <CommandInput placeholder="חיפוש שם..." className="text-right" />
          <CommandList>
            <CommandEmpty>לא נמצא</CommandEmpty>
            <CommandGroup>
              <CommandItem value="__none__ לא משובץ" onSelect={() => pick("__none__")}>
                — לא משובץ —
              </CommandItem>
              {options.map((e) => (
                <CommandItem key={e.id} value={`${e.full_name} ${e.id}`} onSelect={() => pick(e.id)}>
                  <Check className={`w-3.5 h-3.5 ml-1.5 shrink-0 ${value === e.id ? "opacity-100" : "opacity-0"}`} />
                  {e.full_name}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function RoleCell({ roleName, requiredRoles, planRows, employees, onAssign }) {
  const req = requiredRoles.find((r) => r.role_name === roleName);
  const count = req?.count || 0;
  // Someone still assigned to a slot the standard dropped (fewer guests →
  // role or slot no longer required). Kept visible until the office marks it
  // handled — i.e. told the worker they're not coming — instead of vanishing.
  const removed = planRows.filter((p) =>
    p.role_name === roleName && (p.slot || 1) > count && (p.assigned_employee_id || p.assigned_name));
  if (!req && removed.length === 0) {
    return <div className="h-8 flex items-center justify-center text-stone-300 text-xs">—</div>;
  }
  const slots = Array.from({ length: count }, (_, i) => i + 1);
  return (
    <div className="flex flex-col h-full divide-y divide-white">
      {slots.map((slot) => {
        const assigned = planRows.find((p) => p.role_name === roleName && (p.slot || 1) === slot);
        const filled = !!(assigned?.assigned_employee_id || assigned?.assigned_name);
        const color = filled ? getStaffColor(assigned?.assigned_name) : null;
        return (
          <StaffPicker
            key={slot}
            value={assigned?.assigned_employee_id || "__none__"}
            label={filled ? shortName(assigned?.assigned_name, employees) : "— לא משובץ —"}
            title={filled ? assigned?.assigned_name : undefined}
            onSelect={(employee) => onAssign({ role_name: roleName, slot, employee })}
            style={filled ? color.style : undefined}
            className={filled ? `${color.className} font-semibold` : "bg-red-800 text-white font-semibold"}
            employees={employees}
          />
        );
      })}
      {removed.map((p) => (
        <div
          key={p.id}
          className="h-8 flex items-center justify-between gap-1 px-1 bg-amber-300 text-amber-950 text-[11px] font-semibold"
          title={`${roleName} הוסר מהתקן — ${p.assigned_name} עדיין חושב/ת שמגיע/ה. עדכנו אותו/ה ולחצו "טופל".`}
        >
          <span className="truncate line-through">{shortName(p.assigned_name, employees)}</span>
          <button
            className="shrink-0 rounded bg-white/80 px-1 text-[10px] hover:bg-white"
            onClick={() => onAssign({ role_name: roleName, slot: p.slot || 1, employee: "__none__" })}
          >
            טופל
          </button>
        </div>
      ))}
    </div>
  );
}

// Memoized: this row is re-created for every event in the monthly table, so
// without memo, editing one event's staffing (or any query invalidation)
// re-renders every other row too, causing visible input lag on the busiest
// months.
// Waiter quantities (per-agency columns, total column, gap flags) are hidden
// from the floor table for now because nobody fills them in. Flip to restore.
const SHOW_WAITER_COUNTS = false;

const EventTableRow = React.memo(function EventTableRow({ event, rules, agencies, displayAgencies, displayRoleColumns, allEvents, employees, planRows, splitRows, onChange }) {
  const [open, setOpen] = useState(false);
  const queryClient = useQueryClient();
  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["staffingPlans"] });
    queryClient.invalidateQueries({ queryKey: ["agencySplits"] });
    queryClient.invalidateQueries({ queryKey: ["staffingEvents"] });
  };

  const staffing = useMemo(() => computeStaffing(event, rules, agencies, allEvents), [event, rules, agencies, allEvents]);
  const flags = useMemo(
    () => computeFlags(event, staffing, planRows, splitRows).filter((f) => SHOW_WAITER_COUNTS || f.role_name !== "מלצרים"),
    [event, staffing, planRows, splitRows]
  );

  const setFormat = useMutation({
    mutationFn: (staffing_format) => base44.entities.Event.update(event.id, { staffing_format }),
    onSuccess: invalidate,
    onError: (e) => toast.error(e.message),
  });

  const assignRole = useMutation({
    mutationFn: async ({ role_name, slot, employee }) => {
      const existing = planRows.find((p) => p.role_name === role_name && (p.slot || 1) === slot);
      const emp = employees.find((e) => e.id === employee);
      const prevName = existing?.assigned_name || null;
      if (employee === "__none__") {
        if (existing) await base44.entities.EventStaffingPlan.delete(existing.id);
        onChange?.({ event, role_name, from: prevName, to: null });
        return;
      }
      const data = {
        event_id: event.id,
        role_name,
        slot,
        assigned_employee_id: emp?.id || null,
        assigned_name: emp?.full_name || employee,
      };
      if (existing) await base44.entities.EventStaffingPlan.update(existing.id, data);
      else await base44.entities.EventStaffingPlan.create(data);
      onChange?.({ event, role_name, from: prevName, to: data.assigned_name });
    },
    onSuccess: invalidate,
    onError: (e) => toast.error(e.message),
  });

  const setSplit = useMutation({
    mutationFn: async ({ agency, count }) => {
      const existing = splitRows.find((s) => s.agency_id === agency.id);
      const prevCount = existing ? existing.planned_count : null;
      const data = {
        event_id: event.id,
        agency_id: agency.id,
        agency_name: agency.name,
        planned_count: count,
        is_override: true,
      };
      if (existing) await base44.entities.EventAgencySplit.update(existing.id, data);
      else await base44.entities.EventAgencySplit.create(data);
      onChange?.({ event, role_name: `כמות מלצרים — ${agency.name}`, from: prevCount, to: count, agency_name: agency.name });
    },
    onSuccess: invalidate,
    onError: (e) => toast.error(e.message),
  });

  const date = new Date(`${event.event_date}T00:00:00`);
  // "כמות" matches the same confirmed-guests figure (no reserves) that
  // staffing.requiredRoles is actually computed from.
  const displayGuestCount = staffingGuestsOf(event);
  const bigEvent = displayGuestCount >= 300;
  const bigEventCellClass = bigEvent ? "bg-yellow-200" : "";
  const redCount = flags.filter((f) => f.severity === "red").length;
  const yellowCount = flags.length - redCount;

  const plannedByAgency = new Map(splitRows.map((s) => [s.agency_id, s.planned_count]));
  const computedByAgency = new Map(staffing.split.map((s) => [s.agency_id, s.planned_count]));
  const plannedWaiters = agencies.reduce(
    (sum, a) => sum + (plannedByAgency.has(a.id) ? Number(plannedByAgency.get(a.id)) || 0 : Number(computedByAgency.get(a.id)) || 0),
    0
  );

  const colSpan = (SHOW_WAITER_COUNTS ? 10 : 9) + displayRoleColumns.length + displayAgencies.length;

  return (
    <>
      <tr className="hover:bg-stone-50/70">
        <td className="border border-stone-300 px-0.5 py-1 text-center">
          <button onClick={() => setOpen((o) => !o)} className="p-0.5 hover:bg-stone-100 rounded">
            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? "" : "-rotate-90"}`} />
          </button>
        </td>
        <td className={`border border-stone-300 px-1.5 py-1 font-medium text-stone-900 truncate text-xs ${bigEventCellClass}`} title={event.event_name}>
          {event.event_name}
        </td>
        <td className={`border border-stone-300 px-1 py-1 text-stone-600 text-xs text-center ${bigEventCellClass}`}>
          {date.getDate()}.{date.getMonth() + 1}
        </td>
        <td className={`border border-stone-300 px-1 py-1 text-stone-600 text-xs text-center truncate ${bigEventCellClass}`}>
          {DAY_NAMES[date.getDay()]}
        </td>
        <td className="border border-stone-300 px-1 py-1 text-stone-600 text-xs text-center">
          {event.event_time || "-"}
        </td>
        <td className={`border border-stone-300 px-1 py-1 text-stone-600 text-xs text-center font-mono ${bigEventCellClass}`}>
          {staffing.briefTime || "-"}
        </td>
        <td className={`border border-stone-300 px-1 py-1 text-stone-600 text-xs text-center ${bigEventCellClass}`}>
          {displayGuestCount}
        </td>
        <td className="border border-stone-300 p-0.5">
          <Select value={event.staffing_format || "serving"} onValueChange={(v) => setFormat.mutate(v)}>
            <SelectTrigger className="h-8 text-[11px] px-1.5 bg-white w-full"><SelectValue /></SelectTrigger>
            <SelectContent>{FORMAT_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
          </Select>
        </td>
        {displayAgencies.map((agency) => {
          const value = plannedByAgency.has(agency.id) ? plannedByAgency.get(agency.id) : (computedByAgency.get(agency.id) ?? 0);
          const isOverride = splitRows.find((s) => s.agency_id === agency.id)?.is_override;
          return (
            <td key={agency.id} className="border border-stone-300 p-0.5">
              <input
                type="number"
                className={`w-full h-8 text-[11px] text-center rounded border px-0.5 focus:outline-none focus:ring-2 focus:ring-emerald-500 ${
                  isOverride ? "bg-amber-50 border-amber-300" : "bg-white border-stone-200"
                }`}
                value={value}
                onChange={(e) => setSplit.mutate({ agency, count: Number(e.target.value) || 0 })}
              />
            </td>
          );
        })}
        {SHOW_WAITER_COUNTS && (
          <td className="border border-stone-300 px-1 py-1 text-center text-xs whitespace-nowrap">
            <span className={plannedWaiters === staffing.waiterCount ? "text-emerald-700 font-semibold" : "text-red-700 font-semibold"}>
              {plannedWaiters}
            </span>
            <span className="text-stone-400">/{staffing.waiterCount}</span>
          </td>
        )}
        {displayRoleColumns.map((roleName) => (
          <td key={roleName} className="border border-stone-300 p-0">
            <RoleCell
              roleName={roleName}
              requiredRoles={staffing.requiredRoles}
              planRows={planRows}
              employees={employees}
              onAssign={(payload) => assignRole.mutate(payload)}
            />
          </td>
        ))}
        <td className="border border-stone-300 px-1 py-1 text-center">
          <div className="flex items-center justify-center gap-1 flex-wrap" title={flags.map((f) => f.message).join("\n")}>
            {redCount > 0 && <Badge className="bg-red-600 gap-1 text-[10px] px-1.5">{redCount}</Badge>}
            {yellowCount > 0 && <Badge className="bg-amber-500 gap-1 text-[10px] px-1.5">{yellowCount}</Badge>}
            {flags.length === 0 && <Badge variant="outline" className="text-[10px] px-1.5 text-emerald-700 border-emerald-300">תקין</Badge>}
          </div>
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={colSpan} className="border border-stone-300 bg-slate-50/60 p-4">
            <div className="grid md:grid-cols-2 gap-4">
              <div>
                <h4 className="text-sm font-semibold mb-2 flex items-center gap-1"><Clock className="w-4 h-4" /> לוח הגעה</h4>
                <div className="rounded border bg-white divide-y text-sm">
                  {staffing.arrivals.map((a, i) => (
                    <div key={i} className="flex justify-between px-3 py-1.5">
                      <span>{a.role_name}</span><span className="font-mono">{a.arrival}</span>
                    </div>
                  ))}
                  {staffing.arrivals.length === 0 && <div className="px-3 py-2 text-slate-400">אין שעת אירוע — לא ניתן לחשב</div>}
                </div>
              </div>
              <div>
                <h4 className="text-sm font-semibold mb-2 flex items-center gap-1"><UtensilsCrossed className="w-4 h-4" /> תפעול וניקיון</h4>
                <div className="rounded border bg-white divide-y text-sm">
                  {[...staffing.ops, ...staffing.extras].map((o, i) => (
                    <div key={i} className="flex justify-between px-3 py-1.5">
                      <span>
                        {o.role_name}{o.special ? " (תוספת יום)" : ""}
                        {(o.start_time || o.end_time) && <span className="text-slate-500 mr-1 font-mono text-xs">{o.start_time || "?"}–{o.end_time || "?"}</span>}
                      </span>
                      <span>{o.count || ""}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
            {flags.length > 0 && (
              <div className="space-y-1 mt-4">
                {flags.map((f, i) => (
                  <div key={i} className={`text-sm rounded px-3 py-1.5 flex items-center gap-2 ${f.severity === "red" ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-700"}`}>
                    <AlertTriangle className="w-4 h-4 shrink-0" /> {f.message}
                  </div>
                ))}
              </div>
            )}
          </td>
        </tr>
      )}
    </>
  );
});

// One cell in the kitchen weekly grid: free-text clock-in/out for one person
// on one day, defaulting to their usual hours but always overridable — days
// off are just left blank (shown as a faint "X" placeholder).
// Two boxes side by side per day (clock-in on the right, clock-out on the
// left) instead of stacked lines — same underlying fields, same on-blur save.
// Memoized for the same reason as EventTableRow — there's one of these per
// person per day across the whole month, so an un-memoized version re-renders
// the entire grid on every keystroke in any single cell.
//
// Nothing the person typed is ever overwritten by a server echo: while the
// cell holds an edit that isn't saved yet (or whose save failed) the props
// are ignored, and a failed save keeps the typed value, turns the cell red
// and is retried on the next blur instead of vanishing behind a toast.
const KitchenShiftCell = React.memo(function KitchenShiftCell({ member, shift, dateStr, onSave, registry, defaultIn = "", defaultOut = "" }) {
  // What the cell shows when nothing is typed: the saved shift if there is
  // one (even a saved *blank* — that is an explicit day off), else the
  // person's default hours.
  // The defaults are worked out per day by the grid (see defaultHoursFor) —
  // blank on a day with nothing to staff, so it shows as off ("X"). A saved
  // row always wins — hours already stored are shown exactly as stored.
  const baseIn = shift ? shift.clock_in ?? "" : defaultIn;
  const baseOut = shift ? shift.clock_out ?? "" : defaultOut;
  const [clockIn, setClockIn] = useState(baseIn);
  const [clockOut, setClockOut] = useState(baseOut);
  const [failed, setFailed] = useState(false);
  const unsavedRef = useRef(false);
  const savingRef = useRef(0);
  const editCountRef = useRef(0);
  const lastCommitRef = useRef(Promise.resolve(true));
  const commitRef = useRef(null);
  const focusedRef = useRef(false);
  const timerRef = useRef(null);

  useEffect(() => {
    // Never rewrite the boxes under someone who is typing in them.
    if (unsavedRef.current || savingRef.current > 0 || focusedRef.current) return;
    setClockIn(baseIn);
    setClockOut(baseOut);
  }, [baseIn, baseOut]);

  // Resolves true when the cell holds nothing unsaved afterwards, false if
  // its save failed. `keepText` (autosave-while-typing) saves the formatted
  // value but leaves the boxes as typed so a pause mid-number doesn't
  // rewrite it under the cursor; the tidy-up happens on blur.
  const commit = (keepText = false) => {
    const run = doCommit(keepText);
    lastCommitRef.current = run;
    return run;
  };
  commitRef.current = commit;

  const doCommit = async (keepText) => {
    const formattedIn = formatTimeDigits(clockIn);
    const formattedOut = formatTimeDigits(clockOut);
    if (!keepText) {
      setClockIn(formattedIn);
      setClockOut(formattedOut);
    }
    if (formattedIn === baseIn && formattedOut === baseOut) {
      unsavedRef.current = false;
      setFailed(false);
      return true;
    }
    unsavedRef.current = true;
    savingRef.current += 1;
    const editsAtSave = editCountRef.current;
    try {
      await onSave(member, dateStr, { clock_in: formattedIn, clock_out: formattedOut });
      setFailed(false);
      // Only "clean" if nothing newer was typed while this save was in flight.
      if (editCountRef.current === editsAtSave) unsavedRef.current = false;
      return !unsavedRef.current;
    } catch {
      setFailed(true);
      return false;
    } finally {
      savingRef.current -= 1;
    }
  };

  // Lets the table's "שמור" button flush this cell: wait for its in-flight
  // save, then save again if anything is still unsaved (a failed save, or
  // something typed meanwhile).
  useEffect(() => {
    if (!registry) return undefined;
    const key = `${member.id}|${dateStr}`;
    registry.set(key, {
      isUnsaved: () => unsavedRef.current,
      flush: async () => {
        clearTimeout(timerRef.current);
        await lastCommitRef.current;
        if (!unsavedRef.current) return true;
        return commitRef.current();
      },
    });
    return () => registry.delete(key);
  }, [registry, member.id, dateStr]);

  // Saving must not depend on the person doing anything after typing (leaving
  // the box, pressing a button): every edit schedules a save after a short
  // pause, blur/Enter save immediately, and a cell that unmounts (month
  // switch, navigation) with something unsaved saves on the way out.
  const AUTOSAVE_DELAY_MS = 1000;
  const edit = (setter) => (e) => {
    unsavedRef.current = true;
    editCountRef.current += 1;
    setter(e.target.value);
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => commitRef.current(true), AUTOSAVE_DELAY_MS);
  };
  const handleFocus = () => { focusedRef.current = true; };
  const handleBlur = () => {
    focusedRef.current = false;
    clearTimeout(timerRef.current);
    commit();
  };
  const handleKeyDown = (e) => {
    if (e.key === "Enter") e.currentTarget.blur();
  };
  useEffect(() => () => {
    clearTimeout(timerRef.current);
    if (unsavedRef.current) commitRef.current(true);
  }, []);

  const isOff = !clockIn.trim() && !clockOut.trim();
  const inputClass = `w-1/2 h-[18px] p-0 leading-none min-w-0 text-[15px] border-0 bg-transparent focus:outline-none focus:ring-1 focus:ring-inset focus:ring-emerald-700 ${isOff ? "opacity-40" : "font-semibold"}`;

  return (
    <div
      dir="rtl"
      data-cell={`${member.id}|${dateStr}`}
      title={failed ? "השמירה נכשלה — הערך עדיין לא נשמר. לחץ על כפתור השמירה כדי לנסות שוב" : undefined}
      className={`flex items-stretch h-[18px] divide-x divide-x-reverse divide-black/10 ${failed ? "ring-2 ring-inset ring-red-600 bg-red-100/70" : ""}`}
    >
      <input type="text" value={clockIn} placeholder="X" className={`${inputClass} text-left pl-0.5`} onChange={edit(setClockIn)} onFocus={handleFocus} onBlur={handleBlur} onKeyDown={handleKeyDown} />
      <input type="text" value={clockOut} placeholder="X" className={`${inputClass} text-right pr-0.5`} onChange={edit(setClockOut)} onFocus={handleFocus} onBlur={handleBlur} onKeyDown={handleKeyDown} />
    </div>
  );
});

// Editable "שם האירוע" for a day that has no event (stored per table in
// KitchenDayNote). Same no-blur-needed autosave as the hour cells: saves ~1s
// after the last keystroke, on Enter/blur, on unmount, and when the page's
// שמור button flushes it.
const DayNoteInput = React.memo(function DayNoteInput({ dateStr, note, onSave, registry }) {
  const base = note?.label ?? "";
  const [text, setText] = useState(base);
  const [failed, setFailed] = useState(false);
  const textRef = useRef(base);
  const baseRef = useRef(base);
  const unsavedRef = useRef(false);
  const focusedRef = useRef(false);
  const timerRef = useRef(null);
  const lastRef = useRef(Promise.resolve(true));
  baseRef.current = base;

  useEffect(() => {
    if (unsavedRef.current || focusedRef.current) return;
    textRef.current = base;
    setText(base);
  }, [base]);

  const save = () => {
    const run = (async () => {
      const value = textRef.current.trim();
      if (value === baseRef.current) { unsavedRef.current = false; setFailed(false); return true; }
      unsavedRef.current = true;
      const sent = textRef.current;
      try {
        await onSave(dateStr, value);
        setFailed(false);
        if (textRef.current === sent) unsavedRef.current = false;
        return !unsavedRef.current;
      } catch {
        setFailed(true);
        return false;
      }
    })();
    lastRef.current = run;
    return run;
  };
  const saveRef = useRef(save);
  saveRef.current = save;

  useEffect(() => {
    if (!registry) return undefined;
    const key = `note|${dateStr}`;
    registry.set(key, {
      isUnsaved: () => unsavedRef.current,
      flush: async () => {
        clearTimeout(timerRef.current);
        await lastRef.current;
        if (!unsavedRef.current) return true;
        return saveRef.current();
      },
    });
    return () => registry.delete(key);
  }, [registry, dateStr]);

  useEffect(() => () => {
    clearTimeout(timerRef.current);
    if (unsavedRef.current) saveRef.current();
  }, []);

  return (
    <input
      type="text"
      dir="rtl"
      value={text}
      placeholder="שם האירוע"
      title={failed ? "השמירה נכשלה — הטקסט עדיין לא נשמר" : "יום ללא אירוע — אפשר לכתוב כאן שם"}
      className={`w-full min-w-0 h-[18px] p-0 leading-none bg-transparent text-center text-[13px] font-medium text-stone-700 placeholder:text-stone-300 border-0 focus:outline-none focus:ring-1 focus:ring-emerald-700 ${failed ? "ring-2 ring-red-600 bg-red-100/70" : ""}`}
      onChange={(e) => {
        textRef.current = e.target.value;
        unsavedRef.current = true;
        setText(e.target.value);
        clearTimeout(timerRef.current);
        // An emptied name isn't autosaved: clearing it wipes the day's hours
        // (see handleSaveNote), which must wait until the person leaves the
        // box — not fire while they're about to type a new name.
        if (e.target.value.trim()) timerRef.current = setTimeout(() => saveRef.current(), 1000);
      }}
      onFocus={() => { focusedRef.current = true; }}
      onBlur={() => { focusedRef.current = false; clearTimeout(timerRef.current); save(); }}
      onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
    />
  );
});

// Fixed weekly roster grid for kitchen/cleaning staff — unlike the floor
// table above, these shifts aren't derived from an event's guest count or
// any StaffingRule formula. Each person keeps roughly the same hours every
// week (managed in ספר התקנים ← צוות מטבח); this just lets the manager
// override a specific day when someone comes in earlier/later or is off.
function KitchenScheduleTable({ month, group = "kitchen", title = "צוות מטבח וניקיון", departmentName }) {
  const queryClient = useQueryClient();

  // Name cells are swappable: click one to pick a different active employee
  // from the department that matches this table, without touching ספר
  // התקנים. Scoped to that department so the kitchen table can't offer ops
  // people and vice versa.
  const { data: departments = [] } = useQuery({
    queryKey: ["departments"],
    queryFn: () => base44.entities.Department.list(),
  });
  const { data: allEmployeesForSwap = [] } = useQuery({
    queryKey: ["taskEmployees"],
    queryFn: () => base44.entities.TaskEmployee.list(),
  });
  const departmentEmployees = useMemo(() => {
    const dept = departments.find((d) => d.name === departmentName);
    if (!dept) return [];
    return allEmployeesForSwap
      .filter((e) => e.is_active && e.department_id === dept.id)
      .sort((a, b) => (a.full_name || "").localeCompare(b.full_name || "", "he"));
  }, [departments, allEmployeesForSwap, departmentName]);
  const days = useMemo(() => monthDates(month), [month]);
  const dayStrs = useMemo(() => days.map(toDateStr), [days]);

  const { data: members = [] } = useQuery({
    queryKey: ["kitchenRoster"],
    queryFn: () => base44.entities.KitchenRosterMember.list("sort_order"),
  });
  const activeMembers = useMemo(
    () => members.filter((m) => m.is_active && (m.roster_group || "kitchen") === group),
    [members, group]
  );
  const stations = useMemo(() => {
    const seen = [];
    for (const m of activeMembers) if (!seen.includes(m.station)) seen.push(m.station);
    return seen;
  }, [activeMembers]);

  // Only the visible month, fetched in pages (see kitchenShifts.js) — the old
  // "list all, oldest first, limit 5000" call was silently cut off at 1000
  // rows by the API, which would have hidden the newest shifts. Refetches on
  // tab focus so a second person's edits show up instead of a stale grid.
  const shiftsKey = ["kitchenShifts", dayStrs[0], dayStrs[dayStrs.length - 1]];
  const { data: shifts = [] } = useQuery({
    queryKey: shiftsKey,
    queryFn: () => fetchKitchenShifts(dayStrs[0], dayStrs[dayStrs.length - 1]),
    refetchOnWindowFocus: true,
  });
  const weekShifts = useMemo(() => shifts.filter((s) => dayStrs.includes(s.shift_date)), [shifts, dayStrs]);

  const { data: allEvents = [] } = useQuery({
    queryKey: ["kitchenScheduleEvents", dayStrs[0], dayStrs[dayStrs.length - 1]],
    // From two days before the month so a Sunday on the 1st/2nd still sees
    // the previous Friday's event (pot-washing Sunday rule).
    queryFn: () => fetchEventsInRange(toDateStr(new Date(days[0].getFullYear(), days[0].getMonth(), -1)), dayStrs[dayStrs.length - 1]),
  });
  const notesKey = ["kitchenDayNotes", group, dayStrs[0], dayStrs[dayStrs.length - 1]];
  const { data: dayNotes = [] } = useQuery({
    queryKey: notesKey,
    queryFn: () => fetchDayNotes(dayStrs[0], dayStrs[dayStrs.length - 1], group),
  });
  const noteByDay = useMemo(() => new Map(dayNotes.map((n) => [n.shift_date, n])), [dayNotes]);

  const guestsByDay = useMemo(() => {
    const map = new Map();
    for (const e of allEvents) {
      if (e.status === "cancelled" || !dayStrs.includes(e.event_date)) continue;
      const g = staffingGuestsOf(e);
      map.set(e.event_date, (map.get(e.event_date) || 0) + g);
    }
    return map;
  }, [allEvents, dayStrs]);
  const eventNamesByDay = useMemo(() => {
    const map = new Map();
    for (const e of allEvents) {
      if (e.status === "cancelled" || !dayStrs.includes(e.event_date)) continue;
      const list = map.get(e.event_date) || [];
      list.push(e.event_name);
      map.set(e.event_date, list);
    }
    return map;
  }, [allEvents, dayStrs]);

  // Every day of the month is shown, one Sunday–Saturday week per block,
  // the weeks stacked one under the other like the paper sheet. A day with no
  // event shows "X" in every hours cell and an editable name instead of an
  // event name.
  const eventDaySet = useMemo(() => new Set(allEvents.filter((e) => e.status !== "cancelled").map((e) => e.event_date)), [allEvents]);

  // Hours a cell shows when nothing is saved for it. Pot washers follow the
  // guest-count standard (see potWashDefaultHours); everyone else gets their
  // fixed default hours on event days and is off otherwise. Fixed weekly
  // hours (e.g. every Friday 07:00–11:00) apply whether or not there's an event.
  // Big-event hours replace the default hours on days with at least
  // min_guests guests (e.g. IAN 18:00–00:01 from 201); weekly hours still win.
  const defaultHoursFor = (member, d) =>
    rosterDefaultHours(member, d, { eventDaySet, guestsByDay, dayLabelOf: (ds) => noteByDay.get(ds)?.label });
  const weeks = useMemo(() => {
    const result = [];
    let current = new Array(7).fill(null);
    // Every week has all 7 columns, every day the same width — the first/last
    // week's days from neighbouring months are greyed-out blanks.
    for (const d of days) {
      current[d.getDay()] = d;
      if (d.getDay() === 6) { result.push(current); current = new Array(7).fill(null); }
    }
    if (current.some(Boolean)) result.push(current);
    return result;
  }, [days]);

  // Erasing a day's name also erases that day's hours in this table.
  const handleSaveNote = useCallback(async (dateStr, label) => {
    try {
      const hadLabel = Boolean((noteByDay.get(dateStr)?.label || "").trim());
      const saved = await saveDayNote({ shift_date: dateStr, roster_group: group, label });
      if (hadLabel && !label) {
        await deleteKitchenShiftsForDay(activeMembers.map((m) => m.id), dateStr);
        const memberIds = new Set(activeMembers.map((m) => m.id));
        queryClient.setQueryData(shiftsKey, (old = []) =>
          old.filter((sh) => !(sh.shift_date === dateStr && memberIds.has(sh.member_id)))
        );
      }
      queryClient.setQueryData(notesKey, (old = []) => {
        const idx = old.findIndex((n) => n.shift_date === saved.shift_date);
        if (idx === -1) return [...old, saved];
        const next = old.slice();
        next[idx] = saved;
        return next;
      });
      setLastSavedAt(new Date());
    } catch (e) {
      toast.error(`שם האירוע ב-${dateStr} לא נשמר: ${e.message}`);
      throw e;
    }
  }, [queryClient, group, noteByDay, activeMembers, dayStrs[0], dayStrs[dayStrs.length - 1]]);

  // The "מטבח חם" station covers the OPS-standard "טבח" base headcount (4 up
  // to 250 guests). "אקסטרה" (סטיבן — no default hours, called in only when
  // needed) is the 5th chef the standard adds above 250. Flag days where the
  // standard requires more chefs than are scheduled across both stations, so
  // a guest-count crossing 251+ doesn't silently sit unfilled, and name who's
  // available to cover it.
  const { data: rules = [] } = useQuery({
    queryKey: ["staffingRules"],
    queryFn: () => base44.entities.StaffingRule.list("sort_order"),
  });
  const chefShortfallByDay = useMemo(() => {
    const map = new Map();
    const chefPool = activeMembers.filter((m) => m.station === "מטבח חם" || m.station === "אקסטרה");
    if (chefPool.length === 0) return map;
    const isScheduled = (m, ds) => {
      const shift = weekShifts.find((s) => s.member_id === m.id && s.shift_date === ds);
      const clockIn = shift ? shift.clock_in : m.default_clock_in;
      const clockOut = shift ? shift.clock_out : m.default_clock_out;
      return Boolean((clockIn || "").trim() || (clockOut || "").trim());
    };
    for (const ds of dayStrs) {
      const guests = guestsByDay.get(ds) || 0;
      if (guests <= 0) continue;
      const { ops } = computeOps({ total_guests: guests, event_date: ds }, rules, []);
      const required = ops.find((o) => o.role_name === "טבח")?.count || 0;
      const scheduled = chefPool.filter((m) => isScheduled(m, ds)).length;
      if (required > scheduled) {
        const available = chefPool.filter((m) => m.station === "אקסטרה" && !isScheduled(m, ds)).map((m) => m.full_name);
        map.set(ds, { required, scheduled, available });
      }
    }
    return map;
  }, [rules, dayStrs, guestsByDay, weekShifts, activeMembers]);

  // Saves are one atomic upsert per (member, date), chained per cell so two
  // quick edits to the same cell (Tab from one box to the other) land in the
  // order they were made. A blank/blank cell is stored as an explicit "day
  // off" row — deleting it would make the person's default hours reappear.
  const saveQueues = useRef(new Map());
  const [pendingSaves, setPendingSaves] = useState(0);
  const [lastSavedAt, setLastSavedAt] = useState(null);
  const applySaved = useCallback((saved) => {
    queryClient.setQueryData(shiftsKey, (old = []) => {
      const idx = old.findIndex((s) => s.member_id === saved.member_id && s.shift_date === saved.shift_date);
      if (idx === -1) return [...old, saved];
      const next = old.slice();
      next[idx] = saved;
      return next;
    });
  }, [queryClient, shiftsKey[1], shiftsKey[2]]);

  const handleSaveShift = useCallback((member, dateStr, { clock_in, clock_out }) => {
    const key = `${member.id}|${dateStr}`;
    const row = {
      member_id: member.id,
      member_name: member.full_name,
      station: member.station,
      shift_date: dateStr,
      clock_in: (clock_in || "").trim(),
      clock_out: (clock_out || "").trim(),
    };
    setPendingSaves((n) => n + 1);
    const previous = saveQueues.current.get(key) || Promise.resolve();
    const run = previous.catch(() => {}).then(() => saveKitchenShift(row));
    saveQueues.current.set(key, run);
    return run
      .then((saved) => { applySaved(saved); setLastSavedAt(new Date()); })
      .catch((e) => {
        toast.error(`השעות של ${member.full_name} ב-${dateStr} לא נשמרו: ${e.message}`);
        throw e;
      })
      .finally(() => {
        setPendingSaves((n) => n - 1);
        if (saveQueues.current.get(key) === run) saveQueues.current.delete(key);
      });
  }, [applySaved]);

  // Explicit "שמור" button. Autosave on blur stays; this forces every cell
  // with something unsaved (including ones whose save failed) to save now,
  // waits for all of it, and tells the person plainly whether everything
  // landed.
  const cellRegistry = useRef(new Map());
  const [saveState, setSaveState] = useState({ status: "idle", failed: 0 });
  const savedTimerRef = useRef(null);
  useEffect(() => () => clearTimeout(savedTimerRef.current), []);
  const saveAll = async () => {
    clearTimeout(savedTimerRef.current);
    setSaveState({ status: "saving", failed: 0 });
    const results = await Promise.all([...cellRegistry.current.values()].map((cell) => cell.flush()));
    await Promise.allSettled([...saveQueues.current.values()]);
    const failed = results.filter((ok) => ok === false).length;
    if (failed > 0) {
      setSaveState({ status: "error", failed });
      toast.error(`${failed} תאים לא נשמרו — מסומנים באדום, אפשר ללחוץ שוב על שמור`);
      return;
    }
    setSaveState({ status: "saved", failed: 0 });
    toast.success("כל השעות נשמרו");
    savedTimerRef.current = setTimeout(() => setSaveState({ status: "idle", failed: 0 }), 3000);
  };
  const saving = saveState.status === "saving" || pendingSaves > 0;

  // Don't let the tab close/reload while anything is unsaved or in flight —
  // checked at the moment of leaving, so a half-typed cell counts too. Also
  // push out whatever is pending when the tab is hidden or the page goes away.
  useEffect(() => {
    const anyUnsaved = () => [...cellRegistry.current.values()].some((cell) => cell.isUnsaved());
    const warn = (e) => {
      if (anyUnsaved() || saveQueues.current.size > 0) { e.preventDefault(); e.returnValue = ""; }
    };
    const flushNow = () => { for (const cell of cellRegistry.current.values()) if (cell.isUnsaved()) cell.flush(); };
    const onVisibility = () => { if (document.visibilityState === "hidden") flushNow(); };
    window.addEventListener("beforeunload", warn);
    window.addEventListener("pagehide", flushNow);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("beforeunload", warn);
      window.removeEventListener("pagehide", flushNow);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  const swapMember = useMutation({
    mutationFn: async ({ member, employee }) =>
      base44.entities.KitchenRosterMember.update(member.id, { employee_id: employee.id, full_name: employee.full_name }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["kitchenRoster"] });
      toast.success("העובד הוחלף");
    },
    onError: (e) => toast.error(e.message),
  });

  const monthLabel = month.toLocaleDateString("he-IL", { month: "long", year: "numeric" });

  return (
    <div className="bg-white border border-stone-300 overflow-x-auto">
      <div className="px-3 py-2 border-b border-stone-200 flex items-center justify-between flex-wrap gap-2">
        <h2 className="text-sm font-bold text-stone-800 flex items-center gap-1.5">
          <UtensilsCrossed className="w-4 h-4 text-emerald-700" /> {title} — {monthLabel}
        </h2>
        {lastSavedAt && (
          <span className="text-[11px] text-stone-500 ms-auto">
            נשמר לאחרונה ב-{lastSavedAt.toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
          </span>
        )}
        <Button
          size="sm"
          onClick={saveAll}
          disabled={saving}
          className={`h-7 gap-1.5 text-xs ${saveState.status === "error" ? "bg-red-600 hover:bg-red-700" : "bg-emerald-700 hover:bg-emerald-800"} text-white`}
        >
          {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : saveState.status === "saved" ? <Check className="w-3.5 h-3.5" /> : <Save className="w-3.5 h-3.5" />}
          {saving ? "שומר…" : saveState.status === "saved" ? "נשמר" : saveState.status === "error" ? `${saveState.failed} לא נשמרו — נסה שוב` : "שמור"}
        </Button>
      </div>
      <div>
        {weeks.map((week, wi) => (
          <table key={wi} className={`w-full table-fixed text-sm border-collapse border-2 border-black ${wi > 0 ? "mt-3" : ""}`}>
            <colgroup>
              <col style={{ width: "58px" }} />
              <col style={{ width: "108px" }} />
              {week.map((_, di) => <col key={di} />)}
            </colgroup>
            <thead>
              <tr className="bg-stone-200">
                <th className="border border-stone-300 bg-white" colSpan={2} />
                {week.map((d, di) => d ? (
                  <th key={toDateStr(d)} className="border border-stone-300 px-0 py-0 h-[18px] leading-none text-center font-bold text-stone-800 text-[14px] overflow-hidden">
                    {`${String(d.getDate()).padStart(2, "0")}-${MONTH_ABBR[d.getMonth()]}`}
                  </th>
                ) : <th key={`blank-${di}`} className="border border-stone-300 bg-stone-100" />)}
              </tr>
              <tr className="bg-stone-100">
                <th className="border border-stone-300 bg-white" colSpan={2} />
                {week.map((d, di) => d ? (
                  <th key={toDateStr(d)} className="border border-stone-300 px-0 py-0 h-[18px] leading-none text-center font-medium text-stone-600 text-[13px] overflow-hidden">
                    {DAY_NAMES[d.getDay()]}
                  </th>
                ) : <th key={`blank-${di}`} className="border border-stone-300 bg-stone-100" />)}
              </tr>
              <tr className="bg-stone-100">
                <th className="border border-stone-300 h-[18px] py-0 leading-none text-[13px] font-bold text-stone-700" colSpan={2}>שם האירוע</th>
                {week.map((d, di) => {
                  if (!d) return <th key={`blank-${di}`} className="border border-stone-300 bg-stone-100" />;
                  const ds = toDateStr(d);
                  const names = eventNamesByDay.get(ds) || [];
                  const hasEvent = eventDaySet.has(ds);
                  return (
                    <th
                      key={ds}
                      className={`border border-stone-300 text-center font-medium text-stone-700 text-[13px] leading-none h-[18px] overflow-hidden text-ellipsis whitespace-nowrap ${hasEvent ? "px-1 py-0" : "p-0"}`}
                      title={hasEvent ? names.join(" / ") : undefined}
                    >
                      {hasEvent ? (
                        names.join(" / ") || "-"
                      ) : (
                        <DayNoteInput dateStr={ds} note={noteByDay.get(ds)} onSave={handleSaveNote} registry={cellRegistry.current} />
                      )}
                    </th>
                  );
                })}
              </tr>
              <tr className="bg-stone-50">
                <th className="border border-stone-300 h-[18px] py-0 leading-none text-[13px] font-bold text-stone-700" colSpan={2}>סועדים</th>
                {week.map((d, di) => {
                  if (!d) return <th key={`blank-${di}`} className="border border-stone-300 bg-stone-100" />;
                  const ds = toDateStr(d);
                  const g = guestsByDay.get(ds) || 0;
                  const shortfall = chefShortfallByDay.get(ds);
                  return (
                    <th
                      key={ds}
                      className={`border border-stone-300 px-1 py-0 h-[18px] leading-none text-center font-semibold text-[13px] ${shortfall ? "bg-red-50" : ""}`}
                      title={
                        shortfall
                          ? `נדרש ${shortfall.required} טבחים לפי התקן (${g} סועדים), מתוכננים ${shortfall.scheduled}` +
                            (shortfall.available.length ? ` — אפשר לשבץ את ${shortfall.available.join(", ")}` : "")
                          : undefined
                      }
                    >
                      <div className="flex items-center justify-center gap-1 whitespace-nowrap">
                        <span className={shortfall ? "text-red-700" : "text-stone-700"}>{g > 0 ? g : "X"}</span>
                        {shortfall && (
                          <span className="flex items-center gap-0.5 text-red-600 font-bold">
                            <AlertTriangle className="w-2.5 h-2.5 shrink-0" /> טבח נוסף
                          </span>
                        )}
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
          {stations.map((station, si) => {
            const color = getStationColor(station);
            const stationMembers = activeMembers.filter((m) => m.station === station);
            // A heavier top border on every group's first row (skipping the
            // very first group) marks where one station's block ends and
            // the next begins, matching the paper sheet's divider lines.
            const groupBorder = si > 0 ? "border-t-2 border-t-stone-900" : "";
            return stationMembers.map((member, i) => (
              <tr key={member.id}>
                {i === 0 && (
                  <td
                    rowSpan={stationMembers.length}
                    className={`border border-stone-300 px-0.5 text-center text-[12px] leading-none font-bold align-middle bg-white text-stone-800 ${groupBorder}`}
                  >
                    {station}
                  </td>
                )}
                <td className={`border border-stone-300 p-0 ${color} ${i === 0 ? groupBorder : ""}`}>
                  <Select
                    key={`${member.id}-${member.full_name}`}
                    onValueChange={(employeeId) => {
                      const employee = departmentEmployees.find((e) => e.id === employeeId);
                      if (employee) swapMember.mutate({ member, employee });
                    }}
                  >
                    <SelectTrigger
                      title={member.full_name}
                      className="h-[18px] min-h-0 w-full border-0 bg-transparent shadow-none ring-0 focus:ring-0 px-1.5 py-0 leading-none justify-start gap-0.5 text-[14px] font-bold !text-black data-[placeholder]:!text-black truncate [&>svg]:opacity-60 [&>svg]:text-black [&>svg]:w-3 [&>svg]:h-3 [&>svg]:shrink-0"
                    >
                      <SelectValue placeholder={member.full_name} />
                    </SelectTrigger>
                    <SelectContent>
                      {departmentEmployees.length === 0 && (
                        <div className="px-2 py-1.5 text-xs text-stone-400">אין עובדים פעילים במחלקה זו</div>
                      )}
                      {departmentEmployees.map((e) => (
                        <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </td>
                {week.map((d, di) => {
                  if (!d) return <td key={`blank-${di}`} className={`border border-stone-300 bg-stone-100 ${i === 0 ? groupBorder : ""}`} />;
                  const ds = toDateStr(d);
                  const shift = weekShifts.find((s) => s.member_id === member.id && s.shift_date === ds);
                  const defaults = defaultHoursFor(member, d, ds);
                  return (
                    <td key={ds} className={`border border-stone-300 p-0 ${color} ${i === 0 ? groupBorder : ""}`}>
                      <KitchenShiftCell
                        member={member}
                        shift={shift}
                        dateStr={ds}
                        onSave={handleSaveShift}
                        registry={cellRegistry.current}
                        defaultIn={defaults.clockIn}
                        defaultOut={defaults.clockOut}
                      />
                    </td>
                  );
                })}
              </tr>
            ));
          })}
              {stations.length === 0 && (
                <tr>
                  <td colSpan={9} className="text-center text-stone-400 py-6 text-sm">
                    אין אנשי צוות מוגדרים — ניתן להוסיף ב"ספר התקנים" ← "{title}"
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        ))}
      </div>
    </div>
  );
}

function ChangeLog({ month }) {
  const mKey = monthKey(month);
  const { data: logs = [], isLoading } = useQuery({
    queryKey: ["staffingChangeLog", mKey],
    queryFn: () => base44.entities.StaffingChangeLog.filter({ month: mKey }),
  });
  const sorted = [...logs].sort((a, b) => new Date(b.created_date) - new Date(a.created_date));

  return (
    <div className="bg-white border border-stone-300 rounded-lg">
      <div className="px-4 py-3 border-b border-stone-200">
        <h2 className="text-sm font-bold text-stone-800">רשימת שינויי כוח אדם</h2>
      </div>
      <div className="max-h-80 overflow-y-auto divide-y divide-stone-100">
        {isLoading && <div className="p-4 text-sm text-slate-400">טוען…</div>}
        {!isLoading && sorted.length === 0 && <div className="p-4 text-sm text-slate-400">אין שינויים החודש</div>}
        {sorted.map((log) => (
          <div key={log.id} className="px-4 py-2 text-xs flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="text-stone-400 font-mono">
              {log.created_date ? new Date(log.created_date).toLocaleString("he-IL", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : ""}
            </span>
            <span className="font-medium text-stone-800">{log.event_name}</span>
            <span className="text-stone-500">·</span>
            <span className="text-stone-700">{log.role_name}</span>
            {log.agency_name && <span className="text-stone-500">({log.agency_name})</span>}
            <span className="text-stone-500">:</span>
            <span className="text-red-600">{log.from_value || "ריק"}</span>
            <span className="text-stone-400">←</span>
            <span className="text-emerald-700 font-medium">{log.to_value || "ריק"}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// The page shows one table at a time, picked from the header, so each can
// be screenshotted on its own at full width.
const VIEWS = [
  { key: "floor", label: "מפת כוח אדם", Icon: MapIcon },
  { key: "kitchen", label: "טבלת מטבח וניקיון", Icon: UtensilsCrossed },
  { key: "ops", label: "טבלת תפעול", Icon: Wrench },
];
const VIEW_STORAGE_KEY = "staffingMap.view";

export default function StaffingMap() {
  const [view, setView] = useState(() => {
    try {
      const saved = localStorage.getItem(VIEW_STORAGE_KEY);
      return VIEWS.some((v) => v.key === saved) ? saved : "floor";
    } catch {
      return "floor";
    }
  });
  const selectView = (key) => {
    setView(key);
    try { localStorage.setItem(VIEW_STORAGE_KEY, key); } catch { /* storage unavailable */ }
  };
  const [month, setMonth] = useState(() => { const d = new Date(); d.setDate(1); return d; });
  const mKey = monthKey(month);
  const monthStart = `${mKey}-01`;
  const monthEnd = `${mKey}-31`;
  const queryClient = useQueryClient();

  const { data: events = [], isLoading } = useQuery({
    queryKey: ["staffingEvents", mKey],
    queryFn: async () => {
      const all = await base44.entities.Event.list("event_date", 1000);
      return all.filter((e) => e.event_date >= monthStart && e.event_date <= monthEnd && e.status !== "cancelled");
    },
  });
  const { data: rules = [] } = useQuery({ queryKey: ["staffingRules"], queryFn: () => base44.entities.StaffingRule.list("sort_order") });
  const { data: agencies = [] } = useQuery({ queryKey: ["staffingAgencies"], queryFn: () => base44.entities.StaffingAgency.list("sort_order") });
  const { data: rawEmployees = [] } = useQuery({ queryKey: ["taskEmployees"], queryFn: () => base44.entities.TaskEmployee.list() });
  // TaskEmployee has duplicate/blank rows from data entry; drop empty names and
  // collapse repeated names to the first record so the assignment dropdown
  // shows each person once.
  const employees = useMemo(() => {
    const seen = new Set();
    const deduped = [];
    // Active records first, so an inactive duplicate never hides the live one.
    const ordered = [...rawEmployees].sort((a, b) => (b.is_active ? 1 : 0) - (a.is_active ? 1 : 0));
    for (const e of ordered) {
      const name = (e.full_name || "").trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      deduped.push(e);
    }
    return deduped;
  }, [rawEmployees]);
  const { data: allPlans = [] } = useQuery({ queryKey: ["staffingPlans"], queryFn: () => base44.entities.EventStaffingPlan.list("created_date") });
  const { data: allSplits = [] } = useQuery({ queryKey: ["agencySplits"], queryFn: () => base44.entities.EventAgencySplit.list("created_date") });

  // Grouped once per data change instead of each EventTableRow re-filtering
  // the full list on every render — .filter() inline in the map below would
  // also hand every row a brand-new array each render, breaking its memo.
  const plansByEventId = useMemo(() => {
    const map = new Map();
    for (const p of allPlans) {
      if (!map.has(p.event_id)) map.set(p.event_id, []);
      map.get(p.event_id).push(p);
    }
    return map;
  }, [allPlans]);
  const splitsByEventId = useMemo(() => {
    const map = new Map();
    for (const s of allSplits) {
      if (!map.has(s.event_id)) map.set(s.event_id, []);
      map.get(s.event_id).push(s);
    }
    return map;
  }, [allSplits]);

  const roleColumns = useRoleColumns(rules);
  const displayRoleColumns = useMemo(() => orderRoleColumns(roleColumns), [roleColumns]);
  const activeAgencies = useMemo(
    () => agencies.filter((a) => a.is_active).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)),
    [agencies]
  );
  const displayAgencies = useMemo(() => (SHOW_WAITER_COUNTS ? orderAgenciesForDisplay(activeAgencies) : []), [activeAgencies]);

  // Fixed columns eat a known % budget; whatever's left is split evenly
  // across role + agency columns so the table always spans exactly 100% of
  // its container, however many rules or agencies exist — no horizontal
  // scroll on a normal screen.
  const FIXED_PCT_BUDGET = 9 + 3.5 + 3.5 + 3.5 + 3.5 + 3 + 5.5 + (SHOW_WAITER_COUNTS ? 4.5 : 0) + 4; // name,date,day,event-time,brief-time,count,format,waiters,flags
  const dynamicCount = displayRoleColumns.length + displayAgencies.length;
  const dynamicColPct = dynamicCount > 0 ? (100 - FIXED_PCT_BUDGET) / dynamicCount : 0;

  const shift = (dir) => { const d = new Date(month); d.setMonth(d.getMonth() + dir); setMonth(d); };

  const logChange = useMutation({
    mutationFn: ({ event, role_name, from, to, agency_name }) =>
      base44.entities.StaffingChangeLog.create({
        month: mKey,
        event_id: event.id,
        event_name: event.event_name,
        role_name,
        agency_name: agency_name || null,
        from_value: from ? String(from) : null,
        to_value: to !== null && to !== undefined ? String(to) : null,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["staffingChangeLog", mKey] }),
  });

  // Stable reference so it never busts EventTableRow's memo the way a fresh
  // inline closure per row would.
  const handleStaffingChange = useCallback((change) => {
    logChange.mutate(change);
  }, [logChange.mutate]);

  const monthLabel = month.toLocaleDateString("he-IL", { month: "long", year: "numeric" });

  return (
    <div className="p-2 md:p-3 space-y-3" dir="rtl">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-1 bg-white border border-stone-200 rounded-lg p-1">
          {VIEWS.map(({ key, label, Icon }) => (
            <Button
              key={key}
              size="sm"
              variant={view === key ? "default" : "ghost"}
              className={view === key ? "bg-emerald-700 hover:bg-emerald-800 text-white" : "text-stone-700"}
              onClick={() => selectView(key)}
            >
              <Icon className="w-4 h-4 ml-1.5" /> {label}
            </Button>
          ))}
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {view === "floor" && (<>
          <Button variant="outline" size="sm" onClick={() => exportConstraintsPdf({ events, rules, roleColumns: displayRoleColumns, monthLabel, allPlans })}>
            <FileDown className="w-3.5 h-3.5 ml-1.5" /> אילוצים
          </Button>
          <Button variant="outline" size="sm" onClick={() => exportSupplierOrdersPdf({ events, rules, agencies: activeAgencies, monthLabel, allSplits })}>
            <FileDown className="w-3.5 h-3.5 ml-1.5" /> הזמנת רכש
          </Button>
          <Button variant="outline" size="sm" onClick={() => exportFloorReportPdf({ events, rules, roleColumns: displayRoleColumns, monthLabel, allPlans })}>
            <FileDown className="w-3.5 h-3.5 ml-1.5" /> דוח לפרסום פלור
          </Button>
          </>)}
          <div className="flex items-center gap-2 bg-white border border-stone-200 rounded-lg p-1">
            <Button variant="ghost" size="icon" onClick={() => shift(-1)}><ChevronRight className="w-4 h-4" /></Button>
            <span className="font-medium w-32 text-center">{monthLabel}</span>
            <Button variant="ghost" size="icon" onClick={() => shift(1)}><ChevronLeft className="w-4 h-4" /></Button>
          </div>
        </div>
      </div>

      {isLoading && <div className="text-slate-500 py-8 text-center">טוען אירועים…</div>}
      {!isLoading && view === "floor" && events.length === 0 && (
        <div className="text-slate-400 py-12 text-center">אין אירועים בחודש הזה</div>
      )}

      {!isLoading && view === "floor" && events.length > 0 && (
        <>
          <div className="flex items-center gap-4 text-xs text-stone-600">
            <span className="flex items-center gap-1.5">
              <span className="w-3 h-3 rounded-sm bg-gradient-to-br from-orange-200 via-blue-200 to-pink-200 border border-stone-300 inline-block" />
              מאויש (צבע קבוע לכל איש צוות)
            </span>
            <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded-sm bg-red-800 inline-block" /> חסר</span>
            <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded-sm bg-stone-100 border border-stone-300 inline-block" /> לא נדרש</span>
          </div>
          <div className="bg-white border border-stone-300 overflow-x-auto">
            <table className="w-full table-fixed text-sm border-collapse">
              <colgroup>
                <col style={{ width: "24px" }} />
                <col style={{ width: "9%" }} />
                <col style={{ width: "3.5%" }} />
                <col style={{ width: "3.5%" }} />
                <col style={{ width: "3.5%" }} />
                <col style={{ width: "3.5%" }} />
                <col style={{ width: "3%" }} />
                <col style={{ width: "5.5%" }} />
                {displayAgencies.map((agency) => (
                  <col key={agency.id} style={{ width: `${dynamicColPct}%` }} />
                ))}
                {SHOW_WAITER_COUNTS && <col style={{ width: "4.5%" }} />}
                {displayRoleColumns.map((roleName) => (
                  <col key={roleName} style={{ width: `${dynamicColPct}%` }} />
                ))}
                <col style={{ width: "4%" }} />
              </colgroup>
              <thead>
                <tr className="bg-stone-200">
                  <th className="border border-stone-300 px-0.5 py-2" />
                  <th className="border border-stone-300 px-1.5 py-2 text-center font-bold text-stone-800 text-xs">שם האירוע</th>
                  <th className="border border-stone-300 px-1 py-2 text-center font-bold text-stone-800 text-[10px]">תאריך</th>
                  <th className="border border-stone-300 px-1 py-2 text-center font-bold text-stone-800 text-[10px]">יום</th>
                  <th className="border border-stone-300 px-1 py-2 text-center font-bold text-stone-800 text-[10px]">שעת אירוע</th>
                  <th className="border border-stone-300 px-1 py-2 text-center font-bold text-stone-800 text-[10px]">שעת בריף</th>
                  <th className="border border-stone-300 px-1 py-2 text-center font-bold text-stone-800 text-[10px]">כמות</th>
                  <th className="border border-stone-300 px-1 py-2 text-center font-bold text-stone-800 text-[10px]">פורמט</th>
                  {displayAgencies.map((agency) => (
                    <th key={agency.id} className="border border-stone-300 px-0.5 py-2 text-center font-bold text-stone-800 text-[10px] leading-tight break-words">
                      {agency.name}
                    </th>
                  ))}
                  {SHOW_WAITER_COUNTS && <th className="border border-stone-300 px-0.5 py-2 text-center font-bold text-stone-800 text-[10px] leading-tight break-words">מלצרים</th>}
                  {displayRoleColumns.map((roleName) => (
                    <th key={roleName} className="border border-stone-300 px-0.5 py-2 text-center font-bold text-stone-800 text-[10px] leading-tight break-words">
                      {roleName}
                    </th>
                  ))}
                  <th className="border border-stone-300 px-0.5 py-2 text-center font-bold text-stone-800 text-[10px]">פערים</th>
                </tr>
              </thead>
              <tbody>
                {events.map((event) => (
                  <EventTableRow
                    key={event.id}
                    event={event}
                    rules={rules}
                    agencies={activeAgencies}
                    displayAgencies={displayAgencies}
                    displayRoleColumns={displayRoleColumns}
                    allEvents={events}
                    employees={employees}
                    planRows={plansByEventId.get(event.id) || EMPTY_ARRAY}
                    splitRows={splitsByEventId.get(event.id) || EMPTY_ARRAY}
                    onChange={handleStaffingChange}
                  />
                ))}
              </tbody>
            </table>
          </div>

          <ChangeLog month={month} />
        </>
      )}

      {!isLoading && view === "kitchen" && (
        <KitchenScheduleTable month={month} group="kitchen" title="צוות מטבח וניקיון" departmentName="מטבח וניקיון ערב" />
      )}

      {!isLoading && view === "ops" && (
        <KitchenScheduleTable month={month} group="ops" title="תפעול" departmentName="תפעול והקמה" />
      )}
    </div>
  );
}
