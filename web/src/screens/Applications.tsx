// Заявки (M6, BOT_FLOWS §5–6, FR-APP-1..3, 6, 7). До схвалення сторони бачать одна одну
// (ім'я, вік, з якого часу на Домовику), але не контакти й не точну адресу (правило 9).

import { useCallback, useEffect, useState } from "react";

import { api, ApiFailure, type Application, type ApplicationCard, type DeclineReason } from "../api/client";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { confirm, type WebApp } from "../telegram";
import { Field, Avatar, EmptyState, errorCode, errorText, formatDate, formatDateTime, formatPhone, roomsText, Screen, Sheet, SheetHead, shortStreet } from "../ui";
import { Facade } from "../facade";
import { Rows, SectionRow, StateLine, type Line, type Tone } from "../sections";
import { PhotoImage } from "./Photos";
import { formatSlot } from "./ShowingDays";
import { ApplicationShowing } from "./Showings";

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

/** Стан заявки словом. Поки власник не відкрив: орендарю — «Не переглянуто», власнику — «Нова».
 *  «Треба діяти» — лише власнику: орендар чекає. */
export function applicationState(item: Pick<Application, "status" | "viewed" | "my_role" | "proposed_at">): Line {
  const tenant = item.my_role === "tenant";
  if (item.proposed_at && !tenant) return { text: k("ap_proposes", { when: formatSlot(item.proposed_at) }), tone: "action" };
  if (item.status === "pending") {
    const key = item.viewed ? "ap_status_pending" : tenant ? "ap_status_unseen" : "ap_status_new";
    return { text: k(key), tone: tenant ? "quiet" : "action" };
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

function personLine(p: Application["other"]): string {
  const parts = [p.age != null ? k("ap_age", { n: String(p.age) }) : null, k("ap_since", { date: formatDate(p.member_since) })];
  return parts.filter(Boolean).join(" · ");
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

export function ApplySheet({
  listingId,
  onClose,
  onSent,
}: {
  listingId: string;
  onClose: () => void;
  onSent: (card: ApplicationCard) => void;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    setBusy(true);
    setError(null);
    try {
      onSent(await api.apply(listingId, text.trim() || null));
    } catch (e) {
      setError(applyError(e));
      setBusy(false);
    }
  }

  return (
    <Sheet label={t("ap_new_title")} onClose={onClose}>
      {(close) => (
        <>
          <SheetHead title={t("ap_new_title")} onClose={close} />
      <p className="hint small">{t("ap_new_hint")}</p>
      <Field label={t("ap_new_message")}>
        <textarea
          className="input"
          rows={4}
          maxLength={500}
          value={text}
          placeholder={t("ap_new_placeholder")}
          onChange={(e) => setText(e.target.value)}
        />
      </Field>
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
        <span className="obj-title">{shortStreet(item.listing.street)}</span>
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
  const [items, setItems] = useState<Application[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api
      .myApplications()
      .then(setItems)
      .catch((e: unknown) => setError(errorText(e)));
  }, []);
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

/** Заявки на оголошення квартири (екран «Заявки й покази»). */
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
  const [items, setItems] = useState<Application[] | null>(null);
  const [liveOnly, setLiveOnly] = useState(true);
  useEffect(() => {
    api
      .incomingApplications(propertyId)
      .then(setItems)
      .catch(() => setItems([]));
  }, [propertyId, version]);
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

export function ApplicationScreen({
  id,
  webApp,
  onBack,
  onChat,
  onListing,
  onCreateLease,
  onOpenLease,
  onShowings,
}: {
  id: string;
  webApp: WebApp;
  onBack: () => void;
  onChat: () => void;
  onListing: (listingId: string) => void;
  onCreateLease: (card: ApplicationCard) => void;
  onOpenLease: (leaseId: string) => void;
  onShowings: (propertyId: string) => void;
}) {
  const [card, setCard] = useState<ApplicationCard | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [declining, setDeclining] = useState(false);

  const reload = useCallback(() => {
    api
      .application(id)
      .then(setCard)
      .catch((e: unknown) => setError(errorText(e)));
  }, [id]);
  useEffect(reload, [reload]);

  async function run(action: () => Promise<ApplicationCard>) {
    setBusy(true);
    setError(null);
    try {
      setCard(await action());
      setDeclining(false);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  if (!card) {
    return <Screen onBack={onBack}>{error ? <p className="error">{error}</p> : <p className="hint">{t("loading")}</p>}</Screen>;
  }

  const landlord = card.my_role === "landlord";
  // Орендарю після схвалення пояснення не треба: адреса, телефон і час показу — одразу нижче.
  // Пропозиція часу — з кнопками в блоці «Показ»: зверху її не повторюємо.
  const offered = landlord && !!card.proposed_at;
  const statusHint =
    offered || (!landlord && card.status === "approved")
      ? null
      : k(`ap_hint_${card.my_role}_${card.status}`, {
          date: formatDateTime(card.expires_at),
          reason: card.decline_reason ? k(`ap_reason_${card.decline_reason}`) : "",
        });
  const c = card.contacts;
  const state = applicationState({ ...card, proposed_at: null });
  const { other, listing } = card;
  const price = k("ls_rent_month", { rent: money(listing.price_amount) });
  const street = shortStreet(listing.street);

  return (
    <Screen onBack={onBack}>
      {landlord ? (
        <header className="who">
          <Avatar userId={other.user_id} version={other.avatar_version} name={other.display_name} size={64} />
          <div>
            <h1 className="page-title">{other.display_name}</h1>
            <p className="page-lead">{personLine(other)}</p>
          </div>
        </header>
      ) : (
        <>
          {/* До схвалення — лише вулиця (правило 9); після — адреса з квартирою. */}
          <h1 className="page-title">{c ? t("address_apt", { street, house: c.house_number, apartment: c.apartment ?? "—" }) : street}</h1>
          <p className="page-lead">
            {price} · {roomsText(listing.rooms)}
          </p>
        </>
      )}

      <StateLine text={state.text} tone={state.tone}>
        {statusHint}
      </StateLine>
      {landlord && card.message && <p className="quote">«{card.message}»</p>}

      {card.can_approve && (
        <div className="buttons">
          <button className="button" disabled={busy} onClick={() => run(() => api.approveApplication(card.id))}>
            <Icon name="check" size={20} />
            {t("ap_approve")}
          </button>
          <button className="button secondary" disabled={busy} onClick={() => setDeclining(true)}>
            {t("ap_decline")}
          </button>
        </div>
      )}
      {card.can_create_lease && (
        <button className={offered ? "button secondary" : "button"} disabled={busy} onClick={() => onCreateLease(card)}>
          <Icon name="key" size={20} />
          {t("ap_create_lease")}
        </button>
      )}
      {card.lease_id && (
        <button className="button" onClick={() => onOpenLease(card.lease_id ?? "")}>
          <Icon name="key" size={20} />
          {t("ap_open_lease")}
        </button>
      )}

      <ApplicationShowing card={card} webApp={webApp} onCard={setCard} onReload={reload} onShowings={() => onShowings(listing.property_id)} />

      <Rows>
        {c?.phone && (
          <a className="sec-row" href={`tel:${c.phone}`}>
            <Icon name="phone" size={22} />
            <span className="sec-body">
              <span className="sec-label">{formatPhone(c.phone)}</span>
              <span className="sec-line">{landlord ? t("ap_call") : t("ap_call_owner", { name: other.display_name })}</span>
            </span>
          </a>
        )}
        {!landlord && c && (c.entrance || c.floor != null) && (
          <div className="sec-row">
            <Icon name="building" size={22} />
            <span className="sec-body">
              <span className="sec-label">{t("ap_how_to_find")}</span>
              <span className="sec-line">
                {[c.entrance ? k("ap_entrance", { n: c.entrance }) : null, c.floor != null ? k("ap_floor", { n: String(c.floor) }) : null]
                  .filter(Boolean)
                  .join(", ")}
              </span>
            </span>
          </div>
        )}
        {card.can_chat && <SectionRow icon="chat" label={t("ap_chat")} mark={card.unread} onClick={onChat} />}
        <SectionRow
          icon="tag"
          label={t("lst_title")}
          line={landlord ? { text: `${street} · ${price}` } : null}
          onClick={() => onListing(listing.listing_id)}
        />
      </Rows>

      {!landlord && !c?.phone && (
        <section className="card">
          <h2>{t("src_owner")}</h2>
          <div className="person">
            <Avatar userId={other.user_id} version={other.avatar_version} name={other.display_name} size={48} />
            <div>
              <p className="row-title">{other.display_name}</p>
              <p className="hint small">{t("src_owner_verified")}</p>
            </div>
          </div>
        </section>
      )}
      {!landlord && card.message && (
        <section className="card">
          <h2>{t("ap_my_message")}</h2>
          <p className="quote">«{card.message}»</p>
        </section>
      )}

      {!landlord && card.status === "pending" && <p className="hint">{t("src_no_money")}</p>}
      {error && <p className="error">{error}</p>}

      {card.can_withdraw && (
        <button
          className="link danger"
          disabled={busy}
          onClick={async () => {
            if (!(await confirm(webApp, t("ap_withdraw_confirm")))) return;
            await run(() => api.withdrawApplication(card.id));
          }}
        >
          {t("ap_withdraw")}
        </button>
      )}
      {landlord && card.can_decline && !card.can_approve && (
        <button className="link danger" disabled={busy} onClick={() => setDeclining(true)}>
          {t("ap_decline")}
        </button>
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
