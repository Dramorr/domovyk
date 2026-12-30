// Пошук орендаря (ADR 0038): карта на весь екран і шторка знизу. Це і головна, поки оренди
// немає, і розділ «Пошук» у меню, коли вона є.
// Згорнута шторка показує лише щось одне: обрану квартиру або квартири вкладки.
// Розгорнута — на всю сторінку, список із вкладками: «Всі» — усе місто, «Для мене» — під свій
// фільтр, «Обране» (ADR 0052). Карта показує квартири тієї самої вкладки.

import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointer, type ReactNode } from "react";

import { api, type Application, type ListingSummary, type MapPin, type SearchOptions, type SearchPage } from "../api/client";
import { MAP_PICK_ZOOM } from "../config";
import { Facade } from "../facade";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { useLiveData } from "../live";
import { holdVerticalSwipes, type WebApp } from "../telegram";
import { EmptyState, errorText, Screen } from "../ui";
import { ApplicationBubbles } from "./Applications";
import type { Camera } from "./CityMap";
import { PhotoImage } from "./Photos";
import { addressText, Answers, cityOnly, counts, factsLine, FavoriteToggle, filterKey, FilterSheet, hasFilter, loadFilter, placeText, rentText, ResultCard, type Filter } from "./Search";

const CityMap = lazy(() => import("./CityMap"));

const STRIP_MAX = 10;
const PICK_MAX = 20;
const DRAG_START = 6;
const DRAG_SNAP = 56;
/** Скільки їде шторка (styles.css, .explore-sheet): стільки ж її старий вміст ще видно. */
const SLIDE_MS = 280;

export type ExploreNav = {
  onListing: (id: string) => void;
  /** Кнопка «на карті» над фото: ця сама карта, наведена на одне житло. */
  onMap: (x: ListingSummary) => void;
  onApplications: () => void;
};

type Tab = "all" | "me" | "fav";
const TABS: { key: Tab; label: TextKey }[] = [
  { key: "all", label: "src_tab_all" },
  { key: "me", label: "src_tab_me" },
  { key: "fav", label: "fav_title" },
];

// Екран розмонтовується, коли відкриваємо картку; повертаючись, людина чекає ту саму карту,
// ту саму квартиру й той самий список.
type Session = { key: string; page: SearchPage; items: ListingSummary[]; pins: MapPin[] };
type Sessions = Record<string, Session>;
let lastSessions: Sessions = {};
let lastTab: Tab | null = null;
let lastScroll = 0;
type View = { key: string; camera: Camera | null; picked: ListingSummary[]; open: boolean };
let lastView: View | null = null;

/** Сповіщення про нові під фільтр ведуть у «Для мене», хоч би що було відкрито востаннє. */
export function showForMe() {
  lastTab = null;
  lastView = null;
  lastScroll = 0;
}

/** Без фільтра «Для мене» порожня за змістом — тоді «Всі». */
function startTab(filter: Filter): Tab {
  if (!hasFilter(filter)) return lastTab === "fav" ? "fav" : "all";
  return lastTab ?? "me";
}

const queryOf = (tab: Tab, filter: Filter): Filter => (tab === "me" ? filter : cityOnly(filter));
const keyOf = (tab: Tab, filter: Filter) => (tab === "fav" ? "fav" : filterKey(queryOf(tab, filter)));

const viewOf = (x: ListingSummary, key: string): View => ({
  key,
  camera: x.lon != null && x.lat != null ? { center: [x.lon, x.lat], zoom: MAP_PICK_ZOOM } : null,
  picked: [x],
  open: false,
});

/** `focus` — відкрити карту на цьому житлі, навіть якщо фільтр його ховає. */
export function Explore({ webApp, nav, focus, onBack }: { webApp: WebApp; nav: ExploreNav; focus?: ListingSummary; onBack?: () => void }) {
  const [filter, setFilter] = useState(loadFilter);
  const [filtering, setFiltering] = useState(false);
  const [tab, setTab] = useState(() => startTab(filter));
  const key = keyOf(tab, filter);
  const restored = focus ? viewOf(focus, key) : lastView?.key === key ? lastView : null;
  const [sessions, setSessions] = useState(lastSessions);
  const data = sessions[key] ?? null;
  const [options, setOptions] = useState<SearchOptions | null>(null);
  const { data: apps } = useLiveData<Application[]>(api.myApplications);
  const [picked, setPicked] = useState<ListingSummary[]>(restored?.picked ?? []);
  const [open, setOpen] = useState(restored?.open ?? false);
  const [camera, setCamera] = useState<Camera | null>(restored?.camera ?? null);
  const [mapFailed, setMapFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [peek, setPeek] = useState(170);
  const pickRun = useRef(0);
  const searchRun = useRef(0);

  useEffect(() => {
    lastSessions = sessions;
  }, [sessions]);
  useEffect(() => {
    // Карта одного житла — окремий екран: звідки прийшли, там усе лишається як було.
    if (focus) return;
    lastView = { key, camera, picked, open };
    lastTab = tab;
  }, [focus, tab, key, camera, picked, open]);

  // Карту тягнуть пальцем униз — Telegram не має сприймати це як «закрити застосунок».
  useEffect(() => holdVerticalSwipes(webApp), [webApp]);

  useEffect(() => {
    const run = ++searchRun.current;
    setError(null);
    const query = { ...queryOf(tab, filter), offset: 0 };
    (tab === "fav" ? api.favorites().then(favorites) : Promise.all([api.search(query), api.searchMap(query)]))
      .then(([page, pins]) => {
        if (run !== searchRun.current) return; // вкладка чи фільтр уже інші
        setSessions((all) => {
          const d = all[key];
          // Довантажені сторінки не викидаємо: людина могла повернутись із середини списку.
          const keep = tab !== "fav" && d && d.items.length > page.items.length && d.page.total === page.total;
          return { ...all, [key]: keep ? { ...d, pins } : { key, page, items: page.items, pins } };
        });
      })
      .catch((e: unknown) => run === searchRun.current && setError(errorText(e)));
  }, [tab, filter, key]);

  const city = filter.city_code ?? undefined;
  useEffect(() => {
    api
      .searchOptions(city)
      .then(setOptions)
      .catch(() => undefined);
  }, [city]);

  async function more() {
    if (!data) return;
    const run = searchRun.current;
    setBusy(true);
    setError(null);
    try {
      const page = await api.search({ ...queryOf(tab, filter), offset: data.items.length });
      if (run !== searchRun.current) return;
      setSessions((all) => ({ ...all, [key]: { ...data, page, items: [...data.items, ...page.items] } }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function pick(ids: string[]) {
    const run = ++pickRun.current;
    setError(null);
    try {
      const known = new Map((data?.items ?? []).map((x) => [x.id, x]));
      const found = await Promise.all(ids.slice(0, PICK_MAX).map((id) => known.get(id) ?? api.listingCard(id)));
      if (run !== pickRun.current) return; // уже натиснули іншу
      setPicked(found);
      setOpen(false);
    } catch (e) {
      if (run === pickRun.current) setError(errorText(e));
    }
  }

  const clear = useCallback(() => {
    pickRun.current += 1;
    setPicked([]);
  }, []);

  function show(next: Tab, by = filter) {
    if (keyOf(next, by) !== key) {
      clear();
      lastScroll = 0;
    }
    setTab(next);
  }

  // Фільтра ще немає — «Для мене» починається з нього.
  function choose(next: Tab) {
    if (next === "me" && !hasFilter(filter)) setFiltering(true);
    else show(next);
  }

  function applyFilter() {
    setFiltering(false);
    const next = loadFilter();
    const mine = hasFilter(next);
    show(mine ? "me" : tab === "fav" ? "fav" : "all", next);
    if (filterKey(next) === filterKey(filter)) return;
    // Список під старий фільтр більше не знадобиться.
    const old = filterKey(filter);
    if (hasFilter(filter)) setSessions((all) => Object.fromEntries(Object.entries(all).filter(([id]) => id !== old)));
    setFilter(next);
  }

  function change(x: ListingSummary) {
    const swap = (xs: ListingSummary[]) => xs.map((y) => (y.id === x.id ? { ...y, is_favorite: x.is_favorite } : y));
    setPicked(swap);
    setSessions((all) => Object.fromEntries(Object.entries(all).map(([id, d]) => [id, { ...d, items: swap(d.items) }])));
  }

  // Обране житло може не проходити фільтр або вже бути зняте — на карті воно все одно є.
  const pins = useMemo(() => {
    const found = data?.pins ?? NO_PINS;
    const known = new Set(found.map((p) => p.id));
    const extra = picked.flatMap(({ id, lat, lon, price_amount }) => (known.has(id) || lat == null || lon == null ? [] : [{ id, lat, lon, price_amount }]));
    return extra.length ? [...found, ...extra] : found;
  }, [data?.pins, picked]);

  const c = counts(filter, options?.completeness_min ?? 40);
  const items = data?.items ?? [];
  const heading = tab === "fav" ? t("fav_title") : tab === "me" ? (data ? t("src_found", { n: String(data.page.total) }) : t("src_tab_me")) : t("ts_fresh");
  const empty = data && items.length === 0;
  const nothing = empty && t(tab === "fav" ? "fav_empty" : tab === "me" ? "src_nothing" : "src_nothing_all");
  const expanded = open || mapFailed;

  const small = (
    <>
      {picked.length === 1 ? (
        <PickCard item={picked[0]} onOpen={() => nav.onListing(picked[0].id)} onChange={change} />
      ) : picked.length > 1 ? (
        <Strip items={picked} onOpen={nav.onListing} />
      ) : (
        <>
          <button type="button" className="peek-title" onClick={() => setOpen(true)}>
            <h2>{heading}</h2>
          </button>
          {!data && !error && <div className="skeleton" />}
          {nothing ? <p className="hint left">{nothing}</p> : <Strip key={key} items={items.slice(0, STRIP_MAX)} onOpen={nav.onListing} />}
        </>
      )}
      {error && <p className="error">{error}</p>}
    </>
  );

  const head = (
    <div className="sheet-tabs">
      <div role="group" aria-label={t("nav_search")}>
        {TABS.map((x) => (
          <button key={x.key} type="button" aria-pressed={x.key === tab} onClick={() => choose(x.key)}>
            {t(x.label)}
          </button>
        ))}
      </div>
      {/* В «Обраному» фільтри не діють: іконка тане, місце лишається — сусідня не стрибає. */}
      <button type="button" className="icon-button fading" {...inert(tab === "fav")} aria-label={t("src_filters")} onClick={() => setFiltering(true)}>
        <Icon name="filter" size={24} />
        {c.total > 0 && <span className="count">{c.total}</span>}
      </button>
      {!mapFailed && (
        <button type="button" className="icon-button" aria-label={t("src_to_map")} onClick={() => setOpen(false)}>
          <Icon name="map" size={24} />
        </button>
      )}
    </div>
  );

  const full = (
    <>
      {!data && !error && <div className="skeleton" />}
      {nothing && <EmptyState pose={tab === "fav" ? "point" : "search"}>{nothing}</EmptyState>}
      <div className="result-list">
        {items.map((x) => (
          <ResultCard key={x.id} item={x} onOpen={() => nav.onListing(x.id)} onMap={nav.onMap} onChange={change} />
        ))}
      </div>
      {data && items.length < data.page.total && (
        <button className="button secondary" disabled={busy} onClick={more}>
          {t("src_more")}
        </button>
      )}
      {error && <p className="error">{error}</p>}
    </>
  );

  return (
    // Шторка на всю сторінку: «Назад» спершу повертає до карти.
    <Screen fill onBack={open && !mapFailed ? () => setOpen(false) : onBack}>
      <div className="explore" style={{ ["--peek" as string]: `${peek}px` }}>
        {!mapFailed && (
          <Suspense fallback={null}>
            <CityMap
              pins={pins}
              fitKey={data?.key ?? key}
              center={options?.lon != null && options.lat != null ? [options.lon, options.lat] : null}
              camera={camera}
              picked={picked.map((x) => x.id)}
              inset={peek}
              onPick={pick}
              onClear={() => {
                clear();
                setOpen(false);
              }}
              onCamera={setCamera}
              onFail={() => setMapFailed(true)}
            />
          </Suspense>
        )}
        {!mapFailed && (
          <div className="map-tools fading" {...inert(expanded)}>
            <button type="button" className="map-tool" onClick={nav.onApplications}>
              <span className="map-tool-icon" role="img" aria-label={t("ap_my_title")}>
                <Icon name="send" size={20} />
              </span>
              <ApplicationBubbles items={apps ?? []} />
            </button>
            <button type="button" className="map-tool" onClick={() => setFiltering(true)}>
              <Icon name="filter" size={20} />
              {t("src_filters")}
              {c.total > 0 && <span className="count">{c.total}</span>}
            </button>
          </div>
        )}
        {filtering && <FilterSheet onClose={applyFilter} />}
        <BottomSheet open={expanded} onOpen={() => setOpen(true)} onDismiss={picked.length ? clear : undefined} onPeek={setPeek} tab={tab} head={head} small={small} full={full} />
      </div>
    </Screen>
  );
}

const NO_PINS: MapPin[] = [];

function Pic({ item }: { item: ListingSummary }) {
  const photo = item.photos[0];
  return (
    <span className="flat-pic">
      {photo ? <PhotoImage src={{ kind: "listing", id: item.id }} photo={photo} mode="cover" /> : <Facade id={item.id} house={item.kind === "house"} />}
    </span>
  );
}

function Words({ item }: { item: ListingSummary }) {
  return (
    <span className="flat-words">
      <b>{rentText(item.price_amount)}</b>
      <span>{addressText(item)}</span>
      <span className="flat-facts">{factsLine(item)}</span>
    </span>
  );
}

function Strip({ items, onOpen }: { items: ListingSummary[]; onOpen: (id: string) => void }) {
  return (
    <div className="flat-strip">
      {items.map((x) => (
        <button key={x.id} type="button" className="flat" onClick={() => onOpen(x.id)}>
          <Pic item={x} />
          <Words item={x} />
        </button>
      ))}
    </div>
  );
}

function PickCard({ item, onOpen, onChange }: { item: ListingSummary; onOpen: () => void; onChange: (x: ListingSummary) => void }) {
  return (
    <div className="flat-pick">
      <button type="button" className="flat" onClick={onOpen}>
        <Pic item={item} />
        <span className="flat-words">
          <b>{rentText(item.price_amount)}</b>
          <span>{placeText(item)}</span>
        </span>
        <Answers item={item} />
      </button>
      <FavoriteToggle item={item} onChange={onChange} />
    </div>
  );
}

/** Обране — теж список і позначки на карті; зняте з публікації на карту не ставимо. */
function favorites(items: ListingSummary[]): [SearchPage, MapPin[]] {
  const pins = items.flatMap(({ id, actual, lat, lon, price_amount }) => (!actual || lat == null || lon == null ? [] : [{ id, lat, lon, price_amount }]));
  return [{ items, total: items.length, offset: 0, page_size: items.length }, pins];
}

/** Сховане ні натиснути, ні прочитати вголос. React 18 булевого inert не знає — лише рядок. */
const inert = (on: boolean): Record<string, string> => (on ? { inert: "" } : {});

/** Ще `ms` після того, як вимкнули: щоб елемент встиг розтанути, а не зник одразу. */
function useLinger(on: boolean, ms: number): boolean {
  const [held, setHeld] = useState(on);
  useEffect(() => {
    if (on) {
      setHeld(true);
      return;
    }
    const timer = window.setTimeout(() => setHeld(false), ms);
    return () => window.clearTimeout(timer);
  }, [on, ms]);
  return on || held;
}

/** Шторка над картою: згорнуту тягнуть угору або тапають по ручці; з розгорнутої на карту веде
 *  іконка в рядку вкладок. Висоту згорнутої міряємо за вмістом. */
function BottomSheet({
  open,
  onOpen,
  onDismiss,
  onPeek,
  tab,
  head,
  small,
  full,
}: {
  open: boolean;
  onOpen: () => void;
  /** Потягнули вниз згорнуту: прибрати обрану квартиру. */
  onDismiss?: () => void;
  onPeek: (height: number) => void;
  /** Інша вкладка — інший список, з початку. */
  tab: string;
  /** Рядок вкладок над списком: стоїть на місці, поки список гортається. */
  head: ReactNode;
  small: ReactNode;
  full: ReactNode;
}) {
  const sheet = useRef<HTMLElement>(null);
  const closed = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  // Відпустити вікно: під час перетягування рухи ловить воно, бо миша легко вибігає за ручку.
  const release = useRef<(() => void) | null>(null);
  const dragged = useRef(false);

  useLayoutEffect(() => {
    const el = closed.current;
    if (!el) return;
    const measure = () => onPeek(el.offsetHeight);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [onPeek]);

  // Повернулись з оголошення — список там, де його лишили.
  useLayoutEffect(() => {
    if (open && body.current) body.current.scrollTop = lastScroll;
  }, [open]);

  useEffect(() => () => release.current?.(), []);

  const showFull = useLinger(open, SLIDE_MS);

  function down(e: ReactPointer) {
    dragged.current = false;
    const el = sheet.current;
    if (open || !el || release.current || (e.pointerType === "mouse" && e.button !== 0)) return;
    const { pointerId, clientY } = e;
    let dy = 0;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      dy = ev.clientY - clientY;
      if (!dragged.current) {
        if (Math.abs(dy) < DRAG_START) return;
        dragged.current = true;
        el.classList.add("dragging");
      }
      el.style.setProperty("--drag", `${dy}px`);
    };
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      // Не одразу: спершу мають прийти touchend і click, інакше телефон губить наступний тап.
      window.setTimeout(() => {
        release.current?.();
        if (!dragged.current) return;
        dragged.current = false;
        if (ev.type === "pointercancel") return;
        if (dy < -DRAG_SNAP) onOpen();
        else if (dy > DRAG_SNAP / 2) onDismiss?.();
      });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    release.current = () => {
      release.current = null;
      el.classList.remove("dragging");
      el.style.removeProperty("--drag");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  }

  return (
    <section
      ref={sheet}
      className={`explore-sheet${open ? " open" : ""}`}
      onPointerDown={down}
      // Після перетягування палець відпускають над карткою — це не тап по ній.
      onClickCapture={(e) => {
        if (dragged.current) e.stopPropagation();
      }}
    >
      {/* Обидва вмісти лежать один на одному й перетікають, поки шторка їде. */}
      <div ref={closed} className="sheet-closed fading" {...inert(open)}>
        <button type="button" className="peek-grip" aria-expanded={false} aria-label={t("ts_fresh")} onClick={onOpen} />
        <div className="sheet-small">{small}</div>
      </div>
      {showFull && (
        <div className="sheet-opened fading" {...inert(!open)}>
          {head}
          <div key={tab} ref={body} className="sheet-full" onScroll={(e) => open && (lastScroll = e.currentTarget.scrollTop)}>
            {full}
          </div>
        </div>
      )}
    </section>
  );
}
