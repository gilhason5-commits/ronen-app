import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Coins, Lock, Unlock, History, Loader2, Trash2, Printer, ChevronRight, ChevronLeft } from "lucide-react";
import { toast } from "sonner";
import { computeTipAllocation, summarizeRoleHolders, formatShekel, byTotalDesc } from "@/lib/tipsEngine";
import { fetchStaffingPlanForEvents } from "@/lib/laborCost";
import { useTipMinShifts } from "@/lib/tipSettings";
import LoadingState from "@/components/utils/LoadingState";

const currentMonth = () => new Date().toLocaleDateString("sv-SE").slice(0, 7);

/** 'YYYY-MM' moved by `delta` months. */
const shiftMonth = (month, delta) => {
  const [y, m] = month.split("-").map(Number);
  const i = y * 12 + (m - 1) + delta;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
};

const formatHours = (h) => (Number(h) || 0).toLocaleString("he-IL", { maximumFractionDigits: 1 });

const escapeHtml = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[c]));

export default function TipsDistribution() {
  const [month, setMonth] = useState(currentMonth());
  const [amountInput, setAmountInput] = useState("");
  const queryClient = useQueryClient();

  const { data: pools = [] } = useQuery({
    queryKey: ["tipPools"],
    queryFn: () => base44.entities.TipPool.list("-month"),
  });
  const pool = pools.find((p) => p.month === month);

  const { data: tipRules = [] } = useQuery({
    queryKey: ["tipRules"],
    queryFn: () => base44.entities.TipRule.list("sort_order"),
  });
  const { data: shifts = [], isLoading: shiftsLoading } = useQuery({
    queryKey: ["monthShifts", month],
    queryFn: async () => {
      const all = await base44.entities.EventShift.list("event_date");
      return all.filter((s) => (s.event_date || "").startsWith(month));
    },
  });
  const { data: allocations = [] } = useQuery({
    queryKey: ["tipAllocations", pool?.id],
    queryFn: () => base44.entities.TipAllocation.filter({ pool_id: pool.id }),
    enabled: !!pool && pool.status === "locked",
  });

  // Who held each hall role, from the staffing map of the month's events
  const { data: staffing, isLoading: staffingLoading, isError: staffingError } = useQuery({
    queryKey: ["tipRoleHolders", month],
    queryFn: async () => {
      const [y, m] = month.split("-").map(Number);
      const nextMonth = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
      const events = await base44.entities.Event.listWhere(
        (q) => q.gte("event_date", `${month}-01`).lt("event_date", nextMonth), "event_date", "id,event_date");
      return { events, plans: await fetchStaffingPlanForEvents(events.map((e) => e.id)) };
    },
    enabled: !!month,
  });

  const { minShifts, isLoading: minShiftsLoading } = useTipMinShifts();

  const amount = pool ? Number(pool.amount) : Number(amountInput) || 0;
  const isLocked = pool?.status === "locked";

  const result = useMemo(() => {
    const today = new Date().toLocaleDateString("sv-SE");
    const roleHolders = summarizeRoleHolders(staffing?.plans || [], staffing?.events || [], today);
    return computeTipAllocation(amount, tipRules, shifts, { minShifts, roleHolders });
  }, [amount, tipRules, shifts, minShifts, staffing]);

  const savePool = useMutation({
    mutationFn: async (value) => {
      if (pool) return base44.entities.TipPool.update(pool.id, { amount: value });
      return base44.entities.TipPool.create({ month, amount: value });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["tipPools"] }); toast.success("סכום הקופה נשמר"); },
    onError: (e) => toast.error(e.message),
  });

  const lockPool = useMutation({
    mutationFn: async () => {
      let p = pool;
      if (!p) p = await base44.entities.TipPool.create({ month, amount });
      // snapshot allocations
      const old = await base44.entities.TipAllocation.filter({ pool_id: p.id });
      await Promise.all(old.map((a) => base44.entities.TipAllocation.delete(a.id)));
      // Every row carries the month's summary, so a locked month keeps
      // showing what was locked even after the rules change.
      const summary = {
        deductions: result.deductions, deducted: result.deducted,
        perOccurrenceTotal: result.perOccurrenceTotal, balance: result.balance,
        remainder: result.remainder, totalHours: result.totalHours, perHour: result.perHour,
        roleSplits: result.roleSplits,
      };
      await base44.entities.TipAllocation.bulkCreate(
        result.workers.map((w) => ({
          pool_id: p.id,
          month,
          worker_name: w.worker_name,
          agency_name: w.agency_name,
          shifts: w.shifts,
          runners: w.runners,
          closings: w.closings,
          breakdown: { ...w.breakdown, summary },
          total: Math.round(w.total * 100) / 100,
        }))
      );
      await base44.entities.TipPool.update(p.id, { status: "locked", amount });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["tipPools"] });
      queryClient.invalidateQueries({ queryKey: ["tipAllocations"] });
      toast.success("החלוקה ננעלה ונשמרה להיסטוריה");
    },
    onError: (e) => toast.error(e.message),
  });

  const unlockPool = useMutation({
    mutationFn: () => base44.entities.TipPool.update(pool.id, { status: "draft" }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["tipPools"] }); toast.success("החלוקה נפתחה לעריכה"); },
    onError: (e) => toast.error(e.message),
  });

  // Deleting only makes sense once a row is a real, persisted allocation
  // (a locked snapshot) — before locking, the table is just a live preview
  // recomputed from attendance, so there's nothing "allocated" yet to
  // remove. Deleting here never touches the pool amount or anyone else's
  // total — it only removes this row from the record, which is exactly why
  // the confirmation warns that any money already reflected here has to be
  // sorted out by hand.
  const deleteAllocation = useMutation({
    mutationFn: (id) => base44.entities.TipAllocation.delete(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["tipAllocations"] });
      toast.success("השורה נמחקה מהחלוקה");
    },
    onError: (e) => toast.error(e.message),
  });

  // When locked — show the snapshot; otherwise the live computation.
  // Highest total first. Snapshots locked before the minimum-shift rule
  // carry no `eligible` flag and count as eligible.
  const rows = (isLocked && allocations.length
    ? allocations.map((a) => ({
        id: a.id, worker_name: a.worker_name, agency_name: a.agency_name, shifts: a.shifts,
        runners: a.runners, closings: a.closings, total: Number(a.total),
        shiftPay: a.breakdown?.shift_pay ?? 0,
        hours: a.breakdown?.hours ?? 0, missingHours: a.breakdown?.missing_hours ?? 0, hourPay: a.breakdown?.hour_pay ?? 0, runnerPay: a.breakdown?.runner_pay ?? 0, closingPay: a.breakdown?.closing_pay ?? 0,
        eligible: a.breakdown?.eligible !== false, minShifts: a.breakdown?.min_shifts,
      }))
    : result.workers.map((w) => ({ ...w, minShifts: result.minShifts }))
  ).slice().sort(byTotalDesc);
  // A locked month shows its own snapshot. Months locked before the role split
  // have no summary: their remainder went to the waiters by shifts.
  const lockedSummary = isLocked ? allocations.find((a) => a.breakdown?.summary)?.breakdown.summary : null;
  const isLegacyLock = isLocked && allocations.length > 0 && !lockedSummary;
  const summary = lockedSummary || result;
  const roleSplits = isLegacyLock ? [] : summary.roleSplits;
  const legacyShiftPay = rows.reduce((s, w) => s + (Number(w.shiftPay) || 0), 0);
  const excludedCount = rows.filter((w) => !w.eligible).length;
  const shownMinShifts = rows.find((w) => w.minShifts != null)?.minShifts ?? minShifts;

  const changeMonth = (value) => {
    if (!/^\d{4}-\d{2}$/.test(value)) return;
    setMonth(value);
    setAmountInput("");
  };

  const printTable = () => {
    const printedAt = new Date().toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" });
    const grandTotal = rows.reduce((s, w) => s + (Number(w.total) || 0), 0);
    const bodyRows = rows.map((w) => `
      <tr>
        <td class="name">${escapeHtml(w.worker_name)}${w.eligible ? "" : ` <span class="muted">(פחות מ-${escapeHtml(w.minShifts)} משמרות${isLegacyLock ? "" : ", בלי תוספות"})</span>`}</td>
        <td class="muted">${escapeHtml(w.agency_name)}</td>
        <td>${w.shifts}</td>
        ${isLegacyLock ? `<td>${formatShekel(w.shiftPay)}</td>` : `<td>${formatHours(w.hours)}</td><td>${formatShekel(w.hourPay)}</td>`}
        <td>${w.runners > 0 ? `${w.runners} · ${formatShekel(w.runnerPay)}` : "—"}</td>
        <td>${w.closings > 0 ? `${w.closings} · ${formatShekel(w.closingPay)}` : "—"}</td>
        <td class="total">${formatShekel(w.total)}</td>
      </tr>`).join("");

    const roleRows = roleSplits.map((r) => r.people.length === 0
      ? `<tr><td class="name">${escapeHtml(r.role_name)} (${escapeHtml(r.label)})</td><td class="muted" colspan="2">ללא פירוט עובדים</td><td class="total">${formatShekel(r.amount)}</td></tr>`
      : r.people.map((p) => `
      <tr>
        <td class="name">${escapeHtml(r.role_name)} (${escapeHtml(r.label)})</td>
        <td>${escapeHtml(p.name)}</td>
        <td>${p.events} מתוך ${r.totalEvents}</td>
        <td class="total">${formatShekel(p.total)}</td>
      </tr>`).join("")).join("");
    const rolesHtml = roleRows ? `
  <h2>בעלי תפקידים</h2>
  <table>
    <thead><tr><th>תפקיד</th><th>עובד</th><th>אירועים</th><th>סה"כ</th></tr></thead>
    <tbody>${roleRows}</tbody>
  </table>
  <h2>מלצרים</h2>` : "";

    const html = `<!DOCTYPE html>
<html dir="rtl" lang="he">
<head>
  <meta charset="utf-8">
  <title>חלוקת טיפים - ${escapeHtml(month)}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: Arial, 'Heebo', sans-serif; direction: rtl; padding: 12mm; color: #1c1917; font-size: 12px; }
    .doc-header { border-bottom: 2px solid #1c1917; padding-bottom: 8px; margin-bottom: 14px; display: flex; justify-content: space-between; align-items: flex-end; }
    .doc-title { font-size: 20px; font-weight: 900; }
    .doc-sub { font-size: 12px; color: #57534e; margin-top: 4px; }
    .doc-meta { font-size: 10px; color: #78716c; text-align: left; }
    table { width: 100%; border-collapse: collapse; font-size: 11px; border: 1px solid #d6d3d1; }
    th { background: #fafaf9; padding: 6px 10px; text-align: right; border-bottom: 1px solid #d6d3d1; font-weight: 600; }
    td { padding: 5px 10px; border-bottom: 1px solid #e7e5e4; }
    tr { page-break-inside: avoid; }
    thead { display: table-header-group; }
    h2 { font-size: 14px; margin: 14px 0 6px; }
    .name { font-weight: 600; }
    .muted { color: #78716c; }
    .total { font-weight: 700; }
    tfoot td { border-top: 2px solid #1c1917; font-weight: 700; background: #f5f5f4; }
    @page { size: A4 portrait; margin: 10mm; }
    @media print { body { padding: 0; } }
  </style>
</head>
<body>
  <div class="doc-header">
    <div>
      <div class="doc-title">חלוקת טיפים חודשית</div>
      <div class="doc-sub">${escapeHtml(month)} · קופה: ${formatShekel(amount)}${isLocked ? " · נעול" : " · טיוטה"}</div>
    </div>
    <div class="doc-meta">הופק: ${printedAt}</div>
  </div>${rolesHtml}
  <table>
    <thead>
      <tr><th>עובד</th><th>חברה</th><th>משמרות</th>${isLegacyLock ? "<th>שכר משמרות</th>" : "<th>שעות</th><th>טיפ לפי שעות</th>"}<th>ראנרים</th><th>סגירות</th><th>סה"כ</th></tr>
    </thead>
    <tbody>${bodyRows}</tbody>
    <tfoot>
      <tr><td colspan="${isLegacyLock ? 6 : 7}">סה"כ (${rows.length} עובדים)</td><td>${formatShekel(grandTotal)}</td></tr>
    </tfoot>
  </table>
  <script>
    window.addEventListener('load', () => { setTimeout(() => window.print(), 300); });
  </script>
</body>
</html>`;

    const win = window.open("", "_blank", "width=1000,height=800");
    if (!win) return;
    win.document.open();
    win.document.write(html);
    win.document.close();
  };

  return (
    <div className="p-4 md:p-6 space-y-4" dir="rtl">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
          <Coins className="w-6 h-6 text-emerald-700" /> חלוקת טיפים חודשית
        </h1>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" className="h-9" disabled={rows.length === 0} onClick={printTable}>
            <Printer className="w-4 h-4 ml-1" /> הדפסה
          </Button>
          <div className="flex items-center gap-1">
            <Button variant="outline" size="icon" className="h-9 w-9" aria-label="חודש קודם" title="חודש קודם" onClick={() => changeMonth(shiftMonth(month, -1))}>
              <ChevronRight className="w-4 h-4" />
            </Button>
            <Input type="month" className="h-9 w-40 text-center" value={month} onChange={(e) => changeMonth(e.target.value)} />
            <Button variant="outline" size="icon" className="h-9 w-9" aria-label="חודש הבא" title="חודש הבא" onClick={() => changeMonth(shiftMonth(month, 1))}>
              <ChevronLeft className="w-4 h-4" />
            </Button>
          </div>
        </div>
      </div>

      <Card className="bg-emerald-50/60 border-emerald-200">
        <CardContent className="p-4 flex items-center gap-4 flex-wrap">
          <span className="font-medium">קופה חודשית:</span>
          {isLocked ? (
            <span className="text-xl font-bold">{formatShekel(pool.amount)}</span>
          ) : (
            <>
              <Input
                type="number"
                className="h-9 w-36 bg-white"
                placeholder="סכום בשקלים"
                value={pool ? pool.amount : amountInput}
                onChange={(e) => (pool ? savePool.mutate(Number(e.target.value) || 0) : setAmountInput(e.target.value))}
              />
              {!pool && amount > 0 && (
                <Button size="sm" variant="outline" onClick={() => savePool.mutate(amount)}>שמור סכום</Button>
              )}
            </>
          )}
          <div className="flex-1" />
          {isLocked ? (
            <Button variant="outline" onClick={() => unlockPool.mutate()}>
              <Unlock className="w-4 h-4 ml-1" /> פתח לעריכה
            </Button>
          ) : (
            <Button disabled={amount <= 0 || result.workers.length === 0 || lockPool.isPending || minShiftsLoading || shiftsLoading || !staffing} onClick={() => { if (confirm("לנעול את החלוקה? התוצאה תישמר להיסטוריה.")) lockPool.mutate(); }}>
              {lockPool.isPending ? <Loader2 className="w-4 h-4 ml-1 animate-spin" /> : <Lock className="w-4 h-4 ml-1" />}
              נעל חלוקה
            </Button>
          )}
        </CardContent>
      </Card>

      {amount > 0 && (
        <div className="grid md:grid-cols-3 gap-3">
          <Card>
            <CardHeader className="pb-1"><CardTitle className="text-sm text-slate-500">ניכויי תפקידים</CardTitle></CardHeader>
            <CardContent className="space-y-1 text-sm">
              {summary.deductions.filter((d) => d.amount > 0).map((d, i) => (
                <div key={i} className="flex justify-between">
                  <span>{d.role_name} <span className="text-slate-400">({d.label})</span></span>
                  <span>{formatShekel(d.amount)}</span>
                </div>
              ))}
              <div className="flex justify-between font-semibold border-t pt-1 mt-1">
                <span>סה"כ</span><span>{formatShekel(summary.deducted)}</span>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-1"><CardTitle className="text-sm text-slate-500">תוספות ראנר וסגירה</CardTitle></CardHeader>
            <CardContent className="space-y-1 text-sm">
              <div className="flex justify-between"><span>סה"כ תוספות מהנוכחות</span><span>{formatShekel(summary.perOccurrenceTotal)}</span></div>
              <div className="text-xs text-slate-400">מחושב אוטומטית מסימוני ראנר/סגירה במסך הנוכחות</div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-1"><CardTitle className="text-sm text-slate-500">יתרה למלצרים</CardTitle></CardHeader>
            <CardContent className="space-y-1 text-sm">
              {isLegacyLock ? (
                <>
                  <div className="flex justify-between"><span>חולק לפי משמרות</span><span className="font-semibold">{formatShekel(legacyShiftPay)}</span></div>
                  <div className="text-xs text-slate-400">החודש ננעל לפי החוקים הקודמים</div>
                </>
              ) : (
                <>
                  <div className="flex justify-between"><span>יתרה</span><span className="font-semibold">{formatShekel(summary.remainder)}</span></div>
                  <div className="flex justify-between"><span>שעות עבודה</span><span>{formatHours(summary.totalHours)}</span></div>
                  <div className="flex justify-between font-semibold text-emerald-700"><span>טיפ לשעה</span><span>{formatShekel(summary.perHour)}</span></div>
                  {summary.balance < 0 && <div className="text-xs text-red-600">החוקים והתוספות גבוהים מהקופה ב-{formatShekel(-summary.balance)}</div>}
                </>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {!isLegacyLock && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-lg">בעלי תפקידים</CardTitle>
            <p className="text-xs text-slate-500">
              החלק של כל תפקיד מתחלק לפי מספר האירועים שכל אחד עבד בו, מתוך מפת כוח האדם.
              {amount <= 0 && " הסכומים יחושבו אחרי שיוזן סכום הקופה."}
            </p>
          </CardHeader>
          <CardContent className="p-0 overflow-x-auto">
            {staffingLoading && !lockedSummary ? <LoadingState className="py-6" />
              : staffingError && !lockedSummary ? <div className="p-4 text-sm text-red-600">טעינת מפת כוח האדם נכשלה. רענן את העמוד.</div>
              : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-right text-slate-500">
                    <th className="p-2 pr-4">עובד</th><th className="p-2">אירועים</th>
                    <th className="p-2">חלק בתפקיד</th><th className="p-2">סה"כ</th>
                  </tr>
                </thead>
                {roleSplits.map((r, i) => (
                  <tbody key={i}>
                    <tr className="border-b bg-slate-50 font-semibold">
                      <td className="p-2 pr-4" colSpan={3}>{r.role_name} <span className="font-normal text-slate-400">({r.label})</span></td>
                      <td className="p-2">{formatShekel(r.amount)}</td>
                    </tr>
                    {r.people.map((p) => (
                      <tr key={p.name} className="border-b">
                        <td className="p-2 pr-4">{p.name}</td>
                        <td className="p-2">{p.events} מתוך {r.totalEvents}</td>
                        <td className="p-2">{((p.events / r.totalEvents) * 100).toLocaleString("he-IL", { maximumFractionDigits: 1 })}%</td>
                        <td className="p-2 font-bold">{formatShekel(p.total)}</td>
                      </tr>
                    ))}
                    {r.people.length === 0 && (
                      <tr className="border-b"><td colSpan={4} className="p-2 pr-4 text-slate-400">אין עובדים משובצים לתפקיד הזה במפת כוח האדם, הסכום לא חולק לפי עובד</td></tr>
                    )}
                  </tbody>
                ))}
              </table>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-lg flex items-center gap-2">
            פירוט מלצרים
            {isLocked && <Badge className="bg-slate-700 gap-1"><Lock className="w-3 h-3" /> נעול</Badge>}
          </CardTitle>
          <p className="text-xs text-slate-500">
            מסודר מהסכום הגבוה לנמוך.
            {!isLegacyLock && " כל מלצר מקבל טיפ לפי השעות שעבד."}
            {excludedCount > 0 && ` ${excludedCount} מלצרים עם פחות מ-${shownMinShifts} משמרות ${isLegacyLock ? "לא קיבלו טיפים" : "לא מקבלים תוספות ראנר וסגירה"}.`}
          </p>
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-right text-slate-500">
                <th className="p-2 pr-4">עובד</th><th className="p-2">חברה</th>
                <th className="p-2">משמרות</th>{isLegacyLock ? <th className="p-2">שכר משמרות</th> : <><th className="p-2">שעות</th><th className="p-2">טיפ לפי שעות</th></>}
                <th className="p-2">ראנרים</th><th className="p-2">סגירות</th>
                <th className="p-2">סה"כ</th>
                {isLocked && <th className="p-2 w-10"></th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((w, i) => (
                <tr key={i} className={`border-b last:border-0 ${w.eligible || !isLegacyLock ? "" : "text-slate-400"}`}>
                  <td className="p-2 pr-4 font-medium">
                    {w.worker_name}
                    {!w.eligible && (
                      <Badge variant="outline" className="mr-2 text-[10px] font-normal text-slate-500">
                        פחות מ-{w.minShifts} משמרות
                      </Badge>
                    )}
                  </td>
                  <td className="p-2 text-slate-500">{w.agency_name}</td>
                  <td className="p-2">{w.shifts}</td>
                  {isLegacyLock ? <td className="p-2">{formatShekel(w.shiftPay)}</td> : (
                    <>
                      <td className="p-2">
                        {formatHours(w.hours)}
                        {w.missingHours > 0 && <span className="mr-2 text-xs text-amber-600">חסרות שעות ב-{w.missingHours} משמרות</span>}
                      </td>
                      <td className="p-2">{formatShekel(w.hourPay)}</td>
                    </>
                  )}
                  <td className="p-2">{w.runners > 0 ? `${w.runners} · ${formatShekel(w.runnerPay)}` : "—"}</td>
                  <td className="p-2">{w.closings > 0 ? `${w.closings} · ${formatShekel(w.closingPay)}` : "—"}</td>
                  <td className="p-2 font-bold">{formatShekel(w.total)}</td>
                  {isLocked && (
                    <td className="p-2">
                      <AlertDialog>
                        <AlertDialogTrigger asChild>
                          <Button size="icon" variant="ghost" className="h-7 w-7 text-red-500">
                            <Trash2 className="w-4 h-4" />
                          </Button>
                        </AlertDialogTrigger>
                        <AlertDialogContent dir="rtl">
                          <AlertDialogHeader>
                            <AlertDialogTitle>למחוק את {w.worker_name} מהחלוקה?</AlertDialogTitle>
                            <AlertDialogDescription>
                              {w.total > 0
                                ? `לעובד זה מוקצים כרגע ${formatShekel(w.total)}. מחיקת השורה כאן לא תשנה את סכום הקופה או את החלוקה של שאר העובדים — אם כבר הועבר לו כסף על פי החלוקה הזו, יש לטפל בכך ידנית.`
                                : "אם לעובד הזה מוקצה כסף בחלוקה זו, מחיקת השורה לא תעדכן את הסכום שכבר חושב לשאר העובדים — יש לטפל בכספו ידנית."}
                            </AlertDialogDescription>
                          </AlertDialogHeader>
                          <AlertDialogFooter>
                            <AlertDialogCancel>ביטול</AlertDialogCancel>
                            <AlertDialogAction className="bg-red-600 hover:bg-red-700" onClick={() => deleteAllocation.mutate(w.id)}>
                              מחיקה
                            </AlertDialogAction>
                          </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                    </td>
                  )}
                </tr>
              ))}
              {rows.length === 0 && shiftsLoading && (
                <tr><td colSpan={9}><LoadingState className="py-6" /></td></tr>
              )}
              {rows.length === 0 && !shiftsLoading && (
                <tr><td colSpan={9} className="p-6 text-center text-slate-400">אין נתוני נוכחות בחודש הזה — החלוקה מחושבת מהמשמרות שנרשמו במסך הנוכחות</td></tr>
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>

      {/* history */}
      {pools.filter((p) => p.status === "locked" && p.month !== month).length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2"><History className="w-4 h-4" /> היסטוריה</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {pools.filter((p) => p.status === "locked" && p.month !== month).map((p) => (
              <Button key={p.id} variant="outline" size="sm" onClick={() => setMonth(p.month)}>
                {p.month} · {formatShekel(p.amount)}
              </Button>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
