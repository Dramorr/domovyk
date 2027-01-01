// «Всі заявки» (ADR 0048): від аркуша трохи відходимо — і видно стопки всіх активних заявок поруч.
// Торкнувся стопки — наближаємось до неї й відкриваємо. Власникові — заявки квартири, орендареві — його.

import { startTransition, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";

import { api, type Application, type ApplicationCard } from "../api/client";
import { fullLoader, isKnown, knownDeal, type Full } from "../dealCache";
import { t } from "../i18n";
import { Icon } from "../icons";
import { useLiveData } from "../live";
import { Header } from "../ui";
import { atOnce } from "../travel";
import { calm } from "../writing";
import { applicationState, LIVE_APPLICATIONS } from "./applicationState";
import { applicationHead, applicationKind, ApplicationPage, applicationSides, contactCells, ContractPage, dealMoves, DealPage, dealSides } from "./DealPath";
import { OnlineContext, PaperHead } from "./Paper";

const ZOOM_MS = 420;
/** Долетіли — слайдер тане над справжньою сторінкою. */
const FADE_MS = 140;
const EASE = "cubic-bezier(0.3, 0.7, 0.2, 1)";
/** Такого розміру аркуш у слайдері проти справжнього. */
const SCALE = 0.66;
const PAPER_MAX = 496;
const TOP_SHEET = ".path-desk .path-sheet:not(.past, .next, .far, .off)";

const noop = () => undefined;

/** Ще домовляємось або підписуємо договір. */
const active = (x: Application) => LIVE_APPLICATIONS.has(x.status) || x.signing;

export function useActiveApplications(propertyId: string | null, on: boolean): Application[] {
  const load = useMemo(() => (on ? () => (propertyId ? api.incomingApplications(propertyId) : api.myApplications()) : null), [propertyId, on]);
  const { data } = useLiveData<Application[]>(load);
  return useMemo(() => data?.filter(active) ?? [], [data]);
}

/** Заявка, до якої наближаємось: сторінка відкривається одразу з нею, без порожнього кадру. */
let near: ApplicationCard | null = null;
export const takeNear = (id: string) => (near?.id === id ? near : null);

/** Поки повної заявки немає, аркуш той самий, лише без дій. */
const sketch = (x: Application): ApplicationCard => ({
  ...x,
  contacts: null,
  deal: null,
  can_approve: false,
  can_book: false,
  can_cancel_showing: false,
  can_chat: false,
  can_create_lease: false,
  can_decline: false,
  can_view: false,
  can_withdraw: false,
});

/** Кнопка під стопкою. Одна заявка — роздивлятись нічого. */
export function AllApplications({ items, current, onOpen }: { items: Application[]; current: string; onOpen: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (items.length < 2) return;
    for (const x of items) if (!isKnown(x)) fullLoader(x)?.().catch(noop);
  }, [items]);
  if (!items.some((x) => x.id !== current)) return null;
  return (
    <>
      <button type="button" className="link with-icon all-apps" onClick={() => setOpen(true)}>
        <Icon name="sheets" size={20} />
        {t("ap_all")}
      </button>
      {open && <Overview items={items} current={current} onOpen={onOpen} onClose={() => setOpen(false)} />}
    </>
  );
}

type Place = { left: number; top: number; width: number };

const cardOf = (track: HTMLElement, id: string) => track.querySelector<HTMLElement>(`[data-id="${id}"]`);

/** Зсув і масштаб стрічки, за яких ця стопка лежить точно там, де справжній аркуш. */
function closeUp(track: HTMLElement, card: HTMLElement, to: Place): string {
  const strip = track.getBoundingClientRect();
  const at = card.getBoundingClientRect();
  const k = to.width / at.width;
  return `translate(${to.left - strip.left - k * (at.left - strip.left)}px, ${to.top - strip.top - k * (at.top - strip.top)}px) scale(${k})`;
}

/** Сторінка під слайдером одразу в кінцевому стані: аркуш лежить рівно й уже написаний. */
function settle(page: Element | null): void {
  for (const a of page?.getAnimations({ subtree: true }) ?? []) if (a.effect?.getComputedTiming().endTime !== Infinity) a.finish();
}

function Overview({ items, current, onOpen, onClose }: { items: Application[]; current: string; onOpen: (id: string) => void; onClose: () => void }) {
  // Де лежав аркуш, від якого відходимо: з цього місця рух починається.
  const [from] = useState(() => document.querySelector(TOP_SHEET)?.getBoundingClientRect());
  const width = from?.width ?? Math.min(window.innerWidth - 48, PAPER_MAX);
  const overlay = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  // Хто в мережі, знаємо лише про ту заявку, від якої відходимо.
  const online = useContext(OnlineContext);
  const leaving = useRef(false);
  // Доки рухаємось, малюємо лише стопки, які видно, і нічого не вантажимо.
  const [still, setStill] = useState(false);
  const here = items.findIndex((x) => x.id === current);
  const reach = Math.ceil(window.innerWidth / (width * SCALE) / 2);

  useLayoutEffect(() => {
    const strip = track.current!.parentElement!;
    const card = cardOf(track.current!, current);
    const done = () => startTransition(() => setStill(true));
    if (card) strip.scrollLeft = card.offsetLeft + card.offsetWidth / 2 - strip.clientWidth / 2;
    if (!card || !from || calm()) return done();
    const zoom = track.current!.animate([{ transform: closeUp(track.current!, card, from) }, { transform: "none" }], { duration: ZOOM_MS, easing: EASE });
    zoom.finished.then(done, noop);
    return () => zoom.cancel();
    // Лише при відкритті.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Сторінка під слайдером стоїть на місці.
  useEffect(() => {
    const root = document.documentElement;
    root.style.overflow = "hidden";
    return () => {
      root.style.overflow = "";
    };
  }, []);

  async function pick(item: Application | null) {
    if (leaving.current) return;
    leaving.current = true;
    const other = item && item.id !== current ? item : null;
    const id = other?.id ?? current;
    if (other) {
      const load = isKnown(other) ? null : fullLoader(other);
      const full = load ? await load().catch(() => undefined) : knownDeal(id);
      near = full?.card ?? (other.status === "pending" ? sketch(other) : null);
    }

    // Летить знімок слайдера, а сторінка вже відкрита під ним: видно, де справді ляже аркуш, і в кінці нічого не домальовується.
    const shot = calm() ? null : (overlay.current?.cloneNode(true) as HTMLElement | undefined);
    if (shot) {
      const scrolled = track.current!.parentElement!.scrollLeft;
      shot.ariaHidden = "true";
      document.body.append(shot);
      // Спершу стиль «до», інакше написи зникнуть, а не розтануть.
      void shot.offsetWidth;
      shot.classList.add("leaving");
      shot.querySelector(".overview-strip")!.scrollLeft = scrolled;
    }
    const desk = document.querySelector(".path-desk");
    flushSync(() => {
      if (other) atOnce(() => onOpen(other.id));
      onClose();
    });
    near = null;
    // Інша сторінка відкривається згори, своя — там, де її лишили.
    if (!desk?.isConnected) window.scrollTo(0, 0);
    if (!shot) return;
    try {
      settle(document.querySelector(".path-desk"));
      const strip = shot.querySelector<HTMLElement>(".overview-track")!;
      const card = cardOf(strip, id);
      const to = document.querySelector(TOP_SHEET)?.getBoundingClientRect() ?? { left: (window.innerWidth - width) / 2, top: from?.top ?? 0, width };
      if (card) await strip.animate([{ transform: "none" }, { transform: closeUp(strip, card, to) }], { duration: ZOOM_MS, easing: EASE, fill: "forwards" }).finished;
      await shot.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, fill: "forwards" }).finished;
    } finally {
      shot.remove();
    }
  }

  return createPortal(
    <div ref={overlay} className="overview" role="dialog" aria-modal="true" aria-label={t("ap_all")}>
      <Header onBack={() => void pick(null)} />
      <h1 className="page-title">{t("ap_all")}</h1>
      <div className="overview-strip" onClick={(e) => e.target === e.currentTarget && void pick(null)}>
        <div ref={track} className="overview-track" style={{ paddingInline: `calc(50vw - ${(width * SCALE) / 2}px)` }}>
          {items.map((x, i) =>
            still || Math.abs(i - here) <= reach ? (
              <OnlineContext.Provider key={x.id} value={x.id === current ? online : null}>
                <Pile item={x} width={width} here={x.id === current} still={still} onPick={() => void pick(x)} />
              </OnlineContext.Provider>
            ) : (
              <div key={x.id} className="pile" style={{ width: width * SCALE }} />
            ),
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Одна заявка: зменшений верхній аркуш її шляху, чистий папір під ним і стан словом. */
function Pile({ item, width, here, still, onPick }: { item: Application; width: number; here: boolean; still: boolean; onPick: () => void }) {
  const paper = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = paper.current!;
    el.inert = true;
    // Висоту ставимо одразу, повз стан: за нею слайдер рахує, звідки починати рух.
    const measure = () => {
      el.parentElement!.style.height = `${el.offsetHeight * SCALE}px`;
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const state = applicationState(item);
  const name = item.my_role === "tenant" ? `${item.listing.street}, ${item.listing.house_number}` : item.other.display_name;
  return (
    <div className="pile" data-id={item.id} style={{ width: width * SCALE }}>
      <div className="pile-paper">
        <div ref={paper} style={{ width, transform: `scale(${SCALE})` }}>
          <span className="path-sheet next" />
          {!item.signing && <span className="path-sheet far" />}
          <article className="path-sheet">
            <PileSheet item={item} still={still} />
          </article>
        </div>
      </div>
      <span className={`pile-state tone-${state.tone ?? "quiet"}`}>{state.text}</span>
      <button type="button" aria-label={`${name}: ${state.text}`} aria-current={here || undefined} onClick={onPick} />
    </div>
  );
}

/** Верхній аркуш заявки: на якому етапі зараз, те й видно. Дії на ньому ті самі, що й на сторінці, —
 *  наблизились, і нічого не з'являється. */
function PileSheet({ item, still }: { item: Application; still: boolean }) {
  const { id, status, signing, lease_id } = item;
  const { data } = useLiveData<Full>(useMemo(() => (still ? fullLoader({ id, status, signing, lease_id }) : null), [still, id, status, signing, lease_id]), knownDeal(id) ?? null);
  const { card, lease, contract } = data ?? {};
  if (signing)
    return (
      <>
        <PaperHead {...applicationHead(card ?? item, noop)} kind={t("path_contract")} />
        {lease && (
          <ContractPage
            l={lease}
            contract={contract ?? null}
            acts={{ generate: noop, sign: noop }}
            cells={contactCells(card ?? null, { onShowing: noop, chat: { unread: lease.unread, open: noop } })}
            onOpen={noop}
          />
        )}
      </>
    );
  if (card?.deal_turn) {
    const may = dealMoves(card);
    const act = (on: boolean) => (on ? noop : undefined);
    const sides = dealSides(card, { yes: act(may.yes), no: act(may.no), edit: act(may.edit), setup: act(may.setup), contract: act(may.contract) });
    return (
      <>
        <PaperHead {...applicationHead(card, noop)} kind={t("dp_terms")} />
        <DealPage card={card} sides={sides} cells={contactCells(card, { onShowing: noop, chat: card.can_chat ? { unread: card.unread, open: noop } : null })} />
      </>
    );
  }
  return (
    <>
      <PaperHead {...applicationHead(item, noop)} kind={applicationKind(item)} />
      <ApplicationPage card={item} sides={applicationSides(item, item.my_role === "landlord" ? { approve: noop, decline: noop } : {})} />
    </>
  );
}
