import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";

// The dish menus (Dish/Category/SubCategory.event_type). The three built-in
// ones are fixed; more are added from the dishes page and stored as AppSetting
// rows keyed `menu:<id>`, whose value is the menu's name. Calculations treat a
// new menu like אירוע הגשה (only 'wedding' has special rules).
export const BUILT_IN_MENUS = [
  { value: "serving", label: "אירוע הגשה" },
  { value: "wedding", label: "אירוע הפוכה" },
  { value: "party", label: "מסיבה" },
];

export const MENU_KEY_PREFIX = "menu:";
export const MENUS_QUERY_KEY = ["appSettings", "menus"];

export function useMenus() {
  const { data: custom = [] } = useQuery({
    queryKey: MENUS_QUERY_KEY,
    queryFn: async () =>
      (await base44.entities.AppSetting.list())
        .filter((s) => s.key?.startsWith(MENU_KEY_PREFIX))
        .sort((a, b) => (a.created_date || "").localeCompare(b.created_date || ""))
        .map((s) => ({ value: s.key.slice(MENU_KEY_PREFIX.length), label: s.value })),
  });
  return [...BUILT_IN_MENUS, ...custom];
}

export async function createMenu(name) {
  const id = `m${Date.now().toString(36)}`;
  await base44.entities.AppSetting.create({ key: `${MENU_KEY_PREFIX}${id}`, value: name, description: "תפריט מנות" });
  return id;
}
