// Пошук для орендаря (M6, BOT_FLOWS §5, FR-SRC-1..6): фільтри, збережені пошуки, обране й саме
// оголошення. Карта зі списком — Explore.tsx (ADR 0038).
// Фільтр глобальний і зберігається на пристрої одразу (FR-SRC-1).
// Адреса — вулиця й будинок; квартира, під'їзд і поверх — після схвалення заявки
// (FR-LST-4, ADR 0021).

import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";

import { api, ApiFailure, type Amenity, type Application, type ListingCard, type ListingSummary, type SavedSearch, type SearchIn, type SearchOptions } from "../api/client";
import { Option } from "../choice";
import { t, tn, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { type WebApp } from "../telegram";
import { Field, areaText, Avatar, EmptyState, errorText, formatAddress, formatDate, NavContext, roomsText, Screen, Sheet, SheetHead, toast } from "../ui";
import { Facade } from "../facade";
import { dayMonth, Rows, SectionRow } from "../sections";
import { applicationState, ApplySheet } from "./Applications";
import { PhotoSlider } from "./Photos";
import { digestSections, FactSet, ProfileDigest, utilityLines, type Fact } from "./ProfileDigest";
import { OptionIcon } from "../optionIcons";
import { formatMoneyInput, MoneyInput } from "../money";
import { DualSlider, Slider } from "../range";

const OPEN_APP: Application["status"][] = ["pending", "approved", "showing_scheduled"];

const k = (key: string, vars?: Record<string, string>) => t(key as TextKey, vars);
const STORE = "domovyk.search.v1";
const ROOMS = [0, 1, 2, 3, 4];

export type Filter = Omit<SearchIn, "offset">;

const EMPTY: Filter = {
  district_ids: [],
  rooms: [],
  price_min: null,
  price_max: null,
  area_min: null,
  floor_not_first: false,
  pets: false,
  children: false,
  registration: false,
  amenities: [],
  completeness_min: 0,
};

// Немає сховища (приватний режим) — фільтр живе, поки відкритий застосунок.
let memory: Filter | null = null;

export function loadFilter(): Filter {
  if (memory) return memory;
  try {
    const raw = localStorage.getItem(STORE);
    return raw ? { ...EMPTY, ...(JSON.parse(raw) as Filter) } : EMPTY;
  } catch {
    return EMPTY;
  }
}

function saveFilter(f: Filter): void {
  memory = f;
  try {
    localStorage.setItem(STORE, JSON.stringify(f));
  } catch {
    // Лишається memory.
  }
}

function money(n: number): string {
  return n.toLocaleString("uk-UA");
}

function numOrNull(raw: string): number | null {
  const clean = raw.replace(/\s/g, "");
  return clean === "" || Number.isNaN(Number(clean)) ? null : Number(clean);
}

function toggle<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((x) => x !== value) : [...list, value];
}

const LIVING = ["pets", "children", "registration", "floor_not_first"] as const;

function roomsLabel(r: number): string {
  if (r === 0) return t("rooms_studio");
  return r === 4 ? "4+" : String(r);
}

/** Назва збереженого пошуку з фільтра: «1–2 кімн., до 20 000 ₴, Галицький». Людина може змінити. */
function filterSummary(f: Filter, options: SearchOptions | null): string {
  const parts: string[] = [];
  const rooms = [...(f.rooms ?? [])].sort();
  if (rooms.length) parts.push(k("src_sum_rooms", { rooms: rooms.map(roomsLabel).join("/") }));
  if (f.price_min) parts.push(k("src_sum_from", { n: money(f.price_min) }));
  if (f.price_max) parts.push(k("src_sum_to", { n: money(f.price_max) }));
  const names = (options?.districts ?? []).filter((d) => f.district_ids?.includes(d.id)).map((d) => d.name.replace(/ район$/, ""));
  if (names.length) parts.push(names.length > 2 ? `${names.slice(0, 2).join(", ")}…` : names.join(", "));
  const text = parts.join(", ") || t("src_sum_any");
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
}

export const filterKey = (f: Filter) => JSON.stringify(f);

/** Скільки умов вибрано: для лічильника на кнопці «Фільтри». */
export function counts(f: Filter, floor: number) {
  const place = (f.kinds?.length ?? 0) + (f.rooms?.length ?? 0) + (f.area_min != null ? 1 : 0);
  const price = (f.price_min != null ? 1 : 0) + (f.price_max != null ? 1 : 0);
  const districts = f.district_ids?.length ?? 0;
  const living = LIVING.filter((key) => Boolean(f[key])).length;
  const amenities = f.amenities?.length ?? 0;
  const profile = (f.completeness_min ?? 0) > floor ? 1 : 0;
  return { place, price, districts, living, amenities, profile, total: place + price + districts + living + amenities + profile };
}

// ------------------------------------------------------------- SRC-FILTER

/** Фільтри шторкою над картою; сховали — застосовано. */
export function FilterSheet({ onClose }: { onClose: () => void }) {
  const [options, setOptions] = useState<SearchOptions | null>(null);
  const [filter, setFilter] = useState<Filter>(loadFilter);
  const [error, setError] = useState<string | null>(null);

  // Фільтр — глобальний: кожна зміна одразу лягає на пристрій (це локальний запис, без мережі).
  useEffect(() => saveFilter(filter), [filter]);

  useEffect(() => {
    api
      .searchOptions(filter.city_code ?? undefined)
      .then(setOptions)
      .catch((e: unknown) => setError(errorText(e)));
  }, [filter.city_code]);

  const patch = (p: Partial<Filter>) => setFilter((f) => ({ ...f, ...p }));
  const floor = options?.completeness_min ?? 40;
  const completeness = Math.max(filter.completeness_min ?? 0, floor);
  const c = counts(filter, floor);
  const low = options?.price_min != null ? Math.floor(options.price_min / PRICE_STEP) * PRICE_STEP : null;
  const high = options?.price_max != null ? Math.ceil(options.price_max / PRICE_STEP) * PRICE_STEP : null;

  return (
    <Sheet label={t("src_filter_title")} onClose={onClose} className="filter-sheet">
      {(close) => (
        <>
          <SheetHead title={t("src_filter_title")} onClose={close} />

          <h3 className="filter-title">{t("src_fold_price")}</h3>
          <div className="pair">
            <Field label={t("src_price_min")} keep={low !== null}>
              <MoneyInput placeholder={low !== null ? formatMoneyInput(String(low)) : undefined} value={filter.price_min?.toString() ?? ""} onChange={(raw) => patch({ price_min: numOrNull(raw) })} />
            </Field>
            <Field label={t("src_price_max")} keep={high !== null}>
              <MoneyInput placeholder={high !== null ? formatMoneyInput(String(high)) : undefined} value={filter.price_max?.toString() ?? ""} onChange={(raw) => patch({ price_max: numOrNull(raw) })} />
            </Field>
          </div>
          {low !== null && high !== null && low < high && <PriceSlider low={low} high={high} filter={filter} onChange={patch} />}

          <h3 className="filter-title">{t("src_rooms")}</h3>
          <Cells name={t("src_rooms")} options={ROOMS} picked={filter.rooms ?? []} label={roomsLabel} onToggle={(r) => patch({ rooms: toggle(filter.rooms ?? [], r) })} />

          <h3 className="filter-title">{t("src_kind")}</h3>
          <Cells name={t("src_kind")} options={KINDS} picked={filter.kinds ?? []} label={(x) => k(`src_kind_${x}`)} onToggle={(x) => patch({ kinds: toggle(filter.kinds ?? [], x) })} />

          <h3 className="filter-title">{t("src_area_min")}</h3>
          <input className="input" aria-label={t("src_area_min")} inputMode="decimal" maxLength={6} value={filter.area_min ?? ""} onChange={(e) => patch({ area_min: numOrNull(e.target.value) })} />

          {options && options.districts.length > 0 && (
            <>
              <h3 className="filter-title">{t("src_districts")}</h3>
              <Checks
                name={t("src_districts")}
                options={options.districts.map((d) => ({ key: d.id, text: d.name.replace(/ район$/, "") }))}
                picked={(id) => filter.district_ids?.includes(id) ?? false}
                onToggle={(id) => patch({ district_ids: toggle(filter.district_ids ?? [], id) })}
              />
            </>
          )}

          <h3 className="filter-title">{t("src_living")}</h3>
          <Checks
            name={t("src_living")}
            options={LIVING.map((key) => ({ key, text: k(`src_${key}`) }))}
            picked={(key) => Boolean(filter[key])}
            onToggle={(key) => patch({ [key]: !filter[key] })}
          />

          <h3 className="filter-title">{t("src_amenities")}</h3>
          <Checks
            name={t("src_amenities")}
            options={(options?.amenities ?? []).map((a: Amenity) => ({ key: a, text: k(`src_amenity_${a}`) }))}
            picked={(a) => filter.amenities?.includes(a) ?? false}
            onToggle={(a) => patch({ amenities: toggle(filter.amenities ?? [], a) })}
          />

          <h3 className="filter-title range-title">
            {t("src_fold_profile")}
            <output>{completeness <= floor ? t("src_completeness_any") : k("src_completeness_from", { n: String(completeness) })}</output>
          </h3>
          <Slider min={floor} max={100} step={5} value={completeness} label={t("src_fold_profile")} text={(n) => `${n}%`} onChange={(n) => patch({ completeness_min: n })} />
          <p className="hint small">{t("src_completeness_hint")}</p>

          {error && <p className="error">{error}</p>}
          <div className="filter-done buttons">
            {c.total > 0 && (
              <button type="button" className="button secondary" onClick={() => setFilter({ ...EMPTY, city_code: filter.city_code })}>
                {t("src_reset")}
              </button>
            )}
            <button type="button" className="button" onClick={close}>
              {t("src_go")}
              {c.total > 0 && <span className="count">{c.total}</span>}
            </button>
          </div>
        </>
      )}
    </Sheet>
  );
}

const PRICE_STEP = 500;
const KINDS = ["apartment", "house"] as const;

/** Повзунок ціни: краї — з живих оголошень міста; межа на самому краю означає «без обмеження»,
 *  і поле показує крайню ціну блідою. */
function PriceSlider({ low, high, filter, onChange }: { low: number; high: number; filter: Filter; onChange: (p: Partial<Filter>) => void }) {
  const inside = (n: number) => Math.min(high, Math.max(low, n));
  const from = inside(filter.price_min ?? low);
  const to = Math.max(from, inside(filter.price_max ?? high));
  return (
    <DualSlider
      min={low}
      max={high}
      step={PRICE_STEP}
      value={[from, to]}
      labels={[t("src_price_min"), t("src_price_max")]}
      text={(n) => `${money(n)} ₴`}
      onChange={([a, b]) =>
        // Чіпаємо лише ту межу, яку рухали: вписане руками число поза краями лишається.
        onChange({
          ...(a !== from ? { price_min: a > low ? a : null } : {}),
          ...(b !== to ? { price_max: b < high ? b : null } : {}),
        })
      }
    />
  );
}

/** Короткі варіанти суцільним рядом клітинок; можна кілька. */
function Cells<T extends string | number>({ name, options, picked, label, onToggle }: { name: string; options: readonly T[]; picked: readonly T[]; label: (v: T) => string; onToggle: (v: T) => void }) {
  return (
    <div className="cells" role="group" aria-label={name}>
      {options.map((o) => (
        <button key={o} type="button" className={picked.includes(o) ? "on" : undefined} aria-pressed={picked.includes(o)} onClick={() => onToggle(o)}>
          {label(o)}
        </button>
      ))}
    </div>
  );
}

function Checks<T extends string | number>({ name, options, picked, onToggle }: { name: string; options: { key: T; text: string }[]; picked: (key: T) => boolean; onToggle: (key: T) => void }) {
  return (
    <div className="checks" role="group" aria-label={name}>
      {options.map((o) => (
        <Option key={o.key} kind="many" on={picked(o.key)} onClick={() => onToggle(o.key)}>
          {o.text}
        </Option>
      ))}
    </div>
  );
}

// ------------------------------------------------------------- SRC-SAVED, SRC-SAVE

/** Мої пошуки; тап по пошуку ставить його фільтр (onPick — назад до житла). */
export function SavedSearches({ onBack, onPick }: { onBack: () => void; onPick: () => void }) {
  const [saved, setSaved] = useState<SavedSearch[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .savedSearches()
      .then(setSaved)
      .catch((e: unknown) => setError(errorText(e)));
  }, []);

  async function savedAction(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen onBack={onBack} title={t("src_saved_title")}>
      {saved && saved.length === 0 ? <EmptyState pose="search">{t("src_saved_empty")}</EmptyState> : <p className="hint">{t("src_saved_intro")}</p>}
      {(saved ?? []).map((x) => (
        <section key={x.id} className="saved-search">
          <SectionRow
            icon="search"
            label={x.name}
            onClick={() => {
              saveFilter({ ...EMPTY, ...x.criteria });
              onPick();
            }}
          />
          <div className="saved-actions">
            <button
              type="button"
              className="link small"
              aria-pressed={x.notify}
              disabled={busy}
              onClick={() =>
                savedAction(async () => {
                  const item = await api.setSearchNotify(x.id, !x.notify);
                  setSaved((xs) => xs?.map((y) => (y.id === x.id ? item : y)) ?? null);
                })
              }
            >
              <Icon name="bell" size={16} />
              {x.notify ? t("src_saved_notify_on") : t("src_saved_notify_off")}
            </button>
            <button
              type="button"
              className="link small quiet"
              disabled={busy}
              onClick={() =>
                savedAction(async () => {
                  await api.deleteSavedSearch(x.id);
                  setSaved((xs) => xs?.filter((y) => y.id !== x.id) ?? null);
                })
              }
            >
              {t("src_saved_delete")}
            </button>
          </div>
        </section>
      ))}
      {error && <p className="error">{error}</p>}
    </Screen>
  );
}

/** «Сповіщати про нові»: під списком, коли є фільтри. */
export function SaveSearch({ filter, options, empty }: { filter: Filter; options: SearchOptions | null; empty: boolean }) {
  const [name, setName] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const summary = filterSummary(filter, options);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api.saveSearch(name?.trim() || summary, { ...filter, offset: 0 });
      setDone(true);
    } catch (e) {
      setError(e instanceof ApiFailure && e.reason === "limit" ? t("src_saved_limit") : errorText(e));
    } finally {
      setBusy(false);
    }
  }

  if (done) return <p className="hint small">{t("src_saved_done")}</p>;
  return (
    <section className="card">
      <h2>{t("src_save_title")}</h2>
      <p className="hint small">{t(empty ? "src_save_hint_empty" : "src_save_hint")}</p>
      <Field label={t("src_save_name")}>
        <input className="input" maxLength={60} value={name ?? summary} onChange={(e) => setName(e.target.value)} />
      </Field>
      {error && <p className="error">{error}</p>}
      <button className="button" disabled={busy} onClick={save}>
        {t("src_save")}
      </button>
    </section>
  );
}

// ------------------------------------------------------------- оголошення в списках

export function addressText(x: Pick<ListingSummary, "street" | "house_number">): string {
  return formatAddress({ street: x.street, house_number: x.house_number });
}

/** Кнопки поверх фото: «на карті» й серце. Точки будинку немає — немає й карти. */
function PhotoTools({ item, onMap, onChange }: { item: ListingSummary; onMap: (x: ListingSummary) => void; onChange: (x: ListingSummary) => void }) {
  return (
    <div className="photo-tools">
      {item.lat != null && item.lon != null && (
        <button type="button" className="photo-tool" aria-label={t("map_show")} onClick={() => onMap(item)}>
          <Icon name="pin" size={22} />
        </button>
      )}
      <FavoriteToggle item={item} onChange={onChange} />
    </div>
  );
}

/** Серце «в обране» поверх фото; ставить і знімає без переходу на картку (FR-SRC-4). */
export function FavoriteToggle({ item, onChange }: { item: ListingSummary; onChange: (x: ListingSummary) => void }) {
  const [busy, setBusy] = useState(false);
  if (!item.actual && !item.is_favorite) return null;
  async function toggleFavorite() {
    setBusy(true);
    try {
      if (item.is_favorite) await api.removeFavorite(item.id);
      else await api.addFavorite(item.id);
      onChange({ ...item, is_favorite: !item.is_favorite });
    } catch {
      // Не вийшло — серце лишається як було; людина просто натисне ще раз.
    } finally {
      setBusy(false);
    }
  }
  return (
    <button
      type="button"
      className={`photo-tool${item.is_favorite ? " on" : ""}`}
      aria-pressed={item.is_favorite}
      aria-label={item.is_favorite ? t("fav_remove") : t("fav_add")}
      disabled={busy}
      onClick={toggleFavorite}
    >
      <Icon name="heart" size={22} filled={item.is_favorite} />
    </button>
  );
}

/** «15 000 ₴/міс». */
export function rentText(price: number): string {
  return k("ls_rent_month", { rent: money(price) });
}

/** Кімнати · площа · район · що в ціні. Місто не пишемо: воно вже у фільтрі. */
export function factsLine(x: ListingSummary): string {
  return [
    roomsText(x.rooms),
    x.area ? areaText(x.area) : null,
    x.district ? x.district.replace(/ район$/, "") : null,
    x.utilities_included ? t("src_utilities_in") : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** «вул. Вигадана, 3 · Галицький район». */
export function placeText(x: ListingSummary): string {
  return [addressText(x), x.district].filter(Boolean).join(" · ");
}

/** Дата заїзду, якщо вона ще попереду; null — вільне вже зараз. */
function freeFrom(x: ListingSummary): string | null {
  return x.available_from && x.available_from > todayKyiv() ? x.available_from : null;
}

function todayKyiv(): string {
  return new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Kyiv" });
}

function freeText(x: ListingSummary): string {
  const free = k(`src_free_${x.kind}`);
  const from = freeFrom(x);
  return from ? k("src_free_from", { free, date: dayMonth(from) }) : k("src_free_now", { free });
}

/** «можна з дітьми», «без улюбленців»; «обговорюється» саме не каже про що — додаємо назву. */
function ruleFact(rule: "children" | "pets", value: string | null): Fact | null {
  if (!value) return null;
  const answer = k(`pf_${rule}__${value}`);
  return {
    key: rule,
    icon: value === "no" ? <OptionIcon field={rule} option="no" /> : <OptionIcon field="rule" option={rule} />,
    text: value === "discuss" ? `${k(`src_rule_${rule}`).toLowerCase()}: ${answer}` : answer,
    tone: value === "no" ? "no" : undefined,
  };
}

/** Головне про житло ще в списку, по одному в рядок (ADR 0042). Чого власник не сказав, того немає. */
export function Answers({ item }: { item: ListingSummary }) {
  const facts = [
    { key: "home", icon: <OptionIcon field="home" option={item.kind} />, text: [roomsText(item.rooms), item.area ? areaText(item.area) : null].filter(Boolean).join(", ") },
    { key: "free", icon: <OptionIcon field="rule" option="available_from" />, text: freeText(item) },
    ruleFact("children", item.children),
    ruleFact("pets", item.pets),
  ].filter((x): x is Fact => x !== null);
  return (
    <span className="lc-answers">
      {facts.map((x) => (
        <span key={x.key} className={x.tone}>
          {x.icon}
          {x.text}
        </span>
      ))}
    </span>
  );
}

export function ResultCard({ item, onOpen, onMap, onChange }: { item: ListingSummary; onOpen: () => void; onMap: (x: ListingSummary) => void; onChange: (x: ListingSummary) => void }) {
  return (
    <article className={`listing-card${item.actual ? "" : " stale"}`}>
      <div className="lc-media">
        {item.photos.length > 0 ? (
          <PhotoSlider photos={item.photos} source={{ kind: "listing", id: item.id }} onTap={onOpen} />
        ) : (
          <button type="button" className="lc-nophoto" onClick={onOpen} aria-label={addressText(item)}>
            <Facade id={item.id} house={item.kind === "house"} />
          </button>
        )}
        <PhotoTools item={item} onMap={onMap} onChange={onChange} />
      </div>
      <button type="button" className="lc-body" onClick={onOpen}>
        <span className="lc-price">{rentText(item.price_amount)}</span>
        <span className="lc-line">{placeText(item)}</span>
        <Answers item={item} />
        {!item.actual && <span className="obj-state tone-action">{t("fav_stale")}</span>}
      </button>
    </article>
  );
}

export function ListingView({
  id,
  onBack,
  onApplication,
  onMap,
}: {
  id: string;
  webApp: WebApp;
  onBack: () => void;
  onApplication: (id: string) => void;
  onMap: (x: ListingSummary) => void;
}) {
  const [card, setCard] = useState<ListingCard | null>(null);
  // Відкрита заявка на це оголошення — замість «Відгукнутись» показуємо її.
  const [mine, setMine] = useState<Application | null | undefined>(undefined);
  const [applying, setApplying] = useState(false);
  const staff = useContext(NavContext)?.isStaff ?? false;
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .listingCard(id)
      .then(setCard)
      .catch((e: unknown) => setError(errorText(e)));
    api
      .myApplications()
      .then((xs) => setMine(xs.find((x) => x.listing.listing_id === id && OPEN_APP.includes(x.status)) ?? null))
      .catch(() => setMine(null));
  }, [id]);

  if (!card) {
    return <Screen onBack={onBack}>{error ? <p className="error">{error}</p> : <div className="skeleton" style={{ height: 268 }} />}</Screen>;
  }

  const details = card.details as Record<string, unknown>;
  const about = typeof details.description === "string" ? details.description.trim() : "";
  const sections = digestSections(details);
  const state = mine ? applicationState(mine) : null;

  return (
    <Screen
      onBack={onBack}
      hero={{
        body: (
          <>
            {card.photos.length > 0 ? (
              <PhotoSlider photos={card.photos} source={{ kind: "listing", id: card.id }} />
            ) : (
              <span className="hero-empty">
                <Facade id={card.id} house={card.kind === "house"} />
              </span>
            )}
            {!card.is_mine && <PhotoTools item={card} onMap={onMap} onChange={(x) => setCard({ ...card, is_favorite: x.is_favorite })} />}
          </>
        ),
      }}
    >
      <p className="lst-price">
        {money(card.price_amount)} ₴ <small>{t("src_per_month")}</small>
      </p>
      <h1 className="lst-address">{addressText(card)}</h1>
      <p className="lst-sub">
        {[card.district ?? card.city, card.kind === "house" ? t("src_kind_house") : null, roomsText(card.rooms), card.area ? areaText(card.area) : null].filter(Boolean).join(" · ")}
      </p>
      {!card.actual && <p className="hint">{t("fav_stale_hint")}</p>}
      {error && <p className="error">{error}</p>}
      {mine && state && (
        <Rows>
          <SectionRow icon="send" label={t("ap_open_application")} line={state} onClick={() => onApplication(mine.id)} />
        </Rows>
      )}

      <section className="lst-block">
        <h2>{t("src_pay_title")}</h2>
        <dl className="facts-list">
          <div>
            <dt>{t("ls_deposit")}</dt>
            <dd>{card.deposit_amount != null ? `${money(card.deposit_amount)} ₴` : t("src_no_deposit")}</dd>
          </div>
          <div>
            <dt>{t("ls_utilities")}</dt>
            <dd>
              {t(card.utilities_included ? "src_utilities_in_full" : "src_utilities_out")}
              {!card.utilities_included && utilityLines(details).map((line) => <small key={line}>{line}</small>)}
            </dd>
          </div>
        </dl>
      </section>

      <Dates card={card} />
      <Living card={card} />

      {(about || sections.length > 0) && (
        <section className="lst-block">
          <h2>{t("src_home_title")}</h2>
          {about && <About text={about} />}
          {sections.length > 0 && <ProfileDigest sections={sections} />}
        </section>
      )}

      <section className="lst-block person">
        <Avatar userId={card.owner.user_id} version={card.owner.avatar_version} name={card.owner.display_name} size={48} />
        <div>
          <p className="row-title">{k("src_owner_name", { name: card.owner.display_name })}</p>
          <p className="hint small">
            {k("src_owner_since", { date: formatDate(card.owner.member_since) })}. {t("src_owner_verified")}
          </p>
        </div>
      </section>

      {!card.is_mine && card.actual && (
        <>
          <p className="hint">{t("src_no_money")}</p>
          {!mine && (
            <>
              <p className="hint">{t("src_address_hidden")}</p>
              <div className="sticky-spacer" />
              <div className="sticky-action">
                <button className="button" disabled={mine === undefined} onClick={() => setApplying(true)}>
                  <Icon name="send" size={20} />
                  {t("ap_apply")}
                </button>
              </div>
            </>
          )}
          {applying && (
            <ApplySheet
              listingId={card.id}
              onClose={() => setApplying(false)}
              onSent={(sent) => {
                setApplying(false);
                onApplication(sent.id);
              }}
            />
          )}
        </>
      )}
      {staff && !card.is_mine && card.actual && <BlockListing id={card.id} onDone={onBack} />}
    </Screen>
  );
}

/** Дата через n місяців; 31 січня + 1 місяць — 28 лютого. */
function addMonths(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const last = new Date(Date.UTC(y, m + n, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
}

/** Терміни оренди: відколи вільне й до якої дати щонайменше. Мінімуму немає — лише рядок. */
function Dates({ card }: { card: ListingCard }) {
  const from = freeFrom(card);
  const start = from ?? todayKyiv();
  const months = card.min_term_months;
  const end = months != null ? addMonths(start, months) : null;
  return (
    <section className="lst-block">
      <h2>{t("src_dates_title")}</h2>
      {months != null && end ? (
        <div className="term">
          <div className="term-line" aria-hidden="true">
            <i />
            <span>{tn("months", months)}</span>
            <i />
          </div>
          <div className="term-ends">
            <p>
              <b>{from ? k("src_from", { date: dayMonth(from) }) : t("src_from_now")}</b>
              <small>{k(`src_free_${card.kind}`)}</small>
            </p>
            <p>
              <b>{k("src_until", { date: end.slice(0, 4) === start.slice(0, 4) ? dayMonth(end) : `${dayMonth(end)} ${end.slice(0, 4)}` })}</b>
              <small>{t("src_at_least")}</small>
            </p>
          </div>
        </div>
      ) : (
        <p className="term-free">
          <OptionIcon field="rule" option="available_from" />
          {freeText(card)}
        </p>
      )}
    </section>
  );
}

/** Правила проживання. Про дітей і улюбленців кажемо й тоді, коли власник не вказав. */
function Living({ card }: { card: ListingCard }) {
  const { max_occupants: people, residence_registration: registration } = card.details;
  const known = (rule: "children" | "pets"): Fact =>
    ruleFact(rule, card.details[rule] ?? null) ?? {
      key: rule,
      icon: <OptionIcon field="rule" option={rule} />,
      text: k("src_not_said", { what: k(`src_rule_${rule}`).toLowerCase() }),
      tone: "unknown",
    };
  const facts: Fact[] = [
    ...(people != null ? [{ key: "people", icon: <OptionIcon field="rule" option="max_occupants" />, text: tn("src_people", people) }] : []),
    known("children"),
    known("pets"),
  ];
  return (
    <section className="lst-block">
      <h2>{t("pf_section_rules")}</h2>
      <FactSet facts={facts} fit />
      {registration != null && (
        <dl className="facts-list">
          <div>
            <dt>{t("src_rule_residence_registration")}</dt>
            <dd>{t(registration ? "pf_yes" : "pf_no")}</dd>
          </div>
        </dl>
      )}
    </section>
  );
}

/** Опис власника: перші рядки, решта — за дотиком. */
function About({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el) setLong(el.scrollHeight > el.clientHeight + 1);
  }, [text]);
  return (
    <div>
      <p ref={ref} className={`about${open ? " open" : ""}`}>
        {text}
      </p>
      {long && !open && (
        <button type="button" className="link about-more" onClick={() => setOpen(true)}>
          {t("src_about_more")}
        </button>
      )}
    </div>
  );
}

const BLOCK_REASONS: TextKey[] = ["mod_block_reason_agent", "mod_block_reason_fake", "mod_block_reason_text"];

/** Модератор прибирає оголошення з пошуку; причину побачить власник (FR-MOD-2). */
function BlockListing({ id, onDone }: { id: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const block = async (text: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.blockListing(id, text);
      toast(t("mod_block_done"));
      onDone();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <>
      <button className="link danger" onClick={() => setOpen(true)}>
        {t("mod_block")}
      </button>
      {open && (
        <Sheet label={t("mod_block")} onClose={() => setOpen(false)}>
          {(close) => (
            <>
              <SheetHead title={t("mod_block")} onClose={close} />
              <p className="hint small">{t("mod_block_hint")}</p>
              {BLOCK_REASONS.map((key) => (
                <button key={key} className="button secondary" disabled={busy} onClick={() => block(t(key))}>
                  {t(key)}
                </button>
              ))}
              <Field label={t("mod_reason_other")}>
                <input className="input" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
              </Field>
              {error && <p className="error">{error}</p>}
              <button className="button" disabled={busy || reason.trim().length < 2} onClick={() => block(reason)}>
                {t("mod_block_do")}
              </button>
            </>
          )}
        </Sheet>
      )}
    </>
  );
}

// ------------------------------------------------------------- FAV-LIST: обране

export function FavoritesScreen({ onBack, onOpen, onMap }: { onBack: () => void; onOpen: (id: string) => void; onMap: (x: ListingSummary) => void }) {
  const [items, setItems] = useState<ListingSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .favorites()
      .then(setItems)
      .catch((e: unknown) => setError(errorText(e)));
  }, []);

  return (
    <Screen onBack={onBack} title={t("fav_title")}>
      {error && <p className="error">{error}</p>}
      {items && items.length === 0 && <EmptyState pose="search">{t("fav_empty")}</EmptyState>}
      {items && items.length > 0 && (
        <div className="result-list">
          {items.map((x) => (
            <ResultCard key={x.id} item={x} onOpen={() => onOpen(x.id)} onMap={onMap} onChange={(y) => setItems((xs) => xs?.map((z) => (z.id === y.id ? y : z)) ?? null)} />
          ))}
        </div>
      )}
      {!items && !error && <p className="hint">{t("loading")}</p>}
    </Screen>
  );
}
