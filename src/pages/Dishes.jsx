import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Plus, Search, Printer } from "lucide-react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import DishesList from "../components/dishes/DishesList";
import DishDialog from "../components/dishes/DishDialog";
import CategoryDialog from "../components/dishes/CategoryDialog";
import SubCategoryDialog from "../components/dishes/SubCategoryDialog";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useMenus, createMenu, MENUS_QUERY_KEY } from "@/lib/menus";

export default function Dishes() {
  const [showDishDialog, setShowDishDialog] = useState(false);
  const [showCategoryDialog, setShowCategoryDialog] = useState(false);
  const [showSubCategoryDialog, setShowSubCategoryDialog] = useState(false);
  const [selectedDish, setSelectedDish] = useState(null);
  const [selectedCategory, setSelectedCategory] = useState(null);
  const [selectedSubCategory, setSelectedSubCategory] = useState(null);
  const [subCategoryParentId, setSubCategoryParentId] = useState(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [filterGroup, setFilterGroup] = useState("food");
  const [filterCategory, setFilterCategory] = useState("all");
  const [filterSubCategory, setFilterSubCategory] = useState("all");
  const [expandedCategoryId, setExpandedCategoryId] = useState(null);
  const [eventTypeFilter, setEventTypeFilter] = useState("serving");
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [newMenuName, setNewMenuName] = useState("");
  const queryClient = useQueryClient();
  const menus = useMenus();

  const addMenu = useMutation({
    mutationFn: (name) => createMenu(name),
    onSuccess: async (id) => {
      await queryClient.invalidateQueries({ queryKey: MENUS_QUERY_KEY });
      setEventTypeFilter(id);
      setNewMenuOpen(false);
      setNewMenuName("");
      toast.success("התפריט נוסף");
    },
    onError: (e) => toast.error("הוספת התפריט נכשלה: " + e.message),
  });
  const submitNewMenu = () => {
    const name = newMenuName.trim();
    if (!name || addMenu.isPending) return;
    if (menus.some((m) => m.label === name)) {
      toast.error("כבר יש תפריט בשם הזה");
      return;
    }
    addMenu.mutate(name);
  };
  
  // Check URL params for edit mode
  const urlParams = new URLSearchParams(window.location.search);
  const editDishId = urlParams.get('edit');

  const { data: allDishes = [], isLoading } = useQuery({
    queryKey: ['dishes'],
    queryFn: () => base44.entities.Dish.list(),
  });

  // Filter dishes by event type; manual order (arrows) first, then by name
  // for dishes never moved (display_order null).
  const dishes = allDishes
    .filter(dish => dish.event_type === eventTypeFilter)
    .sort((a, b) => {
      const ao = a.display_order ?? Infinity;
      const bo = b.display_order ?? Infinity;
      if (ao !== bo) return ao - bo;
      return (a.name || '').localeCompare(b.name || '', 'he');
    });

  const { data: ingredients = [] } = useQuery({
    queryKey: ['ingredients'],
    queryFn: () => base44.entities.Ingredient.list(),
  });

  const { data: specialIngredients = [] } = useQuery({
    queryKey: ['specialIngredients'],
    queryFn: () => base44.entities.SpecialIngredient.list(),
  });

  const { data: allCategories = [] } = useQuery({
    queryKey: ['categories'],
    queryFn: () => base44.entities.Category.list('display_order'),
  });

  const { data: suppliers = [] } = useQuery({
    queryKey: ['suppliers'],
    queryFn: () => base44.entities.Supplier.list(),
  });

  const { data: ingredientCategories = [] } = useQuery({
    queryKey: ['ingredientCategories'],
    queryFn: () => base44.entities.Ingredient_Category.list('display_order'),
  });

  const { data: allSubCategories = [] } = useQuery({
    queryKey: ['subCategories'],
    queryFn: () => base44.entities.SubCategory.list('display_order'),
  });

  // Filter categories by event type, then by the top-level group (אוכל/שתייה/מתכלים)
  const categoriesForEventType = allCategories.filter(cat => cat.event_type === eventTypeFilter);
  const categories = categoriesForEventType.filter(cat => (cat.group_type || 'food') === filterGroup);
  const subCategories = allSubCategories.filter(sc => sc.event_type === eventTypeFilter);

  const GROUP_LABELS = { food: 'אוכל', drink: 'שתייה', consumables: 'מתכלים', general: 'כלליות' };

  // Auto-open edit dialog if edit param exists
  useEffect(() => {
    if (editDishId && allDishes.length > 0) {
      const dishToEdit = allDishes.find(d => d.id === editDishId);
      if (dishToEdit) {
        setEventTypeFilter(dishToEdit.event_type || 'serving');
        setSelectedDish(dishToEdit);
        setShowDishDialog(true);
      }
    }
  }, [editDishId, allDishes]);

  const deleteCategoryMutation = useMutation({
    mutationFn: (categoryId) => base44.entities.Category.delete(categoryId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['categories'] });
      toast.success('הקטגוריה נמחקה');
    },
    onError: () => {
      toast.error('מחיקת הקטגוריה נכשלה');
    }
  });

  const deleteSubCategoryMutation = useMutation({
    mutationFn: (subCategoryId) => base44.entities.SubCategory.delete(subCategoryId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['subCategories'] });
      toast.success('תת הקטגוריה נמחקה');
    },
    onError: () => {
      toast.error('מחיקת תת הקטגוריה נכשלה');
    }
  });

  const categoryIdsInGroup = categories.map(cat => cat.id);

  // Up/down arrows: swap the dish past its neighbour in the visible list,
  // then renumber the whole event-type list so the order is total and
  // stable. Only rows whose position changed are written.
  const [moving, setMoving] = useState(false);
  const handleMoveDish = async (dish, dir) => {
    const visibleIdx = filteredDishes.findIndex(d => d.id === dish.id);
    const neighbour = filteredDishes[visibleIdx + dir];
    if (!neighbour) return;
    const order = dishes.filter(d => d.id !== dish.id);
    const at = order.findIndex(d => d.id === neighbour.id);
    order.splice(dir > 0 ? at + 1 : at, 0, dish);
    const changed = order
      .map((d, i) => ({ d, i }))
      .filter(({ d, i }) => d.display_order !== i);
    if (changed.length === 0) return;
    const newOrder = new Map(changed.map(({ d, i }) => [d.id, i]));
    queryClient.setQueryData(['dishes'], (old = []) =>
      old.map(d => (newOrder.has(d.id) ? { ...d, display_order: newOrder.get(d.id) } : d))
    );
    setMoving(true);
    try {
      await Promise.all(changed.map(({ d, i }) => base44.entities.Dish.update(d.id, { display_order: i })));
    } catch (e) {
      toast.error('שמירת סדר המנות נכשלה');
    } finally {
      await queryClient.invalidateQueries({ queryKey: ['dishes'] });
      setMoving(false);
    }
  };

  const filteredDishes = dishes.filter(dish => {
    const matchesSearch = dish.name?.toLowerCase().includes(searchTerm.toLowerCase());
    let matchesCategory = false;
    if (filterCategory === "no_ingredients") {
      matchesCategory = !dish.ingredients || dish.ingredients.length === 0;
    } else if (filterCategory === "all") {
      // "הכל" means every dish in the selected group (אוכל/שתייה/מתכלים).
      // A dish with no category at all can't be excluded from a group it
      // was never assigned to — keep it visible under the food group (the
      // default/original group every dish belonged to before groups existed).
      const hasNoCategory = !dish.categories || dish.categories.length === 0;
      matchesCategory = hasNoCategory
        ? filterGroup === "food"
        : dish.categories.some(catId => categoryIdsInGroup.includes(catId));
    } else {
      matchesCategory = dish.categories?.includes(filterCategory);
      if (matchesCategory && filterSubCategory !== "all") {
        matchesCategory = dish.sub_category_id === filterSubCategory;
      }
    }
    return matchesSearch && matchesCategory;
  });

  const handleCreateDish = () => {
    setSelectedDish(null);
    setShowDishDialog(true);
  };

  const handleEditDish = (dish) => {
    setSelectedDish(dish);
    setShowDishDialog(true);
  };

  const handleCreateCategory = () => {
    setSelectedCategory(null);
    setShowCategoryDialog(true);
  };

  const handleEditCategory = (category) => {
    setSelectedCategory(category);
    setShowCategoryDialog(true);
  };

  const handleDeleteCategory = (categoryId, categoryName) => {
    if (confirm(`למחוק קטגוריה "${categoryName}"? זה לא ימחק מנות, רק את הקטגוריה.`)) {
      deleteCategoryMutation.mutate(categoryId);
    }
  };

  const handleSelectCategory = (categoryId) => {
    setFilterCategory(categoryId);
    setFilterSubCategory("all");
    setExpandedCategoryId(categoryId);
  };

  const handleSelectGroup = (group) => {
    setFilterGroup(group);
    setFilterCategory("all");
    setFilterSubCategory("all");
    setExpandedCategoryId(null);
  };

  const handleSelectBuiltIn = (filterValue) => {
    setFilterCategory(filterValue);
    setFilterSubCategory("all");
    setExpandedCategoryId(null);
  };

  const handleCreateSubCategory = (categoryId) => {
    setSelectedSubCategory(null);
    setSubCategoryParentId(categoryId);
    setShowSubCategoryDialog(true);
  };

  const handleEditSubCategory = (subCategory) => {
    setSelectedSubCategory(subCategory);
    setSubCategoryParentId(subCategory.category_id);
    setShowSubCategoryDialog(true);
  };

  const handleDeleteSubCategory = (subCategoryId, subCategoryName) => {
    if (confirm(`למחוק תת קטגוריה "${subCategoryName}"? זה לא ימחק מנות, רק את תת הקטגוריה.`)) {
      if (filterSubCategory === subCategoryId) setFilterSubCategory("all");
      deleteSubCategoryMutation.mutate(subCategoryId);
    }
  };

  const handlePrint = () => {
    // Names typed by users go into raw HTML here, so escape them
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const eventTypeName = esc(menus.find((m) => m.value === eventTypeFilter)?.label || '');
    
    // Group dishes by category
    const dishesByCategory = categories.map(category => ({
      category,
      dishes: dishes.filter(dish => dish.categories?.includes(category.id))
    })).filter(group => group.dishes.length > 0);
    
    // Dishes without category
    const dishesWithoutCategory = dishes.filter(dish => 
      !dish.categories || dish.categories.length === 0
    );
    
    // Build print content
    let printHTML = `
      <html dir="rtl">
        <head>
          <title>מנות ותפריטים - ${eventTypeName}</title>
          <style>
            body { font-family: Arial, sans-serif; padding: 20px; }
            h1 { color: #1c1917; margin-bottom: 10px; }
            h2 { color: #059669; margin-top: 30px; margin-bottom: 15px; border-bottom: 2px solid #059669; padding-bottom: 5px; font-size: 24px; font-weight: 900; text-decoration: underline; text-underline-offset: 6px; }
            .dish { margin-bottom: 15px; padding: 10px; border: 1px solid #e7e5e4; border-radius: 5px; }
            .dish-name { font-weight: bold; font-size: 16px; margin-bottom: 5px; }
            .dish-cost { color: #059669; font-weight: bold; }
            .dish-description { color: #57534e; font-size: 14px; margin-top: 5px; }
            .date { color: #78716c; font-size: 14px; margin-bottom: 20px; }
          </style>
        </head>
        <body>
          <h1>מנות ותפריטים - ${eventTypeName}</h1>
          <div class="date">תאריך: ${new Date().toLocaleDateString('he-IL')}</div>
    `;
    
    dishesByCategory.forEach(({ category, dishes: categoryDishes }) => {
      printHTML += `<h2>${esc(category.name)}</h2>`;
      categoryDishes.forEach(dish => {
        printHTML += `
          <div class="dish">
            <div class="dish-name">${esc(dish.name)}</div>
            <div class="dish-cost">עלות: ₪${(dish.unit_cost || 0).toFixed(2)}</div>
            ${dish.description ? `<div class="dish-description">${esc(dish.description)}</div>` : ''}
          </div>
        `;
      });
    });
    
    if (dishesWithoutCategory.length > 0) {
      printHTML += `<h2>ללא קטגוריה</h2>`;
      dishesWithoutCategory.forEach(dish => {
        printHTML += `
          <div class="dish">
            <div class="dish-name">${esc(dish.name)}</div>
            <div class="dish-cost">עלות: ₪${(dish.unit_cost || 0).toFixed(2)}</div>
            ${dish.description ? `<div class="dish-description">${esc(dish.description)}</div>` : ''}
          </div>
        `;
      });
    }
    
    printHTML += `
        </body>
      </html>
    `;
    
    const printWindow = window.open('', '', 'width=800,height=600');
    printWindow.document.write(printHTML);
    printWindow.document.close();
    printWindow.focus();
    printWindow.print();
    printWindow.close();
  };

  return (
    <div className="p-6 lg:p-8 space-y-6">
      <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
        <div>
          <h1 className="text-3xl font-bold text-stone-900">מנות ותפריטים</h1>
          <p className="text-stone-500 mt-1">הגדרת מנות עם מנות, בזבוז וקטגוריות</p>
        </div>
        <div className="flex gap-2">
          <Tabs value={eventTypeFilter} onValueChange={setEventTypeFilter}>
            <TabsList>
              {menus.map((m) => (
                <TabsTrigger key={m.value} value={m.value}>{m.label}</TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          <Button
            variant="outline"
            size="icon"
            onClick={() => setNewMenuOpen(true)}
            className="print:hidden"
            title="תפריט חדש"
          >
            <Plus className="w-4 h-4" />
          </Button>
          <Button 
            variant="outline"
            onClick={handlePrint}
            className="print:hidden"
          >
            <Printer className="w-4 h-4 mr-2" />
            הדפסה
          </Button>
          <Button 
            onClick={handleCreateDish}
            className="bg-emerald-600 hover:bg-emerald-700"
          >
            <Plus className="w-4 h-4 mr-2" />
            מנה חדשה
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {Object.entries(GROUP_LABELS).map(([group, label]) => (
          <button
            key={group}
            onClick={() => handleSelectGroup(group)}
            className={`px-4 py-2 rounded-lg border transition-colors text-sm font-bold ${
              filterGroup === group
                ? "bg-stone-900 text-white border-stone-900"
                : "bg-white border-stone-300 hover:bg-stone-50"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <Card className="border-stone-200">
          <CardHeader className="border-b border-stone-200 p-4">
            <CardTitle className="text-sm font-medium">קטגוריות {GROUP_LABELS[filterGroup]}</CardTitle>
          </CardHeader>
          <CardContent className="p-4">
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => handleSelectBuiltIn("all")}
                className={`px-3 py-2 rounded-lg border transition-colors text-sm font-medium ${
                  filterCategory === "all"
                    ? "bg-emerald-600 text-white border-emerald-600"
                    : "bg-stone-50 border-stone-200 hover:bg-stone-100"
                }`}
              >
                הכל
              </button>
              <button
                onClick={() => handleSelectBuiltIn("no_ingredients")}
                className={`px-3 py-2 rounded-lg border transition-colors text-sm font-medium ${
                  filterCategory === "no_ingredients"
                    ? "bg-emerald-600 text-white border-emerald-600"
                    : "bg-stone-50 border-stone-200 hover:bg-stone-100"
                }`}
              >
                ללא רכיבים
              </button>
              {categories.map(category => (
                <div key={category.id} className="relative group">
                  <button
                    onClick={() => handleSelectCategory(category.id)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      handleEditCategory(category);
                    }}
                    onDoubleClick={() => handleEditCategory(category)}
                    className={`px-3 py-2 rounded-lg border transition-colors text-sm font-medium ${
                      filterCategory === category.id
                        ? "bg-emerald-600 text-white border-emerald-600"
                        : "bg-stone-50 border-stone-200 hover:bg-stone-100"
                    }`}
                  >
                    {category.name}
                  </button>
                  <button
                    onClick={() => handleDeleteCategory(category.id, category.name)}
                    className="absolute -top-2 -right-2 w-5 h-5 bg-red-500 text-white rounded-full opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-xs"
                  >
                    ×
                  </button>
                </div>
              ))}
              <Button
                variant="outline"
                size="sm"
                onClick={handleCreateCategory}
              >
                <Plus className="w-3 h-3 mr-2" />
                קטגוריה חדשה
              </Button>
            </div>

            {expandedCategoryId && (
              <div className="flex flex-wrap gap-2 mt-3 pt-3 border-t border-stone-100 pr-4">
                <button
                  onClick={() => setFilterSubCategory("all")}
                  className={`px-2.5 py-1.5 rounded-lg border transition-colors text-xs font-medium ${
                    filterSubCategory === "all"
                      ? "bg-emerald-500 text-white border-emerald-500"
                      : "bg-white border-stone-200 hover:bg-stone-100 text-stone-600"
                  }`}
                >
                  כל תתי הקטגוריה
                </button>
                {subCategories.filter(sc => sc.category_id === expandedCategoryId).map(sub => (
                  <div key={sub.id} className="relative group">
                    <button
                      onClick={() => setFilterSubCategory(sub.id)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        handleEditSubCategory(sub);
                      }}
                      onDoubleClick={() => handleEditSubCategory(sub)}
                      className={`px-2.5 py-1.5 rounded-lg border transition-colors text-xs font-medium ${
                        filterSubCategory === sub.id
                          ? "bg-emerald-500 text-white border-emerald-500"
                          : "bg-white border-stone-200 hover:bg-stone-100 text-stone-600"
                      }`}
                    >
                      {sub.name}
                    </button>
                    <button
                      onClick={() => handleDeleteSubCategory(sub.id, sub.name)}
                      className="absolute -top-2 -right-2 w-4 h-4 bg-red-500 text-white rounded-full opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-[10px]"
                    >
                      ×
                    </button>
                  </div>
                ))}
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => handleCreateSubCategory(expandedCategoryId)}
                >
                  <Plus className="w-3 h-3 mr-1" />
                  תת קטגוריה חדשה
                </Button>
              </div>
            )}
          </CardContent>
        </Card>

      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-stone-400" />
        <Input
          placeholder="חיפוש מנות..."
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          className="pl-10"
        />
      </div>

      <DishesList 
        dishes={filteredDishes}
        isLoading={isLoading}
        onEdit={handleEditDish}
        onMove={handleMoveDish}
        moving={moving}
        categories={categories}
        ingredients={ingredients}
        specialIngredients={specialIngredients}
        allCategories={allCategories}
        allSubCategories={allSubCategories}
      />

      {showDishDialog && (
        <DishDialog
          dish={selectedDish}
          eventType={eventTypeFilter}
          ingredients={ingredients}
          specialIngredients={specialIngredients}
          categories={categories}
          subCategories={subCategories}
          suppliers={suppliers}
          ingredientCategories={ingredientCategories}
          open={showDishDialog}
          onClose={() => setShowDishDialog(false)}
        />
      )}

      {showCategoryDialog && (
        <CategoryDialog
          category={selectedCategory}
          eventType={eventTypeFilter}
          groupType={filterGroup}
          open={showCategoryDialog}
          onClose={() => setShowCategoryDialog(false)}
        />
      )}

      {showSubCategoryDialog && (
        <SubCategoryDialog
          subCategory={selectedSubCategory}
          categoryId={subCategoryParentId}
          eventType={eventTypeFilter}
          open={showSubCategoryDialog}
          onClose={() => setShowSubCategoryDialog(false)}
        />
      )}

      <Dialog open={newMenuOpen} onOpenChange={(o) => { setNewMenuOpen(o); if (!o) setNewMenuName(""); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>תפריט חדש</DialogTitle>
          </DialogHeader>
          <Input
            autoFocus
            placeholder="שם התפריט"
            value={newMenuName}
            onChange={(e) => setNewMenuName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") submitNewMenu(); }}
          />
          <DialogFooter>
            <Button
              onClick={submitNewMenu}
              disabled={!newMenuName.trim() || addMenu.isPending}
              className="bg-emerald-600 hover:bg-emerald-700"
            >
              הוסף תפריט
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}