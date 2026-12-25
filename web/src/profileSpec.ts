// Опис анкети об'єкта для форми (FR-PRP-8). Значення — як у domain/property_profile.py.
// Підписи: pf_<поле>, pf_<поле>__<значення>, pf_section_<розділ> у locales/uk.json.
// Анкета не фінальна: нове поле = рядок тут + поле в PropertyDetails на бекенді.

export type FieldSpec =
  | { key: string; kind: "choice"; options: string[] }
  | { key: string; kind: "multi"; options: string[] }
  | { key: string; kind: "bool" }
  | ({ key: string; kind: "int"; min: number; max: number } & NumberExtras)
  | ({ key: string; kind: "decimal"; min: number; max: number } & NumberExtras)
  /** optional — можна пропустити: не входить у «скільки відповідей» (як на бекенді). */
  | { key: string; kind: "text"; max: number; optional?: boolean };

/** Для чисел: group — сусідні поля з однією групою питаємо на одному кроці (площі, комуналка);
 *  unit — ключ одиниці в uk.json, показується в полі й у відповіді (м², ₴/міс);
 *  short — короткий підпис поля під спільним заголовком групи («Влітку»). */
type NumberExtras = { group?: string; unit?: string; short?: string };

/** Групи зі спільним заголовком на кроці: одне питання, кілька полів під ним. */
export const GROUP_TITLE: Record<string, string> = { utilities: "pf_group_utilities" };

export type SectionSpec = { key: string; fields: FieldSpec[] };

export const PROFILE_SECTIONS: SectionSpec[] = [
  {
    key: "utilities",
    fields: [
      { key: "heating", kind: "choice", options: ["central", "building_boiler", "individual_gas", "individual_electric", "other"] },
      // Спершу літо, потім зима — як людина згадує рахунки (Олег, 2026-12-14).
      {
        key: "utilities_summer_uah",
        kind: "int",
        min: 0,
        max: 100000,
        group: "utilities",
        unit: "pf_per_month",
        short: "pf_summer",
      },
      {
        key: "utilities_winter_uah",
        kind: "int",
        min: 0,
        max: 100000,
        group: "utilities",
        unit: "pf_per_month",
        short: "pf_winter",
      },
      { key: "meters", kind: "multi", options: ["electricity", "water", "gas", "heat"] },
    ],
  },
  {
    key: "blackout",
    fields: [{ key: "blackout", kind: "text", max: 1000, optional: true }],
  },
  {
    key: "building",
    fields: [
      { key: "shelter", kind: "choice", options: ["none", "basement", "underground_parking", "dedicated", "nearby"] },
      {
        key: "building_type",
        kind: "choice",
        // Чотири епохи замість дрібних серій (ADR 0026): орендарю важить, що з них випливає.
        options: ["old", "soviet", "new_build", "private_house"],
      },
      { key: "parking", kind: "choice", options: ["none", "street", "yard", "underground", "garage"] },
      {
        key: "building_features",
        kind: "multi",
        options: ["elevator", "closed_territory", "video_surveillance", "concierge", "playground", "bicycle_storage", "intercom"],
      },
    ],
  },
  {
    key: "apartment",
    fields: [
      { key: "repair", kind: "choice", options: ["designer", "euro", "cosmetic", "livable", "needs_repair"] },
      { key: "layout", kind: "choice", options: ["separate", "adjacent", "studio"] },
      { key: "bathroom", kind: "choice", options: ["separate", "combined", "several"] },
      { key: "area_kitchen", kind: "decimal", min: 1, max: 200, group: "areas", unit: "pf_unit_m2" },
      { key: "balconies", kind: "int", min: 0, max: 6 },
      { key: "windows_view", kind: "choice", options: ["yard", "street", "both"] },
      { key: "first_rental", kind: "bool" },
    ],
  },
  {
    key: "equipment",
    fields: [
      { key: "furnishing", kind: "choice", options: ["none", "partial", "full"] },
      // Плита й інтернет — про зручність життя, а не про рахунки: тут, а не в «Опаленні й комунальних».
      { key: "stove", kind: "choice", options: ["gas", "electric", "induction"] },
      { key: "internet", kind: "choice", options: ["none", "cable", "fiber", "mobile"] },
      {
        key: "appliances",
        kind: "multi",
        options: ["fridge", "washing_machine", "dryer", "dishwasher", "oven", "microwave", "hob", "hood", "kettle", "coffee_machine", "tv", "vacuum", "iron"],
      },
    ],
  },
  {
    key: "comfort",
    fields: [
      {
        key: "comfort",
        kind: "multi",
        options: ["heating_boiler", "water_heater", "gas_water_heater", "towel_warmer", "fireplace", "air_conditioner", "floor_heating", "water_filter", "bathtub", "shower", "wardrobe_room", "storage_room", "workspace", "mosquito_nets", "security_door", "alarm"],
      },
      { key: "accessibility", kind: "multi", options: ["step_free_entrance", "wide_doors", "step_free_shower", "grab_bars", "step_free_shelter"] },
    ],
  },
  {
    key: "rules",
    fields: [
      // «Лише котів» лишилось тільки в старих договорах (ADR 0042).
      { key: "pets", kind: "choice", options: ["no", "small_dogs", "any", "discuss"] },
      { key: "children", kind: "choice", options: ["yes", "no", "discuss"] },
      { key: "max_occupants", kind: "int", min: 1, max: 20 },
      { key: "residence_registration", kind: "bool" },
    ],
  },
  {
    key: "about",
    fields: [{ key: "description", kind: "text", max: 3000 }],
  },
];

/** Правила проживання питаємо в умовах оренди (ADR 0033); в оголошенні вони — поруч з анкетою. */
export const RULE_FIELDS: FieldSpec[] = PROFILE_SECTIONS.find((s) => s.key === "rules")?.fields ?? [];

/** Розділи самої анкети. */
export const FORM_SECTIONS: SectionSpec[] = PROFILE_SECTIONS.filter((s) => s.key !== "rules");

/** Мале ціле (балкони, скільки людей) — лічильником −/+, а не клавіатурою. */
export const isCounter = (spec: FieldSpec): boolean => spec.kind === "int" && spec.max - spec.min <= 20;

/** Одиниця числа (м², ₴/міс) — ключ у uk.json; без одиниці — undefined. */
export const unitOf = (spec: FieldSpec): string | undefined =>
  spec.kind === "int" || spec.kind === "decimal" ? spec.unit : undefined;

/** Довжина свого варіанта до «інше» (як OTHER_MAX на бекенді). */
export const OTHER_MAX = 80;

/** Поле з варіантом «інше» має ще й текст `<поле>_other` — свій варіант. */
export const hasOther = (spec: FieldSpec): boolean => spec.kind === "choice" && spec.options.includes("other");

/** Питання, яке рахуємо в «заповнено». */
export const isCounted = (spec: FieldSpec): boolean => !(spec.kind === "text" && spec.optional);

/** Усі ключі анкети, разом зі «своїми варіантами» — щоб помічати незбережені зміни. */
export const PROFILE_KEYS: string[] = FORM_SECTIONS.flatMap((s) =>
  s.fields.flatMap((f) => (hasOther(f) ? [f.key, `${f.key}_other`] : [f.key])),
);
