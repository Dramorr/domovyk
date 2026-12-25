// Заявки (M6, BOT_FLOWS §5–6, FR-APP-1..3, 6, 7, ADR 0043). Заявка — перші два аркуші шляху оренди:
// «Заявка» й «Умови»; погодили умови — власник переходить до договору. До схвалення сторони бачать
// одна одну (ім'я, вік), але не контакти, квартиру й поверх (правило 9).

import { useCallback, useEffect, useState, type ReactNode } from "react";

import { api, ApiFailure, type Application, type ApplicationCard, type DeclineReason } from "../api/client";
import { loadDraft, saveDraft } from "../applyDraft";
import { t, tn, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { useLiveData } from "../live";
import { confirm, type WebApp } from "../telegram";
import { Avatar, Divider, EmptyState, errorCode, errorReason, errorText, formatAddress, formatDate, formatPhone, roomsText, Screen, Sheet, SheetHead } from "../ui";
import { Facade } from "../facade";
import { Rows, SectionRow, StateLine, type Line, type Tone } from "../sections";
import { ApplicationDraft, ApplicationPage, dealSides, DealPath, payText, TermsPage, type PathPage } from "./DealPath";
import { PhotoImage } from "./Photos";
import { formatSlot } from "./ShowingDays";
import { ShowingOffer, ShowingRow } from "./Showings";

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

/** Причина стоїть і всередині речення, і окремою кнопкою. */
function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** «Орендар · 27 років». */
function personLine(p: Application["other"]): string {
  return [t("dp_tenant"), p.age != null ? tn("person_age", p.age) : null].filter(Boolean).join(" · ");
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
  landlord,
  onClose,
  onSent,
}: {
  listingId: string;
  /** Хто відгукується: ім'я побачить власник. */
  me: { id: string; display_name: string };
  landlord: string;
  onClose: () => void;
  onSent: (card: ApplicationCard) => void;
}) {
  const [text, setText] = useState(() => loadDraft(me.id, listingId));
  const [busy, setBusy] = useState(false);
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
      onSent(sent);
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
          <ApplicationDraft name={me.display_name} age={age} landlord={landlord} text={text} onText={write} />
          {error && <p className="error">{error}</p>}
          <button className="button" disabled={busy} onClick={send}>
            <Icon name="send" size={20} />
            {t("ap_new_send")}
          </button>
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

/** Заявки на оголошення квартири (екран «Заявки й огляди»). */
export function IncomingApplications({
  propertyId,
  version,
  onOpen,
}: {
  propertyId: string;
  /** Змінилось — перечитати список (відповіли на пропозицію часу в календарі). */
  version: number;
  onOpen: (id: string) => void;
}) {
  const { data: items, error, reload } = useLiveData<Application[]>(useCallback(() => api.incomingApplications(propertyId), [propertyId]));
  const [liveOnly, setLiveOnly] = useState(true);
  useEffect(() => {
    if (version > 0) void reload();
  }, [version, reload]);
  if (!items && error) return <p className="error">{error}</p>;
  if (!items) return <div className="skeleton" />;
  if (items.length === 0) return <p className="hint">{t("ap_incoming_empty")}</p>;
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

const REASONS: DeclineReason[] = ["rented", "terms", "other"];

/** Людина рядком: аватар, ім'я й номер, коли контакти вже відкрито. */
export function ContactRow({ card }: { card: ApplicationCard }) {
  const { other, contacts } = card;
  const body = (
    <>
      <Avatar userId={other.user_id} version={other.avatar_version} name={other.display_name} size={40} />
      <span className="sec-body">
        <span className="sec-label">{other.display_name}</span>
        <span className="sec-line">{contacts?.phone ? formatPhone(contacts.phone) : t(card.my_role === "landlord" ? "dp_tenant" : "dp_landlord")}</span>
      </span>
    </>
  );
  return contacts?.phone ? (
    <a className="sec-row" href={`tel:${contacts.phone}`} aria-label={t("person_call", { phone: other.display_name })}>
      {body}
      <Icon name="phone" size={22} />
    </a>
  ) : (
    <div className="sec-row">{body}</div>
  );
}

/** Під'їзд і поверх — орендарю після схвалення. */
export function WayRow({ card }: { card: ApplicationCard }) {
  const c = card.contacts;
  if (card.my_role === "landlord" || !c || (!c.entrance && c.floor == null)) return null;
  return (
    <div className="sec-row">
      <Icon name="building" size={22} />
      <span className="sec-body">
        <span className="sec-label">{t("ap_how_to_find")}</span>
        <span className="sec-line">
          {[c.entrance ? k("ap_entrance", { n: c.entrance }) : null, c.floor != null ? k("ap_floor", { n: String(c.floor) }) : null].filter(Boolean).join(", ")}
        </span>
      </span>
    </div>
  );
}

export function ApplicationScreen({
  id,
  webApp,
  onBack,
  onChat,
  onListing,
  onApplication,
  onTerms,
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
  /** Змінити умови або запропонувати зміни. */
  onTerms: () => void;
  /** Умови квартири ще не задано. */
  onRentOffer: (propertyId: string) => void;
  /** Договір уже оформлюють: далі шлях — на сторінці оренди. */
  onLease: (leaseId: string) => void;
}) {
  const { data: card, error: failed, set: setCard, reload } = useLiveData<ApplicationCard>(useCallback(() => api.application(id), [id]));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [declining, setDeclining] = useState(false);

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
      setError(errorReason(e) === "terms_changed" ? t("ap_err_terms_changed") : errorText(e));
      void reload();
    } finally {
      setBusy(false);
    }
  }
  const run = (action: () => Promise<ApplicationCard>) =>
    act(async () => {
      setCard(await action());
      setDeclining(false);
    });

  const landlord = card.my_role === "landlord";
  const { other, listing, contacts: c, deal, deal_turn: turn } = card;
  const pending = card.status === "pending";

  // Відповісти на пропозицію й погодити умови може лише той, чий хід; решта — чекає.
  const mayEdit = !!deal && (landlord ? !deal.proposal : true);
  const pages: PathPage[] = [
    { title: t("path_app"), body: <ApplicationPage card={card} /> },
    {
      title: t("path_terms"),
      body: deal ? (
        <TermsPage now={deal.now} next={deal.proposal} pay={deal.pay ? payText(deal.pay) : null} sides={dealSides(card)} onEdit={mayEdit ? onTerms : undefined} />
      ) : (
        <p className="deal-quote">{t("ap_no_terms")}</p>
      ),
    },
    { title: t("path_contract") },
    { title: t("path_keys") },
  ];

  const state = applicationState({ ...card, proposed_at: null });
  const closedHint = !pending && !turn ? k(`ap_hint_${card.my_role}_${card.status}`, { reason: card.decline_reason ? k(`ap_reason_${card.decline_reason}`) : "" }) : null;
  const main = (label: TextKey, action: () => void) => (
    <button type="button" className="button" disabled={busy} onClick={action}>
      {t(label)}
    </button>
  );
  const pair = (no: TextKey, onNo: () => void, yes: TextKey, onYes: () => void) => (
    <div className="buttons">
      <button type="button" className="button secondary" disabled={busy} onClick={onNo}>
        {t(no)}
      </button>
      {main(yes, onYes)}
    </div>
  );

  let buttons: ReactNode = null;
  if (card.can_approve) buttons = pair("ap_decline", () => setDeclining(true), "ap_approve", () => void run(() => api.approveApplication(card.id)));
  else if (landlord && turn === "setup") buttons = main("ro_title", () => onRentOffer(listing.property_id));
  else if (!landlord && turn === "tenant" && deal) buttons = main("ls_accept_terms", () => void run(() => api.agreeTerms(card.id, deal.now)));
  else if (landlord && turn === "landlord" && deal?.proposed_at) {
    const at = deal.proposed_at;
    buttons = pair(
      "ls_proposal_decline",
      () => void run(() => api.answerTerms(card.id, at, false)),
      "ls_proposal_accept",
      () => void run(() => api.answerTerms(card.id, at, true)),
    );
  } else if (card.can_create_lease)
    buttons = main("ap_to_contract", () => void act(async () => onLease((await api.leaseFromApplication(card.id)).id)));

  const no = card.can_withdraw ? "ap_withdraw" : landlord && card.can_decline && !card.can_approve ? "ap_decline" : null;

  return (
    <Screen onBack={onBack}>
      {landlord ? (
        <header className="who">
          <Avatar userId={other.user_id} version={other.avatar_version} name={other.display_name} size={48} />
          <div>
            <h1 className="page-title">{other.display_name}</h1>
            <p className="page-lead">{personLine(other)}</p>
          </div>
        </header>
      ) : (
        <>
          {/* Квартира — лише після схвалення (правило 9); будинок публічний (ADR 0021). */}
          <h1 className="page-title address">{formatAddress({ ...listing, apartment: c?.apartment })}</h1>
          <p className="page-lead">
            {/* Далі ціна — в умовах, і вона може бути вже інша. */}
            {!deal && `${k("ls_rent_month", { rent: money(listing.price_amount) })} · `}
            {roomsText(listing.rooms)}
          </p>
        </>
      )}

      <ShowingOffer card={card} onCard={setCard} onReload={() => void reload()} />

      <DealPath id={card.id} pages={pages} at={turn ? 1 : 0}>
        <div className="path-act">
          <StateLine text={pending && !landlord ? t("ap_wait_landlord") : pending ? t("ap_new") : state.text} tone={state.tone}>
            {closedHint}
          </StateLine>
          {buttons}
        </div>
      </DealPath>
      {error && <p className="error">{error}</p>}

      <Rows>
        <ShowingRow
          card={card}
          webApp={webApp}
          onCard={setCard}
          onReload={() => void reload()}
          onApplication={(x) => x !== card.id && onApplication(x)}
        />
        {!landlord && <ContactRow card={card} />}
        {/* Ім'я й фото орендаря вже в шапці — тут лише номер. */}
        {landlord && c?.phone && (
          <a className="sec-row" href={`tel:${c.phone}`} aria-label={t("person_call", { phone: card.other.display_name })}>
            <Icon name="phone" size={22} />
            <span className="sec-body">
              <span className="sec-label">{formatPhone(c.phone)}</span>
            </span>
          </a>
        )}
        <WayRow card={card} />
        {card.can_chat && <SectionRow icon="chat" label={t("ls_tab_chat")} mark={card.unread} onClick={onChat} />}
        <SectionRow icon="tag" label={t("lst_title")} line={landlord ? { text: formatAddress(listing) } : null} onClick={() => onListing(listing.listing_id)} />
      </Rows>

      {!landlord && pending && <p className="hint">{t("src_no_money")}</p>}

      {no && (
        <>
          <Divider />
          <button
            type="button"
            className="link danger"
            disabled={busy}
            onClick={async () => {
              if (no === "ap_decline") return setDeclining(true);
              if (!(await confirm(webApp, t("ap_withdraw_confirm")))) return;
              await run(() => api.withdrawApplication(card.id));
            }}
          >
            {t(no)}
          </button>
        </>
      )}

      {declining && (
        <Sheet label={t("ap_decline_title")} onClose={() => setDeclining(false)}>
          {(close) => (
            <>
              <SheetHead title={t("ap_decline_title")} onClose={close} />
              <p className="hint small">{t("ap_decline_hint")}</p>
              {REASONS.map((r) => (
                <button key={r} className="button secondary" disabled={busy} onClick={() => run(() => api.declineApplication(card.id, r))}>
                  {capitalize(k(`ap_reason_${r}`))}
                </button>
              ))}
            </>
          )}
        </Sheet>
      )}
    </Screen>
  );
}
