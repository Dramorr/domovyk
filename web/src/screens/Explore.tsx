// Пошук орендаря (ADR 0038): карта на весь екран і шторка знизу. Це і головна, поки оренди
// немає, і розділ «Пошук» у меню, коли вона є.
// Згорнута шторка показує лише щось одне: обрану квартиру → живу заявку → нові квартири.
// Розгорнута — той самий пошук списком.

import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointer, type ReactNode } from "react";

import { api, type Application, type ListingSummary, type MapPin, type SearchOptions, type SearchPage } from "../api/client";
import { MAP_PICK_ZOOM } from "../config";
import { Facade } from "../facade";
import { t } from "../i18n";
import { Icon, type IconName } from "../icons";
import { useLiveData } from "../live";
import { holdVerticalSwipes, type WebApp } from "../telegram";
import { errorText, Screen } from "../ui";
import { ApplicationBubbles, ApplicationRow } from "./Applications";
import { groupApplications } from "./applicationState";
import type { Camera } from "./CityMap";
import { PhotoImage } from "./Photos";
import { addressText, Answers, counts, factsLine, FavoriteToggle, filterKey, FilterSheet, loadFilter, placeText, rentText, ResultCard, SaveSearch } from "./Search";

const CityMap = lazy(() => import("./CityMap"));

const STRIP_MAX = 10;
const PICK_MAX = 20;
// Скільки карти лишається видно над розгорнутою шторкою.
const MAP_STRIP = 88;
const DRAG_START = 6;
const DRAG_SNAP = 56;

export type ExploreNav = {
  onListing: (id: string) => void;
  /** Кнопка «на карті» над фото: ця сама карта, наведена на одне житло. */
  onMap: (x: ListingSummary) => void;
  onApplication: (id: string) => void;
  onApplications: () => void;
  onFavorites: () => void;
  onSaved: () => void;
  /** Є завершені оренди — чип веде до них. */
  onPast?: () => void;
};

// Екран розмонтовується, коли відкриваємо картку; повертаючись, людина чекає ту саму карту,
// ту саму квартиру й той самий список.
type Session = { key: string; page: SearchPage; items: ListingSummary[]; pins: MapPin[] };
let lastSession: Session | null = null;
let lastScroll = 0;
type View = { key: string; camera: Camera | null; picked: ListingSummary[]; open: boolean };
let lastView: View | null = null;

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
  const key = filterKey(filter);
  const restored = focus ? viewOf(focus, key) : lastView?.key === key ? lastView : null;
  const [data, setData] = useState<Session | null>(lastSession?.key === key ? lastSession : null);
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
    lastSession = data;
  }, [data]);
  useEffect(() => {
    // Карта одного житла — окремий екран: звідки прийшли, там усе лишається як було.
    if (!focus) lastView = { key, camera, picked, open };
  }, [focus, key, camera, picked, open]);

  // Карту тягнуть пальцем униз — Telegram не має сприймати це як «закрити застосунок».
  useEffect(() => holdVerticalSwipes(webApp), [webApp]);

  useEffect(() => {
    const run = ++searchRun.current;
    setError(null);
    Promise.all([api.search({ ...filter, offset: 0 }), api.searchMap({ ...filter, offset: 0 })])
      .then(([page, pins]) => {
        if (run !== searchRun.current) return; // фільтр уже інший
        // Довантажені сторінки не викидаємо: людина могла повернутись із середини списку.
        setData((d) => (d?.key === key && d.items.length > page.items.length && d.page.total === page.total ? { ...d, pins } : { key, page, items: page.items, pins }));
      })
      .catch((e: unknown) => run === searchRun.current && setError(errorText(e)));
    api
      .searchOptions(filter.city_code ?? undefined)
      .then(setOptions)
      .catch(() => undefined);
  }, [filter, key]);

  async function more() {
    if (!data) return;
    const run = searchRun.current;
    setBusy(true);
    setError(null);
    try {
      const page = await api.search({ ...filter, offset: data.items.length });
      if (run !== searchRun.current) return;
      setData({ ...data, page, items: [...data.items, ...page.items] });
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

  function applyFilter() {
    setFiltering(false);
    const next = loadFilter();
    if (filterKey(next) === key) return;
    clear();
    lastScroll = 0;
    setFilter(next);
  }

  function change(x: ListingSummary) {
    const swap = (xs: ListingSummary[]) => xs.map((y) => (y.id === x.id ? { ...y, is_favorite: x.is_favorite } : y));
    setPicked(swap);
    setData((d) => d && { ...d, items: swap(d.items) });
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
  const mine = groupApplications(apps ?? []);
  const first = [...mine.action, ...mine.good, ...mine.wait][0];
  const found = c.total > 0 && data ? t("src_found", { n: String(data.page.total) }) : t("ts_fresh");
  const title = <h2>{found}</h2>;
  const nothing = data && items.length === 0 && <p className="hint left">{t(c.total > 0 ? "src_nothing" : "src_nothing_all")}</p>;
  const expanded = open || mapFailed;

  const filterButton = (className: string) => (
    <button type="button" className={className} onClick={() => setFiltering(true)}>
      <Icon name="filter" size={className === "chip" ? 16 : 20} />
      {t("src_filters")}
      {c.total > 0 && <span className="count">{c.total}</span>}
    </button>
  );
  const chip = (icon: IconName, label: string, onClick: () => void, bubbles?: ReactNode) => (
    <button type="button" className="chip" onClick={onClick}>
      <Icon name={icon} size={16} /> {label}
      {bubbles}
    </button>
  );

  const small = (
    <>
      {picked.length === 1 ? (
        <PickCard item={picked[0]} onOpen={() => nav.onListing(picked[0].id)} onChange={change} />
      ) : picked.length > 1 ? (
        <Strip items={picked} onOpen={nav.onListing} />
      ) : (
        <>
          {first && (
            <>
              <button type="button" className="peek-title" onClick={nav.onApplications}>
                <h2>{t("ap_my_title")}</h2>
              </button>
              <div className="sec-rows">
                <ApplicationRow item={first} onOpen={() => nav.onApplication(first.id)} />
              </div>
            </>
          )}
          <button type="button" className="peek-title" onClick={() => setOpen(true)}>
            {title}
          </button>
          {!data && !error && <div className="skeleton" />}
          {nothing || <Strip items={items.slice(0, STRIP_MAX)} onOpen={nav.onListing} />}
        </>
      )}
      {error && <p className="error">{error}</p>}
    </>
  );

  const full = (
    <>
      <div className="chips quick-links">
        {filterButton("chip")}
        {chip("heart", t("fav_title"), nav.onFavorites)}
        {chip("send", t("ap_my_title"), nav.onApplications, <ApplicationBubbles items={apps ?? []} />)}
        {chip("bell", t("src_saved_title"), nav.onSaved)}
        {nav.onPast && chip("key", t("ls_other_title"), nav.onPast)}
      </div>
      {title}
      {!data && !error && <div className="skeleton" />}
      {nothing}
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
      {data && c.total > 0 && <SaveSearch filter={filter} options={options} empty={items.length === 0} />}
      {error && <p className="error">{error}</p>}
    </>
  );

  return (
    <Screen fill onBack={onBack}>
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
        {!expanded && (
          <div className="map-tools">
            <button type="button" className="map-tool" onClick={nav.onApplications}>
              <span className="map-tool-icon" role="img" aria-label={t("ap_my_title")}>
                <Icon name="send" size={20} />
              </span>
              <ApplicationBubbles items={apps ?? []} />
            </button>
            {filterButton("map-tool")}
          </div>
        )}
        {filtering && <FilterSheet onClose={applyFilter} />}
        <BottomSheet open={expanded} fixed={mapFailed} onOpen={setOpen} onDismiss={picked.length ? clear : undefined} onPeek={setPeek} small={small} full={full} />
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

/** Шторка над картою: тягнеться пальцем, тап по ручці перемикає. Висоту згорнутої міряємо за вмістом. */
function BottomSheet({
  open,
  fixed,
  onOpen,
  onDismiss,
  onPeek,
  small,
  full,
}: {
  open: boolean;
  /** Карти немає — згортати нема куди. */
  fixed: boolean;
  onOpen: (open: boolean) => void;
  /** Потягнули вниз згорнуту: прибрати обрану квартиру. */
  onDismiss?: () => void;
  onPeek: (height: number) => void;
  small: ReactNode;
  full: ReactNode;
}) {
  const sheet = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  // Відпустити вікно: під час перетягування рухи ловить воно, бо миша легко вибігає за ручку.
  const release = useRef<(() => void) | null>(null);
  const dragged = useRef(false);

  useLayoutEffect(() => {
    const el = body.current;
    if (open || !el) return;
    const measure = () => onPeek(el.offsetTop + el.offsetHeight);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [open, onPeek]);

  // Повернулись з оголошення — список там, де його лишили.
  useLayoutEffect(() => {
    if (open && body.current) body.current.scrollTop = lastScroll;
  }, [open]);

  useEffect(() => () => release.current?.(), []);

  function down(e: ReactPointer) {
    dragged.current = false;
    const el = sheet.current;
    if (fixed || !el || release.current || (e.pointerType === "mouse" && e.button !== 0)) return;
    // Розгорнуту тягнемо лише за ручку: решта — прокрутка списку.
    if (open && !(e.target as Element).closest(".peek-grip")) return;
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
      el.style.setProperty("--drag", `${open ? Math.max(0, dy) : dy}px`);
    };
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      release.current?.();
      if (!dragged.current || ev.type === "pointercancel") return;
      if (open && dy > DRAG_SNAP) onOpen(false);
      else if (!open && dy < -DRAG_SNAP) onOpen(true);
      else if (!open && dy > DRAG_SNAP / 2) onDismiss?.();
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
      style={{ top: fixed ? 0 : MAP_STRIP }}
      onPointerDown={down}
      // Після перетягування палець відпускають над карткою — це не тап по ній.
      onClickCapture={(e) => {
        if (dragged.current) e.stopPropagation();
        dragged.current = false;
      }}
    >
      {!fixed && <button type="button" className="peek-grip" aria-expanded={open} aria-label={t("ts_fresh")} onClick={() => onOpen(!open)} />}
      <div key={open ? "full" : "small"} ref={body} className={open ? "sheet-full" : "sheet-small"} onScroll={(e) => open && (lastScroll = e.currentTarget.scrollTop)}>
        {open ? full : small}
      </div>
    </section>
  );
}
