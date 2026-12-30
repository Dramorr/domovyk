// «Всі заявки» (ADR 0048): від аркуша трохи відходимо — і видно стопки всіх активних заявок поруч.
// Торкнувся стопки — наближаємось до неї й відкриваємо. Власникові — заявки квартири, орендареві — його.

import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { api, type Application, type ApplicationCard, type Lease } from "../api/client";
import { t } from "../i18n";
import { Icon } from "../icons";
import { useLiveData } from "../live";
import { Header } from "../ui";
import { calm } from "../writing";
import { applicationState, LIVE_APPLICATIONS } from "./applicationState";
import { applicationHead, applicationKind, ApplicationPage, ApplicationPeople, applicationSides, ContractPage, dealSides } from "./DealPath";
import { OnlineContext, PaperHead } from "./Paper";
import { TermsPage } from "./PaperTerms";

const ZOOM_MS = 420;
const EASE = "cubic-bezier(0.3, 0.7, 0.2, 1)";
/** Такого розміру аркуш у слайдері проти справжнього. */
const SCALE = 0.66;
const PAPER_MAX = 496;
const TOP_SHEET = ".path-desk .path-sheet:not(.past, .next, .far, .off)";

/** Ще домовляємось або підписуємо договір. */
const active = (x: Application) => LIVE_APPLICATIONS.has(x.status) || x.signing;

export function useActiveApplications(propertyId: string | null, on: boolean): Application[] {
  const load = useMemo(() => (on ? () => (propertyId ? api.incomingApplications(propertyId) : api.myApplications()) : null), [propertyId, on]);
  const { data } = useLiveData<Application[]>(load);
  return useMemo(() => data?.filter(active) ?? [], [data]);
}

/** Заявка, до якої щойно наблизились: сторінка відкривається одразу з нею, без порожнього кадру. */
const near = new Map<string, ApplicationCard>();
export function takeNear(id: string): ApplicationCard | null {
  const card = near.get(id) ?? null;
  near.delete(id);
  return card;
}

/** Кнопка під стопкою. Одна заявка — роздивлятись нічого. */
export function AllApplications({ items, current, onOpen }: { items: Application[]; current: string; onOpen: (id: string) => void }) {
  const [open, setOpen] = useState(false);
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

function Overview({ items, current, onOpen, onClose }: { items: Application[]; current: string; onOpen: (id: string) => void; onClose: () => void }) {
  // Де лежав аркуш, від якого відходимо: з цього місця рух починається й сюди ж повертається.
  const [from] = useState(() => document.querySelector(TOP_SHEET)?.getBoundingClientRect());
  const width = from?.width ?? Math.min(window.innerWidth - 48, PAPER_MAX);
  const track = useRef<HTMLDivElement>(null);
  // Хто в мережі, знаємо лише про ту заявку, від якої відходимо.
  const online = useContext(OnlineContext);
  const [leaving, setLeaving] = useState(false);

  const cardOf = (id: string) => track.current?.querySelector<HTMLElement>(`[data-id="${id}"]`) ?? null;
  /** Зсув і масштаб стрічки, за яких ця стопка лежить точно там, де справжній аркуш. */
  const close = useCallback(
    (card: HTMLElement, scrolled = 0) => {
      const strip = track.current!.getBoundingClientRect();
      const at = card.getBoundingClientRect();
      const k = 1 / SCALE;
      const left = from?.left ?? (window.innerWidth - width) / 2;
      return `translate(${left - strip.left - k * (at.left - strip.left)}px, ${(from?.top ?? at.top) + scrolled - strip.top - k * (at.top - strip.top)}px) scale(${k})`;
    },
    [from, width],
  );

  useLayoutEffect(() => {
    const card = cardOf(current);
    if (!card) return;
    const strip = track.current!.parentElement!;
    strip.scrollLeft = card.offsetLeft + card.offsetWidth / 2 - strip.clientWidth / 2;
    if (!calm() && from) track.current!.animate([{ transform: close(card) }, { transform: "none" }], { duration: ZOOM_MS, easing: EASE });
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
    if (leaving) return;
    setLeaving(true);
    const card = cardOf(item?.id ?? current);
    // Інша сторінка відкриється згори, своя — там, де її лишили.
    const other = !!item && item.id !== current;
    const load =
      other && !item.signing
        ? api
            .application(item.id)
            .then((x) => near.set(x.id, x))
            .catch(() => undefined)
        : null;
    const zoom = card && !calm() ? track.current!.animate([{ transform: "none" }, { transform: close(card, other ? window.scrollY : 0) }], { duration: ZOOM_MS, easing: EASE, fill: "forwards" }).finished : null;
    await Promise.all([load, zoom?.catch(() => undefined)]);
    if (other) onOpen(item.id);
    onClose();
  }

  return createPortal(
    <div className={`overview${leaving ? " leaving" : ""}`} role="dialog" aria-modal="true" aria-label={t("ap_all")}>
      <Header onBack={() => void pick(null)} />
      <h1 className="page-title">{t("ap_all")}</h1>
      <div className="overview-strip" onClick={(e) => e.target === e.currentTarget && void pick(null)}>
        <div ref={track} className="overview-track" style={{ paddingInline: `calc(50vw - ${(width * SCALE) / 2}px)` }}>
          {items.map((x) => (
            <OnlineContext.Provider key={x.id} value={x.id === current ? online : null}>
              <Pile item={x} width={width} here={x.id === current} onPick={() => void pick(x)} />
            </OnlineContext.Provider>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Одна заявка: зменшений верхній аркуш її шляху, чистий папір під ним і стан словом. */
function Pile({ item, width, here, onPick }: { item: Application; width: number; here: boolean; onPick: () => void }) {
  const paper = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const el = paper.current!;
    el.inert = true;
    const measure = () => setHeight(el.offsetHeight);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const state = applicationState(item);
  const name = item.my_role === "tenant" ? `${item.listing.street}, ${item.listing.house_number}` : item.other.display_name;
  return (
    <div className="pile" data-id={item.id} style={{ width: width * SCALE }}>
      <div className="pile-paper" style={{ height: height * SCALE || undefined }}>
        <div ref={paper} style={{ width, transform: `scale(${SCALE})` }}>
          <span className="path-sheet next" />
          {!item.signing && <span className="path-sheet far" />}
          <article className="path-sheet">
            <PileSheet item={item} />
          </article>
        </div>
      </div>
      <span className={`pile-state tone-${state.tone ?? "quiet"}`}>{state.text}</span>
      <button type="button" aria-label={`${name}: ${state.text}`} aria-current={here || undefined} onClick={onPick} />
    </div>
  );
}

/** Верхній аркуш заявки: на якому етапі зараз, те й видно. */
function PileSheet({ item }: { item: Application }) {
  // Нову не відкриваємо: повна заявка позначила б її переглянутою.
  const cardId = item.status === "pending" || item.signing ? null : item.id;
  const leaseId = item.signing ? item.lease_id : null;
  const { data: card } = useLiveData<ApplicationCard>(useMemo(() => (cardId ? () => api.application(cardId) : null), [cardId]));
  const { data: lease } = useLiveData<Lease>(useMemo(() => (leaseId ? () => api.lease(leaseId) : null), [leaseId]));
  const head = applicationHead(card ?? item, () => undefined);
  if (item.signing)
    return (
      <>
        <PaperHead {...head} kind={t("path_contract")} />
        {lease && <ContractPage l={lease} contract={null} acts={{ name: () => undefined, generate: () => undefined, sign: () => undefined }} onOpen={() => undefined} />}
      </>
    );
  if (card?.deal)
    return (
      <>
        <PaperHead {...head} kind={t("dp_terms")} />
        <TermsPage now={(!card.deal.proposal && card.deal.before) || card.deal.now} next={card.deal.proposal ?? card.deal.now} pay={null} people={<ApplicationPeople card={card} />} sides={dealSides(card, {})} />
      </>
    );
  return (
    <>
      <PaperHead {...head} kind={applicationKind(item)} />
      <ApplicationPage card={item} sides={applicationSides(item)} />
    </>
  );
}
