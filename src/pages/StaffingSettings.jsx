import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BookOpen, Users, Coins, Plus, Trash2, Check, X, Pencil, UtensilsCrossed, ChevronUp, ChevronDown, CalendarClock } from "lucide-react";
import { toast } from "sonner";
import { FORMAT_LABELS, FORMAT_OPTIONS, isWaiterEmployee } from "@/lib/staffingEngine";
import { Link } from "react-router-dom";
import { createPageUrl } from "@/utils";
import { formatTimeDigits, isPotWashStation, isDishwasherStation } from "@/lib/kitchenSchedule";
import { useTipMinShifts, saveTipMinShifts, TIP_MIN_SHIFTS_QUERY_KEY } from "@/lib/tipSettings";
import { MAX_MIN_SHIFTS } from "@/lib/tipsEngine";

const RULE_TYPE_LABELS = {
  REQUIRED_ROLE: "בעלי תפקידים חובה",
  WAITER_FORMULA: "פלור",
  OPS: "מטבח וניקיון",
  SPECIAL_DAY: "חוקי ימים מיוחדים",
};

const TIP_RULE_TYPE_LABELS = {
  PERCENT: "אחוז מהקופה",
  FIXED: "סכום קבוע",
  PER_RUNNER: "לכל ראנר",
  PER_CLOSING: "לכל סגירה",
};

function useEntityCrud(entityName, queryKey, label) {
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: [queryKey] });
  const update = useMutation({
    mutationFn: ({ id, data }) => base44.entities[entityName].update(id, data),
    onSuccess: () => { invalidate(); toast.success(`${label} עודכן`); },
    onError: (e) => toast.error(e.message),
  });
  const create = useMutation({
    mutationFn: (data) => base44.entities[entityName].create(data),
    onSuccess: () => { invalidate(); toast.success(`${label} נוסף`); },
    onError: (e) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: (id) => base44.entities[entityName].delete(id),
    onSuccess: () => { invalidate(); toast.success(`${label} נמחק`); },
    onError: (e) => toast.error(e.message),
  });
  return { update, create, remove };
}

function NumInput({ value, onChange, className = "w-20", placeholder }) {
  return (
    <Input
      type="number"
      className={`h-8 ${className}`}
      value={value ?? ""}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}
    />
  );
}

// Multi-select of event formats as toggle chips (none selected = all formats).
function FormatChips({ value = [], onChange }) {
  const toggle = (f) => onChange(value.includes(f) ? value.filter((x) => x !== f) : [...value, f]);
  return (
    <div className="flex flex-wrap gap-1">
      {FORMAT_OPTIONS.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => toggle(o.value)}
          className={`px-2 py-0.5 rounded border text-xs ${value.includes(o.value) ? "bg-emerald-600 text-white border-emerald-600" : "bg-white border-slate-300 hover:bg-slate-50"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

// Waiter formula: one waiter per `ratio` guests, plus a fixed addition and up
// to two small-event additions (params.tiers: under N guests → +M).
const EMPTY_TIER = { under: null, add: null };
function waiterEditState(params = {}) {
  const tiers = [...(params.tiers || []), EMPTY_TIER, EMPTY_TIER].slice(0, 2);
  return { ratio: params.ratio ?? null, plus: params.plus ?? null, tiers };
}

function WaiterRatioCell({ params = {} }) {
  if (params.formula === "tables") return <span>לפי שולחנות</span>;
  if (params.formula === "flipped") return <span>{params.ratio ?? 10} פחות מנהלים</span>;
  return <span>{params.ratio ?? 10}</span>;
}

function WaiterTiersCell({ params = {} }) {
  const tiers = (params.tiers || []).filter((t) => t.under != null && t.add != null);
  if (!tiers.length) return <span>—</span>;
  return (
    <div className="space-y-0.5">
      {tiers.map((t, i) => <div key={i}>פחות מ-{t.under}: +{t.add}</div>)}
    </div>
  );
}

// ---------- staffing rules tab ----------
function StaffingRulesTab() {
  const { data: rules = [] } = useQuery({
    queryKey: ["staffingRules"],
    queryFn: () => base44.entities.StaffingRule.list("sort_order"),
  });
  const crud = useEntityCrud("StaffingRule", "staffingRules", "תקן");
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState({});

  const startEdit = (r) => {
    setEditingId(r.id);
    setForm({
      ...r,
      _waiter: waiterEditState(r.params || {}),
      _hours: { start_time: r.params?.start_time || "", end_time: r.params?.end_time || "" },
    });
  };
  const save = () => {
    const { id, created_date, updated_date, _waiter, _hours, ...data } = form;
    if (data.rule_type === "WAITER_FORMULA") {
      if (!(_waiter.ratio > 0)) {
        toast.error("חסר מספר סועדים למלצר");
        return;
      }
      data.params = {
        formula: "ratio_plus",
        ratio: _waiter.ratio,
        plus: _waiter.plus || 0,
        tiers: _waiter.tiers.filter((t) => t.under != null && t.add != null),
      };
    }
    if (data.rule_type === "OPS") {
      const params = { ...(data.params || {}) };
      for (const k of ["start_time", "end_time"]) {
        const v = formatTimeDigits(_hours[k]);
        if (v) params[k] = v; else delete params[k];
      }
      data.params = params;
    }
    crud.update.mutate({ id: editingId, data });
    setEditingId(null);
  };
  const setWaiter = (patch) => setForm({ ...form, _waiter: { ...form._waiter, ...patch } });
  const setTier = (i, patch) =>
    setWaiter({ tiers: form._waiter.tiers.map((t, j) => (j === i ? { ...t, ...patch } : t)) });

  const groups = Object.keys(RULE_TYPE_LABELS).map((type) => ({
    type,
    rules: rules.filter((r) => r.rule_type === type),
  }));

  return (
    <div className="space-y-6">
      {groups.map(({ type, rules: groupRules }) => (
        <Card key={type}>
          <CardHeader className="pb-2">
            <CardTitle className="text-lg flex items-center justify-between">
              {RULE_TYPE_LABELS[type]}
              <Button size="sm" variant="outline" onClick={() =>
                crud.create.mutate({ rule_type: type, role_name: "תפקיד חדש", quantity: 1, explanation: "", sort_order: 99 })
              }>
                <Plus className="w-4 h-4 ml-1" /> הוסף תקן
              </Button>
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-right text-slate-500">
                  <th className="p-2 pr-4">תפקיד</th>
                  {(type === "WAITER_FORMULA" || type === "REQUIRED_ROLE") && <th className="p-2">פורמט</th>}
                  {type !== "WAITER_FORMULA" && <th className="p-2">מסועדים</th>}
                  {type !== "WAITER_FORMULA" && <th className="p-2">עד</th>}
                  {type === "WAITER_FORMULA" ? (
                    <>
                      <th className="p-2">סועדים למלצר</th>
                      <th className="p-2">תוספת קבועה</th>
                      <th className="p-2">תוספת לאירוע קטן</th>
                    </>
                  ) : (
                    <th className="p-2">כמות</th>
                  )}
                  {type === "OPS" && <th className="p-2">שעות</th>}
                  <th className="p-2">הגעה (דק' לפני)</th>
                  <th className="p-2">הסבר</th>
                  <th className="p-2">פעיל</th>
                  <th className="p-2 w-24"></th>
                </tr>
              </thead>
              <tbody>
                {groupRules.map((r) => {
                  const editing = editingId === r.id;
                  return (
                    <tr key={r.id} className={`border-b last:border-0 ${!r.is_active ? "opacity-50" : ""}`}>
                      <td className="p-2 pr-4 font-medium">
                        {editing ? <Input className="h-8 w-32" value={form.role_name || ""} onChange={(e) => setForm({ ...form, role_name: e.target.value })} /> : r.role_name}
                      </td>
                      {type === "WAITER_FORMULA" && (
                        <td className="p-2">
                          {editing ? (
                            <Select value={form.event_format || ""} onValueChange={(v) => setForm({ ...form, event_format: v })}>
                              <SelectTrigger className="h-8 w-28"><SelectValue placeholder="בחר פורמט" /></SelectTrigger>
                              <SelectContent>
                                {FORMAT_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                              </SelectContent>
                            </Select>
                          ) : r.event_format ? (
                            <Badge variant="outline">{FORMAT_LABELS[r.event_format] || r.event_format}</Badge>
                          ) : "—"}
                        </td>
                      )}
                      {type === "REQUIRED_ROLE" && (
                        <td className="p-2">
                          {editing ? (
                            <FormatChips value={form.event_formats || []} onChange={(v) => setForm({ ...form, event_formats: v })} />
                          ) : r.event_formats?.length ? (
                            <div className="flex flex-wrap gap-1">
                              {r.event_formats.map((f) => <Badge key={f} variant="outline">{FORMAT_LABELS[f] || f}</Badge>)}
                            </div>
                          ) : <span className="text-slate-400">כל הפורמטים</span>}
                        </td>
                      )}
                      {type !== "WAITER_FORMULA" && (
                        <td className="p-2">
                          {editing ? <NumInput value={form.min_guests} onChange={(v) => setForm({ ...form, min_guests: v })} /> : (r.min_guests ?? "—")}
                        </td>
                      )}
                      {type !== "WAITER_FORMULA" && (
                        <td className="p-2">
                          {editing ? <NumInput value={form.max_guests} onChange={(v) => setForm({ ...form, max_guests: v })} /> : (r.max_guests ?? "—")}
                        </td>
                      )}
                      {type === "WAITER_FORMULA" ? (
                        <>
                          <td className="p-2">
                            {editing ? <NumInput className="w-16" value={form._waiter.ratio} onChange={(v) => setWaiter({ ratio: v })} /> : <WaiterRatioCell params={r.params} />}
                          </td>
                          <td className="p-2">
                            {editing ? <NumInput className="w-16" value={form._waiter.plus} onChange={(v) => setWaiter({ plus: v })} /> : (r.params?.plus ? `+${r.params.plus}` : "—")}
                          </td>
                          <td className="p-2 whitespace-nowrap">
                            {editing ? (
                              <div className="space-y-1">
                                {form._waiter.tiers.map((t, i) => (
                                  <div key={i} className="flex items-center gap-1 text-xs">
                                    פחות מ-
                                    <NumInput className="w-16" value={t.under} onChange={(v) => setTier(i, { under: v })} />
                                    סועדים: +
                                    <NumInput className="w-14" value={t.add} onChange={(v) => setTier(i, { add: v })} />
                                  </div>
                                ))}
                              </div>
                            ) : <WaiterTiersCell params={r.params} />}
                          </td>
                        </>
                      ) : (
                        <td className="p-2">
                          {editing ? <NumInput value={form.quantity} onChange={(v) => setForm({ ...form, quantity: v })} /> : (r.quantity ?? "—")}
                        </td>
                      )}
                      {type === "OPS" && (
                        <td className="p-2 whitespace-nowrap">
                          {editing ? (
                            <div className="flex items-center gap-1">
                              <Input className="h-8 w-16" placeholder="19:00" value={form._hours.start_time} onChange={(e) => setForm({ ...form, _hours: { ...form._hours, start_time: e.target.value } })} />
                              –
                              <Input className="h-8 w-16" placeholder="24:00" value={form._hours.end_time} onChange={(e) => setForm({ ...form, _hours: { ...form._hours, end_time: e.target.value } })} />
                            </div>
                          ) : (r.params?.start_time || r.params?.end_time)
                            ? <span className="font-mono">{r.params.start_time || "?"}–{r.params.end_time || "?"}</span>
                            : "—"}
                        </td>
                      )}
                      <td className="p-2">
                        {editing
                          ? <NumInput value={form.arrival_offset_minutes == null ? null : -form.arrival_offset_minutes} onChange={(v) => setForm({ ...form, arrival_offset_minutes: v == null ? null : -Math.abs(v) })} />
                          : (r.arrival_offset_minutes != null ? -r.arrival_offset_minutes : "—")}
                      </td>
                      <td className="p-2 text-slate-600 max-w-md">
                        {editing ? <Input className="h-8" value={form.explanation || ""} onChange={(e) => setForm({ ...form, explanation: e.target.value })} /> : r.explanation}
                      </td>
                      <td className="p-2">
                        <Switch checked={r.is_active} onCheckedChange={(v) => crud.update.mutate({ id: r.id, data: { is_active: v } })} />
                      </td>
                      <td className="p-2">
                        <div className="flex gap-1 justify-end">
                          {editing ? (
                            <>
                              <Button size="icon" variant="ghost" className="h-7 w-7 text-green-600" onClick={save}><Check className="w-4 h-4" /></Button>
                              <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => setEditingId(null)}><X className="w-4 h-4" /></Button>
                            </>
                          ) : (
                            <>
                              <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => startEdit(r)}><Pencil className="w-4 h-4" /></Button>
                              <Button size="icon" variant="ghost" className="h-7 w-7 text-red-500" onClick={() => { if (confirm(`למחוק את התקן "${r.role_name}"?`)) crud.remove.mutate(r.id); }}><Trash2 className="w-4 h-4" /></Button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

// ---------- agencies tab ----------
function AgenciesTab() {
  const { data: agencies = [] } = useQuery({
    queryKey: ["staffingAgencies"],
    queryFn: () => base44.entities.StaffingAgency.list("sort_order"),
  });
  const { data: employees = [] } = useQuery({
    queryKey: ["taskEmployees"],
    queryFn: () => base44.entities.TaskEmployee.list(),
  });
  const agencyCrud = useEntityCrud("StaffingAgency", "staffingAgencies", "חברה");

  return (
    <div className="grid md:grid-cols-2 gap-4 items-start">
      {agencies.map((a) => {
        const agencyWaiters = employees.filter((e) => e.agency_id === a.id && isWaiterEmployee(e));
        return (
          <Card key={a.id}>
            <CardHeader className="pb-2">
              <CardTitle className="text-lg flex items-center justify-between">
                <span className="flex items-center gap-2"><Users className="w-5 h-5 text-emerald-700" />{a.name}</span>
                <span className="flex items-center gap-2 text-sm font-normal">
                  מקס' מלצרים:
                  <NumInput className="w-16" value={a.max_waiters_per_event} onChange={(v) => agencyCrud.update.mutate({ id: a.id, data: { max_waiters_per_event: v } })} />
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent>
              {/* Waiters are managed as employees (category מלצרים) on עמוד עובדים. */}
              <div className="flex flex-wrap gap-1.5 max-h-72 overflow-y-auto">
                {agencyWaiters.map((e) => (
                  <span key={e.id} className={`rounded-full border px-2.5 py-1 text-sm bg-slate-50 ${!e.is_active ? "opacity-50" : ""}`}>{e.full_name}</span>
                ))}
                {agencyWaiters.length === 0 && <div className="text-sm text-slate-400 py-2">אין מלצרים משויכים</div>}
              </div>
              <Link to={createPageUrl("TaskEmployees")} className="inline-block mt-3 text-sm text-emerald-700 underline">
                ניהול מלצרים בעמוד עובדים
              </Link>
            </CardContent>
          </Card>
        );
      })}
      <Card className="border-dashed">
        <CardContent className="p-4">
          <Button variant="outline" className="w-full" onClick={() => {
            const name = prompt("שם חברת כוח האדם החדשה:");
            if (name) agencyCrud.create.mutate({ name, max_waiters_per_event: 10, sort_order: agencies.length + 1 });
          }}>
            <Plus className="w-4 h-4 ml-1" /> הוסף חברת כוח אדם
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

// ---------- tip rules tab ----------
// Minimum shifts in the month for a waiter to get tips (0 = no minimum).
function TipMinShiftsSetting() {
  const queryClient = useQueryClient();
  const { minShifts, isLoading } = useTipMinShifts();
  const [draft, setDraft] = useState(null);
  const value = draft ?? minShifts;
  const valid = Number.isInteger(value) && value >= 0 && value <= MAX_MIN_SHIFTS;
  const save = useMutation({
    mutationFn: () => saveTipMinShifts(value),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: TIP_MIN_SHIFTS_QUERY_KEY });
      setDraft(null);
      toast.success("מינימום המשמרות נשמר");
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <div className="flex items-center gap-2 flex-wrap px-4 py-3 border-b bg-slate-50 text-sm">
      <span>מלצר מקבל תוספות ראנר וסגירה רק אם עבד לפחות</span>
      <NumInput className="w-16" value={isLoading ? null : value} onChange={setDraft} />
      <span>משמרות בחודש.</span>
      <span className="text-xs text-slate-400">0 מבטל את הכלל.</span>
      {draft !== null && draft !== minShifts && (
        <Button size="sm" variant="outline" className="h-8" disabled={!valid || save.isPending} onClick={() => save.mutate()}>
          <Check className="w-4 h-4 ml-1" /> שמור
        </Button>
      )}
    </div>
  );
}

function TipRulesTab() {
  const { data: tipRules = [] } = useQuery({
    queryKey: ["tipRules"],
    queryFn: () => base44.entities.TipRule.list("sort_order"),
  });
  const crud = useEntityCrud("TipRule", "tipRules", "חוק חלוקה");
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState({});

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-lg flex items-center justify-between">
          חוקי חלוקת הטיפים
          <Button size="sm" variant="outline" onClick={() => crud.create.mutate({ role_name: "תפקיד חדש", rule_type: "FIXED", value: 0, quantity: 1, sort_order: 99 })}>
            <Plus className="w-4 h-4 ml-1" /> הוסף חוק
          </Button>
        </CardTitle>
        <p className="text-sm text-slate-500">החלק של כל תפקיד מתחלק בין מי שעבד בו, לפי מספר האירועים. היתרה אחרי כל החוקים מתחלקת בין כל המלצרים לפי שעות עבודה.</p>
      </CardHeader>
      <CardContent className="p-0">
        <TipMinShiftsSetting />
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-right text-slate-500">
              <th className="p-2 pr-4">תפקיד</th>
              <th className="p-2">סוג</th>
              <th className="p-2">כמות</th>
              <th className="p-2">ערך</th>
              <th className="p-2">הסבר</th>
              <th className="p-2">פעיל</th>
              <th className="p-2 w-24"></th>
            </tr>
          </thead>
          <tbody>
            {tipRules.map((r) => {
              const editing = editingId === r.id;
              return (
                <tr key={r.id} className={`border-b last:border-0 ${!r.is_active ? "opacity-50" : ""}`}>
                  <td className="p-2 pr-4 font-medium">
                    {editing ? <Input className="h-8 w-32" value={form.role_name || ""} onChange={(e) => setForm({ ...form, role_name: e.target.value })} /> : r.role_name}
                  </td>
                  <td className="p-2">
                    {editing ? (
                      <Select value={form.rule_type} onValueChange={(v) => setForm({ ...form, rule_type: v })}>
                        <SelectTrigger className="h-8 w-36"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {Object.entries(TIP_RULE_TYPE_LABELS).map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    ) : <Badge variant="outline">{TIP_RULE_TYPE_LABELS[r.rule_type]}</Badge>}
                  </td>
                  <td className="p-2">
                    {(editing ? form.rule_type : r.rule_type) !== "FIXED"
                      ? <span className="text-slate-300">—</span>
                      : editing
                      ? <NumInput className="w-16" value={form.quantity ?? 1} onChange={(v) => setForm({ ...form, quantity: v })} />
                      : (Number(r.quantity) > 0 ? Number(r.quantity) : 1)}
                  </td>
                  <td className="p-2 whitespace-nowrap">
                    {editing
                      ? <NumInput value={form.value} onChange={(v) => setForm({ ...form, value: v })} />
                      : r.rule_type === "PERCENT"
                      ? `${r.value}%`
                      : r.rule_type === "FIXED" && Number(r.quantity) > 1
                      ? `${Number(r.value).toLocaleString()} ₪ × ${Number(r.quantity)} = ${(Number(r.value) * Number(r.quantity)).toLocaleString()} ₪`
                      : `${Number(r.value).toLocaleString()} ₪`}
                  </td>
                  <td className="p-2 text-slate-600 max-w-md">
                    {editing ? <Input className="h-8" value={form.explanation || ""} onChange={(e) => setForm({ ...form, explanation: e.target.value })} /> : r.explanation}
                  </td>
                  <td className="p-2">
                    <Switch checked={r.is_active} onCheckedChange={(v) => crud.update.mutate({ id: r.id, data: { is_active: v } })} />
                  </td>
                  <td className="p-2">
                    <div className="flex gap-1 justify-end">
                      {editing ? (
                        <>
                          <Button size="icon" variant="ghost" className="h-7 w-7 text-green-600" onClick={() => {
                            const { id, created_date, updated_date, ...data } = form;
                            if ("quantity" in data && !(Number(data.quantity) > 0)) data.quantity = 1;
                            crud.update.mutate({ id: r.id, data });
                            setEditingId(null);
                          }}><Check className="w-4 h-4" /></Button>
                          <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => setEditingId(null)}><X className="w-4 h-4" /></Button>
                        </>
                      ) : (
                        <>
                          <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => { setEditingId(r.id); setForm({ ...r }); }}><Pencil className="w-4 h-4" /></Button>
                          <Button size="icon" variant="ghost" className="h-7 w-7 text-red-500" onClick={() => { if (confirm(`למחוק את החוק של "${r.role_name}"?`)) crud.remove.mutate(r.id); }}><Trash2 className="w-4 h-4" /></Button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

const WEEKDAY_LABELS = ["א׳", "ב׳", "ג׳", "ד׳", "ה׳", "ו׳", "ש׳"];

// Fixed weekly hours of a roster member (e.g. every Friday 07:00–11:00),
// which the weekly table shows whether or not that day has an event.
function WeeklyHoursEditor({ member, editing, onChange }) {
  const weekly = member.weekly_hours || {};
  const [day, setDay] = useState("5");
  const [clockIn, setClockIn] = useState("");
  const [clockOut, setClockOut] = useState("");
  const days = Object.keys(weekly).sort();

  const remove = (d) => {
    const next = { ...weekly };
    delete next[d];
    onChange(Object.keys(next).length ? next : null);
  };
  const add = () => {
    const inF = formatTimeDigits(clockIn);
    const outF = formatTimeDigits(clockOut);
    if (!inF && !outF) return;
    onChange({ ...weekly, [day]: { in: inF, out: outF } });
    setClockIn("");
    setClockOut("");
  };

  return (
    <div className="flex items-center gap-1.5 flex-wrap pr-7 pb-1 text-xs text-slate-600">
      <span>קבוע:</span>
      {days.map((d) => (
        <Badge key={d} variant="outline" className="gap-1 font-normal">
          יום {WEEKDAY_LABELS[d]} {weekly[d].in || weekly[d].out ? `${weekly[d].in}–${weekly[d].out}` : "לא עובד"}
          {editing && (
            <button type="button" className="text-red-500" onClick={() => remove(d)}><X className="w-3 h-3" /></button>
          )}
        </Badge>
      ))}
      {editing && (
        <>
          <Select value={day} onValueChange={setDay}>
            <SelectTrigger className="h-7 w-16"><SelectValue /></SelectTrigger>
            <SelectContent>
              {WEEKDAY_LABELS.map((label, d) => (
                <SelectItem key={d} value={String(d)}>{label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input className="h-7 w-16" placeholder="כניסה" value={clockIn} onChange={(e) => setClockIn(e.target.value)} />
          <Input className="h-7 w-16" placeholder="יציאה" value={clockOut} onChange={(e) => setClockOut(e.target.value)} />
          <Button size="sm" variant="outline" className="h-7" onClick={add}><Plus className="w-3 h-3" /></Button>
        </>
      )}
    </div>
  );
}

// Hours that replace the member's usual hours on days with at least
// min_guests guests (e.g. IAN on cleaning, 18:00–00:01 from 201 guests).
function LargeEventHoursEditor({ member, editing, onChange }) {
  const big = member.large_event_hours;
  const [guests, setGuests] = useState(big?.min_guests ?? "");
  const [clockIn, setClockIn] = useState(big?.in ?? "");
  const [clockOut, setClockOut] = useState(big?.out ?? "");

  const save = () => {
    const min_guests = parseInt(guests, 10);
    const inF = formatTimeDigits(clockIn);
    const outF = formatTimeDigits(clockOut);
    if (!(min_guests > 0) || (!inF && !outF)) {
      toast.error("יש למלא מספר סועדים ושעות");
      return;
    }
    onChange({ min_guests, in: inF, out: outF });
  };

  return (
    <div className="flex items-center gap-1.5 flex-wrap pr-7 pb-1 text-xs text-slate-600">
      <span>אירוע גדול:</span>
      {big && (
        <Badge variant="outline" className="gap-1 font-normal">
          מ-{big.min_guests} סועדים {big.in}–{big.out}
          {editing && (
            <button type="button" className="text-red-500" onClick={() => onChange(null)}><X className="w-3 h-3" /></button>
          )}
        </Badge>
      )}
      {editing && (
        <>
          <Input type="number" min="1" className="h-7 w-20" placeholder="מ-סועדים" value={guests} onChange={(e) => setGuests(e.target.value)} />
          <Input className="h-7 w-16" placeholder="כניסה" value={clockIn} onChange={(e) => setClockIn(e.target.value)} />
          <Input className="h-7 w-16" placeholder="יציאה" value={clockOut} onChange={(e) => setClockOut(e.target.value)} />
          <Button size="sm" variant="outline" className="h-7" onClick={save}><Check className="w-3 h-3" /></Button>
        </>
      )}
    </div>
  );
}

// ---------- kitchen roster tab ----------
// group distinguishes two independent weekly tables on מפת כוח אדם: the
// original "kitchen" roster (cooking/prep/pot-washing) and the newer "ops"
// roster (בר / ניקיון כללי / מדיח) — same UI, same underlying entity, just
// filtered by roster_group so the two never mix.
function KitchenRosterTab({ group = "kitchen", title = "צוות מטבח", description }) {
  const { data: allMembers = [] } = useQuery({
    queryKey: ["kitchenRoster"],
    queryFn: () => base44.entities.KitchenRosterMember.list("sort_order"),
  });
  const members = useMemo(
    () => allMembers.filter((m) => (m.roster_group || "kitchen") === group),
    [allMembers, group]
  );
  const { data: allEmployees = [] } = useQuery({
    queryKey: ["taskEmployees"],
    queryFn: () => base44.entities.TaskEmployee.list(),
  });
  const activeEmployees = useMemo(
    () => allEmployees.filter((e) => e.is_active && e.full_name?.trim())
      .sort((a, b) => (a.full_name || "").localeCompare(b.full_name || "", "he")),
    [allEmployees]
  );
  const crud = useEntityCrud("KitchenRosterMember", "kitchenRoster", "איש צוות");
  const queryClient = useQueryClient();
  const [newSelection, setNewSelection] = useState({});
  const [newName, setNewName] = useState({});
  const [newStationName, setNewStationName] = useState("");
  const [weeklyOpenId, setWeeklyOpenId] = useState(null);

  // A roster member also needs a real TaskEmployee record (so they show up
  // under "עובדים" and can be referenced consistently elsewhere) — create
  // both together and link them, instead of just the roster row.
  const addMember = useMutation({
    mutationFn: async ({ full_name, station, sort_order }) => {
      const employee = await base44.entities.TaskEmployee.create({ full_name, is_active: true });
      return base44.entities.KitchenRosterMember.create({ full_name, station, sort_order, employee_id: employee.id, roster_group: group });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["kitchenRoster"] });
      queryClient.invalidateQueries({ queryKey: ["taskEmployees"] });
      toast.success("איש צוות נוסף");
    },
    onError: (e) => toast.error(e.message),
  });

  // Picking an existing employee from the dropdown reuses their record —
  // no duplicate TaskEmployee, just a new roster row pointing at them (the
  // same person can appear in more than one station/table).
  const addExistingMember = useMutation({
    mutationFn: async ({ employee, station, sort_order }) =>
      base44.entities.KitchenRosterMember.create({ full_name: employee.full_name, station, sort_order, employee_id: employee.id, roster_group: group }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["kitchenRoster"] });
      toast.success("איש צוות נוסף");
    },
    onError: (e) => toast.error(e.message),
  });

  const stations = useMemo(() => {
    const seen = [];
    for (const m of members) if (!seen.includes(m.station)) seen.push(m.station);
    return seen;
  }, [members]);

  const move = (member, dir) => {
    const stationMembers = members.filter((m) => m.station === member.station).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
    const idx = stationMembers.findIndex((m) => m.id === member.id);
    const other = stationMembers[idx + dir];
    if (!other) return;
    crud.update.mutate({ id: member.id, data: { sort_order: other.sort_order } });
    crud.update.mutate({ id: other.id, data: { sort_order: member.sort_order } });
  };

  return (
    <div className="space-y-4">
      <h3 className="text-lg font-bold text-stone-900">{title}</h3>
      <p className="text-sm text-slate-500">
        {description || "לוח המשמרות השבועי (במפת כוח אדם) לא מחושב מהתקנים — כל אדם שומר בערך על אותן שעות כל שבוע, וכאן קובעים מי קיים, לאיזו עמדה הוא שייך ומה השעות הרגילות שלו (ניתן לשנות שעות לכל יום בנפרד ישירות בלוח)."}
      </p>
      <div className="grid md:grid-cols-2 gap-4 items-start">
        {stations.map((station) => {
          const stationMembers = members.filter((m) => m.station === station).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
          return (
            <Card key={station}>
              <CardHeader className="pb-2">
                <CardTitle className="text-lg">{station}</CardTitle>
              </CardHeader>
              <CardContent>
                {isPotWashStation(station) && (
                  <p className="text-xs text-slate-600 mb-2">
                    השעות בלוח נקבעות לפי כמות הסועדים, לא לפי השעות שכאן: עד 100 כניסה ב-14:00, עד 200 ב-13:00, מעל 200 ב-12:00. סיום 02:00, בחמישי 03:00. ראשון אחרי אירוע בשישי 11:00, יום הכנות 10:00.
                  </p>
                )}
                {isDishwasherStation(station) && (
                  <p className="text-xs text-slate-600 mb-2">
                    שעת הכניסה בלוח נקבעת לפי כמות הסועדים, לא לפי השעה שכאן: עד 100 ב-14:00, עד 200 ב-13:00, מעל 200 ב-12:00. שעת היציאה לפי מה שרשום כאן. מי שמוגדרות לו שעות לאירוע גדול בלבד עובד לפיהן.
                  </p>
                )}
                <div className="space-y-1">
                  {stationMembers.map((m, i) => (
                    <div key={m.id}>
                    <div className={`flex items-center gap-1.5 rounded px-1 py-1 hover:bg-slate-50 ${!m.is_active ? "opacity-50" : ""}`}>
                      <div className="flex flex-col shrink-0">
                        <Button size="icon" variant="ghost" className="h-4 w-5" disabled={i === 0} onClick={() => move(m, -1)}><ChevronUp className="w-3 h-3" /></Button>
                        <Button size="icon" variant="ghost" className="h-4 w-5" disabled={i === stationMembers.length - 1} onClick={() => move(m, 1)}><ChevronDown className="w-3 h-3" /></Button>
                      </div>
                      <Input className="h-8 flex-1 min-w-0" value={m.full_name} onChange={(e) => crud.update.mutate({ id: m.id, data: { full_name: e.target.value } })} />
                      <Input className="h-8 w-20 shrink-0" value={m.station} onChange={(e) => crud.update.mutate({ id: m.id, data: { station: e.target.value } })} />
                      <Input
                        className="h-8 w-16 shrink-0"
                        placeholder="כניסה"
                        defaultValue={m.default_clock_in || ""}
                        onBlur={(e) => {
                          const formatted = formatTimeDigits(e.target.value);
                          if (formatted !== (m.default_clock_in || "")) crud.update.mutate({ id: m.id, data: { default_clock_in: formatted || null } });
                        }}
                      />
                      <Input
                        className="h-8 w-16 shrink-0"
                        placeholder="יציאה"
                        defaultValue={m.default_clock_out || ""}
                        onBlur={(e) => {
                          const formatted = formatTimeDigits(e.target.value);
                          if (formatted !== (m.default_clock_out || "")) crud.update.mutate({ id: m.id, data: { default_clock_out: formatted || null } });
                        }}
                      />
                      <Button
                        size="icon"
                        variant="ghost"
                        className={`h-6 w-6 shrink-0 ${Object.keys(m.weekly_hours || {}).length || m.large_event_hours ? "text-emerald-600" : "text-slate-400"}`}
                        title="שעות קבועות ושעות לאירוע גדול"
                        onClick={() => setWeeklyOpenId(weeklyOpenId === m.id ? null : m.id)}
                      >
                        <CalendarClock className="w-3.5 h-3.5" />
                      </Button>
                      <Switch checked={m.is_active} onCheckedChange={(v) => crud.update.mutate({ id: m.id, data: { is_active: v } })} />
                      <Button size="icon" variant="ghost" className="h-6 w-6 text-red-500 shrink-0" onClick={() => { if (confirm(`למחוק את ${m.full_name}?`)) crud.remove.mutate(m.id); }}><Trash2 className="w-3 h-3" /></Button>
                    </div>
                    {(weeklyOpenId === m.id || Object.keys(m.weekly_hours || {}).length > 0) && (
                      <WeeklyHoursEditor
                        member={m}
                        editing={weeklyOpenId === m.id}
                        onChange={(weekly_hours) => crud.update.mutate({ id: m.id, data: { weekly_hours } })}
                      />
                    )}
                    {(weeklyOpenId === m.id || m.large_event_hours) && (
                      <LargeEventHoursEditor
                        member={m}
                        editing={weeklyOpenId === m.id}
                        onChange={(large_event_hours) => crud.update.mutate({ id: m.id, data: { large_event_hours } })}
                      />
                    )}
                    </div>
                  ))}
                </div>
                <div className="flex gap-2 mt-3 flex-wrap items-center">
                  <Select
                    value={newSelection[station] || ""}
                    onValueChange={(v) => setNewSelection({ ...newSelection, [station]: v })}
                  >
                    <SelectTrigger className="h-8 flex-1 min-w-[140px]">
                      <SelectValue placeholder="בחר עובד..." />
                    </SelectTrigger>
                    <SelectContent>
                      {activeEmployees.map((e) => (
                        <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>
                      ))}
                      <SelectItem value="__new__">+ עובד חדש...</SelectItem>
                    </SelectContent>
                  </Select>
                  {newSelection[station] === "__new__" && (
                    <Input
                      placeholder="שם העובד החדש"
                      className="h-8 w-32"
                      value={newName[station] || ""}
                      onChange={(e) => setNewName({ ...newName, [station]: e.target.value })}
                    />
                  )}
                  <Button size="sm" onClick={() => {
                    const sel = newSelection[station];
                    if (!sel) return;
                    const maxOrder = Math.max(0, ...stationMembers.map((m) => m.sort_order || 0));
                    if (sel === "__new__") {
                      const name = (newName[station] || "").trim();
                      if (!name) return;
                      addMember.mutate({ full_name: name, station, sort_order: maxOrder + 1 });
                      setNewName({ ...newName, [station]: "" });
                    } else {
                      const employee = activeEmployees.find((e) => e.id === sel);
                      if (!employee) return;
                      addExistingMember.mutate({ employee, station, sort_order: maxOrder + 1 });
                    }
                    setNewSelection({ ...newSelection, [station]: "" });
                  }}><Plus className="w-4 h-4" /></Button>
                </div>
              </CardContent>
            </Card>
          );
        })}
        <Card className="border-dashed">
          <CardContent className="p-4 space-y-2">
            <p className="text-sm font-medium text-stone-700">הוספת עמדה חדשה</p>
            <div className="flex gap-2">
              <Input placeholder="שם העמדה (למשל בר)" className="h-8" value={newStationName} onChange={(e) => setNewStationName(e.target.value)} />
              <Button variant="outline" size="sm" onClick={() => {
                const station = newStationName.trim();
                if (!station) return;
                const name = prompt("שם העובד הראשון בעמדה:");
                if (!name) return;
                addMember.mutate({ full_name: name.trim(), station, sort_order: members.length + 1 });
                setNewStationName("");
              }}><Plus className="w-4 h-4" /></Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

export default function StaffingSettings() {
  return (
    <div className="p-4 md:p-6 space-y-4" dir="rtl">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
          <BookOpen className="w-6 h-6 text-emerald-700" /> ספר התקנים והגדרות כוח אדם
        </h1>
        <p className="text-slate-500 text-sm mt-1">כל תקן, תקרה, אחוז וסכום — ניתנים לעריכה כאן. שינוי משפיע מיידית על כל החישובים.</p>
      </div>
      <Tabs defaultValue="rules" dir="rtl">
        <TabsList>
          <TabsTrigger value="rules"><BookOpen className="w-4 h-4 ml-1" /> תקנים</TabsTrigger>
          <TabsTrigger value="agencies"><Users className="w-4 h-4 ml-1" /> חברות כוח אדם</TabsTrigger>
          <TabsTrigger value="kitchen"><UtensilsCrossed className="w-4 h-4 ml-1" /> צוות מטבח</TabsTrigger>
          <TabsTrigger value="tips"><Coins className="w-4 h-4 ml-1" /> חוקי טיפים</TabsTrigger>
        </TabsList>
        <TabsContent value="rules"><StaffingRulesTab /></TabsContent>
        <TabsContent value="agencies"><AgenciesTab /></TabsContent>
        <TabsContent value="kitchen" className="space-y-8">
          <KitchenRosterTab group="kitchen" title="צוות מטבח" />
          <div className="border-t border-stone-200 pt-6">
            <KitchenRosterTab
              group="ops"
              title="תפעול"
              description="לוח המשמרות השבועי של צוות התפעול (בר, ניקיון כללי, מדיח) במפת כוח אדם — טבלה נפרדת מצוות המטבח, מוצגת מתחתיה."
            />
          </div>
        </TabsContent>
        <TabsContent value="tips"><TipRulesTab /></TabsContent>
      </Tabs>
    </div>
  );
}
