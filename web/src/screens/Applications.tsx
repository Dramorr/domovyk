// Заявки (M6, BOT_FLOWS §5–6, FR-APP-1..3, 6, 7, ADR 0043). Заявка — перші два аркуші шляху оренди:
// «Заявка» й «Умови»; усе потрібне й відповіді — на самому аркуші (ADR 0045). До схвалення сторони бачать
// одна одну (ім'я, вік), але не контакти, квартиру й поверх (правило 9).

import { useCallback, useEffect, useState } from "react";

import { api, ApiFailure, type Application, type ApplicationCard } from "../api/client";
import { loadDraft, saveDraft } from "../applyDraft";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { useLiveData } from "../live";
import { confirm, type WebApp } from "../telegram";
import { Avatar, Divider, EmptyState, errorCode, errorReason, errorText, formatAddress, formatDate, formatPhone, roomsText, Screen, Sheet, SheetHead } from "../ui";
import { Facade } from "../facade";
import type { Line, Tone } from "../sections";
import { ApplicationStack, DeclineSheet, freshApplications } from "./ApplicationStack";
import { ApplicationDraft, applicationHead, applicationKind, ApplicationPage, applicationSides, dealSides, DealPath, payText, type PathPage } from "./DealPath";
import { INK_MS, Sides, type Cell } from "./Paper";
import { canSend, TermsPage, toDraft, type Draft } from "./PaperTerms";
import { PhotoImage } from "./Photos";
import { formatSlot } from "./ShowingDays";
import { ShowingAsk, showingCell, ShowingSheet } from "./Showings";
import { leaseError } from "./TermsForm";

const k = (key: string, vars?: Record<string, string>) => t(key as TextKey, vars);

const TONE: Record<Application["status"], Tone> = {
  pending: "action",
  approved: "good",
  declined: "quiet",
  withdrawn: "quiet",
  expired: "quiet",
  showing_scheduled: "good",
  showing_done: "good",
  no_show: "quiet",
  lease_created: "good",
};

/** Ще в роботі: відмови, відкликані й прострочені сюди не входять. */
export const LIVE_APPLICATIONS = new Set<Application["status"]>(["pending", "approved", "showing_scheduled", "showing_done"]);

/** Чий хід в умовах: діяти треба лише тому, чия черга. */
const DEAL_STATE: Record<NonNullable<Application["deal_turn"]>, Record<"tenant" | "landlord", { text: TextKey; mine: boolean }>> = {
  setup: { landlord: { text: "ap_set_terms", mine: true }, tenant: { text: "ap_wait_landlord", mine: false } },
  tenant: { landlord: { text: "ss_wait_tenant", mine: false }, tenant: { text: "ss_agree", mine: true } },
  landlord: { landlord: { text: "ls_proposal_title", mine: true }, tenant: { text: "ss_wait_reply", mine: false } },
  agreed: { landlord: { text: "ss_sign", mine: true }, tenant: { text: "ap_wait_landlord", mine: false } },
};

/** Стан заявки словом. Поки власник не відкрив: орендарю — «Не переглянуто», власнику — «Нова». */
export function applicationState(item: Pick<Application, "status" | "viewed" | "my_role" | "proposed_at" | "deal_turn">): Line {
  const tenant = item.my_role === "tenant";
  if (item.proposed_at && !tenant) return { text: k("ap_proposes", { when: formatSlot(item.proposed_at) }), tone: "action" };
  if (item.status === "pending") {
    const key = item.viewed ? "ap_status_pending" : tenant ? "ap_status_unseen" : "ap_status_new";
    return { text: k(key), tone: tenant ? "quiet" : "action" };
  }
  if (item.deal_turn) {
    const state = DEAL_STATE[item.deal_turn][tenant ? "tenant" : "landlord"];
    return { text: t(state.text), tone: state.mine ? "action" : "quiet" };
  }
  if (item.status === "withdrawn" && !tenant) return { text: t("ap_status_withdrawn_landlord"), tone: "quiet" };
  return { text: k(`ap_status_${item.status}`), tone: TONE[item.status] };
}

function money(n: number): string {
  return n.toLocaleString("uk-UA");
}

function applyError(e: unknown): string {
  switch (errorCode(e)) {
    case "contacts_in_text":
      return t("ap_err_contacts");
    case "conflict":
      return e instanceof ApiFailure && e.reason === "too_many" ? t("ap_err_too_many") : t("ap_err_already");
  }
  return errorText(e);
}

// ------------------------------------------------------------- APP-NEW: відгук

/** Повних років сьогодні за Києвом — те саме число, що його побачить власник. */
function ageOf(birthDate: string): number {
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Kyiv" });
  const years = Number(today.slice(0, 4)) - Number(birthDate.slice(0, 4));
  return today.slice(5) < birthDate.slice(5) ? years - 1 : years;
}

export function ApplySheet({
  listingId,
  me,
  onClose,
  onSent,
}: {
  listingId: string;
  /** Хто відгукується: ім'я побачить власник. */
  me: { id: string; display_name: string };
  onClose: () => void;
  onSent: (card: ApplicationCard) => void;
}) {
  const [text, setText] = useState(() => loadDraft(me.id, listingId));
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [age, setAge] = useState<number | null>(null);
  useEffect(() => {
    // Без віку заявку теж приймаємо, тож помилку не показуємо.
    api
      .personal()
      .then((p) => setAge(p.birth_date ? ageOf(p.birth_date) : null))
      .catch(() => undefined);
  }, []);

  function write(next: string) {
    setText(next);
    saveDraft(me.id, listingId, next);
  }

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const sent = await api.apply(listingId, text.trim() || null);
      saveDraft(me.id, listingId, "");
      setDone(true);
      window.setTimeout(() => onSent(sent), INK_MS);
    } catch (e) {
      setError(applyError(e));
      setBusy(false);
    }
  }

  return (
    <Sheet label={t("ap_new_title")} className="desk" onClose={onClose}>
      {(close) => (
        <>
          <SheetHead title={t("ap_new_title")} onClose={close} />
          <ApplicationDraft name={me.display_name} age={age} text={text} sent={done} busy={busy} onText={write} onSend={() => void send()} />
          {error && <p className="error">{error}</p>}
        </>
      )}
    </Sheet>
  );
}

// ------------------------------------------------------------- списки

export function ApplicationRow({ item, onOpen }: { item: Application; onOpen: () => void }) {
  const state = applicationState(item);
  const end = (
    <>
      {item.unread > 0 && (
        <span className="sec-count" aria-label={t("sec_new_n", { n: String(item.unread) })}>
          {item.unread}
        </span>
      )}
      <span className="sec-chevron">
        <Icon name="chevron" size={18} />
      </span>
    </>
  );
  // Власник обирає людину, орендар — квартиру: перше й показуємо.
  if (item.my_role !== "tenant")
    return (
      <button type="button" className="sec-row" onClick={onOpen}>
        <Avatar userId={item.other.user_id} version={item.other.avatar_version} name={item.other.display_name} size={48} />
        <span className="sec-body">
          <span className="sec-label">{item.other.display_name}</span>
          <span className={`sec-line tone-${state.tone ?? "quiet"}`}>{state.text}</span>
          <span className="sec-line">{k("ap_sent_at", { date: formatDate(item.created_at) })}</span>
        </span>
        {end}
      </button>
    );
  return (
    <button type="button" className="obj-row" onClick={onOpen}>
      <span className="obj-pic">
        {item.listing.cover_photo_id ? (
          <PhotoImage
            src={{ kind: "listing", id: item.listing.listing_id }}
            photo={{ id: item.listing.cover_photo_id, position: 0, width: 4, height: 3 }}
            mode="cover"
          />
        ) : (
          <Facade id={item.listing.listing_id} house={false} />
        )}
      </span>
      <span className="obj-body">
        <span className="obj-title">{formatAddress(item.listing)}</span>
        <span className="obj-price">
          {k("ls_rent_month", { rent: money(item.listing.price_amount) })} · {roomsText(item.listing.rooms)}
        </span>
        <span className={`obj-state tone-${state.tone ?? "quiet"}`}>{state.text}</span>
      </span>
      {end}
    </button>
  );
}

/** APP-MY: заявки орендаря. */
export function MyApplications({ onBack, onOpen }: { onBack: () => void; onOpen: (id: string) => void }) {
  const { data: items, error } = useLiveData<Application[]>(api.myApplications);
  return (
    <Screen onBack={onBack} title={t("ap_my_title")}>
      {error && <p className="error">{error}</p>}
      {items && items.length === 0 && <EmptyState pose="search">{t("ap_my_empty")}</EmptyState>}
      {items && items.length > 0 && (
        <div className="sec-rows">
          {items.map((x) => (
            <ApplicationRow key={x.id} item={x} onOpen={() => onOpen(x.id)} />
          ))}
        </div>
      )}
      {!items && !error && <div className="skeleton" />}
    </Screen>
  );
}

type View = "sheets" | "list";
/** Обраний вигляд живе, доки відкритий застосунок: повернувся з заявки — він той самий. */
let chosen: View = "sheets";

/** Заявки на оголошення квартири (екран «Заявки», ADR 0047): нові аркушами або всі списком. */
export function IncomingApplications({ propertyId, onOpen }: { propertyId: string; onOpen: (id: string) => void }) {
  const { data: items, error, set } = useLiveData<Application[]>(useCallback(() => api.incomingApplications(propertyId), [propertyId]));
  if (!items && error) return <p className="error">{error}</p>;
  if (!items) return <div className="skeleton" />;
  if (items.length === 0) return <p className="hint">{t("ap_incoming_empty")}</p>;
  const patch = (id: string, next: Partial<Application>) => set((now) => now?.map((x) => (x.id === id ? { ...x, ...next } : x)) ?? null);
  return <Incoming items={items} patch={patch} onOpen={onOpen} />;
}

function Incoming({ items, patch, onOpen }: { items: Application[]; patch: (id: string, next: Partial<Application>) => void; onOpen: (id: string) => void }) {
  const fresh = freshApplications(items);
  // Гортати нічого — список. Прийшла нова, поки він відкритий, — з-під пальця його не забираємо.
  const [view, setView] = useState<View>(fresh.length > 0 ? chosen : "list");
  const pick = (next: View) => {
    chosen = next;
    setView(next);
  };
  return (
    <>
      {(fresh.length > 0 || view === "sheets") && (
        <div className="cells views" role="group" aria-label={t("ap_view")}>
          {(["sheets", "list"] as const).map((v) => (
            <button key={v} type="button" className={view === v ? "on" : undefined} aria-pressed={view === v} onClick={() => pick(v)}>
              <Icon name={v === "sheets" ? "doc" : "list"} size={18} />
              {t(v === "sheets" ? "ap_as_sheets" : "ap_as_list")}
            </button>
          ))}
        </div>
      )}
      {view === "sheets" ? (
        <ApplicationStack
          items={items}
          onCard={(card) => patch(card.id, card)}
          onSeen={(id) => patch(id, { viewed: true })}
          onApproved={onOpen}
          onEmpty={() => setView("list")}
        />
      ) : (
        <ApplicationList items={[...fresh, ...items.filter((x) => x.status !== "pending")]} onOpen={onOpen} />
      )}
    </>
  );
}

function ApplicationList({ items, onOpen }: { items: Application[]; onOpen: (id: string) => void }) {
  const [liveOnly, setLiveOnly] = useState(true);
  const live = items.filter((x) => LIVE_APPLICATIONS.has(x.status));
  const shown = liveOnly ? live : items;
  return (
    <>
      {live.length < items.length && (
        <label className="switch-row">
          <span>{t("ap_live_only")}</span>
          <input type="checkbox" checked={liveOnly} onChange={(e) => setLiveOnly(e.target.checked)} />
          <span className="switch" aria-hidden="true" />
        </label>
      )}
      <div className="sec-rows">
        {shown.map((x) => (
          <ApplicationRow key={x.id} item={x} onOpen={() => onOpen(x.id)} />
        ))}
      </div>
      {shown.length === 0 && <p className="hint">{t("ap_incoming_empty")}</p>}
    </>
  );
}

// ------------------------------------------------------------- APP-CARD

/** Рядок «Огляд, Чат, Дзвінок» унизу аркуша. */
export function contactCells(
  card: ApplicationCard | null,
  { onShowing, chat }: { onShowing: () => void; chat: { unread: number; open: () => void } | null },
): Cell[] {
  const showing = card && showingCell(card);
  const phone = card?.contacts?.phone;
  return [
    ...(showing ? [{ icon: "calendar" as const, ...showing, onClick: onShowing }] : []),
    ...(chat ? [{ icon: "chat" as const, label: t("ls_tab_chat"), mark: chat.unread, onClick: chat.open }] : []),
    ...(phone ? [{ icon: "phone" as const, label: t("ap_call"), name: t("person_call", { phone: formatPhone(phone) }), href: `tel:${phone}` }] : []),
  ];
}

export function ApplicationScreen({
  id,
  webApp,
  onBack,
  onChat,
  onListing,
  onApplication,
  onRentOffer,
  onLease,
}: {
  id: string;
  webApp: WebApp;
  onBack: () => void;
  onChat: () => void;
  onListing: (listingId: string) => void;
  /** Інша заявка — з календаря оглядів. */
  onApplication: (id: string) => void;
  /** Умови квартири ще не задано. */
  onRentOffer: (propertyId: string) => void;
  /** Договір уже оформлюють: далі шлях — на сторінці оренди. */
  onLease: (leaseId: string) => void;
}) {
  const { data: card, error: failed, set: setCard, reload } = useLiveData<ApplicationCard>(useCallback(() => api.application(id), [id]));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Обирають причину відмови. */
  const [declining, setDeclining] = useState(false);
  /** Умови правлять просто на аркуші. */
  const [draft, setDraft] = useState<Draft | null>(null);
  const [showing, setShowing] = useState(false);

  const leaseId = card?.lease_id;
  useEffect(() => {
    if (leaseId) onLease(leaseId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaseId]);

  if (!card || leaseId) {
    return <Screen onBack={onBack}>{failed ? <p className="error">{failed}</p> : <div className="skeleton" style={{ height: 268 }} />}</Screen>;
  }

  async function act(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      // Поки людина читала, інша сторона змінила умови: показуємо нові.
      setError(errorReason(e) === "terms_changed" ? t("ap_err_terms_changed") : draft ? leaseError(e) : errorText(e));
      void reload();
    } finally {
      setBusy(false);
    }
  }
  const run = (action: () => Promise<ApplicationCard>) =>
    act(async () => {
      setCard(await action());
      setDraft(null);
    });

  const landlord = card.my_role === "landlord";
  const { listing, deal, deal_turn: turn } = card;
  const pending = card.status === "pending";

  const mayEdit = !!deal && (landlord ? !deal.proposal : true);
  // Свою ще не погоджену пропозицію орендар править далі, а не починає з чинних умов.
  const mine = deal ? toDraft(landlord ? deal.now : (deal.proposal ?? deal.now)) : null;
  const withdraw = async () => {
    if (await confirm(webApp, t("ap_withdraw_confirm"))) await run(() => api.withdrawApplication(card.id));
  };

  // Відповісти на пропозицію й погодити умови може лише той, чий хід; решта бачить стан.
  const proposedAt = landlord && turn === "landlord" ? deal?.proposed_at : null;
  const sides = dealSides(card, {
    yes: proposedAt
      ? () => void run(() => api.answerTerms(card.id, proposedAt, true))
      : !landlord && turn === "tenant" && deal
        ? () => void run(() => api.agreeTerms(card.id, deal.now))
        : undefined,
    no: proposedAt ? () => void run(() => api.answerTerms(card.id, proposedAt, false)) : undefined,
    edit: mayEdit ? () => setDraft(mine) : undefined,
    editing:
      draft && deal && mine
        ? {
            label: t(landlord ? "save" : "dp_send"),
            ready: canSend(draft, mine, toDraft(deal.now)),
            save: () => void run(() => api.changeTerms(card.id, draft)),
            cancel: () => {
              setDraft(null);
              setError(null);
            },
          }
        : undefined,
    setup: landlord && turn === "setup" ? () => onRentOffer(listing.property_id) : undefined,
    contract: card.can_create_lease ? () => void act(async () => onLease((await api.leaseFromApplication(card.id)).id)) : undefined,
  });
  const cells = contactCells(card, { onShowing: () => setShowing(true), chat: card.can_chat ? { unread: card.unread, open: onChat } : null });
  const pages: PathPage[] = [
    {
      title: t("path_app"),
      kind: applicationKind(card),
      body: (
        <ApplicationPage
          card={card}
          busy={busy}
          sides={applicationSides(card, {
            approve: card.can_approve ? () => void run(() => api.approveApplication(card.id)) : undefined,
            decline: card.can_decline ? () => setDeclining(true) : undefined,
          })}
        />
      ),
    },
    {
      title: t("path_terms"),
      kind: t("dp_terms"),
      body: deal ? (
        <TermsPage
          now={(!deal.proposal && deal.before) || deal.now}
          next={deal.proposal ?? deal.now}
          news={(landlord ? deal.proposal : deal.before) && `terms:${card.id}`}
          pay={deal.pay ? payText(deal.pay) : null}
          landlord={landlord ? undefined : card.other.display_name}
          sides={sides}
          cells={cells}
          busy={busy}
          edit={draft && { draft, set: (patch) => setDraft({ ...draft, ...patch }) }}
        />
      ) : (
        <>
          <p className="deal-quote">
            <span>{t("ap_no_terms")}</span>
          </p>
          <Sides sides={sides} cells={cells} busy={busy} />
        </>
      ),
    },
    { title: t("path_contract") },
    { title: t("path_keys") },
  ];

  const closedHint = !pending && !turn ? k(`ap_hint_${card.my_role}_${card.status}`, { reason: card.decline_reason ? k(`ap_reason_${card.decline_reason}`) : "" }) : null;
  // Поки заявка без відповіді, власник відповідає на аркуші; далі передумати можна внизу сторінки.
  const no = card.can_withdraw ? "ap_withdraw" : landlord && card.can_decline && !pending ? "ap_decline" : null;

  return (
    <Screen onBack={onBack}>
      <ShowingAsk card={card} onCard={setCard} onReload={() => void reload()} />

      <DealPath
        key={card.id}
        id={card.id}
        head={applicationHead(card, onListing)}
        pages={pages}
        at={turn ? 1 : 0}
        locked={!!draft}
      >
        {closedHint && <p className="hint path-note">{closedHint}</p>}
      </DealPath>
      {error && <p className="error">{error}</p>}

      {!landlord && pending && <p className="hint path-note">{t("src_no_money")}</p>}

      {no && !draft && (
        <>
          <Divider />
          <button
            type="button"
            className="link danger"
            disabled={busy}
            onClick={() => (no === "ap_decline" ? setDeclining(true) : void withdraw())}
          >
            {t(no)}
          </button>
        </>
      )}

      {declining && <DeclineSheet onPick={(reason) => void run(() => api.declineApplication(card.id, reason))} onClose={() => setDeclining(false)} />}
      {showing && (
        <ShowingSheet
          card={card}
          webApp={webApp}
          onCard={setCard}
          onReload={() => void reload()}
          onApplication={(x) => (x === card.id ? setShowing(false) : onApplication(x))}
          onClose={() => setShowing(false)}
        />
      )}
    </Screen>
  );
}
