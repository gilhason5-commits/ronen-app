import React, { useState } from 'react';
import { format } from 'date-fns';

import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Printer, Download } from "lucide-react";
import DepartmentPrintPreview from "./DepartmentPrintPreview";
import { eventWastePct, eventWasteFactor, applyWasteToQty, isFridayEvent, FRIDAY_EXTRA_PCT } from "@/lib/foodWaste";
import { firstCourseCut, firstCourseCutLabel } from "@/lib/firstCourseCut";
import { specialIngredientBatchSize } from "@/lib/specialIngredientYield";
import { rowQtyInSystemUnits } from "@/lib/recipeQty";
import { calculateAdultPortions } from "@/lib/dinerCount";
import { explicitDishQty, isExplicitQtyMode, qtyModeLabel } from "@/lib/plannedDishQty";
import { getFixedEventDishes, getFixedItemEventQty } from "@/lib/fixedEventItems";

const DEPARTMENTS = {
  hot_kitchen: 'מטבח חם',
  cold_kitchen: 'מטבח קר',
  pastry: 'קונדיטוריה',
  fish: 'דגים',
  fruits_vegetables: 'פירות וירקות'
};

const MAIN_DEPARTMENTS = ['hot_kitchen', 'cold_kitchen', 'pastry'];
const SUPPORT_DEPARTMENTS = ['fish', 'fruits_vegetables'];

// Map ingredient categories to מדורים (fish, fruits & vegetables)
const CATEGORY_TO_SUPPORT_DEPT = {
  'דגים': 'fish',
  'פירות וירקות': 'fruits_vegetables',
  'ירקות ופירות': 'fruits_vegetables',
  'ירקות': 'fruits_vegetables',
  'פירות': 'fruits_vegetables'
};

const formatNumber = (num) => {
  if (num === 0 || num == null) return '0';
  if (Number.isInteger(num)) return num.toString();
  // Show up to 4 decimal places normally; if a non-zero value is so small it
  // rounds to zero, bump precision so the row doesn't misleadingly read "0".
  for (const decimals of [4, 6, 8]) {
    const factor = Math.pow(10, decimals);
    const rounded = Math.round(num * factor) / factor;
    if (rounded !== 0) {
      return rounded.toFixed(decimals).replace(/\.?0+$/, '');
    }
  }
  return '0';
};

const formatUnit = (unit) => {
  if (!unit) return '';
  const unitLower = unit.toLowerCase();
  if (unitLower === 'kg' || unitLower === 'kilo') return 'ק״ג';
  if (unitLower === 'g' || unitLower === 'gr' || unitLower === 'gram') return 'גרם';
  if (unitLower === 'l' || unitLower === 'liter' || unitLower === 'litre') return 'ליטר';
  if (unitLower === 'ml') return 'מ״ל';
  if (unitLower === 'unit' || unitLower === 'units' || unitLower === 'pcs') return 'יחידות';
  return unit;
};

export default function DepartmentPrintDialog({ 
  open, 
  onOpenChange, 
  event, 
  eventDishes, 
  dishes, 
  categories, 
  ingredients, 
  ingredientCategories,
  specialIngredients = [],
  subCategories = []
}) {
  const [selectedDepartment, setSelectedDepartment] = useState(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewHtml, setPreviewHtml] = useState('');
  const [previewTitle, setPreviewTitle] = useState('');
  const [previewHeaderInfo, setPreviewHeaderInfo] = useState(null);
  const [autoDownloadPdf, setAutoDownloadPdf] = useState(false);

  // Helper to get category display_order for sorting
  const getCategoryOrder = (dish) => {
    const cat = (categories || []).find(c => dish.categories?.includes(c.id));
    return cat?.display_order ?? 999;
  };

  const getCategoryName = (dish) => {
    const cat = (categories || []).find(c => dish.categories?.includes(c.id));
    return cat?.name || '';
  };

  const getCategoryId = (dish) => {
    const cat = (categories || []).find(c => dish.categories?.includes(c.id));
    return cat?.id || '';
  };

  const getSubCategoryOrder = (dish) => {
    if (!dish.sub_category_id) return 999;
    const sc = (subCategories || []).find(s => s.id === dish.sub_category_id);
    return sc?.display_order ?? 999;
  };

  const getSubCategoryName = (dish) => {
    return dish.sub_category_name || '';
  };

  const isFirstCourseDish = (dish) => {
    const dishCategories = (categories || []).filter(cat => dish.categories?.includes(cat.id));
    return dishCategories.some(cat => {
      const name = cat.name.toLowerCase();
      return name.includes('first course') || name.includes('מנה ראשונה') || name.includes('מנות ראשונות');
    });
  };

  // "5 מנות ראשונות" cut — applied live like the event-level reduction.
  const fcCut = firstCourseCut(event, eventDishes, dishes, categories);

  // Fixed per-event items (outside the dish tree) join the sheets like any
  // menu dish: by the dish's department and its ingredients' מדור.
  const fixedDishes = getFixedEventDishes(event?.event_type, dishes, categories);
  const fixedIds = new Set(fixedDishes.map(d => d.id));
  const dishLines = [
    ...(eventDishes || []).filter(ed => !fixedIds.has(ed.dish_id)),
    ...fixedDishes.map(d => ({ dish_id: d.id, isFixedItem: true })),
  ];

  const getEffectivePlannedQty = (eventDish) => {
    // Always calculate from source (guest count × serving % × portion factor),
    // then apply the event-level food reduction (פחת).
    const dish = dishes.find(d => d.id === eventDish.dish_id);
    if (!dish) return 0;
    if (eventDish.isFixedItem) return getFixedItemEventQty(dish, event);
    const explicitQty = explicitDishQty(dish, event);
    if (explicitQty != null) return explicitQty;
    const guestCount = event?.guest_count || 0;
    // Standard dish quantities are planned for guests eating the standard
    // menu — guest_count minus vegans/glatt, who get separate dishes not
    // counted in this tree (e.g. 300 committed, 20 vegan -> plan for 280).
    const dishGuestCount = calculateAdultPortions(event?.guest_count, event?.vegan_count, event?.glatt_count);
    const servingPercentage = dish.serving_percentage ?? 100;
    let baseQty;
    if (dish.preparation_mass_grams && dish.portion_size_grams) {
      const portionsPerPreparation = dish.preparation_mass_grams / dish.portion_size_grams;
      const totalPortionsNeeded = dishGuestCount * (servingPercentage / 100);
      baseQty = Math.ceil(totalPortionsNeeded / portionsPerPreparation);
    } else {
      const portionFactor = (isFirstCourseDish(dish) && event?.event_type !== 'wedding') ? 1/6 : (dish.portion_factor ?? 1);
      const rawQuantity = dishGuestCount * (servingPercentage / 100) * portionFactor;
      baseQty = Math.ceil(rawQuantity);
    }
    return applyWasteToQty(baseQty, event, fcCut.factorOf(eventDish));
  };

  const getIngredientSupportDept = (ingredient) => {
    const catName = ingredient?.ingredient_category_name || ingredient?.category || '';
    for (const [key, dept] of Object.entries(CATEGORY_TO_SUPPORT_DEPT)) {
      if (catName.includes(key)) {
        return dept;
      }
    }
    return null;
  };

  const siHasComponentsInDept = (si, deptKey) =>
    (si.components || []).some(comp => {
      const compIngredient = ingredients.find(i => i.id === comp.ingredient_id);
      return getIngredientSupportDept(compIngredient) === deptKey;
    });

  // A dish goes out to a main department by its own assignment, and to a
  // מדור when one of its ingredients (or sub-dish components) belongs there.
  const dishInDept = (dish, deptKey) => {
    if (MAIN_DEPARTMENTS.includes(deptKey)) return dish.operations_department === deptKey;
    return (dish.ingredients || []).some(ing => {
      const ingredient = ingredients.find(i => i.id === ing.ingredient_id);
      if (getIngredientSupportDept(ingredient) === deptKey) return true;
      const si = specialIngredients.find(s => s.id === ing.ingredient_id);
      return !!si && siHasComponentsInDept(si, deptKey);
    });
  };

  const getDepartmentData = (deptKey) => {
    const isMainDept = MAIN_DEPARTMENTS.includes(deptKey);
    const isSupportDept = SUPPORT_DEPARTMENTS.includes(deptKey);
    
    const deptDishes = [];
    const ingredientTotals = {};

    // Step 1: Collect all special ingredient needs across all dishes in this department
    const specialIngredientNeeds = {}; // specialIngId -> { totalQtyNeeded, batchSize, dishes: [{dishName, qtyNeeded}] }

    // First pass: gather all special ingredient demands
    dishLines.forEach(eventDish => {
      const effectiveQty = getEffectivePlannedQty(eventDish);
      if (!effectiveQty || effectiveQty <= 0) return;
      const dish = dishes.find(d => d.id === eventDish.dish_id);
      if (!dish) return;

      if (!dishInDept(dish, deptKey)) return;

      (dish.ingredients || []).forEach(ing => {
        const si = specialIngredients.find(s => s.id === ing.ingredient_id);
        if (!si) return;
        
        // For support departments, filter special ingredient components to only those relevant to this dept
        const allComponents = si.components || [];
        const filteredComponents = isSupportDept
          ? allComponents.filter(comp => {
              const compIngredient = ingredients.find(i => i.id === comp.ingredient_id);
              return getIngredientSupportDept(compIngredient) === deptKey;
            })
          : allComponents;
        
        // For support departments, skip this special ingredient if none of its components belong to this dept
        if (isSupportDept && filteredComponents.length === 0) return;

        const qtyNeeded = (ing.qty || 0) * effectiveQty;
        if (qtyNeeded <= 0) return;
        if (!specialIngredientNeeds[si.id]) {
          // Batch yield = what the SpecialIngredientDialog displays as
          // "כמות כוללת". Falls back to 1 only if the recipe is truly empty.
          const allComps = si.components || [];
          const batchYield = specialIngredientBatchSize(si, (id) =>
            ingredients.find(i => i.id === id) || specialIngredients.find(s => s.id === id));
          specialIngredientNeeds[si.id] = {
            name: si.name,
            system_unit: si.system_unit,
            batchSize: batchYield,
            components: filteredComponents,
            allComponents: allComps,
            totalQtyNeeded: 0,
            dishes: []
          };
        }
        specialIngredientNeeds[si.id].totalQtyNeeded += qtyNeeded;
        specialIngredientNeeds[si.id].dishes.push({
          dishName: dish.name,
          qtyNeeded,
          operations_department: dish.operations_department
        });
      });
    });

    // Step 2: Calculate batches for each special ingredient (rounded up)
    const specialIngredientBatches = {};
    for (const [siId, siData] of Object.entries(specialIngredientNeeds)) {
      const batches = Math.ceil(siData.totalQtyNeeded / siData.batchSize);
      const totalProduced = batches * siData.batchSize;
      specialIngredientBatches[siId] = {
        ...siData,
        batches,
        totalProduced,
        leftover: totalProduced - siData.totalQtyNeeded
      };
    }

    // Second pass: build dish data
    dishLines.forEach(eventDish => {
      const effectiveQty = getEffectivePlannedQty(eventDish);
      if (!effectiveQty || effectiveQty <= 0) return;
      
      const dish = dishes.find(d => d.id === eventDish.dish_id);
      if (!dish) return;

      if (!dishInDept(dish, deptKey)) return;

      const dishIngredients = [];
      const dishSpecialIngredients = [];
      
      (dish.ingredients || []).forEach(ing => {
        // Check if this is a special ingredient
        const si = specialIngredients.find(s => s.id === ing.ingredient_id);
        if (si) {
          const qtyNeeded = (ing.qty || 0) * effectiveQty;
          if (qtyNeeded <= 0) return;

          // For support departments, expand special ingredient components into individual ingredients
          if (isSupportDept) {
            const siData = specialIngredientBatches[si.id];
            if (!siData) return;
            const filteredComps = (si.components || []).filter(comp => {
              const compIngredient = ingredients.find(i => i.id === comp.ingredient_id);
              return getIngredientSupportDept(compIngredient) === deptKey;
            });
            filteredComps.forEach(comp => {
              const compIngredient = ingredients.find(i => i.id === comp.ingredient_id);
              if (!compIngredient) return;
              const compWastePct = compIngredient.waste_pct || 0;
              // Per-dish consumption: proportional to this dish's SI usage.
              // Full batches are tracked separately (in specialIngredientBatches /
              // the totals section) so leftovers can be used by other dishes.
              const compPerSIUnit = rowQtyInSystemUnits(comp, compIngredient) / (siData.batchSize || 1);
              const rawPerUnit = (ing.qty || 0) * compPerSIUnit;
              const perUnit = rawPerUnit; // net — the kitchen preps after waste; purchasing orders the gross
              const dishCompTotal = perUnit * effectiveQty;

              dishIngredients.push({
                ingredient_id: comp.ingredient_id,
                ingredient_name: `${compIngredient.name} (${si.name})`,
                unit: compIngredient.system_unit || comp.unit,
                qty_per_unit: perUnit,
                total_qty: dishCompTotal,
                waste_pct: compWastePct,
                support_dept: deptKey,
                support_dept_name: DEPARTMENTS[deptKey],
                from_special_ingredient: true
              });
              // Note: ingredientTotals for SI components is computed once after
              // the dish loop, based on full batches needed (see Step 3 below).
            });
          } else {
            // For main departments, show special ingredient as-is
            dishSpecialIngredients.push({
              ingredient_id: si.id,
              ingredient_name: si.name,
              unit: si.system_unit,
              qty_per_unit: ing.qty || 0,
              total_qty: qtyNeeded,
              is_special: true
            });
          }
          return;
        }

        const ingredient = ingredients.find(i => i.id === ing.ingredient_id);
        if (!ingredient) return;

        const supportDept = getIngredientSupportDept(ingredient);
        
        if (isMainDept || (isSupportDept && supportDept === deptKey)) {
          // Shown in the card's unit (a ק״ג row of a יחידה ingredient converts).
          const perUnitQty = rowQtyInSystemUnits(ing, ingredient);
          const rawQtyNeeded = perUnitQty * effectiveQty;
          const wastePct = ingredient.waste_pct || 0;
          const qtyNeeded = rawQtyNeeded; // net — the kitchen preps after waste; purchasing orders the gross
          
          dishIngredients.push({
            ingredient_id: ing.ingredient_id,
            ingredient_name: ingredient.name || ing.ingredient_name,
            unit: ingredient.system_unit || ing.unit,
            qty_per_unit: perUnitQty,
            total_qty: qtyNeeded,
            waste_pct: wastePct,
            support_dept: supportDept,
            support_dept_name: supportDept ? DEPARTMENTS[supportDept] : null
          });

          const key = ing.ingredient_id;
          if (!ingredientTotals[key]) {
            ingredientTotals[key] = {
              ingredient_id: ing.ingredient_id,
              ingredient_name: ingredient.name || ing.ingredient_name,
              unit: ingredient.system_unit || ing.unit,
              total_qty: 0,
              support_dept: supportDept,
              support_dept_name: supportDept ? DEPARTMENTS[supportDept] : null
            };
          }
          ingredientTotals[key].total_qty += qtyNeeded;
        }
      });

      // Build calculation breakdown string. Portion math runs off the
      // guests eating the standard menu (guest_count minus vegans/glatt);
      // the פחת waste bracket still runs off the full committed headcount.
      const guestCount = event?.guest_count || 0;
      const dishGuestCount = calculateAdultPortions(event?.guest_count, event?.vegan_count, event?.glatt_count);
      const servingPct = dish.serving_percentage ?? 100;
      const wPct = eventWastePct(guestCount);
      const friday = isFridayEvent(event);
      const cutFactor = eventDish.isFixedItem ? 1 : fcCut.factorOf(eventDish);
      const tailNotes = [
        wPct > 0 ? `הפחתת כמות לאירוע גדול ${wPct * 100}%` : '',
        friday ? `תוספת יום שישי ${FRIDAY_EXTRA_PCT * 100}%` : '',
        cutFactor !== 1 ? firstCourseCutLabel(fcCut.count) : '',
      ].filter(Boolean).join(', ');
      const wasteTail = tailNotes
        ? ` × ${eventWasteFactor(event, cutFactor)} (${tailNotes}) = ${effectiveQty}`
        : '';
      let calcBreakdown = '';
      if (eventDish.isFixedItem) {
        calcBreakdown = `פריט קבוע, ${qtyModeLabel(dish)} ⇒ ${effectiveQty}`;
      } else if (isExplicitQtyMode(dish)) {
        calcBreakdown = `${qtyModeLabel(dish)} ⇒ ${effectiveQty}`;
      } else if (dish.preparation_mass_grams && dish.portion_size_grams) {
        const portionsPerPrep = dish.preparation_mass_grams / dish.portion_size_grams;
        const totalPortions = dishGuestCount * (servingPct / 100);
        const baseQty = Math.ceil(totalPortions / portionsPerPrep);
        const head = `${dishGuestCount} מבוגרים × ${servingPct}% = ${formatNumber(totalPortions)} מנות ÷ ${formatNumber(portionsPerPrep)} מנות למסה`;
        calcBreakdown = tailNotes ? `${head} = ${baseQty}${wasteTail}` : `${head} = ${effectiveQty}`;
      } else {
        const portionFactor = (isFirstCourseDish(dish) && event?.event_type !== 'wedding') ? 1/6 : (dish.portion_factor ?? 1);
        const raw = dishGuestCount * (servingPct / 100) * portionFactor;
        const baseQty = Math.ceil(raw);
        const factorPart = portionFactor !== 1 ? ` × ${formatNumber(portionFactor)}` : '';
        const head = `${dishGuestCount} מבוגרים × ${servingPct}%${factorPart} = ${formatNumber(raw)}`;
        calcBreakdown = tailNotes ? `${head} ⇒ ${baseQty}${wasteTail}` : `${head} ⇒ ${effectiveQty}`;
      }

      deptDishes.push({
        dish_id: dish.id,
        dish_name: dish.name,
        planned_qty: effectiveQty,
        calcBreakdown,
        ingredients: dishIngredients,
        specialIngredients: dishSpecialIngredients,
        operations_department: dish.operations_department,
        category_id: getCategoryId(dish),
        category_name: getCategoryName(dish),
        category_order: getCategoryOrder(dish),
        sub_category_name: getSubCategoryName(dish),
        sub_category_order: getSubCategoryOrder(dish)
      });
    });

    // Step 3: For support departments, compute SI component totals from full
    // batches (so the dept knows what to PREP/BUY for the actual batches we
    // need to make — leftover batch capacity is available for other dishes).
    if (isSupportDept) {
      Object.entries(specialIngredientBatches).forEach(([siId, siData]) => {
        const filteredComps = (siData.components || []).filter(comp => {
          const compIngredient = ingredients.find(i => i.id === comp.ingredient_id);
          return getIngredientSupportDept(compIngredient) === deptKey;
        });
        filteredComps.forEach(comp => {
          const compIngredient = ingredients.find(i => i.id === comp.ingredient_id);
          if (!compIngredient) return;
          const rawCompQty = rowQtyInSystemUnits(comp, compIngredient) * siData.batches;
          const compWastePct = compIngredient.waste_pct || 0;
          const compQty = rawCompQty; // net
          const key = `${comp.ingredient_id}_si_${siId}`;
          ingredientTotals[key] = {
            ingredient_id: comp.ingredient_id,
            ingredient_name: `${compIngredient.name} (${siData.name})`,
            unit: compIngredient.system_unit || comp.unit,
            total_qty: compQty,
            support_dept: deptKey,
            support_dept_name: DEPARTMENTS[deptKey]
          };
        });
      });
    }

    return {
      dishes: deptDishes,
      ingredientTotals: Object.values(ingredientTotals),
      specialIngredientBatches
    };
  };

  const generatePrintContent = (deptKeys) => {
    const pages = [];
    
    deptKeys.forEach(deptKey => {
      const deptData = getDepartmentData(deptKey);
      if (deptData.dishes.length === 0) return;

      pages.push({
        deptKey,
        deptName: DEPARTMENTS[deptKey],
        ...deptData
      });
    });

    return pages;
  };

  const handlePrint = (deptKeys) => {
    let keysToProcess = Array.isArray(deptKeys) ? deptKeys : [deptKeys];
    
    const pages = generatePrintContent(keysToProcess);
    if (pages.length === 0) return;

    const htmlContent = buildPrintHtml(pages);
    const deptNames = pages.map(p => p.deptName).join(' | ');
    const eventDate = event.event_date ? format(new Date(event.event_date), 'dd/MM/yyyy') : '-';
    const now = new Date();
    const ts = `${now.toLocaleDateString('he-IL')} ${now.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}`;
    
    const isFirstCourseCategory = (name) => {
      if (!name) return false;
      const n = name.toLowerCase();
      return n.includes('first course') || n.includes('מנה ראשונה') || n.includes('מנות ראשונות');
    };
    const hasFirstCourseDishes = pages.some(p => (p.dishes || []).some(d => isFirstCourseCategory(d.category_name)));
    const guestCount = event.guest_count || 0;
    const tableCentersCount = hasFirstCourseDishes ? Math.ceil(guestCount / 6) : null;

    const titleSuffix = tableCentersCount ? ` | ${tableCentersCount} מרכזי שולחן` : '';
    setPreviewTitle(`דוח ${deptNames} | ${event.event_name} | ${eventDate}${titleSuffix}`);
    setPreviewHtml(htmlContent);
    setPreviewHeaderInfo({
      deptName: deptNames,
      eventName: event.event_name,
      eventDate,
      eventTime: event.event_time || '-',
      guestCount,
      tableCentersCount,
      printTimestamp: ts
    });
    setPreviewOpen(true);
  };

  const buildPrintHtml = (pages) => {

    const renderSpecialIngredientsHtml = (siBatchList, label) => {
      const siDishesHtml = siBatchList.map(si => {
        const dishBreakdown = si.dishes.map(d => 
          `${d.dishName}: ${formatNumber(d.qtyNeeded)} ${formatUnit(si.system_unit)}`
        ).join(' | ');

        const comps = si.components || [];
        const compRows = [];
        for (let i = 0; i < comps.length; i += 2) {
          const c1 = comps[i];
          const c2 = comps[i + 1];
          const qtyPerBatch1 = c1.qty || 0;
          const comp1Ingredient = ingredients.find(i => i.id === c1.ingredient_id);
          const comp1WastePct = comp1Ingredient?.waste_pct || 0;
          const totalQty1Raw = qtyPerBatch1 * si.batches;
          const totalQty1 = totalQty1Raw; // net
          
          let rightCells = '<td colspan="3"></td>';
          if (c2) {
            const qtyPerBatch2 = c2.qty || 0;
            const comp2Ingredient = ingredients.find(i => i.id === c2.ingredient_id);
            const comp2WastePct = comp2Ingredient?.waste_pct || 0;
            const totalQty2Raw = qtyPerBatch2 * si.batches;
            const totalQty2 = totalQty2Raw; // net
            rightCells = `
              <td style="padding: 4px 8px; border-bottom: 1px solid #ddd;">
                ${c2.ingredient_name || 'רכיב'}${comp2WastePct > 0 ? `<span style="color: #d32f2f; font-size: 9px; font-weight: bold;"> (פחת ${comp2WastePct}%)</span>` : ''}
              </td>
              <td style="padding: 4px 8px; border-bottom: 1px solid #ddd; text-align: center;">${formatNumber(qtyPerBatch2)} ${formatUnit(c2.unit)}</td>
              <td style="padding: 4px 8px; border-bottom: 1px solid #ddd; text-align: center; font-weight: bold;">${formatNumber(totalQty2)} ${formatUnit(c2.unit)}</td>
            `;
          }

          compRows.push(`
            <tr>
              <td style="padding: 4px 8px; border-bottom: 1px solid #ddd;">
                ${c1.ingredient_name || 'רכיב'}${comp1WastePct > 0 ? `<span style="color: #d32f2f; font-size: 9px; font-weight: bold;"> (פחת ${comp1WastePct}%)</span>` : ''}
              </td>
              <td style="padding: 4px 8px; border-bottom: 1px solid #ddd; text-align: center;">${formatNumber(qtyPerBatch1)} ${formatUnit(c1.unit)}</td>
              <td style="padding: 4px 8px; border-bottom: 1px solid #ddd; text-align: center; font-weight: bold;">${formatNumber(totalQty1)} ${formatUnit(c1.unit)}</td>
              <td style="padding: 4px 8px; border-bottom: 1px solid #ddd; border-right: 3px solid #333; width: 2px;"></td>
              ${rightCells}
            </tr>
          `);
        }

        const leftoverText = si.leftover > 0.001 
          ? ` | עודף: ${formatNumber(si.leftover)} ${formatUnit(si.system_unit)}`
          : '';

        return `
          <div style="margin-bottom: 20px; page-break-inside: avoid;">
            <div style="background-color: #2e7d32; color: white; padding: 8px 12px; font-weight: bold; font-size: 14px; border-radius: 4px;">
              ${si.name} - ${si.batches} מסות (נדרש ${formatNumber(si.totalQtyNeeded)} ${formatUnit(si.system_unit)}, מסה = ${formatNumber(si.batchSize)} ${formatUnit(si.system_unit)}${leftoverText})
            </div>
            <div style="padding: 4px 12px; font-size: 11px; color: #555; background-color: #f1f8e9; border: 1px solid #c8e6c9; border-top: none;">
              ${dishBreakdown}
            </div>
            <table style="width: 100%; border-collapse: collapse; font-size: 12px; margin-top: 0;">
              <thead>
                <tr style="background-color: #f5f5f5;">
                  <th style="padding: 6px 8px; text-align: right; border-bottom: 2px solid #333;">רכיב</th>
                  <th style="padding: 6px 8px; text-align: center; border-bottom: 2px solid #333; width: 80px;">למסה</th>
                  <th style="padding: 6px 8px; text-align: center; border-bottom: 2px solid #333; width: 100px;">סה״כ</th>
                  <th style="border-bottom: 2px solid #333; border-right: 3px solid #333; width: 2px;"></th>
                  <th style="padding: 6px 8px; text-align: right; border-bottom: 2px solid #333;">רכיב</th>
                  <th style="padding: 6px 8px; text-align: center; border-bottom: 2px solid #333; width: 80px;">למסה</th>
                  <th style="padding: 6px 8px; text-align: center; border-bottom: 2px solid #333; width: 100px;">סה״כ</th>
                </tr>
              </thead>
              <tbody>
                ${compRows.join('')}
              </tbody>
            </table>
          </div>
        `;
      }).join('');

      return `
        <div style="margin-top: 15px; border-top: 3px solid #2e7d32; padding-top: 10px;">
          <h3 style="margin: 0 0 10px 0; font-size: 20px; background-color: #2e7d32; color: white; padding: 10px; text-align: center; font-weight: 900; text-decoration: underline; text-underline-offset: 5px;">תת מנות - ${label}</h3>
          ${siDishesHtml}
        </div>
      `;
    };

    const renderDishHtml = (dishData) => {
      const allItems = [
        ...dishData.ingredients.map(ing => {
          const ingData = ingredients.find(i => i.id === ing.ingredient_id);
          const totalCost = (ingData?.price_per_system || 0) * ing.total_qty;
          return { ...ing, is_special: false, _sortCost: totalCost };
        }),
        ...(dishData.specialIngredients || []).map(si => {
          const siData = specialIngredients.find(s => s.id === si.ingredient_id);
          const totalCost = (siData?.price_per_system_unit || siData?.total_cost || 0) * si.total_qty;
          return { ...si, is_special: true, _sortCost: totalCost };
        })
      ].sort((a, b) => b._sortCost - a._sortCost);

      const ingredientRows = [];
      for (let i = 0; i < allItems.length; i += 2) {
        const ing1 = allItems[i];
        const ing2 = allItems[i + 1];

        const renderCell = (ing) => {
          if (!ing) return '<td colspan="3"></td>';
          const bgStyle = ing.is_special ? 'background-color: #f1f8e9;' : '';
          const nameExtra = ing.is_special 
            ? '<span style="color: #2e7d32; font-size: 9px; font-weight: bold;"> (תת מנה)</span>'
            : '';
          const wasteLabel = (ing.waste_pct && ing.waste_pct > 0)
            ? `<span style="color: #d32f2f; font-size: 9px; font-weight: bold;"> (פחת ${ing.waste_pct}%)</span>`
            : '';
          return `
            <td style="padding: 4px 8px; border-bottom: 1px solid #ddd; ${bgStyle}">
              ${ing.ingredient_name}${nameExtra}${wasteLabel}
            </td>
            <td style="padding: 4px 8px; border-bottom: 1px solid #ddd; text-align: center; ${bgStyle}">${formatNumber(ing.qty_per_unit)} ${formatUnit(ing.unit)}</td>
            <td style="padding: 4px 8px; border-bottom: 1px solid #ddd; text-align: center; font-weight: bold; ${bgStyle}">${formatNumber(ing.total_qty)} ${formatUnit(ing.unit)}</td>
          `;
        };
        
        ingredientRows.push(`
          <tr>
            ${renderCell(ing1)}
            <td style="padding: 4px 8px; border-bottom: 1px solid #ddd; border-right: 3px solid #333; width: 2px;"></td>
            ${renderCell(ing2)}
          </tr>
        `);
      }

      return `
        <div style="margin-bottom: 20px; page-break-inside: avoid;">
          <div style="background-color: #e0e0e0; padding: 8px 12px; font-weight: bold; font-size: 14px; border-radius: 4px;">
            ${dishData.dish_name} - ${dishData.planned_qty} מנות
            <span style="font-weight: normal; font-size: 11px; color: #555; margin-right: 10px;">(${dishData.calcBreakdown || ''})</span>
          </div>
          <table style="width: 100%; border-collapse: collapse; font-size: 12px; margin-top: 8px;">
            <thead>
              <tr style="background-color: #f5f5f5;">
                <th style="padding: 6px 8px; text-align: right; border-bottom: 2px solid #333;">רכיב</th>
                <th style="padding: 6px 8px; text-align: center; border-bottom: 2px solid #333; width: 80px;">למנה</th>
                <th style="padding: 6px 8px; text-align: center; border-bottom: 2px solid #333; width: 100px;">סה״כ</th>
                <th style="border-bottom: 2px solid #333; border-right: 3px solid #333; width: 2px;"></th>
                <th style="padding: 6px 8px; text-align: right; border-bottom: 2px solid #333;">רכיב</th>
                <th style="padding: 6px 8px; text-align: center; border-bottom: 2px solid #333; width: 80px;">למנה</th>
                <th style="padding: 6px 8px; text-align: center; border-bottom: 2px solid #333; width: 100px;">סה״כ</th>
              </tr>
            </thead>
            <tbody>
              ${ingredientRows.join('')}
            </tbody>
          </table>
        </div>
      `;
    };

    // Helper to render dishes grouped by category and sub-category
    const renderDishesGrouped = (dishList) => {
      // Sort by category_order then sub_category_order
      const sorted = [...dishList].sort((a, b) => {
        if (a.category_order !== b.category_order) return a.category_order - b.category_order;
        return a.sub_category_order - b.sub_category_order;
      });

      let html = '';
      let lastCatId = null;
      let lastSubCatName = null;

      sorted.forEach(dishData => {
        if (dishData.category_id && dishData.category_id !== lastCatId) {
          lastCatId = dishData.category_id;
          lastSubCatName = null;
          html += `<div style="background-color: #795548; color: white; padding: 12px 16px; font-weight: 900; font-size: 22px; border-radius: 4px; margin-top: 24px; margin-bottom: 4px; text-decoration: underline; text-underline-offset: 6px; page-break-after: avoid;">${dishData.category_name}</div>`;
        }
        if (dishData.sub_category_name && dishData.sub_category_name !== lastSubCatName) {
          lastSubCatName = dishData.sub_category_name;
          html += `<div style="background-color: #a1887f; color: white; padding: 10px 16px; font-weight: 900; font-size: 19px; border-radius: 3px; margin-top: 12px; margin-bottom: 6px; margin-right: 15px; text-decoration: underline; text-underline-offset: 5px; page-break-after: avoid;">${dishData.sub_category_name}</div>`;
        }
        html += renderDishHtml(dishData);
      });

      return html;
    };

    const pagesHtml = pages.map((page, pageIndex) => {
      let dishesHtml = renderDishesGrouped(page.dishes);

      // Create two-column totals (only for non-main departments)
      const showIngredientSummary = !MAIN_DEPARTMENTS.includes(page.deptKey);
      
      let totalsSectionHtml = '';
      if (showIngredientSummary) {
        const totalRows = [];
        for (let i = 0; i < page.ingredientTotals.length; i += 2) {
          const ing1 = page.ingredientTotals[i];
          const ing2 = page.ingredientTotals[i + 1];
          
          totalRows.push(`
            <tr>
              <td style="padding: 6px 8px; border-bottom: 1px solid #ddd;">
                ${ing1.ingredient_name}
              </td>
              <td style="padding: 6px 8px; border-bottom: 1px solid #ddd; text-align: left; font-weight: bold;">${formatNumber(ing1.total_qty)} ${formatUnit(ing1.unit)}</td>
              <td style="border-bottom: 1px solid #ddd; border-right: 3px solid #333; width: 2px;"></td>
              ${ing2 ? `
                <td style="padding: 6px 8px; border-bottom: 1px solid #ddd;">
                  ${ing2.ingredient_name}
                </td>
                <td style="padding: 6px 8px; border-bottom: 1px solid #ddd; text-align: left; font-weight: bold;">${formatNumber(ing2.total_qty)} ${formatUnit(ing2.unit)}</td>
              ` : '<td colspan="2"></td>'}
            </tr>
          `);
        }
        
        totalsSectionHtml = `
          <div style="margin-top: 30px; border-top: 3px solid #333; padding-top: 20px;">
            <h3 style="margin: 0 0 15px 0; font-size: 22px; background-color: #333; color: white; padding: 12px; text-align: center; font-weight: 900; text-decoration: underline; text-underline-offset: 6px;">סיכום רכיבים - ${page.deptName}</h3>
            <table style="width: 100%; border-collapse: collapse; font-size: 12px;">
              <thead>
                <tr style="background-color: #f0f0f0;">
                  <th style="padding: 8px; text-align: right; border-bottom: 2px solid #333;">רכיב</th>
                  <th style="padding: 8px; text-align: left; border-bottom: 2px solid #333; width: 120px;">כמות כוללת</th>
                  <th style="border-bottom: 2px solid #333; border-right: 3px solid #333; width: 2px;"></th>
                  <th style="padding: 8px; text-align: right; border-bottom: 2px solid #333;">רכיב</th>
                  <th style="padding: 8px; text-align: left; border-bottom: 2px solid #333; width: 120px;">כמות כוללת</th>
                </tr>
              </thead>
              <tbody>
                ${totalRows.join('')}
              </tbody>
            </table>
          </div>
        `;
      }

      let specialSummaryHtml = '';
      const siBatches = Object.values(page.specialIngredientBatches || {});
      if (siBatches.length > 0) {
        specialSummaryHtml = renderSpecialIngredientsHtml(siBatches, page.deptName);
      }

      return `
        <div style="${pageIndex > 0 ? 'page-break-before: always;' : ''}">
          ${dishesHtml}

          ${totalsSectionHtml}

          ${specialSummaryHtml}
        </div>
      `;
    }).join('');

    return `
      <div class="report-content">
        ${pagesHtml}
      </div>
    `;
  };

  if (!event) return null;

  const allDepartments = [...MAIN_DEPARTMENTS, ...SUPPORT_DEPARTMENTS];

  // Dishes and fixed items that reach no sheet: no department on the dish
  // and no ingredient in a מדור. Listed so they are not silently dropped.
  const unassigned = dishLines
    .map(line => {
      const dish = dishes.find(d => d.id === line.dish_id);
      const qty = dish ? getEffectivePlannedQty(line) : 0;
      return dish && qty > 0 && !allDepartments.some(k => dishInDept(dish, k))
        ? { id: dish.id, name: dish.name, qty, isFixedItem: !!line.isFixedItem }
        : null;
    })
    .filter(Boolean);

  const eventHasFirstCourse = (eventDishes || []).some(ed => {
    const d = dishes.find(x => x.id === ed.dish_id);
    return d && isFirstCourseDish(d);
  });
  const tableCentersCount = eventHasFirstCourse ? Math.ceil((event.guest_count || 0) / 6) : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md max-h-[85vh] overflow-y-auto" dir="rtl">
        <DialogHeader>
          <DialogTitle className="text-xl">הדפסת דוחות מחלקות</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="text-sm text-stone-600 mb-4">
            <strong>{event.event_name}</strong> | {event.event_date ? format(new Date(event.event_date), 'dd/MM/yyyy') : '-'} | {event.total_guests ?? event.guest_count ?? 0} אורחים | {event.guest_count} מבוגרים להתחייבות{tableCentersCount ? ` | ${tableCentersCount} מרכזי שולחן` : ''}
          </div>

          <div className="space-y-2">
            <h4 className="font-semibold text-stone-700">מחלקות תפעול ראשיות:</h4>
            <div className="grid grid-cols-1 gap-2">
              {MAIN_DEPARTMENTS.map(deptKey => {
                const deptData = getDepartmentData(deptKey);
                const hasDishes = deptData.dishes.length > 0;
                return (
                  <Button
                    key={deptKey}
                    variant="outline"
                    className={`justify-start ${!hasDishes ? 'opacity-50' : ''}`}
                    onClick={() => handlePrint(deptKey)}
                    disabled={!hasDishes}
                  >
                    <Printer className="w-4 h-4 ml-2" />
                    {DEPARTMENTS[deptKey]}
                    {!hasDishes && <span className="text-xs text-stone-400 mr-2">(אין מנות)</span>}
                  </Button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <h4 className="font-semibold text-stone-700">מדורים:</h4>
            <div className="grid grid-cols-1 gap-2">
              {SUPPORT_DEPARTMENTS.map(deptKey => {
                const deptData = getDepartmentData(deptKey);
                const hasDishes = deptData.dishes.length > 0;
                return (
                  <Button
                    key={deptKey}
                    variant="outline"
                    className={`justify-start ${!hasDishes ? 'opacity-50' : ''}`}
                    onClick={() => handlePrint(deptKey)}
                    disabled={!hasDishes}
                  >
                    <Printer className="w-4 h-4 ml-2" />
                    {DEPARTMENTS[deptKey]}
                    {!hasDishes && <span className="text-xs text-stone-400 mr-2">(אין רכיבים)</span>}
                  </Button>
                );
              })}
            </div>
          </div>

          {unassigned.length > 0 && (
            <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50 p-3">
              <h4 className="font-semibold text-amber-900">ללא שיוך, לא יוצאים לביצוע:</h4>
              <ul className="space-y-1 text-sm text-stone-800">
                {unassigned.map(item => (
                  <li key={item.id} className="flex items-center justify-between gap-3">
                    <span className="truncate">
                      {item.name}
                      {item.isFixedItem && <span className="text-xs text-stone-500 mr-2">פריט קבוע</span>}
                    </span>
                    <span className="shrink-0 text-stone-600">כמות: {formatNumber(item.qty)}</span>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-stone-600">
                כדי שייצאו לביצוע: לשייך את המנה למחלקה, או רכיב שלה למדור
              </p>
            </div>
          )}

          <div className="border-t pt-4 space-y-2">
            <Button
              className="w-full bg-emerald-600 hover:bg-emerald-700"
              onClick={() => handlePrint(allDepartments)}
            >
              <Printer className="w-4 h-4 ml-2" />
              הדפס את כל המחלקות
            </Button>
            <Button
              className="w-full"
              variant="outline"
              onClick={() => {
                setAutoDownloadPdf(true);
                handlePrint(allDepartments);
              }}
            >
              <Download className="w-4 h-4 ml-2" />
              הורד PDF אחד - כל המחלקות
            </Button>
          </div>
        </div>
      </DialogContent>

      <DepartmentPrintPreview
        open={previewOpen}
        onOpenChange={(v) => {
          setPreviewOpen(v);
          if (!v) setAutoDownloadPdf(false);
        }}
        htmlContent={previewHtml}
        title={previewTitle}
        headerInfo={previewHeaderInfo}
        autoDownload={autoDownloadPdf}
        onAutoDownloadHandled={() => setAutoDownloadPdf(false)}
      />
    </Dialog>
  );
}