import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { TIP_MIN_SHIFTS_KEY, parseMinShifts, MAX_MIN_SHIFTS } from "@/lib/tipsEngine";

// The minimum monthly shifts a waiter needs to get tips, kept in one
// AppSetting row. No row yet means the default (tipsEngine.DEFAULT_MIN_SHIFTS).
export const TIP_MIN_SHIFTS_QUERY_KEY = ["appSettings", "tipMinShifts"];

async function findRow() {
  const rows = await base44.entities.AppSetting.filter({ key: TIP_MIN_SHIFTS_KEY });
  return rows[0] || null;
}

export function useTipMinShifts() {
  const { data, isLoading } = useQuery({
    queryKey: TIP_MIN_SHIFTS_QUERY_KEY,
    queryFn: async () => (await findRow())?.value ?? null,
  });
  return { minShifts: parseMinShifts(data), isLoading };
}

export async function saveTipMinShifts(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > MAX_MIN_SHIFTS) {
    throw new Error(`מספר משמרות לא תקין: מספר שלם בין 0 ל-${MAX_MIN_SHIFTS}`);
  }
  const existing = await findRow();
  if (existing) return base44.entities.AppSetting.update(existing.id, { value: String(n) });
  return base44.entities.AppSetting.create({
    key: TIP_MIN_SHIFTS_KEY,
    value: String(n),
    description: "מינימום משמרות בחודש לזכאות לטיפים",
  });
}
