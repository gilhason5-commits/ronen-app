import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { withMissingIngredients } from '@/lib/missingIngredients';
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useSingleFlightMutation } from "@/lib/useSingleFlightMutation";
import { useNavigate } from "react-router-dom";
import { createPageUrl } from "@/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue } from
"@/components/ui/select";
import { ArrowLeft, AlertCircle, Printer } from "lucide-react";
import { toast } from "sonner";
import EventStages from "../events/EventStages";
import EventSummary from "../events/EventSummary";

import EventPrintDialog from "../events/EventPrintDialog";
import DepartmentPrintDialog from "../events/DepartmentPrintDialog";
import EventApprovalBar from "./EventApprovalBar";
import { fmtCurrency } from "../utils/formatNumbers";
import { calculateTotalGuests, calculateAdultPortions, parseRangeMax } from "@/lib/dinerCount";
import { useAuth } from "@/lib/AuthContext";
import { useMenus } from "@/lib/menus";
import { isGuestCountLocked, canEditApprovedEvent, GUEST_COUNT_LOCKED_MSG, GUEST_COUNT_FIELDS, EVENT_TYPE_LOCKED_MSG, clearEventMenu, guestCountsChanged } from "@/lib/eventApproval";
import { applyWasteToValue, wasteLabel, fridayLabel } from "@/lib/foodWaste";
import { firstCourseCut, firstCourseCutLabel } from "@/lib/firstCourseCut";
import { MENU_STATUSES } from "@/lib/menuStatus";
import { isPastEvent } from "@/lib/ingredientPriceRefresh";
import { isFixedPerEventCategory, getFixedEventDishes, computeFixedItemsCost } from "@/lib/fixedEventItems";
import EventFixedItems from "./EventFixedItems";
import { explicitDishQty } from "@/lib/plannedDishQty";

// producerMode: the same form opened from עמוד מפיק — full event details
// and the stage-based dish picker, but no money (price, amounts, revenue,
// cost summary, general expenses, cost reports) and no recipe editing.
// initialDate: prefills the date of a new event (picked on the calendar).
export default function EventForm({ event, onClose, producerMode = false, initialDate = '' }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { user } = useAuth();
  const hideFinancials = producerMode || !!user?.hide_financials;
  // Guest counts freeze for the office account once the event is approved.
  const approvalLockBypass = !producerMode && canEditApprovedEvent(user);
  const guestCountLocked = isGuestCountLocked(event) && !approvalLockBypass;
  const eventTypeLocked = !!event?.producer_approved && !approvalLockBypass;
  // Every menu an event can be built from: the built-in ones plus menus added
  // on the dishes page (e.g. טעימות).
  const eventMenus = useMenus();
  const [isChangingType, setIsChangingType] = useState(false);

  const [formData, setFormData] = useState({
    event_name: '',
    event_date: initialDate || '',
    event_time: '',
    event_type: 'serving',
    price_per_plate: '',
    total_guests: 0,
    guest_count: 0,
    children_count: '',
    // New events wait for producer approval before kitchen/staffing tasks
    // are generated — matches the same pipeline events created from עמוד
    // מפיק already went through (ProducerPage's approveMutation flips this
    // to in_progress once approved).
    status: 'producer_draft',
    menu_status: 'open',
    producer_approved: false,
    notes: '',
    food_cost_sum: 0,
    food_cost_pct: 0
  });

  // total_guests (סה״כ אורחים) is a derived display total — guest_count is
  // now the field typed directly (מבוגרים להתחייבות), and total_guests =
  // guest_count + children + vegan + glatt + reserves.
  const updateGuestData = (changes) => {
    setFormData((prev) => {
      const next = { ...prev, ...changes };
      next.total_guests = calculateTotalGuests(next.guest_count, next.children_count, next.vegan_count, next.glatt_count, next.reserves);
      return next;
    });
  };

  const [isRecalculating, setIsRecalculating] = useState(false);
  const [showPrintDialog, setShowPrintDialog] = useState(false);
  const [showDeptPrintDialog, setShowDeptPrintDialog] = useState(false);

  const { data: allCategories = [] } = useQuery({
    queryKey: ['categories'],
    queryFn: () => base44.entities.Category.list('display_order'),
  });

  // Excludes group_type 'general' categories — the old per-event "כלליות"
  // catalog. Those expenses now live on עמוד הוצאות as monthly general
  // expenses, so they must stay out of the guest-count driven dish tree.
  // Also excludes fixed per-event categories (see EventFixedItems).
  const categories = allCategories.filter(
    (cat) => cat.event_type === formData.event_type && (cat.group_type || "food") !== "general" &&
      !isFixedPerEventCategory(cat)
  );

  const { data: allDishes = [] } = useQuery({
    queryKey: ['dishes'],
    queryFn: () => base44.entities.Dish.list(),
  });

  const dishes = allDishes.filter((dish) => dish.event_type === formData.event_type);
  const fixedDishes = getFixedEventDishes(formData.event_type, allDishes, allCategories);
  const fixedItemsCost = computeFixedItemsCost(formData, allDishes, allCategories);

  const { data: ingredients = [] } = useQuery({
    queryKey: ['ingredients'],
    queryFn: () => base44.entities.Ingredient.list(),
  });

  const { data: ingredientCategories = [] } = useQuery({
    queryKey: ['ingredient_categories'],
    queryFn: () => base44.entities.Ingredient_Category.list(),
  });

  const { data: specialIngredients = [] } = useQuery({
    queryKey: ['specialIngredients'],
    queryFn: () => base44.entities.SpecialIngredient.list(),
  });

  // Prints list ingredients deleted from inventory but still in a recipe,
  // flagged, instead of silently dropping them.
  const printIngredients = useMemo(
    () => withMissingIngredients(ingredients, allDishes, specialIngredients),
    [ingredients, allDishes, specialIngredients]
  );

  const { data: allSubCategories = [] } = useQuery({
    queryKey: ['subCategories'],
    queryFn: () => base44.entities.SubCategory.list('display_order'),
  });

  const subCategories = allSubCategories.filter(sc => sc.event_type === formData.event_type);

  const isFirstCourseDish = (dish) => {
    const dishCategories = categories.filter((cat) => dish.categories?.includes(cat.id));
    return dishCategories.some((cat) => {
      const name = cat.name.toLowerCase();
      return name.includes('first course') || name.includes('מנה ראשונה') || name.includes('מנות ראשונות');
    });
  };

  useEffect(() => {
    if (event?.id) {
      setFormData((prev) => {
        const merged = {
          ...prev,
          ...event,
          price_per_plate: event.price_per_plate != null ? String(event.price_per_plate) : '',
          children_count: event.children_count ?? ''
        };
        merged.total_guests = calculateTotalGuests(merged.guest_count, merged.children_count, merged.vegan_count, merged.glatt_count, merged.reserves);
        return merged;
      });
    }
  }, [event?.id]);

  const { data: eventDishes = [], refetch: refetchEventDishes } = useQuery({
    queryKey: ["event_form_dishes", event?.id],
    queryFn: () => base44.entities.Events_Dish.filter({ event_id: event.id }),
    enabled: !!event?.id,
    staleTime: 0,
    refetchOnMount: "always",
  });
  
  const [dishesLoadedOnce, setDishesLoadedOnce] = useState(false);
  useEffect(() => {
    if (event?.id && eventDishes.length > 0 && !dishesLoadedOnce) {
      setDishesLoadedOnce(true);
    }
  }, [event?.id, eventDishes.length]);

  const recalcRef = React.useRef(false);

  const getEffectivePlannedCost = useCallback((eventDish) => {
    const guestCount = formData.guest_count || 0;
    // Apply the event-level food reduction (פחת) to the stored cost as well —
    // planned_cost is saved as the pre-reduction base, so reduce it here.
    // The waste bracket is driven by the full committed headcount (guest_count),
    // same as revenue — it's a billing concept, unrelated to who eats what.
    const modeDish = dishes.find(d => d.id === eventDish.dish_id);
    const explicitQty = explicitDishQty(modeDish, formData);
    if (explicitQty != null) return explicitQty * (modeDish.unit_cost || 0);
    // "5 מנות ראשונות" cut, live like the event-level reduction.
    const cut = firstCourseCut(formData, eventDishes, dishes, categories).factorOf(eventDish);
    if (eventDish.planned_cost && eventDish.planned_cost > 0) {
      return applyWasteToValue(eventDish.planned_cost, formData, cut);
    }
    // If planned_cost is 0, calculate from suggested quantity. Standard dish
    // quantities are planned for the guests actually eating the standard
    // menu — i.e. guest_count minus vegans/glatt, who get separate dishes
    // not counted in this tree (e.g. 300 committed, 20 vegan -> plan for 280).
    const dishGuestCount = calculateAdultPortions(formData.guest_count, formData.vegan_count, formData.glatt_count);
    const dish = dishes.find(d => d.id === eventDish.dish_id);
    if (!dish) return 0;
    const servingPercentage = dish.serving_percentage ?? 100;
    let plannedQty;
    if (dish.preparation_mass_grams && dish.portion_size_grams) {
      const portionsPerPreparation = dish.preparation_mass_grams / dish.portion_size_grams;
      const totalPortionsNeeded = dishGuestCount * (servingPercentage / 100);
      plannedQty = Math.ceil(totalPortionsNeeded / portionsPerPreparation);
    } else {
      const isWedding = formData.event_type === 'wedding';
      const portionFactor = (isFirstCourseDish(dish) && !isWedding) ? 1 / 6 : (dish.portion_factor ?? 1);
      const rawQuantity = dishGuestCount * (servingPercentage / 100) * portionFactor;
      plannedQty = Math.ceil(rawQuantity);
    }
    return applyWasteToValue(plannedQty * (dish.unit_cost || 0), formData, cut);
  }, [dishes, eventDishes, formData.guest_count, formData.vegan_count, formData.glatt_count, formData.event_type, formData.event_date, categories]);

  const recalculateEventCosts = useCallback(async (overrideRevenue = null, specificEventId = null) => {
    const targetEventId = specificEventId || event?.id;
    if (!targetEventId || recalcRef.current) return;

    recalcRef.current = true;
    setIsRecalculating(true);
    try {
      // Use effective cost that falls back to suggested quantity when planned is 0
      const totalCost = eventDishes.reduce((sum, d) => sum + getEffectivePlannedCost(d), 0) + fixedItemsCost;

      const pricePerPlate = overrideRevenue !== null ?
      overrideRevenue :
      parseFloat(formData.price_per_plate) || 0;

      const foodRevenue = pricePerPlate * (formData.guest_count || 0);
      const foodCostPct = foodRevenue > 0 ? totalCost / foodRevenue * 100 : 0;

      setFormData((prev) => ({
        ...prev,
        food_cost_sum: totalCost,
        food_cost_pct: foodCostPct
      }));

      // Note: Event has no food_revenue column — writing one used to throw
      // and get swallowed below, silently preventing food_cost_sum/pct from
      // ever actually persisting (the open form still looked right because
      // of the local setFormData above, but the DB value — and anything
      // reading it, like the events list card — never updated).
      await base44.entities.Event.update(targetEventId, {
        food_cost_sum: totalCost,
        food_cost_pct: foodCostPct,
        price_per_plate: pricePerPlate
      });

      queryClient.invalidateQueries({ queryKey: ['events'] });
    } catch (error) {
      console.error('Error recalculating costs:', error);
    } finally {
      recalcRef.current = false;
      setIsRecalculating(false);
    }
  }, [event?.id, formData.price_per_plate, formData.guest_count, eventDishes, fixedItemsCost, queryClient]);

  const saveEventMutation = useSingleFlightMutation({
    mutationFn: async (data) => {
      const { food_cost_sum, food_cost_pct, ...dataToSave } = data;
      // children_count is an integer column — an untouched field leaves it as '' in
      // form state, which Postgres rejects ("invalid input syntax for type integer").
      dataToSave.children_count = parseInt(dataToSave.children_count, 10) || 0;
      // Approved events: never write guest counts or the serving type, even
      // if a stale form still holds edited values.
      // Say so when that drops a changed count, instead of a plain "updated".
      let guestCountDropped = false;
      if (event?.producer_approved && !approvalLockBypass) {
        guestCountDropped = guestCountsChanged(data, event);
        for (const f of [...GUEST_COUNT_FIELDS, "event_type"]) delete dataToSave[f];
      }
      if (event?.id) {
        await base44.entities.Event.update(event.id, dataToSave);
      } else {
        await base44.entities.Event.create(dataToSave);
      }
      return { guestCountDropped };
    },
    onSuccess: ({ guestCountDropped }) => {
      queryClient.invalidateQueries({ queryKey: ['events'] });
      if (guestCountDropped) {
        toast.warning('האירוע נשמר, אבל כמות הסועדים לא השתנתה: האירוע כבר אושר. לשינוי כמות יש לפנות לרונן');
      } else {
        toast.success(event ? 'Event updated' : 'Event created');
      }
      onClose();
    },
    onError: () => {
      toast.error('Failed to save event');
    }
  });

  // Switching the serving type of a saved event replaces its menu: the old
  // type's dishes are deleted right away (with confirmation when there are
  // any) and the new type is saved immediately, so the event never holds
  // dishes from the other menu.
  const handleEventTypeChange = async (value) => {
    if (value === formData.event_type || isChangingType) return;
    if (!event?.id) {
      setFormData((prev) => ({ ...prev, event_type: value }));
      return;
    }
    if (eventTypeLocked) return;
    if (eventDishes.length > 0 &&
      !confirm(`שינוי סוג ההגשה ימחק את כל ${eventDishes.length} המנות שנבחרו לאירוע (תפריט אחר). להמשיך?`)) {
      return;
    }
    setIsChangingType(true);
    try {
      await clearEventMenu(event.id);
      await base44.entities.Event.update(event.id, { event_type: value, food_cost_sum: 0, food_cost_pct: 0 });
      setFormData((prev) => ({ ...prev, event_type: value, food_cost_sum: 0, food_cost_pct: 0 }));
      await refetchEventDishes();
      queryClient.invalidateQueries({ queryKey: ["all_dish_notes", event.id] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
      queryClient.invalidateQueries({ queryKey: ['eventsDishes'] });
      toast.success('סוג ההגשה עודכן והמנות של התפריט הקודם נמחקו');
    } catch (error) {
      console.error('Error changing event type:', error);
      toast.error('שינוי סוג ההגשה נכשל');
    } finally {
      setIsChangingType(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (saveEventMutation.isPending) return; // a second click would create the event twice
    saveEventMutation.mutate(formData);
  };

  // A dish whose add/remove is still saving ignores further clicks — a quick
  // double click used to add the same dish to the event twice.
  const togglingDishIds = React.useRef(new Set());
  const handleDishToggle = async (dish, categoryId, checked) => {
    if (!event?.id) {
      toast.error('Save event first');
      return;
    }
    if (togglingDishIds.current.has(dish.id)) return;
    togglingDishIds.current.add(dish.id);

    try {
      if (checked) {
        // Standard dish quantities are planned for guests eating the standard
        // menu — guest_count minus vegans/glatt, who get separate dishes not
        // counted in this tree (e.g. 300 committed, 20 vegan -> plan for 280).
        const guestCount = calculateAdultPortions(formData.guest_count, formData.vegan_count, formData.glatt_count);
        const isFirstCourse = isFirstCourseDish(dish);
        const servingPercentage = dish.serving_percentage ?? 100;

        let plannedQty;
        let plannedCost;

        const explicitQty = explicitDishQty(dish, formData);
        if (explicitQty != null) {
          plannedQty = explicitQty;
          plannedCost = plannedQty * (dish.unit_cost || 0);
        } else if (dish.preparation_mass_grams && dish.portion_size_grams) {
          // New calculation: portions per preparation
          const portionsPerPreparation = dish.preparation_mass_grams / dish.portion_size_grams;
          // Total portions needed (considering serving percentage)
          const totalPortionsNeeded = guestCount * (servingPercentage / 100);
          // Number of preparations needed
          plannedQty = Math.ceil(totalPortionsNeeded / portionsPerPreparation);
          // Cost = preparations × unit_cost
          plannedCost = plannedQty * (dish.unit_cost || 0);
        } else {
          const isWedding = formData.event_type === 'wedding';
          const portionFactor = (isFirstCourse && !isWedding) ? 1 / 6 : (dish.portion_factor ?? 1);
          // Formula: planned_qty = (guest_count × serving_percentage/100 × portion_factor)
          const rawQuantity = guestCount * (servingPercentage / 100) * portionFactor;
          plannedQty = Math.ceil(rawQuantity);

          if (isFirstCourse) {
            plannedCost = plannedQty * (dish.unit_cost || 0);
          } else {
            const unitCost = dish.unit_cost || 0;
            plannedCost = plannedQty * unitCost;
          }
        }

        await base44.entities.Events_Dish.create({
          event_id: event.id,
          stage_id: null,
          category_id: categoryId,
          dish_id: dish.id,
          dish_name: dish.name,
          planned_qty: plannedQty,
          planned_cost: plannedCost,
          unit: dish.base_unit
        });
      } else {
        const existingDish = eventDishes.find((ed) => ed.dish_id === dish.id);
        if (existingDish?.id) {
          await base44.entities.Events_Dish.delete(existingDish.id);
        }
      }

      await refetchEventDishes();
      await recalculateEventCosts();
    } catch (error) {
      console.error('Error toggling dish:', error);
      toast.error('Failed to update dish');
      await refetchEventDishes();
    } finally {
      togglingDishIds.current.delete(dish.id);
    }
  };



  // Recalculate when dishes load for the first time or when price/guests change.
  // A past event keeps its stored cost — later ingredient price changes must
  // not rewrite it (an explicit menu edit above still recalculates).
  useEffect(() => {
    if (isPastEvent(event) && Number(event.food_cost_sum) > 0) return;
    if (event?.id && dishesLoadedOnce && eventDishes.length > 0) {
      const timer = setTimeout(() => {
        const pricePerPlate = parseFloat(formData.price_per_plate);
        if (!isNaN(pricePerPlate)) {
          recalculateEventCosts(pricePerPlate);
        }
      }, 500);
      return () => clearTimeout(timer);
    }
  }, [formData.price_per_plate, formData.guest_count, event?.id, dishesLoadedOnce]);

  const handlePrint = () => {
    setShowPrintDialog(true);
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <Button variant="outline" size="icon" onClick={onClose} className="print:hidden">
            <ArrowLeft className="w-4 h-4" />
          </Button>
          <div>
            <h1 className="text-3xl font-bold text-stone-900">
              {event ? 'עריכת אירוע' : 'יצירת אירוע חדש'}
            </h1>
            <p className="text-stone-500 mt-1">הגדר פרטי אירוע ובחר מנות לפי קטגוריה</p>
          </div>
        </div>
        {event?.id && !producerMode &&
        <div className="flex gap-2">
          <Button
            onClick={handlePrint}
            variant="outline"
            className="print:hidden">
            <Printer className="w-4 h-4 mr-2" />
            דוח כללי
          </Button>
          <Button
            onClick={() => {
              if (!event.producer_approved) {
                toast.warning("שימו לב: האירוע עדיין לא אושר סופית על ידי המפיק");
              }
              setShowDeptPrintDialog(true);
            }}
            className="bg-emerald-600 hover:bg-emerald-700 print:hidden">
            <Printer className="w-4 h-4 mr-2" />
            דוחות מחלקות
          </Button>
        </div>
        }
      </div>

      {event?.id && (
        <EventApprovalBar
          event={event}
          guestCounts={guestCountLocked ? null : Object.fromEntries(GUEST_COUNT_FIELDS.map((f) => [f, formData[f]]))}
          onDeleted={onClose}
        />
      )}

      <div className="grid lg:grid-cols-3 gap-6">
        <div className={producerMode ? "lg:col-span-3 space-y-6" : "lg:col-span-2 space-y-6"}>
          <Card className="border-stone-200">
            <CardHeader className="border-b border-stone-200 p-5">
              <CardTitle className="text-lg">פרטי אירוע</CardTitle>
            </CardHeader>
            <CardContent className="p-5">
              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label>שם האירוע *</Label>
                    <Input
                      value={formData.event_name}
                      onChange={(e) => setFormData({ ...formData, event_name: e.target.value })}
                      required />
                  </div>
                  <div>
                    <Label>סוג האירוע</Label>
                    <Select
                      value={formData.occasion || ''}
                      onValueChange={(value) => setFormData({ ...formData, occasion: value })}>
                      <SelectTrigger>
                        <SelectValue placeholder="בחר סוג אירוע..." />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="חתונה">חתונה</SelectItem>
                        <SelectItem value="בר מצווה">בר מצווה</SelectItem>
                        <SelectItem value="ברית">ברית</SelectItem>
                        <SelectItem value="אירוע עסקי">אירוע עסקי</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div>
                    <Label>תאריך *</Label>
                    <Input
                      type="date"
                      value={formData.event_date}
                      onChange={(e) => setFormData({ ...formData, event_date: e.target.value })}
                      required />

                  </div>

                  <div>
                    <Label>שעה</Label>
                    <Select
                      value={formData.event_time || ''}
                      onValueChange={(value) => setFormData({ ...formData, event_time: value })}>

                      <SelectTrigger>
                        <SelectValue placeholder="בחר שעה..." />
                      </SelectTrigger>
                      <SelectContent>
                        {Array.from({ length: 96 }, (_, i) => {
                          const hours = Math.floor(i / 4);
                          const minutes = ((i % 4) * 15).toString().padStart(2, '0');
                          const time = `${hours.toString().padStart(2, '0')}:${minutes}`;
                          return (
                            <SelectItem key={time} value={time}>
                              {time}
                            </SelectItem>);

                        })}
                      </SelectContent>
                    </Select>
                  </div>

                  <div>
                    <Label>סוג הגשה *</Label>
                    <Select
                      value={formData.event_type}
                      onValueChange={handleEventTypeChange}
                      disabled={eventTypeLocked || isChangingType}>

                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {eventMenus.map((m) =>
                        <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>
                        )}
                      </SelectContent>
                    </Select>
                    {eventTypeLocked ?
                    <p className="text-xs text-stone-500 mt-1">{EVENT_TYPE_LOCKED_MSG}</p> :
                    event?.id && eventDishes.length > 0 &&
                    <p className="text-xs text-amber-700 mt-1">שינוי סוג ההגשה ימחק את כל המנות שנבחרו (תפריט אחר)</p>
                    }
                  </div>

                  <div>
                    <Label>סטטוס תפריט</Label>
                    <Select
                      value={formData.menu_status || 'open'}
                      onValueChange={(value) => setFormData({ ...formData, menu_status: value })}>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {Object.entries(MENU_STATUSES).map(([value, label]) =>
                        <SelectItem key={value} value={value}>{label}</SelectItem>
                        )}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className={producerMode ? "col-span-2" : "col-span-2 grid grid-cols-2 gap-6 divide-x divide-x-reverse divide-stone-200"}>
                    {/* כמויות */}
                    <div className={producerMode ? "grid grid-cols-2 gap-4" : "pr-6 grid grid-cols-2 gap-4"}>
                      <div className="col-span-2">
                        <Label>סה״כ מבוגרים להתחייבות *</Label>
                        <Input
                          type="text"
                          inputMode="numeric"
                          value={formData.guest_count || ''}
                          onChange={(e) => updateGuestData({ guest_count: parseInt(e.target.value) || 0 })}
                          disabled={guestCountLocked}
                          title={guestCountLocked ? GUEST_COUNT_LOCKED_MSG : undefined}
                          placeholder="0"
                          required />
                        {guestCountLocked && (
                          <p className="text-xs text-amber-700 mt-1">{GUEST_COUNT_LOCKED_MSG}</p>
                        )}
                        {wasteLabel(formData.guest_count) ? (
                          <p className="text-xs text-amber-700 mt-1">
                            הפחתת כמות לאירוע גדול: {wasteLabel(formData.guest_count)}
                          </p>
                        ) : (
                          <p className="text-xs text-stone-400 mt-1">ללא הפחתת כמות (מתחת ל-150)</p>
                        )}
                        {fridayLabel(formData) && (
                          <p className="text-xs text-emerald-700 mt-1">
                            תוספת כמות ליום שישי: {fridayLabel(formData)}
                          </p>
                        )}
                        {firstCourseCut(formData, eventDishes, dishes, categories).applies && (
                          <p className="text-xs text-amber-700 mt-1">
                            {firstCourseCutLabel(firstCourseCut(formData, eventDishes, dishes, categories).count)}
                          </p>
                        )}
                      </div>

                      <div>
                        <Label>טבעונים</Label>
                        <Input
                          type="text"
                          value={formData.vegan_count || ''}
                          onChange={(e) => updateGuestData({ vegan_count: e.target.value })}
                          disabled={guestCountLocked}
                          title={guestCountLocked ? GUEST_COUNT_LOCKED_MSG : undefined}
                          placeholder="0 או טווח" />
                      </div>
                      <div>
                        <Label>ילדים</Label>
                        <Input
                          type="text"
                          inputMode="numeric"
                          value={formData.children_count ?? ''}
                          onChange={(e) => updateGuestData({ children_count: parseInt(e.target.value) || 0 })}
                          disabled={guestCountLocked}
                          title={guestCountLocked ? GUEST_COUNT_LOCKED_MSG : undefined}
                          placeholder="0" />
                      </div>

                      <div>
                        <Label>רזרבות</Label>
                        <Input
                          type="text"
                          value={formData.reserves || ''}
                          onChange={(e) => updateGuestData({ reserves: e.target.value })}
                          disabled={guestCountLocked}
                          title={guestCountLocked ? GUEST_COUNT_LOCKED_MSG : undefined}
                          placeholder="טווח (10-20)" />
                        {(() => {
                          const reservesMax = parseRangeMax(formData.reserves);
                          const guestCount = formData.guest_count || 0;
                          const pct = guestCount > 0 ? (reservesMax / guestCount) * 100 : 0;
                          return pct > 5 ? (
                            <p className="text-xs text-amber-700 mt-1">
                              מעל 5% מהאורחים — יש לבקש אישור מרונן
                            </p>
                          ) : null;
                        })()}
                      </div>
                      <div>
                        <Label>גלאט</Label>
                        <div className="flex gap-2">
                          <Input
                            type="text"
                            inputMode="numeric"
                            className="w-16 shrink-0 text-center font-semibold"
                            value={formData.glatt_count || ''}
                            onChange={(e) => updateGuestData({ glatt_count: e.target.value })}
                            disabled={guestCountLocked}
                            title={guestCountLocked ? GUEST_COUNT_LOCKED_MSG : undefined}
                            placeholder="0" />
                          <Input
                            type="text"
                            className="flex-1"
                            value={formData.kashrut_note || ''}
                            onChange={(e) => setFormData({ ...formData, kashrut_note: e.target.value })}
                            placeholder="סוג כשרות..." />
                        </div>
                      </div>

                      <div className="col-span-2">
                        <Label>תוספת נוספת 1 - שם</Label>
                        <Input
                          type="text"
                          value={formData.custom_addition_1_name || ''}
                          onChange={(e) => setFormData({ ...formData, custom_addition_1_name: e.target.value })}
                          placeholder="שם התוספת..." />
                      </div>
                      <div className="col-span-2">
                        <Label>תוספת נוספת 2 - שם</Label>
                        <Input
                          type="text"
                          value={formData.custom_addition_2_name || ''}
                          onChange={(e) => setFormData({ ...formData, custom_addition_2_name: e.target.value })}
                          placeholder="שם התוספת..." />
                      </div>
                      <div className="col-span-2">
                        <Label>סה״כ הזמנה</Label>
                        <Input
                          type="text"
                          value={
                            (formData.guest_count || 0) +
                            (parseInt(formData.children_count, 10) || 0) +
                            parseRangeMax(formData.vegan_count) +
                            parseRangeMax(formData.glatt_count)
                          }
                          disabled
                          readOnly />
                      </div>
                    </div>

                    {/* סכומים */}
                    {!producerMode && <div className="pl-6 space-y-4">
                      <div>
                        <Label className="text-sm font-medium leading-none"> מחיר מנה כולל מע״מ (₪)
                        </Label>
                        <Input type="text"
                          inputMode="decimal"
                          value={formData.price_per_plate}
                          onChange={(e) => {
                            const value = e.target.value;
                            setFormData({ ...formData, price_per_plate: value });
                          }}
                          placeholder="0"
                          required />
                      </div>
                      <div>
                        <Label>תאורה והגברה (₪)</Label>
                        <Input
                          type="number"
                          step="0.01"
                          value={formData.lighting_sound_cost ?? ''}
                          onChange={(e) => setFormData({ ...formData, lighting_sound_cost: e.target.value === '' ? '' : parseFloat(e.target.value) || 0 })}
                          placeholder="0" />
                      </div>
                      <div>
                        <Label>אוכל אפטר (₪)</Label>
                        <Input
                          type="number"
                          step="0.01"
                          value={formData.after_party_food_cost ?? ''}
                          onChange={(e) => setFormData({ ...formData, after_party_food_cost: e.target.value === '' ? '' : parseFloat(e.target.value) || 0 })}
                          placeholder="0" />
                      </div>
                      <div>
                        <Label>תוספת נוספת 1 - סכום (₪)</Label>
                        <Input
                          type="number"
                          step="0.01"
                          value={formData.custom_addition_1_amount ?? ''}
                          onChange={(e) => setFormData({ ...formData, custom_addition_1_amount: e.target.value === '' ? '' : parseFloat(e.target.value) || 0 })}
                          placeholder="0" />
                      </div>
                      <div>
                        <Label>תוספת נוספת 2 - סכום (₪)</Label>
                        <Input
                          type="number"
                          step="0.01"
                          value={formData.custom_addition_2_amount ?? ''}
                          onChange={(e) => setFormData({ ...formData, custom_addition_2_amount: e.target.value === '' ? '' : parseFloat(e.target.value) || 0 })}
                          placeholder="0" />
                      </div>
                    </div>}
                  </div>

                  {!hideFinancials && (
                    <div className="col-span-2 grid grid-cols-3 gap-4 pt-2">
                      <div>
                        <Label>הכנסה מאוכל כולל מע״מ</Label>
                        <Input
                          type="text"
                          value={fmtCurrency((parseFloat(formData.price_per_plate) || 0) * (formData.guest_count || 0))}
                          disabled
                          readOnly />
                      </div>
                      <div>
                        <Label>הכנסה מתוספות כולל מע״מ</Label>
                        <Input
                          type="text"
                          value={fmtCurrency(
                            (parseFloat(formData.lighting_sound_cost) || 0) +
                            (parseFloat(formData.after_party_food_cost) || 0) +
                            (parseFloat(formData.custom_addition_1_amount) || 0) +
                            (parseFloat(formData.custom_addition_2_amount) || 0)
                          )}
                          disabled
                          readOnly />
                      </div>
                      <div>
                        <Label>הכנסה כוללת</Label>
                        <Input
                          type="text"
                          className="font-semibold text-emerald-700"
                          value={fmtCurrency(
                            ((parseFloat(formData.price_per_plate) || 0) * (formData.guest_count || 0)) +
                            (parseFloat(formData.lighting_sound_cost) || 0) +
                            (parseFloat(formData.after_party_food_cost) || 0) +
                            (parseFloat(formData.custom_addition_1_amount) || 0) +
                            (parseFloat(formData.custom_addition_2_amount) || 0)
                          )}
                          disabled
                          readOnly />
                      </div>
                    </div>
                  )}

                  <div className="col-span-2">
                    <Label>הערות</Label>
                    <Textarea
                      value={formData.notes}
                      onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                      rows={3} />
                  </div>
                </div>

                <Button type="submit" disabled={saveEventMutation.isPending} className="bg-emerald-600 hover:bg-emerald-700">
                  {event ? 'עדכון אירוע' : 'יצירת אירוע'}
                </Button>
              </form>
            </CardContent>
          </Card>

          {event?.id &&
          <>
              <EventStages
              event={event}
              categories={categories}
              dishes={dishes}
              eventDishes={eventDishes}
              onDishToggle={handleDishToggle}
              onEventDishUpdate={(edId, data) => {
                queryClient.invalidateQueries({ queryKey: ["event_form_dishes", event?.id] });
              }}
              producerMode={producerMode} />

              <EventFixedItems dishes={fixedDishes} event={formData} hidePrices={producerMode} />

            </>
          }

          {!event?.id &&
          <Card className="border-stone-200 bg-blue-50">
              <CardContent className="p-6">
                <div className="flex items-start gap-3">
                  <AlertCircle className="w-5 h-5 text-blue-600 mt-0.5" />
                  <div>
                    <p className="font-medium text-blue-900">שמור את האירוע תחילה</p>
                    <p className="text-sm text-blue-700 mt-1">
                      צור את האירוע למעלה כדי לבחור מנות לפי קטגוריה
                    </p>
                  </div>
                </div>
              </CardContent>
            </Card>
          }
        </div>

        {!producerMode && <div>
          <EventSummary
            pricePerPlate={parseFloat(formData.price_per_plate) || 0}
            foodRevenue={(parseFloat(formData.price_per_plate) || 0) * (formData.guest_count || 0)}
            foodCostSum={formData.food_cost_sum}
            foodCostPct={formData.food_cost_pct}
            guestCount={formData.guest_count}
            eventDishes={eventDishes}
            categories={allCategories}
            dishes={dishes}
            getEffectivePlannedCost={getEffectivePlannedCost}
            eventId={event?.id}
            extraCostRows={[{ id: 'fixed-items', name: 'פריטים קבועים (לא בעץ מוצר)', total: fixedItemsCost }]}
            additions={{
              lighting_sound_cost: formData.lighting_sound_cost,
              after_party_food_cost: formData.after_party_food_cost,
              custom_addition_1_name: formData.custom_addition_1_name,
              custom_addition_1_amount: formData.custom_addition_1_amount,
              custom_addition_2_name: formData.custom_addition_2_name,
              custom_addition_2_amount: formData.custom_addition_2_amount,
            }} />

        </div>}
      </div>

      {event?.id && !producerMode && (
        <>
          <EventPrintDialog
            open={showPrintDialog}
            onOpenChange={setShowPrintDialog}
            event={event}
            eventDishes={eventDishes}
            dishes={dishes}
            categories={categories}
            ingredients={printIngredients}
            ingredientCategories={ingredientCategories}
          />
          <DepartmentPrintDialog
            open={showDeptPrintDialog}
            onOpenChange={setShowDeptPrintDialog}
            event={event}
            eventDishes={eventDishes}
            dishes={dishes}
            categories={allCategories.filter((cat) => cat.event_type === formData.event_type)}
            ingredients={printIngredients}
            ingredientCategories={ingredientCategories}
            specialIngredients={specialIngredients}
            subCategories={subCategories}
          />
        </>
      )}
    </div>);

}